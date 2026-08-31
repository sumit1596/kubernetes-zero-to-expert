# Lesson 44 — Multi-Environment: dev, stage, prod

[← Previous: Cost Optimization](43-cost.md) · [All Lessons](../../index.md) · [Next: Security Hardening →](45-security-hardening.md)

---

> **In one sentence:** The goal is not "three environments" — it is that what you tested is what you ship, and that the differences between environments are few, deliberate and visible.

**What you will learn**

- Four isolation models, honestly compared
- Promotion: the same artefact, everywhere
- Managing config divergence
- Ephemeral preview environments

---

## Four models

### 1. Namespace per environment (one cluster)

```
cluster
├── namespace: dev
├── namespace: staging
└── namespace: prod
```

| Pro | Con |
|---|---|
| Cheapest — one control plane | **No kernel or node isolation** |
| Simple, one kubeconfig | A dev pod can evict prod pods |
| Fast to set up | One cluster upgrade affects everything |
| | Namespaces do not block traffic (Lesson [12](../01-beginner/12-namespaces.md)) |

> [!CAUTION]
> **Do not put production in the same cluster as development.** A dev pod with a memory leak triggers node pressure and the kubelet evicts *whichever* pods are cheapest — possibly production ones (Lesson [22](../02-intermediate/22-resources.md)). A dev pod can reach production Services by default (Lesson [30](../03-advanced/30-network-policies.md)). And a botched cluster upgrade takes everything at once.
>
> Namespaces are for organisation and quota. They are not an isolation boundary.

### 2. Cluster per environment ← the common answer

```
cluster-dev      cluster-staging      cluster-prod
```

| Pro | Con |
|---|---|
| **Real isolation** — nodes, network, control plane | ~$70/month per control plane, plus nodes |
| Test cluster upgrades safely in dev first | More to manage |
| Blast radius bounded per environment | Config must be kept in sync deliberately |
| Different RBAC and policy per environment | |

### 3. Cluster per environment, per region

For regulated or global systems. Multiply the above.

### 4. Hybrid — dev shared, prod isolated

```
cluster-nonprod              cluster-prod
├── namespace: dev-alice     └── namespace: prod
├── namespace: dev-bob
├── namespace: ci-pr-1234
└── namespace: staging
```

> [!TIP]
> **The hybrid is the sweet spot for most organisations.** One non-production cluster hosts many cheap, ephemeral namespaces — per-developer, per-pull-request, plus staging — while production gets its own cluster with strict RBAC and policy. You get real isolation where it matters and low cost where it does not.
>
> The reference platform uses exactly this shape: production on its own cluster, and named staging environments as separate namespaces on a shared cluster, each with hostnames prefixed by the environment name.

---

## The promotion rule

**Build once. Promote the same artefact.**

```
   commit a3f9c21
        │
        ▼ build ONCE
   registry/checkout:a3f9c21   ← the immutable artefact
        │
        ├──► dev      (automatic on merge)
        ├──► staging  (automatic, after dev smoke tests)
        └──► prod     (manual approval)
```

> [!IMPORTANT]
> **Never rebuild per environment.** If staging builds from `main` and production builds from a release branch, you have shipped something you never tested. Rebuilding also introduces drift from base-image updates and dependency resolution between the two builds. The image that passed staging must be byte-identical to the one that reaches production.

Promotion is a **config change**, not a build:

```bash
cd overlays/prod
kustomize edit set image checkout=$REGISTRY/checkout:a3f9c21
git commit -am "promote checkout a3f9c21 to prod"
git push
# GitOps takes it from here (Lesson 39)
```

---

## Managing divergence

The differences between environments should be **few and explicit**.

```
manifests/
├── base/                          ← identical everywhere
│   └── checkout/
│       ├── deployment.yaml
│       ├── service.yaml
│       └── kustomization.yaml
└── overlays/
    ├── dev/
    │   ├── kustomization.yaml     ← replicas 1, debug logging, small resources
    │   └── patches/
    ├── staging/
    │   ├── kustomization.yaml     ← replicas 2, prod-like resources
    │   └── patches/
    └── prod/
        ├── kustomization.yaml     ← HPA, PDB, network policies, big resources
        └── patches/
```

