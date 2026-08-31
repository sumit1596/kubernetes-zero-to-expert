# Lesson 34 — Observability I: Logs

[← Previous: Kustomize](33-kustomize.md) · [All Lessons](../../index.md) · [Next: Prometheus & Grafana →](35-metrics.md)

---

> **In one sentence:** Write to stdout, let a node agent collect it, and never store logs inside a container that is about to be deleted.

**What you will learn**

- Where container logs actually live
- Why `kubectl logs` disappears
- The node-agent architecture
- Structured logging, and what to put in every line

---

## Where logs go

Your app writes to **stdout/stderr**. The container runtime captures both and writes them to the node:

```
/var/log/pods/<namespace>_<pod>_<uid>/<container>/0.log
```
with a symlink at `/var/log/containers/`. Each line is JSON:

```json
{"log":"listening on :8000\n","stream":"stdout","time":"2026-08-31T09:14:22.31Z"}
```

`kubectl logs` reads that file through the kubelet. Which explains its limits:

| Limit | Consequence |
|---|---|
| Rotated at 10 MB, 5 files kept (defaults) | Old lines are gone |
| Deleted with the pod | `kubectl logs` on a deleted pod returns nothing |
| Only the current + previous container | `--previous` goes back exactly one restart |
| Per-pod | No searching across a service |

> [!IMPORTANT]
> **`kubectl logs` is a debugging convenience, not a logging system.** The moment a pod is deleted — every deploy, every scale-down, every node drain — its logs are gone forever. If you need to investigate yesterday's incident, you need logs shipped **off** the node. That is the entire reason a log pipeline exists.

Useful invocations:
```bash
kubectl logs <pod>
kubectl logs <pod> -c <container>
kubectl logs <pod> -f --tail=100
kubectl logs <pod> --previous                    # the crashed instance
kubectl logs -l app=checkout --tail=50 --prefix  # all pods of a service
kubectl logs <pod> --since=15m
kubectl logs <pod> --timestamps
kubectl logs deployment/checkout --all-containers
```

```bash
# tail many pods at once, with colour
stern checkout                # brew install stern
stern -n prod ".*" --since 5m
```

---

## The architecture

```
  ┌──────────────────── NODE ─────────────────────┐
  │  pod ─stdout─► runtime ─► /var/log/pods/...   │
  │  pod ─stdout─► runtime ─► /var/log/pods/...   │
  │                              │                │
  │                        ┌─────▼──────┐         │
  │                        │ log agent  │  DaemonSet (Lesson 20)
  │                        │ Fluent Bit │  reads via hostPath
  │                        └─────┬──────┘         │
  └──────────────────────────────┼────────────────┘
                                 ▼
                    ┌────────────────────────┐
                    │  Loki / Elasticsearch  │
                    │  CloudWatch / Datadog  │
                    └────────────┬───────────┘
                                 ▼
                            Grafana / Kibana
```

**One DaemonSet, one agent per node**, reading every container's log file, enriching it with Kubernetes metadata, and forwarding it.

| Agent | Notes |
|---|---|
| **Fluent Bit** | Lightweight C, ~20 MB RAM. The default choice today. |
| **Fluentd** | Ruby, more plugins, heavier |
| **Vector** | Rust, very fast, excellent transformation language |
| **Promtail** | Purpose-built for Loki |
| **Filebeat** | The Elastic stack's agent |

A minimal Fluent Bit config:

```yaml
apiVersion: v1
kind: ConfigMap
metadata: {name: fluent-bit-config, namespace: logging}
data:
  fluent-bit.conf: |
    [SERVICE]
        Flush         5
        Log_Level     info
        Parsers_File  parsers.conf

    [INPUT]
        Name              tail
        Path              /var/log/containers/*.log
        Parser            cri
        Tag               kube.*
        Mem_Buf_Limit     10MB
        Skip_Long_Lines   On
        Refresh_Interval  10

    [FILTER]
        Name                kubernetes
        Match               kube.*
        Merge_Log           On          # parse JSON inside the log field
        Keep_Log            Off         # drop the raw line after parsing
        Annotations         Off
        Labels              On

    [OUTPUT]
        Name   loki
        Match  kube.*
        Host   loki.logging.svc.cluster.local
        Port   3100
        Labels job=fluentbit, namespace=$kubernetes['namespace_name'], app=$kubernetes['labels']['app']
```

