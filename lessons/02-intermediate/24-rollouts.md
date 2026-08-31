# Lesson 24 — Rolling Updates & Rollbacks

[← Previous: Probes](23-probes.md) · [All Lessons](../../index.md) · [Next: Scheduling →](25-scheduling.md)

---

> **In one sentence:** Kubernetes can replace every pod in a service without dropping a request — provided your probes are honest and your app shuts down politely.

**What you will learn**

- The mechanics of a rolling update, step by step
- Rollback, and why it is instant
- Blue/green and canary, with real manifests
- The five requirements for genuinely zero-downtime deploys

> **Play with it:** [Interactive rollout simulator →](../../interactive/rollout.html)

---

## What triggers a rollout

**Only a change to `spec.template`.** Nothing else.

| Change | Rollout? |
|---|---|
| `image` | ✅ |
| `env`, `resources`, `command` | ✅ |
| Pod labels or annotations | ✅ |
| `replicas` | ❌ (just scales) |
| Deployment labels/annotations | ❌ |
| ConfigMap contents | ❌ (see Lesson 15) |

Because the template's hash names the ReplicaSet, any template change creates a new ReplicaSet and starts a rollout.

---

## The mechanics

```yaml
spec:
  replicas: 4
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%          # = 1 extra pod allowed
      maxUnavailable: 0%     # = never fewer than 4 available
  minReadySeconds: 10
  progressDeadlineSeconds: 600
```

```
                     available  old  new
 start                    4      4    0
 surge +1                 4      4    1(starting)
 new pod Ready + 10s      5      4    1
 remove one old           4      3    1
 surge +1                 4      3    2(starting)
 ...
 finish                   4      0    4
```

At no point does `available` drop below 4. That is `maxUnavailable: 0%`.

**Each step waits for:**
1. The new pod's **readiness probe** to pass
2. Then `minReadySeconds` of continued readiness

Only then does the next step begin. If a new pod never becomes ready, the rollout **stalls** — old pods keep serving — until `progressDeadlineSeconds`, at which point the Deployment condition becomes `ProgressDeadlineExceeded`.

> [!IMPORTANT]
> **A stalled rollout is a successful safety mechanism, not a failure of Kubernetes.** Your monitoring should alert on `ProgressDeadlineExceeded`, and your CI should fail the pipeline (`kubectl rollout status` returns non-zero). The site stayed up; the bad version never took over. That is the system working.

---

## Rollback

```bash
kubectl rollout history deployment/checkout
```
```
REVISION  CHANGE-CAUSE
3         Bump to 2.3.1 - fixes payment timeout PROJ-1421
4         Bump to 2.3.2 - new pricing engine
5         Bump to 2.3.3 - <none>
```

```bash
kubectl rollout undo deployment/checkout                  # to the previous revision
kubectl rollout undo deployment/checkout --to-revision=3  # to a specific one
kubectl rollout status deployment/checkout
```

Rollback is **instant** because the old ReplicaSet still exists at 0 replicas — Kubernetes just scales it back up and the new one down. No image pull, no rebuild.

```yaml
spec:
  revisionHistoryLimit: 10     # how many old ReplicaSets to keep
```

> [!WARNING]
> **`rollout undo` does not undo database migrations.** If v2 added a NOT NULL column that v1's code does not populate, rolling back the code breaks the app in a new and exciting way. This is why backward-compatible, expand/contract migrations (Lesson [21](./21-jobs-cronjobs.md)) are mandatory — they are what makes rollback actually safe.

Record why:
```bash
kubectl annotate deployment/checkout \
  kubernetes.io/change-cause="v2.3.4 — revert pricing engine, see INC-882"
```

---

## Blue/Green

Run both versions at full capacity, then switch all traffic at once.