**What should legitimately differ:**

| Setting | dev | staging | prod |
|---|---|---|---|
| Replicas | 1 | 2 | HPA 3–30 |
| Resources | Tiny | ~Production | Measured |
| Log level | debug | info | info |
| HPA | No | Yes (small) | Yes |
| PDB | No | Yes | Yes |
| Network policies | Permissive | **Same as prod** | Strict |
| Pod Security | `warn` | `enforce: baseline` | `enforce: restricted` |
| Database | Shared small instance | Own instance | Multi-AZ HA |
| Hostnames | `dev.api.example.com` | `stg.api.example.com` | `api.example.com` |

**What should NOT differ:**

- The container image (same digest)
- The application code path
- Feature flags that change behaviour under test
- Ingress path structure
- Probe configuration
- Security context

> [!IMPORTANT]
> **Keep staging's security posture identical to production.** If staging is permissive and production is `restricted`, every hardening problem is discovered in production. The whole point of staging is to fail there instead. Diverge on *size*, never on *policy*.

**Audit the divergence regularly:**
```bash
diff <(kubectl kustomize overlays/staging) <(kubectl kustomize overlays/prod)
```
Every line of output should be a difference you can justify. Run this in CI and comment it on pull requests — it makes drift impossible to accumulate quietly.

---

## Secrets across environments

> [!CAUTION]
> **Never share credentials between environments.** A staging leak must not compromise production. Separate database users, separate API keys, separate cloud roles, separate everything. This is one of the most common real-world findings in security reviews.

With External Secrets (Lesson [16](../02-intermediate/16-secrets.md)), the manifest is identical and the *path* differs:

```yaml
spec:
  data:
    - secretKey: password
      remoteRef:
        key: "{{ .Values.environment }}/checkout/db"   # dev/... staging/... prod/...
```

The reference platform does the same thing with Vault: `generate_config_vault_k8s` is called with the environment name, and each environment reads its own path.

---

## Ephemeral preview environments

The highest-leverage environment strategy available today: **one environment per pull request**, created on open and destroyed on merge.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata: {name: pr-previews, namespace: argocd}
spec:
  generators:
    - pullRequest:
        github:
          owner: myorg
          repo: myapp
          labels: [preview]         # only PRs labelled "preview"
        requeueAfterSeconds: 60
  template:
    metadata:
      name: 'preview-{{number}}'
    spec:
      project: previews
      source:
        repoURL: https://github.com/myorg/manifests.git
        targetRevision: main
        path: overlays/preview
        kustomize:
          namePrefix: 'pr-{{number}}-'
          images:
            - 'checkout=registry/checkout:{{head_sha}}'
      destination:
        server: https://kubernetes.default.svc
        namespace: 'preview-{{number}}'
      syncPolicy:
        automated: {prune: true, selfHeal: true}
        syncOptions: [CreateNamespace=true]
```

Open a PR → a full environment appears at `pr-1234.preview.example.com`. Merge or close → it is destroyed.

**Why it is transformative:** reviewers click a link instead of imagining the change; QA tests real behaviour before merge; designers see the actual UI; and the "works on my machine" conversation disappears entirely.

**Making it affordable:**
```yaml
# scale to zero when idle (Lesson 27)
apiVersion: http.keda.sh/v1alpha1
kind: HTTPScaledObject
spec:
  scaledownPeriod: 1800
  replicas: {min: 0, max: 1}
```
```yaml
# hard cap per preview namespace
apiVersion: v1
kind: ResourceQuota
metadata: {name: preview-quota}
spec:
  hard:
    requests.cpu: "4"
    requests.memory: 8Gi
    pods: "20"
