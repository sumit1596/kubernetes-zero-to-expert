# Lesson 32 — Helm, Basics to Advanced

[← Previous: Pod Security](31-pod-security.md) · [All Lessons](../../index.md) · [Next: Kustomize →](33-kustomize.md)

---

> **In one sentence:** Helm turns a folder of near-identical YAML files into one parameterised package you can install, upgrade, roll back and share.

**What you will learn**

- Charts, values, templates, releases
- The template language and the functions you will actually use
- Hooks, dependencies, library charts
- When Helm is the wrong tool

---

## The problem

You have 40 microservices. Their Deployments differ only in name, image, port and replica count. You copy 40 nearly identical files. Then you need to add a `securityContext` to all of them.

**Helm makes that one template plus 40 values files.**

| Term | Meaning |
|---|---|
| **Chart** | The package — templates plus default values |
| **Values** | The parameters that fill in the templates |
| **Release** | One installation of a chart, with a name and a revision history |
| **Repository** | A server hosting charts |

---

## Chart structure

```
mychart/
├── Chart.yaml            # metadata: name, version, dependencies
├── values.yaml           # DEFAULT values
├── values.schema.json    # optional: JSON Schema validation of values
├── templates/
│   ├── deployment.yaml
│   ├── service.yaml
│   ├── ingress.yaml
│   ├── hpa.yaml
│   ├── _helpers.tpl      # reusable named templates (underscore = not rendered)
│   └── NOTES.txt         # printed after install
├── charts/               # vendored subcharts
└── .helmignore
```

```bash
helm create mychart      # scaffolds a complete, working example — read it
```

**`Chart.yaml`:**
```yaml
apiVersion: v2
name: checkout
description: The checkout service
type: application
version: 1.2.0           # the CHART version — bump on any chart change
appVersion: "2.3.1"      # the APP version — informational
dependencies:
  - name: redis
    version: "18.x.x"
    repository: https://charts.bitnami.com/bitnami
    condition: redis.enabled    # only install if values say so
```

> [!IMPORTANT]
> `version` and `appVersion` are different and both matter. `version` identifies the *chart* and must be bumped whenever you change templates — chart repositories key on it, and Argo CD/Flux detect changes by it. `appVersion` is metadata describing which release of your software the chart's defaults target.

---

## Templates

Go templates plus the Sprig function library.

```yaml
# templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "checkout.fullname" . }}
  labels:
    {{- include "checkout.labels" . | nindent 4 }}
spec:
  {{- if not .Values.autoscaling.enabled }}
  replicas: {{ .Values.replicaCount }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "checkout.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      annotations:
        # any config change forces a rollout (Lesson 15)
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
      labels:
        {{- include "checkout.selectorLabels" . | nindent 8 }}
    spec:
      serviceAccountName: {{ include "checkout.serviceAccountName" . }}
      {{- with .Values.podSecurityContext }}
      securityContext:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - name: http
              containerPort: {{ .Values.service.targetPort }}
          {{- with .Values.env }}
          env:
            {{- toYaml . | nindent 12 }}
          {{- end }}
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
```

### The syntax you must know

| Syntax | Meaning |
|---|---|
| `{{ .Values.x }}` | A value from `values.yaml` or `--set` |
| `{{ .Release.Name }}` | The release name |
| `{{ .Chart.Name }}` `{{ .Chart.Version }}` | Chart metadata |
| `{{ .Capabilities.KubeVersion }}` | The cluster's version |
| `{{- ` / ` -}}` | Trim whitespace before / after |
| `\| nindent 4` | Indent every line by 4 (use with `include`/`toYaml`) |
| `\| indent 4` | Indent all but the first line |
| `\| quote` | Wrap in quotes |
| `\| default "x"` | Fallback value |
| `\| toYaml` | Render a structure as YAML |
| `include "name" .` | Call a named template (composable) |
| `required "msg" .Values.x` | Fail the render if unset |

> [!TIP]
> **`nindent` vs `indent`:** `nindent N` adds a newline *then* indents every line by N. `indent N` indents without the leading newline. Because you almost always write `key:` then the block on the next line, **`nindent` is nearly always the one you want**. Getting this wrong produces YAML that is subtly, invisibly misindented.

### `_helpers.tpl`

