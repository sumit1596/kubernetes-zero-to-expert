# Lesson 35 — Observability II: Prometheus & Grafana

[← Previous: Logging](34-logging.md) · [All Lessons](../../index.md) · [Next: Tracing & SLOs →](36-tracing.md)

---

> **In one sentence:** Prometheus scrapes numeric time series from your pods every 15 seconds; PromQL turns them into answers; Grafana draws them; Alertmanager wakes you up.

**What you will learn**

- The pull model and service discovery
- The four metric types
- PromQL you will actually use
- Recording rules, alerts, and the metrics that matter

---

## The pull model

Most systems **push** metrics to a collector. Prometheus **pulls** — it calls an HTTP endpoint on each target.

```
  ┌─────────────┐   GET /metrics every 15s   ┌──────────────┐
  │ Prometheus  │───────────────────────────►│ your pod     │
  │             │◄───────────────────────────│ :8000/metrics│
  │  TSDB       │      text response          └──────────────┘
  └──────┬──────┘
         │ PromQL
    ┌────┴─────┐         ┌──────────────┐
    │ Grafana  │         │ Alertmanager │──► Slack / PagerDuty
    └──────────┘         └──────────────┘
```

Why pulling wins in Kubernetes:

- **Health for free** — if the scrape fails, the target is down. That is the `up` metric.
- **Service discovery** — Prometheus asks the API server which pods exist. New pods are scraped automatically.
- **No agent config per app** — an annotation or a ServiceMonitor is enough.
- **Easy debugging** — `curl localhost:8000/metrics` shows exactly what Prometheus sees.

For jobs too short to be scraped, push to a **Pushgateway**. Use it sparingly — it is the exception.

---

## What a metrics endpoint looks like

```
# HELP http_requests_total Total HTTP requests
# TYPE http_requests_total counter
http_requests_total{method="GET",path="/checkout",status="200"} 48213
http_requests_total{method="GET",path="/checkout",status="500"} 17

# HELP http_request_duration_seconds Request latency
# TYPE http_request_duration_seconds histogram
http_request_duration_seconds_bucket{path="/checkout",le="0.1"} 42100
http_request_duration_seconds_bucket{path="/checkout",le="0.5"} 47800
http_request_duration_seconds_bucket{path="/checkout",le="+Inf"} 48230
http_request_duration_seconds_sum{path="/checkout"} 6821.4
http_request_duration_seconds_count{path="/checkout"} 48230
```

A metric is `name{label="value", ...} value`. The labels are what make it queryable.

### The four types

| Type | Behaviour | Examples |
|---|---|---|
| **Counter** | Only goes up (or resets to 0 on restart) | requests, errors, bytes |
| **Gauge** | Goes up and down | memory in use, queue depth, temperature |
| **Histogram** | Bucketed observations; server-side quantiles | request duration, response size |
| **Summary** | Client-computed quantiles | latency (cannot be aggregated across pods) |

> [!IMPORTANT]
> **Prefer histograms over summaries.** A summary's quantiles are computed inside each pod, and **you cannot average percentiles** — the mean of ten pods' p99 is not the fleet p99. A histogram ships raw bucket counts, so `histogram_quantile()` can compute a correct p99 across the whole service. This is not a style preference; averaging percentiles gives you a wrong number.

> [!CAUTION]
> **Label cardinality is the number one way to kill Prometheus.** Each unique label combination is a separate time series stored in memory. `user_id` with a million users, or `path` with unbounded URLs, produces a million series and an OOM.
>
> Never label with: user IDs, request IDs, trace IDs, raw URLs with parameters, timestamps, email addresses.
>
> Label with: method, **route template** (`/orders/:id`, not `/orders/12345`), status code, service, region.

---

## Getting metrics scraped

**The modern way — the Prometheus Operator:**

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install kube-prom prometheus-community/kube-prometheus-stack -n monitoring --create-namespace
```

This one command gives you Prometheus, Alertmanager, Grafana, node-exporter, kube-state-metrics, and a large set of working dashboards and alert rules. It is the right starting point for essentially everyone.

Then declare a scrape target as a Kubernetes object:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: checkout
  namespace: prod
  labels:
    release: kube-prom          # must match the operator's selector
spec:
  selector:
    matchLabels:
      app: checkout             # which SERVICE to scrape
  namespaceSelector:
    matchNames: [prod]
  endpoints:
    - port: http                # the Service's port NAME, not a number
      path: /metrics
      interval: 15s
      scrapeTimeout: 10s
```

