# Lesson 41 — High Availability

[← Previous: Production Patterns](40-production-patterns.md) · [All Lessons](../../index.md) · [Next: Disaster Recovery →](42-disaster-recovery.md)

---

> **In one sentence:** High availability means having no single point of failure at any layer — and the only way to know you have that is to remove things and watch.

**What you will learn**

- HA at every layer: control plane, nodes, workloads, data, network
- etcd quorum and its consequences
- Multi-AZ and multi-region trade-offs
- Where SPOFs actually hide

---

## Every layer, or none

```
  ┌──────────────────────────────────────────────┐
  │ DNS / Global load balancer                   │  ← multi-region
  ├──────────────────────────────────────────────┤
  │ Cloud load balancer                          │  ← multi-AZ, managed
  ├──────────────────────────────────────────────┤
  │ Ingress controller                           │  ← 3+ replicas, spread
  ├──────────────────────────────────────────────┤
  │ Your application pods                        │  ← 3+ replicas, spread, PDB
  ├──────────────────────────────────────────────┤
  │ Worker nodes                                 │  ← multi-AZ node groups
  ├──────────────────────────────────────────────┤
  │ Control plane                                │  ← 3 API servers, 3 etcd
  ├──────────────────────────────────────────────┤
  │ Data (database, cache, queue)                │  ← replicas + failover
  └──────────────────────────────────────────────┘
```

A single weak layer sets your availability ceiling. Three replicas of an app behind a single-AZ load balancer is a single-AZ application.

---

## The control plane

**Managed (EKS/GKE/AKS):** the provider runs multiple API servers and etcd members across zones, with an SLA (99.95% on EKS). You do not manage this, and that is most of the value.

**Self-managed:** three control-plane nodes, each running kube-apiserver, scheduler, controller-manager and an etcd member, behind a load balancer.

```
     load balancer :6443
      ┌────┬────┬────┐
      ▼    ▼    ▼
   ┌──────┐ ┌──────┐ ┌──────┐
   │ api  │ │ api  │ │ api  │   all active
   │ sched│ │ sched│ │ sched│   ONE leader (leader election)
   │ ctrl │ │ ctrl │ │ ctrl │   ONE leader
   │ etcd │ │ etcd │ │ etcd │   ONE leader, raft quorum
   └──────┘ └──────┘ └──────┘
     AZ-a     AZ-b     AZ-c
```

- **API servers are all active** — stateless, load-balanced.
- **Scheduler and controller-manager use leader election** — one active, others standing by. Only one may act, or they would duplicate work.
- **etcd uses Raft** — one leader for writes, majority quorum required.

### etcd quorum, and why it decides everything

`quorum = (N/2) + 1`

| Members | Quorum | Tolerates | Spread across 3 AZs |
|---|---|---|---|
| 1 | 1 | 0 | — |
| **3** | 2 | **1** | 1/1/1 — survives one AZ |
| 5 | 3 | 2 | 2/2/1 — survives one AZ |
| 7 | 4 | 3 | 3/2/2 |

> [!IMPORTANT]
> **Zone distribution matters more than member count.** Five etcd members across two AZs (3/2) *look* more resilient than three across three (1/1/1) — but losing the AZ with 3 members leaves 2, below quorum, and the cluster goes read-only. The 3-member spread survives any single AZ loss.
>
> Always place members so that **no single failure domain holds a majority**.

When quorum is lost, etcd goes read-only: `kubectl get` works, `kubectl apply` fails, no scheduling, no self-healing. **Running pods keep serving** — which buys you time.

### API server availability

```yaml
# rate limits protect the API server from a runaway controller
--max-requests-inflight=400
--max-mutating-requests-inflight=200

# and priority-and-fairness (on by default in modern versions)
```

Also protect it in your code: a controller with a tight retry loop and no backoff can take down the API server for everyone. Use informers (Lesson [5](../01-beginner/05-control-plane.md)) rather than polling.

---

## Nodes

**Spread node groups across zones:**
```hcl
eks_managed_node_groups = {
  general = {
    subnet_ids     = [subnet_az_a, subnet_az_b, subnet_az_c]
    min_size       = 6
    desired_size   = 9
    instance_types = ["m5.xlarge", "m5a.xlarge", "m6i.xlarge"]  # diversify
  }
}
```

> [!TIP]
> **Multiple instance types is a real availability feature, not just a cost one.** When a zone runs out of `m5.xlarge` capacity — which happens — a single-type node group simply cannot scale. Listing three similar types lets the ASG (or Karpenter) satisfy the request from whatever is available.

