# Lesson 15 — ConfigMaps

[← Previous: Ingress](14-ingress.md) · [All Lessons](../../index.md) · [Next: Secrets →](16-secrets.md)

---

> **In one sentence:** A ConfigMap holds non-secret configuration outside your image, so one image can run in dev, staging and production with different settings.

**What you will learn**

- Why config must not live in the image
- Four ways to consume a ConfigMap
- `subPath` and the trap it creates
- Why pods do not pick up config changes, and the fix

---

## The rule: build once, configure per environment

An image should be **immutable** and **environment-agnostic**. The exact bytes you tested in staging must be the bytes that run in production.

```
        ┌──────────────────────────┐
        │  ONE IMAGE               │
        │  checkout:2.3.1          │
        └───────────┬──────────────┘
        ┌───────────┼───────────┐
        ▼           ▼           ▼
      dev        staging      prod
   ConfigMap   ConfigMap   ConfigMap
   LOG=debug   LOG=info    LOG=warn
   db=dev-db   db=stg-db   db=prod-db
```

If configuration is baked into the image you need three images, which means the thing you tested is not the thing you shipped. That is the entire argument.

---

## Creating ConfigMaps

**From literals:**
```bash
kubectl create configmap app-config \
  --from-literal=LOG_LEVEL=info \
  --from-literal=MAX_CONNECTIONS=100
```

**From a file** (the key becomes the filename):
```bash
kubectl create configmap app-config --from-file=config.json
kubectl create configmap app-config --from-file=settings=config.json   # custom key
```

**From a whole directory** (one key per file):
```bash
kubectl create configmap app-config --from-file=./config-dir/
```

**From an env file:**
```bash
kubectl create configmap app-config --from-env-file=.env
```

**Declaratively** — what you commit to Git:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
  namespace: prod
data:
  # simple key/value pairs
  LOG_LEVEL: "info"
  MAX_CONNECTIONS: "100"
  FEATURE_NEW_CHECKOUT: "true"

  # a whole file as one value — note the | for literal newlines (Lesson 3)
  config.json: |
    {
      "database": {
        "host": "postgres.prod.svc.cluster.local",
        "port": 5432,
        "pool_size": 20
      },
      "cache": {
        "ttl_seconds": 300
      }
    }

  nginx.conf: |
    server {
      listen 8080;
      location /healthz { return 200 'ok'; }
    }

binaryData:
  # base64 for non-UTF8 content
  favicon.ico: AAABAAEAEBAAAAEAIABo...
```

> [!IMPORTANT]
> **All values under `data` must be strings.** `MAX_CONNECTIONS: 100` (a number) is rejected. Quote everything. This is Lesson 3's trap in its most common habitat.

---

## Four ways to consume one

### 1. Individual environment variables

```yaml
env:
  - name: LOG_LEVEL
    valueFrom:
      configMapKeyRef:
        name: app-config
        key: LOG_LEVEL
  - name: DB_HOST
    valueFrom:
      configMapKeyRef:
        name: app-config
        key: DB_HOST
        optional: true          # do not fail the pod if the key is missing
```

Explicit and readable. Verbose for many keys.

### 2. All keys as environment variables

```yaml
envFrom:
  - configMapRef:
      name: app-config
  - configMapRef:
      name: shared-config
      prefix: SHARED_          # becomes SHARED_LOG_LEVEL etc.
```

Concise, but you cannot see from the manifest what variables exist.

> [!WARNING]
> `envFrom` **silently skips** keys that are not valid environment variable names — anything with a dot or dash, like `config.json` or `log-level`. It does not error; the variable simply is not there. Debugging that is unpleasant. Keep env-style ConfigMaps to `UPPER_SNAKE_CASE` keys only, and put file-style content in a separate ConfigMap.

### 3. Mounted as files (a directory)

```yaml
volumeMounts:
  - name: config
    mountPath: /etc/app        # a DIRECTORY
    readOnly: true
volumes:
  - name: config
    configMap:
      name: app-config
```

Every key becomes a file:
```
/etc/app/LOG_LEVEL          contains "info"
/etc/app/config.json        contains the JSON
/etc/app/nginx.conf         contains the nginx config
```

Select and rename specific keys:

```yaml
volumes:
  - name: config
    configMap:
      name: app-config
      defaultMode: 0444          # read-only for everyone
      items:
        - key: config.json
          path: app/config.json  # → /etc/app/app/config.json
        - key: nginx.conf
          path: nginx.conf
```

With `items`, **only the listed keys** appear.

### 4. Mounted as a single file with `subPath`

This is the one everybody needs and everybody gets bitten by.

Mounting a directory over `/etc/nginx/` would **hide every other file** already there. `subPath` mounts just one file:

```yaml
volumeMounts:
  - name: config
    mountPath: /etc/nginx/conf.d/default.conf   # a FILE path
    subPath: default.conf                       # which key to place there
volumes:
  - name: config
    configMap:
      name: nginx-config
      items:
        - key: nginx.conf
          path: default.conf