> [!TIP]
> **`port` here is the Service's port *name*.** A number will not work. And the `release:` label must match what the operator selects on (`kubectl get prometheus -n monitoring -o yaml | grep -A5 serviceMonitorSelector`). Between these two, "my ServiceMonitor is ignored" is almost always one of them.

**The older annotation way** (still common, no CRDs required):
```yaml
metadata:
  annotations:
    prometheus.io/scrape: "true"
    prometheus.io/port: "8000"
    prometheus.io/path: "/metrics"
```

Verify:
```bash
kubectl port-forward -n monitoring svc/kube-prom-kube-prometheus-prometheus 9090
# then open http://localhost:9090/targets
```

---

## PromQL

### Selecting

```promql
http_requests_total                                     # all series
http_requests_total{service="checkout"}                 # exact match
http_requests_total{status=~"5.."}                      # regex match
http_requests_total{status!~"2.."}                      # negative regex
http_requests_total{service="checkout"}[5m]             # a 5-minute range
```

### `rate()` — the function you use constantly

Counters only increase, so their raw value is meaningless. `rate()` gives per-second change:

```promql
rate(http_requests_total[5m])                           # requests per second
```

> [!IMPORTANT]
> **Always use `rate()` on counters, and always with a range at least 4× your scrape interval.** With a 15s scrape, use `[1m]` minimum, `[5m]` typically. A shorter window can contain too few samples and produce gaps or noise. `rate()` also handles counter resets (a pod restart) correctly — raw subtraction does not.
>
> Use `irate()` only for high-resolution graphs of volatile signals; it uses just the last two samples and is too noisy for alerts.

### Aggregating

```promql
sum(rate(http_requests_total[5m]))                          # total rps
sum by (service) (rate(http_requests_total[5m]))            # rps per service
sum without (pod, instance) (rate(http_requests_total[5m])) # drop noisy labels
avg by (service) (rate(...))
topk(5, sum by (pod) (rate(http_requests_total[5m])))       # the 5 busiest pods
count(up{job="checkout"} == 1)                              # healthy targets
```

### The queries you will write again and again

```promql
# Error rate as a percentage
100 * sum(rate(http_requests_total{status=~"5.."}[5m]))
    / sum(rate(http_requests_total[5m]))

# p99 latency (histogram — correct across pods)
histogram_quantile(0.99,
  sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))

# CPU usage in cores, per pod
sum by (pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))

# Memory as a fraction of the limit — your OOM early warning
container_memory_working_set_bytes{container!=""}
  / container_spec_memory_limit_bytes{container!=""}

# CPU THROTTLING — the hidden latency cause from Lesson 22
rate(container_cpu_cfs_throttled_seconds_total[5m])
  / rate(container_cpu_cfs_periods_total[5m])

# Pods restarting
increase(kube_pod_container_status_restarts_total[15m]) > 0

# Pods not ready
kube_pod_status_ready{condition="true"} == 0

# Deployment has fewer replicas than desired
kube_deployment_status_replicas_available
  < kube_deployment_spec_replicas

# Requests-vs-usage waste — the right-sizing query (Lesson 43)
sum by (namespace) (kube_pod_container_resource_requests{resource="cpu"})
  - sum by (namespace) (rate(container_cpu_usage_seconds_total[5m]))

# PVC nearly full
kubelet_volume_stats_available_bytes / kubelet_volume_stats_capacity_bytes < 0.15
```

> [!TIP]
> **`container!=""` filters out the pod-level `pause` container's metrics**, which otherwise double-count. Nearly every real cAdvisor query needs it. Omitting it is why beginners' CPU graphs look wrong.

---

## Recording rules

Expensive queries evaluated once, stored as a new series:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: checkout-rules
  namespace: prod
  labels: {release: kube-prom}
spec:
  groups:
    - name: checkout.rules
      interval: 30s
      rules:
        - record: service:http_requests:rate5m
          expr: sum by (service) (rate(http_requests_total[5m]))

        - record: service:http_errors:ratio5m
          expr: |
            sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))
              / sum by (service) (rate(http_requests_total[5m]))
