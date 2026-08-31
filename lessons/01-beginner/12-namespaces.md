# Lesson 12 — Namespaces

[← Previous: Services](11-services.md) · [All Lessons](../../index.md) · [Next: Labels & Selectors →](13-labels-selectors.md)

---

> **In one sentence:** A namespace is a folder inside your cluster — it scopes names, gives you a place to apply quotas and access rules, and lets you delete a whole environment with one command.

**What you will learn**

- What namespaces do and, crucially, what they do **not** do
- Which resources are namespaced and which are cluster-wide
- ResourceQuota and LimitRange
- How the reference repo maps environments to namespaces

---

## The mental model

A namespace is **a folder**, not a wall.

```
CLUSTER
├── namespace: prod
│     ├── deployment/checkout
│     ├── service/checkout
│     └── secret/db-password
├── namespace: staging
│     ├── deployment/checkout      ← same NAME, different object
│     ├── service/checkout
│     └── secret/db-password
└── namespace: kube-system
      ├── deployment/coredns
      └── daemonset/kube-proxy
```

Two objects may share a name if they are in different namespaces. `checkout` in `prod` and `checkout` in `staging` are completely separate objects.

### What namespaces DO give you

1. **Name scoping** — the same names in different environments
2. **A unit of access control** — RBAC Roles are namespace-scoped (Lesson [28](../03-advanced/28-rbac.md))
3. **A unit of resource limits** — ResourceQuota caps total CPU/memory/objects
4. **A unit of deletion** — `kubectl delete ns staging` removes everything inside
5. **A default DNS search domain** — pods resolve short names within their namespace

### What namespaces DO NOT give you

> [!CAUTION]
> **A namespace is not a security boundary by default.** Specifically:
>
> - **Network traffic flows freely across namespaces.** A pod in `dev` can `curl` a pod in `prod` unless you add a NetworkPolicy (Lesson [30](../03-advanced/30-network-policies.md)). This surprises people badly.
> - **Nodes are shared.** A pod in `dev` can exhaust a node's memory and get `prod` pods evicted, unless you use quotas and separate node pools (Lesson [25](../02-intermediate/25-scheduling.md)).
> - **Namespaces do not nest.** There is no hierarchy. It is one flat list.
> - **Cluster-scoped objects are shared.** Nodes, PersistentVolumes, StorageClasses, ClusterRoles and CRDs live outside any namespace.
>
> For real isolation between untrusted tenants, you need namespaces **plus** NetworkPolicies **plus** RBAC **plus** ResourceQuotas — or separate clusters.

---

## Namespaced vs cluster-scoped

```bash
kubectl api-resources --namespaced=true | head -12    # in a namespace
kubectl api-resources --namespaced=false              # cluster-wide
```

| Namespaced | Cluster-scoped |
|---|---|
| Pod, Service, Deployment, ReplicaSet | Node |
| ConfigMap, Secret, ServiceAccount | Namespace |
| PersistentVolumeClaim | PersistentVolume, StorageClass |
| Role, RoleBinding | ClusterRole, ClusterRoleBinding |
| Ingress, NetworkPolicy, HPA | CustomResourceDefinition |
| Job, CronJob, StatefulSet, DaemonSet | ValidatingWebhookConfiguration |

> [!NOTE]
> **PVC is namespaced but PV is not.** A PersistentVolumeClaim belongs to a namespace; the PersistentVolume it binds to is cluster-wide. This is why a PVC cannot be used from another namespace, and why deleting a namespace can leave PVs behind depending on the reclaim policy (Lesson [18](../02-intermediate/18-pv-pvc.md)).

---

## The four you always have

```bash
kubectl get namespaces
```
```
NAME              STATUS   AGE
default           Active   14d
kube-system       Active   14d
kube-public       Active   14d
kube-node-lease   Active   14d
```

| Namespace | Purpose |
|---|---|
| `default` | Where your objects go if you do not say otherwise. **Do not use it for real work.** |
| `kube-system` | Cluster machinery: CoreDNS, kube-proxy, CNI, metrics-server. **Do not deploy here.** |
| `kube-public` | World-readable, even unauthenticated. Holds cluster info for bootstrapping. |
| `kube-node-lease` | Node heartbeat Lease objects (Lesson [5](./05-control-plane.md)). Never touched by hand. |

---

## Working with namespaces

```bash
kubectl create namespace staging
```

Or declaratively, which is what you should commit to Git:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: staging
  labels:
    environment: staging
    team: platform
    # enforce pod security standards for the whole namespace (Lesson 31)
    pod-security.kubernetes.io/enforce: baseline
    pod-security.kubernetes.io/warn: restricted
```

```bash
kubectl get pods -n staging              # one namespace
kubectl get pods -A                      # every namespace
kubectl get pods --all-namespaces        # same thing, long form

# stop typing -n every time
kubectl config set-context --current --namespace=staging
kubectl config view --minify | grep namespace

