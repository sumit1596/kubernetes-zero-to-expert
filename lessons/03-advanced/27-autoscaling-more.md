# Lesson 27 — VPA, Cluster Autoscaler, Karpenter & KEDA

[← Previous: HPA](26-hpa.md) · [All Lessons](../../index.md) · [Next: RBAC →](28-rbac.md)

---

> **In one sentence:** HPA scales pods sideways, VPA sizes them, the cluster autoscaler and Karpenter add machines, and KEDA scales on things that are not CPU.

**What you will learn**

- The four autoscaling dimensions and how they interact
- VPA modes, and why HPA and VPA fight
- Cluster Autoscaler vs Karpenter
- KEDA: queue-driven and scale-to-zero

---

## Four dimensions

```
                        ┌─────────────────────────────┐
   HOW MANY PODS  ──►   │  HPA   (replicas)           │
                        │  KEDA  (replicas, any event)│
                        └─────────────────────────────┘
                        ┌─────────────────────────────┐
   HOW BIG A POD  ──►   │  VPA   (requests/limits)    │
                        └─────────────────────────────┘
                        ┌─────────────────────────────┐
   HOW MANY NODES ──►   │  Cluster Autoscaler         │
                        │  Karpenter                  │
                        └─────────────────────────────┘
```

You almost always need **two**: something that adds pods, and something that adds nodes. HPA without a node autoscaler just produces `Pending` pods.

---

## VPA — Vertical Pod Autoscaler

VPA watches actual usage and recommends (or applies) better `requests` and `limits`.

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: checkout
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkout
  updatePolicy:
    updateMode: "Off"          # Off | Initial | Recreate | Auto
  resourcePolicy:
    containerPolicies:
      - containerName: checkout
        minAllowed: {cpu: 50m,  memory: 128Mi}
        maxAllowed: {cpu: "2",  memory: 4Gi}
        controlledResources: ["cpu", "memory"]
        controlledValues: RequestsOnly    # don't touch limits
```

| Mode | Behaviour |
|---|---|
| `Off` | **Recommend only.** Nothing changes. |
| `Initial` | Apply recommendations to *new* pods only |
| `Recreate` | Evict and recreate pods to apply new values |
| `Auto` | Currently the same as `Recreate` |

```bash
kubectl describe vpa checkout
```
```
Recommendation:
  Container Recommendations:
    Container Name:  checkout
    Lower Bound:   cpu: 76m    memory: 262144k
    Target:        cpu: 180m   memory: 419430k     ← use this
    Upper Bound:   cpu: 412m   memory: 1073741824
```

> [!IMPORTANT]
> **Run VPA in `Off` mode and use it as an advisor.** This is the highest-value, lowest-risk way to use it. Point it at every workload, let it observe for a week, then review the recommendations and update your manifests in Git. You get right-sized resources without anything mutating production behind your back, and the change is reviewed and version-controlled.

> [!CAUTION]
> **VPA in `Recreate`/`Auto` mode evicts pods to resize them.** Historically this caused genuine outages when it decided to restart several pods at once. It respects PodDisruptionBudgets (Lesson [40](../04-expert/40-production-patterns.md)) — set them before enabling automatic mode, or do not enable it.
>
> **In-place pod resizing** (KEP-1287, beta in 1.33) removes the eviction entirely by changing cgroup values on a running container. Once that is stable in your cluster version, `Auto` mode becomes far more attractive.

> [!WARNING]
> **Never run HPA and VPA on the same metric.** HPA sees high CPU and adds replicas, which lowers per-pod CPU; VPA sees low per-pod CPU and shrinks requests, which raises utilisation; HPA adds more replicas. They oscillate.
>
> Safe combinations:
> - HPA on **CPU** + VPA on **memory only** (`controlledResources: ["memory"]`)
> - HPA on a **custom metric** (rps, queue depth) + VPA on CPU and memory
> - VPA in `Off` mode alongside anything

---

## Cluster Autoscaler

Watches for `Pending` pods and adds nodes to an existing node group.

```yaml
# key deployment args
--nodes=2:20:my-node-group-a
--nodes=1:10:my-node-group-b
--scale-down-utilization-threshold=0.5      # remove a node under 50% utilised
--scale-down-unneeded-time=10m              # after 10 min of being unneeded
--balance-similar-node-groups=true          # spread across AZs
--expander=least-waste                      # which group to grow
```

**Scale up:** a pod is `Pending` because of insufficient resources → simulate which node group would fit it → increase that group's desired size.

**Scale down:** a node is under-utilised for `scale-down-unneeded-time` **and** all its pods can be rescheduled elsewhere → drain and terminate.

**Pods that block scale-down:**

| Blocker | Fix |
|---|---|
| No controller (bare pod) | Use a Deployment |
| A PodDisruptionBudget that would be violated | Correct — that is the point |
| `emptyDir` with data | Annotate `safe-to-evict: "true"` if the data is disposable |
| A local `hostPath` volume | Redesign |
| Restrictive affinity that prevents rescheduling | Loosen it |
| kube-system pods with no PDB | Add PDBs |

```yaml
metadata:
  annotations:
    cluster-autoscaler.kubernetes.io/safe-to-evict: "false"   # never move this pod
