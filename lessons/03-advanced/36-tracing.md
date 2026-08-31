# Lesson 36 — Observability III: Tracing & SLOs

[← Previous: Prometheus & Grafana](35-metrics.md) · [All Lessons](../../index.md) · [Next: Troubleshooting →](37-troubleshooting.md)

---

> **In one sentence:** Metrics tell you *something* is slow, logs tell you what one service said, and traces tell you exactly **which** of your twelve services caused it.

**What you will learn**

- Traces, spans and context propagation
- OpenTelemetry in practice
- Sampling strategies
- SLIs, SLOs and error budgets

---

## The three pillars, honestly

| Signal | Answers | Cost | Cardinality |
|---|---|---|---|
| **Metrics** | "Is something wrong? How much?" | Low | Must be low |
| **Logs** | "What did this service say?" | High | Any |
| **Traces** | "Where did the time go, across services?" | Medium | Any |

They are complementary, and the real power is **linking them**: an alert fires on a metric → you jump to an exemplar trace → you jump to the logs for that trace's span. Modern Grafana does all three from one click if you propagate `trace_id`.

---

## Traces and spans

A **trace** is one request's whole journey. A **span** is one operation within it.

```
Trace 4bf92f3577b34da6a3ce929d0e0e4736                       total 847ms
│
├─ [span] api-gateway  POST /checkout                        847ms
│   ├─ [span] auth-service  ValidateToken                     12ms
│   ├─ [span] checkout-service  ProcessOrder                 812ms
│   │   ├─ [span] inventory-service  CheckStock               45ms
│   │   ├─ [span] postgres  SELECT items                       8ms
│   │   ├─ [span] payment-service  Charge                    701ms  ← THE PROBLEM
│   │   │   └─ [span] stripe-api  POST /charges              698ms
│   │   └─ [span] postgres  INSERT order                      11ms
│   └─ [span] notification-service  SendEmail                 18ms
```

You can see at a glance that 698 of 847 milliseconds were spent waiting for Stripe. No amount of per-service metrics would have told you that as directly.

Each span carries:
```json
{
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id":  "00f067aa0ba902b7",
  "parent_span_id": "a3ce929d0e0e4736",
  "name": "payment-service Charge",
  "start_time": "2026-08-31T09:14:22.318Z",
  "duration_ms": 701,
  "attributes": {
    "http.method": "POST",
    "http.status_code": 200,
    "order.id": "98765",
    "payment.provider": "stripe"
  },
  "status": {"code": "OK"}
}
```

---

## Context propagation — the part that actually matters

Tracing works only if every service passes the trace context onward. The W3C standard header:

```
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             │  │                                │                │
             │  trace-id (16 bytes)              parent-span-id   flags (01 = sampled)
             version
```

**Every service must:** read `traceparent` from the incoming request, create a child span, and send `traceparent` on every outgoing call.

> [!IMPORTANT]
> **One service that drops the header breaks the trace into two disconnected pieces.** Auto-instrumentation handles this for standard HTTP/gRPC clients, but it commonly breaks at: message queues (SQS, Kafka — you must put the context in message attributes), background jobs, custom thread pools, and any hand-rolled HTTP client. When a trace looks truncated, that is what to look for.

---

## OpenTelemetry

The vendor-neutral standard: one SDK and one wire protocol (OTLP), any backend.

```
  your app (OTel SDK)
        │ OTLP
        ▼
  OTel Collector  ──► Jaeger / Tempo / Datadog / Honeycomb
   (DaemonSet or        (traces)
    Deployment)    ──► Prometheus  (metrics)
                   ──► Loki        (logs)
```

**Auto-instrumentation** covers most of it with zero code changes:

```bash
# Python
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install
OTEL_SERVICE_NAME=checkout \
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4317 \
  opentelemetry-instrument python -m myapp
```

```bash
# Java — just add the agent
java -javaagent:opentelemetry-javaagent.jar -jar app.jar
```

Or, better in Kubernetes, let the **OpenTelemetry Operator** inject it:

```yaml
apiVersion: opentelemetry.io/v1alpha1
kind: Instrumentation
metadata: {name: default}
spec:
  exporter:
    endpoint: http://otel-collector.observability:4317
  propagators: [tracecontext, baggage]
  sampler:
    type: parentbased_traceidratio
    argument: "0.1"                 # sample 10%
```
```yaml
# then on the Deployment:
metadata:
  annotations:
    instrumentation.opentelemetry.io/inject-python: "true"
```

An init container adds the agent. **No application changes at all.**

**Manual spans** where the automatic ones are not enough:

```python
from opentelemetry import trace
tracer = trace.get_tracer(__name__)

def process_order(order_id):
    with tracer.start_as_current_span("process_order") as span:
        span.set_attribute("order.id", order_id)
        span.set_attribute("order.item_count", len(items))
        try:
            result = charge(order_id)
            span.set_attribute("payment.provider", result.provider)
            return result
        except PaymentError as e:
            span.record_exception(e)
            span.set_status(trace.Status(trace.StatusCode.ERROR, str(e)))
            raise
```