# with kubens (much nicer)
kubens staging
```

> [!TIP]
> **Never put `namespace:` in the manifests you commit** if the same manifest is deployed to several environments — it hardcodes one environment into the file. Instead pass it at apply time (`kubectl apply -n staging -f .`) or let Kustomize/Helm set it (Lessons [32](../03-advanced/32-helm.md), [33](../03-advanced/33-kustomize.md)). The exception is a mono-environment repo where being explicit prevents accidents.

### Deleting a namespace

```bash
kubectl delete namespace staging
```

This deletes **everything** inside it. Wonderfully convenient for tearing down preview environments; permanently destructive if you pick the wrong one.

> [!WARNING]
> **Namespace stuck in `Terminating` forever.** Extremely common and worth knowing the cause.
>
> The namespace controller cannot finish while any object inside still has a **finalizer** — a "do not delete me until my cleanup runs" marker. If the controller that owns that finalizer is gone (an uninstalled operator, a dead webhook), nothing ever removes it and the namespace hangs.
>
> Diagnose:
> ```bash
> kubectl get namespace stuck -o json | python3 -c "import sys,json;print(json.load(sys.stdin)['status'])"
> kubectl api-resources --verbs=list --namespaced -o name \
>   | xargs -n1 kubectl get -n stuck --ignore-not-found 2>/dev/null
> ```
> The second command lists whatever is still in there. Fix the real cause — reinstall the operator or delete the blocking object. Force-removing finalizers leaves orphaned cloud resources (load balancers, disks) that keep billing you.

---

## ResourceQuota — capping a namespace

Without quotas, one team's runaway Job can consume the entire cluster.

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: team-quota
  namespace: staging
spec:
  hard:
    # compute — the sum across ALL pods in this namespace
    requests.cpu: "20"              # 20 cores total requested
    requests.memory: 40Gi
    limits.cpu: "40"
    limits.memory: 80Gi

    # object counts — stops runaway automation
    pods: "100"
    services: "20"
    services.loadbalancers: "2"     # cost control: max 2 cloud LBs
    persistentvolumeclaims: "10"
    count/deployments.apps: "30"
    count/cronjobs.batch: "10"

    # storage
    requests.storage: 500Gi
```

```bash
kubectl describe resourcequota team-quota -n staging
```
```
Name:                   team-quota
Resource                Used   Hard
--------                ----   ----
limits.memory           22Gi   80Gi
pods                    34     100
requests.cpu            8500m  20
requests.memory         17Gi   40Gi
services.loadbalancers  1      2
```

> [!IMPORTANT]
> **The moment a ResourceQuota specifies `requests.cpu` or `limits.memory`, every pod in that namespace MUST declare the corresponding value.** A pod without them is rejected:
> ```
> Error: pods "web" is forbidden: failed quota: team-quota:
>   must specify limits.memory,requests.cpu
> ```
> This trips up every team the first time. It is also, arguably, the point — it forces people to think about resources (Lesson [22](../02-intermediate/22-resources.md)). Pair it with a LimitRange so defaults are supplied automatically.

---

## LimitRange — defaults and bounds per pod

ResourceQuota caps the namespace *total*. LimitRange constrains each *individual* pod or container.

```yaml
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
  namespace: staging
spec:
  limits:
    - type: Container
      default:                  # applied as LIMITS if you omit them
        cpu: 500m
        memory: 512Mi
      defaultRequest:           # applied as REQUESTS if you omit them
        cpu: 100m
        memory: 128Mi
      max:                      # nobody may exceed this
        cpu: "4"
        memory: 8Gi
      min:                      # nobody may request less
        cpu: 10m
        memory: 32Mi
      maxLimitRequestRatio:     # limit may be at most 4x the request
        cpu: "4"
        memory: "4"
    - type: PersistentVolumeClaim
      max:
        storage: 100Gi
```

Together they form the standard multi-tenant pattern:

- **LimitRange** gives every pod sensible defaults, so nobody accidentally creates a `BestEffort` pod (Lesson [22](../02-intermediate/22-resources.md)) and quota admission never blocks them.
- **ResourceQuota** stops the namespace as a whole from consuming the cluster.
- **`maxLimitRequestRatio`** prevents the "request 10m, limit 8 cores" pattern that wrecks scheduling accuracy.

---

## How to organise namespaces

Four common strategies:

| Strategy | Example | Good | Bad |
|---|---|---|---|
| **By environment** | `dev`, `staging`, `prod` | Simple, clear quotas per env | Prod and dev share nodes — noisy-neighbour risk |
| **By team** | `team-payments`, `team-search` | Ownership is obvious; RBAC is easy | Environments mix within a namespace |
| **By app** | `checkout`, `search`, `catalog` | Tight blast radius | Many namespaces to administer |
| **Environment in separate clusters** | cluster-dev, cluster-prod | Real isolation | Most expensive |

> [!IMPORTANT]
> **The strongest recommendation in this lesson: production belongs in a separate cluster from development.** Namespaces do not isolate the kernel, the node, or the network by default. A dev pod with a memory leak can evict production pods from a shared node. If you can only follow one piece of advice here, follow this one.

The reference repo uses **environment-as-namespace within a cluster**, with the environment name flowing through every generated manifest:

```yaml
metadata:
  namespace: {{ env_name }}      # "prod", or a per-developer staging namespace
```

