# Lesson 23 — Probes: Liveness, Readiness, Startup

[← Previous: Resources](22-resources.md) · [All Lessons](../../index.md) · [Next: Rollouts →](24-rollouts.md)

---

> **In one sentence:** Readiness controls whether you get traffic, liveness controls whether you get restarted, startup controls how long you get to boot — and mixing them up is how teams cause their own outages.

**What you will learn**

- What each probe does and the one question it answers
- The four probe mechanisms and all the timing fields
- Why a bad liveness probe is worse than none
- The cascading-failure trap

> **Play with it:** [Interactive probe simulator →](../../interactive/probes.html)

---

## Three probes, three questions

| Probe | Question | On failure |
|---|---|---|
| **Startup** | "Have you finished booting?" | Restart the container (after `failureThreshold` tries) |
| **Readiness** | "Can you serve traffic *right now*?" | **Remove from Service endpoints.** No restart. |
| **Liveness** | "Are you fundamentally broken?" | **Restart the container.** |

> [!IMPORTANT]
> The distinction that matters most: **readiness removes traffic, liveness destroys the container.** Readiness is reversible and cheap — fail it, recover, and traffic comes back. Liveness is a sledgehammer: it kills the process, loses in-flight requests, and starts a cold boot.
>
> When in doubt, **use readiness**.

---

## Timing fields

All three probes share these:

```yaml
readinessProbe:
  httpGet:
    path: /ready
    port: 8000
  initialDelaySeconds: 5     # wait this long before the FIRST check
  periodSeconds: 10          # check every 10s
  timeoutSeconds: 3          # a check that takes longer than this = failure
  successThreshold: 1        # consecutive successes to be considered healthy
  failureThreshold: 3        # consecutive failures to be considered unhealthy
```

**Time to detect a failure** = `periodSeconds × failureThreshold` (plus up to one `timeoutSeconds`).

Above: 10 × 3 = **30 seconds** of sending traffic to a broken pod. Tighten with `periodSeconds: 5, failureThreshold: 2` → 10 seconds. Too tight and a transient GC pause kills a healthy pod.

> [!NOTE]
> `successThreshold` **must be 1 for liveness and startup probes** — the API server rejects anything else. Only readiness may require multiple consecutive successes, which is useful for flapping services.

---

## The four mechanisms

**HTTP** — the usual choice:
```yaml
httpGet:
  path: /healthz
  port: 8000            # or a named port: port: http
  scheme: HTTP          # or HTTPS
  httpHeaders:
    - name: X-Probe
      value: kubelet
```
Success = status code **200–399**.

**TCP** — just checks the port accepts a connection:
```yaml
tcpSocket:
  port: 5432
```
For databases and non-HTTP services. Weak — a hung process may still accept connections.

**Exec** — run a command in the container; exit 0 = success:
```yaml
exec:
  command: ["sh", "-c", "pg_isready -U postgres"]
```
Most flexible, most expensive (forks a process every period).

**gRPC** — native, for services implementing the gRPC health checking protocol:
```yaml
grpc:
  port: 9000
  service: readiness
```

> [!WARNING]
> **`exec` probes are surprisingly costly.** Every check forks a process inside the container. An exec probe every 5 seconds across 500 pods is 100 process spawns per second on your nodes. Prefer `httpGet`; use `exec` only when there is no alternative, and use a longer `periodSeconds`.

---

## Readiness — the one you must get right

**Question:** can this pod serve a request *this second*?

```yaml
readinessProbe:
  httpGet:
    path: /ready
    port: http
  periodSeconds: 5
  timeoutSeconds: 3
  failureThreshold: 3
```

When it fails, the pod's IP is removed from the Service's EndpointSlice (Lesson [11](../01-beginner/11-services.md)) and traffic stops. The container keeps running. When it passes again, traffic returns.

Readiness should check what you need **to serve a request**:

```python
@app.route("/ready")
def ready():
    # can we reach the database we need for every request?
    try:
        db.execute("SELECT 1")
    except Exception:
        return "db unavailable", 503
    # is our connection pool exhausted?
    if pool.available() == 0:
        return "pool exhausted", 503
    return "ok", 200
```

Readiness is also how you handle **temporary overload**: fail readiness when your queue is deep, shed traffic, recover, come back. Far better than timing out every request.

---

## Liveness — the sledgehammer

**Question:** is this process so broken that only a restart will fix it?

```yaml
livenessProbe:
  httpGet:
    path: /healthz
    port: http
  periodSeconds: 10
  timeoutSeconds: 3
  failureThreshold: 3
```

