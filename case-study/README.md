# Case Study: A 279-Service Kubernetes Platform

[🏠 All Lessons](../index.md) · [Full lesson version →](../lesson.html?id=46-architecture-real)

> [!IMPORTANT]
> **Sanitised for publication.** Every account ID, hostname, queue URL, registry path and internal identifier has been replaced with a placeholder. The architecture and the patterns are faithful; the identifiers are not real and no credential or internal address appears anywhere in this guide.

This is a real production platform, dissected. It is included because most Kubernetes tutorials show you three pods, and the interesting problems only start at three hundred.

---

## The numbers

| | |
|---|---|
| Services | ~279 microservices |
| Languages | Python (Sanic, FastAPI), Node (Express), Ruby (Rails), Java, Go, React |
| Platform | AWS EKS, provisioned with Terraform |
| Deployment | Ansible + Jinja2 templates → `kubectl apply` |
| Config source | HashiCorp Vault, rendered at deploy time |
| Autoscaling | HPA (CPU + memory + **ingress request rate**), KEDA (SQS, Kafka, metrics-api) |
| Node strategy | Karpenter (206 services), plus `protected`, `memory`, `cost-guard` pools |
| Spot | ~30 services with a per-service `spot_percentage` |
| Ingress | One nginx controller; one path prefix per service |
| Data | Postgres, Redis, Elasticsearch — **all managed AWS services**, none in-cluster |

---

## The constraint that shapes everything

**279 services cannot each have hand-written manifests.** Adding a probe field, a security setting or a label would be 279 pull requests, and half of them would be wrong.

So the platform is built around one idea:

```
  ┌──────────────────────────────────────────┐
  │ ONE SERVICE CATALOG (a single YAML file) │
  │   ~35 fields per service, most optional  │
  └──────────────────┬───────────────────────┘
                     │  merged with default_* values
                     ▼
  ┌──────────────────────────────────────────┐
  │ JINJA2 TEMPLATES (one per object kind)   │
  │  deployment · service · ingress · hpa    │
  │  keda · job · Dockerfile-per-framework   │
  └──────────────────┬───────────────────────┘
                     │  render
                     ▼
  ┌──────────────────────────────────────────┐
  │ MANIFESTS  →  kubectl apply              │
  └──────────────────────────────────────────┘
```

**Adding a service is one entry in one file.** Everything else is derived.

---

## A catalog entry

```yaml
services:
  - service_name: checkout_service
    framework: "hydra"                    # picks the Dockerfile and paths
    service_framework: "sanic"            # part of the Deployment name
    port_start: 7002
    run_command: python3 -m checkout.service
    liveliness_health_check: /ping
    owner: "Payments"
    security_context: true                # <- one boolean, 15 lines of hardening
    node_type: karpenter                  # <- one string, affinity + toleration
    night_min_rep: 2                      # <- cost control
    dbmate: false

    hosts:
      - api.example.com: [checkout]

    hpa:
      min_rep: 3
      max_rep: 6
      cpu_threshold: 70
      memory_threshold: 70

    resources:
      requests: {memory: 800Mi, cpu: 400m}
      limit:    {memory: 1200Mi, cpu: 600m}
```

And shared defaults, applied to anything that does not override them:

```yaml
default_hpa:
  min_rep: 3
  max_rep: 5
  cpu_threshold: 80
  non_prod_min_rep: 1          # non-production is automatically cheap
  non_prod_max_rep: 3

default_resources:
  requests: {memory: 200Mi, cpu: 50m}
  limit:    {memory: 800Mi, cpu: 600m}

default_probes:
  live_probe:  {initial_sec: 5, period_sec: 5, timeout_sec: 5, failure_sec: 10}
  ready_probe: {initial_sec: 5, period_sec: 5, timeout_sec: 5, failure_sec: 10}

default_security_context: false
default_spot_percentage: 0
default_no_cpu_limit: false
```

> [!TIP]
> **This defaults-plus-overrides structure is the most transferable idea here.** Changing `default_probes.live_probe.failure_sec` improves 279 services in one commit. Whether you implement it with Ansible, a Helm library chart, or Kustomize components does not matter — the pattern is what counts.

---

## One service, up to three Deployments

A single catalog entry can produce three independently scalable workloads:

| Deployment | Generated from | Scales on |
|---|---|---|
| `<svc>-<framework>` | `run_command` | CPU + memory + **ingress request rate** |
| `<svc>-jsg-<framework>` | `jsg_run_command` | Its own HPA or KEDA triggers |
| `<svc>-shoryuken-<framework>` | `jsg_shoryuken` | **SQS queue depth** |

Each gets its own labels, resources, HPA and scaling triggers. That separation is correct and worth copying: an HTTP API and a queue consumer have completely different scaling signals, and sharing one Deployment would force one signal on both.

---

## Autoscaling on the right signal

Alongside CPU and memory, services can scale on the metric that actually *causes* load:

```yaml
- type: Object
  object:
    metric: {name: nginx_ingress_controller_requests_rate}
    describedObject:
      apiVersion: networking.k8s.io/v1
      kind: Ingress
      name: ingress-checkout-service
    target: {type: AverageValue, averageValue: "200"}
```

And workers scale on queue depth via KEDA, which is the only sensible signal for them — a worker can sit at 5% CPU with 40,000 messages backed up.

```yaml
triggers:
  - type: aws-sqs-queue
    metadata:
      queueURL: https://sqs.<region>.amazonaws.com/<account>/notification-events
      queueLength: "300"        # one pod per 300 messages
      identityOwner: "operator"
```

---

## What this platform gets right