**Capacity headroom.** Losing one of three AZs means losing a third of your nodes. If you were running at 80% utilisation, the survivors need 120% — impossible. Either run below ~66% utilisation, or rely on the autoscaler to add capacity fast enough (Lesson [27](../03-advanced/27-autoscaling-more.md)) and accept a brief degraded window.

**Overprovisioning for instant capacity:**
```yaml
# low-priority placeholder pods that get preempted instantly
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata: {name: overprovisioning}
value: -1
globalDefault: false
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: overprovisioning}
spec:
  replicas: 5
  template:
    spec:
      priorityClassName: overprovisioning
      containers:
        - name: pause
          image: registry.k8s.io/pause:3.9
          resources:
            requests: {cpu: "1", memory: 4Gi}
```

These reserve capacity doing nothing. When a real pod needs room, it preempts them instantly (no waiting for a node to boot), and the autoscaler then replaces the placeholder. **A node takes 40 seconds to 3 minutes to join; preemption takes one second.**

---

## Workloads

Covered in Lesson 40, summarised as the five that matter:

```yaml
replicas: 3                              # minimum for HA
topologySpreadConstraints:               # hard across zones
  - {maxSkew: 1, topologyKey: topology.kubernetes.io/zone, whenUnsatisfiable: DoNotSchedule, ...}
PodDisruptionBudget: {minAvailable: 50%} # survives voluntary disruption
readinessProbe: ...                      # broken pods get no traffic
preStop + SIGTERM handling               # no errors during churn
```

> [!IMPORTANT]
> **Three replicas is the minimum for HA, not two.** With two, one failure leaves one — no redundancy at all, and a rolling update at `maxUnavailable: 0%` needs surge capacity you may not have. With three across three zones, losing an entire AZ leaves two healthy pods still serving.

---

## Ingress and load balancing

```yaml
# the ingress controller itself needs HA
replicas: 3
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: DoNotSchedule
    labelSelector: {matchLabels: {app.kubernetes.io/name: ingress-nginx}}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: {name: ingress-nginx}
spec:
  minAvailable: 2
  selector: {matchLabels: {app.kubernetes.io/name: ingress-nginx}}
```

> [!CAUTION]
> **A single-replica ingress controller is the most common overlooked SPOF.** Every request in the cluster passes through it. One replica means one node drain takes your entire platform offline — and it is easy to miss, because the ingress controller is usually installed once, early, by someone else, with default values.
>
> Check it right now: `kubectl get deploy -n ingress-nginx`.

Cloud load balancers are multi-AZ by default, but verify the subnets are tagged for all zones (`kubernetes.io/role/elb`).

---

## Data

The hardest layer, and the one Kubernetes helps with least.

| Component | HA approach |
|---|---|
| **PostgreSQL** | Managed multi-AZ (RDS/Cloud SQL), or an operator like CloudNativePG |
| **MySQL** | Managed multi-AZ, or Vitess |
| **Redis** | Cluster mode with replicas, or managed (ElastiCache/Memorystore) |
| **Kafka** | 3+ brokers across zones, `replication.factor=3`, `min.insync.replicas=2` |
| **Object storage** | S3/GCS — already multi-AZ |

> [!IMPORTANT]
> **Managed multi-AZ databases with automatic failover are almost always the right call**, unless you have a specific reason and a dedicated owner. Automatic failover, backups, point-in-time recovery and patching are hard to build and easy to get subtly wrong — and the failure mode is data loss, which no amount of pod redundancy fixes.
>
> The reference platform does exactly this: ~279 stateless services on EKS, with Postgres, Redis and Elasticsearch in managed AWS services. Stateless in the cluster, stateful outside it.

Even with a managed database, **your application must survive a failover** — typically 30–120 seconds. That means connection retry with exponential backoff, a connection pool that reconnects, and readiness returning 503 during the outage so traffic is shed cleanly rather than timing out.

---

## Multi-AZ vs multi-region

| | Multi-AZ | Multi-region |
|---|---|---|
| Protects against | AZ failure | Regional outage |
| Latency between | ~1ms | 50–200ms |
| Data replication | Synchronous, easy | Asynchronous, hard |
| Cost | Modest (cross-AZ transfer) | High (duplicate everything) |
| Complexity | Low | **Very high** |
| Typical need | **Almost everyone** | Regulatory or global-scale |

