# Lesson 22 — Resource Requests, Limits & QoS

[← Previous: Jobs & CronJobs](21-jobs-cronjobs.md) · [All Lessons](../../index.md) · [Next: Probes →](23-probes.md)

---

> **In one sentence:** Requests are what the scheduler promises you; limits are what the kernel enforces on you — and confusing the two causes more production incidents than any other Kubernetes topic.

**What you will learn**

- Requests vs limits, precisely
- Why CPU throttles but memory kills
- QoS classes and eviction order
- The CPU-limit controversy, with a real recommendation

> **Play with it:** [Interactive scheduler simulator →](../../interactive/scheduler.html)

---

## Two numbers, two completely different jobs

```yaml
resources:
  requests:                 # SCHEDULING: reserve this much
    cpu: 100m
    memory: 256Mi
  limits:                   # ENFORCEMENT: never exceed this
    cpu: 500m
    memory: 512Mi
```

| | `requests` | `limits` |
|---|---|---|
| Used by | The **scheduler** | The **kernel** (cgroups) |
| Meaning | "Reserve this for me" | "Kill or throttle me above this" |
| Affects placement | **Yes** | No |
| Affects runtime | No | **Yes** |
| Can be exceeded? | Yes, freely | No |

> [!IMPORTANT]
> **The scheduler only ever looks at `requests`.** It sums the requests of all pods on a node and compares to allocatable capacity. It has no idea what anything is *actually* using. A node whose pods request 100m each but burn 900m each looks nearly empty to the scheduler — so it keeps piling work on, and the node melts. **Honest requests are the single highest-leverage thing you can set.**

---

## Units

**CPU** — measured in cores; `m` = millicores (thousandths).

| Value | Meaning |
|---|---|
| `1` or `1000m` | One full core |
| `500m` | Half a core |
| `100m` | 10% of a core |
| `50m` | 5% of a core |

CPU is **compressible** — you can be given less and merely go slower.

**Memory** — bytes, with suffixes. Watch the two families:

| Suffix | Value | | Suffix | Value |
|---|---|---|---|---|
| `Ki` | 1024 | | `K` | 1000 |
| `Mi` | 1024² | | `M` | 1000² |
| `Gi` | 1024³ | | `G` | 1000³ |

> [!WARNING]
> **`1G` is not `1Gi`.** `1G` = 1,000,000,000 bytes; `1Gi` = 1,073,741,824 bytes — about 7% more. Always use the `Mi`/`Gi` forms; mixing them causes surprising OOMKills when you sized against `Gi` in your head but wrote `G`.

Memory is **incompressible** — you cannot have "a bit less" memory. Exceed the limit and you are killed.

---

## The asymmetry: CPU throttles, memory kills

This is the single most important fact in this lesson.

### CPU over the limit → throttled

The kernel uses **CFS quota**: your container gets `limit × 100ms` of CPU time per 100ms period. Use it up early and you are frozen until the next period.

```
CPU limit 500m = 50ms of CPU per 100ms period

 period 1: [====work 50ms====][----throttled 50ms----]
 period 2: [====work 50ms====][----throttled 50ms----]
```

Nothing crashes. Your app just gets slower — sometimes dramatically, and in a way that is invisible in your application metrics.

Detect it:
```bash
kubectl exec <pod> -- cat /sys/fs/cgroup/cpu.stat
```
```
nr_periods 12043
nr_throttled 8821          ← throttled in 73% of periods
throttled_usec 41230000    ← 41 seconds of forced waiting
```

> [!IMPORTANT]
> **`container_cpu_cfs_throttled_seconds_total` is the metric that explains mysterious latency.** A service with p99 latency spikes, normal CPU usage graphs, and no errors is very often being CPU-throttled. Graph this metric in Grafana next to your latency panel (Lesson [35](../03-advanced/35-metrics.md)) — the correlation is usually immediate and obvious.

### Memory over the limit → OOMKilled

No grace, no warning. The kernel's OOM killer terminates the process.

```bash
kubectl describe pod myapp | grep -A4 "Last State"
```
```
Last State:     Terminated
  Reason:       OOMKilled
  Exit Code:    137
```