The `kubernetes` filter is what makes logs searchable — it queries the API server and attaches `namespace_name`, `pod_name`, `container_name`, `labels` and `host` to every line.

> [!WARNING]
> **`Mem_Buf_Limit` matters.** If the backend is unavailable, the agent buffers. Without a limit it consumes node memory until the kubelet evicts it — losing logs exactly when something is going wrong. Set a limit and enable filesystem buffering (`storage.type filesystem`) so overflow spills to disk instead.

---

## Structured logging

Do not do this:
```
2026-08-31 09:14:22 ERROR Payment failed for user 12345 order 98765 after 3 retries
```
Searching it means regex. Aggregating it is impossible.

Do this:
```json
{"ts":"2026-08-31T09:14:22.318Z","level":"error","msg":"payment failed",
 "user_id":"12345","order_id":"98765","retries":3,"duration_ms":1420,
 "trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","service":"checkout"}
```

Now you can query: `level="error" AND service="checkout" AND duration_ms > 1000`.

**Every log line should carry:**

| Field | Why |
|---|---|
| `ts` | RFC3339 with milliseconds |
| `level` | debug/info/warn/error |
| `msg` | A short, **constant** string — not interpolated |
| `service` | Which application |
| `trace_id` | Links this log to a distributed trace (Lesson [36](./36-tracing.md)) |
| `request_id` | Correlates all logs for one request |
| `user_id` / `order_id` | Domain identifiers you will search by |

> [!IMPORTANT]
> **Keep `msg` constant and put the variables in fields.** `"payment failed"` with `order_id: 98765` groups perfectly; `"payment failed for order 98765"` produces a unique message per order and destroys aggregation. This one habit is the difference between a searchable log store and an expensive text dump.

Add Kubernetes context via the downward API (Lesson [8](../01-beginner/08-pods.md)):
```yaml
env:
  - name: POD_NAME
    valueFrom: {fieldRef: {fieldPath: metadata.name}}
  - name: NODE_NAME
    valueFrom: {fieldRef: {fieldPath: spec.nodeName}}
```

---

## Never log secrets

> [!CAUTION]
> **Logs are the most common source of credential leaks.** They are widely readable, retained for months, replicated to third-party services, and rarely audited.
>
> Never log: passwords, tokens, API keys, full request headers (`Authorization`!), full request bodies, credit card numbers, or anything that identifies a person unnecessarily.
>
> Concrete dangers: a framework's default exception handler that dumps the environment; `logger.debug(request)`; an ORM logging a full connection string. Add a redaction filter at the logging library level, and scan a sample of production logs for secret-shaped strings as a routine check.

Redact in the agent as a backstop:
```
[FILTER]
    Name    modify
    Match   kube.*
    Remove  password
    Remove  authorization
```

---

## Cost control

Logs are usually the most expensive part of an observability bill.

| Technique | Effect |
|---|---|
| Set the level to `info` in production | Removes 80–95% of volume |
| Sample high-volume routes | Keep 1 in N access logs |
| Drop health-check logs | `/healthz` at 1 req/s per pod is enormous and useless |
| Short retention for `debug`/`info`, long for `error` | Tiered cost |
| Do not log request bodies | Volume plus security risk |
| Store metrics as metrics, not as logs | Counting log lines is the expensive way to get a counter |

Drop probe noise in the agent:
```
[FILTER]
    Name    grep
    Match   kube.*
    Exclude log /healthz|/ready|/ping
```