For staging it goes further: each named staging environment gets its **own namespace**, and hostnames are prefixed with the environment name:

```yaml
# ingress host, from the template
- host: {{ key if env == 'prod' else env_name + '.' + key }}
```

So `checkout.example.com` in production becomes `stag3.checkout.example.com` in staging environment `stag3`. One template, one catalog, N isolated environments — with `prod` on a dedicated cluster. Lesson 44 covers this pattern in depth.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Working in `default` | No quotas, no policy, everything mixed together |
| Deploying to `kube-system` | Your app inherits privileged trust; upgrades may remove it |
| Assuming namespaces block traffic | They do not — add NetworkPolicies (Lesson [30](../03-advanced/30-network-policies.md)) |
| Prod and dev in one cluster | A dev pod can evict prod pods from a shared node |
| Quota without LimitRange | Every pod without explicit resources is rejected |
| Forgetting `-n` | "No resources found" while staring at a working service |
| Force-removing finalizers | Orphaned cloud load balancers and disks, still billing |
| Cross-namespace Service by short name | `checkout` resolves in-namespace only — use `checkout.prod` |

---

## Try it yourself

**1. Prove namespaces isolate names, not networks.**
```bash
kubectl create namespace alpha
kubectl create namespace beta

kubectl -n alpha create deployment web --image=nginx:1.25
kubectl -n alpha expose deployment web --port=80

kubectl -n beta create deployment web --image=nginx:1.25   # SAME name, no conflict
kubectl -n beta expose deployment web --port=80

kubectl get deploy -A | grep web
```
Two deployments called `web`. No conflict.

Now cross the boundary:
```bash
kubectl -n beta run probe --rm -it --image=nicolaka/netshoot --restart=Never -- \
  curl -s -o /dev/null -w "cross-namespace status: %{http_code}\n" http://web.alpha
```
Expected: `cross-namespace status: 200`. **A pod in `beta` just reached a service in `alpha`.** Nothing stopped it. That is the lesson.

**2. See the DNS search behaviour.**
```bash
kubectl -n beta run dns --rm -it --image=nicolaka/netshoot --restart=Never -- sh -c \
  "nslookup web; echo '---'; nslookup web.alpha"
```
Short name `web` resolves to beta's service; `web.alpha` reaches across.

**3. Apply a quota and watch it bite.**
```bash
kubectl -n alpha create quota tiny --hard=pods=2
kubectl -n alpha scale deployment web --replicas=5
sleep 5
kubectl -n alpha get pods
kubectl -n alpha describe rs -l app=web | grep -A3 Events
```
Expected:
```
Warning  FailedCreate  ... pods "web-..." is forbidden:
  exceeded quota: tiny, requested: pods=1, used: pods=2, limited: pods=2
```
Only 2 pods exist. The ReplicaSet keeps trying and keeps being refused — and it tells you exactly why.

**4. Clean up with one command each.**
```bash
kubectl delete namespace alpha beta
```
Everything inside — deployments, services, quotas, pods — is gone.

---

## Recap

| Concept | One line |
|---|---|
| Namespace | A folder that scopes names and provides a unit for quota, RBAC and deletion |
| Not a security boundary | Traffic crosses freely; nodes are shared |
| Namespaced | Pods, Services, Deployments, Secrets, PVCs, Roles |
| Cluster-scoped | Nodes, PVs, StorageClasses, ClusterRoles, CRDs |
| `default` | Do not use it for real work |
| ResourceQuota | Caps the namespace total; forces explicit resources |
| LimitRange | Per-pod defaults, minimums, maximums, and ratio limits |
| Deleting | Removes everything inside — and can hang on finalizers |
| Best practice | Prod in its own **cluster**, not just its own namespace |

---

## Check yourself

1. Can a pod in `dev` reach a service in `prod` by default?
2. You add a ResourceQuota and suddenly nobody can deploy. Why?
3. A namespace has been `Terminating` for an hour. What is happening?
4. Why can a PVC not be used from a different namespace?

<details>
<summary><strong>Answers</strong></summary>

1. **Yes.** Namespaces scope names, not network traffic. `curl http://checkout.prod` from a dev pod works unless a NetworkPolicy denies it (Lesson [30](../03-advanced/30-network-policies.md)). This is the most dangerous misconception about namespaces.
2. Once a quota specifies `requests.cpu`/`limits.memory`, every pod in that namespace must declare them explicitly or be rejected. Add a **LimitRange** with `default` and `defaultRequest` so pods get values automatically.
3. An object inside still carries a **finalizer** whose controller is not running (an uninstalled operator, a dead admission webhook), so cleanup never completes. Find what remains with `kubectl api-resources --verbs=list --namespaced -o name | xargs -n1 kubectl get -n <ns>` and fix the real cause rather than stripping finalizers, which orphans real cloud resources.
4. A PVC is a **namespaced** object, and a pod may only reference volumes in its own namespace. The underlying PV is cluster-scoped, but access to it is mediated by the namespaced claim — which is exactly how storage stays tenant-isolated.

</details>

---

[← Previous: Services](11-services.md) · [All Lessons](../../index.md) · [Next: Labels & Selectors →](13-labels-selectors.md)
