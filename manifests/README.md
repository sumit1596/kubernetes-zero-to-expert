# Runnable Manifests

[🏠 All Lessons](../index.md)

Forty-seven files, seventy-three Kubernetes objects, every line commented. All of them apply cleanly to a local kind or minikube cluster unless noted.

```bash
# apply one
kubectl apply -f 01-pods/01-simple-pod.yaml

# apply a whole directory
kubectl apply -f 02-workloads/

# see what WOULD happen, without changing anything
kubectl apply -f 08-production/01-full-production.yaml --dry-run=server

# see the diff against what is running
kubectl diff -f 02-workloads/01-deployment-basic.yaml
```

> [!TIP]
> Read these in order alongside the lessons. The comments explain *why*, not just *what* — they are the condensed version of the reasoning from each lesson.

---

## Contents

### [01-pods/](01-pods/) — the atom

| File | Shows | Lesson |
|---|---|---|
| `01-simple-pod.yaml` | The minimum viable pod | [8](../lesson.html?id=08-pods) |
| `02-pod-with-resources.yaml` | Requests, limits, QoS class | [22](../lesson.html?id=22-resources) |
| `03-multi-container-sidecar.yaml` | Two containers sharing an `emptyDir` | [8](../lesson.html?id=08-pods) |
| `04-init-containers.yaml` | Ordered, run-to-completion init | [8](../lesson.html?id=08-pods) |
| `05-downward-api.yaml` | A pod reading its own metadata | [8](../lesson.html?id=08-pods) |
| `06-oomkill-demo.yaml` | **Deliberately triggers an OOMKill** | [22](../lesson.html?id=22-resources) |

### [02-workloads/](02-workloads/) — controllers

| File | Shows | Lesson |
|---|---|---|
| `01-deployment-basic.yaml` | The minimum Deployment | [10](../lesson.html?id=10-deployments) |
| `02-deployment-rollout-strategy.yaml` | `maxSurge` / `maxUnavailable` tuned for production | [24](../lesson.html?id=24-rollouts) |
| `03-statefulset.yaml` | Headless Service + `volumeClaimTemplates` | [19](../lesson.html?id=19-statefulsets) |
| `04-daemonset.yaml` | One pod per node, with tolerations and small requests | [20](../lesson.html?id=20-daemonsets) |
| `05-job.yaml` | Run-to-completion, with TTL cleanup | [21](../lesson.html?id=21-jobs-cronjobs) |
| `06-job-indexed-parallel.yaml` | Sharded work via `JOB_COMPLETION_INDEX` | [21](../lesson.html?id=21-jobs-cronjobs) |
| `07-cronjob.yaml` | Scheduled, with `concurrencyPolicy: Forbid` | [21](../lesson.html?id=21-jobs-cronjobs) |
| `08-migration-job.yaml` | **Migrations done correctly** — versioned, before the deploy | [21](../lesson.html?id=21-jobs-cronjobs) |

### [03-networking/](03-networking/) — traffic

| File | Shows | Lesson |
|---|---|---|
| `01-service-clusterip.yaml` | The default Service, with a named `targetPort` | [11](../lesson.html?id=11-services) |
| `02-service-nodeport-lb.yaml` | NodePort and LoadBalancer, and `externalTrafficPolicy` | [11](../lesson.html?id=11-services) |
| `03-service-headless-externalname.yaml` | Headless and `ExternalName` | [11](../lesson.html?id=11-services) |
| `04-ingress.yaml` | Hosts, paths, TLS, annotations | [14](../lesson.html?id=14-ingress) |
| `05-ingress-rewrite.yaml` | The `(/\|$)(.*)` rewrite pattern, explained | [14](../lesson.html?id=14-ingress) |
| `06-ingress-canary.yaml` | Weighted traffic splitting with two annotations | [24](../lesson.html?id=24-rollouts) |
| `07-networkpolicy-default-deny.yaml` | Default-deny **plus the DNS rule you must not forget** | [30](../lesson.html?id=30-network-policies) |
| `08-networkpolicy-allow.yaml` | Targeted allows; blocking the cloud metadata endpoint | [30](../lesson.html?id=30-network-policies) |

### [04-config/](04-config/) — configuration

| File | Shows | Lesson |
|---|---|---|
| `01-configmap.yaml` | Simple values and whole files | [15](../lesson.html?id=15-configmaps) |
| `02-configmap-consumption.yaml` | **All four consumption methods in one pod** | [15](../lesson.html?id=15-configmaps) |
| `03-configmap-immutable.yaml` | `immutable: true` | [15](../lesson.html?id=15-configmaps) |
| `04-secret.yaml` | `stringData` vs `data` | [16](../lesson.html?id=16-secrets) |
| `05-secret-consumption.yaml` | Files over env vars, and the tmpfs mount | [16](../lesson.html?id=16-secrets) |
| `06-resourcequota-limitrange.yaml` | The multi-tenant pair | [12](../lesson.html?id=12-namespaces) |
| `07-namespace.yaml` | Namespace with Pod Security labels | [31](../lesson.html?id=31-pod-security) |

