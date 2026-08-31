# Lesson 43 — Cost Optimization

[← Previous: Disaster Recovery](42-disaster-recovery.md) · [All Lessons](../../index.md) · [Next: Multi-Environment →](44-multi-env.md)

---

> **In one sentence:** Most Kubernetes clusters run at under 20% real utilisation, and almost all of that waste comes from resource requests nobody ever measured.

**What you will learn**

- Where the money actually goes
- Right-sizing from real data
- Spot, bin-packing, scale-to-zero, night scaling
- Cost attribution and showback

---

## Where the money goes

A typical cloud Kubernetes bill:

| Item | Share |
|---|---|
| Compute (EC2 / VM) | 60–75% |
| Storage (EBS, snapshots) | 8–15% |
| Data transfer (cross-AZ, egress) | 5–15% |
| Load balancers | 3–8% |
| Managed control plane | 1–3% |
| Observability (logs, metrics) | 5–20% |

Compute dominates. And compute is driven by **resource requests**, not by usage — which is why over-requesting is the single largest source of waste in nearly every cluster.

---

## The utilisation gap

```bash
# what is requested?
kubectl get pods -A -o json | python3 -c "
import json,sys,re
def cpu(v):
    return float(v[:-1])/1000 if v.endswith('m') else float(v)
def mem(v):
    u={'Ki':1024,'Mi':1024**2,'Gi':1024**3,'K':1e3,'M':1e6,'G':1e9}
    m=re.match(r'^(\d+(?:\.\d+)?)([A-Za-z]*)$', v)
    return float(m.group(1))*u.get(m.group(2),1)
c=m=0
for p in json.load(sys.stdin)['items']:
    for ct in p['spec']['containers']:
        r=ct.get('resources',{}).get('requests',{})
        if 'cpu' in r: c+=cpu(r['cpu'])
        if 'memory' in r: m+=mem(r['memory'])
print(f'requested: {c:.1f} CPU, {m/1024**3:.1f} GiB')
"

# what is actually used?
kubectl top pod -A --no-headers | awk '{c+=$3; m+=$4} END {print "used:      " c/1000 " CPU, " m/1024 " GiB"}'
```

Typical result: **requested 3–5× used**. Every one of those unused cores is billed.

In PromQL:
```promql
# CPU waste per namespace, in cores
sum by (namespace) (kube_pod_container_resource_requests{resource="cpu"})
  - sum by (namespace) (rate(container_cpu_usage_seconds_total{container!=""}[1h]))

# cluster-wide request efficiency
sum(rate(container_cpu_usage_seconds_total{container!=""}[1h]))
  / sum(kube_pod_container_resource_requests{resource="cpu"})
```
Below 0.3 is common. Above 0.5 is good.

---

## 1. Right-sizing — the biggest win

Set requests from measured data (Lesson [22](../02-intermediate/22-resources.md)), not from a guess someone made in 2023.

```promql
# CPU: p95 over a week
quantile_over_time(0.95,
  rate(container_cpu_usage_seconds_total{namespace="prod",container!=""}[5m])[7d:5m])

# Memory: max over a week
max_over_time(container_memory_working_set_bytes{namespace="prod",container!=""}[7d])
```

Then let VPA in `Off` mode check your work (Lesson [27](../03-advanced/27-autoscaling-more.md)):

```bash
kubectl get vpa -A -o custom-columns=\
NS:.metadata.namespace,\
NAME:.metadata.name,\
CPU:.status.recommendation.containerRecommendations[0].target.cpu,\
MEM:.status.recommendation.containerRecommendations[0].target.memory
```

> [!TIP]
> **Run VPA in recommend-only mode across every workload for a week, then bulk-review.** It costs nothing, changes nothing, and typically identifies 30–50% of your compute spend as recoverable. It is the highest return-per-hour action in this entire lesson.

Set a policy with LimitRange so new workloads cannot be wildly wrong (Lesson [12](../01-beginner/12-namespaces.md)):
```yaml
maxLimitRequestRatio:
  cpu: "4"
  memory: "2"
```

---

## 2. Spot instances — 60–90% off

```yaml
# Karpenter: prefer spot, fall back to on-demand
requirements:
  - key: karpenter.sh/capacity-type
    operator: In
    values: ["spot", "on-demand"]
```

Or a weighted split for a guaranteed on-demand floor (Lesson [25](../02-intermediate/25-scheduling.md)):
```yaml
preferredDuringSchedulingIgnoredDuringExecution:
  - weight: 70
    preference:
      matchExpressions:
        - {key: eks.amazonaws.com/capacityType, operator: In, values: [SPOT]}
  - weight: 30
    preference:
      matchExpressions:
        - {key: eks.amazonaws.com/capacityType, operator: In, values: [ON_DEMAND]}
```

