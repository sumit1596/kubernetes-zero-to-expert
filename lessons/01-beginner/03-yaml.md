# Lesson 3 — YAML, The Language of Kubernetes

[← Previous: Containers & Docker](02-containers-docker.md) · [All Lessons](../../index.md) · [Next: Kubernetes Architecture →](04-architecture.md)

---

> **In one sentence:** YAML is how you write down what you want Kubernetes to do — and indentation, not brackets, decides what belongs to what.

**What you will learn**

- The three building blocks: scalars, lists, maps
- How to read any Kubernetes manifest, even one you have never seen
- The five YAML traps that cause real outages
- The four fields every Kubernetes object has

---

## Why YAML at all?

Kubernetes speaks JSON internally. But JSON is painful to write by hand — no comments, endless quotes and braces, and one missing comma ruins your day.

YAML ("YAML Ain't Markup Language") is a friendlier way to write the same data. Compare:

```json
{
  "name": "checkout",
  "replicas": 3,
  "ports": [80, 443]
}
```

```yaml
name: checkout
replicas: 3
ports:
  - 80
  - 443
```

Same data. The second has no quotes, no braces, no commas — and it accepts `# comments`, which matters enormously when a colleague reads your manifest at 2am.

> [!NOTE]
> YAML is a **superset of JSON** — valid JSON is valid YAML. If YAML indentation ever defeats you, you can legally paste JSON into a `.yaml` file and `kubectl` will accept it.

---

## Building block 1 — Scalars (single values)

```yaml
name: checkout            # string (quotes optional)
replicas: 3               # number
enabled: true             # boolean
image: nginx:1.25         # string with a colon INSIDE — still fine
message: "hello: world"   # colon + space needs quotes
version: "3.10"           # QUOTED, or YAML reads it as the number 3.1
empty:                    # null
```

### The quoting rule, stated simply

You need quotes when the value:

- contains `: ` (colon **followed by a space**) — otherwise YAML thinks it is a nested key
- starts with a special character: `@ * & ! % # | > { } [ ] , ?`
- is a number but you want a string (`"3.10"`, `"08"`, `"1e5"`)
- is `yes`/`no`/`on`/`off`/`true`/`false` but you want the literal word

`'single'` quotes = literal, no escapes. `"double"` quotes = `\n`, `\t` etc. are interpreted.

---

## Building block 2 — Lists (sequences)

A list is a set of lines starting with `- ` at the same indentation:

```yaml
fruits:
  - apple
  - banana
```

Lists of maps are everywhere in Kubernetes. The `-` marks the start of each item, and everything indented to match belongs to that item:

```yaml
containers:
  - name: web            # ← item 1 starts here
    image: nginx:1.25    #   still item 1 (aligned with "name")
    ports:
      - containerPort: 80
  - name: sidecar        # ← item 2 starts (the dash is back)
    image: fluent-bit:2
```

> [!TIP]
> **Reading trick:** find the dashes. Every `-` at the same indent level is a sibling. Everything indented under a `-` belongs to that item. This one trick makes long manifests readable.

Both of these are valid and identical — the extra indentation before `-` is optional:

```yaml
ports:
- containerPort: 80
```
```yaml
ports:
  - containerPort: 80
```

Pick one style and stay consistent. This guide indents.

---

## Building block 3 — Maps (dictionaries)

A map is `key: value` pairs. Nest by indenting:

```yaml
metadata:
  name: checkout
  labels:
    app: checkout
    tier: backend
```

Read this as: `metadata` contains `name` and `labels`; `labels` contains `app` and `tier`.

The path to `checkout` (the label value) is `metadata.labels.app` — and that dotted path is exactly what `kubectl` uses in JSONPath queries:

```bash
kubectl get pod mypod -o jsonpath='{.metadata.labels.app}'
```

---

## Multi-line strings — the two you must know

This trips up everyone the first time.

```yaml
# | (literal) — KEEPS newlines. Use for scripts, config files, certificates.
startup: |
  #!/bin/sh
  echo "starting"
  exec python app.py
```
Value: `#!/bin/sh\necho "starting"\nexec python app.py\n`

