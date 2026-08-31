# Lesson 26 — Horizontal Pod Autoscaling

[← Previous: Scheduling](../02-intermediate/25-scheduling.md) · [All Lessons](../../index.md) · [Next: VPA, Cluster Autoscaler, Karpenter & KEDA →](27-autoscaling-more.md)

---

> **In one sentence:** An HPA watches a metric, divides current by target, and adjusts your replica count to close the gap.

**What you will learn**

- The HPA formula, exactly
- metrics-server and why HPA shows `<unknown>`
- Multiple metrics, custom metrics, external metrics
- Scaling behaviour and how to stop flapping

> **Play with it:** [Interactive HPA simulator →](../../interactive/hpa.html)

---

## The formula

Everything an HPA does comes from one line:

```
desiredReplicas = ceil( currentReplicas × ( currentMetricValue / desiredMetricValue ) )
```

**Worked example.** 4 replicas, average CPU 80%, target 50%:

```
desired = ceil( 4 × (80 / 50) ) = ceil(6.4) = 7 replicas
```

After scaling to 7, the same total load spread over 7 pods gives roughly `4 × 80 / 7 ≈ 46%` — just under target. Stable.

**Scaling down.** 7 replicas, CPU drops to 20%, target 50%:

```
desired = ceil( 7 × (20 / 50) ) = ceil(2.8) = 3 replicas
```

> [!IMPORTANT]
> **CPU percentage is relative to the `requests`, not to the node.** `averageUtilization: 50` with `requests.cpu: 200m` means "scale when average usage reaches 100m per pod." Change the request and every HPA threshold silently changes meaning. This catches people constantly — Lesson 22 and this lesson are coupled.

**The tolerance:** the HPA ignores ratios within **10%** of 1.0 (configurable cluster-wide). At target 50%, nothing happens between 45% and 55%. This is a deliberate anti-flapping measure.

---

## metrics-server — required

The HPA reads from the **metrics API**, which does not exist unless something serves it.

```bash
kubectl top pod
```
```
error: Metrics API not available
```

Install it:
```bash
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# on kind/minikube, self-signed kubelet certs need this:
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

kubectl wait -n kube-system --for=condition=available deployment/metrics-server --timeout=120s
kubectl top nodes
```

> [!WARNING]
> **`TARGETS: <unknown>/50%` is the most common HPA problem.** Causes, in order of likelihood:
> 1. **metrics-server is not installed** or is not Ready
> 2. **The pods have no `resources.requests.cpu`** — a percentage of nothing is undefined
> 3. metrics-server cannot scrape the kubelets (TLS or firewall)
>
> Check number 2 first. An HPA on CPU percentage **requires** a CPU request on every container in the pod. Without it the HPA is permanently blind.

---

## The HPA manifest

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: checkout
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkout

  minReplicas: 3
  maxReplicas: 20

  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization           # a % of requests
          averageUtilization: 70
    - type: Resource
      resource:
        name: memory
        target:
          type: Utilization
          averageUtilization: 80

  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0   # react to load immediately
      policies:
        - type: Percent
          value: 100                  # may double
          periodSeconds: 15
        - type: Pods
          value: 4                    # or add 4 pods
          periodSeconds: 15
      selectPolicy: Max               # whichever allows MORE

    scaleDown:
      stabilizationWindowSeconds: 300 # wait 5 min of low load before shrinking
      policies:
        - type: Percent
          value: 50                   # remove at most half
          periodSeconds: 60
```

```bash
kubectl get hpa checkout
```
```
NAME       REFERENCE             TARGETS                MINPODS   MAXPODS   REPLICAS
checkout   Deployment/checkout   45%/70%, 62%/80%       3         20        5
```

### Multiple metrics

With several metrics, the HPA computes a desired count for **each** and takes the **highest**. Any metric can scale you up; **all** must be low to scale you down.

> [!IMPORTANT]
> **Memory is a poor autoscaling signal for most applications.** Adding replicas does not reduce memory per pod for a JVM with a fixed heap, a Go service with a large cache, or anything that allocates on startup. You scale up, memory stays at 80%, you scale up again — until you hit `maxReplicas`. Worse, memory rarely falls, so you never scale back down.
>
> Use memory as a *ceiling alarm* if at all. Scale on CPU, request rate, or queue depth — signals that genuinely divide when you add replicas.

---

## `behavior` — stopping the flapping

Before `behavior` (Kubernetes 1.18), HPAs oscillated badly. Now you control each direction independently.

**`stabilizationWindowSeconds`** — look back over this window and use the most conservative recommendation.

- `scaleUp: 0` — react immediately. Being slow to scale up costs you availability.
- `scaleDown: 300` — require 5 minutes of sustained low load. Being quick to scale down costs you a thundering-herd cold start on the next spike.

**Policies** cap the rate of change:

| Policy | Meaning |
|---|---|
| `type: Percent, value: 100` | May change by 100% of current (double / halve) |
| `type: Pods, value: 4` | May change by 4 pods |
| `selectPolicy: Max` | Use whichever policy permits the bigger change |
| `selectPolicy: Min` | Use the more conservative |
| `selectPolicy: Disabled` | Never scale in this direction |

**Never scale down automatically:**
```yaml
behavior:
  scaleDown:
    selectPolicy: Disabled
