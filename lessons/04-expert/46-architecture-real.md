# Lesson 46 — Real-World Architecture Case Study

[← Previous: Security Hardening](45-security-hardening.md) · [All Lessons](../../index.md) · [Next: Interview Preparation →](47-interview.md)

---

> **In one sentence:** This is how one real company runs 279 microservices on Kubernetes — a catalog-driven platform where adding a service means adding a YAML entry, not writing manifests.

> [!NOTE]
> **Sanitised.** All account IDs, hostnames, queue URLs and internal identifiers have been replaced with placeholders. The architecture and patterns are faithful; the identifiers are not real.

**What you will learn**

- The complete architecture of a large production platform
- The catalog → template → render → apply pipeline
- Which decisions were right, and which were compromises
- What you would build differently today

---

## The shape of the problem

| | |
|---|---|
| Services | ~279 microservices |
| Languages | Python (Sanic, FastAPI), Node (Express), Ruby (Rails), Java, Go, React |
| Platform | AWS EKS, provisioned by Terraform |
| Deployment | Ansible + Jinja2 templates → `kubectl apply` |
| Config | Generated per service per environment from HashiCorp Vault |
| Autoscaling | HPA (CPU + memory + ingress request rate), KEDA (SQS, Kafka, metrics-api) |
| Nodes | Karpenter, plus dedicated pools; ~30 services on spot |
| Ingress | One nginx ingress controller; one path per service |
| Data | Postgres, Redis, Elasticsearch — all **managed AWS services**, not in-cluster |

The defining constraint: **279 services cannot each have their own hand-written manifests.** Any change to a probe, a security setting or a label would be 279 pull requests. The whole architecture is an answer to that.

---

## The core idea: one catalog, many renderings

```
  ┌─────────────────────────────────────────────────────┐
  │ SERVICE CATALOG (one YAML file)                     │
  │                                                      │
  │  - service_name: checkout_service                    │
  │    framework: hydra                                  │
  │    port_start: 7002                                  │
  │    hosts: [api.example.com: [checkout]]              │
  │    hpa: {min_rep: 3, max_rep: 6, cpu_threshold: 70}  │
  │    resources: {requests: {...}, limit: {...}}        │
  │    security_context: true                            │
  │    node_type: karpenter                              │
  └────────────────────────┬────────────────────────────┘
                           │
                  merge with default_* values
                           │
                           ▼
  ┌─────────────────────────────────────────────────────┐
  │ JINJA2 TEMPLATES                                     │
  │  deployment.j2  service.j2  ingress.j2                │
  │  hpa.j2  keda.j2  job.j2  Dockerfile.j2              │
  └────────────────────────┬────────────────────────────┘
                           │ render
                           ▼
  ┌─────────────────────────────────────────────────────┐
  │ KUBERNETES MANIFESTS  →  kubectl apply               │
  └─────────────────────────────────────────────────────┘
```

Adding a service is **one entry in one file**. Everything else is derived.

---

## Layer 1 — The service catalog

A single YAML list, one entry per service:

```yaml
services:
  - service_name: checkout_service
    framework: "hydra"                    # picks the Dockerfile + paths
    service_framework: "sanic"            # part of the Deployment name
    port_start: 7002
    port_end: 7010
    repo_name: checkout_service
    repo_owner: myorg
    repo_version: master
    run_command: python3 -m checkout.service
    liveliness_health_check: /ping
    owner: "Payments"
    source: "bitbucket"
    security_context: true                # Lesson 31
    dbmate: false
    node_type: karpenter                  # Lesson 25
    night_min_rep: 2                      # Lesson 43

    hosts:
      - api.example.com:
          - checkout
      - partnerapi.example.com:
          - checkout

    hpa:
      min_rep: 3
      max_rep: 6
      cpu_threshold: 70
      memory_threshold: 70

    resources:
      requests: {memory: 800Mi, cpu: 400m}
      limit:    {memory: 1200Mi, cpu: 600m}
```

Roughly **35 fields** per service, of which most are optional. Shared defaults live separately:

