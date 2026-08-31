# Kubernetes: Zero to Expert

> A free, interactive study guide that assumes you know nothing about containers, networking, YAML, clusters or the cloud — and takes you to designing and defending production systems.

**47 lessons · ~18 hours · 10 simulators · 12 labs · 73 runnable manifests · 150+ interview questions**

[**▶ Open the interactive site**](index.html) — best experience, with animations and progress tracking.
Reading on GitHub? Every lesson below is a normal Markdown file. Just start at lesson 1.

---

## Start here

| If you are... | Start at |
|---|---|
| Completely new to all of this | [Lesson 1 — Why Kubernetes Exists](lessons/01-beginner/01-why-kubernetes.md) |
| Comfortable with Docker already | [Lesson 4 — Architecture](lessons/01-beginner/04-architecture.md) |
| Able to deploy but not to debug | [Lesson 37 — Troubleshooting](lessons/03-advanced/37-troubleshooting.md) |
| Preparing for an interview | [Lesson 47 — Interview Prep](lessons/04-expert/47-interview.md) |
| Looking for something to copy | [Runnable manifests](manifests/README.md) |

---

## Curriculum

### Beginner — 13 lessons, ~4h

*Zero assumptions. What containers are, why Kubernetes exists, and how to run your first pod.*

| # | Lesson | What it covers | Time |
|---|---|---|---|
| 1 | [Why Kubernetes Exists](lessons/01-beginner/01-why-kubernetes.md) | The pain that created Kubernetes — told through a pizza shop that grew too fast. | 14m |
| 2 | [Containers & Docker Basics](lessons/01-beginner/02-containers-docker.md) | Images, layers, registries and why "it works on my machine" finally stopped being a problem. | 22m |
| 3 | [YAML — The Language of Kubernetes](lessons/01-beginner/03-yaml.md) | Indentation, lists, maps, multi-line strings, and the five YAML traps that bite everyone. | 16m |
| 4 | [Kubernetes Architecture](lessons/01-beginner/04-architecture.md) [▶ simulator](interactive/architecture.html) | Cluster, node, pod, container — and the control plane that keeps them all honest. | 20m |
| 5 | [Control Plane Deep Dive](lessons/01-beginner/05-control-plane.md) [▶ simulator](interactive/architecture.html) | API server, etcd, scheduler and controller manager — follow one request through all four. | 24m |
| 6 | [Worker Nodes: kubelet, kube-proxy, runtime](lessons/01-beginner/06-worker-nodes.md) | What actually runs on the machine that runs your code. | 18m |
| 7 | [Your First Cluster + kubectl](lessons/01-beginner/07-first-cluster.md) | Install kind, create a cluster, and learn the 20 kubectl commands you will use forever. | 26m |
| 8 | [Pods — The Atom of Kubernetes](lessons/01-beginner/08-pods.md) [▶ simulator](interactive/pod-lifecycle.html) | Why a pod is not a container, multi-container patterns, and the full pod lifecycle. | 24m |
| 9 | [ReplicaSets — Keeping N Copies Alive](lessons/01-beginner/09-replicasets.md) | The controller loop that makes self-healing real, and why you never create one by hand. | 14m |
| 10 | [Deployments](lessons/01-beginner/10-deployments.md) | The workload object you will use 90% of the time — plus its full YAML, line by line. | 22m |
| 11 | [Services & Cluster Networking](lessons/01-beginner/11-services.md) [▶ simulator](interactive/networking.html) | Pods die and change IP. Services are the stable address that makes that survivable. | 26m |
| 12 | [Namespaces](lessons/01-beginner/12-namespaces.md) | Virtual clusters inside one cluster — and the naming rules that trip up beginners. | 13m |
| 13 | [Labels, Selectors & Annotations](lessons/01-beginner/13-labels-selectors.md) | The string-matching glue that connects every object in Kubernetes to every other one. | 16m |

### Intermediate — 12 lessons, ~4h

*Real applications: traffic, config, storage, health, scheduling and safe releases.*