```

Dashboards then query `service:http_errors:ratio5m` — instant instead of expensive. The naming convention `level:metric:operation` is worth following.

---

## Alerting

```yaml
    - name: checkout.alerts
      rules:
        - alert: HighErrorRate
          expr: service:http_errors:ratio5m{service="checkout"} > 0.05
          for: 5m                        # must hold for 5 min — kills flapping
          labels:
            severity: critical
            team: payments
          annotations:
            summary: "checkout error rate is {{ $value | humanizePercentage }}"
            description: "5xx rate above 5% for 5 minutes."
            runbook_url: "https://wiki.example.com/runbooks/checkout-errors"

        - alert: PodCrashLooping
          expr: increase(kube_pod_container_status_restarts_total[15m]) > 3
          for: 5m
          labels: {severity: warning}
          annotations:
            summary: "{{ $labels.namespace }}/{{ $labels.pod }} restarting"

        - alert: MemoryNearLimit
          expr: |
            container_memory_working_set_bytes{container!=""}
              / container_spec_memory_limit_bytes{container!=""} > 0.9
          for: 10m
          labels: {severity: warning}
          annotations:
            summary: "{{ $labels.pod }} at {{ $value | humanizePercentage }} of its memory limit"
```

> [!IMPORTANT]
> **`for:` is what separates a usable alert from pager fatigue.** Without it, a single 15-second blip pages someone. With `for: 5m`, the condition must hold continuously — transient spikes are ignored, real problems still fire. Every alert should have a `for:`.

**Alert on symptoms, not causes.** "Error rate above 5%" tells you users are affected. "CPU above 80%" might mean nothing at all. The classic four to start with:

| Alert | Signal |
|---|---|
| Error rate | Users are getting failures |
| Latency (p99) | Users are waiting |
| Saturation | You are about to run out of something |
| Traffic dropped to zero | Something upstream broke |

> [!TIP]
> **Every alert needs a runbook link.** An alert that fires at 3am with no instructions is a puzzle, not a signal. If you cannot write the runbook, the alert is probably not actionable and should not page anyone.

Alertmanager routes and de-duplicates:
```yaml
route:
  group_by: [alertname, namespace]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  receiver: slack
  routes:
    - matchers: [severity="critical"]
      receiver: pagerduty
```

---

## Instrumenting your app

```python
from prometheus_client import Counter, Histogram, Gauge, start_http_server

REQUESTS = Counter(
    "http_requests_total", "Total HTTP requests",
    ["method", "route", "status"],          # BOUNDED labels only
)
LATENCY = Histogram(
    "http_request_duration_seconds", "Request latency",
    ["method", "route"],
    buckets=(.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10),
)
QUEUE_DEPTH = Gauge("worker_queue_depth", "Jobs waiting")

@app.middleware("http")
async def metrics(request, call_next):
    route = request.scope.get("route").path if request.scope.get("route") else "unknown"
    with LATENCY.labels(request.method, route).time():
        resp = await call_next(request)
    REQUESTS.labels(request.method, route, resp.status_code).inc()
    return resp

start_http_server(9090)     # exposes /metrics
```

Note `route` is the **template** (`/orders/{id}`), not the actual path. That is the cardinality rule in code.

Choose histogram buckets around your SLO. If your target is "p99 under 300ms", you need buckets at 0.25 and 0.5 — otherwise `histogram_quantile` interpolates across a huge gap and gives you a meaningless number.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| High-cardinality labels | Prometheus OOMs |
| Raw counter values on a dashboard | Meaningless numbers |
| `rate()` window shorter than 4× scrape interval | Noisy or empty results |
| Summaries instead of histograms | Cannot aggregate percentiles across pods |
| Averaging percentiles | A wrong number, confidently displayed |
| No `for:` on alerts | Pager fatigue from blips |
| Alerting on causes not symptoms | Noise, and real incidents missed |
| Forgetting `container!=""` | Double-counted cAdvisor metrics |
| ServiceMonitor `port` as a number | Silently not scraped |
| No retention/storage planning | Prometheus fills its disk and stops |

---

## Try it yourself

**1. Install the stack.**
```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
helm install kube-prom prometheus-community/kube-prometheus-stack \
  -n monitoring --create-namespace \
  --set grafana.adminPassword=admin \
  --set prometheus.prometheusSpec.retention=6h \
  --wait --timeout 10m