```

The reference repo's Terraform grants the autoscaler its IAM permissions via IRSA — `autoscaling:SetDesiredCapacity`, `autoscaling:TerminateInstanceInAutoScalingGroup`, `DescribeAutoScalingGroups` — bound to a specific ServiceAccount through the cluster's OIDC provider (Lesson [29](./29-serviceaccounts.md)). Node groups are tagged `k8s.io/cluster-autoscaler/enabled=TRUE` so the autoscaler discovers them.

---

## Karpenter — the modern replacement

Cluster Autoscaler works within **pre-defined node groups**. Karpenter provisions **exactly the right instance** for the pending pods, with no node groups at all.

```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: default
spec:
  template:
    metadata:
      labels:
        dedicated_ng: karpenter
    spec:
      taints:
        - key: dedicated_ng
          value: karpenter
          effect: NoSchedule
      requirements:
        - key: kubernetes.io/arch
          operator: In
          values: ["amd64"]
        - key: karpenter.sh/capacity-type
          operator: In
          values: ["spot", "on-demand"]      # prefers spot, falls back
        - key: karpenter.k8s.aws/instance-category
          operator: In
          values: ["c", "m", "r"]
        - key: karpenter.k8s.aws/instance-generation
          operator: Gt
          values: ["4"]
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default
      expireAfter: 720h                       # recycle nodes weekly (patching)

  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 1m
    budgets:
      - nodes: "10%"                          # disrupt at most 10% at a time
```

| | Cluster Autoscaler | Karpenter |
|---|---|---|
| Node types | Fixed groups you define | Chosen per workload from the whole catalogue |
| Provisioning speed | 1–3 min (via ASG) | ~40 s (direct EC2) |
| Bin packing | Within group constraints | Actively consolidates |
| Spot handling | Via ASG mixed policies | Native, with interruption handling |
| Consolidation | Basic scale-down | Replaces several small nodes with one right-sized one |
| Portability | Multi-cloud | AWS (Azure support exists) |

> [!TIP]
> **Consolidation is where Karpenter earns its keep.** It continuously asks: "could these pods fit on fewer or cheaper nodes?" and, if so, provisions the replacement, drains the old, and terminates it. On a fleet with varied pod sizes this routinely cuts compute spend 20–40% with no application changes (Lesson [43](../04-expert/43-cost.md)).

> [!CAUTION]
> Consolidation means **your nodes are replaced constantly** — this is normal and healthy, but it demands that your workloads tolerate disruption: PodDisruptionBudgets, `preStop` hooks, graceful `SIGTERM`. Use `disruption.budgets` to cap the churn rate. Everything in Lesson 24 becomes mandatory rather than merely advisable.

The reference repo runs Karpenter as its default pool (`node_type: karpenter` on 206 of ~279 services), with separate pools for `protected` (critical services isolated from consolidation churn), `memory` (memory-optimised instances), and `cost-guard`. That segmentation is a good pattern: aggressive consolidation for the bulk of the fleet, stability for the services that cannot tolerate it.

---

## KEDA — event-driven autoscaling

HPA scales on CPU or a metric you have plumbed into the metrics API. **KEDA** scales on *anything*, from 60+ built-in scalers, and can scale **to zero**.

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: order-worker
spec:
  scaleTargetRef:
    name: order-worker            # the Deployment
  pollingInterval: 30
  cooldownPeriod: 300
  minReplicaCount: 0              # ← SCALE TO ZERO
  maxReplicaCount: 50

  triggers:
    - type: aws-sqs-queue
      metadata:
        queueURL: https://sqs.<region>.amazonaws.com/<account>/orders
        queueLength: "30"         # 1 pod per 30 messages
        awsRegion: "ap-south-1"
        identityOwner: "operator" # use the KEDA operator's IRSA role

    - type: kafka
      metadata:
        bootstrapServers: kafka.internal:9092
        topic: orders
        consumerGroup: order-workers
        lagThreshold: "100"       # 1 pod per 100 messages of lag

    - type: cpu
      metricType: Utilization
      metadata:
        value: "70"

  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleUp:
          stabilizationWindowSeconds: 0
          policies:
            - type: Percent
              value: 100
              periodSeconds: 15
        scaleDown:
          stabilizationWindowSeconds: 300
```