Exit code 137 = 128 + 9 (SIGKILL). Lesson 8 showed you how to produce one on purpose.

---

## QoS classes — who dies first

Kubernetes assigns each pod a class automatically. You do not set it; it is derived.

| Class | Condition | Eviction order |
|---|---|---|
| **Guaranteed** | Every container has requests **==** limits, for both CPU and memory | Last |
| **Burstable** | At least one request set, but not equal to limits | Middle |
| **BestEffort** | No requests or limits at all | **First** |

```bash
kubectl get pod myapp -o jsonpath='{.status.qosClass}{"\n"}'
```

```yaml
# Guaranteed — highest protection
resources:
  requests: {cpu: 500m, memory: 512Mi}
  limits:   {cpu: 500m, memory: 512Mi}

# Burstable — the normal case
resources:
  requests: {cpu: 100m, memory: 256Mi}
  limits:   {memory: 512Mi}

# BestEffort — do not do this in production
resources: {}
```

When a node runs low on memory, the kubelet evicts in this order:

1. **BestEffort** pods
2. **Burstable** pods **using more than they requested**, ranked by how far over
3. **Guaranteed** pods, only as a last resort

> [!TIP]
> **This is the practical argument for setting requests.** A `Burstable` pod using *less* than its request is nearly as protected as a `Guaranteed` one. So the rule that matters is: **request what you actually need**. Under-request and you become an eviction candidate the moment the node gets busy — even though you are behaving reasonably.

---

## The CPU limit controversy

There is genuine, informed disagreement here. You should understand both sides.

**The case for CPU limits:**

- Predictable, reproducible performance across environments
- Prevents one runaway pod from starving others
- Required if you want `Guaranteed` QoS
- Makes capacity planning arithmetic simple

**The case against CPU limits:**

- **You throttle even when the node is idle.** CFS quota does not care that there are seven free cores; if your limit is 500m you get 500m.
- Latency-sensitive services suffer badly — a burst that would have finished in 20ms takes 200ms.
- **CPU requests already provide fair sharing under contention.** Linux CFS distributes CPU proportionally to `cpu.shares`, derived from requests. Under contention you get your fair share; when the node is idle you get more. That is exactly the behaviour you want.
- Multi-threaded runtimes (JVM, Go, Node with worker threads) hit quota far sooner than expected, because quota is consumed by *all* threads in parallel.

> [!IMPORTANT]
> **A defensible default: set CPU requests, set memory requests AND limits, and omit CPU limits.**
>
> ```yaml
> resources:
>   requests:
>     cpu: 200m           # scheduling + fair share under contention
>     memory: 512Mi
>   limits:
>     memory: 1Gi         # hard stop — memory is incompressible
>     # no cpu limit      # allow bursting into idle capacity
> ```
>
> Memory **must** be limited, because there is no graceful degradation — an unbounded leak takes down the whole node. CPU degrades gracefully by design, so let it.
>
> **Exceptions:** set CPU limits for untrusted or multi-tenant workloads, for batch jobs that should not steal from interactive services, and when a compliance regime requires deterministic allocation.

The reference repo makes this configurable per service with a `no_cpu_limit` flag, defaulting to *limits on*:

```yaml
limits:
  memory: {{ memory_limit }}
{% if no_cpu_limit == False %}
  cpu: {{ cpu_limit }}
{% endif %}
```

That is a sensible design: a safe default, with an explicit escape hatch for the latency-sensitive services that measurably need it.

---

## How to choose numbers

**Do not guess. Measure.**

```bash
# right now
kubectl top pod -l app=checkout --containers

# over time, from Prometheus (Lesson 35)
# CPU: 95th percentile over a week
quantile_over_time(0.95,
  rate(container_cpu_usage_seconds_total{pod=~"checkout-.*"}[5m])[7d:5m])

# Memory: maximum over a week (memory is about the peak, not the average)
max_over_time(container_memory_working_set_bytes{pod=~"checkout-.*"}[7d])
```

**The rules of thumb:**