```yaml
# > (folded) — REPLACES newlines with spaces. Use for long prose.
description: >
  This is one long sentence
  that I split across lines
  for readability.
```
Value: `This is one long sentence that I split across lines for readability.\n`

Add `-` to strip the trailing newline (`|-`, `>-`). Add `+` to keep all trailing newlines (`|+`).

> [!IMPORTANT]
> Use `|` for **anything that is code** — shell scripts, JSON blobs, nginx config, PEM certificates. Using `>` on a shell script joins every line into one and breaks it. This is a real and frequent production bug.

---

## Documents: many objects in one file

`---` separates YAML documents. Kubernetes treats each as a separate object, applied in order:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: checkout
spec:
  ports:
    - port: 80
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout
spec:
  replicas: 3
```

One `kubectl apply -f app.yaml` creates both. This is how the reference repo emits a Deployment plus its worker Deployments from one template.

> [!TIP]
> Put related objects that are always deployed together in one file. Keep independent things in separate files. A leading `---` at the top of a file is legal and harmless.

---

## Anchors — YAML's copy/paste

```yaml
defaults: &defaults        # & defines an anchor named "defaults"
  memory: 512Mi
  cpu: 250m

web:
  <<: *defaults            # << merges the anchor in
  memory: 1Gi              # and this overrides one key

worker:
  <<: *defaults            # reuses it exactly
```

> [!WARNING]
> Anchors work in *files*, but Kubernetes stores the **expanded** result. When you later run `kubectl get -o yaml`, the anchors are gone. They are also confusing across files. For real deduplication, use Helm (Lesson [32](../03-advanced/32-helm.md)) or Kustomize (Lesson [33](../03-advanced/33-kustomize.md)) instead.

---

## The five traps that cause real outages

### Trap 1 — Tabs

```yaml
metadata:
	name: web      # ← a TAB character. YAML forbids tabs.
```
Error: `found character that cannot start any token`. **Fix:** spaces only. Configure your editor: for `.yaml`, insert spaces, width 2.

### Trap 2 — The Norway problem

```yaml
countries:
  - NO      # ← becomes the boolean FALSE, not the string "NO"
  - SE
```

YAML 1.1 treats `yes no true false on off y n` as booleans. Bare `NO` (Norway's country code) becomes `false`. Famous enough to have a name.

```yaml
  - "NO"    # ← fixed
```

### Trap 3 — Version numbers losing a digit

```yaml
version: 3.10      # ← the NUMBER 3.1. The zero is gone.
version: "3.10"    # ← the string "3.10". Correct.
```

Also affects `08`/`09` (invalid octal in some parsers) and any value with leading zeros, like a zero-padded ID.

### Trap 4 — Indentation that silently changes meaning

```yaml
spec:
  containers:
    - name: web
      image: nginx
  ports:            # ← WRONG: ports is now a sibling of containers
    - containerPort: 80
```

```yaml
spec:
  containers:
    - name: web
      image: nginx
      ports:        # ← RIGHT: ports belongs to the container
        - containerPort: 80
```

Both parse fine. The first is rejected by the API server (`unknown field "spec.ports"`), or — worse, in older versions — silently ignored, and you spend an hour wondering why your port is not exposed.

### Trap 5 — Numbers that must be strings

```yaml
env:
  - name: PORT
    value: 8080        # ERROR: value must be a string
  - name: PORT
    value: "8080"      # correct
```

Every environment variable value in Kubernetes is a **string**. So are annotation values. Quote them.

---

## The shape of every Kubernetes object

Every single manifest — Pod, Service, Ingress, anything — has the same four top-level fields:

```yaml
apiVersion: apps/v1        # 1. WHICH API group and version
kind: Deployment           # 2. WHAT kind of object
metadata:                  # 3. WHO it is — name, namespace, labels
  name: checkout
  namespace: prod
  labels:
    app: checkout
spec:                      # 4. WHAT you want (desired state)
  replicas: 3
```

And Kubernetes adds a fifth when you read it back:

```yaml
status:                    # 5. What ACTUALLY is (written by Kubernetes)
  readyReplicas: 3
