# Lesson 5 — Control Plane Deep Dive

[← Previous: Architecture](04-architecture.md) · [All Lessons](../../index.md) · [Next: Worker Nodes →](06-worker-nodes.md)

---

> **In one sentence:** Four programs make every decision in a Kubernetes cluster — one takes requests, one remembers, one places work, and one relentlessly fixes reality.

**What you will learn**

- What each control plane component does, in detail
- The watch mechanism that makes the whole system reactive
- How etcd's consensus works and why cluster sizes are odd numbers
- How to debug each component when it misbehaves

> **Play with it:** [Interactive cluster simulator →](../../interactive/architecture.html)

---

## The API server — the front door

**`kube-apiserver`** is the only component you (or anything else) ever talks to. It is a REST API in front of a database, with a lot of rules.

### Everything is a REST resource

```
GET    /api/v1/namespaces/prod/pods              list pods
GET    /api/v1/namespaces/prod/pods/checkout-x   read one pod
POST   /api/v1/namespaces/prod/pods              create
PUT    /api/v1/namespaces/prod/pods/checkout-x   replace
PATCH  /api/v1/namespaces/prod/pods/checkout-x   partial update
DELETE /api/v1/namespaces/prod/pods/checkout-x   delete
GET    /api/v1/namespaces/prod/pods?watch=true   ← the important one
```

`kubectl` is just a friendly HTTP client. Prove it:

```bash
kubectl get pods -v=8 2>&1 | grep -E 'GET|Response Status'
```
```
GET https://EXAMPLE.eks.amazonaws.com/api/v1/namespaces/default/pods?limit=500
Response Status: 200 OK
```

You can bypass `kubectl` entirely:

```bash
kubectl proxy --port=8001 &          # authenticated local proxy
curl -s localhost:8001/api/v1/namespaces/default/pods | head -20
kill %1
```

### The five gates every request passes

```
  request
     │
     ▼
 ┌────────────────┐
 │ 1. TLS         │  encrypted transport
 ├────────────────┤
 │ 2. AUTHENTICATE│  who are you?      → 401
 ├────────────────┤
 │ 3. AUTHORIZE   │  are you allowed?  → 403   (RBAC, Lesson 28)
 ├────────────────┤
 │ 4. MUTATING    │  rewrite the object (inject sidecars, defaults)
 │    ADMISSION   │
 ├────────────────┤
 │ 5. VALIDATING  │  accept or reject on policy → 400 (Lesson 45)
 │    ADMISSION   │
 └───────┬────────┘
         ▼
      schema validation → write to etcd
```

That order matters and is worth memorising: **authenticate, authorise, mutate, validate, persist.** Mutation happens *before* validation, so a webhook that injects a sidecar can still be checked by a policy that requires all containers to be non-root.

### The watch mechanism — how everything stays reactive

This is the mechanism that makes Kubernetes feel alive, and almost nobody explains it.

Controllers do **not** poll ("any changes? any changes now?"). They open a long-lived HTTP connection with `?watch=true` and the API server **streams events** as they happen:

```bash
# See a raw watch stream. Create/delete a pod in another terminal.
kubectl get pods --watch -o name
```

Under the hood every controller runs an **informer**:

1. **List** everything once, cache it locally.
2. **Watch** from that point, applying each `ADDED`/`MODIFIED`/`DELETED` event to the cache.
3. On each event, put the object's key into a **work queue**.
4. Worker goroutines pop the queue and run the *reconcile* function.

Consequences worth understanding:

- **Fast.** Reactions are milliseconds, not poll intervals.
- **Cheap.** The API server is not hammered by thousands of pollers.
- **Level-triggered, not edge-triggered.** The reconcile function does not receive "what changed" — it re-reads current state and makes it match desired. So a *missed* event is self-correcting: the next event or the periodic resync fixes it. This is why Kubernetes is resilient to component restarts.

> [!IMPORTANT]
> **Level-triggered** is the single most important design decision in Kubernetes. An edge-triggered system that misses "pod deleted" would be permanently wrong. A level-triggered system just asks "how many pods exist right now?" and fixes the gap. When you write your own controller (Lesson [39](../03-advanced/39-gitops.md)), never rely on seeing every event — always reconcile from current state.

---

## etcd — the memory

**etcd** is a distributed key-value store. It holds *everything*: pods, secrets, config, RBAC rules, node registrations. If etcd is lost and unbacked-up, the cluster is gone.