### [05-storage/](05-storage/) — persistence

| File | Shows | Lesson |
|---|---|---|
| `01-storageclass.yaml` | `WaitForFirstConsumer` and `Retain` vs `Delete` | [18](../lesson.html?id=18-pv-pvc) |
| `02-pvc-and-pod.yaml` | A claim, and data surviving pod deletion | [18](../lesson.html?id=18-pv-pvc) |
| `03-volume-types.yaml` | `emptyDir`, tmpfs, `projected`, bound SA tokens | [17](../lesson.html?id=17-volumes) |
| `04-volumesnapshot.yaml` | Snapshot and restore into a new PVC | [42](../lesson.html?id=42-disaster-recovery) |

### [06-scaling/](06-scaling/) — elasticity

| File | Shows | Lesson |
|---|---|---|
| `01-hpa.yaml` | HPA with `behavior` — fast up, slow down | [26](../lesson.html?id=26-hpa) |
| `02-hpa-custom-metrics.yaml` | Pods, Object and External metrics | [26](../lesson.html?id=26-hpa) |
| `03-keda-scaledobject.yaml` | SQS/Kafka triggers and scale-to-zero | [27](../lesson.html?id=27-autoscaling-more) |
| `04-vpa-recommend.yaml` | VPA in `Off` mode — the safe, high-value use | [27](../lesson.html?id=27-autoscaling-more) |
| `05-priorityclass.yaml` | Priorities plus the **overprovisioning trick** | [41](../lesson.html?id=41-high-availability) |
| `06-scheduling-affinity.yaml` | Node pools, spot weighting, topology spread | [25](../lesson.html?id=25-scheduling) |

### [07-security/](07-security/) — hardening

| File | Shows | Lesson |
|---|---|---|
| `01-securitycontext-hardened.yaml` | A `restricted`-compliant pod | [31](../lesson.html?id=31-pod-security) |
| `02-rbac-least-privilege.yaml` | Three realistic roles, tightly scoped | [28](../lesson.html?id=28-rbac) |
| `03-serviceaccount-irsa.yaml` | IRSA / Workload Identity for AWS, GCP, Azure | [29](../lesson.html?id=29-serviceaccounts) |
| `04-kyverno-policies.yaml` | **Mutate defaults, then validate** | [45](../lesson.html?id=45-security-hardening) |
| `05-validating-admission-policy.yaml` | Native CEL policy — no webhook dependency | [45](../lesson.html?id=45-security-hardening) |

### [08-production/](08-production/) — the real thing

| File | Shows | Lesson |
|---|---|---|
| `01-full-production.yaml` | **Everything, in one file.** Deployment + Service + PDB + HPA + NetworkPolicy + ServiceAccount | [40](../lesson.html?id=40-production-patterns) |
| `02-poddisruptionbudget.yaml` | PDBs done right, including the ingress controller | [40](../lesson.html?id=40-production-patterns) |
| `03-checklist.yaml` | The pre-flight checklist, as a reviewable comment block | [40](../lesson.html?id=40-production-patterns) |

---

## Validate before you apply

```bash
# 1. Valid YAML at all?
python3 -c "import yaml,sys; list(yaml.safe_load_all(open('app.yaml'))); print('YAML OK')"

# 2. Would the API server accept it? (full validation, changes nothing)
kubectl apply -f app.yaml --dry-run=server

# 3. Schema validation with no cluster at all
docker run --rm -v "$PWD":/data ghcr.io/yannh/kubeconform:latest -strict -summary /data

# 4. Best-practice linting — flags missing probes, limits, securityContext
docker run --rm -v "$PWD":/project zegl/kube-score:latest score /project/**/*.yaml
```

> [!TIP]
> Run `kube-score` against `01-pods/01-simple-pod.yaml` and then against `08-production/01-full-production.yaml`. The difference in the output is a compact summary of this entire guide.

---

## Cleaning up

```bash
# delete exactly what a file defines
kubectl delete -f 02-workloads/01-deployment-basic.yaml

# or work in a scratch namespace and delete the whole thing
kubectl create namespace scratch
kubectl apply -n scratch -f 01-pods/
kubectl delete namespace scratch
```

---

[🏠 All Lessons](../index.md) · [Labs](../labs/README.md) · [Cheat Sheet](../reference/cheatsheet.md)