**Good on spot:** stateless web services with 3+ replicas, batch jobs, CI runners, dev and staging, anything already designed for churn.

**Bad on spot:** databases and stateful singletons, jobs longer than the reclamation notice, anything without graceful shutdown.

> [!IMPORTANT]
> **Spot requires everything from Lesson 40.** Two minutes' notice, then the node is gone. Without `preStop`, SIGTERM handling and PDBs, spot converts a cost saving into user-visible errors several times a day. Run the AWS Node Termination Handler (or Karpenter, which handles interruption natively) so the notice triggers a graceful drain.

---

## 3. Bin packing and consolidation

Twenty nodes at 30% utilisation should be seven nodes at 85%.

Karpenter's consolidation does this continuously:
```yaml
disruption:
  consolidationPolicy: WhenEmptyOrUnderutilized
  consolidateAfter: 1m
  budgets:
    - nodes: "10%"          # cap the churn
```

It also right-sizes the *nodes themselves* — replacing three `m5.large` with one `m5.xlarge` when that fits better. On a fleet with varied pod sizes this routinely cuts compute 20–40%.

> [!TIP]
> **Fewer, larger nodes are usually cheaper**, because each node pays a fixed overhead: the kubelet, the container runtime, the OS, `kube-reserved`, and a DaemonSet pod for every agent you run. On a 2-vCPU node that overhead can be 25% of capacity; on a 16-vCPU node it is closer to 5%. It also reduces DaemonSet multiplication (Lesson [20](../02-intermediate/20-daemonsets.md)).
>
> The counterweight: larger nodes mean a bigger blast radius per failure and coarser scaling granularity. Somewhere in the 8–16 vCPU range is a common sweet spot.

---

## 4. Scale to zero and night scaling

Non-production environments are idle most of the time. You are paying 24/7 for something used 40 hours a week.

**KEDA cron scaling** (Lesson [27](../03-advanced/27-autoscaling-more.md)):
```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: {name: staging-app}
spec:
  scaleTargetRef: {name: staging-app}
  minReplicaCount: 0
  maxReplicaCount: 3
  triggers:
    - type: cron
      metadata:
        timezone: Asia/Kolkata
        start: "0 9 * * 1-5"      # up at 9am weekdays
        end: "0 21 * * 1-5"       # down at 9pm
        desiredReplicas: "2"
```

**KEDA HTTP scale-to-zero** for on-demand wake-up:
```yaml
apiVersion: http.keda.sh/v1alpha1
kind: HTTPScaledObject
spec:
  hosts: [staging-app.staging.svc.cluster.local]
  targetPendingRequests: 100
  scaledownPeriod: 3600
  replicas: {min: 0, max: 2}
```
The first request is held while the pod starts. Idle staging costs nothing.

**Night scaling for production** — reduce, do not zero. The reference repo does exactly this: a nightly script reads every HPA in the production namespace, **backs up each `minReplicas` to JSON and uploads it to S3** (both a `latest` and a timestamped archive), then patches `minReplicas` down to a per-service `night_min_rep` value declared in the service catalog. A morning job restores from the backup, and both send notifications to a chat webhook.

Three details worth copying:
- **Back up before mutating**, to durable storage outside the cluster (Lesson [42](./42-disaster-recovery.md))
- **Per-service night floors**, not a global one — some services must stay at capacity
- **Notify**, so the change is visible and a failure is noticed

Running production at 40% overnight for 10 hours a day is roughly a **25% compute saving** with no user impact.

---

## 5. Storage

| Action | Saving |
|---|---|
| `gp2` → `gp3` | ~20% on EBS, with better baseline performance |
| Delete unbound PVs | Often several TB in an old cluster |
| Prune old snapshots | Snapshots accumulate silently forever |
| Right-size volumes | They can only grow — start small |
| Lifecycle rules on log buckets | Move to infrequent-access / Glacier |

```bash
# unbound PVs — pure waste
kubectl get pv --field-selector status.phase=Available

# Released PVs still holding disks
kubectl get pv --field-selector status.phase=Released

# PVCs with no pod using them
kubectl get pvc -A -o json | python3 -c "
import json,sys,subprocess
pods = json.loads(subprocess.check_output(['kubectl','get','pods','-A','-o','json']))
used = {(p['metadata']['namespace'], v['persistentVolumeClaim']['claimName'])
        for p in pods['items'] for v in (p['spec'].get('volumes') or [])
        if 'persistentVolumeClaim' in v}
for c in json.load(sys.stdin)['items']:
    key = (c['metadata']['namespace'], c['metadata']['name'])
    if key not in used:
        print('unused PVC:', '/'.join(key), c['spec']['resources']['requests']['storage'])
"
```

