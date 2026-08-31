# Lesson 39 — GitOps: Argo CD, Flux & Devtron

[← Previous: CI/CD](38-cicd.md) · [All Lessons](../../index.md) · [Next: Production Patterns →](../04-expert/40-production-patterns.md)

---

> **In one sentence:** GitOps means Git is the only source of truth, and an agent inside the cluster continuously makes reality match it.

**What you will learn**

- The four GitOps principles
- Argo CD and Flux, compared
- App-of-apps, sync waves, drift detection
- Where GitOps genuinely does not fit

---

## The four principles

1. **Declarative** — the whole system is described as data.
2. **Versioned and immutable** — that description lives in Git, with history.
3. **Pulled automatically** — an agent in the cluster fetches and applies it.
4. **Continuously reconciled** — the agent detects and corrects drift, forever.

If you recognise the control-loop shape from Lesson 1, that is exactly right. **GitOps is a Kubernetes controller whose desired state lives in Git.**

```
   ┌──────────┐   git push   ┌──────────┐
   │ engineer │─────────────►│   Git    │
   └──────────┘              └────┬─────┘
                                  │ agent PULLS (outbound only)
                             ┌────▼─────────────┐
                             │  Argo CD / Flux  │
                             │  in the cluster  │
                             └────┬─────────────┘
                                  │ apply + reconcile every 3 min
                             ┌────▼─────┐
                             │ cluster  │
                             └──────────┘
```

## Why pull beats push

| | Push (Lesson [38](./38-cicd.md)) | Pull (GitOps) |
|---|---|---|
| Cluster credentials | Stored in CI | **Never leave the cluster** |
| Firewall | CI needs inbound access to the API server | Agent makes outbound calls only |
| Drift | Undetected until something breaks | Detected and corrected continuously |
| Audit | CI logs | `git log` — signed, reviewed, permanent |
| Disaster recovery | Re-run pipelines and hope | `kubectl apply` the agent; it rebuilds everything |
| Multi-cluster | N credential sets in CI | One agent per cluster |

> [!IMPORTANT]
> **The credential property is the strongest argument.** In push CD, your CI system holds production cluster credentials — and CI systems are heavily targeted. In GitOps, no external system can reach the cluster's API; the agent reaches *out* to Git. Compromising CI gets an attacker the ability to open a pull request, which a human still reviews.

---

## Argo CD

```bash
kubectl create namespace argocd
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml
kubectl -n argocd get secret argocd-initial-admin-secret \
  -o jsonpath="{.data.password}" | base64 -d; echo
kubectl port-forward -n argocd svc/argocd-server 8080:443
```

An `Application` is the unit:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: checkout
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io   # cascade delete on Application delete
spec:
  project: default

  source:
    repoURL: https://github.com/org/manifests.git
    targetRevision: main                        # branch, tag, or SHA
    path: overlays/prod

  destination:
    server: https://kubernetes.default.svc
    namespace: prod

  syncPolicy:
    automated:
      prune: true          # delete objects removed from Git
      selfHeal: true       # revert manual kubectl changes
      allowEmpty: false
    syncOptions:
      - CreateNamespace=true
      - PruneLast=true
      - ServerSideApply=true
    retry:
      limit: 5
      backoff: {duration: 5s, factor: 2, maxDuration: 3m}

  # fields Argo should NOT consider drift
  ignoreDifferences:
    - group: apps
      kind: Deployment
      jsonPointers:
        - /spec/replicas          # ← the HPA owns this (Lesson 26)
```

> [!IMPORTANT]
> **`ignoreDifferences` on `/spec/replicas` is essential whenever an HPA is involved.** Without it, the HPA scales to 12, Argo sees Git says 3, Argo sets it to 3, the HPA scales back to 12 — a permanent fight producing constant pod churn. This is one of the first problems every team hits with GitOps.

| `syncPolicy` option | Effect |
|---|---|
| `automated` | Sync without a human clicking |
| `prune: true` | Deleting from Git deletes from the cluster |
| `selfHeal: true` | Manual `kubectl edit` is reverted within minutes |
| `ServerSideApply` | Better field-ownership handling for large CRDs |

> [!CAUTION]
> **`selfHeal: true` means your emergency `kubectl scale` will be undone.** That is the point — but during an incident it is surprising. Teams should know that the fix goes in Git, or that you temporarily disable auto-sync (`argocd app set <app> --sync-policy none`) first.

### App-of-apps

One Application whose source is a directory of Applications. Bootstrapping a whole cluster becomes a single `kubectl apply`.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata: {name: root, namespace: argocd}
spec:
  source:
    repoURL: https://github.com/org/manifests.git
    path: applications          # a directory full of Application manifests
    targetRevision: main
  destination: {server: https://kubernetes.default.svc, namespace: argocd}
  syncPolicy:
    automated: {prune: true, selfHeal: true}
```

