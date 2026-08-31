# Lesson 2 — Containers & Docker Basics

[← Previous: Why Kubernetes Exists](01-why-kubernetes.md) · [All Lessons](../../index.md) · [Next: YAML →](03-yaml.md)

---

> **In one sentence:** A container is your application plus everything it needs to run, sealed into one portable box that behaves identically on your laptop, in CI, and in production.

**What you will learn**

- What a container really is (it is not a small virtual machine)
- Images vs containers vs registries
- How image layers work and why they make builds fast
- Writing a Dockerfile, line by line
- The image-building patterns used in the reference production repo

---

## The shipping container story

Before the 1950s, loading a ship was chaos. Barrels, sacks, crates, loose timber — every item a different shape, loaded by hand, taking weeks. Then someone standardised the **steel box**. Suddenly the crane did not care what was inside. Ship, train and truck all accepted the same box. Global trade exploded.

Software had the identical problem. A Python app, a Java app and a Node app each needed different runtimes, libraries and OS packages. Deploying meant a wiki page of setup steps that was always slightly wrong.

**Containers are the steel box for software.** The crane (Kubernetes) does not care what is inside. It just moves boxes.

---

## What a container actually is

Here is the part most tutorials get hand-wavy about.

A container is **a normal process on the host machine, wearing a blindfold and handcuffs.**

That is not a joke — it is literally accurate. When you run a container, the Linux kernel starts an ordinary process, then uses two kernel features to restrict it:

**1. Namespaces — the blindfold (what the process can *see*)**

| Namespace | Hides |
|---|---|
| `pid` | Other processes. Inside the container, your app is PID 1 and sees nothing else. |
| `net` | The host's network. The container gets its own IP, ports and routing table. |
| `mnt` | The host's filesystem. It sees only its own image contents. |
| `uts` | The hostname. |
| `ipc` | Shared memory of other processes. |
| `user` | User IDs — root inside can map to a harmless user outside. |

**2. cgroups (control groups) — the handcuffs (what the process can *use*)**

cgroups cap CPU, memory, disk and network I/O. This is exactly the machinery behind Kubernetes `resources.limits` (Lesson [22](../02-intermediate/22-resources.md)). When a container is "OOMKilled", a cgroup memory limit was hit and the kernel killed the process.

### Container vs virtual machine

This distinction comes up in every interview.

```
   VIRTUAL MACHINES                    CONTAINERS
  ┌─────┐ ┌─────┐ ┌─────┐            ┌─────┐ ┌─────┐ ┌─────┐
  │ App │ │ App │ │ App │            │ App │ │ App │ │ App │
  ├─────┤ ├─────┤ ├─────┤            ├─────┤ ├─────┤ ├─────┤
  │ Libs│ │ Libs│ │ Libs│            │ Libs│ │ Libs│ │ Libs│
  ├─────┤ ├─────┤ ├─────┤            └─────┴─┴─────┴─┴─────┘
  │Guest│ │Guest│ │Guest│            ┌─────────────────────┐
  │ OS  │ │ OS  │ │ OS  │  ← heavy   │  Container runtime  │
  ├─────┴─┴─────┴─┴─────┤            ├─────────────────────┤
  │      Hypervisor     │            │  Host OS kernel     │  ← shared
  ├─────────────────────┤            ├─────────────────────┤
  │      Host OS        │            │      Hardware       │
  ├─────────────────────┤            └─────────────────────┘
  │      Hardware       │
  └─────────────────────┘
```

| | Virtual machine | Container |
|---|---|---|
| Contains | A whole operating system | Just your app + its libraries |
| Boots in | 30–60 seconds | 50–500 milliseconds |
| Typical size | 1–20 GB | 20–500 MB |
| Isolation | Very strong (own kernel) | Good, but shares the host kernel |
| Per-machine density | Tens | Hundreds |

> [!IMPORTANT]
> **Containers share the host kernel.** Two consequences you must remember:
> 1. A Linux container cannot run on a Windows kernel natively — Docker Desktop quietly runs a Linux VM for you.
> 2. Isolation is *good*, not *perfect*. A kernel vulnerability can be escaped. This is why we never run containers as root without a reason (Lesson [31](../03-advanced/31-pod-security.md)).

---

## Image, container, registry

Three words people mix up constantly. One analogy fixes it forever:

| Term | Analogy | Definition |
|---|---|---|
| **Image** | A recipe, or a class | A read-only template: filesystem + metadata. Inert. |
| **Container** | The cooked dish, or an object | A running instance of an image. Alive, has state. |
| **Registry** | A cookbook library | A server storing images. Docker Hub, AWS ECR, GHCR. |