```
Plus a CronJob deleting namespaces older than 7 days, in case something escapes cleanup.

---

## Environment parity, and its limits

The Twelve-Factor ideal is "keep dev, staging and production as similar as possible". In practice:

| Difference | Acceptable? |
|---|---|
| Fewer replicas | ✅ Yes |
| Smaller resource requests | ✅ Yes |
| Smaller database instance | ✅ Yes |
| Different log level | ✅ Yes |
| **Different database engine or version** | ❌ **No** — different query planners, different bugs |
| **SQLite in dev, Postgres in prod** | ❌ **No** — the classic parity failure |
| **Mocked third-party services** | ⚠️ Use a recorded/sandbox instance instead |
| **No TLS in staging** | ❌ No — certificate problems are discovered in production |
| **Different Kubernetes version** | ⚠️ Only deliberately, to test an upgrade |

> [!TIP]
> **Test cluster upgrades in dev, then staging, then production — with at least a week between each.** Some incompatibilities only appear under sustained load or on a specific workload. Skipping straight from dev to production is how removed API versions and subtly changed defaults reach customers.

**The honest limits of parity:** staging never has production's *data volume*, *traffic pattern*, or *third-party rate limits*. So some classes of bug can only be found in production — which is exactly why canary deploys (Lesson [24](../02-intermediate/24-rollouts.md)), good observability (Lesson [35](../03-advanced/35-metrics.md)) and fast rollback matter. Parity reduces risk; it does not eliminate it.

---

## How the reference platform does it

Worth studying because it handles many environments with one codebase.

**Two catalogs:** `group_vars/services_k8s` (production) and `group_vars/services_stag_k8s` (staging), each listing every service with its own resources, HPA bounds and hosts. Shared defaults live in `group_vars/common` as `default_*` values.

**One set of templates**, with the environment as a variable:

```yaml
# replicas: production uses the HPA max, non-prod uses 1
{% if env == "prod" %}
  replicas: {{ item.hpa["max_rep"] }}
{% else %}
  replicas: 1
{% endif %}

# images: production by version, staging by git revision
{% if env == "prod" %}
  image: {{ ecr }}/{{ service }}:{{ repo_version }}
{% else %}
  image: {{ ecr }}/staging:{{ service }}_{{ git_revision }}
{% endif %}

# HPA bounds differ per environment
{% if env == 'prod' %}
  minReplicas: {{ hpa.min_rep }}          # default 3
{% else %}
  minReplicas: {{ hpa.non_prod_min_rep }} # default 1
{% endif %}

# hostnames are prefixed with the environment name
- host: {{ key if env == 'prod' else env_name + '.' + key }}
```

**What is good here:**
- One template, N environments — no copy-paste drift in the *structure*
- Environment-aware defaults (`non_prod_min_rep: 1`, `min_rep: 3`) so non-prod is automatically cheap
- Named staging environments (`env_name`) allow many parallel staging namespaces, each with its own hostnames
- Per-service `night_min_rep` for cost control (Lesson [43](./43-cost.md))

**Where it costs something:**
- Two separate catalogs means a service can drift between them — a new probe or resource change applied to one and forgotten in the other. A single catalog with per-environment overrides would make divergence explicit and diffable.
- Staging images are built separately from production images (`staging:<svc>_<sha>` vs `<svc>:<version>`), which weakens the "promote the same artefact" guarantee. Building one image and promoting it by tag would be a meaningful improvement.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Prod and dev in one cluster | Dev can evict prod; a dev pod can reach prod |
| Rebuilding per environment | You did not test what you shipped |
| Staging much smaller than prod | Load and resource bugs found in production |
| Shared secrets across environments | A staging leak compromises production |
| Different DB engine in dev | Parity failure; bugs found late |
| Permissive staging, strict prod | Every policy problem lands in production |
| No preview environments | Slow reviews, "works on my machine" |
| Divergence nobody audits | Environments silently drift apart |
| Skipping staging for upgrades | Cluster upgrade breaks production |

---

## Try it yourself

**1. Build a base and three overlays** (from Lesson 33, extended).
```bash
mkdir -p envdemo/{base,overlays/{dev,staging,prod}}
cd envdemo

cat > base/deployment.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata: {name: app}
spec:
  replicas: 1
  selector: {matchLabels: {app: app}}
  template:
    metadata: {labels: {app: app}}
    spec:
      containers:
        - name: app
          image: nginx:1.25
          ports: [{containerPort: 80, name: http}]
          resources:
            requests: {cpu: 50m, memory: 64Mi}
          readinessProbe:
            httpGet: {path: /, port: http}
            periodSeconds: 5
EOF

cat > base/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [deployment.yaml]
EOF

for env in dev staging prod; do
cat > overlays/$env/kustomization.yaml <<EOF
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: $env
resources: [../../base]
labels:
  - pairs: {environment: $env}
    includeSelectors: false