### ApplicationSet — generate Applications

```yaml
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata: {name: all-services, namespace: argocd}
spec:
  generators:
    - git:
        repoURL: https://github.com/org/manifests.git
        revision: main
        directories:
          - path: services/*      # one Application per subdirectory
  template:
    metadata:
      name: '{{path.basename}}'
    spec:
      project: default
      source:
        repoURL: https://github.com/org/manifests.git
        targetRevision: main
        path: '{{path}}'
      destination:
        server: https://kubernetes.default.svc
        namespace: '{{path.basename}}'
      syncPolicy:
        automated: {prune: true, selfHeal: true}
```

Adding a service = adding a directory. **This is how you manage hundreds of services declaratively** — the same problem the reference repo solves with a service catalog and Jinja2 templates.

Other generators: `clusters` (deploy to every registered cluster), `list`, `matrix`, `pullRequest` (an ephemeral preview environment per PR — genuinely excellent).

### Sync waves and hooks

```yaml
metadata:
  annotations:
    argocd.argoproj.io/sync-wave: "-1"      # lower waves apply first
```
```yaml
# a migration Job that runs before the app syncs
metadata:
  annotations:
    argocd.argoproj.io/hook: PreSync
    argocd.argoproj.io/hook-delete-policy: HookSucceeded
```

Typical ordering: `-2` namespaces and CRDs → `-1` databases and migrations → `0` applications → `1` ingress.

```bash
argocd app list
argocd app get checkout
argocd app diff checkout           # cluster vs Git
argocd app sync checkout
argocd app history checkout
argocd app rollback checkout 12
argocd app set checkout --sync-policy none   # pause auto-sync during an incident
```

---

## Flux

Flux is a set of composable controllers rather than one application.

```bash
flux bootstrap github \
  --owner=myorg --repository=manifests \
  --branch=main --path=clusters/prod --personal
```
This commits Flux's own manifests to your repo — Flux manages itself via GitOps.

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: GitRepository
metadata: {name: manifests, namespace: flux-system}
spec:
  interval: 1m
  url: https://github.com/org/manifests
  ref: {branch: main}
---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata: {name: apps, namespace: flux-system}
spec:
  interval: 10m
  path: ./overlays/prod
  prune: true
  sourceRef: {kind: GitRepository, name: manifests}
  healthChecks:
    - apiVersion: apps/v1
      kind: Deployment
      name: checkout
      namespace: prod
  timeout: 5m
```

**Flux's standout feature: automated image updates.**

```yaml
apiVersion: image.toolkit.fluxcd.io/v1beta2
kind: ImagePolicy
metadata: {name: checkout, namespace: flux-system}
spec:
  imageRepositoryRef: {name: checkout}
  policy:
    semver: {range: '>=2.0.0 <3.0.0'}
---
apiVersion: image.toolkit.fluxcd.io/v1beta1
kind: ImageUpdateAutomation
spec:
  git:
    commit:
      author: {email: flux@example.com, name: fluxbot}
      messageTemplate: "chore: update {{range .Updated.Images}}{{println .}}{{end}}"
    push: {branch: main}
  update: {path: ./overlays/prod, strategy: Setters}
```

Flux watches the registry, finds a new matching tag, and **commits the change to Git itself** — so the Git history stays the complete record.

| | Argo CD | Flux |
|---|---|---|
| UI | Excellent, first-class | CLI-first (Weave GitOps UI is separate) |
| Model | One `Application` CRD | Composable controllers |
| Multi-tenancy | AppProjects, SSO, RBAC | Namespace + Kubernetes RBAC |
| Image automation | Argo Image Updater (separate) | **Built in** |
| Footprint | Larger | Smaller |
| Best for | Teams wanting visibility and SSO | Teams wanting minimal, composable, Git-native |

Both are CNCF Graduated. Either is a fine choice; pick based on whether you want the UI.

---

## Repository layout

**Separate application code from manifests.** This is not a stylistic preference.

```
app-repo/                    manifests-repo/
├── src/                     ├── applications/          (Argo Applications)
├── Dockerfile               ├── base/
└── .github/workflows/       │   └── checkout/
    └── build.yaml           ├── overlays/
        │                    │   ├── staging/
        │ writes the new tag │   └── prod/
        └────────────────────┴──► and infrastructure/
