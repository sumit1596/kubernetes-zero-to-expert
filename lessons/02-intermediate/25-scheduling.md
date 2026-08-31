# Lesson 25 — Scheduling: Affinity, Taints & Spread

[← Previous: Rollouts](24-rollouts.md) · [All Lessons](../../index.md) · [Next: HPA →](../03-advanced/26-hpa.md)

---

> **In one sentence:** Affinity is the pod saying "I want that node"; taints are the node saying "not you"; and topology spread is the cluster saying "don't put all your eggs in one basket."

**What you will learn**

- `nodeSelector`, node affinity, pod affinity/anti-affinity
- Taints and tolerations, and why they are the opposite of affinity
- Topology spread constraints
- Priority, preemption, and spot instances

> **Play with it:** [Interactive scheduler simulator →](../../interactive/scheduler.html)

---

## The two directions

This is the whole mental model:

```
   POD says where it wants to go          NODE says who may come
   ────────────────────────────           ───────────────────────
   nodeSelector                           taints
   nodeAffinity                             ↕ answered by
   podAffinity / podAntiAffinity          tolerations
   topologySpreadConstraints
```

**Affinity attracts. Taints repel.** They are independent, and you often need both:

- A **taint** keeps everyone else *off* the GPU nodes.
- **Affinity** puts your GPU workload *on* them.

A toleration alone does not place a pod anywhere — it only means the pod *may* land on a tainted node if the scheduler happens to choose it.

---

## nodeSelector — the simple one

```yaml
spec:
  nodeSelector:
    disktype: ssd
    topology.kubernetes.io/zone: ap-south-1a
```

Exact match, all keys required. If no node matches, the pod stays `Pending` forever.

Fine for simple cases; it cannot express "prefer", "one of these values", or "not".

---

## Node affinity — the expressive one

```yaml
spec:
  affinity:
    nodeAffinity:
      # HARD requirement — no matching node means Pending
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:                    # terms are OR'd
              - key: node.kubernetes.io/instance-type
                operator: In
                values: [m5.xlarge, m5.2xlarge]  # expressions are AND'd
              - key: topology.kubernetes.io/zone
                operator: NotIn
                values: [ap-south-1c]

      # SOFT preference — scored, never blocking
      preferredDuringSchedulingIgnoredDuringExecution:
        - weight: 80                             # 1-100; higher wins
          preference:
            matchExpressions:
              - key: eks.amazonaws.com/capacityType
                operator: In
                values: [SPOT]
        - weight: 20
          preference:
            matchExpressions:
              - key: eks.amazonaws.com/capacityType
                operator: In
                values: [ON_DEMAND]
```

**Decoding the names:**

- `requiredDuringScheduling` = must be true to be placed
- `preferredDuringScheduling` = adds to the node's score
- `IgnoredDuringExecution` = **once running, the pod stays put even if the node stops matching**

> [!NOTE]
> There is no `RequiredDuringExecution` variant. That is why relabelling a node never evicts pods — only *taints* can do that, via `NoExecute`. If you need "move this pod when conditions change", you need a taint, not affinity.

Operators: `In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`.

Multiple `nodeSelectorTerms` are **OR**; `matchExpressions` inside one term are **AND**. Getting this backwards is a common source of unschedulable pods.

---

## Taints and tolerations

**Taint a node** — it now repels pods that do not tolerate it:

```bash
kubectl taint nodes gpu-node-1 dedicated=gpu:NoSchedule
kubectl taint nodes gpu-node-1 dedicated=gpu:NoSchedule-    # remove (trailing dash)
kubectl describe node gpu-node-1 | grep Taints
```

**Three effects:**

| Effect | Meaning |
|---|---|
| `NoSchedule` | New pods without a matching toleration are not placed here |
| `PreferNoSchedule` | Soft version — avoided if possible |
| `NoExecute` | Also **evicts** running pods that do not tolerate it |

**Tolerate it in the pod:**

```yaml
spec:
  tolerations:
    - key: dedicated
      operator: Equal
      value: gpu
      effect: NoSchedule

    # tolerate ANY taint with this key, whatever the value
    - key: dedicated
      operator: Exists

    # tolerate node failure for 5 min before being evicted (this is the default)
    - key: node.kubernetes.io/not-ready
      operator: Exists
      effect: NoExecute
      tolerationSeconds: 300
```

**Built-in taints Kubernetes applies automatically:**

| Taint | Applied when |
|---|---|
| `node.kubernetes.io/not-ready` | Node is not Ready |
| `node.kubernetes.io/unreachable` | Node controller lost contact |
| `node.kubernetes.io/memory-pressure` | Low memory |
| `node.kubernetes.io/disk-pressure` | Low disk |
| `node.kubernetes.io/unschedulable` | Node is cordoned |
| `node-role.kubernetes.io/control-plane` | It is a control-plane node |

