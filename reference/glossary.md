# Glossary

[🏠 All Lessons](../index.md) · [← Cheat Sheet](cheatsheet.md)

Every term in plain English, with the lesson that covers it properly.

---

## A

**Admission controller** — Code that runs after authentication and authorisation but before an object is stored. *Mutating* controllers edit it (injecting a sidecar); *validating* ones accept or reject it. This is where policy lives. [45](../lesson.html?id=45-security-hardening)

**Affinity** — Rules expressing where a pod *wants* to go. `nodeAffinity` targets node labels; `podAffinity`/`podAntiAffinity` position pods relative to other pods. All are `IgnoredDuringExecution` — they never move a running pod. [25](../lesson.html?id=25-scheduling)

**Allocatable** — A node's capacity minus what the system reserves (kubelet, OS, eviction threshold). What pods can actually request. [6](../lesson.html?id=06-worker-nodes)

**Annotation** — Arbitrary key/value metadata, up to ~256 KB, **not** selectable. How third-party controllers (ingress, cert-manager, KEDA) are configured. [13](../lesson.html?id=13-labels-selectors)

**API group** — A namespace for API types: `""` (core: pods, services), `apps` (deployments), `batch` (jobs), `networking.k8s.io` (ingress). [3](../lesson.html?id=03-yaml)

**API server** — The only front door to the cluster, and the only writer to etcd. Every component talks to it and nothing else. [5](../lesson.html?id=05-control-plane)

**Argo CD** — A GitOps controller that continuously reconciles the cluster to match a Git repository. [39](../lesson.html?id=39-gitops)

---

## B

**BestEffort** — A QoS class for pods with no resource requests or limits. **Evicted first** under node pressure. [22](../lesson.html?id=22-resources)

**Blue/green** — Running two full versions and switching all traffic at once by changing a Service selector. Instant rollback, 2× resources. [24](../lesson.html?id=24-rollouts)

**Burn rate** — How fast you are consuming your error budget. Alerting on it, rather than on a fixed error threshold, is the single biggest alerting improvement most teams can make. [36](../lesson.html?id=36-tracing)

**Burstable** — A QoS class where some requests are set but do not equal limits. The normal case. [22](../lesson.html?id=22-resources)

---

## C

**Canary** — Sending a small percentage of traffic to a new version, widening as metrics stay healthy. ingress-nginx does it with two annotations. [24](../lesson.html?id=24-rollouts)

**Capability** — One slice of root's power (`NET_BIND_SERVICE`, `NET_RAW`, `SYS_ADMIN`). Drop `ALL` and add back only what you need — most web apps need none. [31](../lesson.html?id=31-pod-security)

**cgroups** — The Linux kernel feature that limits what a process can *use* (CPU, memory, I/O). The machinery behind resource limits. [2](../lesson.html?id=02-containers-docker)

**CNI** — Container Network Interface. The plugin that gives pods IPs and routes between them: Calico, Cilium, AWS VPC CNI, Flannel. Also decides whether NetworkPolicies work at all. [30](../lesson.html?id=30-network-policies)

**ClusterIP** — The default Service type: a stable virtual IP reachable only inside the cluster. About 95% of Services. [11](../lesson.html?id=11-services)

**ClusterRole** — Cluster-wide RBAC permissions. Can be bound cluster-wide *or* per namespace via a RoleBinding — the standard multi-tenant pattern. [28](../lesson.html?id=28-rbac)

**ConfigMap** — Non-secret configuration stored outside the image. Max 1 MiB. [15](../lesson.html?id=15-configmaps)

**Container** — A normal host process restricted by namespaces (what it *sees*) and cgroups (what it *uses*). Not a small virtual machine. [2](../lesson.html?id=02-containers-docker)

**containerd** — The default container runtime on virtually every cluster. Speaks CRI to the kubelet. [6](../lesson.html?id=06-worker-nodes)

**Control loop** — observe → compare → act, forever. The mechanism behind everything Kubernetes does. [1](../lesson.html?id=01-why-kubernetes)

**Control plane** — The cluster's brain: API server, etcd, scheduler, controller manager. [4](../lesson.html?id=04-architecture)

**Controller manager** — One binary running 30+ reconcile loops (Deployment, ReplicaSet, Node, Job, EndpointSlice…). [5](../lesson.html?id=05-control-plane)