```

Why separate:

- A deploy does not require a code change (and vice versa)
- No CI loop: a bot commit to the app repo would retrigger the build
- Different reviewers and permissions for "change the code" vs "change production"
- One manifests repo can serve many application repos

CI updates the tag rather than deploying:
```bash
cd overlays/prod
kustomize edit set image checkout=$REGISTRY/checkout:$GIT_SHA
git commit -am "deploy checkout $GIT_SHA"
git push
# GitOps agent takes it from here
```

---

## Devtron and the reference repo

Devtron is a Kubernetes delivery platform that wraps Helm, CI/CD, RBAC and observability behind a UI and an API — a more opinionated, batteries-included alternative to assembling Argo CD plus a UI plus a dashboard yourself.

The reference platform is migrating toward it, and the migration technique is worth studying. Its Ansible templates stamp every generated object with:

```yaml
labels:
  app.kubernetes.io/managed-by: Helm
annotations:
  meta.helm.sh/release-name: <service>-<env>
  meta.helm.sh/release-namespace: <env>
```

Those three fields are exactly what Helm checks before claiming ownership of an existing object. By adding them to Ansible-created resources, a Helm-based platform can **adopt** hundreds of live services without deleting and recreating a single one — a zero-downtime migration between deployment systems.

It also generates Devtron application definitions and workflow configurations from the same service catalog (`playbooks/templates/devtron-app.j2`), so onboarding a service to the new platform is derived from the entry that already exists. That is the right way to migrate a large fleet: one source of truth, two rendering targets, cut over service by service.

> [!TIP]
> **If you ever need to bring existing resources under Helm management**, stamp them with `app.kubernetes.io/managed-by: Helm` plus the two `meta.helm.sh/*` annotations first. `helm upgrade --install` will then adopt them instead of failing with "resource already exists". This trick has saved many painful migrations.

---

## Where GitOps does not fit

Be honest about the limits.

| Problem | Reality |
|---|---|
| **Secrets** | Cannot be committed in plaintext. Needs Sealed Secrets, SOPS, or External Secrets (Lesson [16](../02-intermediate/16-secrets.md)). |
| **HPA-managed replicas** | Constant drift unless you use `ignoreDifferences`. |
| **Emergency changes** | `selfHeal` reverts your manual fix. Disable auto-sync first, or accept Git-only changes. |
| **Imperative operations** | `kubectl rollout restart`, `kubectl drain`, a manual cordon — none are declarative. |
| **Cluster bootstrap** | Something must install the agent. That first step is not GitOps. |
| **Very fast iteration** | A commit-and-wait loop is slower than `kubectl apply` for local development. |

> [!TIP]
> **A pragmatic split many teams land on:** GitOps for staging and production, direct `kubectl` in a personal dev namespace. The safety properties matter most where the risk is; the speed matters most where you are experimenting.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Manifests in the app repo | CI loops; deploy requires a code change |
| No `ignoreDifferences` for `replicas` | Permanent fight with the HPA |
| `prune: true` with a bad path | Argo deletes everything not in Git |
| Secrets committed in plaintext | Permanent exposure |
| `selfHeal` surprising the on-call | Emergency fixes silently reverted |
| No sync waves | Apps sync before their CRDs exist |
| `targetRevision: HEAD` on prod | Every merge deploys instantly, unreviewed |
| Not monitoring sync status | Failed syncs go unnoticed |

---

## Try it yourself

**1. Install Argo CD.**
```bash
kubectl create namespace argocd
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml
kubectl -n argocd rollout status deployment/argocd-server --timeout=300s
kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath="{.data.password}" | base64 -d; echo
kubectl port-forward -n argocd svc/argocd-server 8080:443
```
Open `https://localhost:8080` (accept the self-signed certificate), log in as `admin`.

**2. Deploy from a public repo.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: guestbook
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/argoproj/argocd-example-apps.git
    targetRevision: HEAD
    path: guestbook
  destination:
    server: https://kubernetes.default.svc
    namespace: guestbook
  syncPolicy:
    automated: {prune: true, selfHeal: true}
    syncOptions: [CreateNamespace=true]
EOF

sleep 30
kubectl get application -n argocd guestbook
kubectl get all -n guestbook
```

**3. Watch `selfHeal` in action — the defining GitOps behaviour.**
```bash
kubectl -n guestbook get deploy guestbook-ui -o jsonpath='{.spec.replicas}{"\n"}'
kubectl -n guestbook scale deployment guestbook-ui --replicas=5
kubectl -n guestbook get deploy guestbook-ui -o jsonpath='{.spec.replicas}{"\n"}'

echo "waiting for Argo to notice the drift..."
for i in $(seq 1 24); do
  r=$(kubectl -n guestbook get deploy guestbook-ui -o jsonpath='{.spec.replicas}')
  echo "  t=$((i*10))s replicas=$r"
  [ "$r" = "1" ] && { echo "  -> Argo reverted it"; break; }
  sleep 10
done
```
**Your manual change was undone.** Git said 1, so it is 1. This is drift correction, and it is either exactly what you want or a genuine surprise depending on the situation.

**4. See the diff view.**
```bash
kubectl -n guestbook patch deployment guestbook-ui \
  -p '{"spec":{"template":{"spec":{"containers":[{"name":"guestbook-ui","image":"nginx:1.25"}]}}}}'
sleep 5
kubectl get application guestbook -n argocd -o jsonpath='{.status.sync.status}{"\n"}'
```
Briefly `OutOfSync`, then self-healed back.

**5. Clean up.**
```bash
kubectl delete application guestbook -n argocd
kubectl delete namespace guestbook --ignore-not-found
# kubectl delete namespace argocd     # if you want it gone
```

---

## Recap

| Concept | One line |
|---|---|
| GitOps | Git is the source of truth; an in-cluster agent reconciles continuously |
| Pull > push | Cluster credentials never leave the cluster |
| Argo CD | `Application` CRD, excellent UI, ApplicationSets |
| Flux | Composable controllers, built-in image automation |
| `selfHeal` | Manual changes are reverted — by design |
| `prune` | Deleting from Git deletes from the cluster |
| `ignoreDifferences` | Required for HPA-managed `replicas` |
| Sync waves | Ordering: CRDs → databases → apps → ingress |
| ApplicationSet | Generate one Application per directory, cluster, or PR |
| Repo layout | Separate app code from manifests |
| Helm adoption trick | Stamp `managed-by: Helm` + `meta.helm.sh/*` to adopt existing objects |
| Limits | Secrets, HPA replicas, emergencies, bootstrap |

---

## Check yourself

1. Why is a pull model more secure than a push model?
2. You scale a Deployment manually and it reverts. Why, and what should you do?
3. Why keep manifests in a separate repository?
4. What breaks if you use GitOps with an HPA and no extra configuration?

<details>
<summary><strong>Answers</strong></summary>

1. In a push model your CI system holds production cluster credentials, and CI is a heavily targeted attack surface (fork pull requests, dependency compromise, leaked tokens). In a pull model the agent runs *inside* the cluster and reaches *out* to Git — nothing external can reach the API server, and compromising CI only gets an attacker the ability to open a reviewable pull request.
2. `syncPolicy.automated.selfHeal: true` — the agent continuously reconciles the cluster to Git, so any manual change is drift and gets reverted. The correct action is to make the change **in Git**. For a genuine emergency, pause auto-sync first (`argocd app set <app> --sync-policy none`), fix it, then reconcile the change back into Git.
3. It decouples deploying from changing code (and avoids a CI loop where a bot's tag commit retriggers the build), lets you apply different review rules and permissions to production changes than to source changes, and lets one manifests repo serve many application repos.
4. The HPA scales `spec.replicas` to match load; the GitOps agent sees it differs from Git and sets it back; the HPA scales it again. The result is a permanent fight with constant pod churn. Fix it by adding `/spec/replicas` to `ignoreDifferences`, and by omitting `replicas` from the committed manifest entirely.

</details>

---

**You have finished the Advanced level.** You can now scale, secure, package, observe, debug and automatically deliver workloads.

[← Previous: CI/CD](38-cicd.md) · [All Lessons](../../index.md) · [Next: Production Patterns →](../04-expert/40-production-patterns.md)