That first pair, with the default 300-second toleration, is exactly the 5-minute failover delay from Lesson 5.

> [!IMPORTANT]
> **Taint + toleration is how you build dedicated node pools**, and it takes both halves:
> 1. **Taint** the nodes → nothing else can land there.
> 2. **Tolerate** the taint in your pod → it *may* land there.
> 3. **Affinity/nodeSelector** in your pod → it *will* land there.
>
> Step 3 is the one people forget. Without it, your tolerating pod is allowed on the special nodes but the scheduler may still put it on an ordinary node.

---

## Pod affinity and anti-affinity

Place pods relative to **other pods**, not to nodes.

**Anti-affinity — spread replicas across nodes (high availability):**

```yaml
affinity:
  podAntiAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      - labelSelector:
          matchLabels:
            app: checkout
        topologyKey: kubernetes.io/hostname     # "same node" = same topology
```

Reads as: *do not place me on a node that already has a pod labelled `app=checkout`.*

> [!WARNING]
> **Hard anti-affinity caps your replicas at your node count.** With `required` anti-affinity on `kubernetes.io/hostname` and 3 nodes, the 4th replica is `Pending` forever. Use `preferred` unless you genuinely need the guarantee — or, better, use topology spread constraints, which handle this correctly.

**Affinity — co-locate for latency:**

```yaml
affinity:
  podAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        podAffinityTerm:
          labelSelector:
            matchLabels:
              app: redis
          topologyKey: topology.kubernetes.io/zone   # same AZ = cheaper, faster
```

`topologyKey` defines what "together" means:

| topologyKey | "Together" means |
|---|---|
| `kubernetes.io/hostname` | Same node |
| `topology.kubernetes.io/zone` | Same availability zone |
| `topology.kubernetes.io/region` | Same region |

> [!CAUTION]
> **Pod affinity is computationally expensive.** For each candidate node the scheduler must examine pods across the whole cluster. At thousands of nodes this measurably slows scheduling. Prefer `topologySpreadConstraints` for spreading — they were designed for exactly this and are far cheaper.

---

## Topology spread constraints — the modern answer

```yaml
spec:
  topologySpreadConstraints:
    - maxSkew: 1                                    # max difference between domains
      topologyKey: topology.kubernetes.io/zone      # spread across zones
      whenUnsatisfiable: DoNotSchedule              # or ScheduleAnyway
      labelSelector:
        matchLabels:
          app: checkout
      minDomains: 3                                 # expect at least 3 zones (1.27+)

    - maxSkew: 1
      topologyKey: kubernetes.io/hostname           # AND spread across nodes
      whenUnsatisfiable: ScheduleAnyway             # soft: prefer, don't block
      labelSelector:
        matchLabels:
          app: checkout
```

**`maxSkew`** = the largest allowed difference in pod count between any two domains.

With `maxSkew: 1` and 3 zones, 7 replicas distribute as `3/2/2`. Never `5/1/1`.

| `whenUnsatisfiable` | Behaviour |
|---|---|
| `DoNotSchedule` | Hard — pod stays `Pending` rather than break the skew |
| `ScheduleAnyway` | Soft — used as a scoring preference |

> [!TIP]
> **The production pattern:** `DoNotSchedule` across **zones** (an AZ outage must not take you down) and `ScheduleAnyway` across **hosts** (nice to have, but never block a deploy for it). This gives real availability guarantees without the fragility of hard anti-affinity.

---

## Priority and preemption

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: high-priority
value: 1000000
globalDefault: false
preemptionPolicy: PreemptLowerPriority     # or Never
description: "Critical customer-facing services"
```

```yaml
spec:
  priorityClassName: high-priority
```

If a high-priority pod cannot be scheduled, the scheduler **evicts** lower-priority pods to make room.

Built-in classes: `system-cluster-critical` (2000000000) and `system-node-critical` (2000001000) — use the latter for DaemonSet agents you never want evicted (Lesson [20](./20-daemonsets.md)).

> [!CAUTION]
> Preemption is disruptive and easy to get wrong. A high-priority batch job can evict your web tier. Define **at most three or four** priority classes with clear meanings, and put `preemptionPolicy: Never` on anything that should wait rather than displace others.

---

## Spot instances

Spot/preemptible nodes are 60–90% cheaper and can be reclaimed with ~2 minutes' notice. The pattern: run *most* replicas on spot, keep a guaranteed floor on on-demand.

The reference repo implements this with a `spot_percentage` per service, rendering:

```yaml
affinity:
  nodeAffinity:
    # HARD: only the spot-capable node group
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions:
            - key: dedicated_ng
              operator: In
              values: [spotodbalanced]

    # SOFT: weighted preference splitting the fleet
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 30                    # 100 - spot_percentage
        preference:
          matchExpressions:
            - key: eks.amazonaws.com/capacityType
              operator: In
              values: [ON_DEMAND]
      - weight: 70                    # spot_percentage
        preference:
          matchExpressions:
            - key: eks.amazonaws.com/capacityType
              operator: In
              values: [SPOT]