**Cordon** — Marking a node unschedulable. New pods stay away; existing ones keep running. [6](../lesson.html?id=06-worker-nodes)

**CRD** — CustomResourceDefinition. Adds your own object kind to the API. How every operator extends Kubernetes.

**CRI** — Container Runtime Interface. The gRPC API the kubelet uses to talk to containerd/CRI-O. `dockershim`, the Docker adapter, was removed in 1.24 — **images are unaffected**. [6](../lesson.html?id=06-worker-nodes)

**CrashLoopBackOff** — Not an error; a state. The container keeps exiting and the kubelet is waiting (10s, 20s, 40s… capped at 5 min) before retrying. The real error is in `kubectl logs --previous`. [37](../lesson.html?id=37-troubleshooting)

---

## D

**DaemonSet** — Exactly one pod per node, automatically, including on nodes that do not exist yet. No `replicas` field. [20](../lesson.html?id=20-daemonsets)

**Deployment** — Manages ReplicaSets to change versions safely: rollout, rollback, history. What you write 90% of the time. [10](../lesson.html?id=10-deployments)

**Downward API** — Injecting a pod's own metadata (name, namespace, node, IP, resource limits) as env vars or files. [8](../lesson.html?id=08-pods)

**Drain** — Evicting all pods from a node, respecting PodDisruptionBudgets. Step two of cordon → drain → work → uncordon. [6](../lesson.html?id=06-worker-nodes)

---

## E

**eBPF** — A kernel technology letting programs run safely in kernel space. Powers Cilium's networking and Falco's runtime detection.

**EndpointSlice** — The live list of **ready** pod IPs behind a Service. **Check this first when a Service does not work** — an empty one means a selector mismatch or failing readiness. [11](../lesson.html?id=11-services)

**Ephemeral container** — A temporary debug container injected into a running pod, sharing its namespaces. The way into distroless images with no shell. [37](../lesson.html?id=37-troubleshooting)

**Error budget** — `100% − SLO`. At 99.9% over 30 days, 43 minutes. The currency of the reliability conversation. [36](../lesson.html?id=36-tracing)

**etcd** — The distributed key-value store holding all cluster state. Uses Raft consensus; quorum is `(N/2)+1`, which is why cluster sizes are odd. [5](../lesson.html?id=05-control-plane)

**Eviction** — The kubelet removing pods to reclaim node resources. Order: BestEffort → Burstable over-request → Guaranteed. [22](../lesson.html?id=22-resources)

**ExternalName** — A Service that is just a DNS CNAME to something outside the cluster. [11](../lesson.html?id=11-services)

---

## F

**Falco** — Runtime security detection via eBPF syscall monitoring. [45](../lesson.html?id=45-security-hardening)

**Finalizer** — A marker meaning "do not delete this until my controller cleans up". A finalizer whose controller is gone is why namespaces hang in `Terminating`. [12](../lesson.html?id=12-namespaces)

**Flux** — A GitOps toolkit of composable controllers, with built-in image update automation. [39](../lesson.html?id=39-gitops)

**fsGroup** — A GID applied to mounted volumes so a non-root process can write to them. The fix for "permission denied" after enabling `runAsNonRoot`. [31](../lesson.html?id=31-pod-security)

---

## G

**Gateway API** — Ingress's typed, portable successor. Native traffic splitting, header matching, and role separation (GatewayClass → Gateway → HTTPRoute). [14](../lesson.html?id=14-ingress)

**GitOps** — Git is the source of truth; an in-cluster agent continuously reconciles reality to match it. Pull, not push. [39](../lesson.html?id=39-gitops)

**Guaranteed** — A QoS class where requests equal limits for both CPU and memory. Evicted last. [22](../lesson.html?id=22-resources)

---

## H

**Headless Service** — `clusterIP: None`. DNS returns pod IPs directly instead of a virtual IP. Required by StatefulSets. [19](../lesson.html?id=19-statefulsets)

**Helm** — The package manager: charts, values, templates, release history, rollback. Best for distributing third-party software. [32](../lesson.html?id=32-helm)

**Histogram** — A Prometheus metric type exporting bucket counts, so percentiles can be correctly aggregated across pods. **Always prefer it over a summary.** [35](../lesson.html?id=35-metrics)

