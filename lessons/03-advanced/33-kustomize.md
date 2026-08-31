# Lesson 33 — Kustomize

[← Previous: Helm](32-helm.md) · [All Lessons](../../index.md) · [Next: Logging →](34-logging.md)

---

> **In one sentence:** Kustomize keeps your YAML as real YAML and layers environment-specific patches on top — templating without templates.

**What you will learn**

- Bases and overlays
- Strategic merge vs JSON 6902 patches
- Generators, and the hash trick that fixes config reloads
- When Kustomize beats Helm and when it does not

---

## The idea

Helm parameterises with `{{ .Values.x }}`. Kustomize keeps plain YAML and **patches** it:

```
base/                       ← valid, deployable YAML
  deployment.yaml
  service.yaml
  kustomization.yaml

overlays/
  dev/
    kustomization.yaml      ← base + "replicas: 1, image tag :dev"
  staging/
    kustomization.yaml      ← base + "replicas: 2"
  prod/
    kustomization.yaml      ← base + "replicas: 10, resources bigger, HPA"
```

**Every file stays readable YAML.** You can `kubectl apply -f base/deployment.yaml` directly. No rendering step required to understand it.

It is built into kubectl:
```bash
kubectl apply -k overlays/prod
kubectl kustomize overlays/prod          # render to stdout, apply nothing
```

---

## A base

**`base/deployment.yaml`** — ordinary YAML, no placeholders:
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout
spec:
  replicas: 1
  selector:
    matchLabels:
      app: checkout
  template:
    metadata:
      labels:
        app: checkout
    spec:
      containers:
        - name: checkout
          image: myrepo/checkout:1.0.0
          ports:
            - containerPort: 8000
          resources:
            requests: {cpu: 100m, memory: 128Mi}
            limits:   {memory: 256Mi}
```

**`base/kustomization.yaml`:**
```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

resources:
  - deployment.yaml
  - service.yaml

commonLabels:                       # added to every resource AND to selectors
  app.kubernetes.io/part-of: storefront
```

> [!WARNING]
> **`commonLabels` also injects into `spec.selector.matchLabels`** — and selectors are immutable (Lesson [13](../01-beginner/13-labels-selectors.md)). Adding a `commonLabel` to an existing Deployment therefore fails on apply. Use **`labels:`** with `includeSelectors: false` instead:
> ```yaml
> labels:
>   - pairs:
>       app.kubernetes.io/part-of: storefront
>     includeSelectors: false
> ```
> This is the single most common Kustomize footgun.

---

## An overlay

**`overlays/prod/kustomization.yaml`:**
```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

namespace: prod                     # set on every resource
namePrefix: prod-                   # checkout -> prod-checkout
nameSuffix: -v2

resources:
  - ../../base                      # the base
  - hpa.yaml                        # plus prod-only resources

labels:
  - pairs:
      environment: production
    includeSelectors: false

images:                             # change image tags without a patch
  - name: myrepo/checkout
    newTag: 2.3.1
  - name: myrepo/sidecar
    newName: myrepo/sidecar-prod
    newTag: 1.4.0

replicas:
  - name: checkout
    count: 10

patches:
  - path: resources-patch.yaml
  - path: probes-patch.yaml

configMapGenerator:
  - name: checkout-config
    literals:
      - LOG_LEVEL=warn
      - CACHE_TTL=600
    files:
      - config.json

secretGenerator:
  - name: checkout-tls
    files:
      - tls.crt
      - tls.key
    type: kubernetes.io/tls
```

**`overlays/prod/resources-patch.yaml`** — a *strategic merge patch*, a partial object:
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout                    # identifies WHICH resource to patch
spec:
  template:
    spec:
      containers:
        - name: checkout            # containers merge BY NAME
          resources:
            requests: {cpu: 500m, memory: 1Gi}
            limits:   {memory: 2Gi}
```

Only the listed fields change. Everything else comes from the base.

---

## Patch types

### Strategic merge (default) — natural, list-aware

Kubernetes knows that `containers` merges by `name`, `ports` by `containerPort`, `volumes` by `name`. That is why the patch above replaces only that container's resources rather than the whole list.

To **delete** a field:
```yaml
spec:
  template:
    spec:
      containers:
        - name: checkout
          livenessProbe: null       # removes it
```

To **remove a list item** by directive:
```yaml
spec:
  template:
    spec:
      containers:
        - $patch: delete
          name: sidecar
```

### JSON 6902 — precise, positional

For surgical edits, especially inside lists:

```yaml
patches:
  - target:
      group: apps
      version: v1
      kind: Deployment
      name: checkout
    patch: |-
      - op: replace
        path: /spec/template/spec/containers/0/image
        value: myrepo/checkout:2.3.1
      - op: add
        path: /spec/template/spec/containers/0/env/-
        value:
          name: FEATURE_FLAG
          value: "true"
      - op: remove
        path: /spec/template/spec/containers/0/livenessProbe
```

Operations: `add`, `remove`, `replace`, `move`, `copy`, `test`. `-` as the last path segment means "append to the list".

### Patch many resources at once