tolerations:
  - key: dedicated_ng
    operator: Equal
    value: spotodbalanced
    effect: NoSchedule

topologySpreadConstraints:
  - maxSkew: <computed>
    topologyKey: eks.amazonaws.com/capacityType
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels:
        app: <service>
```

Reading it as a design:

1. **Required affinity + toleration** confine the workload to a spot-capable node group. (Both halves — the pattern from above.)
2. **Weighted preferences** bias placement toward spot in proportion to `spot_percentage`.
3. **Topology spread on `capacityType`** limits how lopsided the split can get, so a spot reclamation event cannot take out everything at once.
4. `ScheduleAnyway` means a spot shortage degrades placement quality rather than blocking the deploy.

That combination is a genuinely good spot strategy, and it is worth copying.

> [!IMPORTANT]
> **Spot requires your app to tolerate sudden termination**, which means everything from Lesson 24: a `preStop` hook, `SIGTERM` handling, and no in-memory state you cannot lose. Also run the **AWS Node Termination Handler** (or Karpenter, which handles it natively) so the 2-minute reclamation notice triggers a graceful drain instead of a hard kill.

The repo also defines named node pools via `dedicated_ng`: `karpenter` (the general pool), `protected` (critical services), `memory` (memory-optimised instances), `cost-guard`, and `nolimits`. A service picks one with `node_type`, and the template emits the matching affinity **and** toleration pair.

---

## Debugging scheduling

```bash
kubectl describe pod <pending-pod> | grep -A10 Events
kubectl get nodes --show-labels
kubectl describe node <node> | grep -A5 "Taints\|Allocated resources"
kubectl get pods -o wide --sort-by=.spec.nodeName
```

The `FailedScheduling` message is a complete, per-node diagnosis:

```
0/8 nodes are available:
  3 Insufficient cpu,
  2 node(s) had untolerated taint {dedicated_ng: karpenter},
  1 node(s) didn't match Pod's node affinity/selector,
  1 node(s) had volume node affinity conflict,
  1 node(s) didn't match pod topology spread constraints.
```

Read it as a checklist — every number tells you which fix to apply.

| Reason | Fix |
|---|---|
| `Insufficient cpu/memory` | Lower requests, scale the cluster, or free capacity |
| `untolerated taint` | Add a toleration |
| `didn't match node affinity/selector` | Fix the labels or the selector |
| `volume node affinity conflict` | Volume in another AZ — use `WaitForFirstConsumer` (Lesson [18](./18-pv-pvc.md)) |
| `didn't match pod topology spread` | Relax `maxSkew` or use `ScheduleAnyway` |
| `too many pods` | Node pod limit reached (Lesson [6](../01-beginner/06-worker-nodes.md)) |
| `node(s) were unschedulable` | Node is cordoned |

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Toleration without affinity | Pod is *allowed* on special nodes but not *placed* there |
| Hard anti-affinity on hostname | Replicas capped at the node count |
| `required` when `preferred` would do | Pods `Pending` unnecessarily |
| Pod affinity at large scale | Slow scheduling |
| Expecting affinity to evict | It is `IgnoredDuringExecution` — only `NoExecute` taints evict |
| Terms vs expressions confusion | Terms are OR, expressions are AND |
| Spot without graceful shutdown | Dropped requests on every reclamation |
| Too many priority classes | Unpredictable preemption cascades |

---

## Try it yourself

**1. Label and select a node.**
```bash
NODE=$(kubectl get nodes -o jsonpath='{.items[1].metadata.name}')
kubectl label node $NODE disktype=ssd
kubectl run picky --image=nginx --overrides="{\"spec\":{\"nodeSelector\":{\"disktype\":\"ssd\"}}}"
kubectl get pod picky -o wide
```
It landed on `$NODE`. Now make it impossible:
```bash
kubectl delete pod picky
kubectl run picky --image=nginx --overrides='{"spec":{"nodeSelector":{"disktype":"unobtainium"}}}'
sleep 5
kubectl describe pod picky | grep -A4 Events
```
Expected: `didn't match Pod's node affinity/selector`.
```bash
kubectl delete pod picky
```