**HPA** — HorizontalPodAutoscaler. `desired = ceil(current × (currentMetric / targetMetric))`. Requires metrics-server and CPU requests. [26](../lesson.html?id=26-hpa)

**hostPath** — A volume mounting a directory from the node. Legitimate for node agents; a security risk and portability trap for application data. [17](../lesson.html?id=17-volumes)

---

## I — K

**Image** — A read-only stack of filesystem layers. The recipe; a container is the running instance. [2](../lesson.html?id=02-containers-docker)

**IMDS** — Instance Metadata Service (`169.254.169.254`). A pod reaching it can steal the **node's** IAM credentials, bypassing IRSA. Block it. [30](../lesson.html?id=30-network-policies)

**Informer** — The list-watch-cache-queue machinery every controller uses. Makes Kubernetes reactive and cheap. [5](../lesson.html?id=05-control-plane)

**Ingress** — HTTP routing rules (host + path → Service). Does nothing without an **Ingress controller** installed. [14](../lesson.html?id=14-ingress)

**Init container** — Runs to completion before app containers, one at a time, in order. Re-runs on every pod restart — which is why migrations belong in a Job. [8](../lesson.html?id=08-pods)

**IRSA** — IAM Roles for Service Accounts. A ServiceAccount gets its own AWS role via OIDC federation. No static keys. [29](../lesson.html?id=29-serviceaccounts)

**Karpenter** — A node autoscaler that provisions the right instance type per workload and continuously *consolidates* under-used nodes. Typically 20–40% cheaper than fixed node groups. [27](../lesson.html?id=27-autoscaling-more)

**KEDA** — Event-driven autoscaling from 60+ sources (SQS, Kafka lag, cron, Prometheus), including **scale to zero**. [27](../lesson.html?id=27-autoscaling-more)

**kubectl** — The CLI. Just an HTTP client for the API server. [7](../lesson.html?id=07-first-cluster)

**kubelet** — The node agent. The **only** thing that starts containers. Watches for pods assigned to its node, runs probes, reports status. [6](../lesson.html?id=06-worker-nodes)

**kube-proxy** — Programs each node's iptables/IPVS/eBPF rules so Service IPs route to pods. Runs as a DaemonSet. [6](../lesson.html?id=06-worker-nodes)

**Kustomize** — Patches plain YAML rather than templating it. Built into kubectl (`apply -k`). Its `configMapGenerator` hash solves the config-reload problem for free. [33](../lesson.html?id=33-kustomize)

**Kyverno** — A policy engine using Kubernetes-native YAML. Can both mutate (add defaults) and validate. [45](../lesson.html?id=45-security-hardening)

---

## L — N

**Label** — A short (≤63 char), indexed, **selectable** tag. The glue connecting nearly every object to every other. [13](../lesson.html?id=13-labels-selectors)

**Level-triggered** — Reconciling from *current state* rather than reacting to change events, so a missed event is self-correcting. The reason Kubernetes survives component restarts. [5](../lesson.html?id=05-control-plane)

**LimitRange** — Per-pod defaults, minimums, maximums and ratio limits within a namespace. Pair it with ResourceQuota. [12](../lesson.html?id=12-namespaces)

**Liveness probe** — "Am I fundamentally broken?" Failure **restarts the container**. Check the process only — **never** dependencies. [23](../lesson.html?id=23-probes)

**LoadBalancer** — A Service type that provisions a real cloud load balancer. ~$20/month each, which is why you use one Ingress instead. [11](../lesson.html?id=11-services)

**Loki** — A log store that indexes labels rather than full text. Cheap, but label cardinality must stay low. [34](../lesson.html?id=34-logging)

**maxSurge / maxUnavailable** — The two dials controlling a rolling update. Production default: `25%` / `0%`. [24](../lesson.html?id=24-rollouts)

**metrics-server** — Serves the metrics API for `kubectl top` and HPA. Required, and not installed by default. [26](../lesson.html?id=26-hpa)

**Multi-Attach error** — The signature of a Deployment with a PVC and replicas > 1. Use a StatefulSet. [18](../lesson.html?id=18-pv-pvc)