| Decision | Why it matters |
|---|---|
| **Catalog-driven** | Adding a service is one YAML entry, not six manifests |
| **Defaults + overrides** | A platform-wide improvement is one commit |
| **`maxUnavailable: 0%` everywhere** | No capacity dip on any of 279 deploys |
| **`ndots: 1` cluster-wide** | Removes 4× DNS amplification on every external call |
| **Forgiving liveness (`failureThreshold: 10`)** | No spurious restarts from GC pauses or throttling |
| **Ingress request-rate HPA** | Scales on cause, not effect |
| **KEDA on queue depth** | The correct worker signal |
| **Separate API / worker / consumer** | Independent scaling and resources |
| **Managed data services** | Stateless in-cluster, stateful outside |
| **`no_cpu_limit` escape hatch** | A safe default with a justified opt-out |
| **HPA backup to S3 before night scaling** | Never mutate production state without a durable snapshot |
| **Helm ownership labels on Ansible resources** | A zero-downtime migration path to a new platform |
| **Opt-in `security_context`** | 279 services harden incrementally, not big-bang |

### The `security_context` flag, in full

One boolean in the catalog:

```yaml
security_context: true
```

expands to a pod-level context:

```json
{"runAsUser": 1001, "runAsGroup": 1001, "fsGroup": 1001,
 "runAsNonRoot": true, "seccompProfile": {"type": "RuntimeDefault"}}
```

and a container-level context:

```json
{"allowPrivilegeEscalation": false, "runAsUser": 1001, "runAsGroup": 1001,
 "runAsNonRoot": true, "readOnlyRootFilesystem": false,
 "capabilities": {"drop": ["ALL"], "add": ["NET_BIND_SERVICE"]},
 "seccompProfile": {"type": "RuntimeDefault"}}
```

> [!IMPORTANT]
> **The design lesson is more valuable than the specific fields.** Making hardening a single boolean — rather than fifteen lines of YAML every team must copy correctly — is what makes it actually get adopted across hundreds of services. **A platform's interface should express intent, not implementation.**

### The Helm adoption trick

Every generated object carries:

```yaml
labels:
  app.kubernetes.io/managed-by: Helm
annotations:
  meta.helm.sh/release-name: <service>-<env>
  meta.helm.sh/release-namespace: <env>
```

These are exactly the fields Helm checks before claiming ownership of an existing object. Stamping them onto Ansible-created resources lets a Helm-based platform **adopt** hundreds of live services without deleting and recreating a single one — a zero-downtime migration between deployment systems.

Worth remembering: if you ever need to bring existing resources under Helm management, add these three fields first and `helm upgrade --install` will adopt rather than conflict.

---

## The compromises, and what to do instead

Read this as a maturity roadmap, not a criticism. Every item is a reasonable trade-off made under time pressure by a team shipping a large business.

| Compromise | Cost | Modern alternative |
|---|---|---|
| Hand-written merge logic in Jinja2 | Errors surface at render time; no schema | Helm `values.schema.json`, or a CRD + operator |
| Two separate catalogs (prod / staging) | Services drift between environments | One catalog with per-environment overrides |
| Separate staging and prod image builds | Weakens "promote the same artefact" | Build once, promote by tag |
| Push-based deploys (Ansible holds credentials) | Credentials outside the cluster; no drift detection | GitOps |
| `timestamp` annotation forces every rollout | Rolls even when nothing changed | Hash the config into the annotation |
| Logs to `hostPath` | Blocked by `restricted` PSA; unmanaged node disk | Write to stdout |
| **No PodDisruptionBudgets** | A node drain can remove all replicas | Add PDBs |
| `security_context` defaults to `false` | Unhardened services are invisible | PSA in `warn` mode surfaces them |
| **No image scanning gate** | Vulnerable images reach production | Trivy in CI |
| **etcd encryption and audit logs off** | Snapshot exposure; no "who did this?" | Two Terraform fields |
| Same `/ping` for liveness and readiness | One well-meaning change could cascade | Separate `/healthz` and `/ready` |
| No automatic rollback on failed rollout | Broken state persists until noticed | `rollout status` + `rollout undo` |

**The three highest value-per-effort fixes** are in bold: PodDisruptionBudgets, an image scanning gate, and turning on audit logs plus etcd encryption. Each is small; each has outsized impact.

---

## What you would build today

```
  Git repo (manifests)
        │
        ▼
  Service catalog: one YAML per service, validated by JSON Schema in CI
        │
        ▼
  Helm LIBRARY chart (platform team owns)
    deployment · service · ingress · hpa · PDB · NetworkPolicy · securityContext
        │
        ▼
  Argo CD ApplicationSet: one Application per catalog entry
        │  (pull)
        ▼
  EKS  ──  Karpenter  ·  KEDA + HPA  ·  External Secrets
```

**Keep:** the catalog, defaults-plus-overrides, request-rate HPA, KEDA on queue depth, managed data services, the node-pool abstraction.

**Change:** a schema on the catalog; a Helm library chart instead of hand-rolled Jinja2; GitOps instead of push; one image promoted by tag; External Secrets instead of deploy-time rendering; stdout logging; PDBs and NetworkPolicies generated by default; image scanning as a hard gate.

---

## Build a miniature version yourself

[Mini-project 4](../labs/README.md#project-4--a-miniature-platform) in the labs walks through building a catalog-driven platform of your own — and there is a working 40-line renderer in [Lesson 46](../lesson.html?id=46-architecture-real) you can run in five minutes.

The moment worth experiencing: change one line in the catalog and watch `kubectl diff` show every service hardened at once. That is the entire argument for platform engineering, in one command.

---

[🏠 All Lessons](../index.md) · [Full lesson version →](../lesson.html?id=46-architecture-real) · [Labs →](../labs/README.md)