Objects are stored under paths that mirror the API:

```
/registry/pods/prod/checkout-7d9f-x8k2
/registry/deployments/prod/checkout
/registry/secrets/prod/db-password
```

### Raft consensus in one page

etcd runs on multiple machines and must agree even when some fail. It uses the **Raft** algorithm.

- One member is elected **leader**; the others are **followers**.
- All writes go to the leader.
- The leader replicates each write to followers, and commits it once a **majority** (a quorum) has acknowledged it.
- If the leader dies, the remaining members elect a new one in seconds.

**Quorum = (N / 2) + 1**, rounded down on the division.

| Members | Quorum | Failures tolerated |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | **1** |
| 4 | 3 | **1** ← no better than 3 |
| 5 | 3 | **2** |
| 6 | 4 | **2** ← no better than 5 |
| 7 | 4 | 3 |

> [!IMPORTANT]
> **This is why cluster sizes are odd.** Going from 3 to 4 members adds cost and write latency but tolerates no additional failure — and it makes a network split more likely to leave *neither* side with a quorum. Use 3 for most clusters, 5 for very large or very critical ones. Never 2: it tolerates zero failures *and* is slower than 1.

When quorum is lost, etcd goes **read-only**. The API server can serve reads but rejects writes. Your running workloads are fine; nothing can change.

### Working with etcd

On managed Kubernetes you cannot touch etcd — the provider handles it. On self-managed clusters:

```bash
# Health
ETCDCTL_API=3 etcdctl endpoint health --cluster \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key
```
```
https://10.0.1.10:2379 is healthy: successfully committed proposal: took = 4.1ms
```

```bash
# Backup — the single most important command in this guide (Lesson 42)
ETCDCTL_API=3 etcdctl snapshot save /backup/etcd-$(date +%F).db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=... --cert=... --key=...
```

> [!CAUTION]
> **Secrets are stored in etcd base64-encoded, not encrypted, by default.** Anyone with etcd disk access or a raw etcd read can extract every secret in your cluster. Turn on encryption at rest with an `EncryptionConfiguration` (Lesson [16](../02-intermediate/16-secrets.md)), and encrypt your snapshot files too.

> [!TIP]
> etcd is sensitive to **disk write latency**. If `fsync` is slow, leader elections start flapping and the whole cluster feels sluggish. Always put etcd on fast SSDs, never on network storage with variable latency. "The cluster is randomly slow" is very often an etcd disk problem.

---

## The scheduler — placement

**`kube-scheduler`** watches for pods where `spec.nodeName` is empty and decides where each one goes. It runs a two-phase algorithm per pod.

### Phase 1 — Filtering (which nodes are even possible?)

Each *predicate* eliminates nodes:

| Filter | Removes a node when |
|---|---|
| `PodFitsResources` | Sum of pod **requests** exceeds the node's remaining allocatable |
| `PodFitsHostPorts` | A required `hostPort` is already taken |
| `NodeSelector` / `NodeAffinity` | Node labels do not match the pod's requirements |
| `TaintToleration` | Node has a `NoSchedule` taint the pod does not tolerate |
| `VolumeBinding` | Node cannot attach the required volume (wrong AZ, for instance) |
| `NodeUnschedulable` | Node is cordoned |

If **zero** nodes survive, the pod stays `Pending` and the scheduler records exactly why:

```bash
kubectl describe pod stuck-pod
```
```
Warning  FailedScheduling  0/6 nodes are available:
  3 Insufficient memory,
  2 node(s) had untolerated taint {dedicated_ng: karpenter},
  1 node(s) didn't match Pod's node affinity/selector.
```
Read that message closely — it is a complete diagnosis, node by node. Lesson 25 and Lesson 37 cover every variant.

### Phase 2 — Scoring (which surviving node is best?)

Each *priority* function scores the survivors 0–10, weighted and summed:

| Scorer | Prefers |
|---|---|
| `LeastAllocated` | Nodes with more free resources (spreads load) |
| `ImageLocality` | Nodes that already have the image cached (faster start) |
| `PodTopologySpread` | Nodes that improve spread across zones/hosts |
| `InterPodAffinity` | Nodes satisfying pod affinity/anti-affinity preferences |
| `NodeAffinity` | Nodes matching `preferredDuringScheduling` terms |
| `TaintToleration` | Nodes with fewer `PreferNoSchedule` taints |

Highest total wins; ties are broken randomly. The scheduler then **binds** the pod by writing `spec.nodeName`.