**Namespace (Kubernetes)** — A folder scoping names and providing a unit for quota, RBAC and deletion. **Not a security boundary.** [12](../lesson.html?id=12-namespaces)

**Namespace (Linux)** — The kernel feature isolating what a process can *see* (pid, net, mnt, uts, ipc, user). [2](../lesson.html?id=02-containers-docker)

**ndots** — The DNS resolver setting that makes names with fewer than N dots try each search domain first. The default of 5 causes **four** queries for every external hostname. [11](../lesson.html?id=11-services)

**NetworkPolicy** — Pod-level firewall rules. Opt-in, additive, and **silently ignored** by CNIs that do not implement them. [30](../lesson.html?id=30-network-policies)

**Node** — One machine that runs pods. [4](../lesson.html?id=04-architecture)

**NodePort** — A Service type opening a high port (30000–32767) on every node. [11](../lesson.html?id=11-services)

---

## O — Q

**OOMKilled** — The kernel killing a container that exceeded its memory limit. Exit code **137**. Logs stop abruptly with no stack trace. [22](../lesson.html?id=22-resources)

**OpenTelemetry** — The vendor-neutral standard for traces, metrics and logs. Auto-instrumentation covers most frameworks with no code changes. [36](../lesson.html?id=36-tracing)

**Operator** — A controller plus CRDs that automates a specific application (CloudNativePG, Strimzi). [39](../lesson.html?id=39-gitops)

**Pause container** — The trivial container holding a pod's network namespace open, so all containers share one IP. [6](../lesson.html?id=06-worker-nodes)

**PDB** — PodDisruptionBudget. Protects against **voluntary** disruption (drains, autoscaling, consolidation). Use a **percentage**, never a number equal to your replica count. [40](../lesson.html?id=40-production-patterns)

**Pod** — One or more containers sharing a network namespace, volumes and a lifecycle. The smallest schedulable unit. [8](../lesson.html?id=08-pods)

**Pod Security Admission** — Built-in enforcement of the `privileged` / `baseline` / `restricted` standards, applied as namespace labels. Adopt as warn → audit → enforce. [31](../lesson.html?id=31-pod-security)

**preStop hook** — A command run before SIGTERM. A `sleep 15` here closes the endpoint-removal race that causes 502s on every deploy. [40](../lesson.html?id=40-production-patterns)

**Prometheus** — The metrics system. **Pulls** from `/metrics` endpoints, which makes a failed scrape a health signal. [35](../lesson.html?id=35-metrics)

**PV / PVC** — PersistentVolume (the disk, cluster-scoped) and PersistentVolumeClaim (your request, namespaced). The claim-check pattern. [18](../lesson.html?id=18-pv-pvc)

**QoS class** — Guaranteed, Burstable or BestEffort. Derived from your requests and limits; determines eviction order. [22](../lesson.html?id=22-resources)

**Quorum** — `(N/2)+1` etcd members. Lose it and the cluster goes read-only — though running pods keep serving. [41](../lesson.html?id=41-high-availability)

---

## R — S

**Raft** — etcd's consensus algorithm. One leader, majority acknowledgement per write. [5](../lesson.html?id=05-control-plane)

**RBAC** — Role-Based Access Control. May *this subject* perform *this verb* on *this resource* in *this namespace*? Purely additive — **no deny rules**. [28](../lesson.html?id=28-rbac)

**Readiness probe** — "Can I serve *right now*?" Failure **removes the pod from Service endpoints**. No restart. Where dependency checks belong. [23](../lesson.html?id=23-probes)

**ReclaimPolicy** — What happens to a PV when its PVC is deleted. `Delete` (the cloud default) **destroys the disk**. Use `Retain` for anything you care about. [18](../lesson.html?id=18-pv-pvc)

**ReplicaSet** — Keeps N pods matching a label selector alive. Created by Deployments; never write one directly. [9](../lesson.html?id=09-replicasets)

**Requests vs limits** — Requests are what the **scheduler** reserves (and the only thing it looks at). Limits are what the **kernel** enforces. CPU over limit throttles; memory over limit kills. [22](../lesson.html?id=22-resources)

**ResourceQuota** — Caps the total resources and object counts in a namespace. [12](../lesson.html?id=12-namespaces)

**RTO / RPO** — Recovery Time Objective (how long recovery may take) and Recovery Point Objective (how much data you may lose). [42](../lesson.html?id=42-disaster-recovery)