| | Rule |
|---|---|
| CPU request | p95 of actual usage |
| CPU limit | omit, or 2–4× the request if you must |
| Memory request | p95 of `working_set_bytes` |
| Memory limit | **peak × 1.3** — memory has no graceful degradation, leave headroom |

> [!TIP]
> **Use `container_memory_working_set_bytes`, not `container_memory_usage_bytes`.** The latter includes reclaimable page cache, so it looks alarmingly high and leads people to over-provision by 2–3×. Working set is what the OOM killer actually considers.

Then let **VPA in recommendation mode** check your homework (Lesson [27](../03-advanced/27-autoscaling-more.md)):

```bash
kubectl get vpa checkout -o jsonpath='{.status.recommendation.containerRecommendations}' | python3 -m json.tool
```

---

## Language-specific traps

**JVM** — a modern JVM (10+) reads the cgroup limit and sizes the heap accordingly, but the default `MaxRAMPercentage` is only 25%. And the heap is not all the memory a JVM uses:
```
container memory = heap + metaspace + thread stacks + code cache + direct buffers + GC overhead
```
```yaml
env:
  - name: JAVA_OPTS
    value: "-XX:MaxRAMPercentage=70.0 -XX:+UseContainerSupport"
```
Budget roughly: `memory limit ≈ heap / 0.7`.

**Node.js** — the old default heap cap was ~1.5 GB regardless of the container limit:
```yaml
env:
  - name: NODE_OPTIONS
    value: "--max-old-space-size=1536"     # keep below the container limit
```

**Go** — the runtime does not know about cgroup limits by default. Set `GOMEMLIMIT` (1.19+) and `GOMAXPROCS`:
```yaml
env:
  - name: GOMEMLIMIT
    value: "900MiB"          # ~90% of the container limit
  - name: GOMAXPROCS
    value: "2"               # otherwise Go sees ALL node cores and over-parallelises
```

> [!WARNING]
> **`GOMAXPROCS` is a real and common problem.** A Go program on a 64-core node with a 500m CPU limit spawns 64 OS threads by default, then gets throttled hard. Set `GOMAXPROCS` to match your CPU limit, or use the `automaxprocs` library, which reads the cgroup automatically.
>
> The same applies to Python's `multiprocessing.cpu_count()` and anything else that inspects `/proc/cpuinfo` — inside a container that reports the *node's* cores, not your quota.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| No requests | `BestEffort` — first to be evicted |
| Requests far below real usage | Node overcommitted; everything degrades |
| Requests far above real usage | Wasted money; scheduler thinks nodes are full |
| CPU limit == request on a latency-sensitive service | Constant throttling, mystery p99 spikes |
| `1G` instead of `1Gi` | 7% less memory than intended; surprise OOMKills |
| Memory limit == request with any burst | Frequent OOMKills |
| Ignoring `GOMAXPROCS` / JVM flags | Runtime fights the cgroup |
| Sizing from `container_memory_usage_bytes` | Over-provisioned by 2–3× |

---

## Try it yourself

**1. See QoS classes assigned.**
```bash
kubectl run qos-guaranteed --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"qos-guaranteed","image":"nginx","resources":{"requests":{"cpu":"100m","memory":"128Mi"},"limits":{"cpu":"100m","memory":"128Mi"}}}]}}'
kubectl run qos-burstable --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"qos-burstable","image":"nginx","resources":{"requests":{"cpu":"100m","memory":"128Mi"},"limits":{"memory":"256Mi"}}}]}}'
kubectl run qos-besteffort --image=nginx --restart=Never

sleep 6
kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass
```
```
NAME              QOS
qos-besteffort    BestEffort
qos-burstable     Burstable
qos-guaranteed    Guaranteed
```

**2. Cause an OOMKill and read the evidence.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: oom-test}
spec:
  restartPolicy: Never
  containers:
    - name: hungry
      image: polinux/stress
      command: ["stress"]
      args: ["--vm","1","--vm-bytes","300M","--vm-hang","1"]
      resources:
        requests: {memory: "50Mi"}
        limits:   {memory: "100Mi"}
EOF

