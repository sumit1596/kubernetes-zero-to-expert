# Lesson 40 — Production Deployment Patterns

[← Previous: GitOps](../03-advanced/39-gitops.md) · [All Lessons](../../index.md) · [Next: High Availability →](41-high-availability.md)

---

> **In one sentence:** The gap between "it runs" and "it runs in production" is about ten specific settings, and this lesson is all of them.

**What you will learn**

- PodDisruptionBudgets
- Graceful shutdown, end to end
- Spreading, priority and the production checklist
- The complete production manifest

---

## Voluntary vs involuntary disruption

| Involuntary (you cannot prevent) | Voluntary (Kubernetes asks first) |
|---|---|
| Hardware failure | `kubectl drain` for a node upgrade |
| Kernel panic | Cluster autoscaler removing a node |
| OOM eviction | Karpenter consolidation |
| Network partition | A deliberate deployment |
| Spot reclamation | VPA resizing a pod |

**PodDisruptionBudgets protect against the voluntary kind** — which, in a modern cluster with autoscaling and consolidation, is most of the disruption you will experience.

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: checkout
  namespace: prod
spec:
  minAvailable: 2              # or: maxUnavailable: 1
  selector:
    matchLabels:
      app: checkout
  unhealthyPodEvictionPolicy: AlwaysAllow   # 1.27+ — see the warning below
```

Any voluntary eviction that would take you below `minAvailable` is **refused**. `kubectl drain` blocks and waits.

```bash
kubectl get pdb -A
kubectl describe pdb checkout -n prod
```
```
Name:             checkout
Min available:    2
Selector:         app=checkout
Status:
    Allowed disruptions:  1
    Current:              3
    Desired:              2
    Total:                3
```

`Allowed disruptions: 1` means one pod may be evicted right now.

> [!CAUTION]
> **`minAvailable` equal to your replica count deadlocks every node drain.** With `replicas: 3` and `minAvailable: 3`, `Allowed disruptions: 0` — permanently. Node upgrades hang, the cluster autoscaler can never remove a node, and Karpenter cannot consolidate. Your cluster slowly ossifies and nobody understands why.
>
> Use **percentages** so it scales with your replica count:
> ```yaml
> minAvailable: 50%      # or maxUnavailable: 25%
> ```

> [!IMPORTANT]
> **`unhealthyPodEvictionPolicy: AlwaysAllow` fixes a nasty deadlock.** By default, PDBs count only *healthy* pods, so if all your pods are broken (a bad deploy, a crash loop) the PDB refuses to evict any of them — and you cannot drain the node to fix it. `AlwaysAllow` permits evicting pods that are not Ready, which is what you want: an unhealthy pod is not providing availability to protect.

**Every production workload with more than one replica should have a PDB.** Without one, a node drain can take all your replicas down simultaneously.

---

## Graceful shutdown, precisely

Lesson 8 introduced the race; here is the complete picture and the fix.

```
 t=0    kubectl delete pod / node drain / rollout
        │
        ├──► pod marked Terminating
        │    ├──► removed from EndpointSlice ─┐
        │    │                                 │ these two happen
        │    └──► preStop hook starts          │ IN PARALLEL
        │                                      │
        │    kube-proxy on each node updates ──┘ (takes 1–5 seconds)
        │
 t=0    SIGTERM sent to PID 1        ← immediately, NOT after endpoint removal
        │
        │    ...app finishes in-flight requests...
        │
 t=30   SIGKILL (terminationGracePeriodSeconds default)
```

**The race:** SIGTERM arrives before endpoint removal has propagated. Traffic is still being routed to a pod that has stopped listening. Result: a handful of connection-refused errors on every single deploy.

**The fix — three parts, all required:**

```yaml
spec:
  terminationGracePeriodSeconds: 60      # 1. enough time to drain

  containers:
    - name: app
      lifecycle:
        preStop:
          exec:
            # 2. delay SIGTERM so endpoint removal propagates first
            command: ["sh", "-c", "sleep 15"]
```

```python
# 3. handle SIGTERM: stop accepting, finish in flight, then exit
import signal, sys

shutting_down = False

def on_sigterm(signum, frame):
    global shutting_down
    shutting_down = True            # /ready now returns 503
    server.stop_accepting_new()
    server.wait_for_inflight(timeout=45)
    sys.exit(0)