```

> [!TIP]
> **The asymmetric default is correct: fast up, slow down.** Under-provisioning causes user-visible errors *now*; over-provisioning costs a little money for a few minutes. Always make `scaleUp` aggressive and `scaleDown` patient.

---

## Custom and external metrics

CPU is a proxy. Real load is usually requests per second or queue depth.

**Custom metrics** (about a Kubernetes object, served by an adapter such as `prometheus-adapter`):

```yaml
metrics:
  - type: Pods                          # a per-pod metric, averaged
    pods:
      metric:
        name: http_requests_per_second
      target:
        type: AverageValue
        averageValue: "100"             # 100 rps per pod

  - type: Object                        # a metric about ONE object
    object:
      metric:
        name: nginx_ingress_controller_requests_rate
      describedObject:
        apiVersion: networking.k8s.io/v1
        kind: Ingress
        name: ingress-checkout
      target:
        type: AverageValue
        averageValue: "500"
```

**External metrics** (from outside the cluster — SQS depth, Kafka lag, a cloud metric):

```yaml
metrics:
  - type: External
    external:
      metric:
        name: sqs_queue_length
        selector:
          matchLabels:
            queue: orders
      target:
        type: AverageValue
        averageValue: "30"              # 30 messages per pod
```

> [!TIP]
> **Request rate is usually the better scaling signal than CPU.** CPU is a lagging, noisy proxy — it rises *after* latency has already degraded, and it is polluted by GC, neighbours and throttling. Requests per second is what actually drives your capacity need, and it rises the instant load arrives.
>
> The reference repo does exactly this: alongside CPU and memory, services that declare `request_rate` get an `Object` metric on their Ingress:
> ```yaml
> - type: Object
>   object:
>     metric: {name: nginx_ingress_controller_requests_rate}
>     describedObject:
>       apiVersion: networking.k8s.io/v1
>       kind: Ingress
>       name: ingress-checkout
>     target:
>       type: AverageValue
>       averageValue: "200"
> ```
> Scaling on the metric that *causes* load rather than the one that *results* from it is a genuine maturity step.

---

## HPA and `replicas` fight

> [!CAUTION]
> **Never keep `replicas` in a Deployment that an HPA manages.** The HPA sets `replicas`; your GitOps tool sets it back; they oscillate forever, and pods churn continuously.
>
> **Fix:** omit `spec.replicas` entirely from the committed manifest. Kubernetes preserves the current value on update when the field is absent.
> - **Argo CD:** add `spec.replicas` to `ignoreDifferences`.
> - **Helm:** `{{- if not .Values.autoscaling.enabled }}replicas: {{ .Values.replicaCount }}{{- end }}`.

Note this trade-off in the reference repo: production Deployments are rendered with `replicas: <hpa max_rep>` and the HPA is applied separately. Setting the initial replicas to the HPA *maximum* is a deliberate choice — a re-apply cannot cause a capacity dip, and the HPA scales down from there. It works, but it means every deploy briefly runs at maximum cost, and it re-introduces the fight on every apply. Omitting `replicas` is cleaner.

---

## Debugging

```bash
kubectl get hpa checkout
kubectl describe hpa checkout                    # conditions + events + reasoning
kubectl top pod -l app=checkout
kubectl get --raw "/apis/metrics.k8s.io/v1beta1/namespaces/default/pods" | head -c 400
kubectl get --raw "/apis/custom.metrics.k8s.io/v1beta1" | head -c 400
```

`describe` output is unusually good — it explains its own decisions:
```
Conditions:
  Type            Status  Reason              Message
  AbleToScale     True    ReadyForNewScale    recommended size matches current size
  ScalingActive   True    ValidMetricFound    the HPA was able to compute the replica count
  ScalingLimited  True    TooManyReplicas     the desired count is more than the maximum