```yaml
# defaults applied to every service that does not override them
default_hpa:
  min_rep: 3
  max_rep: 5
  cpu_threshold: 80
  memory_threshold: 80
  non_prod_min_rep: 1          # non-production is automatically cheap
  non_prod_max_rep: 3

default_resources:
  requests: {memory: 200Mi, cpu: 50m}
  limit:    {memory: 800Mi, cpu: 600m}

default_probes:
  live_probe:    {initial_sec: 5,  period_sec: 5, timeout_sec: 5, failure_sec: 10}
  ready_probe:   {initial_sec: 5,  period_sec: 5, timeout_sec: 5, failure_sec: 10}
  startup_probe: {initial_sec: 35, period_sec: 3, timeout_sec: 5, failure_sec: 2}

default_security_context: false
default_spot_percentage: 0
default_no_cpu_limit: false
```

> [!TIP]
> **This defaults-plus-overrides structure is the most transferable idea in this lesson.** Changing `default_probes.live_probe.failure_sec` improves 279 services in one commit. A per-service override is available where a service genuinely differs. Whether you implement it with Ansible, a Helm library chart (Lesson [32](../03-advanced/32-helm.md)), or Kustomize components (Lesson [33](../03-advanced/33-kustomize.md)), the pattern is the same and it is what makes a large fleet manageable.

---

## Layer 2 — The merge

A single Ansible task merges each service entry with the defaults into a flat structure the templates consume:

```yaml
- name: "Build json for services to be deployed"
  set_fact:
    filtered_list: "{{ filtered_list | default([]) + [ {
      'service_name': item.item.service_name,
      'hpa':          item.item.hpa          if item.item.hpa          is defined else default_hpa,
      'resources':    item.item.resources    if item.item.resources    is defined else default_resources,
      'probes':       item.item.probes       if item.item.probes       is defined else default_probes,
      'security_context': item.item.security_context if item.item.security_context is defined else default_security_context,
      'node_type':    item.item.node_type    if item.item.node_type    is defined else default_node_type,
      'spot_percentage': item.item.spot_percentage if item.item.spot_percentage is defined else default_spot_percentage,
      ...
    } ] }}"
```

Roughly 35 lines of `X if X is defined else default_X`.

> [!NOTE]
> **This is the weakest part of the design, and it is instructive.** It works, but it is a hand-maintained merge in a templating language, so:
> - adding a field means editing this task **and** every template that uses it
> - a typo produces `'dict object' has no attribute 'x'` at render time, not at review time
> - there is no schema, so nothing validates a catalog entry before deploy
>
> Modern equivalents solve this properly: a Helm chart with `values.schema.json` validates structure at install time; Kustomize merges natively; a CRD plus an operator gives you full OpenAPI validation and `kubectl explain`. **If you are building a platform today, put a schema on your catalog from day one.**

---

## Layer 3 — The templates

One template per object kind, branching on framework and environment.

**Deployment** (the most complex, ~300 lines of Jinja2):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ service_name | replace('_','-') }}-{{ service_framework }}
  namespace: {{ env_name }}
  labels:
    app: {{ service_name | replace('_','-') }}
    app.kubernetes.io/managed-by: Helm       # ← the adoption trick, Lesson 39
  annotations:
    meta.helm.sh/release-name: {{ service_name | replace('_','-') }}-{{ env_name }}
    meta.helm.sh/release-namespace: {{ env_name }}
