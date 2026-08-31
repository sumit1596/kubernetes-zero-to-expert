# Lesson 13 — Labels, Selectors & Annotations

[← Previous: Namespaces](12-namespaces.md) · [All Lessons](../../index.md) · [Next: Ingress →](../02-intermediate/14-ingress.md)

---

> **In one sentence:** Labels are searchable tags; selectors are queries over those tags; and almost every connection between two Kubernetes objects is nothing more than one matching the other.

**What you will learn**

- Labels vs annotations — when to use which
- Equality and set-based selectors
- The standard `app.kubernetes.io/*` labels
- Why selectors are the glue of the entire system

---

## Labels are the wiring

Stop and appreciate how much depends on string matching:

```
  Service ──selector──► Pods           (which pods get traffic)
  ReplicaSet ──selector──► Pods        (which pods it owns)
  Deployment ──selector──► ReplicaSets (which RS it manages)
  NetworkPolicy ──selector──► Pods     (which pods the rule applies to)
  PodDisruptionBudget ──selector──► Pods
  Node ──labels◄──nodeSelector── Pod   (which nodes are acceptable)
  HPA ──scaleTargetRef──► Deployment
```

There is **no** object registry, no foreign keys, no pointers. Objects find each other by asking "who has these labels?" That design is why you can create a Service before its pods exist, delete a Deployment without breaking its pods, and swap what a Service points to without restarting anything.

It is also why a single-character typo breaks everything silently.

---

## Labels

Key/value pairs in `metadata.labels`, meant for **identifying and selecting**.

```yaml
metadata:
  labels:
    app: checkout
    tier: backend
    environment: production
    version: v2.3.1
```

**Rules:**

| Part | Constraint |
|---|---|
| Key name | ≤ 63 chars; alphanumerics, `-`, `_`, `.`; must start and end alphanumeric |
| Key prefix (optional) | A DNS subdomain + `/`, e.g. `app.kubernetes.io/name` |
| Value | ≤ 63 chars, same character rules, **or empty** |

> [!WARNING]
> Label **values** may not contain `/`, spaces, or most punctuation, and are capped at 63 characters. A git commit message, a URL, or a JSON blob is **not** a valid label value. That is what annotations are for.

Working with labels:

```bash
kubectl get pods --show-labels
kubectl label pod web env=prod                  # add
kubectl label pod web env=staging --overwrite   # change
kubectl label pod web env-                      # remove (trailing minus)
kubectl label pods --all team=platform          # bulk
```

---

## Selectors

### Equality-based (simple)

```bash
kubectl get pods -l app=checkout
kubectl get pods -l app!=checkout
kubectl get pods -l app=checkout,tier=backend    # comma = AND
```

In YAML:
```yaml
selector:
  matchLabels:
    app: checkout
    tier: backend            # all keys must match — always AND
```

### Set-based (powerful)

```bash
kubectl get pods -l 'environment in (staging,production)'
kubectl get pods -l 'tier notin (frontend)'
kubectl get pods -l 'canary'          # key EXISTS, any value
kubectl get pods -l '!canary'         # key does NOT exist
```

In YAML:
```yaml
selector:
  matchLabels:
    app: checkout                    # combined with AND
  matchExpressions:
    - key: environment
      operator: In
      values: [staging, production]
    - key: tier
      operator: NotIn
      values: [frontend]
    - key: deprecated
      operator: DoesNotExist
```

Operators: `In`, `NotIn`, `Exists`, `DoesNotExist`.

> [!NOTE]
> **Services only support equality-based selectors.** `spec.selector` on a Service is a plain map — no `matchExpressions`. Deployments, ReplicaSets, NetworkPolicies and PDBs support the full set-based syntax.

---

## Annotations

Same key/value shape, completely different purpose.

| | Labels | Annotations |
|---|---|---|
| Purpose | Identify and **select** | Attach arbitrary **metadata** |
| Queryable | Yes — selectors work on them | **No** — you cannot select by annotation |
| Size limit | 63 chars per value | ~256 KB total |
| Content | Short identifiers | URLs, JSON, certificates, commit messages, config |
| Who reads them | Kubernetes controllers | Tools, controllers, humans |

```yaml
metadata:
  annotations:
    # human context
    kubernetes.io/change-cause: "Bump to v2.3.1 — fixes payment timeout PROJ-1421"
    contact: "payments-team@example.com"
    git-commit: "a3f9c21e8b4d5f6a7b8c9d0e1f2a3b4c5d6e7f8a"

    # controller behaviour — annotations are how you configure other tools
    nginx.ingress.kubernetes.io/proxy-body-size: "20m"
    prometheus.io/scrape: "true"
    prometheus.io/port: "8000"
    cluster-autoscaler.kubernetes.io/safe-to-evict: "false"
```