---

## Sampling

Tracing every request at scale is expensive and mostly redundant — a million identical successful traces teach you nothing.

| Strategy | How | Trade-off |
|---|---|---|
| **Head-based** | Decide at the first service, propagate the decision | Cheap; you may miss the slow requests |
| **Tail-based** | Buffer the whole trace, decide after it completes | Keeps every error and slow trace; needs a stateful collector |
| **Rate-limiting** | N traces per second per service | Predictable cost |

**Tail-based sampling is what you want**, because it lets you keep 100% of errors and slow requests while dropping most of the boring ones:

```yaml
# OTel Collector
processors:
  tail_sampling:
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: {status_codes: [ERROR]}      # keep ALL errors
      - name: slow
        type: latency
        latency: {threshold_ms: 1000}             # keep ALL slow requests
      - name: baseline
        type: probabilistic
        probabilistic: {sampling_percentage: 1}   # 1% of everything else
```

> [!TIP]
> **Head-based sampling at 1% will hide your worst outages.** Errors are rare by definition; sampling them at 1% means you have almost no traces of the thing you most need to investigate. If you can only do head-based, at least raise the rate when errors spike — but tail-based is worth the extra collector complexity.

---

## Linking traces to logs and metrics

This is where the value compounds.

**Logs → traces.** Put `trace_id` in every log line (Lesson [34](./34-logging.md)):
```python
from opentelemetry import trace
span = trace.get_current_span()
ctx = span.get_span_context()
logger.info("payment failed", extra={
    "trace_id": format(ctx.trace_id, "032x"),
    "span_id":  format(ctx.span_id, "016x"),
})
```
Now Grafana can jump from a log line to the full trace.

**Metrics → traces (exemplars).** Prometheus can attach a sample `trace_id` to a histogram bucket. Click the slow bucket on a latency graph and land on an actual slow trace. This is the single best debugging workflow in modern observability.

---

## SLIs, SLOs and error budgets

Traces and metrics are inputs. **SLOs turn them into decisions.**

| Term | Meaning |
|---|---|
| **SLI** | *Service Level Indicator* — a measurement. "Fraction of requests served in under 300ms." |
| **SLO** | *Objective* — your target. "99.9% of requests under 300ms over 30 days." |
| **SLA** | *Agreement* — a contract with money attached. Always looser than your SLO. |
| **Error budget** | `100% − SLO`. At 99.9%, you may fail 0.1% of requests. |

**Error budget is the powerful idea.** 99.9% over 30 days = **43 minutes** of allowed downtime.

- Budget remaining → ship features, take risks, deploy on Friday.
- Budget exhausted → freeze features, spend the sprint on reliability.

It replaces the endless "how much reliability is enough?" argument with a number both engineering and product agreed to in advance.

**Defining an SLI in PromQL:**
```promql
# availability: fraction of non-5xx requests
sum(rate(http_requests_total{status!~"5.."}[30d]))
  / sum(rate(http_requests_total[30d]))

# latency: fraction served under 300ms
sum(rate(http_request_duration_seconds_bucket{le="0.3"}[30d]))
  / sum(rate(http_request_duration_seconds_count[30d]))
```

**Burn-rate alerting** — page on how fast you are consuming budget, not on raw error rate:

```yaml
- alert: ErrorBudgetBurnFast
  # 14.4x burn rate over 1h = the whole 30-day budget gone in ~2 days
  expr: |
    (1 - (sum(rate(http_requests_total{status!~"5.."}[1h]))
        / sum(rate(http_requests_total[1h])))) > (14.4 * 0.001)
  for: 2m
  labels: {severity: critical}

- alert: ErrorBudgetBurnSlow
  # 6x over 6h — real, but not an emergency
  expr: |
    (1 - (sum(rate(http_requests_total{status!~"5.."}[6h]))
        / sum(rate(http_requests_total[6h])))) > (6 * 0.001)
  for: 15m
  labels: {severity: warning}
```

> [!IMPORTANT]
> **Multi-window burn-rate alerting is the single biggest improvement most teams can make to their alerting.** A static "error rate > 1%" threshold either pages constantly on small blips or misses a slow steady leak that quietly eats your whole budget. Burn rate asks the right question: *at this pace, when do we run out?* — and pages proportionally to urgency.

**Choosing an SLO:**

| Target | Downtime / 30 days | Reasonable for |
|---|---|---|
| 99% | 7h 12m | Internal tools |
| 99.9% | 43m | Most production services |
| 99.95% | 21m | Important services |
| 99.99% | 4m | Critical infrastructure |
| 99.999% | 26s | Rarely worth the cost |