spec:
{% if env == "prod" %}
  replicas: {{ hpa.max_rep }}
{% else %}
  replicas: 1
{% endif %}
  strategy:
    rollingUpdate: {maxSurge: 25%, maxUnavailable: 0%}    # Lesson 24
  template:
    metadata:
      annotations:
        timestamp: {{ curr_time }}            # forces a rollout every deploy
    spec:
      dnsPolicy: ClusterFirst
      dnsConfig:
        options:
          - {name: ndots, value: "1"}         # Lesson 11
      containers:
        - name: {{ service_name | replace('_','-') }}
{% if env == "prod" %}
          image: {{ ecr }}/{{ service_name }}:{{ repo_version }}
{% else %}
          image: {{ ecr }}/staging:{{ service_name }}_{{ git_revision }}
{% endif %}
          command: ["/bin/sh", "-c", "{{ run_command }}"]
          resources:
            requests:
              memory: {{ resources.requests.memory }}
              cpu:    {{ resources.requests.cpu }}
            limits:
              memory: {{ resources.limit.memory }}
{% if no_cpu_limit == False %}
              cpu:    {{ resources.limit.cpu }}     # Lesson 22 — opt-out available
{% endif %}
          env:
            - name: KUBERNETES_POD_NAME
              valueFrom: {fieldRef: {fieldPath: metadata.name}}
            - name: KUBERNETES_NAMESPACE
              valueFrom: {fieldRef: {fieldPath: metadata.namespace}}
          volumeMounts:
            - name: varlog
              mountPath: /var/log/app/{{ service_name }}
              subPathExpr: $(KUBERNETES_NAMESPACE)/$(KUBERNETES_POD_NAME)   # Lesson 17
{% if pod_life_cycle == true %}
        terminationGracePeriodSeconds: 60
        lifecycle:
          preStop:
            exec: {command: ["/bin/sh","-c","{{ pre_stop_command }}"]}      # Lesson 40
{% endif %}
```

**A single service entry can produce up to three Deployments:**

| Deployment | From | Purpose |
|---|---|---|
| `<svc>-<framework>` | `run_command` | The HTTP API |
| `<svc>-jsg-<framework>` | `jsg_run_command` | A background job worker |
| `<svc>-shoryuken-<framework>` | `jsg_shoryuken` | A queue consumer |

Each has its **own** labels, resources, HPA and scaling triggers. That is the right separation: an API scales on request rate, a queue consumer scales on queue depth (Lesson [27](../03-advanced/27-autoscaling-more.md)), and they should never share a scaling signal.

---

## Layer 4 — Autoscaling

Two paths, chosen per service.

**HPA** for request-driven services — and notably, it scales on **ingress request rate** as well as CPU and memory:

```yaml
metrics:
  - type: Resource
    resource: {name: cpu, target: {type: Utilization, averageUtilization: 70}}
  - type: Resource
    resource: {name: memory, target: {type: Utilization, averageUtilization: 70}}
  - type: Object
    object:
      metric: {name: nginx_ingress_controller_requests_rate}
      describedObject:
        apiVersion: networking.k8s.io/v1
        kind: Ingress
        name: ingress-checkout-service
      target: {type: AverageValue, averageValue: "200"}
```

Scaling on the metric that *causes* load rather than the one that *results* from it (Lesson [26](../03-advanced/26-hpa.md)) is a real maturity marker.

**KEDA** for event-driven workers — 18 services scale on SQS depth:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
spec:
  triggers:
    - type: aws-sqs-queue
      metadata:
        queueURL: https://sqs.<region>.amazonaws.com/<account>/notification-events
        queueLength: "300"          # one pod per 300 messages
        identityOwner: "operator"   # uses the KEDA operator's IRSA role
    - type: cpu
      metricType: Utilization
      metadata: {value: "70"}
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleUp:   {stabilizationWindowSeconds: 0,   policies: [{type: Pods, value: 4, periodSeconds: 15}]}
        scaleDown: {stabilizationWindowSeconds: 300, policies: [{type: Percent, value: 100, periodSeconds: 15}]}
```

And `HTTPScaledObject` for scale-to-zero on low-traffic services (Lesson [27](../03-advanced/27-autoscaling-more.md)).

---

## Layer 5 — Node strategy

Node pools are selected by a single `node_type` field, which expands into the affinity **plus** toleration pair (Lesson [25](../02-intermediate/25-scheduling.md)):

| `node_type` | Services | Purpose |
|---|---|---|
| `karpenter` | 206 | The general pool — Karpenter picks instances, consolidates aggressively |
| `protected` | 12 | Critical services, isolated from consolidation churn |
| `memory` | 9 | Memory-optimised instances |
| `cost-guard` | 1 | Cost-constrained workloads |
| `nolimits` | 2 | No CPU limits (Lesson [22](../02-intermediate/22-resources.md)) |

Plus GPU and Inferentia pools for two ML services, with matching `tolerations` and resource requests (`nvidia.com/gpu`, `aws.amazon.com/neuroncore`).