> [!IMPORTANT]
> **Annotations are the extension mechanism of Kubernetes.** Ingress controllers, cert-manager, Argo CD, KEDA, service meshes and the cluster autoscaler are all configured through annotations, because they let a third-party tool add fields to a built-in object without changing its schema. When you read a manifest and see an unfamiliar annotation, look up the *controller* named in its prefix.

---

## The standard labels

Kubernetes recommends a shared vocabulary so that tools (dashboards, cost reporting, service meshes) understand any workload:

```yaml
metadata:
  labels:
    app.kubernetes.io/name: checkout          # the application's name
    app.kubernetes.io/instance: checkout-prod # a unique instance of it
    app.kubernetes.io/version: "2.3.1"        # the version
    app.kubernetes.io/component: api          # its role in the architecture
    app.kubernetes.io/part-of: storefront     # the larger system
    app.kubernetes.io/managed-by: helm        # what deploys it
```

Add your own organisational labels alongside:

```yaml
    team: payments
    cost-center: "4471"
    environment: production
    tier: backend
```

> [!TIP]
> **`cost-center` and `team` labels pay for themselves.** Cost tools (Kubecost, OpenCost, cloud cost allocation) group spend by label. Without them, you get one number for the whole cluster and no way to answer "which team is spending the money?" Add them on day one; retrofitting is tedious (Lesson [43](../04-expert/43-cost.md)).

---

## The immutable-selector trap

This is the single most painful labelling mistake, so it gets its own section.

```yaml
spec:
  selector:
    matchLabels:
      app: checkout       # ← IMMUTABLE once the Deployment exists
```

Try to change it:
```bash
kubectl apply -f deployment.yaml
```
```
The Deployment "checkout" is invalid: spec.selector: Invalid value: ...:
  field is immutable
```

Your options are all unpleasant:

1. Delete and recreate the Deployment — **downtime**, unless you orchestrate it.
2. Create a new Deployment with the new selector, shift traffic, delete the old one.
3. `kubectl delete deployment checkout --cascade=orphan`, then create the new Deployment so it adopts the running pods — zero downtime, but requires care.

> [!IMPORTANT]
> **Choose your selector on day one and never put anything volatile in it.**
>
> **Good selector:** `app: checkout` — stable forever.
> **Terrible selector:** `version: v2.3.1` — changes every release, so every release needs a Deployment recreate.
>
> Rule: the selector should contain only labels that identify *what the thing is*, never *what version it is* or *when it was built*. Put version and build metadata in `template.metadata.labels` (where they are free to change) and in annotations.

---

## Node labels and nodeSelector

Nodes carry labels too, and pods can require them.

```bash
kubectl get nodes --show-labels
kubectl label node worker-1 disktype=ssd
```

Built-in node labels you get for free:
```
kubernetes.io/hostname=worker-1
kubernetes.io/os=linux
kubernetes.io/arch=amd64
node.kubernetes.io/instance-type=m5.xlarge
topology.kubernetes.io/region=ap-south-1
topology.kubernetes.io/zone=ap-south-1a
```

The simplest form of placement control:

```yaml
spec:
  nodeSelector:
    disktype: ssd          # only nodes with this exact label
```

`nodeSelector` is exact-match only. For anything richer — "prefer, don't require", "in this set of values", "spread across zones" — you need affinity rules (Lesson [25](../02-intermediate/25-scheduling.md)).

---

## How the reference repo uses labels

Every generated object carries a consistent pair:

```yaml
metadata:
  labels:
    app: {{ service_name | replace('_','-') }}
    app.kubernetes.io/managed-by: Helm
  annotations:
    meta.helm.sh/release-name: {{ service_name }}-{{ env_name }}
    meta.helm.sh/release-namespace: {{ env_name }}
```

Three things worth learning from this:

1. **`app: <service-name>` is the universal selector.** The Deployment selects on it, the Service selects on it, the HPA targets the Deployment that owns it, and the topology spread constraint groups on it. One label, wired through five objects.

2. **Worker deployments get a suffixed label.** A service with background workers produces `app: checkout` for the API pods and `app: checkout-jsg` for the job-queue pods. Same service, two independently scalable workloads, two distinct selectors — so the Service only sends HTTP traffic to the API pods, and the workers scale on queue depth instead of CPU.