> [!TIP]
> **Do not aim for 100%.** Each extra nine costs roughly ten times more and delivers diminishing user-visible benefit. Users cannot distinguish 99.9% from 99.99% when their mobile network is 99% reliable. Pick a target that reflects real user impact, then defend the budget.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Not propagating `traceparent` | Traces break into disconnected fragments |
| Dropping context at queue boundaries | Async work is invisible |
| 1% head-based sampling | No traces of the errors you need |
| No `trace_id` in logs | Cannot correlate the two |
| High-cardinality span attributes | Backend cost explosion |
| Tracing everything at full rate | Enormous bill |
| SLOs with no error budget policy | A number nobody acts on |
| Static threshold alerts | Noise, or missed slow burns |
| Aiming for 100% | Infinite cost, no feature velocity |

---

## Try it yourself

**1. Run Jaeger all-in-one.**
```bash
kubectl create namespace tracing
kubectl -n tracing create deployment jaeger --image=jaegertracing/all-in-one:1.57
kubectl -n tracing expose deployment jaeger --port=16686 --name=jaeger-ui
kubectl -n tracing expose deployment jaeger --port=4317 --name=jaeger-otlp
kubectl -n tracing set env deployment/jaeger COLLECTOR_OTLP_ENABLED=true
kubectl -n tracing rollout status deployment/jaeger
kubectl -n tracing port-forward svc/jaeger-ui 16686
```
Open `http://localhost:16686`.

**2. Send a trace by hand** so you can see the data model.
```bash
kubectl -n tracing run tracegen --rm -it --restart=Never \
  --image=ghcr.io/open-telemetry/opentelemetry-collector-contrib/telemetrygen:latest -- \
  traces --otlp-insecure --otlp-endpoint jaeger-otlp:4317 --traces 20 --service demo-service
```
Refresh Jaeger, select `demo-service`, and click a trace. Explore the span tree, the attributes, and the timeline.

**3. Look at a real trace's structure.** In the Jaeger UI, open a trace and note: the trace ID, the parent/child relationships, each span's duration, and the attributes. That structure is what your instrumentation produces.

**4. Write an SLO query.** If you installed Prometheus in Lesson 35:
```promql
# what fraction of scrapes succeeded over the last day? (a proxy SLI)
avg_over_time(up{job="kubelet"}[1d])

# how much "budget" is left against a 99.9% target?
1 - ((1 - avg_over_time(up{job="kubelet"}[1d])) / 0.001)
```

**5. Clean up.**
```bash
kubectl delete namespace tracing
```

---

## Recap

| Concept | One line |
|---|---|
| Trace | One request's full journey across services |
| Span | One operation within a trace |
| `traceparent` | The W3C header that links them — must be propagated everywhere |
| OpenTelemetry | The vendor-neutral standard; OTLP is the wire protocol |
| Auto-instrumentation | Covers most frameworks with no code changes |
| OTel Operator | Injects the agent via a pod annotation |
| Head sampling | Cheap; hides errors |
| Tail sampling | Keeps all errors and slow traces; needs a stateful collector |
| Exemplars | Click a slow metric bucket, land on a real trace |
| SLI / SLO / SLA | Measurement / target / contract |
| Error budget | `100% − SLO`; the currency of the reliability conversation |
| Burn-rate alerts | Page on how fast you are spending budget |

---

## Check yourself

1. Why does a trace sometimes appear truncated?
2. Why is tail-based sampling better than head-based?
3. What does a 99.9% SLO allow you over 30 days?
4. Why alert on burn rate rather than a fixed error-rate threshold?

<details>
<summary><strong>Answers</strong></summary>

1. A service in the chain **did not propagate the `traceparent` header**, so downstream services started a brand-new trace instead of continuing yours. Usual culprits: message queues (the context must be copied into message attributes), background job runners, custom thread pools, and hand-rolled HTTP clients that auto-instrumentation does not hook.
2. Head-based sampling decides at the first service, before it knows whether the request will fail or be slow — so at 1% you keep 1% of your errors, which is exactly the wrong 99% to throw away. Tail-based buffers the complete trace and then decides, letting you keep **100% of errors and slow requests** plus a small sample of normal traffic.
3. An **error budget of 0.1%**, which over 30 days is about **43 minutes** of unavailability. That is a resource to spend deliberately — on risky deploys, migrations, and experiments — not a failure to avoid at all costs.
4. A fixed threshold cannot tell the difference between a 30-second blip and a sustained leak: set it low and you page constantly; set it high and a slow burn silently consumes your whole quarter's budget. Burn rate measures *how fast you are consuming the budget*, so a fast burn pages immediately and a slow burn opens a ticket — urgency proportional to actual risk.

</details>

---

[← Previous: Prometheus & Grafana](35-metrics.md) · [All Lessons](../../index.md) · [Next: Troubleshooting →](37-troubleshooting.md)