And a spot strategy driven by one number per service:

```yaml
spot_percentage: 70
```
which becomes weighted node affinity **plus** a topology spread constraint on `capacityType`, so a spot reclamation event cannot remove everything at once (Lesson [25](../02-intermediate/25-scheduling.md)).

---

## Layer 6 — Config and secrets

**The pipeline:**

```
  Vault (secrets)  ──┐
                     ├──► generate_config_vault_k8s ──► config.json
  Catalog (structure)┘                                       │
                                                             ▼
                              kubectl create configmap <svc> --from-file config.json
                                                             │
                                                             ▼
                                     mounted with subPath into the container
```

```yaml
volumeMounts:
  - name: checkout-service
    mountPath: /opt/app/checkout_service/config.json
    subPath: config.json                  # one file, not a directory (Lesson 15)
volumes:
  - name: checkout-service
    configMap:
      name: checkout-service
      items: [{key: config.json, path: config.json}]
```

**What is right:** the image contains **no configuration at all**, so the same image is promoted between environments unchanged. Secrets live in Vault with its own access control and audit trail; the cluster never holds the source of truth.

**What could be better:** the ConfigMap is deleted and recreated on every deploy (a brief window with no ConfigMap, and no history), and secrets are rendered *at deploy time* rather than synced *at runtime*. Moving to the External Secrets Operator (Lesson [16](../02-intermediate/16-secrets.md)) would mean rotating a credential in Vault propagates without a redeploy — and a hashed ConfigMap name would give atomic updates plus automatic rollout on change.

---

## What this platform gets right

| Decision | Why it is good |
|---|---|
| **Catalog-driven** | Adding a service is one YAML entry, not 6 manifests |
| **Defaults + overrides** | A platform-wide improvement is one commit |
| **`maxUnavailable: 0%` everywhere** | No capacity dip on any of 279 deploys |
| **`ndots: 1` cluster-wide** | Eliminates 4× DNS amplification on every external call |
| **Forgiving liveness (`failureThreshold: 10`)** | No spurious restarts from GC pauses or throttling |
| **Ingress request-rate HPA** | Scales on cause, not effect |
| **KEDA on queue depth** | The correct signal for workers |
| **Separate API / worker / consumer Deployments** | Independent scaling signals and resources |
| **Managed data services** | Stateless in-cluster, stateful outside (Lesson [41](./41-high-availability.md)) |
| **`no_cpu_limit` escape hatch** | A safe default with a justified opt-out |
| **HPA backup to S3 before night scaling** | Never mutate production state without a durable snapshot |
| **Helm ownership labels on Ansible resources** | Zero-downtime migration path to a new platform |
| **Opt-in `security_context`** | 279 services can harden incrementally, not big-bang |

---

## The compromises, and what to do instead

| Compromise | Cost | Modern alternative |
|---|---|---|
| Hand-written merge logic | Errors surface at render time; no schema | Helm `values.schema.json`, or a CRD + operator |
| Two separate catalogs (prod/stag) | Services drift between environments | One catalog with per-environment overrides |
| Separate staging and prod image builds | Weakens "promote the same artefact" | Build once, promote by tag (Lesson [44](./44-multi-env.md)) |
| Push-based deploys (Ansible holds credentials) | Cluster credentials outside the cluster; no drift detection | GitOps (Lesson [39](../03-advanced/39-gitops.md)) |
| `timestamp` annotation forces every rollout | Rolls even when nothing changed | Hash the config into the annotation (Lesson [15](../02-intermediate/15-configmaps.md)) |
| Logs to `hostPath` | Blocked by `restricted` PSA; unmanaged node disk | Write to stdout (Lesson [34](../03-advanced/34-logging.md)) |
| No PodDisruptionBudgets | Node drains can remove all replicas | Add PDBs (Lesson [40](./40-production-patterns.md)) |
| `security_context` defaults to `false` | Unhardened services are invisible | PSA in `warn` mode surfaces them |
| No image scanning gate | Vulnerable images reach production | Trivy in CI (Lesson [45](./45-security-hardening.md)) |
| etcd encryption and audit logs off | Snapshot exposure; no "who did this?" | Two Terraform fields (Lesson [45](./45-security-hardening.md)) |
| Same `/ping` for liveness and readiness | One well-meaning change could cascade | Separate `/healthz` and `/ready` (Lesson [23](../02-intermediate/23-probes.md)) |
| No automatic rollback on failed rollout | Broken state persists until noticed | `rollout status` + `rollout undo` (Lesson [38](../03-advanced/38-cicd.md)) |