**RWO / RWX / RWOP** — ReadWriteOnce (one **node**), ReadWriteMany (many nodes — needs file storage), ReadWriteOncePod (genuinely one pod). [18](../lesson.html?id=18-pv-pvc)

**Scheduler** — Filters nodes that cannot work, scores the survivors, and writes `spec.nodeName`. Looks at **requests**, never usage. [5](../lesson.html?id=05-control-plane)

**seccomp** — A syscall filter. `RuntimeDefault` blocks ~44 dangerous syscalls and should be on everywhere. [31](../lesson.html?id=31-pod-security)

**Secret** — Like a ConfigMap but base64-encoded, tmpfs-mounted and separately RBAC-controlled. **Not encrypted** without an EncryptionConfiguration. [16](../lesson.html?id=16-secrets)

**Selector** — A label query. How Services find pods, controllers find their children, and policies find their targets. Deployment selectors are **immutable**. [13](../lesson.html?id=13-labels-selectors)

**Service** — A stable name and virtual IP in front of a changing set of ready pods. [11](../lesson.html?id=11-services)

**ServiceAccount** — A pod's in-cluster identity. Modern tokens are time-, audience- and object-bound. Disable automounting where the app never calls the API. [29](../lesson.html?id=29-serviceaccounts)

**SLI / SLO / SLA** — Indicator (a measurement), Objective (your target), Agreement (a contract). [36](../lesson.html?id=36-tracing)

**StatefulSet** — For workloads with identity: stable ordinal names, per-pod PVCs, per-pod DNS, ordered rollout. [19](../lesson.html?id=19-statefulsets)

**StorageClass** — Provisioning rules: which CSI driver, what parameters, reclaim policy, and binding mode. Use `WaitForFirstConsumer`. [18](../lesson.html?id=18-pv-pvc)

**Startup probe** — "Have I finished booting?" Suppresses liveness and readiness until it passes once, so a slow boot cannot cause a crash loop. [23](../lesson.html?id=23-probes)

**subPath** — Mounts a single file into an existing directory without hiding the rest. **Never receives updates.** [15](../lesson.html?id=15-configmaps)

---

## T — Z

**Taint / toleration** — A taint makes a node repel pods; a toleration lets a pod ignore it. A toleration permits but does not *attract* — a dedicated pool needs taint **plus** toleration **plus** affinity. [25](../lesson.html?id=25-scheduling)

**Tail-based sampling** — Deciding which traces to keep *after* they complete, so you keep 100% of errors and slow requests. [36](../lesson.html?id=36-tracing)

**Topology spread constraints** — Even distribution across zones or hosts, controlled by `maxSkew`. Cheaper and safer than hard pod anti-affinity. [25](../lesson.html?id=25-scheduling)

**traceparent** — The W3C header carrying trace context between services. One service that drops it breaks the trace in two. [36](../lesson.html?id=36-tracing)

**Trivy** — An image, filesystem and cluster vulnerability scanner. Use `--ignore-unfixed` so the CI gate stays actionable. [45](../lesson.html?id=45-security-hardening)

**Velero** — Backup and restore for Kubernetes objects and volumes. `--namespace-mappings` lets you test restores safely. [42](../lesson.html?id=42-disaster-recovery)

**VPA** — VerticalPodAutoscaler. Recommends (or applies) better requests and limits. **Run it in `Off` mode as an advisor** — it typically identifies 30–50% of compute spend as recoverable. [27](../lesson.html?id=27-autoscaling-more)

**Volume** — Any directory that outlives the container or is shared between containers in a pod. [17](../lesson.html?id=17-volumes)

**WaitForFirstConsumer** — A StorageClass binding mode that provisions the disk *after* the pod is scheduled, so it lands in the right availability zone. Essential in multi-AZ clusters. [18](../lesson.html?id=18-pv-pvc)

**Workload** — Any object that runs pods: Deployment, StatefulSet, DaemonSet, Job, CronJob.

**YAML** — The configuration format. Spaces only, quote your strings, `|` keeps newlines and `>` folds them. [3](../lesson.html?id=03-yaml)

---

[🏠 All Lessons](../index.md) · [← Cheat Sheet](cheatsheet.md)