> [!NOTE]
> **The scheduler only ever looks at `requests`, never actual usage.** A node whose pods request 100m CPU each but actually burn 900m each will look almost empty to the scheduler and get more work piled on. This is why setting honest requests is the most impactful thing you can do for cluster stability (Lesson [22](../02-intermediate/22-resources.md)).

> [!TIP]
> Scheduling decisions are made **once**, at placement. The scheduler does not move a running pod because the cluster got unbalanced later. Rebalancing requires evicting pods — either manually, or with an add-on like `descheduler`.

---

## The controller manager — the fixers

**`kube-controller-manager`** is a single binary running **more than thirty** control loops. Each watches one kind of object and closes gaps.

| Controller | Watches | Does |
|---|---|---|
| **Deployment** | Deployments | Creates/updates ReplicaSets; drives rollouts |
| **ReplicaSet** | ReplicaSets | Creates/deletes pods to hit the replica count |
| **Node** | Nodes | Marks nodes `NotReady` after heartbeats stop; evicts their pods |
| **Job** | Jobs | Creates pods, tracks completions, retries failures |
| **CronJob** | CronJobs | Creates Jobs on schedule |
| **EndpointSlice** | Services + Pods | Keeps the list of ready pod IPs behind each Service |
| **Namespace** | Namespaces | Deletes everything inside a terminating namespace |
| **ServiceAccount** | Namespaces | Creates the `default` ServiceAccount |
| **PersistentVolume** | PVCs | Binds claims to volumes; provisions dynamically |
| **HPA** | HorizontalPodAutoscalers | Reads metrics, adjusts replica counts (Lesson [26](../03-advanced/26-hpa.md)) |

Every one of them is the same six lines of logic:

```go
for {
    desired := readSpecFromAPI()
    actual  := readStatusFromAPI()
    if desired != actual {
        act()          // create, delete, or update
    }
    // then wait for the next watch event
}
```

### The node controller and the 5-minute rule

Worth knowing precisely, because it explains a common "why is my app down for so long?" question.

1. The kubelet sends a heartbeat (a `Lease` update) every **10 seconds**.
2. If heartbeats stop for **40 seconds** (`--node-monitor-grace-period`), the node is marked `NotReady`.
3. Pods on a `NotReady` node get a `NoExecute` taint. By default pods tolerate it for **300 seconds** (`tolerationSeconds: 300`).
4. After those 5 minutes, pods are deleted and rescheduled elsewhere.

So a hard node failure means **up to ~5.5 minutes** before replacement pods start. That is deliberate — a brief network blip should not trigger a cluster-wide reshuffle. If you need faster failover, run more replicas spread across nodes so the *surviving* pods absorb traffic immediately (Lesson [40](../04-expert/40-production-patterns.md)), rather than shortening the timeout.

---

## The cloud controller manager

Splits out the cloud-specific loops so the core is provider-neutral:

- **Node controller** — asks the cloud API whether a missing node was actually deleted, and removes the object if so.
- **Service controller** — sees a `type: LoadBalancer` Service and provisions a real cloud load balancer (an AWS NLB/ALB, a GCP forwarding rule).
- **Route controller** — configures VPC routes so pod CIDRs are reachable.

When a `LoadBalancer` Service sits at `EXTERNAL-IP: <pending>` forever, this is your suspect: missing IAM permissions, no eligible subnets, or missing subnet tags.

---

## Debugging the control plane

**Managed cluster (EKS/GKE/AKS):**

```bash
kubectl get --raw='/readyz?verbose'      # API server self-check
kubectl get events -A --sort-by=.lastTimestamp | tail -30
```
Control plane logs go to your cloud's logging service — CloudWatch for EKS (enable `enabled_log_types` for `api` and `audit`; the reference repo currently has these off and flags it as recommended), Cloud Logging for GKE.

**Self-managed (kubeadm):** control plane components are static pods.

```bash
kubectl -n kube-system get pods -l tier=control-plane
kubectl -n kube-system logs kube-scheduler-master-1 --tail=50
kubectl -n kube-system logs kube-controller-manager-master-1 --tail=50
```

**Symptom → suspect table:**