sleep 20
kubectl get pod oom-test
kubectl describe pod oom-test | grep -A5 "Last State\|Reason"
```
Expected: `Reason: OOMKilled`, `Exit Code: 137`.

**3. Observe CPU throttling.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: throttled}
spec:
  containers:
    - name: busy
      image: polinux/stress
      command: ["stress"]
      args: ["--cpu","4"]           # try to use 4 cores
      resources:
        requests: {cpu: "100m"}
        limits:   {cpu: "200m"}     # but only allowed 0.2
EOF

sleep 30
kubectl exec throttled -- cat /sys/fs/cgroup/cpu.stat 2>/dev/null \
  || kubectl exec throttled -- cat /sys/fs/cgroup/cpu/cpu.stat
kubectl top pod throttled
```
Expected: a high `nr_throttled` relative to `nr_periods`, and `kubectl top` showing ~200m despite the process wanting 4000m. **The container is alive but permanently strangled.** No crash, no error — just slowness.

**4. Watch a request block scheduling.**
```bash
kubectl run too-big --image=nginx \
  --overrides='{"spec":{"containers":[{"name":"too-big","image":"nginx","resources":{"requests":{"memory":"500Gi"}}}]}}'
sleep 5
kubectl describe pod too-big | grep -A4 Events
```
Expected: `0/N nodes are available: N Insufficient memory.` The scheduler compares your **request** to allocatable capacity — not to what is actually free.

**5. Clean up.**
```bash
kubectl delete pod qos-guaranteed qos-burstable qos-besteffort oom-test throttled too-big --ignore-not-found
```

---

## Recap

| Concept | One line |
|---|---|
| `requests` | What the scheduler reserves; the only thing it looks at |
| `limits` | What the kernel enforces |
| CPU over limit | **Throttled** — slower, never killed |
| Memory over limit | **OOMKilled** — exit code 137, no warning |
| `Mi`/`Gi` vs `M`/`G` | Binary vs decimal; always use the `i` forms |
| Guaranteed | requests == limits everywhere; evicted last |
| Burstable | Some requests set; evicted second |
| BestEffort | Nothing set; evicted **first** |
| Recommended default | CPU request only; memory request **and** limit |
| Sizing | CPU p95, memory peak × 1.3, from `working_set_bytes` |
| Runtime flags | `GOMEMLIMIT`, `GOMAXPROCS`, `MaxRAMPercentage`, `--max-old-space-size` |

---

## Check yourself

1. Your app is slow but CPU usage looks fine and there are no errors. What do you check?
2. Why is a memory limit essential while a CPU limit is arguable?
3. Two pods request 100m on a node with 4 idle cores. One has a 200m CPU limit, the other none. What happens?
4. Why does a Go service on a 64-core node get throttled at a 1-core limit?

<details>
<summary><strong>Answers</strong></summary>

1. **CPU throttling** — `container_cpu_cfs_throttled_seconds_total`, or `cat /sys/fs/cgroup/cpu.stat` inside the pod. If `nr_throttled` is a large fraction of `nr_periods`, the CPU limit is strangling you. Average CPU graphs hide this completely, because you *are* using your full quota — that is the problem.
2. Memory is **incompressible**: there is no "a bit less memory", so an unbounded leak consumes the node and evicts everyone else's pods. A limit contains the blast radius to one pod. CPU is **compressible**: without a limit, contention is resolved by CFS in proportion to requests, which is fair *and* lets you use idle capacity. Limiting CPU means throttling even on an idle machine.
3. The limited pod is capped at 200m and throttled beyond it, even though the node is idle. The unlimited pod bursts freely across the idle cores. Under contention, CFS would still give each roughly its requested share — so the unlimited pod is strictly better off with no downside here.
4. The Go runtime sets `GOMAXPROCS` from the number of CPUs it sees, and `/proc/cpuinfo` inside a container reports the **node's** 64 cores, not your quota. Go spawns 64 OS threads, they consume the 100ms CFS quota almost instantly in parallel, and the container spends most of every period frozen. Fix: set `GOMAXPROCS` to match the limit, or import `go.uber.org/automaxprocs`.

</details>

---

[← Previous: Jobs & CronJobs](21-jobs-cronjobs.md) · [All Lessons](../../index.md) · [Next: Probes →](23-probes.md)