> [!TIP]
> **The single biggest log-cost win is dropping health-check access logs.** Every pod is probed every 5 seconds by liveness *and* readiness. 500 pods × 2 probes ÷ 5s = **200 lines per second**, forever, containing no information. Either exclude the probe paths in your app's access logger or filter them in the agent.

---

## Loki vs Elasticsearch

| | Loki | Elasticsearch |
|---|---|---|
| Indexes | Labels only | Full text |
| Storage cost | Low (object storage) | High |
| Query speed | Fast on labels, slower on content | Fast on anything |
| Query language | LogQL (like PromQL) | Lucene / ES DSL |
| Operational burden | Low | High |
| Best for | Kubernetes, label-driven search | Full-text analytics |

LogQL, which reads like PromQL and is a good reason to pick Loki if you already run Prometheus:
```logql
{namespace="prod", app="checkout"} |= "error"
{namespace="prod"} | json | level="error" | duration_ms > 1000
sum(rate({namespace="prod"} |= "error" [5m])) by (app)
```

> [!CAUTION]
> **Label cardinality kills Loki.** Never use a label whose value is unbounded — `user_id`, `request_id`, `trace_id`, `pod_ip`. Each unique label combination creates a separate stream, and millions of streams make Loki unusable. Keep labels to `namespace`, `app`, `container`, `level`, `node`. Put the high-cardinality identifiers **in the log line**, where `| json | user_id="123"` filters them at query time.

---

## Two anti-patterns

**1. Logging to a file inside the container.** The file lives in the ephemeral writable layer (Lesson [17](../02-intermediate/17-volumes.md)), nothing collects it, and it vanishes on restart. Write to stdout.

**2. A sidecar per pod that just forwards logs.** One extra container per pod, multiplied across the fleet, doing what one DaemonSet does for the whole node. Use a sidecar only when the application genuinely cannot write to stdout (a legacy app writing to a fixed file path) — and then have the sidecar `tail -F` the file to stdout, so the node agent still does the shipping.

The reference repo is in exactly this legacy situation: services inherited from VM deployments write to files, so pods mount a node directory and write there:

```yaml
volumeMounts:
  - name: varlog
    mountPath: /var/log/app/<service>
    subPathExpr: $(KUBERNETES_NAMESPACE)/$(KUBERNETES_POD_NAME)
volumes:
  - name: varlog
    hostPath:
      path: /var/log/app/<service>
      type: DirectoryOrCreate
```

with a node-level `td-agent`/Fluentd collecting from those paths. It works, and the `subPathExpr` trick giving each pod its own directory is neat. But it costs: `hostPath` is blocked by `restricted` Pod Security (Lesson [31](./31-pod-security.md)), logs are not captured by `kubectl logs`, and disk usage on the node is unmanaged. **The migration target is stdout** — it removes the volume, the hostPath, and the Pod Security exception all at once.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Logging to a file in the container | Logs lost on every restart |
| Unstructured text | Unsearchable, unaggregatable |
| Interpolating variables into `msg` | Destroys grouping |
| Logging secrets | Credential leak in a widely-readable store |
| `debug` level in production | Enormous cost, real noise |
| Not dropping health-check logs | Hundreds of useless lines per second |
| High-cardinality Loki labels | Loki becomes unusable |
| No `Mem_Buf_Limit` | The agent OOMs when the backend is down |
| Relying on `kubectl logs` for history | Nothing survives a deploy |

---

## Try it yourself

**1. See where logs actually live.**
```bash
kubectl run logger --image=busybox --restart=Never -- \
  sh -c 'i=0; while true; do echo "{\"ts\":\"$(date -Iseconds)\",\"level\":\"info\",\"msg\":\"tick\",\"n\":$i}"; i=$((i+1)); sleep 2; done'
sleep 8
kubectl logs logger --tail=3
kubectl logs logger --timestamps --tail=2
```