```yaml
# BLUE — currently live
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-blue
spec:
  replicas: 4
  selector: {matchLabels: {app: checkout, slot: blue}}
  template:
    metadata: {labels: {app: checkout, slot: blue}}
    spec:
      containers: [{name: app, image: myrepo/checkout:2.3.1}]
---
# GREEN — the new version, receiving no traffic yet
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-green
spec:
  replicas: 4
  selector: {matchLabels: {app: checkout, slot: green}}
  template:
    metadata: {labels: {app: checkout, slot: green}}
    spec:
      containers: [{name: app, image: myrepo/checkout:2.3.2}]
---
# The Service decides who is live — by ONE label
apiVersion: v1
kind: Service
metadata:
  name: checkout
spec:
  selector:
    app: checkout
    slot: blue          # ← flip this to "green" to cut over
  ports: [{port: 80, targetPort: 8000}]
```

```bash
# smoke test green through a separate preview Service first, then:
kubectl patch svc checkout -p '{"spec":{"selector":{"app":"checkout","slot":"green"}}}'

# instant rollback if anything is wrong:
kubectl patch svc checkout -p '{"spec":{"selector":{"app":"checkout","slot":"blue"}}}'
```

| Pros | Cons |
|---|---|
| Instant cutover and instant rollback | **2× the resources** during the switch |
| Full testing of the real deployment before traffic | Both versions hit the same database |
| No mixed-version window | In-flight sessions on blue are cut |

---

## Canary

Send a small percentage to the new version, watch the metrics, then widen.

**With ingress-nginx** (no service mesh needed):

```yaml
# The stable Ingress — unchanged
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: checkout
spec:
  ingressClassName: nginx
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /checkout
            pathType: Prefix
            backend: {service: {name: checkout-stable, port: {number: 80}}}
---
# The canary — same host and path, marked as canary
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: checkout-canary
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "5"        # 5% of traffic
spec:
  ingressClassName: nginx
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /checkout
            pathType: Prefix
            backend: {service: {name: checkout-canary, port: {number: 80}}}
```

```bash
# widen gradually, watching error rate and latency at each step
kubectl annotate ingress checkout-canary \
  nginx.ingress.kubernetes.io/canary-weight="25" --overwrite
kubectl annotate ingress checkout-canary \
  nginx.ingress.kubernetes.io/canary-weight="50" --overwrite

# promote: point stable at the new image, then delete the canary Ingress
```

Other canary selectors:
```yaml
nginx.ingress.kubernetes.io/canary-by-header: "x-canary"          # header value "always"
nginx.ingress.kubernetes.io/canary-by-cookie: "canary-user"
```
Header-based routing lets you test with internal users before *any* public traffic is exposed — the safest possible first step.

**Automated canaries** — Argo Rollouts or Flagger do this for you, promoting or aborting based on Prometheus queries:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Rollout
spec:
  strategy:
    canary:
      steps:
        - setWeight: 5
        - pause: {duration: 5m}
        - analysis:                       # query Prometheus
            templates: [{templateName: success-rate}]
        - setWeight: 25
        - pause: {duration: 10m}
        - setWeight: 50
        - pause: {duration: 10m}
```
If the success rate drops below the threshold, it rolls back automatically. This is where mature platforms end up.

---

## Comparison

| Strategy | Extra resources | Rollback speed | Blast radius | Complexity |
|---|---|---|---|---|
| RollingUpdate | +25% | Seconds | All users, gradually | Low |
| Recreate | None | Redeploy | 100% + downtime | Lowest |
| Blue/Green | +100% | Instant | All users, at once | Medium |
| Canary | +small | Instant | 5% of users | Medium |
| Automated canary | +small | Automatic | 5%, auto-aborted | High |

> [!TIP]
> **Do not start with canaries.** A correct RollingUpdate — `maxUnavailable: 0%`, a real readiness probe, a `preStop` hook, and a working `rollout undo` — already gives you safe, zero-downtime deploys, and it costs you nothing to set up. Add canary analysis when you have the metrics to make the decision automatically. Most teams that adopt canaries before fixing their probes get the worst of both.

---

## The five requirements for zero downtime

Miss any one and users see errors.

**1. `maxUnavailable: 0%`**
```yaml
strategy:
  rollingUpdate: {maxSurge: 25%, maxUnavailable: 0%}