```

> [!IMPORTANT]
> **You write `spec`. Kubernetes writes `status`.** That is the declarative model from Lesson 1, made concrete. Never put `status` in a file you apply — it is ignored, and it means you copied output when you meant to copy input.

### How to guess `apiVersion`

| kind | apiVersion |
|---|---|
| Pod, Service, ConfigMap, Secret, Namespace, ServiceAccount, PersistentVolumeClaim | `v1` |
| Deployment, ReplicaSet, StatefulSet, DaemonSet | `apps/v1` |
| Job, CronJob | `batch/v1` |
| Ingress, NetworkPolicy | `networking.k8s.io/v1` |
| HorizontalPodAutoscaler | `autoscaling/v2` |
| Role, RoleBinding, ClusterRole, ClusterRoleBinding | `rbac.authorization.k8s.io/v1` |

Never guess in anger — ask the cluster:

```bash
kubectl api-resources | grep -i ingress
```
```
NAME       SHORTNAMES   APIVERSION             NAMESPACED   KIND
ingresses  ing          networking.k8s.io/v1   true         Ingress
```

---

## Your best friend: `kubectl explain`

Kubernetes ships its own documentation. You never need to guess a field name.

```bash
kubectl explain pod.spec.containers.livenessProbe
```
```
KIND:       Pod
VERSION:    v1
FIELD: livenessProbe <Probe>
DESCRIPTION:
    Periodic probe of container liveness. Container will be restarted if the
    probe fails. ...
FIELDS:
  exec           <ExecAction>
  failureThreshold  <integer>
  httpGet        <HTTPGetAction>
  initialDelaySeconds  <integer>
  ...
```

```bash
kubectl explain deployment.spec --recursive | head -40   # the whole tree
```

> [!TIP]
> `kubectl explain` reads the schema from **your** cluster, so it is always correct for your version — unlike a blog post from 2019. Make it a reflex.

---

## Validate before you break something

```bash
# 1. Is it valid YAML at all?
python3 -c "import yaml,sys; yaml.safe_load_all(open('app.yaml')); print('YAML OK')"

# 2. Would the API server accept it? (does NOT create anything)
kubectl apply -f app.yaml --dry-run=server
```
Expected: `deployment.apps/checkout configured (server dry run)`

```bash
# 3. What exactly would change? (needs the kubectl-diff plugin on old versions)
kubectl diff -f app.yaml
```

> [!TIP]
> `--dry-run=server` is the real check — it runs full validation, admission webhooks and defaulting, without persisting anything. `--dry-run=client` only checks local syntax. Put `--dry-run=server` in your CI pipeline (Lesson [38](../03-advanced/38-cicd.md)) and bad manifests never reach the cluster.

---

## Read a real manifest

Everything you have learned, applied. Every line explained.

```yaml
apiVersion: apps/v1          # API group "apps", version v1
kind: Deployment             # object type
metadata:                    # identity of the Deployment itself
  name: checkout             # its name, unique within the namespace
  namespace: prod            # which namespace it lives in
  labels:                    # key/value tags on the Deployment object
    app: checkout
spec:                        # desired state of the Deployment
  replicas: 3                # keep 3 pods running
  selector:                  # which pods this Deployment owns...
    matchLabels:
      app: checkout          # ...the ones labelled app=checkout
  template:                  # the blueprint for pods it creates
    metadata:
      labels:
        app: checkout        # MUST match the selector above
    spec:                    # desired state of each POD
      containers:            # a LIST of containers
        - name: checkout     # item 1 — container name
          image: myrepo/checkout:v2.3.1    # pinned tag, never :latest
          ports:
            - containerPort: 8000          # the port the app listens on
          env:
            - name: LOG_LEVEL
              value: "info"                # quoted — env values are strings
          resources:
            requests:        # guaranteed minimum (used for scheduling)
              memory: 256Mi
              cpu: 100m      # 100 millicores = 0.1 of a CPU core
            limits:          # hard ceiling
              memory: 512Mi
              cpu: 500m