```yaml
patches:
  - target:
      kind: Deployment
      labelSelector: "tier=backend"     # every matching resource
    patch: |-
      - op: add
        path: /spec/template/spec/securityContext
        value:
          runAsNonRoot: true
          runAsUser: 1001
```

> [!TIP]
> **Selector-targeted patches are Kustomize's superpower.** "Add a securityContext to every Deployment labelled `tier=backend`" is one block. In Helm you would edit the template and re-render every chart. This makes fleet-wide policy changes genuinely easy.

---

## Generators and the hash trick

```yaml
configMapGenerator:
  - name: app-config
    literals: [LOG_LEVEL=info]
    files: [config.json]

secretGenerator:
  - name: db-creds
    literals: [password=hunter2]      # do NOT commit real secrets

generatorOptions:
  disableNameSuffixHash: false        # keep the hash — see below
```

Renders as:
```yaml
metadata:
  name: app-config-9f2h7k4b8m         # ← a content hash is appended
```

**And every reference to it is rewritten automatically:**
```yaml
volumes:
  - name: config
    configMap:
      name: app-config-9f2h7k4b8m     # Kustomize updated this for you
```

> [!IMPORTANT]
> **This solves the ConfigMap reload problem from Lesson 15, for free.** Change the config → the hash changes → the ConfigMap's *name* changes → the pod spec changes → the Deployment sees a new template → **a rolling update happens automatically**.
>
> This is arguably Kustomize's single best feature. In Helm you achieve the same thing manually with a `checksum/config` annotation. Do not set `disableNameSuffixHash: true` unless something outside Kustomize references the ConfigMap by a fixed name.

---

## Composition

Overlays can build on overlays:

```
base/
overlays/
  common/          → base + shared production-ish settings
  prod-us/         → overlays/common + US specifics
  prod-eu/         → overlays/common + EU specifics
```

```yaml
# overlays/prod-eu/kustomization.yaml
resources:
  - ../common
namespace: prod-eu
patches:
  - path: region-patch.yaml
```

And you can pull in remote bases:
```yaml
resources:
  - github.com/org/repo//manifests/base?ref=v1.2.0
  - https://raw.githubusercontent.com/.../deploy.yaml
```

> [!CAUTION]
> Pin remote bases to a **tag or commit SHA** (`?ref=v1.2.0`), never a branch. An unpinned base means someone else's commit silently changes your production manifests.

---

## Other useful fields

```yaml
# add a prefix/suffix to every name — references are updated too
namePrefix: prod-

# set an image tag without writing a patch
images:
  - name: nginx
    newTag: 1.27-alpine

# set replicas without writing a patch
replicas:
  - name: checkout
    count: 10

# annotate everything
commonAnnotations:
  team: payments

# append to an existing base
components:
  - ../../components/monitoring
  - ../../components/istio
```

**Components** are reusable, optional feature bundles — "add monitoring", "add mTLS" — that overlays can opt into. Very useful once you have more than a handful of overlays.

---

## Debugging

```bash
kubectl kustomize overlays/prod                       # render, apply nothing
kubectl kustomize overlays/prod | kubectl apply --dry-run=server -f -
kubectl diff -k overlays/prod                         # what would change
kubectl apply -k overlays/prod

# compare two environments
diff <(kubectl kustomize overlays/staging) <(kubectl kustomize overlays/prod)
```

| Symptom | Cause |
|---|---|
| Patch has no effect | `metadata.name`/`kind` in the patch does not match the target |
| `field is immutable` on apply | `commonLabels` injected into the selector — use `labels` + `includeSelectors: false` |
| ConfigMap not found | The hash suffix changed but something references the old fixed name |
| `no matches for Id` | Wrong `group`/`version`/`kind` in a JSON-patch target |
| Duplicate resources | The same resource included via two paths |
| Remote base changed unexpectedly | Unpinned `?ref=` |

> [!TIP]
> **`diff <(kubectl kustomize overlays/staging) <(kubectl kustomize overlays/prod)` is a genuinely great habit.** It answers "how does prod actually differ from staging?" in one command — the question that causes most "it worked in staging" incidents (Lesson [44](../04-expert/44-multi-env.md)).

---

## Helm vs Kustomize, decided

| Use Kustomize when | Use Helm when |
|---|---|
| The YAML is yours | Distributing to others |
| You want readable, greppable files | You need conditionals and loops |
| Differences between environments are small | Differences are structural |
| You want it built into kubectl | You need release history and rollback |
| You are doing GitOps (rendered manifests) | You are installing third-party software |

**The common production combination:**
```yaml
# kustomization.yaml — patch a rendered Helm chart
helmCharts:
  - name: ingress-nginx
    repo: https://kubernetes.github.io/ingress-nginx
    version: 4.11.0
    releaseName: ingress-nginx
    namespace: ingress-nginx
    valuesFile: values.yaml

patches:
  - path: add-our-annotations.yaml      # things the chart does not expose
```
(Needs `kubectl kustomize --enable-helm`.)

This is a genuinely good pattern: Helm for the third-party package, Kustomize for the last-mile customisation the chart author did not anticipate.

---