> [!IMPORTANT]
> **Read that table as a maturity roadmap, not a criticism.** Every item is a reasonable trade-off made under time pressure by a team shipping a large business. What matters is that each one is *known*, and that the highest-value items (PDBs, image scanning, audit logs) are cheap to fix.
>
> When you join a team, the useful skill is exactly this: read the platform, name the compromises precisely, and rank them by value-per-effort. That is a far more valuable contribution than "we should rewrite it in Helm."

---

## If you rebuilt it today

```
  Git repo (manifests)
        │
        ▼
  ┌──────────────────────────────────────────┐
  │ Service catalog: one YAML per service    │
  │ validated by a JSON Schema in CI         │
  └────────────────┬─────────────────────────┘
                   │
                   ▼
  ┌──────────────────────────────────────────┐
  │ Helm LIBRARY chart (platform team owns)  │
  │  deployment / service / ingress / hpa    │
  │  + PDB + NetworkPolicy + securityContext │
  └────────────────┬─────────────────────────┘
                   │
                   ▼
  ┌──────────────────────────────────────────┐
  │ Argo CD ApplicationSet                   │
  │  one Application per catalog entry       │
  └────────────────┬─────────────────────────┘
                   │ pull
                   ▼
              EKS cluster
                   │
     ┌─────────────┼──────────────┐
     ▼             ▼              ▼
  Karpenter    KEDA + HPA    External Secrets
```

Keeping: the catalog, the defaults-plus-overrides model, the request-rate HPA, KEDA on queue depth, managed data services, the node-pool abstraction.

Changing: a schema on the catalog; a Helm library chart instead of hand-rolled Jinja2; GitOps instead of push; one image promoted by tag; External Secrets instead of deploy-time rendering; stdout logging; PDBs and NetworkPolicies generated by default; image scanning as a hard gate.

> [!TIP]
> **The single most transferable lesson from this whole case study:** at scale, the deployment system is a *product* whose users are your engineers. Its interface should express **intent** (`security_context: true`, `node_type: memory`, `spot_percentage: 70`) and hide implementation. When one boolean expands to fifteen lines of correct `securityContext`, hardening gets adopted. When every team must copy fifteen lines correctly, it does not.

---

## Try it yourself — build a miniature version

**1. A catalog.**
```bash
mkdir -p platform/{catalog,templates,out} && cd platform

cat > catalog/services.yaml <<'EOF'
defaults:
  replicas: 2
  cpu_request: 100m
  memory_request: 256Mi
  memory_limit: 512Mi
  port: 8080
  security_context: false

services:
  - name: checkout
    image: nginx:1.27
    port: 80
    replicas: 3
    security_context: true
  - name: search
    image: nginx:1.27
    port: 80
  - name: reports
    image: nginx:1.27
    memory_limit: 1Gi
    security_context: true
EOF
```

**2. A renderer.**
```bash
cat > render.py <<'PYEOF'
import yaml, sys, pathlib

cat = yaml.safe_load(open("catalog/services.yaml"))
d = cat["defaults"]
out = []

for svc in cat["services"]:
    s = {**d, **svc}                       # defaults + overrides
    name = s["name"]
    sec = ""
    if s["security_context"]:
        sec = """
      securityContext:
        runAsNonRoot: true
        runAsUser: 1001
        seccompProfile: {type: RuntimeDefault}"""
    csec = """
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: {drop: ["ALL"]}""" if s["security_context"] else ""

    out.append(f"""---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {name}
  labels: {{app: {name}}}
spec:
  replicas: {s['replicas']}
  selector: {{matchLabels: {{app: {name}}}}}
  strategy:
    rollingUpdate: {{maxSurge: 25%, maxUnavailable: 0%}}
  template:
    metadata:
      labels: {{app: {name}}}
    spec:{sec}
      containers:
        - name: {name}
          image: {s['image']}
          ports: [{{containerPort: {s['port']}, name: http}}]
          resources:
            requests: {{cpu: {s['cpu_request']}, memory: {s['memory_request']}}}
            limits: {{memory: {s['memory_limit']}}}
          readinessProbe:
            httpGet: {{path: /, port: http}}
            periodSeconds: 5{csec}
---
apiVersion: v1
kind: Service
metadata:
  name: {name}
spec:
  selector: {{app: {name}}}
  ports: [{{port: 80, targetPort: http, name: http}}]
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {name}
spec:
  minAvailable: 50%
  selector: {{matchLabels: {{app: {name}}}}}
""")

pathlib.Path("out/manifests.yaml").write_text("".join(out))
print(f"rendered {len(cat['services'])} services -> out/manifests.yaml")
PYEOF

python3 render.py
head -45 out/manifests.yaml
```