One image → many containers. Just like one class → many objects. Run the same `nginx:1.25` image 50 times and you get 50 independent containers.

### How to read an image name

```
   registry.example.com  /  team/api  :  v2.3.1
   └──────────────────┘     └──────┘    └─────┘
        registry host       repository    tag
```

If you omit the registry, Docker assumes Docker Hub. If you omit the tag, it assumes `:latest`.

> [!CAUTION]
> **`:latest` is a lie.** It is not "the newest version" — it is just the default tag name, and it points at whatever was pushed last. In production it means two servers pulling "the same" image can get *different* code. Always deploy an immutable tag: a version (`v2.3.1`), a git SHA (`a3f9c21`), or a digest (`@sha256:...`).
>
> The reference repo does exactly this: production images are tagged `service_name:repo_version`, and staging images are tagged with the git revision — `staging:<service>_<git_revision>`. Never `latest`.

---

## Layers: why builds are fast

An image is not one big blob. It is a **stack of read-only layers**, each one the filesystem diff from a build step.

```
  ┌──────────────────────────────┐  ← writable container layer (per container)
  ├──────────────────────────────┤
  │ COPY . .            (12 MB)  │  ← your source code
  ├──────────────────────────────┤
  │ RUN pip install…   (180 MB)  │  ← dependencies
  ├──────────────────────────────┤
  │ RUN apt-get …       (45 MB)  │  ← OS packages
  ├──────────────────────────────┤
  │ FROM python:3.11    (120 MB) │  ← base image
  └──────────────────────────────┘
```

Two enormous consequences:

**1. Layers are cached.** Rebuild after changing only your source, and Docker reuses the bottom three layers — the build takes seconds instead of minutes.

**2. Layers are shared.** Ten images built on `python:3.11` store that 120 MB **once** on the machine. This is why nodes can hold hundreds of images.

### The one Dockerfile rule that matters most

**Order your steps from least-likely-to-change to most-likely-to-change.**

```dockerfile
# SLOW — every code edit reinstalls every dependency
COPY . .
RUN pip install -r requirements.txt
```

```dockerfile
# FAST — dependencies re-install only when requirements.txt changes
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY . .
```

Same result. The second version turns a 3-minute rebuild into a 5-second one. That difference, multiplied by every commit by every engineer, is hours per day.

---

## A Dockerfile, line by line

```dockerfile
# 1. Start from an existing image. "slim" = Debian without the extras.
FROM python:3.11-slim

# 2. Environment variables baked into the image.
#    PYTHONUNBUFFERED=1 makes print() appear in logs immediately instead of
#    being buffered — essential, because Kubernetes reads your stdout.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

# 3. The working directory for every later instruction. Created if missing.
WORKDIR /app

# 4. OS packages. Combined into ONE RUN so it becomes one layer, and the
#    apt cache is deleted in the same layer — deleting it in a later layer
#    would not shrink the image, because layers are additive.
RUN apt-get update && apt-get install -y --no-install-recommends \
        curl \
    && rm -rf /var/lib/apt/lists/*

# 5. Dependencies BEFORE source code — the caching rule from above.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 6. Now the source. This layer rebuilds on every commit, and that is fine.
COPY . .

# 7. Create an unprivileged user and switch to it.
#    Containers run as root unless you say otherwise. Do not run as root.
RUN useradd --create-home --uid 1001 appuser
USER 1001

# 8. Documentation only — EXPOSE does NOT publish the port. It is a hint
#    to humans and tools about which port the app listens on.
EXPOSE 8000

# 9. The command run when the container starts.
#    "exec form" (a JSON array) — NOT "python app.py" as a bare string.
CMD ["python", "-m", "myapp.server"]
```

### ENTRYPOINT vs CMD

| | Behaviour |
|---|---|
| `CMD ["a","b"]` | Default command. Fully replaced by any arguments you pass at run time. |
| `ENTRYPOINT ["a"]` | Fixed prefix. Run-time arguments are appended to it. |
| Both | `ENTRYPOINT` is the program, `CMD` supplies default arguments. |

> [!WARNING]
> **Always use the exec form** — `CMD ["python", "app.py"]`, not `CMD python app.py`.
>
> The shell form runs your app as a *child* of `/bin/sh`. The shell becomes PID 1, and it does **not** forward the `SIGTERM` that Kubernetes sends when stopping a pod. Your app never hears the shutdown signal, ignores it for 30 seconds, and then gets `SIGKILL`ed mid-request. Users see errors during every single deploy. This is one of the most common causes of "we get 502s whenever we release" (Lesson [40](../04-expert/40-production-patterns.md)).