Liveness should check **only the process itself**:

```python
@app.route("/healthz")
def healthz():
    # deliberately trivial: if the event loop is running, we can answer this
    return "ok", 200
```

That looks too simple. It is exactly right, and here is why.

> [!CAUTION]
> **Never check dependencies in a liveness probe.** This is the single most damaging probe mistake, and it causes cascading, self-inflicted outages.
>
> Suppose your liveness probe checks the database. The database has a 30-second blip. Now:
>
> 1. Every pod's liveness probe fails
> 2. Kubernetes restarts **every pod, everywhere, at once**
> 3. All pods cold-start and slam the recovering database with connection storms
> 4. The database falls over again
> 5. Repeat
>
> You have converted a 30-second database blip into a total, self-sustaining outage. Restarting your app does not fix someone else's database — but it does guarantee you cannot serve the requests that did not need the database.
>
> **Database in readiness (stop taking traffic), never in liveness (do not restart).**

Legitimate liveness failures are narrow: deadlock, an exhausted event loop, an unrecoverable internal state. If a restart would not fix it, do not use liveness.

> [!TIP]
> **It is entirely reasonable to have no liveness probe at all.** If your app crashes on fatal errors, the container exits and Kubernetes restarts it anyway. A liveness probe only adds value for *hangs* — processes that are alive but not working. Many excellent production services ship with readiness only.

---

## Startup — protection for slow boots

**The problem:** a JVM app takes 90 seconds to start. Your liveness probe has `failureThreshold: 3, periodSeconds: 10` = 30 seconds. At 30 seconds the app is still booting, liveness fails, Kubernetes restarts it. It never starts. **Infinite crash loop on a perfectly healthy application.**

The old workaround was a huge `initialDelaySeconds`, which meant a genuinely hung app went undetected for 90 seconds too.

The startup probe solves both:

```yaml
startupProbe:
  httpGet:
    path: /healthz
    port: http
  failureThreshold: 30        # up to 30 attempts
  periodSeconds: 5            # 5s apart = 150 seconds of grace
  timeoutSeconds: 3

livenessProbe:
  httpGet:
    path: /healthz
    port: http
  periodSeconds: 10           # tight checks, but only AFTER startup succeeds
  failureThreshold: 3
```

**Liveness and readiness are disabled until the startup probe passes once.** Then startup never runs again, and liveness takes over with aggressive settings.

Max startup time = `failureThreshold × periodSeconds` = 150s here. Exceed it and the container is restarted.

> [!TIP]
> Use a startup probe for **anything that takes more than ~15 seconds to boot**: JVM apps, Rails, anything loading an ML model, anything warming a cache. Set `failureThreshold` generously — the cost of an over-long startup window is small; the cost of a boot-time crash loop is an outage.

---

## Putting all three together

```yaml
containers:
  - name: app
    image: myrepo/app:2.3.1
    ports:
      - name: http
        containerPort: 8000

    # 1. Allow up to 150s to boot. Nothing else runs until this passes.
    startupProbe:
      httpGet: {path: /healthz, port: http}
      failureThreshold: 30
      periodSeconds: 5

    # 2. Gate TRAFFIC. Checks dependencies. Fails fast, recovers fast.
    readinessProbe:
      httpGet: {path: /ready, port: http}
      periodSeconds: 5
      timeoutSeconds: 3
      failureThreshold: 3       # 15s to stop receiving traffic

    # 3. Gate RESTARTS. Process-only check. Conservative.
    livenessProbe:
      httpGet: {path: /healthz, port: http}
      periodSeconds: 10
      timeoutSeconds: 3
      failureThreshold: 3       # 30s before a restart
```

**And the corresponding endpoints:**

| Endpoint | Checks | Used by |
|---|---|---|
| `/healthz` | Nothing but "the process responds" | startup + liveness |
| `/ready` | DB reachable, pool healthy, caches warm, not shutting down | readiness |

> [!TIP]
> **Make `/ready` return 503 during shutdown.** On `SIGTERM`, flip a flag so readiness starts failing immediately, then keep serving in-flight requests. Combined with a `preStop` sleep (Lesson [8](../01-beginner/08-pods.md)), this gives genuinely zero-downtime deploys:
> ```python
> shutting_down = False
>
> def on_sigterm(*_):
>     global shutting_down
>     shutting_down = True          # readiness now fails -> removed from endpoints
>
> @app.route("/ready")
> def ready():
>     if shutting_down:
>         return "shutting down", 503
>     ...
> ```