> [!IMPORTANT]
> **Multi-AZ is table stakes. Multi-region is a major architectural commitment.** It forces you to solve data consistency across a 100ms link, global traffic routing, split-brain prevention, and testing a failover you will exercise perhaps once a year.
>
> Most teams that "need multi-region" actually need **multi-AZ plus a tested disaster recovery plan** (Lesson [42](./42-disaster-recovery.md)). Real regional outages are rare; the cost and complexity of active-active multi-region is not.

Patterns, if you do need it:

| Pattern | Description | RTO |
|---|---|---|
| Active-passive (cold) | Region B has no running cluster; rebuild on failure | Hours |
| Active-passive (warm) | Region B runs a minimal cluster, data replicating | 5–30 min |
| Active-active | Both regions serve; data replicated bidirectionally | Seconds |

Active-active means solving conflicting writes. Unless your data model is conflict-free (append-only, CRDTs, region-partitioned), warm standby is usually the better engineering decision.

---

## Where SPOFs hide

Run through this list on your own cluster.

- [ ] Ingress controller with 1 replica
- [ ] cert-manager with 1 replica (certificates stop renewing)
- [ ] CoreDNS with 2 replicas on the same node
- [ ] A database in a single AZ
- [ ] All nodes in one AZ (check `kubectl get nodes -L topology.kubernetes.io/zone`)
- [ ] One NAT gateway for all zones
- [ ] One container registry with no pull-through cache
- [ ] The GitOps agent on a single node with no PDB
- [ ] A monitoring stack that dies with the thing it monitors
- [ ] A single shared Redis for sessions across everything
- [ ] etcd members not spread across failure domains
- [ ] A licence server, an LDAP server, or an internal auth service with one instance

```bash
# find every single-replica Deployment in the cluster
kubectl get deploy -A -o json | python3 -c "
import json,sys
for d in json.load(sys.stdin)['items']:
    if d['spec'].get('replicas',1) == 1:
        print(f\"{d['metadata']['namespace']}/{d['metadata']['name']}\")
"

# which zones are your nodes in?
kubectl get nodes -L topology.kubernetes.io/zone

# workloads with no PDB
kubectl get deploy -A -o json | python3 -c "
import json,sys,subprocess
pdbs = json.loads(subprocess.check_output(['kubectl','get','pdb','-A','-o','json']))
have = {(p['metadata']['namespace'], json.dumps(p['spec'].get('selector'))) for p in pdbs['items']}
for d in json.load(sys.stdin)['items']:
    ns, name = d['metadata']['namespace'], d['metadata']['name']
    if ns.startswith('kube-'): continue
    if d['spec'].get('replicas',1) > 1:
        key = (ns, json.dumps(d['spec']['selector']))
        if key not in have: print(f'no PDB: {ns}/{name}')
"
```

---

## Testing HA

**HA you have not tested is HA you do not have.** Escalate gradually:

```bash
# 1. kill a pod
kubectl delete pod -l app=checkout --field-selector spec.nodeName=<node>

# 2. drain a node
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data

# 3. cordon every node in one zone (simulate an AZ outage)
for n in $(kubectl get nodes -l topology.kubernetes.io/zone=ap-south-1a -o name); do
  kubectl cordon $n
done
# then drain them, watch what happens, then uncordon

# 4. terminate an instance from the cloud console during business hours
```

Chaos engineering tools automate this: **Chaos Mesh**, **LitmusChaos**, **AWS FIS**.

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: PodChaos
metadata: {name: kill-checkout}
spec:
  action: pod-kill
  mode: one
  selector:
    namespaces: [prod]
    labelSelectors: {app: checkout}
  scheduler: {cron: "@every 30m"}
```

> [!TIP]
> **Start in staging, during working hours, with someone watching.** The goal is to discover the missing PDB, the single-replica dependency and the app that does not retry — in a controlled setting where you can stop, rather than at 3am.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Multiple replicas, one AZ | An AZ outage takes everything down |
| Single-replica ingress controller | The whole platform has a SPOF |
| 2 replicas "for HA" | One failure leaves zero redundancy |
| No PDB | A drain removes every replica at once |
| etcd majority in one AZ | Losing that AZ loses quorum |
| No connection retry | A 60-second DB failover becomes an outage |
| Untested failover | It does not work when you need it |
| Running at 90% utilisation | No headroom to absorb a zone loss |
| Monitoring in the same failure domain | Blind exactly when it matters |

---

## Try it yourself

**1. Audit your cluster.**
```bash
kubectl get nodes -L topology.kubernetes.io/zone
kubectl get deploy -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,REPLICAS:.spec.replicas | awk '$3==1'
kubectl get pdb -A
kubectl get deploy -n ingress-nginx 2>/dev/null || echo "no ingress-nginx namespace"
```

**2. Test pod-level HA.**
```bash
kubectl create deployment ha --image=nginx:1.25 --replicas=3
kubectl expose deployment ha --port=80
kubectl rollout status deployment/ha