signal.signal(signal.SIGTERM, on_sigterm)
```

> [!IMPORTANT]
> **`preStop: sleep 15` looks like a hack and is actually the correct fix.** The pod must keep serving during the window between "removed from endpoints" and "every node's kube-proxy knows". Fifteen seconds is generous for most clusters; five is usually enough. Without it, zero-downtime deploys are not actually zero-downtime — you just are not measuring closely enough.

And from Lesson 2: **exec-form `CMD`**, or `/bin/sh` becomes PID 1 and never forwards SIGTERM at all.

Budget: `terminationGracePeriodSeconds` ≥ `preStop` duration + your longest request + margin.

---

## Spreading

```yaml
topologySpreadConstraints:
  # zones: HARD. An AZ outage must not take you down.
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: DoNotSchedule
    labelSelector: {matchLabels: {app: checkout}}
    minDomains: 3

  # nodes: SOFT. Nice to have, never block a deploy for it.
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    labelSelector: {matchLabels: {app: checkout}}
```

Hard across zones, soft across hosts (Lesson [25](../02-intermediate/25-scheduling.md)). This gives real availability guarantees without the fragility of hard anti-affinity.

---

## Priority

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata: {name: production-critical}
value: 1000000
preemptionPolicy: PreemptLowerPriority
description: "Customer-facing services"
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata: {name: batch}
value: 100
preemptionPolicy: Never       # wait, never displace others
```

Under pressure, critical services get capacity and batch jobs wait. Keep it to three or four classes.

---

## Health endpoints that mean something

```python
@app.get("/healthz")             # LIVENESS: process only
def healthz():
    return {"status": "ok"}      # deliberately trivial (Lesson 23)

@app.get("/ready")               # READINESS: can we serve?
def ready():
    if shutting_down:
        return JSONResponse({"status": "draining"}, status_code=503)
    try:
        db.execute("SELECT 1")
    except Exception:
        return JSONResponse({"status": "db unavailable"}, status_code=503)
    if pool.available() == 0:
        return JSONResponse({"status": "pool exhausted"}, status_code=503)
    return {"status": "ready"}

@app.get("/startup")             # STARTUP: finished booting?
def startup():
    return {"ok": True} if caches_warm else JSONResponse({"ok": False}, 503)
```

---

## The complete production manifest

Everything from this guide, in one file.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout
  namespace: prod
  labels:
    app: checkout
    app.kubernetes.io/name: checkout
    app.kubernetes.io/version: "2.3.1"
    team: payments
    cost-center: "4471"
spec:
  # replicas omitted — the HPA owns it (Lesson 26)
  revisionHistoryLimit: 10
  progressDeadlineSeconds: 600
  minReadySeconds: 10

  strategy:
    type: RollingUpdate
    rollingUpdate: {maxSurge: 25%, maxUnavailable: 0%}

  selector:
    matchLabels: {app: checkout}

  template:
    metadata:
      labels: {app: checkout}
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "8000"
        checksum/config: "a3f9c21e8b4d"        # forces rollout on config change
    spec:
      serviceAccountName: checkout
      automountServiceAccountToken: false      # Lesson 29
      terminationGracePeriodSeconds: 60
      priorityClassName: production-critical

      securityContext:                         # Lesson 31
        runAsNonRoot: true
        runAsUser: 1001
        runAsGroup: 1001
        fsGroup: 1001
        seccompProfile: {type: RuntimeDefault}

      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector: {matchLabels: {app: checkout}}
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector: {matchLabels: {app: checkout}}

      dnsConfig:
        options:
          - {name: ndots, value: "1"}          # Lesson 11

      containers:
        - name: checkout
          image: myrepo/checkout:2.3.1         # immutable tag
          imagePullPolicy: IfNotPresent

          ports:
            - {name: http, containerPort: 8000}

          env:
            - name: POD_NAME
              valueFrom: {fieldRef: {fieldPath: metadata.name}}
            - name: GOMEMLIMIT
              value: "900MiB"                  # Lesson 22
          envFrom:
            - configMapRef: {name: checkout-config}
            - secretRef: {name: checkout-secrets}

          resources:
            requests: {cpu: 200m, memory: 512Mi}
            limits:   {memory: 1Gi}            # no CPU limit — Lesson 22

          startupProbe:
            httpGet: {path: /startup, port: http}
            failureThreshold: 30
            periodSeconds: 2                   # up to 60s to boot

          readinessProbe:
            httpGet: {path: /ready, port: http}
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 3

          livenessProbe:
            httpGet: {path: /healthz, port: http}
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3

          lifecycle:
            preStop:
              exec: {command: ["sh", "-c", "sleep 15"]}

          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: ["ALL"]}

          volumeMounts:
            - {name: tmp, mountPath: /tmp}
            - {name: cache, mountPath: /var/cache/app}

      volumes:
        - {name: tmp,   emptyDir: {sizeLimit: 100Mi}}
        - {name: cache, emptyDir: {sizeLimit: 500Mi}}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: {name: checkout, namespace: prod}