kubectl -n monitoring get pods
```

**2. Open Prometheus.**
```bash
kubectl -n monitoring port-forward svc/kube-prom-kube-prometheus-prometheus 9090
```
Visit `http://localhost:9090`, then **Status → Targets**. Everything green is being scraped.

**3. Run real queries.** In the Graph tab:
```promql
up
sum by (namespace) (kube_pod_status_phase{phase="Running"})
sum by (pod) (rate(container_cpu_usage_seconds_total{container!="",namespace="default"}[5m]))
topk(5, container_memory_working_set_bytes{container!=""})
count(kube_node_info)
```

**4. Deploy an app that exposes metrics.**
```bash
kubectl create deployment metricsdemo --image=nginx:1.25
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: metricsdemo
  labels: {app: metricsdemo}
spec:
  selector: {app: metricsdemo}
  ports: [{name: http, port: 80, targetPort: 80}]
EOF
```

**5. Open Grafana.**
```bash
kubectl -n monitoring port-forward svc/kube-prom-grafana 3000:80
```
`http://localhost:3000`, log in `admin`/`admin`. Explore the pre-built dashboards — *Kubernetes / Compute Resources / Namespace (Pods)* is the one you will use most.

**6. See CPU throttling for yourself.**
```bash
kubectl run throttle --image=polinux/stress --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"throttle","image":"polinux/stress","command":["stress"],"args":["--cpu","4"],"resources":{"requests":{"cpu":"100m"},"limits":{"cpu":"200m"}}}]}}'
```
Wait a couple of minutes, then in Prometheus:
```promql
rate(container_cpu_cfs_throttled_seconds_total{pod="throttle"}[2m])
  / rate(container_cpu_cfs_periods_total{pod="throttle"}[2m])
```
A value near 1.0 means throttled in almost every period. **This is the query that explains mysterious latency** (Lesson [22](../02-intermediate/22-resources.md)).

**7. Clean up.**
```bash
kubectl delete pod throttle
kubectl delete deployment metricsdemo
kubectl delete svc metricsdemo
# helm uninstall kube-prom -n monitoring   # if you want the resources back
```

---

## Recap

| Concept | One line |
|---|---|
| Pull model | Prometheus scrapes `/metrics`; failure to scrape *is* a health signal |
| Counter | Only increases — always wrap in `rate()` |
| Gauge | Up and down; read directly |
| Histogram | Buckets; use `histogram_quantile()` for correct cross-pod percentiles |
| Summary | Client-side quantiles; **cannot** be aggregated |
| Cardinality | Never label with user/request/trace IDs or raw URLs |
| `rate()[5m]` | At least 4× the scrape interval |
| `container!=""` | Filters out `pause` container double-counting |
| Recording rules | Precompute expensive queries |
| `for:` | Required on every alert; kills flapping |
| Alert on | Symptoms (errors, latency), not causes (CPU) |
| Runbook link | Every alert, or do not page |

---

## Check yourself

1. Why must you wrap counters in `rate()`?
2. Why are histograms better than summaries?
3. Your Prometheus pod keeps OOMKilling. What is the most likely cause?
4. Why alert on error rate rather than CPU?

<details>
<summary><strong>Answers</strong></summary>

1. A counter's raw value is a cumulative total since process start — `48213` tells you nothing about current behaviour, and it resets to 0 whenever the pod restarts. `rate()` converts it to a per-second rate over a window and handles resets correctly, which is the number you actually care about.
2. A summary computes quantiles **inside each pod**, and percentiles cannot be averaged — the mean of ten pods' p99 is not the fleet p99, it is a meaningless number. A histogram exports raw bucket counts, so `histogram_quantile()` sums the buckets across all pods first and computes a correct aggregate percentile.
3. **Label cardinality.** Each unique label combination is a separate in-memory time series. A label like `user_id`, `request_id`, or a raw URL path with parameters creates unbounded series growth. Find the culprit with `topk(10, count by (__name__)({__name__=~".+"}))`.
4. Error rate is a **symptom** — it means users are actually affected, so it is always worth waking someone for. High CPU is a **cause** that may have no user impact at all (an efficient service running hot is fine) and may be absent during real incidents (a deadlocked service uses no CPU). Alert on user-visible symptoms; use causes for diagnosis once you are already looking.

</details>

---

[← Previous: Logging](34-logging.md) · [All Lessons](../../index.md) · [Next: Tracing & SLOs →](36-tracing.md)