```

**The one line beginners always get wrong:** there are **two** `metadata` blocks and **two** `spec` blocks. The outer pair describes the *Deployment*. The inner pair, under `template`, describes the *Pod*. `replicas` belongs to the Deployment; `containers` belongs to the Pod. Get these mixed up and you get `unknown field` errors.

> [!WARNING]
> `spec.selector.matchLabels` **must** match `spec.template.metadata.labels`. If they disagree, the API server rejects the Deployment (`selector does not match template labels`). And on an existing Deployment the selector is **immutable** — to change it you must delete and recreate. Choose it carefully on day one (Lesson [13](./13-labels-selectors.md)).

---

## Common mistakes

| Mistake | Symptom | Fix |
|---|---|---|
| Tabs for indentation | `found character that cannot start any token` | Spaces only |
| `value: 8080` in env | `cannot unmarshal number into string` | Quote it |
| Wrong indent level | `unknown field "spec.ports"` | Compare with `kubectl explain` |
| `status:` in your file | Silently ignored; confusing diffs | Delete it |
| Selector ≠ template labels | Deployment rejected | Make them identical |
| Copying with `-o yaml` and re-applying | Carries `resourceVersion`, `uid`, `status` | Add `--export`-style cleanup or write fresh |
| `version: 3.10` | Becomes `3.1` | Quote version numbers |

---

## Try it yourself

**1. Feel the traps.** Save this as `traps.yaml`:

```yaml
country: NO
version: 3.10
port: 8080
flag: yes
padded: 007
```

```bash
python3 -c "import yaml,json;print(json.dumps(yaml.safe_load(open('traps.yaml')),indent=2))"
```

Expected — and instructive:
```json
{
  "country": false,
  "version": 3.1,
  "port": 8080,
  "flag": true,
  "padded": 7
}
```

Every single one of the five values is not what a beginner intended. Now quote them all and run it again.

**2. Explore the schema.**

```bash
kubectl explain pod.spec.containers            # every container field
kubectl explain service.spec.type              # what values are allowed
kubectl explain ingress.spec.rules.http.paths  # ingress path structure
```

**3. Let the cluster write YAML for you.** The fastest way to a correct manifest:

```bash
kubectl create deployment web --image=nginx:1.25 --dry-run=client -o yaml > web.yaml
```

This generates a valid Deployment without touching the cluster. Open `web.yaml`, delete the noise (`creationTimestamp: null`, `status: {}`, `strategy: {}`), and you have a clean starting point.

> [!TIP]
> `--dry-run=client -o yaml` is the professional shortcut. It works for `deployment`, `service`, `configmap`, `secret`, `job`, `cronjob`, `namespace`, `serviceaccount`, `role` and more. In the CKA/CKAD exams it is the difference between finishing and running out of time.

---

## Recap

| Thing | Remember |
|---|---|
| Indentation | Spaces only, never tabs; 2 spaces is convention |
| Lists | Lines starting `- ` at the same indent are siblings |
| Maps | `key: value`, nested by indenting |
| `\|` vs `>` | `\|` keeps newlines (use for code), `>` folds them (use for prose) |
| `---` | Separates multiple objects in one file |
| Every object | `apiVersion`, `kind`, `metadata`, `spec` |
| `spec` vs `status` | You write spec; Kubernetes writes status |
| Env values | Always strings — quote them |
| Best tools | `kubectl explain`, `--dry-run=server`, `kubectl diff` |

---

## Check yourself

1. Why does `value: 8080` fail in an `env` block but `containerPort: 8080` is fine?
2. A Deployment has `matchLabels: {app: web}` and template labels `{app: webapp}`. What happens?
3. When do you use `|` instead of `>`?
4. Which YAML field do you never write by hand, and why?

<details>
<summary><strong>Answers</strong></summary>

1. The schema for `env[].value` is typed as **string**; the schema for `containerPort` is typed as **integer**. YAML parses bare `8080` as a number, which then fails string validation. `kubectl explain pod.spec.containers.env` shows the types.
2. The API server rejects it: `Deployment.apps "web" is invalid: spec.template.metadata.labels: Invalid value: ...: selector does not match template labels`. A Deployment must be able to find the pods it creates.
3. `|` for anything where line breaks are meaningful: shell scripts, JSON, nginx config, PEM certificates, SQL. `>` only for long human-readable prose.
4. `status`. Kubernetes owns it — it is the observed state. Anything you put there is ignored, and its presence usually means you pasted command output instead of writing a manifest.

</details>

---

[← Previous: Containers & Docker](02-containers-docker.md) · [All Lessons](../../index.md) · [Next: Kubernetes Architecture →](04-architecture.md)