spec:
  minAvailable: 50%
  selector: {matchLabels: {app: checkout}}
  unhealthyPodEvictionPolicy: AlwaysAllow
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: {name: checkout, namespace: prod}
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: checkout}
  minReplicas: 3
  maxReplicas: 30
  metrics:
    - type: Resource
      resource: {name: cpu, target: {type: Utilization, averageUtilization: 70}}
  behavior:
    scaleUp:   {stabilizationWindowSeconds: 0,   policies: [{type: Percent, value: 100, periodSeconds: 15}]}
    scaleDown: {stabilizationWindowSeconds: 300, policies: [{type: Percent, value: 50,  periodSeconds: 60}]}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: checkout, namespace: prod}
spec:
  podSelector: {matchLabels: {app: checkout}}
  policyTypes: [Ingress, Egress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: ingress-nginx}
      ports: [{protocol: TCP, port: 8000}]
  egress:
    - to:
        - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: kube-system}}
          podSelector: {matchLabels: {k8s-app: kube-dns}}
      ports: [{protocol: UDP, port: 53}, {protocol: TCP, port: 53}]
    - to: [{ipBlock: {cidr: 10.0.0.0/16}}]
      ports: [{protocol: TCP, port: 5432}]
```

---

## The production checklist

**Reliability**
- [ ] `replicas` ≥ 3 (or an HPA with `minReplicas` ≥ 3)
- [ ] PodDisruptionBudget with a **percentage**, not an absolute equal to replicas
- [ ] `topologySpreadConstraints` across zones
- [ ] `maxUnavailable: 0%`
- [ ] `minReadySeconds` set
- [ ] `progressDeadlineSeconds` set, and alerted on

**Health**
- [ ] Readiness probe checking real dependencies
- [ ] Liveness probe checking **only the process**
- [ ] Startup probe if boot takes more than ~15 seconds
- [ ] `/ready` returns 503 during shutdown

**Shutdown**
- [ ] `terminationGracePeriodSeconds` ≥ preStop + longest request
- [ ] `preStop: sleep 15`
- [ ] SIGTERM handled in the application
- [ ] Exec-form `CMD` in the Dockerfile

**Resources**
- [ ] CPU and memory **requests** set from measured p95
- [ ] Memory **limit** set (peak × 1.3)
- [ ] CPU limit omitted, or deliberately justified
- [ ] Runtime flags aligned (`GOMEMLIMIT`, `GOMAXPROCS`, `MaxRAMPercentage`)

**Security**
- [ ] `runAsNonRoot`, non-root UID
- [ ] `allowPrivilegeEscalation: false`
- [ ] `capabilities.drop: ["ALL"]`
- [ ] `readOnlyRootFilesystem: true` + `emptyDir` for writable paths
- [ ] `seccompProfile: RuntimeDefault`
- [ ] `automountServiceAccountToken: false` unless needed
- [ ] A dedicated ServiceAccount
- [ ] NetworkPolicy restricting ingress and egress
- [ ] Image scanned; immutable tag; no `:latest`

**Operations**
- [ ] Metrics exposed and scraped
- [ ] Structured JSON logs to stdout, with `trace_id`
- [ ] Alerts on error rate and latency, with runbook links
- [ ] `kubernetes.io/change-cause` recorded on deploys
- [ ] Labels: `team`, `cost-center`, `app.kubernetes.io/*`
- [ ] Rollback tested — not assumed

---

## Try it yourself

**1. PDB blocking a drain — the mechanism, safely.**
```bash
kubectl create deployment pdbdemo --image=nginx:1.25 --replicas=3
kubectl rollout status deployment/pdbdemo

cat <<'EOF' | kubectl apply -f -
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: {name: pdbdemo}
spec:
  minAvailable: 3               # deliberately too strict
  selector: {matchLabels: {app: pdbdemo}}
EOF

kubectl get pdb pdbdemo
```
Expected: `ALLOWED DISRUPTIONS 0`. Now try to evict:
```bash
POD=$(kubectl get pod -l app=pdbdemo -o jsonpath='{.items[0].metadata.name}')
kubectl drain $(kubectl get pod $POD -o jsonpath='{.spec.nodeName}') \
  --ignore-daemonsets --delete-emptydir-data --dry-run=client
```
Then fix it:
```bash
kubectl patch pdb pdbdemo -p '{"spec":{"minAvailable":"50%"}}'
kubectl get pdb pdbdemo
```
`ALLOWED DISRUPTIONS` becomes 1. **That one character is the difference between a cluster you can maintain and one you cannot.**

**2. Measure the shutdown race.**
```bash
kubectl create deployment gracedemo --image=nginx:1.25 --replicas=3
kubectl expose deployment gracedemo --port=80
kubectl rollout status deployment/gracedemo

# hammer the service while rolling
kubectl run hammer --image=nicolaka/netshoot --restart=Never -- \
  sh -c 'fail=0; ok=0; for i in $(seq 1 400); do
           if curl -sf -m 2 -o /dev/null http://gracedemo; then ok=$((ok+1)); else fail=$((fail+1)); fi
           sleep 0.1
         done; echo "ok=$ok fail=$fail"'
sleep 3
kubectl rollout restart deployment/gracedemo
sleep 45
kubectl logs hammer
```
Note the failure count. Now add the `preStop` hook and repeat:
```bash
kubectl delete pod hammer
kubectl patch deployment gracedemo -p '{"spec":{"template":{"spec":{"terminationGracePeriodSeconds":60,"containers":[{"name":"nginx","lifecycle":{"preStop":{"exec":{"command":["sh","-c","sleep 15"]}}}}]}}}}'
kubectl rollout status deployment/gracedemo

kubectl run hammer --image=nicolaka/netshoot --restart=Never -- \
  sh -c 'fail=0; ok=0; for i in $(seq 1 400); do
           if curl -sf -m 2 -o /dev/null http://gracedemo; then ok=$((ok+1)); else fail=$((fail+1)); fi
           sleep 0.1
         done; echo "ok=$ok fail=$fail"'
sleep 3
kubectl rollout restart deployment/gracedemo
sleep 60
kubectl logs hammer
```
The failure count should drop, typically to zero. **You just measured the difference between "zero downtime" and actually zero downtime.**

**3. Clean up.**
```bash
kubectl delete deployment pdbdemo gracedemo
kubectl delete svc gracedemo
kubectl delete pdb pdbdemo
kubectl delete pod hammer --ignore-not-found
```

---

## Recap

| Setting | Why |
|---|---|
| PDB with a percentage | Protects availability without deadlocking drains |
| `unhealthyPodEvictionPolicy: AlwaysAllow` | Prevents the all-pods-broken deadlock |
| `preStop: sleep 15` | Closes the endpoint-removal race |
| `terminationGracePeriodSeconds` | ≥ preStop + longest request |
| SIGTERM handler + exec-form CMD | Without both, graceful shutdown is fiction |
| Topology spread | Hard across zones, soft across hosts |
| `maxUnavailable: 0%` | Never lose capacity during a deploy |
| PriorityClass | Critical services win under pressure |
| `readOnlyRootFilesystem` + `emptyDir` | Hardening with writable paths where needed |
| `change-cause` annotation | Rollout history that is actually readable |

---

## Check yourself

1. Why does `minAvailable: 3` with `replicas: 3` break your cluster?
2. Why is `preStop: sleep 15` necessary if Kubernetes already removes the pod from endpoints?
3. What are the three parts of graceful shutdown?
4. Why hard-spread across zones but soft across hosts?

<details>
<summary><strong>Answers</strong></summary>

1. `Allowed disruptions` becomes 0 permanently — no pod may ever be voluntarily evicted. `kubectl drain` hangs, node upgrades cannot proceed, the cluster autoscaler cannot remove nodes, and Karpenter cannot consolidate. The cluster becomes un-maintainable. Use a percentage so the budget scales with the replica count.
2. Because endpoint removal and `SIGTERM` happen **in parallel**, and removal must propagate to every node's kube-proxy, which takes one to five seconds. During that window traffic is still routed to a pod that has already begun shutting down. The `preStop` sleep delays `SIGTERM` until removal has landed everywhere.
3. (a) `terminationGracePeriodSeconds` long enough to finish in-flight work; (b) a `preStop` hook to cover the endpoint-removal propagation delay; (c) an application `SIGTERM` handler that stops accepting new work, drains, and exits — reachable only if the Dockerfile uses exec-form `CMD` so the app is PID 1.
4. A zone outage takes out a whole availability zone at once, so uneven zone distribution is a genuine availability risk worth blocking a deploy for (`DoNotSchedule`). Host distribution matters less — a single node failure affects far fewer pods — and making it hard would leave pods `Pending` whenever node capacity is tight, blocking deploys for a marginal benefit.

</details>

---

[← Previous: GitOps](../03-advanced/39-gitops.md) · [All Lessons](../../index.md) · [Next: High Availability →](41-high-availability.md)