3. **`app.kubernetes.io/managed-by: Helm` plus `meta.helm.sh/*` annotations are an adoption trick.** They let Helm take ownership of objects that were originally created by a different tool. That is how the repo migrated hundreds of Ansible-applied manifests into a Helm-managed deployment platform *without recreating them* — a genuinely clever, zero-downtime migration technique worth remembering.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Version in the selector | Every release needs a Deployment recreate |
| Typo between selector and template labels | Deployment rejected, or Service has no endpoints |
| Storing long text in a label | Rejected — 63-char limit. Use an annotation. |
| Expecting to query by annotation | Impossible. Only labels are selectable. |
| Generic labels like `app: api` shared across teams | Controllers adopt each other's pods (Lesson [9](./09-replicasets.md)) |
| No `team`/`cost-center` labels | Cannot attribute cost or ownership later |
| Changing a label a Service selects on | Instantly removes the pod from load balancing |

---

## Try it yourself

**1. Watch a selector move traffic, live.**
```bash
kubectl create deployment blue  --image=nginx:1.25 --replicas=2
kubectl create deployment green --image=nginx:1.27 --replicas=2
kubectl label deployment blue  --overwrite app=blue
kubectl label deployment green --overwrite app=green

# a Service pointing at blue
kubectl create service clusterip myapp --tcp=80:80
kubectl patch svc myapp -p '{"spec":{"selector":{"app":"blue"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=myapp -o jsonpath='{.items[0].endpoints[*].addresses}{"\n"}'
```
Note the IPs. Now flip the Service to green with **one command, no restarts**:
```bash
kubectl patch svc myapp -p '{"spec":{"selector":{"app":"green"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=myapp -o jsonpath='{.items[0].endpoints[*].addresses}{"\n"}'
```
Completely different IPs. **You just performed a blue/green switch** by editing one label query (Lesson [24](../02-intermediate/24-rollouts.md)).

**2. Practise set-based selectors.**
```bash
kubectl label pods -l app=blue  env=prod tier=web
kubectl label pods -l app=green env=stage tier=web

kubectl get pods -l 'env in (prod,stage)'
kubectl get pods -l 'env notin (prod)'
kubectl get pods -l 'tier'          # key exists
kubectl get pods -l '!canary'       # key absent
kubectl get pods -l tier=web,env=prod --show-labels
```

**3. Prove annotations are not selectable.**
```bash
kubectl annotate deployment blue owner=payments-team
kubectl get deploy -l owner=payments-team
```
Expected: `No resources found.` Annotations carry information; they do not participate in queries.

**4. Hit the immutability wall on purpose.**
```bash
kubectl patch deployment blue -p '{"spec":{"selector":{"matchLabels":{"app":"blue2"}}}}'
```
Expected: `field is immutable`. Feel it once now, so you recognise it under pressure later.

**5. Clean up.**
```bash
kubectl delete deployment blue green
kubectl delete svc myapp
```

---

## Recap

| Concept | One line |
|---|---|
| Label | A short key/value tag used to **identify and select** |
| Selector | A query over labels — the glue between nearly all objects |
| Equality selector | `app=web,tier=backend` (always AND) |
| Set-based selector | `In`, `NotIn`, `Exists`, `DoesNotExist` |
| Services | Equality selectors only |
| Annotation | Arbitrary metadata; large; **not** selectable |
| Standard labels | `app.kubernetes.io/name`, `/instance`, `/version`, `/component`, `/part-of`, `/managed-by` |
| Deployment selector | **Immutable** — never include the version |
| Node labels | Drive `nodeSelector` and affinity (Lesson [25](../02-intermediate/25-scheduling.md)) |

---

## Check yourself

1. Why can you not use annotations in a selector?
2. What breaks if you put `version: v1` in a Deployment's `spec.selector`?
3. A Service has the right selector but no endpoints. Name two causes.
4. Where do you store a 500-character deployment note?

<details>
<summary><strong>Answers</strong></summary>

1. Selectors are indexed queries; annotations are deliberately unindexed so they can hold large, arbitrary data (up to ~256 KB) without bloating the query path. Labels are capped at 63 characters precisely because they must stay cheap to index.
2. The selector is **immutable**, so every version bump requires deleting and recreating the Deployment — downtime on every release. Keep the selector to stable identity labels only; put the version in `template.metadata.labels` and annotations, where it can change freely.
3. (a) The pods carry different labels than you think — check `kubectl get pods --show-labels`, since template labels and selector can drift. (b) The pods match but are **not Ready**, so the endpoint controller excludes them. Both produce an empty EndpointSlice.
4. An **annotation**. Labels are limited to 63 characters and restricted character sets; annotations hold up to ~256 KB of arbitrary text.

</details>

---

**You have finished the Beginner level.** You can now explain what Kubernetes is, run a cluster, deploy an app, expose it, and reason about how objects find each other. Everything from here builds on these nine ideas.

[← Previous: Namespaces](12-namespaces.md) · [All Lessons](../../index.md) · [Next: Ingress →](../02-intermediate/14-ingress.md)