**How it works:** KEDA does not replace the HPA — it *creates* one and feeds it external metrics through its own metrics adapter. `minReplicaCount: 0` is handled by KEDA itself (an HPA cannot go below 1): KEDA scales the Deployment to 0, then watches the trigger and scales it back to 1 when work appears, handing control back to the HPA.

Scalers include: SQS, Kafka, RabbitMQ, Redis lists/streams, Prometheus, Postgres, MySQL, MongoDB, Azure Service Bus, GCP Pub/Sub, cron, and a generic `metrics-api`.

> [!IMPORTANT]
> **Queue depth is a far better signal than CPU for workers.** A worker polling SQS may sit at 5% CPU while 40,000 messages back up — CPU-based autoscaling will never react. Scaling on `queueLength` targets the thing you actually care about: how far behind you are.

The reference repo uses KEDA for exactly this, with 18 services scaling on SQS depth and one on a `metrics-api` endpoint. It also uses `HTTPScaledObject` for scale-to-zero on low-traffic services:

```yaml
apiVersion: http.keda.sh/v1alpha1
kind: HTTPScaledObject
spec:
  hosts: [<service>.<env>.svc.cluster.local]
  targetPendingRequests: 100
  scaledownPeriod: 3600
  replicas: {min: 0, max: 1}
```

The KEDA HTTP add-on puts a proxy in front of the service; a request to a scaled-to-zero service is *held* while the pod starts. Staging environments that idle overnight cost nothing.

> [!WARNING]
> **Scale-to-zero means the first request pays the cold start** — image pull plus application boot, which can be 10–60 seconds. Excellent for internal tools, batch workers and staging. Rarely acceptable for customer-facing traffic, unless you can keep the image warm on the node and boot in under a second.

---

## Putting it together

A realistic production stack:

```
  KEDA (queue depth) ──► Deployment replicas ──► Pending pods
                                                      │
                                                      ▼
                                          Karpenter provisions nodes
                                                      │
                                                      ▼
                                          Pods scheduled, work drains
                                                      │
                                                      ▼
                                    Queue empties, KEDA scales to 0
                                                      │
                                                      ▼
                                    Karpenter consolidates empty nodes
```

And separately, VPA in `Off` mode advising you on requests once a week.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| HPA with no node autoscaler | `Pending` pods at peak |
| HPA + VPA on the same resource | Endless oscillation |
| VPA `Auto` without PDBs | Mass eviction during resize |
| Karpenter without `preStop`/PDBs | Consolidation drops requests |
| Scale-to-zero on customer traffic | Cold-start latency on the first request |
| Cluster Autoscaler with unevictable pods | Nodes never scale down |
| No `disruption.budgets` in Karpenter | Too much simultaneous node churn |
| Scaling workers on CPU | Idle-looking pods with a 40k message backlog |

---

## Try it yourself