## Try it yourself

**1. Build a base.**
```bash
mkdir -p kdemo/base kdemo/overlays/dev kdemo/overlays/prod
cd kdemo

cat > base/deployment.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector: {matchLabels: {app: web}}
  template:
    metadata: {labels: {app: web}}
    spec:
      containers:
        - name: web
          image: nginx:1.25
          ports: [{containerPort: 80}]
          resources:
            requests: {cpu: 50m, memory: 64Mi}
EOF

cat > base/service.yaml <<'EOF'
apiVersion: v1
kind: Service
metadata: {name: web}
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 80}]
EOF

cat > base/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
  - service.yaml
EOF

kubectl kustomize base
```

**2. A dev overlay.**
```bash
cat > overlays/dev/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: dev
namePrefix: dev-
resources:
  - ../../base
labels:
  - pairs: {environment: dev}
    includeSelectors: false
images:
  - name: nginx
    newTag: 1.25-alpine
configMapGenerator:
  - name: app-config
    literals:
      - LOG_LEVEL=debug
EOF

kubectl kustomize overlays/dev
```
Note the ConfigMap's name has a hash suffix, and everything is prefixed `dev-`.

**3. A prod overlay with a patch.**
```bash
cat > overlays/prod/resources-patch.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata: {name: web}
spec:
  template:
    spec:
      containers:
        - name: web
          resources:
            requests: {cpu: 500m, memory: 512Mi}
            limits: {memory: 1Gi}
EOF

cat > overlays/prod/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: prod
namePrefix: prod-
resources:
  - ../../base
labels:
  - pairs: {environment: production}
    includeSelectors: false
images:
  - name: nginx
    newTag: 1.27
replicas:
  - name: web
    count: 5
patches:
  - path: resources-patch.yaml
configMapGenerator:
  - name: app-config
    literals:
      - LOG_LEVEL=warn
EOF

kubectl kustomize overlays/prod
```

**4. Diff the two environments — the killer feature.**
```bash
diff <(kubectl kustomize overlays/dev) <(kubectl kustomize overlays/prod)
```
Every difference between dev and prod, in one screen.

**5. Watch the config hash change.**
```bash
kubectl kustomize overlays/prod | grep -E "name: prod-app-config"
sed -i.bak 's/LOG_LEVEL=warn/LOG_LEVEL=error/' overlays/prod/kustomization.yaml
kubectl kustomize overlays/prod | grep -E "name: prod-app-config"
```
**The hash changed, in both the ConfigMap and the reference.** Applying this produces an automatic rolling update — no `rollout restart` needed.

**6. Apply it for real.**
```bash
kubectl create namespace prod --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -k overlays/prod
kubectl -n prod get all,configmap
```

**7. Clean up.**
```bash
kubectl delete -k overlays/prod
cd .. && rm -rf kdemo
```

---

## Recap

| Concept | One line |
|---|---|
| Base | Valid, deployable YAML with no placeholders |
| Overlay | Base + patches for one environment |
| Strategic merge patch | A partial object; lists merge by key (containers by name) |
| JSON 6902 patch | Precise `op`/`path`/`value` edits |
| Selector-targeted patches | Patch every resource matching a label — fleet-wide changes |
| `configMapGenerator` | Appends a content hash; **auto-triggers rollouts** |
| `commonLabels` | Injects into selectors — use `labels` + `includeSelectors: false` |
| `images` / `replicas` | Change tags and counts with no patch |
| Components | Reusable optional feature bundles |
| Built into kubectl | `kubectl apply -k`, `kubectl kustomize`, `kubectl diff -k` |
| Best combination | Helm for third-party, Kustomize for yours |

---

## Check yourself

1. Why does `commonLabels` break existing Deployments?
2. How does Kustomize make config changes trigger a rollout automatically?
3. When would you use a JSON 6902 patch over a strategic merge patch?
4. How do you see exactly how prod differs from staging?

<details>
<summary><strong>Answers</strong></summary>

1. It injects the labels into `spec.selector.matchLabels` as well as `metadata.labels`. Deployment selectors are **immutable**, so applying it to an existing Deployment is rejected with `field is immutable`. Use the newer `labels:` field with `includeSelectors: false` — it labels the objects without touching selectors.
2. `configMapGenerator` appends a hash of the content to the ConfigMap's **name**, and rewrites every reference to it. Changing the config changes the name, which changes the pod template, which changes the pod-template hash, which makes the Deployment create a new ReplicaSet — an ordinary rolling update, triggered automatically.
3. When you need positional or list-index precision that strategic merge cannot express: removing a specific element by index, appending to a list with `/-`, or patching a resource type Kustomize has no merge-key knowledge of (a CRD). Also when you want to patch many resources at once via `target.labelSelector`.
4. `diff <(kubectl kustomize overlays/staging) <(kubectl kustomize overlays/prod)`. Both render to plain YAML, so a plain diff shows every real difference — the fastest way to answer "why did this work in staging but not prod?"

</details>

---

[← Previous: Helm](32-helm.md) · [All Lessons](../../index.md) · [Next: Logging →](34-logging.md)