```

> [!CAUTION]
> **`subPath` mounts do NOT receive updates.** A normal ConfigMap volume mount is updated by the kubelet when the ConfigMap changes (within a minute or two). A `subPath` mount is a one-time copy — it will **never** change for the life of the pod, no matter what you do to the ConfigMap.
>
> This is by far the most common ConfigMap surprise. If you use `subPath` — and you often must, to avoid hiding other files — you **must** restart pods to pick up changes.

---

## The reload problem

| Consumption method | Updates when the ConfigMap changes? |
|---|---|
| `env` / `envFrom` | **Never** — env vars are set once at process start |
| Volume mount (directory) | Yes, within ~60s — but only the *file* changes |
| Volume mount with `subPath` | **Never** |

And even in the middle case, the file updating does not help unless your **application watches the file and re-reads it**. Most do not.

### Three solutions

**1. Restart on change (simplest, most common)**
```bash
kubectl rollout restart deployment/checkout
```

**2. Config hash annotation (automatic, the professional answer)**

Put a hash of the config into the pod template. Any config change changes the hash, which changes the template, which triggers a normal rolling update — automatically.

```yaml
spec:
  template:
    metadata:
      annotations:
        checksum/config: "{{ sha256sum (toYaml .Values.config) }}"   # Helm
```

In Kustomize you get this free: `configMapGenerator` appends a content hash to the ConfigMap **name**, so changing the content changes the name, which changes the pod spec, which triggers a rollout (Lesson [33](../03-advanced/33-kustomize.md)).

**3. Immutable ConfigMaps (performance + safety)**

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config-v2
immutable: true        # cannot be changed; only deleted and recreated
data:
  LOG_LEVEL: "info"
```

Benefits: the kubelet stops watching it (a real API server load reduction at scale), and accidental edits become impossible. To change config you create `app-config-v3` and update the Deployment — which is a rollout, with history and rollback. This is genuinely good practice for production.

---

## Size and other limits

| Limit | Value |
|---|---|
| Max ConfigMap size | **1 MiB** (an etcd object-size limit) |
| Namespace scope | A pod may only use ConfigMaps in its own namespace |
| Existence | If a referenced ConfigMap does not exist, the pod stays `Pending` (`CreateContainerConfigError`) |

For anything larger than 1 MiB — ML models, GeoIP databases, large datasets — use a PersistentVolume (Lesson [18](./18-pv-pvc.md)) or fetch from object storage in an init container.

---

## How the reference repo does it

The pattern is worth studying because it is a complete, real answer to "where does config come from?"

**1. Config is generated from a secret store at deploy time.** A script pulls values from HashiCorp Vault and renders a per-service, per-environment `config.json`.

**2. That file becomes a ConfigMap**, created imperatively during the deploy:

```bash
kubectl create configmap checkout-service \
  --from-file config.json \
  -n "$ENV_NAME"
```

(preceded by a `kubectl delete configmap ... || true`, so it is effectively a replace).

**3. The pod mounts it with `subPath`**, so it lands as exactly one file without hiding the rest of the directory:

```yaml
volumeMounts:
  - name: checkout-service
    mountPath: /opt/app/checkout_service/config.json
    subPath: config.json
volumes:
  - name: checkout-service
    configMap:
      name: checkout-service
      items:
        - key: config.json
          path: config.json
```

Ruby services get the same treatment with `settings.local.yml` instead of `config.json`.

**What to learn from it:**

- The **image contains no config at all** — the same image is promoted from staging to production untouched.
- Because the ConfigMap is recreated on every deploy and the Deployment is re-applied with a fresh `timestamp` annotation, the reload problem is sidestepped: every deploy is a rollout anyway.
- The `subPath` mount is doing exactly what it is for: placing a single file into a directory that already contains the application.

**What to improve if you build something similar:** the delete-then-create sequence leaves a brief window with no ConfigMap, and it loses history. A hashed name (`checkout-config-<sha>`) plus a normal `apply` gives you atomic updates, automatic rollout on change, and the ability to roll back config and code together.

---

## Common mistakes

| Mistake | Symptom | Fix |
|---|---|---|
| Unquoted numbers/booleans | `cannot unmarshal number into string` | Quote every value |
| Expecting env vars to update | Config change has no effect | Restart, or use a config hash |
| `subPath` and expecting updates | Never updates, ever | Restart pods |
| Mounting a directory over `/etc/nginx` | Hides nginx's own files; container fails | Use `subPath` or a subdirectory |
| ConfigMap in a different namespace | `CreateContainerConfigError` | ConfigMaps are namespaced |
| Secrets in a ConfigMap | Anyone with `get configmaps` reads them | Use a Secret (Lesson [16](./16-secrets.md)) |
| `envFrom` with dotted keys | Variables silently missing | `UPPER_SNAKE_CASE` keys only |
| Over 1 MiB | `Request entity too large` | Use a volume or object storage |

---

## Try it yourself

**1. Create a ConfigMap with both styles of value.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: ConfigMap
metadata:
  name: demo-config