```

**2. An honest readiness probe** (Lesson [23](./23-probes.md)) — otherwise pods receive traffic before they can serve it, and broken rollouts complete.

**3. A `preStop` hook** (Lesson [8](../01-beginner/08-pods.md)) — endpoint removal takes a second or two to reach every node's kube-proxy. Without the pause, some requests are routed to a pod that has already stopped listening.
```yaml
lifecycle:
  preStop:
    exec: {command: ["sh","-c","sleep 15"]}
terminationGracePeriodSeconds: 60
```

**4. The app handles `SIGTERM`** — stop accepting new connections, finish in-flight requests, then exit. And use exec-form `CMD` (Lesson [2](../01-beginner/02-containers-docker.md)), or the signal never arrives.

**5. Enough capacity to surge** — with `replicas: 2` and `maxSurge: 25%`, that rounds to 1 extra pod; if the cluster is full it cannot be scheduled and the rollout stalls. Keep headroom, or use cluster autoscaling (Lesson [27](../03-advanced/27-autoscaling-more.md)).

Plus, for anything with a database: **backward-compatible migrations**, because old and new pods run simultaneously.

---

## Debugging a rollout

```bash
kubectl rollout status deployment/checkout --timeout=5m
kubectl get rs -l app=checkout                              # old and new ReplicaSets
kubectl describe deployment checkout | grep -A10 Conditions
kubectl get events --field-selector involvedObject.name=checkout --sort-by=.lastTimestamp
kubectl get pods -l app=checkout -o wide
```

| Symptom | Cause |
|---|---|
| Stuck at "x of y updated" | New pods not becoming Ready — check the readiness probe and logs |
| `ProgressDeadlineExceeded` | Stalled past the deadline; old pods still serving |
| New pods `Pending` | No capacity to surge; check `kubectl describe pod` |
| Errors during the rollout | Missing `preStop`, or the app ignores SIGTERM |
| Nothing happens on `apply` | The template did not change — `:latest` is the usual culprit |
| Rollback did not help | A database migration is not backward-compatible |
| Rollout too fast to catch a problem | Add `minReadySeconds` |

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| `maxUnavailable: 25%` in production | Capacity dips on every deploy |
| No readiness probe | Broken versions roll out completely |
| No `preStop` hook | 502s on every deploy |
| Shell-form `CMD` | SIGTERM never reaches the app |
| `:latest` tags | `apply` is a no-op; no rollout |
| Forward-only migrations | Rollback breaks the app |
| `revisionHistoryLimit: 0` | No rollback possible |
| Canaries before correct probes | Complexity with no safety gain |
| Not alerting on `ProgressDeadlineExceeded` | Silent failed deploys |

---

## Try it yourself

**1. A clean rolling update.**
```bash
kubectl create deployment web --image=nginx:1.25 --replicas=4
kubectl patch deployment web -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":"25%","maxUnavailable":"0%"},"type":"RollingUpdate"},"minReadySeconds":5}}'
kubectl rollout status deployment/web

# terminal 1
kubectl get pods -l app=web --watch
# terminal 2
kubectl set image deployment/web nginx=nginx:1.27
```
Count in terminal 1: the total goes to 5 (surge), never fewer than 4 are `Running`.

**2. Prove capacity never drops.**
```bash
kubectl set image deployment/web nginx=nginx:1.25
while kubectl rollout status deployment/web --timeout=1s 2>/dev/null | grep -q "successfully"; do break; done &
for i in $(seq 1 20); do
  kubectl get deploy web -o jsonpath='{.status.availableReplicas}{"\n"}'
  sleep 1