```
{{/* The fully qualified name, truncated to 63 chars for DNS */}}
{{- define "checkout.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "checkout.selectorLabels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "checkout.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "checkout.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}
```

> [!WARNING]
> **`trunc 63` is not decoration.** Kubernetes names are DNS labels, capped at 63 characters. A long release name plus a long chart name silently produces an invalid name and a confusing API error. Every generated chart includes this; do not remove it.
>
> Note also that `selectorLabels` deliberately excludes the version — because selectors are **immutable** (Lesson [13](../01-beginner/13-labels-selectors.md)). Putting `app.kubernetes.io/version` in the selector would make every version bump require deleting the Deployment.

---

## Values

```yaml
# values.yaml — the defaults
replicaCount: 3

image:
  repository: myrepo/checkout
  tag: ""                       # defaults to .Chart.AppVersion
  pullPolicy: IfNotPresent

service:
  type: ClusterIP
  port: 80
  targetPort: 8000

resources:
  requests: {cpu: 100m, memory: 256Mi}
  limits:   {memory: 512Mi}

autoscaling:
  enabled: false
  minReplicas: 3
  maxReplicas: 20
  targetCPUUtilizationPercentage: 70

podSecurityContext:
  runAsNonRoot: true
  runAsUser: 1001
  fsGroup: 1001
  seccompProfile: {type: RuntimeDefault}

ingress:
  enabled: false
  className: nginx
  hosts: []
```

**Precedence, lowest to highest:**
```
chart values.yaml  <  parent chart values  <  -f file1  <  -f file2  <  --set
```

```bash
helm install checkout ./checkout \
  -f values-prod.yaml \
  --set image.tag=2.3.2 \
  --set-string replicaCount=5 \
  --set-file config=./config.json
```

> [!TIP]
> Use `--set-string` for anything that must stay a string. `--set version=3.10` becomes the number 3.1 (Lesson 3's trap, in a new costume). `--set-string version=3.10` is safe.

---

## Release lifecycle

```bash
helm install checkout ./checkout -n prod --create-namespace
helm upgrade checkout ./checkout -n prod -f values-prod.yaml
helm upgrade --install checkout ./checkout -n prod        # idempotent — use in CI
helm list -n prod
helm history checkout -n prod
helm rollback checkout 3 -n prod
helm uninstall checkout -n prod --keep-history
helm status checkout -n prod
```

**The flags that matter in CI:**
```bash
helm upgrade --install checkout ./checkout \
  -n prod \
  --atomic \                # roll back automatically if the upgrade fails
  --wait \                  # wait for resources to be Ready
  --timeout 10m \
  --create-namespace
```

> [!IMPORTANT]
> **`--atomic` is the single most valuable Helm flag.** Without it, a failed upgrade leaves you half-migrated — some objects updated, some not, and a release marked `failed` that blocks the next upgrade. With it, Helm automatically rolls back to the previous revision on any failure. Always use it in automation.

**Debugging without touching the cluster:**
```bash
helm template checkout ./checkout -f values-prod.yaml       # render locally
helm install checkout ./checkout --dry-run --debug          # render + validate against the API
helm lint ./checkout
helm diff upgrade checkout ./checkout                       # plugin: helm-diff — install it
helm get manifest checkout -n prod                          # what is actually deployed
helm get values checkout -n prod                            # the values in effect
```

> [!TIP]
> **`helm diff upgrade` is essential.** `helm plugin install https://github.com/databus23/helm-diff`. It shows exactly what would change before you change it — the Helm equivalent of `terraform plan`. Never run a production upgrade without it.

Helm stores release state as a **Secret** in the release namespace (`sh.helm.release.v1.<name>.v<rev>`), gzipped and base64-encoded. That is why `helm list` needs cluster access, and why deleting those Secrets breaks Helm's history.

---

## Hooks

Run resources at specific points in the release lifecycle.

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ include "checkout.fullname" . }}-migrate
  annotations:
    "helm.sh/hook": pre-upgrade,pre-install
    "helm.sh/hook-weight": "-5"                       # lower runs first
    "helm.sh/hook-delete-policy": before-hook-creation,hook-succeeded