| Symptom | Likely component |
|---|---|
| `kubectl` hangs or 500s | API server or etcd |
| Pods stuck `Pending`, no events | Scheduler down |
| Pods stuck `Pending` **with** `FailedScheduling` events | Scheduler is fine — no node fits (Lesson [25](../02-intermediate/25-scheduling.md)) |
| Deleted pod never replaced | Controller manager down |
| `LoadBalancer` stuck `<pending>` | Cloud controller manager / IAM |
| Service has no endpoints | EndpointSlice controller, or a selector typo (Lesson [11](./11-services.md)) |
| Namespace stuck `Terminating` | A finalizer is blocking deletion |
| Random cluster slowness | etcd disk latency |

---

## Common mistakes

| Mistake | Reality |
|---|---|
| "The scheduler runs my pod" | It only picks a node. The kubelet runs it. |
| "4 etcd members are safer than 3" | Same failure tolerance, worse latency, worse split behaviour |
| "Controllers get told what changed" | They are level-triggered — they re-read current state |
| "Secrets are encrypted in etcd" | Only base64 unless you enable encryption at rest |
| "The scheduler rebalances the cluster" | Placement is a one-time decision per pod |
| "Scheduler looks at real CPU usage" | It looks at **requests** only |

---

## Try it yourself

**1. Watch the informer stream.**
```bash
kubectl get pods --watch-only -o name &
kubectl run tmp --image=busybox --restart=Never -- sleep 30
kubectl delete pod tmp
kill %1
```
You are seeing exactly what every controller sees.

**2. Prove the scheduler is a separate decision.**
```bash
# A pod with a nodeName set bypasses the scheduler entirely.
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: manual
spec:
  nodeName: NODE_NAME_HERE     # replace with a real node from `kubectl get nodes`
  containers:
    - name: c
      image: busybox
      command: ["sleep", "300"]
EOF
```
It starts without the scheduler ever being involved — proving that "scheduling" is nothing more than filling in one field.
```bash
kubectl delete pod manual
```

**3. Force a scheduling failure and read the diagnosis.**
```bash
kubectl run huge --image=nginx \
  --overrides='{"spec":{"containers":[{"name":"huge","image":"nginx","resources":{"requests":{"memory":"900Gi"}}}]}}'
kubectl describe pod huge | grep -A5 Events
```
Expected: `0/N nodes are available: N Insufficient memory.` The scheduler is *working correctly* and telling you precisely why.
```bash
kubectl delete pod huge
```

**4. Count the control loops.**
```bash
kubectl api-resources --verbs=list -o name | wc -l
```
Most of those have a controller reconciling them somewhere.

---

## Recap

| Component | One line | Failure impact |
|---|---|---|
| API server | The only door; authenticates, authorises, admits, validates, persists | No changes possible |
| etcd | Distributed KV store; the source of truth; Raft quorum | Total data loss risk |
| Scheduler | Filters then scores nodes; writes `spec.nodeName` | New pods stay Pending |
| Controller manager | 30+ reconcile loops closing desired/actual gaps | No self-healing |
| Cloud controller manager | Load balancers, routes, node lifecycle | LoadBalancers stuck pending |
| Watch + informers | Streamed events, local cache, work queue, level-triggered reconcile | — |

---

## Check yourself

1. Why is a 5-member etcd cluster better than a 4-member one?
2. What is the practical difference between level-triggered and edge-triggered?
3. A pod is `Pending` with no events at all. What do you suspect?
4. Roughly how long between a node dying and its pods running elsewhere? Why so long?

<details>
<summary><strong>Answers</strong></summary>

1. Quorum is `(N/2)+1`. For 4 members quorum is 3, so it tolerates 1 failure — the same as a 3-member cluster — while adding write latency and cost. A 5-member cluster has quorum 3 and tolerates 2 failures. Odd sizes are strictly better.
2. Edge-triggered acts on *change notifications* — miss one and you are permanently wrong. Level-triggered re-reads *current state* and closes the gap, so missed events are self-correcting. Kubernetes is level-triggered, which is why components can restart safely.
3. The **scheduler is not running** (or is not reaching the API server). A working scheduler that cannot place a pod always leaves a `FailedScheduling` event explaining why. Silence means nobody is even looking.
4. About **5.5 minutes** by default: ~40s for the node to be marked `NotReady`, then a 300s `NoExecute` toleration before pods are evicted. The delay prevents a short network blip from causing a cluster-wide stampede. Run multiple replicas across nodes so surviving pods carry traffic during that window.

</details>

---

[← Previous: Architecture](04-architecture.md) · [All Lessons](../../index.md) · [Next: Worker Nodes →](06-worker-nodes.md)