---

## The commands you will actually use

```bash
# Build an image from the Dockerfile in the current directory.
# -t tags it; the trailing "." is the build context (the files sent to the builder).
docker build -t myapp:v1 .
```
Expect a line per step, with `CACHED` on reused layers, ending in `naming to docker.io/library/myapp:v1`.

```bash
# Run it. -d = background, -p HOST:CONTAINER = publish a port,
# --rm = delete the container when it stops, --name = a friendly handle.
docker run -d --rm --name web -p 8080:8000 myapp:v1
```
Prints a 64-character container ID. Your app is now on `http://localhost:8080`.

```bash
docker ps                 # running containers  (add -a to include stopped ones)
docker logs -f web        # stream stdout/stderr — your primary debugging tool
docker exec -it web sh    # get a shell INSIDE a running container
docker stop web           # graceful stop: SIGTERM, then SIGKILL after 10s
docker images             # local images and their sizes
docker rmi myapp:v1       # delete an image
docker system prune -a    # reclaim disk (careful: removes unused images)
```

> [!TIP]
> `docker exec -it <name> sh` is the single most useful debugging command you will learn. It puts you *inside* the box to check files, environment variables and network reachability. Its Kubernetes equivalent is `kubectl exec -it <pod> -- sh`, and you will use that one for the rest of your career.

---

## Multi-stage builds — the professional pattern

Your build tools (compilers, npm, test frameworks) are needed to *create* the app but are dead weight — and extra attack surface — at run time.

```dockerfile
# ---------- Stage 1: build ----------
FROM node:20 AS builder
WORKDIR /src
COPY package*.json ./
RUN npm ci                    # needs the full toolchain
COPY . .
RUN npm run build             # produces /src/dist

# ---------- Stage 2: run ----------
FROM nginx:1.27-alpine
# Copy ONLY the built output from stage 1. Everything else is discarded.
COPY --from=builder /src/dist /usr/share/nginx/html
```

Result: an ~800 MB build image becomes a ~25 MB final image. Faster pulls, faster pod starts, fewer CVEs to patch.

### Choosing a base image

| Base | Size | Use when |
|---|---|---|
| `ubuntu` / `debian` | 70–120 MB | You need lots of system packages |
| `-slim` variants | 30–80 MB | Sensible default for most apps |
| `alpine` | 5–15 MB | Size matters and you can accept musl libc |
| `distroless` | 2–20 MB | Production hardening — no shell at all |
| `scratch` | 0 MB | Static binaries (Go, Rust) only |

> [!NOTE]
> **Alpine gotcha:** Alpine uses musl libc rather than glibc. Python packages with compiled C extensions (numpy, pandas, psycopg2) often have no musl wheel, so pip compiles from source — builds get *slower* and occasionally break. For Python, `-slim` is usually the better default.

---

## How the reference repo builds images

The production repo in this project generates a Dockerfile **per framework** from Jinja2 templates (`playbooks/templates/*-Dockerfile.j2`) — one each for Python (`vyked`, `hydra`), Node (`express`), Ruby (`rails`), Java, and React frontends. The shape is consistent:

```dockerfile
# (simplified and sanitised from vyked-Dockerfile.j2)
FROM <account>.dkr.ecr.<region>.amazonaws.com/utility-stag:vyked_v13

ENV PYTHONUNBUFFERED 1

RUN mkdir -p /opt/app/{{ service_name }}
RUN mkdir -p /var/log/app/{{ service_name }}

WORKDIR /opt/app/{{ service_name }}

COPY Pipfile Pipfile.lock ./
RUN pipenv install --system --ignore-pipfile --deploy

COPY . .
```

Three deliberate choices worth stealing:

1. **A shared, pre-baked base image** (`utility-stag:vyked_v13`) holds the OS packages and interpreter that every Python service needs. Building 180 services from `python:3.11` would repeat the same slow work 180 times; building from a warm base makes each service build fast.
2. **`PYTHONUNBUFFERED 1`** — so logs reach stdout immediately and the cluster's log collector can see them.
3. **Dependency manifests copied before source** — the caching rule, applied at scale.

Notice what is **not** in the image: no config file, no secrets, no environment name. Configuration is injected at run time via a ConfigMap (Lesson [15](../02-intermediate/15-configmaps.md)). That is why the *same* image can be promoted from staging to production unchanged.

---