**3. Note what you just built.** Three services, each getting a Deployment, a Service and a **PodDisruptionBudget** — including the PDB the real platform lacks, because the *platform* generates it rather than each team remembering. That is the argument for a platform in one example.

**4. Apply it.**
```bash
kubectl apply -f out/manifests.yaml
kubectl get deploy,svc,pdb -l app
```

**5. Make a fleet-wide change with one edit.**
```bash
sed -i.bak 's/security_context: false/security_context: true/' catalog/services.yaml
python3 render.py
kubectl diff -f out/manifests.yaml | head -30
kubectl apply -f out/manifests.yaml
```
**One line changed; every service hardened.** That is the whole point of a catalog.

**6. Clean up.**
```bash
kubectl delete -f out/manifests.yaml
cd .. && rm -rf platform
```

---

## Recap

| Pattern | Takeaway |
|---|---|
| Service catalog | One entry per service; everything else derived |
| Defaults + overrides | Fleet-wide changes in one commit |
| Templates per object kind | Deployment, Service, Ingress, HPA, KEDA, Job |
| Multiple Deployments per service | API, worker, consumer scale independently |
| HPA on ingress request rate | Scale on cause, not effect |
| KEDA on queue depth | The right signal for workers |
| Node pools by `node_type` | Affinity + toleration generated together |
| Managed data services | Stateless in-cluster, stateful outside |
| Helm ownership labels | A zero-downtime migration path |
| Backup before mutating | Night scaling snapshots HPAs to S3 first |
| Platform as a product | Expose intent, hide implementation |

---

## Check yourself

1. Why is a service catalog better than 279 sets of hand-written manifests?
2. Why does one service produce up to three Deployments?
3. Why is `security_context: true` a better interface than the fifteen lines it expands to?
4. What is the highest-value improvement you would make to this platform?

<details>
<summary><strong>Answers</strong></summary>

1. Because platform-wide changes become **one commit instead of 279**. Adding a PodDisruptionBudget, tightening a probe, or introducing a security default is a single edit to a template or a default value. Hand-written manifests guarantee drift: some services get the improvement, some do not, and nobody can tell which without reading all of them.
2. Because an HTTP API, a background job worker and a queue consumer have **completely different scaling signals and resource profiles**. The API scales on request rate, the consumer on queue depth, the worker on CPU. Sharing one Deployment would force one scaling signal on all three and couple their failure domains. Separate Deployments with separate labels, HPAs and resources is the correct separation.
3. Because it expresses **intent** rather than implementation. Fifteen lines of `securityContext` must be copied correctly by every team, will drift, and cannot be improved centrally. One boolean means the platform team owns the correct implementation, can improve it for everyone at once, and application teams make a decision rather than a transcription.
4. Reasonable answers: **PodDisruptionBudgets** (node drains can currently take all replicas of a service), **image scanning in CI** (nothing prevents a vulnerable image reaching production), or **enabling audit logs and etcd encryption** (two Terraform fields, and without audit logs you cannot answer "who did this?" after an incident). All three are cheap; all three have outsized value.

</details>

---

[← Previous: Security Hardening](45-security-hardening.md) · [All Lessons](../../index.md) · [Next: Interview Preparation →](47-interview.md)