| # | Lesson | What it covers | Time |
|---|---|---|---|
| 14 | [Ingress — HTTP Routing at the Edge](lessons/02-intermediate/14-ingress.md) [▶ simulator](interactive/networking.html) | One load balancer, hundreds of services. Hosts, paths, TLS, rewrites and controllers. | 24m |
| 15 | [ConfigMaps](lessons/02-intermediate/15-configmaps.md) | Get configuration out of your image — env vars, files, subPath, and the reload gotcha. | 18m |
| 16 | [Secrets (and why base64 is not encryption)](lessons/02-intermediate/16-secrets.md) | Secret types, encryption at rest, external secret stores, and how to stop leaking them. | 20m |
| 17 | [Volumes](lessons/02-intermediate/17-volumes.md) | emptyDir, hostPath, projected volumes — where container data actually lives. | 20m |
| 18 | [PersistentVolumes, PVCs & StorageClasses](lessons/02-intermediate/18-pv-pvc.md) [▶ simulator](interactive/storage.html) | The claim-check pattern for storage, dynamic provisioning, and access modes explained. | 24m |
| 19 | [StatefulSets](lessons/02-intermediate/19-statefulsets.md) | Stable names, stable disks, ordered rollout — for databases and anything with identity. | 22m |
| 20 | [DaemonSets](lessons/02-intermediate/20-daemonsets.md) | One pod per node: log shippers, metrics agents, CNI plugins and node-level tooling. | 15m |
| 21 | [Jobs & CronJobs](lessons/02-intermediate/21-jobs-cronjobs.md) | Run-to-completion work: migrations, batch imports, and scheduled tasks that must not double-fire. | 20m |
| 22 | [Resource Requests, Limits & QoS](lessons/02-intermediate/22-resources.md) [▶ simulator](interactive/scheduler.html) | The single most misunderstood topic in Kubernetes — CPU throttling, OOMKill and QoS classes. | 24m |
| 23 | [Probes: Liveness, Readiness, Startup](lessons/02-intermediate/23-probes.md) [▶ simulator](interactive/probes.html) | Three probes, three completely different jobs. Get this wrong and you cause your own outage. | 22m |
| 24 | [Rolling Updates & Rollbacks](lessons/02-intermediate/24-rollouts.md) [▶ simulator](interactive/rollout.html) | maxSurge, maxUnavailable, revision history — and how to undo a bad release in 5 seconds. | 22m |
| 25 | [Scheduling: Affinity, Taints & Spread](lessons/02-intermediate/25-scheduling.md) [▶ simulator](interactive/scheduler.html) | How pods choose nodes — nodeSelector, affinity, taints/tolerations, topology spread. | 26m |

### Advanced — 14 lessons, ~6h

*Scaling, security, packaging and observability — the things that separate hobby from production.*

| # | Lesson | What it covers | Time |
|---|---|---|---|
| 26 | [Horizontal Pod Autoscaling](lessons/03-advanced/26-hpa.md) [▶ simulator](interactive/hpa.html) | The HPA formula, custom metrics, scaling behaviour, and why your HPA is flapping. | 24m |
| 27 | [VPA, Cluster Autoscaler, Karpenter & KEDA](lessons/03-advanced/27-autoscaling-more.md) | Scaling the pods, the nodes, and scaling on queue depth instead of CPU. | 24m |
| 28 | [RBAC — Who Can Do What](lessons/03-advanced/28-rbac.md) [▶ simulator](interactive/rbac.html) | Verbs, resources, Roles vs ClusterRoles, bindings, and how to debug "Forbidden". | 26m |
| 29 | [ServiceAccounts & Cloud Identity (IRSA)](lessons/03-advanced/29-serviceaccounts.md) | How a pod proves who it is — to the API server and to AWS/GCP/Azure. | 20m |
| 30 | [Network Policies](lessons/03-advanced/30-network-policies.md) | Default-allow is the real default. Here is how to build a zero-trust pod network. | 22m |
| 31 | [Pod Security: securityContext & Admission](lessons/03-advanced/31-pod-security.md) | runAsNonRoot, dropped capabilities, seccomp, read-only root — the exact hardening this repo ships. | 26m |
| 32 | [Helm — Basics to Advanced](lessons/03-advanced/32-helm.md) | Charts, values, templates, hooks, subcharts, library charts and release management. | 28m |
| 33 | [Kustomize](lessons/03-advanced/33-kustomize.md) | Bases, overlays and patches — templating without templates. When to pick it over Helm. | 20m |
| 34 | [Observability I — Logs](lessons/03-advanced/34-logging.md) | stdout, node agents, structured logs, and why your logs vanish when a pod restarts. | 20m |
| 35 | [Observability II — Prometheus & Grafana](lessons/03-advanced/35-metrics.md) | The pull model, PromQL you will actually use, exporters, recording rules and alerts. | 28m |
| 36 | [Observability III — Tracing & SLOs](lessons/03-advanced/36-tracing.md) | OpenTelemetry, spans, context propagation, and turning signals into service objectives. | 18m |
| 37 | [Troubleshooting Kubernetes](lessons/03-advanced/37-troubleshooting.md) [▶ simulator](interactive/troubleshoot.html) | A decision tree for every pod state, plus 20 real failures with their exact fixes. | 34m |
| 38 | [CI/CD with Kubernetes](lessons/03-advanced/38-cicd.md) | Build, scan, push, deploy — pipeline anatomy, image tagging strategy and safe promotion. | 24m |
| 39 | [GitOps: Argo CD, Flux & Devtron](lessons/03-advanced/39-gitops.md) | Git as the only source of truth. Pull vs push, drift detection, sync waves and app-of-apps. | 24m |