kubectl run probe --image=nicolaka/netshoot --restart=Never -- \
  sh -c 'ok=0; fail=0; for i in $(seq 1 200); do
           if curl -sf -m 2 -o /dev/null http://ha; then ok=$((ok+1)); else fail=$((fail+1)); fi
           sleep 0.2
         done; echo "ok=$ok fail=$fail"'
sleep 3
kubectl delete pod -l app=ha --wait=false
sleep 45
kubectl logs probe
```
Expected: zero or very few failures. Two surviving pods carried the traffic.

**3. Simulate a node failure.**
```bash
NODE=$(kubectl get pod -l app=ha -o jsonpath='{.items[0].spec.nodeName}')
kubectl get pods -l app=ha -o wide
kubectl cordon $NODE
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data --force
kubectl get pods -l app=ha -o wide
kubectl uncordon $NODE
```
The pods moved to other nodes; the service stayed up.

**4. Feel the PDB deadlock.**
```bash
kubectl create pdb ha --selector=app=ha --min-available=3
kubectl get pdb ha
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data --timeout=30s
```
Expected: `Cannot evict pod as it would violate the pod's disruption budget`, then a timeout. **This is what a badly configured PDB looks like from the operator's side.**
```bash
kubectl patch pdb ha -p '{"spec":{"minAvailable":"50%"}}'
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data --timeout=60s
kubectl uncordon $NODE
```

**5. Clean up.**
```bash
kubectl delete deployment ha; kubectl delete svc ha
kubectl delete pdb ha; kubectl delete pod probe --ignore-not-found
```

---

## Recap

| Layer | HA requirement |
|---|---|
| Control plane | 3 nodes; etcd quorum with **no single AZ holding a majority** |
| etcd | `(N/2)+1`; odd sizes; spread across failure domains |
| Nodes | Multi-AZ node groups, multiple instance types, headroom |
| Workloads | 3+ replicas, zone spread, PDB, readiness, graceful shutdown |
| Ingress | 3+ replicas with a PDB — the most-missed SPOF |
| Data | Managed multi-AZ with automatic failover; app must retry |
| Multi-AZ | Table stakes |
| Multi-region | A major commitment; usually DR is the right answer instead |
| Testing | Kill pods, drain nodes, cordon a zone — regularly |

---

## Check yourself

1. Why is 3 etcd members across 3 AZs better than 5 across 2?
2. Why is 2 replicas not high availability?
3. What is the most commonly missed single point of failure?
4. Do you need multi-region?

<details>
<summary><strong>Answers</strong></summary>

1. Quorum is `(N/2)+1`. With 5 members split 3/2 across two AZs, losing the AZ holding 3 leaves 2 — **below the quorum of 3**, so etcd goes read-only. With 3 members spread 1/1/1, losing any single AZ leaves 2, which **is** quorum. Distribution across failure domains matters more than raw member count.
2. Losing one pod leaves one, with zero remaining redundancy — a second failure during that window is an outage, and you have no room to do maintenance. It also makes `maxUnavailable: 0%` rollouts awkward. Three replicas across three zones survives a full AZ loss with two pods still serving.
3. The **ingress controller running a single replica**. Every request passes through it, so one node drain takes down the entire platform. It is easy to miss because it is usually installed once, early, with default values, by someone who was focused on something else. Also common: cert-manager, CoreDNS pinned to one node, and a single NAT gateway.
4. **Probably not.** Multi-AZ protects against by far the most common failure (a single zone), costs little, and adds little complexity. Multi-region forces you to solve asynchronous data replication, global routing and split-brain — and you will exercise it perhaps once a year. Most teams asking for multi-region are better served by solid multi-AZ plus a *tested* disaster recovery plan.

</details>

---

[← Previous: Production Patterns](40-production-patterns.md) · [All Lessons](../../index.md) · [Next: Disaster Recovery →](42-disaster-recovery.md)