---

## Probes and the rollout

Lesson 10 said the readiness probe is your safety brake. Concretely:

```
Deploy v2 with maxUnavailable: 0%
  │
  ├─ new pod starts
  ├─ readiness fails (v2 is broken)
  ├─ pod never becomes Ready
  ├─ Deployment cannot proceed (would drop below desired count)
  └─ old pods keep serving  →  rollout stalls, site stays up
```

Without a readiness probe, a container is "ready" the moment it starts. Kubernetes would happily replace every pod with a broken version in seconds. **The probe is what makes the deploy safe.**

---

## Debugging probes

```bash
kubectl describe pod myapp | grep -A15 "Liveness\|Readiness\|Startup"
kubectl get events --field-selector reason=Unhealthy --sort-by=.lastTimestamp
kubectl get pod myapp -o jsonpath='{.status.containerStatuses[0].restartCount}{"\n"}'

# test the endpoint the way the kubelet does
kubectl exec myapp -- wget -qO- --timeout=3 http://localhost:8000/ready
kubectl exec myapp -- curl -sv http://localhost:8000/healthz
```

| Symptom | Cause |
|---|---|
| `READY 0/1`, `Running` | Readiness failing — check the endpoint |
| `RESTARTS` climbing steadily | Liveness failing |
| `CrashLoopBackOff` immediately after start | Liveness/startup fires before the app is up |
| Probe fails but manual curl works | Wrong port, or the app binds `127.0.0.1` not `0.0.0.0` |
| All pods restart at once | Liveness checking a shared dependency — the cascade |
| Timeouts under load | `timeoutSeconds` too short, or the probe endpoint does real work |

> [!WARNING]
> **The kubelet probes from the node, not from inside the container's loopback.** An app bound to `127.0.0.1:8000` answers `kubectl exec ... curl localhost:8000` perfectly while every probe fails. Bind `0.0.0.0`.

---

## How the reference repo configures probes

Defaults for all ~279 services:

```yaml
default_probes:
  live_probe:    {initial_sec: 5,  period_sec: 5, timeout_sec: 5, failure_sec: 10}
  ready_probe:   {initial_sec: 5,  period_sec: 5, timeout_sec: 5, failure_sec: 10}
  startup_probe: {initial_sec: 35, period_sec: 3, timeout_sec: 5, failure_sec: 2}
```

rendered as:

```yaml
livenessProbe:
  httpGet: {path: /ping, port: <health-port>}
  periodSeconds: 5
  failureThreshold: 10
  timeoutSeconds: 5
  initialDelaySeconds: 5
```

Two observations worth internalising:

**Good:** `failureThreshold: 10` with `periodSeconds: 5` gives **50 seconds** before a liveness restart. That is deliberately forgiving, and it is the right instinct — a slow GC pause or a brief CPU-throttling episode will not cause a spurious restart. Many teams set `failureThreshold: 3` and then wonder why healthy pods restart under load.

**Worth improving:** liveness and readiness both point at the same `/ping` endpoint by default. That works only because `/ping` is trivial. The moment someone "improves" `/ping` to check the database, every service in the platform becomes vulnerable to the cascade described above. **Separate endpoints are cheap insurance** — `/healthz` (trivial) for liveness, `/ready` (dependency-aware) for readiness — precisely so that a well-meaning change to one cannot cause a cluster-wide restart storm.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Database check in liveness | Cascading restart storm during any DB blip |
| Same endpoint for liveness and readiness | One change to it can take down everything |
| No readiness probe | Traffic to pods that are not ready; unsafe rollouts |
| No startup probe on a slow app | Boot-time crash loop |
| `timeoutSeconds` too short | Spurious failures under load |
| `failureThreshold: 1` | A single blip restarts a healthy pod |
| Probe endpoint doing real work | The probe itself becomes load |
| App bound to `127.0.0.1` | Every probe fails while manual curl works |
| Readiness that never fails | Pointless — it cannot protect you |

---

## Try it yourself

**1. Watch readiness gate traffic.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: probe-demo
  labels: {app: probe-demo}
spec:
  containers:
    - name: app
      image: nginx:1.25
      ports: [{containerPort: 80, name: http}]
      readinessProbe:
        httpGet: {path: /ready.html, port: http}   # does NOT exist yet
        periodSeconds: 2
        failureThreshold: 2
EOF