done
```
`availableReplicas` should never print below 4.

**3. A stalled rollout — the safety brake.**
```bash
kubectl set image deployment/web nginx=nginx:does-not-exist
kubectl rollout status deployment/web --timeout=45s
echo "exit code: $?"
kubectl get pods -l app=web
kubectl get deploy web -o jsonpath='{.status.availableReplicas}{"\n"}'
```
Expected: a non-zero exit code, one `ImagePullBackOff` pod, and `availableReplicas: 4`. **The site is fine.**

**4. Rollback.**
```bash
kubectl rollout undo deployment/web
kubectl rollout status deployment/web
kubectl rollout history deployment/web
```

**5. A blue/green switch.**
```bash
kubectl create deployment blue  --image=nginxdemos/hello:plain-text --replicas=2
kubectl create deployment green --image=nginx:1.27 --replicas=2
kubectl label deployment blue  slot=blue  --overwrite
kubectl label deployment green slot=green --overwrite
kubectl patch deployment blue  -p '{"spec":{"template":{"metadata":{"labels":{"slot":"blue","app":"bg"}}},"selector":{"matchLabels":{"slot":"blue","app":"bg"}}}}' 2>/dev/null || true

kubectl create service clusterip bg --tcp=80:80
kubectl patch svc bg -p '{"spec":{"selector":{"app":"blue"}}}'
kubectl run c --rm -it --image=busybox --restart=Never -- wget -qO- --timeout=3 bg | head -2

kubectl patch svc bg -p '{"spec":{"selector":{"app":"green"}}}'
kubectl run c --rm -it --image=busybox --restart=Never -- wget -qO- --timeout=3 bg | head -2
```
Different content each time. **One label patch, complete traffic cutover, no restarts.**

**6. Clean up.**
```bash
kubectl delete deployment web blue green
kubectl delete svc bg
```

---

## Recap

| Concept | One line |
|---|---|
| Rollout trigger | Only a change to `spec.template` |
| `maxSurge` | Extra pods allowed above `replicas` |
| `maxUnavailable: 0%` | Never lose capacity — the production default |
| `minReadySeconds` | Stay ready this long before counting as available |
| `progressDeadlineSeconds` | Mark the rollout failed after this much no progress |
| Stalled rollout | The safety brake working — old pods still serving |
| `rollout undo` | Instant; the old ReplicaSet is retained at 0 |
| Blue/green | 2× resources, instant cutover, one label flip |
| Canary | Small % first; ingress-nginx does it with two annotations |
| Zero downtime | maxUnavailable 0 + readiness + preStop + SIGTERM + capacity |

---

## Check yourself

1. Your rollout is stuck at "2 of 4 updated". Is the site down?
2. Why is `rollout undo` instantaneous?
3. You get 502s during every deploy even though probes are correct. What is missing?
4. Why can a rollback make things *worse*?

<details>
<summary><strong>Answers</strong></summary>

1. **No** — with `maxUnavailable: 0%`, Kubernetes may not go below the desired available count. The new pods are not becoming Ready, so the old ones keep serving. Investigate the new pods (`kubectl describe`, `kubectl logs`), then `rollout undo`. The stall is the system protecting you.
2. The previous ReplicaSet is kept at `replicas: 0` rather than deleted. A rollback simply scales it back up and the new one down — no image pull, no build, no registry round-trip. This is why `revisionHistoryLimit` should never be 0.
3. A **`preStop` hook**. Endpoint removal is asynchronous and takes a second or two to propagate to every node's kube-proxy, while `SIGTERM` is delivered immediately. During that window traffic is still routed to a pod that has stopped listening. A `preStop: sleep 15` bridges the gap. (Also verify exec-form `CMD` so `SIGTERM` reaches your process at all.)
4. Because **rolling back code does not roll back data**. If the new version ran a migration that dropped a column or changed a format, the old code no longer matches the schema. This is why migrations must be expand/contract: add first, deploy, backfill, and only remove the old shape in a *later* release.

</details>

---

[← Previous: Probes](23-probes.md) · [All Lessons](../../index.md) · [Next: Scheduling →](25-scheduling.md)