**1. VPA in recommend-only mode.**
```bash
git clone https://github.com/kubernetes/autoscaler.git
cd autoscaler/vertical-pod-autoscaler
./hack/vpa-up.sh

kubectl create deployment sizeme --image=nginx:1.25
kubectl set resources deployment sizeme --requests=cpu=500m,memory=512Mi

cat <<'EOF' | kubectl apply -f -
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata: {name: sizeme}
spec:
  targetRef: {apiVersion: apps/v1, kind: Deployment, name: sizeme}
  updatePolicy: {updateMode: "Off"}
EOF

echo "wait ~10 minutes for a recommendation, then:"
kubectl describe vpa sizeme | grep -A12 Recommendation
```
An idle nginx requesting 500m CPU will be recommended something like 25m. **That gap is real money**, multiplied across every workload.

**2. KEDA scaling on a cron trigger** (no external queue needed).
```bash
helm repo add kedacore https://kedacore.github.io/charts
helm repo update
helm install keda kedacore/keda --namespace keda --create-namespace
kubectl wait -n keda --for=condition=available deployment/keda-operator --timeout=180s

kubectl create deployment cronscale --image=nginx:1.25 --replicas=0

cat <<'EOF' | kubectl apply -f -
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: {name: cronscale}
spec:
  scaleTargetRef: {name: cronscale}
  minReplicaCount: 0
  maxReplicaCount: 5
  pollingInterval: 15
  cooldownPeriod: 30
  triggers:
    - type: cron
      metadata:
        timezone: UTC
        start: "*/4 * * * *"     # scale up every 4 minutes
        end: "2-59/4 * * * *"    # back down 2 minutes later
        desiredReplicas: "3"
EOF

kubectl get scaledobject cronscale
kubectl get hpa                       # KEDA created an HPA for you
kubectl get deployment cronscale --watch
```
Watch replicas go 0 → 3 → 0 on the schedule. **Scale to zero, then back, automatically.**

**3. Clean up.**
```bash
kubectl delete scaledobject cronscale
kubectl delete deployment cronscale sizeme --ignore-not-found
kubectl delete vpa sizeme --ignore-not-found
```

---

## Recap

| Tool | Scales | Key point |
|---|---|---|
| **HPA** | Pod count | CPU/memory/custom metrics; needs requests |
| **VPA** | Pod size | Run in `Off` mode as an advisor; conflicts with HPA |
| **Cluster Autoscaler** | Node count | Works within predefined node groups |
| **Karpenter** | Node count + type | Picks the right instance; consolidates aggressively |
| **KEDA** | Pod count | 60+ event sources; scale to zero |
| Combination | — | Something for pods **and** something for nodes |
| Queue depth | — | A far better worker signal than CPU |
| Consolidation | — | Big savings, but demands PDBs and graceful shutdown |

---

## Check yourself

1. Why do HPA and VPA fight?
2. Your cluster autoscaler never removes an under-used node. Name two causes.
3. When is scale-to-zero a bad idea?
4. Why is queue depth better than CPU for a worker?

<details>
<summary><strong>Answers</strong></summary>

1. HPA reacts to per-pod utilisation by changing the *number* of pods; VPA reacts to per-pod utilisation by changing the *size* of pods. Adding replicas lowers per-pod CPU, so VPA shrinks requests, which raises utilisation, so HPA adds replicas. They chase each other. Split the signals: HPA on a custom metric or CPU, VPA on memory only — or keep VPA in `Off` mode.
2. (a) A pod on that node **cannot be rescheduled** — a bare pod with no controller, a `hostPath`/local volume, restrictive affinity, or a kube-system pod with no PDB. (b) A **PodDisruptionBudget** would be violated by the eviction (which is correct behaviour). Also check `safe-to-evict: "false"` annotations and `scale-down-utilization-threshold`.
3. For **customer-facing traffic**, because the first request after idling pays the full cold start — image pull plus application boot, often 10–60 seconds. It is excellent for internal tools, batch workers, dev/staging environments and anything where a slow first request is acceptable.
4. Because a worker's CPU usage does not reflect its backlog. A pod polling SQS can sit at 5% CPU with 40,000 messages queued — CPU autoscaling sees an idle service and does nothing. Queue depth measures the thing that matters (how far behind you are) and reacts the moment work arrives.

</details>

---

[← Previous: HPA](26-hpa.md) · [All Lessons](../../index.md) · [Next: RBAC →](28-rbac.md)