## Common mistakes

| Mistake | Why it hurts | Fix |
|---|---|---|
| Using `:latest` | Two machines can run different code under one name | Pin a version or git SHA |
| Secrets in the Dockerfile | Baked into a layer forever; `docker history` reveals them | Inject at run time via Secrets (Lesson [16](../02-intermediate/16-secrets.md)) |
| `COPY . .` before installing deps | Destroys layer caching | Copy dependency manifests first |
| Running as root | A container escape becomes a host compromise | `USER 1001` + `runAsNonRoot` |
| Shell-form `CMD` | SIGTERM is not forwarded; ungraceful shutdown | Use exec form `["cmd","arg"]` |
| No `.dockerignore` | `.git` and `node_modules` get shipped; slow, leaky builds | Add a `.dockerignore` |
| Writing logs to a file inside the container | Logs vanish when the container dies | Write to stdout/stderr |

A good `.dockerignore`:

```
.git
.gitignore
node_modules
__pycache__
*.pyc
.env
.venv
tests/
*.md
Dockerfile
```

---

## Try it yourself — build and run a real container

**Step 1.** Make a folder with two files.

```bash
mkdir -p ~/k8s-lab/hello && cd ~/k8s-lab/hello
```

`app.py`:

```python
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        who = os.environ.get("WHO", "world")
        self.wfile.write(f"hello {who} from {os.uname().nodename}\n".encode())
    def log_message(self, *a):   # log to stdout, one line per request
        print("request", self.path, flush=True)

HTTPServer(("", 8000), H).serve_forever()
```

`Dockerfile`:

```dockerfile
FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1
WORKDIR /app
COPY app.py .
RUN useradd --create-home --uid 1001 appuser
USER 1001
EXPOSE 8000
CMD ["python", "app.py"]
```

**Step 2.** Build it.

```bash
docker build -t hello:v1 .
```

**Step 3.** Run it and call it.

```bash
docker run -d --rm --name hello -p 8080:8000 hello:v1
curl localhost:8080
```
Expected: `hello world from <container id>`

**Step 4.** Prove configuration is injectable — same image, different behaviour.

```bash
docker stop hello
docker run -d --rm --name hello -p 8080:8000 -e WHO=kubernetes hello:v1
curl localhost:8080
```
Expected: `hello kubernetes from <container id>`

> This is the single most important idea to carry into Kubernetes: **one immutable image, configured at run time.** Build once, run in dev, stage and prod with different config.

**Step 5.** Look inside and prove you are not root.

```bash
docker exec -it hello sh
whoami        # -> appuser
id            # -> uid=1001
ps aux        # -> only YOUR process. The namespace blindfold, visible.
exit
```

**Step 6.** Clean up.

```bash
docker stop hello
```

---

## Recap

| Concept | One line |
|---|---|
| Container | A host process restricted by namespaces (what it sees) and cgroups (what it uses) |
| Image | A read-only stack of filesystem layers; the recipe |
| Registry | A server that stores images |
| Layer caching | Order Dockerfile steps least-changing → most-changing |
| Multi-stage build | Build with a fat image, ship a thin one |
| `:latest` | Never use it in production |
| Exec-form CMD | Required for correct signal handling |
| Config | Injected at run time, never baked into the image |

---

## Check yourself

1. Why can a container start in 200ms when a VM takes 40 seconds?
2. You edit one line of Python and rebuild. It takes 4 minutes. What is almost certainly wrong?
3. Your app logs to `/var/log/app.log` inside the container. Why is that a problem?
4. What breaks if you write `CMD python app.py` instead of `CMD ["python","app.py"]`?

<details>
<summary><strong>Answers</strong></summary>

1. A container starts a normal process on the **already-running** host kernel. A VM must boot an entire second operating system first.
2. Source is being copied before dependencies are installed, so the dependency layer's cache is invalidated by every code change. Move `COPY requirements.txt` + install above `COPY . .`.
3. That file lives in the container's writable layer, which is destroyed when the container is replaced — and containers are replaced constantly. Nothing collects it. Write to stdout/stderr instead (Lesson [34](../03-advanced/34-logging.md)).
4. `/bin/sh` becomes PID 1 and does not forward `SIGTERM` to your app. During shutdown your app never learns it should stop, keeps serving until `SIGKILL` at the grace-period deadline, and in-flight requests fail. Deploys start producing user-visible errors.

</details>

---

[← Previous: Why Kubernetes Exists](01-why-kubernetes.md) · [All Lessons](../../index.md) · [Next: YAML →](03-yaml.md)