data:
  LOG_LEVEL: "debug"
  GREETING: "hello from configmap"
  app.properties: |
    server.port=8080
    server.timeout=30
EOF

kubectl get configmap demo-config -o yaml
```

**2. Consume it every way at once.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: config-demo
spec:
  restartPolicy: Never
  containers:
    - name: demo
      image: busybox:1.36
      command:
        - sh
        - -c
        - |
          echo "=== single env var ==="
          echo "LOG_LEVEL=$LOG_LEVEL"
          echo "=== envFrom (prefixed) ==="
          env | grep ^CFG_ | sort
          echo "=== mounted directory ==="
          ls -la /etc/demo/
          echo "=== file contents ==="
          cat /etc/demo/app.properties
          sleep 300
      env:
        - name: LOG_LEVEL
          valueFrom:
            configMapKeyRef: {name: demo-config, key: LOG_LEVEL}
      envFrom:
        - configMapRef: {name: demo-config}
          prefix: CFG_
      volumeMounts:
        - name: cfg
          mountPath: /etc/demo
          readOnly: true
  volumes:
    - name: cfg
      configMap: {name: demo-config}
EOF

sleep 5
kubectl logs config-demo
```

Expected output:
```
=== single env var ===
LOG_LEVEL=debug
=== envFrom (prefixed) ===
CFG_GREETING=hello from configmap
CFG_LOG_LEVEL=debug
=== mounted directory ===
app.properties -> ..data/app.properties
GREETING       -> ..data/GREETING
LOG_LEVEL      -> ..data/LOG_LEVEL
=== file contents ===
server.port=8080
server.timeout=30
```

Two things to notice:

- **`CFG_app.properties` is missing** from the env list — a dot is not a valid env var name, and `envFrom` skipped it silently. That is the trap, demonstrated.
- The mounted files are **symlinks** into a `..data` directory. That indirection is exactly how the kubelet updates a ConfigMap volume atomically — it writes a new directory and flips one symlink.

**3. Prove env vars never update.**
```bash
kubectl patch configmap demo-config -p '{"data":{"LOG_LEVEL":"trace"}}'
kubectl exec config-demo -- sh -c 'echo "env says: $LOG_LEVEL"'
```
Expected: `env says: debug` — the **old** value. The process's environment was fixed at start.

**4. Prove mounted files DO update.**
```bash
kubectl patch configmap demo-config -p '{"data":{"LOG_LEVEL":"trace"}}'
echo "waiting up to 70s for the kubelet sync..."
for i in $(seq 1 14); do
  v=$(kubectl exec config-demo -- cat /etc/demo/LOG_LEVEL 2>/dev/null)
  echo "  t=${i}0s file says: $v"
  [ "$v" = "trace" ] && break
  sleep 5
done
```
Expected: the file flips to `trace` within about a minute, while the env var stays `debug` forever. **That contrast is the whole lesson.**

**5. Clean up.**
```bash
kubectl delete pod config-demo
kubectl delete configmap demo-config
```

---

## Recap

| Concept | One line |
|---|---|
| ConfigMap | Non-secret configuration stored outside the image |
| Core principle | Build one image; configure it per environment |
| `env` / `envFrom` | Set once at start; **never** update |
| Volume mount | Files update within ~60s; app must re-read them |
| `subPath` | Mounts one file; **never** updates |
| Reload | Restart, or hash the config into the pod template |
| `immutable: true` | Safer and cheaper at scale; change by creating a new name |
| Size limit | 1 MiB |
| Namespaced | A pod can only use ConfigMaps in its own namespace |

---

## Check yourself

1. You update a ConfigMap. Your pods use it via `envFrom`. What happens?
2. Why does `subPath` exist, and what does it cost you?
3. How do you make config changes trigger a rollout automatically?
4. Why is 1 MiB the size limit?

<details>
<summary><strong>Answers</strong></summary>

1. **Nothing.** Environment variables are handed to the process at exec time and cannot be changed afterwards — that is an operating system property, not a Kubernetes limitation. You must restart the pods (`kubectl rollout restart`).
2. Without `subPath`, mounting a ConfigMap at `/etc/nginx/` replaces the whole directory and hides the files already there. `subPath` places a single file into an existing directory. The cost: `subPath` mounts are one-time copies and **never** receive updates.
3. Put a hash of the config into the pod template's annotations (`checksum/config: <sha256>`). Changing the config changes the hash, which changes the pod-template hash, which makes the Deployment create a new ReplicaSet — a normal rolling update. Kustomize's `configMapGenerator` does this automatically by hashing the ConfigMap's *name*.
4. ConfigMaps are stored in **etcd**, which has a default maximum object size of about 1.5 MiB; Kubernetes caps ConfigMaps and Secrets at 1 MiB to stay safely under it. Large objects also get replicated to every node that mounts them, so the limit protects cluster performance too.

</details>

---

[← Previous: Ingress](14-ingress.md) · [All Lessons](../../index.md) · [Next: Secrets →](16-secrets.md)