---

## 6. Data transfer — the invisible bill

Cross-AZ traffic costs roughly $0.01/GB **each way**. At scale that is real money, and it never appears on a dashboard.

```yaml
# Topology-aware routing: prefer endpoints in the same zone
apiVersion: v1
kind: Service
metadata:
  name: checkout
  annotations:
    service.kubernetes.io/topology-mode: Auto      # 1.27+
spec:
  selector: {app: checkout}
  ports: [{port: 80, targetPort: 8000}]
```

kube-proxy then prefers same-zone endpoints, falling back across zones when a zone lacks capacity. Cheaper *and* lower latency.

> [!CAUTION]
> Topology-aware routing needs enough endpoints in every zone. With 3 replicas across 3 zones and one zone's pod unhealthy, traffic concentrates. Kubernetes has safeguards, but validate under load before enabling it on a critical service.

Also: use **VPC endpoints** for S3/ECR so pulls do not traverse a NAT gateway (NAT data processing is often a surprisingly large line item), and consolidate load balancers behind one Ingress (Lesson [14](../02-intermediate/14-ingress.md)).

---

## 7. Observability spend

Logs and metrics routinely reach 20% of the bill.

| Action | Saving |
|---|---|
| Drop health-check access logs | Often 50%+ of log volume (Lesson [34](../03-advanced/34-logging.md)) |
| `info` not `debug` in production | 80–95% |
| Reduce metric cardinality | Prometheus memory and storage |
| Shorter retention for high-volume, low-value data | Direct |
| `metric_relabel_configs` to drop unused series | Direct |

```yaml
# drop metrics nobody queries
metric_relabel_configs:
  - source_labels: [__name__]
    regex: 'go_gc_duration_seconds.*|promhttp_.*'
    action: drop
```

---

## Attribution — the thing that makes it stick

You cannot manage what you cannot attribute.

```yaml
metadata:
  labels:
    team: payments
    cost-center: "4471"
    environment: production
    app.kubernetes.io/name: checkout
```

Install **OpenCost** (CNCF, open source) or Kubecost:
```bash
helm repo add opencost https://opencost.github.io/opencost-helm-chart
helm install opencost opencost/opencost -n opencost --create-namespace
```

It joins cloud billing data to Kubernetes objects and answers "which namespace / team / label costs what?"

> [!IMPORTANT]
> **Showback changes behaviour more than any technical optimisation.** A monthly report saying "team-payments: $14,200, of which $9,100 is unused requests" produces action that a platform team's request never will. Engineers optimise what they can see attributed to them. Add `team` and `cost-center` labels on day one — retrofitting across hundreds of services is genuinely painful.

---

## Reserved capacity and Savings Plans

Once your baseline is stable, commit to it.

| Option | Discount | Flexibility |
|---|---|---|
| On-demand | 0% | Total |
| Savings Plans (1yr, no upfront) | ~28% | High — any instance family |
| Savings Plans (3yr, all upfront) | ~50% | High |
| Reserved Instances (3yr) | ~60% | Low — specific family |
| Spot | 60–90% | Can be reclaimed |

**The layered strategy:**
1. Right-size first — never commit to waste.
2. Cover the steady baseline with Savings Plans.
3. Serve the variable middle with on-demand.
4. Run burst and batch on spot.

> [!WARNING]
> **Right-size before you commit.** A 3-year commitment on over-provisioned capacity locks in your waste for three years. Do the boring optimisation first; then buy the discount on what remains.

---

## A prioritised action list

| # | Action | Typical saving | Effort |
|---|---|---|---|
| 1 | Right-size requests from VPA recommendations | **30–50%** | Medium |
| 2 | Non-prod off outside working hours | 60% of non-prod | Low |
| 3 | Spot for stateless workloads | 60–90% of that compute | Medium |
| 4 | Karpenter consolidation | 20–40% | Medium |
| 5 | Delete orphaned PVs and snapshots | Varies, often large | **Low** |
| 6 | Drop health-check logs | 50% of log spend | Low |
| 7 | `gp2` → `gp3` | 20% of EBS | **Low** |
| 8 | Consolidate load balancers behind one Ingress | $20/mo each | Low |
| 9 | Topology-aware routing | 5–15% of transfer | Low |
| 10 | Savings Plans on the right-sized baseline | 28–50% | Low |