sleep 10
kubectl get pod probe-demo
```
Expected: `READY 0/1`, `STATUS Running`. **Running but not ready — no traffic.**

```bash
kubectl get endpointslices -l kubernetes.io/service-name=probe-demo 2>/dev/null
kubectl describe pod probe-demo | grep -A3 "Warning"
```

Now create the file the probe wants:
```bash
kubectl exec probe-demo -- sh -c "echo ok > /usr/share/nginx/html/ready.html"
sleep 6
kubectl get pod probe-demo
```
Expected: `READY 1/1`. **Readiness recovered on its own — no restart, `RESTARTS 0`.**

**2. Now watch liveness do something very different.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: liveness-demo}
spec:
  containers:
    - name: app
      image: nginx:1.25
      livenessProbe:
        httpGet: {path: /alive.html, port: 80}     # does NOT exist
        periodSeconds: 3
        failureThreshold: 2
EOF

sleep 40
kubectl get pod liveness-demo
kubectl describe pod liveness-demo | grep -A3 Events
```
Expected: `RESTARTS` climbing, events showing `Liveness probe failed` then `Killing`. **Same missing file; completely different outcome.** Readiness withheld traffic; liveness destroyed the container repeatedly.

**3. See a startup probe rescue a slow boot.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: slow-boot}
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","echo booting...; sleep 40; echo ready; while true; do nc -l -p 8080 -e /bin/echo ok; done"]
      startupProbe:
        tcpSocket: {port: 8080}
        failureThreshold: 20      # 20 x 5s = 100s of grace
        periodSeconds: 5
      livenessProbe:
        tcpSocket: {port: 8080}
        periodSeconds: 3
        failureThreshold: 2       # aggressive — would kill it during boot
EOF

kubectl get pod slow-boot --watch
```
The pod takes ~40s to become ready, with **zero restarts**. Without the startup probe, the aggressive liveness probe (6 seconds to failure) would have killed it forever. `Ctrl+C` when Ready.

**4. Clean up.**
```bash
kubectl delete pod probe-demo liveness-demo slow-boot --ignore-not-found
```

---

## Recap

| Probe | Question | Failure action | Checks |
|---|---|---|---|
| Startup | Finished booting? | Restart (after threshold) | Same as liveness |
| Readiness | Can serve now? | **Remove from endpoints** | Dependencies, pool, shutdown flag |
| Liveness | Fundamentally broken? | **Restart container** | The process only — never dependencies |

| Field | Note |
|---|---|
| `periodSeconds × failureThreshold` | Time to detect a failure |
| `successThreshold` | Must be 1 for liveness and startup |
| Mechanisms | `httpGet` (preferred), `tcpSocket`, `exec` (costly), `grpc` |
| Golden rule | Dependencies in readiness, never in liveness |
| Second rule | Separate `/healthz` and `/ready` endpoints |

---

## Check yourself

1. Your database has a 30-second outage. What happens with a DB check in liveness vs in readiness?
2. Why does a startup probe exist when `initialDelaySeconds` already does?
3. A pod shows `1/1 Running` but users get errors. Which probe is suspect?
4. Why must readiness fail during shutdown?

<details>
<summary><strong>Answers</strong></summary>

1. **In liveness:** every pod fails its probe and Kubernetes restarts them all simultaneously. They cold-start, storm the recovering database with connections, and knock it over again — a self-sustaining outage from a 30-second blip. **In readiness:** pods are removed from Service endpoints, traffic stops (users see a clean 503 rather than timeouts), the processes stay warm, and everything recovers automatically the moment the DB returns.
2. `initialDelaySeconds` is a fixed wait applied to *every* probe cycle configuration — to accommodate a 90-second boot you must also accept 90 seconds of blindness before liveness can ever detect a genuine hang. A startup probe decouples them: a long, generous window for booting, then tight, aggressive liveness checks once running.
3. **Readiness** is too permissive — it is returning 200 when the app cannot actually serve. Either it checks nothing meaningful, or it checks something unrelated to real request handling. Make `/ready` verify the dependencies each request needs.
4. Because a terminating pod is removed from endpoints *in parallel* with receiving `SIGTERM`, and endpoint removal takes a second or two to reach every node's kube-proxy. Failing readiness immediately on `SIGTERM` accelerates removal; combined with a `preStop` sleep, it ensures no new request is routed to a pod that is shutting down.

</details>

---

[← Previous: Resources](22-resources.md) · [All Lessons](../../index.md) · [Next: Rollouts →](24-rollouts.md)