configMapGenerator:
  - name: app-config
    literals: [ENVIRONMENT=$env]
EOF
done

# environment-specific differences
cat >> overlays/dev/kustomization.yaml <<'EOF'
replicas: [{name: app, count: 1}]
EOF

cat >> overlays/staging/kustomization.yaml <<'EOF'
replicas: [{name: app, count: 2}]
EOF

cat >> overlays/prod/kustomization.yaml <<'EOF'
replicas: [{name: app, count: 6}]
patches:
  - patch: |-
      apiVersion: apps/v1
      kind: Deployment
      metadata: {name: app}
      spec:
        template:
          spec:
            containers:
              - name: app
                resources:
                  requests: {cpu: 500m, memory: 512Mi}
                  limits: {memory: 1Gi}
EOF
```

**2. Audit the divergence — the habit that prevents drift.**
```bash
echo "=== staging vs prod ==="
diff <(kubectl kustomize overlays/staging) <(kubectl kustomize overlays/prod)
```
Every difference should be justifiable. Anything surprising is drift.

```bash
echo "=== dev vs staging ==="
diff <(kubectl kustomize overlays/dev) <(kubectl kustomize overlays/staging)
```

**3. Deploy all three and compare.**
```bash
for env in dev staging prod; do
  kubectl create namespace $env --dry-run=client -o yaml | kubectl apply -f -
  kubectl apply -k overlays/$env
done
sleep 20
kubectl get deploy -A -l app=app -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,READY:.status.readyReplicas,DESIRED:.spec.replicas
```

**4. Simulate promotion.**
```bash
cd overlays/prod
kustomize edit set image nginx=nginx:1.27
kubectl diff -k .          # see exactly what promotion changes
kubectl apply -k .
kubectl -n prod rollout status deployment/app
cd ../..
```
Note that promotion changed **one line** — the image tag. Nothing else about production moved.

**5. Clean up.**
```bash
kubectl delete namespace dev staging prod --ignore-not-found
cd .. && rm -rf envdemo
```

---

## Recap

| Concept | One line |
|---|---|
| Namespace per env | Cheapest, **no real isolation** — never for production |
| Cluster per env | The common answer; real isolation |
| Hybrid | Shared non-prod cluster + dedicated prod cluster — usually best |
| Promotion | Build once, promote the same artefact by tag |
| Should differ | Replicas, resource size, log level, database size |
| Should NOT differ | Image, code path, probes, **security policy** |
| Secrets | Never shared across environments |
| Preview environments | One per PR; transformative for review quality |
| Parity limits | Data volume, traffic patterns and third-party limits never match |
| Drift audit | `diff <(kustomize staging) <(kustomize prod)` in CI |
| Upgrades | dev → staging → prod, with time between |

---

## Check yourself

1. Why is namespace-per-environment insufficient for production?
2. Why must you not rebuild the image per environment?
3. What is the one thing staging must match production on exactly?
4. What does a preview environment actually buy you?

<details>
<summary><strong>Answers</strong></summary>

1. Namespaces scope **names**, not resources, network, or the kernel. A dev pod can exhaust node memory and cause the kubelet to evict production pods; it can reach production Services by default; and a single cluster upgrade affects every environment simultaneously. Namespaces are an organisational and quota boundary, not a security or availability one.
2. Because then the artefact you tested in staging is not the artefact you ship. Two builds of the same commit can differ — base image updates, transitive dependency resolution, build-cache state. Build once, tag with the commit SHA, and promote that exact image through every environment.
3. **Security policy** — Pod Security level, network policies, RBAC shape, TLS. Diverge on *size* (replicas, resources, database instance class), never on *policy*. If staging is permissive, every hardening problem is discovered in production, which defeats the purpose of having a staging environment.
4. Reviewers interact with the real change at a URL instead of reading a diff and imagining it; QA validates before merge rather than after; and the environment is identical in shape to production, so integration problems surface early. It converts "looks good to me" into "I clicked it and it works."

</details>

---

[← Previous: Cost Optimization](43-cost.md) · [All Lessons](../../index.md) · [Next: Security Hardening →](45-security-hardening.md)