**2. Taint a node and watch pods avoid it.**
```bash
kubectl taint node $NODE special=true:NoSchedule
kubectl create deployment spread --image=nginx --replicas=6
sleep 10
kubectl get pods -l app=spread -o wide | awk '{print $7}' | sort | uniq -c
```
Zero pods on `$NODE`. Now tolerate it:
```bash
kubectl patch deployment spread -p '{"spec":{"template":{"spec":{"tolerations":[{"key":"special","operator":"Equal","value":"true","effect":"NoSchedule"}]}}}}'
sleep 15
kubectl get pods -l app=spread -o wide | awk '{print $7}' | sort | uniq -c
```
Pods can now land there.

**3. Topology spread in action.**
```bash
kubectl delete deployment spread
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: Deployment
metadata: {name: even}
spec:
  replicas: 6
  selector: {matchLabels: {app: even}}
  template:
    metadata: {labels: {app: even}}
    spec:
      tolerations: [{key: special, operator: Exists}]
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: DoNotSchedule
          labelSelector: {matchLabels: {app: even}}
      containers: [{name: c, image: nginx:1.25, resources: {requests: {cpu: 10m}}}]
EOF

sleep 20
kubectl get pods -l app=even -o wide | awk 'NR>1{print $7}' | sort | uniq -c
```
Expected: an even distribution — with 3 nodes and 6 pods, `2/2/2`. Never `4/1/1`.

**4. Hit the hard-anti-affinity wall.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: Deployment
metadata: {name: strict}
spec:
  replicas: 10                  # more replicas than nodes
  selector: {matchLabels: {app: strict}}
  template:
    metadata: {labels: {app: strict}}
    spec:
      tolerations: [{key: special, operator: Exists}]
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            - labelSelector: {matchLabels: {app: strict}}
              topologyKey: kubernetes.io/hostname
      containers: [{name: c, image: nginx:1.25}]
EOF

sleep 15
kubectl get pods -l app=strict | grep -c Running
kubectl get pods -l app=strict | grep -c Pending
```
Running equals your node count; the rest are `Pending` **forever**. That is the trap.

**5. Clean up.**
```bash
kubectl delete deployment even strict
kubectl taint node $NODE special=true:NoSchedule-
kubectl label node $NODE disktype-
```

---

## Recap

| Concept | One line |
|---|---|
| `nodeSelector` | Exact label match; simplest form |
| `nodeAffinity` required | Hard rule — no match means `Pending` |
| `nodeAffinity` preferred | Weighted scoring; never blocks |
| `IgnoredDuringExecution` | Running pods are never moved by affinity |
| Taint | The node repels pods |
| Toleration | The pod may ignore a taint — but is not *drawn* to it |
| `NoExecute` | The only mechanism that evicts running pods |
| Dedicated pool | Taint **+** toleration **+** affinity. All three. |
| Pod anti-affinity | Spread relative to other pods; `required` caps replicas at node count |
| Topology spread | The modern, cheaper way to spread; `maxSkew` controls imbalance |
| PriorityClass | Higher priority can preempt lower |
| Spot | Weighted preference + spread on `capacityType` + graceful shutdown |

---

## Check yourself

1. You add a toleration for the GPU taint. Will your pod run on a GPU node?
2. Why does relabelling a node not move the pods already on it?
3. `required` anti-affinity on hostname, 3 nodes, `replicas: 5`. What happens?
4. Terms vs expressions: which is OR and which is AND?

<details>
<summary><strong>Answers</strong></summary>

1. **Maybe.** A toleration only makes the pod *eligible* for tainted nodes; it does not attract it. The scheduler may still pick an ordinary node. To guarantee placement you also need `nodeSelector` or `nodeAffinity` matching the GPU nodes' labels. Taint = permission, affinity = direction.
2. Node affinity is `IgnoredDuringExecution` — it is evaluated only at scheduling time. There is deliberately no `RequiredDuringExecution` variant. The only mechanism that evicts running pods based on node state is a `NoExecute` **taint**.
3. Three pods run — one per node — and **two stay `Pending` forever**. Hard anti-affinity on `kubernetes.io/hostname` allows at most one pod per node, so replicas are capped at the node count. Use `preferred` anti-affinity, or `topologySpreadConstraints` with `maxSkew`.
4. **`nodeSelectorTerms` are OR'd** (any term satisfied is enough); **`matchExpressions` within a term are AND'd** (all must match). So "m5.xlarge OR in zone 1a" needs two terms, while "m5.xlarge AND in zone 1a" needs two expressions in one term.

</details>

---

**You have finished the Intermediate level.** You can now run stateful and batch workloads, route real traffic, manage config and storage, size resources honestly, write correct probes, and ship without downtime.

[← Previous: Rollouts](24-rollouts.md) · [All Lessons](../../index.md) · [Next: HPA →](../03-advanced/26-hpa.md)