Start with 5, 7 and 2 — they are quick, safe, and buy you credibility for the bigger items.

---

## Try it yourself

**1. Measure your own gap.**
```bash
kubectl top nodes
kubectl top pod -A --sort-by=cpu | head -15

kubectl describe nodes | grep -A5 "Allocated resources" | grep -E "cpu|memory"
```
Compare "Allocated resources" (the sum of **requests**) with `kubectl top nodes` (actual usage). The difference is your waste.

**2. Find orphaned storage.**
```bash
kubectl get pv --field-selector status.phase=Available
kubectl get pv --field-selector status.phase=Released
kubectl get pv -o custom-columns=NAME:.metadata.name,SIZE:.spec.capacity.storage,STATUS:.status.phase,CLAIM:.spec.claimRef.name
```

**3. Find BestEffort pods — invisible to the scheduler and first to be evicted.**
```bash
kubectl get pods -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,QOS:.status.qosClass | grep BestEffort
```

**4. Find single-replica LoadBalancer Services (each one a monthly bill).**
```bash
kubectl get svc -A --field-selector spec.type=LoadBalancer
```

**5. Simulate night scaling, with a backup first.**
```bash
kubectl create deployment nightly --image=nginx:1.25 --replicas=6
kubectl autoscale deployment nightly --min=6 --max=12 --cpu-percent=70

# BACK UP before mutating — the pattern from the reference repo
kubectl get hpa nightly -o jsonpath='{.spec.minReplicas}' > /tmp/hpa-backup.txt
cat /tmp/hpa-backup.txt

# scale down for the night
kubectl patch hpa nightly -p '{"spec":{"minReplicas":2}}'
kubectl get hpa nightly

# restore in the morning
kubectl patch hpa nightly -p "{\"spec\":{\"minReplicas\":$(cat /tmp/hpa-backup.txt)}}"
kubectl get hpa nightly
```
**6 → 2 replicas for 10 hours a day is a ~28% saving on that service**, with no user impact.

**6. Clean up.**
```bash
kubectl delete hpa nightly; kubectl delete deployment nightly
```

---

## Recap

| Lever | Saving |
|---|---|
| Right-size requests | **30–50%** — the single biggest win |
| Spot instances | 60–90% on eligible workloads |
| Karpenter consolidation | 20–40% |
| Non-prod off out of hours | 60% of non-prod |
| Night scaling production | ~25% |
| Delete orphaned PVs/snapshots | Often large, always easy |
| `gp2` → `gp3` | ~20% of EBS |
| One Ingress, not N LoadBalancers | $20/month each |
| Drop health-check logs | 50% of log spend |
| Topology-aware routing | 5–15% of transfer |
| Savings Plans (after right-sizing) | 28–50% |
| Labels + OpenCost | Makes all of the above visible and owned |

---

## Check yourself

1. Why do resource requests drive cost even when pods are idle?
2. Why right-size before buying a Savings Plan?
3. What must be true before you move a workload to spot?
4. Why do cost labels matter more than any single optimisation?

<details>
<summary><strong>Answers</strong></summary>

1. The **scheduler places pods by requests, not usage** (Lesson [5](../01-beginner/05-control-plane.md)). A pod requesting 2 cores and using 0.1 reserves 2 cores of schedulable capacity that nothing else can have. Once nodes look "full" by request, the autoscaler adds more nodes — and you pay for machines that are idle in every sense except the scheduler's accounting.
2. A commitment locks in a *quantity* of capacity for one to three years. Committing before right-sizing means paying a discounted rate for capacity you did not need — locking in the waste. Do the boring optimisation first, let usage stabilise, then buy the discount on the smaller real baseline.
3. Graceful shutdown must actually work: a `preStop` hook, a `SIGTERM` handler, exec-form `CMD`, a PodDisruptionBudget, and 3+ replicas spread across zones — plus a termination handler that converts the reclamation notice into a drain. Without those, spot trades a cost saving for dropped requests several times a day.
4. Because attribution changes behaviour, and technical optimisations decay. A platform team can right-size once, but requests drift back up as teams add services. A monthly report showing each team their spend — and how much of it is unused requests — makes optimisation continuous and owned by the people who can act on it.

</details>

---

[← Previous: Disaster Recovery](42-disaster-recovery.md) · [All Lessons](../../index.md) · [Next: Multi-Environment →](44-multi-env.md)