```

| Symptom | Cause |
|---|---|
| `TARGETS: <unknown>` | No metrics-server, or no CPU request on the pods |
| `FailedGetResourceMetric` | metrics-server cannot scrape the kubelets |
| Not scaling up | Already at `maxReplicas`, or within the 10% tolerance |
| Not scaling down | `stabilizationWindowSeconds`, or another metric is still high |
| Flapping | Stabilization windows too short; add `behavior` |
| Scales but pods stay `Pending` | No node capacity — you need a cluster autoscaler (Lesson [27](./27-autoscaling-more.md)) |
| Replica count oscillates every sync | HPA fighting a GitOps-managed `replicas` field |

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| No CPU request | HPA cannot compute utilisation; `<unknown>` forever |
| Scaling on memory | Never scales back down; hits max and stays |
| `minReplicas: 1` on a public service | Cold start on every traffic arrival; no HA |
| `replicas` in Git with an HPA | Constant fight and pod churn |
| Target too high (90%) | You scale only after you are already degraded |
| Target too low (20%) | Massive over-provisioning |
| No `behavior` block | Flapping on spiky traffic |
| Forgetting cluster autoscaling | HPA creates pods that cannot be scheduled |
| HPA and VPA on the same metric | They fight (Lesson [27](./27-autoscaling-more.md)) |

---

## Try it yourself

**1. Install metrics-server.**
```bash
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
kubectl wait -n kube-system --for=condition=available deployment/metrics-server --timeout=180s
kubectl top nodes
```

**2. Deploy something CPU-bound WITH requests.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: Deployment
metadata: {name: php-apache}
spec:
  replicas: 1
  selector: {matchLabels: {run: php-apache}}
  template:
    metadata: {labels: {run: php-apache}}
    spec:
      containers:
        - name: php-apache
          image: registry.k8s.io/hpa-example
          ports: [{containerPort: 80}]
          resources:
            requests: {cpu: 200m}      # REQUIRED for HPA on utilisation
            limits:   {cpu: 500m}
---
apiVersion: v1
kind: Service
metadata: {name: php-apache}
spec:
  selector: {run: php-apache}
  ports: [{port: 80}]
EOF
kubectl wait --for=condition=available deployment/php-apache --timeout=120s
```

**3. Create the HPA.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: {name: php-apache}
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: php-apache}
  minReplicas: 1
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: {type: Utilization, averageUtilization: 50}
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0
      policies: [{type: Percent, value: 100, periodSeconds: 15}]
    scaleDown:
      stabilizationWindowSeconds: 60
      policies: [{type: Percent, value: 50, periodSeconds: 30}]
EOF

sleep 45
kubectl get hpa php-apache
```
Expected: `TARGETS  0%/50%`. If it says `<unknown>`, wait another minute for metrics-server.

**4. Generate load and watch it scale.**
```bash
# terminal 1
kubectl get hpa php-apache --watch

# terminal 2
kubectl run load --rm -it --image=busybox --restart=Never -- \
  sh -c "while true; do wget -q -O- http://php-apache; done"
```
Within a minute or two the target climbs past 50% and `REPLICAS` rises. Watch the numbers — you can verify the formula by hand.

**5. Stop the load and watch the asymmetry.**
`Ctrl+C` terminal 2, then keep watching terminal 1. Scale-up took seconds; scale-down waits out the 60-second stabilization window before shrinking, and then only by 50% at a time. **Fast up, slow down**, exactly as configured.

**6. Prove the requests dependency.**
```bash
kubectl patch deployment php-apache --type=json \
  -p='[{"op":"remove","path":"/spec/template/spec/containers/0/resources/requests"}]'
sleep 60
kubectl get hpa php-apache
```
Expected: `TARGETS  <unknown>/50%`. **No request, no utilisation, no autoscaling.**

**7. Clean up.**
```bash
kubectl delete hpa php-apache
kubectl delete deployment php-apache
kubectl delete svc php-apache
```

---

## Recap

| Concept | One line |
|---|---|
| Formula | `ceil(current × (currentMetric / targetMetric))` |
| Utilisation | A percentage of **requests**, not of the node |
| metrics-server | Required; without it, `<unknown>` |
| CPU request | Required for utilisation-based HPA |
| Tolerance | ±10% — no action inside that band |
| Multiple metrics | Highest desired count wins |
| Memory scaling | Usually a bad idea — it does not divide across replicas |
| `behavior` | Fast scale-up, slow scale-down |
| Custom/external metrics | Request rate and queue depth beat CPU |
| `replicas` in Git | Remove it, or the HPA fights your GitOps tool |

---

## Check yourself

1. 3 replicas at 90% CPU, target 60%. How many replicas next?
2. Your HPA shows `<unknown>` and metrics-server is healthy. What is missing?
3. Why is memory a poor HPA metric?
4. HPA scales to 20 but pods stay `Pending`. What is missing?

<details>
<summary><strong>Answers</strong></summary>

1. `ceil(3 × (90/60)) = ceil(4.5) = ` **5 replicas.** After scaling, load per pod is roughly `3 × 90 / 5 = 54%`, comfortably under target.
2. **A CPU request on the pods.** `averageUtilization` is a percentage *of the request*, so with no request the calculation is undefined and the HPA reports `<unknown>` permanently. Add `resources.requests.cpu` to every container in the pod.
3. Adding replicas does not reduce per-pod memory for most applications — a JVM heap, a warm cache, or startup allocations are fixed per process. So utilisation stays high, the HPA keeps scaling up to `maxReplicas`, and because memory rarely falls it never scales back down. Scale on CPU, request rate, or queue depth instead.
4. **Node capacity.** The HPA only creates pod objects; it cannot create machines. You need a **cluster autoscaler** or **Karpenter** to add nodes when pods are unschedulable (Lesson [27](./27-autoscaling-more.md)). Without one, `maxReplicas` is effectively capped by your existing cluster size.

</details>

---

[← Previous: Scheduling](../02-intermediate/25-scheduling.md) · [All Lessons](../../index.md) · [Next: VPA, Cluster Autoscaler, Karpenter & KEDA →](27-autoscaling-more.md)