spec:
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          command: ["python", "manage.py", "migrate"]
```

| Hook | Runs |
|---|---|
| `pre-install` / `post-install` | Around the first install |
| `pre-upgrade` / `post-upgrade` | Around each upgrade |
| `pre-delete` / `post-delete` | Around uninstall |
| `pre-rollback` / `post-rollback` | Around rollback |
| `test` | On `helm test` |

`hook-delete-policy` values: `before-hook-creation` (default), `hook-succeeded`, `hook-failed`.

> [!WARNING]
> **A failed hook fails the release.** A `pre-upgrade` migration Job that errors aborts the upgrade — which is correct, but means a flaky migration blocks all deploys. Set `backoffLimit: 1` and make migrations idempotent (Lesson [21](../02-intermediate/21-jobs-cronjobs.md)).

---

## Dependencies and library charts

```yaml
# Chart.yaml
dependencies:
  - name: redis
    version: "18.x.x"
    repository: https://charts.bitnami.com/bitnami
    condition: redis.enabled
    alias: cache
```

```bash
helm dependency update ./checkout     # downloads into charts/, writes Chart.lock
helm dependency build ./checkout      # installs exactly what Chart.lock says
```

Configure a subchart by nesting its values:
```yaml
redis:
  enabled: true
  auth: {enabled: true}
  master: {persistence: {size: 8Gi}}

global:                # available to ALL subcharts as .Values.global
  imageRegistry: myregistry.example.com
```

**Library charts** — templates only, never installed directly. The answer to "40 services, one chart":

```yaml
# common/Chart.yaml
apiVersion: v2
name: common
type: library         # ← cannot be installed; only imported
version: 1.0.0
```

```
{{/* common/templates/_deployment.tpl */}}
{{- define "common.deployment" -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "common.fullname" . }}
spec:
  replicas: {{ .Values.replicaCount }}
  ...
{{- end }}
```

Each service chart then becomes three lines:
```
{{- include "common.deployment" . -}}
```

This is how mature platform teams manage hundreds of services: **one library chart owned by the platform team, tiny values-only charts owned by application teams.** Adding `securityContext` everywhere becomes one commit in one place.

---

## Helm vs Kustomize

| | Helm | Kustomize |
|---|---|---|
| Approach | Templating | Patching real YAML |
| Learning curve | Steeper (Go templates) | Gentler |
| Packaging/sharing | Excellent — repositories, versions | None built in |
| Conditionals/loops | Full | Very limited |
| Release management | Built in (history, rollback) | None |
| Built into kubectl | No | **Yes** (`kubectl apply -k`) |
| Debuggability | `helm template` needed to see the YAML | Files are already YAML |

> [!TIP]
> **They are not mutually exclusive**, and a common combination is best of both: use Helm for third-party software (Prometheus, cert-manager, ingress-nginx — where the chart is the distribution mechanism), and Kustomize for your own applications (where readable, greppable YAML wins). Argo CD supports both, including Kustomize patches applied on top of a rendered Helm chart.

---

## How the reference repo relates to Helm

Worth noting because it is an unusual and instructive case. The platform does **not** use Helm to template — it uses Ansible + Jinja2, which solves the same problem. But every generated object carries:

```yaml
labels:
  app.kubernetes.io/managed-by: Helm
annotations:
  meta.helm.sh/release-name: <service>-<env>
  meta.helm.sh/release-namespace: <env>
```

These are the exact labels and annotations Helm uses to claim ownership of an existing object. Adding them to Ansible-created resources lets a Helm-based platform (Devtron, in this case) **adopt** them without deleting and recreating anything — a zero-downtime migration from one deployment system to another.

That is a genuinely clever technique worth remembering: if you ever need to move existing resources under Helm management, stamp them with these three fields first and `helm upgrade --install` will adopt rather than conflict.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| `indent` where `nindent` is needed | Subtly broken YAML |
| Not bumping `version` | Chart repos and GitOps tools do not see the change |
| `--set version=3.10` | Becomes 3.1 — use `--set-string` |
| No `--atomic` in CI | Half-applied failed upgrades block future deploys |
| Version in `selectorLabels` | Immutable selector; every bump needs a recreate |
| Secrets in `values.yaml` in Git | Leaked credentials |
| Forgetting `trunc 63` | Invalid names for long releases |
| Skipping `helm diff` | Surprise production changes |
| `helm upgrade` without `--wait` | CI reports success before pods are ready |

---

## Try it yourself

**1. Create and inspect a chart.**
```bash
helm create demo
tree demo 2>/dev/null || find demo -type f
helm lint demo
helm template demo ./demo | head -50
```

**2. See how values change the output.**
```bash
helm template demo ./demo --set replicaCount=5 | grep -A2 "replicas:"
helm template demo ./demo --set ingress.enabled=true | grep -A5 "kind: Ingress"
helm template demo ./demo --set autoscaling.enabled=true | grep -c "replicas:"
```
Notice: with autoscaling on, `replicas` disappears from the Deployment — the `{{- if not .Values.autoscaling.enabled }}` guard from Lesson 26, in action.

**3. Install, upgrade, roll back.**
```bash
helm install demo ./demo --wait
helm list
kubectl get all -l app.kubernetes.io/instance=demo