**2. Prove logs die with the pod.**
```bash
kubectl delete pod logger
kubectl logs logger
```
Expected: `Error from server (NotFound)`. **Every deploy does this to every pod.**

**3. `--previous` for a crash.**
```bash
kubectl run crasher --image=busybox --restart=Always -- \
  sh -c 'echo "starting"; echo "FATAL: bad config" >&2; exit 1'
sleep 25
kubectl logs crasher
echo "--- previous ---"
kubectl logs crasher --previous
kubectl delete pod crasher
```
The current container is empty; `--previous` has the actual error.

**4. Multi-pod logs with labels.**
```bash
kubectl create deployment noisy --image=busybox --replicas=3 -- \
  sh -c 'while true; do echo "$(hostname) working"; sleep 3; done'
sleep 15
kubectl logs -l app=noisy --prefix --tail=2
```
`--prefix` shows which pod produced each line — essential for a multi-replica service.

**5. Feel the health-check volume problem.**
```bash
kubectl create deployment probed --image=nginx:1.25 --replicas=3
kubectl patch deployment probed -p '{"spec":{"template":{"spec":{"containers":[{"name":"nginx","readinessProbe":{"httpGet":{"path":"/","port":80},"periodSeconds":2},"livenessProbe":{"httpGet":{"path":"/","port":80},"periodSeconds":2}}]}}}}'
sleep 30
kubectl logs -l app=probed --tail=20 | grep -c "kube-probe"
```
Count the probe lines from 30 seconds of 3 pods, then multiply by your real pod count and by a month.

**6. Clean up.**
```bash
kubectl delete deployment noisy probed
```

---

## Recap

| Concept | One line |
|---|---|
| Write to | **stdout/stderr**, always |
| Stored at | `/var/log/pods/...` on the node, rotated at 10 MB |
| `kubectl logs` | A convenience; logs die with the pod |
| `--previous` | The crashed container's output |
| Architecture | One DaemonSet agent per node → a log store |
| Agents | Fluent Bit (default), Vector, Promtail, Fluentd |
| Structured | JSON with `ts`, `level`, `msg`, `service`, `trace_id` |
| Constant `msg` | Variables go in fields, not in the message |
| Never log | Secrets, tokens, auth headers, full bodies |
| Biggest cost win | Drop health-check access logs |
| Loki labels | Low cardinality only — never `user_id` or `trace_id` |

---

## Check yourself

1. Why can you not read the logs of a pod deleted yesterday?
2. Why write to stdout instead of a file?
3. Why is `"payment failed for order 98765"` worse than `"payment failed"` with `order_id: 98765`?
4. Why must Loki labels be low-cardinality?

<details>
<summary><strong>Answers</strong></summary>

1. `kubectl logs` reads the log file on the node, and the kubelet deletes it when the pod object is removed. Deploys, scale-downs and evictions all delete pods constantly. Only logs that were **shipped off the node** by an agent survive — that is the whole reason for a log pipeline.
2. The container's writable layer is destroyed on every restart (Lesson [17](../02-intermediate/17-volumes.md)), so a file inside it disappears along with the evidence. stdout is captured by the container runtime, written to a known node path, and collected by the node agent automatically — no volumes, no `hostPath`, no Pod Security exception.
3. The interpolated version creates a **unique message string per order**, so log tools cannot group occurrences, count them, or alert on a rate. With a constant message and structured fields you get "payment failed: 412 occurrences in the last hour" plus the ability to filter to one order.
4. Loki indexes **labels**, and every unique label combination creates a separate stream with its own index entries and chunk files. A label like `user_id` produces millions of streams, exploding the index and making queries slow or impossible. Keep labels to a small bounded set and put identifiers in the log body, filtered at query time with `| json | user_id="..."`.

</details>

---

[← Previous: Kustomize](33-kustomize.md) · [All Lessons](../../index.md) · [Next: Prometheus & Grafana →](35-metrics.md)