### Expert — 8 lessons, ~4h

*How large fleets are actually run: HA, DR, cost, multi-env, and a real 279-service case study.*

| # | Lesson | What it covers | Time |
|---|---|---|---|
| 40 | [Production Deployment Patterns](lessons/04-expert/40-production-patterns.md) | PDBs, anti-affinity, graceful shutdown, preStop hooks, and the pre-flight checklist. | 28m |
| 41 | [High Availability](lessons/04-expert/41-high-availability.md) | HA control plane, etcd quorum, multi-AZ, and where single points of failure actually hide. | 24m |
| 42 | [Disaster Recovery](lessons/04-expert/42-disaster-recovery.md) | RTO/RPO, etcd backups, Velero, cluster rebuild, and testing the restore you never tested. | 24m |
| 43 | [Cost Optimization](lessons/04-expert/43-cost.md) | Right-sizing, spot, bin-packing, night scaling, scale-to-zero — where the money leaks. | 26m |
| 44 | [Multi-Environment: dev, stage, prod](lessons/04-expert/44-multi-env.md) | Four models compared, promotion flows, config divergence, and keeping envs honest. | 22m |
| 45 | [End-to-End Security Hardening](lessons/04-expert/45-security-hardening.md) | Image scanning, admission control, supply chain, secrets, runtime and audit — one pass. | 28m |
| 46 | [Real-World Architecture Case Study](lessons/04-expert/46-architecture-real.md) | A 279-service EKS platform, dissected: catalog → template → render → apply. | 30m |
| 47 | [Interview Preparation](lessons/04-expert/47-interview.md) | 150+ questions from "what is a pod" to "design a multi-region platform" — with answers. | 45m |

---

## Beyond the lessons

| | | |
|---|---|---|
| 🎮 | [**Interactive Playground**](interactive/index.html) | Ten animated simulators for the concepts that are hardest to picture. |
| 🧪 | [**Hands-On Labs**](labs/README.md) | Twelve guided labs plus four mini-projects you build end to end. |
| ❓ | [**Quizzes**](quizzes/index.html) | Self-marking quizzes per level, with an explanation for every answer. |
| 🔧 | [**Debugging Practice**](labs/debugging-practice.md) | Fifteen broken clusters. Your job is to find out why. |
| ⌨️ | [**kubectl Cheat Sheet**](reference/cheatsheet.md) | Every command worth memorising, grouped by what you are trying to do. |
| 📖 | [**Glossary**](reference/glossary.md) | 180 terms in plain English, from Admission Controller to Workload. |
| 📦 | [**Runnable Manifests**](manifests/README.md) | Sixty commented YAML files you can kubectl apply right now. |
| 🏭 | [**Repo Case Study**](case-study/README.md) | How the reference production platform in this repo really works. |

---

## How to use this guide

1. **Read the lesson.** Plain-English explanation first, real analogy second, YAML explained line by line third. Nothing is assumed.
2. **Run the commands.** Every one shows what it does, why you would use it, and the output to expect. Type them — do not paste them.
3. **Play with the simulator.** When a concept is hard to picture — the scheduler, rolling updates, probes — there is an animation you can drive.
4. **Break something.** Each level ends with debugging practice: a broken cluster and no hints. This is the part that turns knowledge into skill.

You need a cluster for the labs. [Lesson 7](lessons/01-beginner/07-first-cluster.md) sets one up in five minutes with `kind`.

---

## Running the site locally

```bash
cd k8s-guide
python3 -m http.server 8080
# then open http://localhost:8080/
```

> The site fetches Markdown at runtime, which browsers block on `file://` URLs. A local server is required — or just read the `.md` files directly, which works everywhere.

---

## Licence and contributing

See the [README](README.md) for licence, publishing instructions and how to contribute.

---

*47 lessons. Zero to expert. Go build something.*