helm upgrade demo ./demo --set replicaCount=4 --wait --atomic
helm history demo
kubectl get deploy -l app.kubernetes.io/instance=demo

helm rollback demo 1 --wait
helm history demo
kubectl get deploy -l app.kubernetes.io/instance=demo
```

**4. Watch `--atomic` save you.**
```bash
helm upgrade demo ./demo \
  --set image.repository=does-not-exist/nope \
  --set image.tag=v9 \
  --atomic --timeout 60s
echo "exit code: $?"
helm history demo
kubectl get pods -l app.kubernetes.io/instance=demo
```
Expected: the upgrade fails, Helm **automatically rolls back**, and the healthy pods are still running. `helm history` shows the failed revision followed by a rollback.

**5. Look at Helm's state storage.**
```bash
kubectl get secrets -l owner=helm
kubectl get secret -l owner=helm -o jsonpath='{.items[0].metadata.name}{"\n"}'
```

**6. Install a real third-party chart.**
```bash
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update
helm show values bitnami/redis | head -40
helm template myredis bitnami/redis --set architecture=standalone | grep "^kind:" | sort | uniq -c
```

**7. Clean up.**
```bash
helm uninstall demo
rm -rf demo
```

---

## Recap

| Concept | One line |
|---|---|
| Chart | The package: templates + default values |
| Release | One named installation, with history |
| `values.yaml` | Defaults; overridden by `-f` then `--set` |
| `nindent` | Almost always what you want over `indent` |
| `include` | Call a named template; composable |
| `_helpers.tpl` | Shared naming and labels |
| `checksum/config` annotation | Config changes trigger a rollout |
| Hooks | Run Jobs at lifecycle points; a failed hook fails the release |
| Library chart | Templates shared across many service charts |
| `--atomic --wait` | The two flags every CI upgrade needs |
| `helm diff upgrade` | See changes before applying — install the plugin |
| State | Stored as Secrets in the release namespace |

---

## Check yourself

1. Why does `helm upgrade` sometimes not change anything even though you edited a template?
2. What does `--atomic` do and why does it matter?
3. Why must `selectorLabels` exclude the app version?
4. When would you use a library chart?

<details>
<summary><strong>Answers</strong></summary>

1. Most often you are installing from a **chart repository** and did not bump `version` in `Chart.yaml` — the client resolves the cached chart of the same version. (From a local path, Helm reads the files fresh, so check instead that the change actually renders: `helm template` and diff it.) Bump `version` on every chart change.
2. On any failure during the upgrade, Helm automatically rolls back to the previous revision. Without it, a failed upgrade leaves the release in a `failed` state with some objects updated and some not, and the next `helm upgrade` refuses to run until you intervene. It makes deploys transactional.
3. `spec.selector.matchLabels` is **immutable** on a Deployment. If the version were part of it, every version bump would change the selector, the API server would reject the upgrade, and you would have to delete and recreate the Deployment — downtime on every release. Version belongs in `labels` (the non-selector ones) and annotations.
4. When many charts share the same structure — a platform with dozens of similar microservices. The library chart holds the Deployment/Service/Ingress/HPA templates; each service chart is a `values.yaml` plus a few `include` lines. Platform-wide changes (adding a `securityContext`, a new label scheme) become one commit instead of forty.

</details>

---

[← Previous: Pod Security](31-pod-security.md) · [All Lessons](../../index.md) · [Next: Kustomize →](33-kustomize.md)
