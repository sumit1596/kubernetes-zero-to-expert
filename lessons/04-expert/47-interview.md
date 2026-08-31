# Lesson 47 — Interview Preparation

[← Previous: Real-World Architecture](46-architecture-real.md) · [All Lessons](../../index.md)

---

> **In one sentence:** 150+ questions from "what is a pod" to "design a platform for 300 services", each with the answer an interviewer is actually listening for.

**How to use this**

Read the question. **Answer it out loud before expanding the answer.** Speaking is a different skill from recognising, and interviews test speaking. If your answer differs from the one given, go back to the lesson linked beside it.

---

## Beginner (1–40)

<details><summary><strong>1. What is Kubernetes and what problem does it solve?</strong></summary>

A container orchestrator. It solves **coordination**: which machine runs what, restarting failures, scaling with load, service discovery, and releasing new versions without downtime. You declare desired state; control loops make reality match. *(Lesson [1](../01-beginner/01-why-kubernetes.md))*
</details>

<details><summary><strong>2. Container vs virtual machine?</strong></summary>

A VM virtualises hardware and boots a full guest OS — gigabytes, tens of seconds. A container is a **process on the host kernel**, isolated by namespaces (what it sees) and cgroups (what it uses) — megabytes, milliseconds. Containers share the kernel, so isolation is good but not absolute. *(Lesson [2](../01-beginner/02-containers-docker.md))*
</details>

<details><summary><strong>3. What is a pod, and why not just containers?</strong></summary>

The smallest schedulable unit: one or more containers sharing a network namespace (one IP), volumes, and a lifecycle. It exists because some containers must be inseparable — an app and its log shipper must be on the same node, share files, and die together. *(Lesson [8](../01-beginner/08-pods.md))*
</details>

<details><summary><strong>4. Name the control plane components and what each does.</strong></summary>

**kube-apiserver** — the only front door; authenticates, authorises, admits, validates, and is the only writer to etcd. **etcd** — the key-value store holding all state. **kube-scheduler** — assigns pods to nodes. **kube-controller-manager** — runs 30+ reconcile loops. **cloud-controller-manager** — provisions load balancers, disks, routes. *(Lesson [5](../01-beginner/05-control-plane.md))*
</details>

<details><summary><strong>5. What runs on a worker node?</strong></summary>

**kubelet** (the agent that starts containers and reports status), **kube-proxy** (programs iptables/IPVS so Service IPs route to pods), and a **container runtime** (containerd/CRI-O). *(Lesson [6](../01-beginner/06-worker-nodes.md))*
</details>

<details><summary><strong>6. Deployment vs ReplicaSet vs Pod?</strong></summary>

Pod runs containers. ReplicaSet keeps N pods alive. Deployment manages ReplicaSets to change versions safely — rollout, rollback, history. You write Deployments; the other two appear underneath. *(Lessons 8–10)*
</details>

<details><summary><strong>7. What is a Service and why do you need one?</strong></summary>

Pods get new IPs on every restart. A Service is a stable name and virtual IP in front of a changing set of ready pods, with load balancing. *(Lesson [11](../01-beginner/11-services.md))*
</details>

<details><summary><strong>8. ClusterIP, NodePort, LoadBalancer?</strong></summary>

ClusterIP — internal only, the default, ~95% of Services. NodePort — a high port (30000–32767) on every node. LoadBalancer — provisions a real cloud load balancer. They are cumulative: LoadBalancer ⊃ NodePort ⊃ ClusterIP. *(Lesson [11](../01-beginner/11-services.md))*
</details>

<details><summary><strong>9. `port` vs `targetPort`?</strong></summary>

`port` is what callers connect to on the Service; `targetPort` is the port the pod listens on. Decoupled so every service can expose 80 regardless of its internal port. *(Lesson [11](../01-beginner/11-services.md))*
</details>

<details><summary><strong>10. What is a namespace, and is it a security boundary?</strong></summary>

A folder that scopes names and provides a unit for quotas, RBAC and deletion. **It is not a security boundary** — traffic flows freely between namespaces and nodes are shared. Real isolation needs NetworkPolicies, quotas, and ideally a separate cluster. *(Lesson [12](../01-beginner/12-namespaces.md))*
</details>

<details><summary><strong>11. Labels vs annotations?</strong></summary>

Labels are short (63 chars), indexed, and **selectable** — they are the glue connecting objects. Annotations hold arbitrary metadata up to ~256 KB and are **not** selectable; they configure third-party controllers. *(Lesson [13](../01-beginner/13-labels-selectors.md))*
</details>

<details><summary><strong>12. What is `kubectl apply` doing that `create` is not?</strong></summary>

`create` fails if the object exists. `apply` creates or merges, storing your last-applied config in an annotation so it can compute a three-way diff and know which fields you own. Always use `apply` for anything in version control. *(Lesson [7](../01-beginner/07-first-cluster.md))*
</details>

<details><summary><strong>13. What fields does every Kubernetes object have?</strong></summary>

`apiVersion`, `kind`, `metadata`, `spec` — and `status`, which Kubernetes writes and you never do. *(Lesson [3](../01-beginner/03-yaml.md))*
</details>

<details><summary><strong>14. What is `kubectl explain` for?</strong></summary>

It reads the schema from **your** cluster and documents any field path — `kubectl explain pod.spec.containers.livenessProbe`. Always correct for your version, unlike a blog post. *(Lesson [3](../01-beginner/03-yaml.md))*
</details>

<details><summary><strong>15. What does a ConfigMap do, and what is its size limit?</strong></summary>

Stores non-secret configuration outside the image so one image runs everywhere. Limit **1 MiB** (an etcd object-size constraint). *(Lesson [15](../02-intermediate/15-configmaps.md))*
</details>

<details><summary><strong>16. Is a Secret encrypted?</strong></summary>

**No** — base64-encoded only. Encryption at rest requires an `EncryptionConfiguration` with a KMS provider, which is off by default. The real benefits over a ConfigMap are redacted CLI output, tmpfs mounts, and a separate RBAC noun. *(Lesson [16](../02-intermediate/16-secrets.md))*
</details>

<details><summary><strong>17. What is a DaemonSet for?</strong></summary>

Exactly one pod per node, automatically — log agents, metrics exporters, CNI, CSI node plugins. It has no `replicas` field; the node count is the replica count. *(Lesson [20](../02-intermediate/20-daemonsets.md))*
</details>

<details><summary><strong>18. Job vs CronJob?</strong></summary>

A Job runs pods until `completions` succeed, then stops. A CronJob creates Jobs on a cron schedule. `restartPolicy` must be `Never` or `OnFailure`, never `Always`. *(Lesson [21](../02-intermediate/21-jobs-cronjobs.md))*
</details>

<details><summary><strong>19. What is a StatefulSet and when do you need one?</strong></summary>

For workloads with identity: stable ordinal names (`db-0`), a per-pod PVC that follows the name, per-pod DNS via a headless Service, and ordered rollout. Needed for databases, Kafka, Zookeeper — anything whose members must be individually addressable. *(Lesson [19](../02-intermediate/19-statefulsets.md))*
</details>

<details><summary><strong>20. What is an Ingress, and why is it not enough on its own?</strong></summary>

A set of HTTP routing rules (host + path → Service). It does nothing without an **Ingress controller** — pods that read the rules and proxy traffic. Creating an Ingress with no controller installed is the most common beginner mistake. *(Lesson [14](../02-intermediate/14-ingress.md))*
</details>

<details><summary><strong>21. Why use an Ingress instead of `type: LoadBalancer` per service?</strong></summary>

Each LoadBalancer Service provisions a separate cloud load balancer at ~$20/month plus its own IP, certificate and DNS record. One Ingress controller behind a single load balancer serves unlimited services. *(Lesson [14](../02-intermediate/14-ingress.md))*
</details>

<details><summary><strong>22. What does `kubectl get pods` READY `0/1` with STATUS `Running` mean?</strong></summary>

The container is running but the **readiness probe is failing**, so the pod is excluded from Service endpoints and receives no traffic. *(Lesson [23](../02-intermediate/23-probes.md))*
</details>

<details><summary><strong>23. What is `CrashLoopBackOff`?</strong></summary>

Not an error — a state. The container keeps exiting and the kubelet is waiting (10s, 20s, 40s… capped at 5 minutes) before retrying. The real error is in `kubectl logs <pod> --previous`. *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>24. Why `--previous` on `kubectl logs`?</strong></summary>

The current container just started and has produced nothing. `--previous` shows the crashed instance's output — where the actual error is. *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>25. What does exit code 137 mean?</strong></summary>

128 + 9 = SIGKILL. Usually **OOMKilled** (memory limit exceeded), sometimes the grace period expiring on a process that ignored SIGTERM. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>26. What is an init container?</strong></summary>

Runs to completion before app containers, one at a time in order. For waiting on dependencies, fetching config, or setting volume permissions. Note it runs on **every** pod start, so it is wrong for database migrations. *(Lesson [8](../01-beginner/08-pods.md))*
</details>

<details><summary><strong>27. What is a sidecar?</strong></summary>

A helper container in the same pod adding a capability — a log shipper, a service-mesh proxy, a database tunnel. Kubernetes 1.29+ has native sidecars: an `initContainers` entry with `restartPolicy: Always`. *(Lesson [8](../01-beginner/08-pods.md))*
</details>

<details><summary><strong>28. Why can two containers in a pod talk over `localhost`?</strong></summary>

They share a network namespace, held open by the `pause` container. One IP, one loopback interface. They must use **different ports**. *(Lessons [6](../01-beginner/06-worker-nodes.md), [8](../01-beginner/08-pods.md))*
</details>

<details><summary><strong>29. What is `emptyDir` and what is its lifetime?</strong></summary>

Scratch space belonging to the **pod**. It survives a container restart but is deleted when the pod is removed — which happens on every deploy. *(Lesson [17](../02-intermediate/17-volumes.md))*
</details>

<details><summary><strong>30. What does a PVC do?</strong></summary>

Requests storage by size, access mode and class. It binds to a PV (usually dynamically provisioned) whose data survives pods, nodes and reschedules. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>31. What does `ReadWriteOnce` actually mean?</strong></summary>

One **node** may mount it read-write — not one pod. Two pods on the same node can both write. For a true single-writer guarantee, use `ReadWriteOncePod`. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>32. Why does YAML turn `NO` into `false`?</strong></summary>

YAML 1.1 treats `yes/no/true/false/on/off` as booleans. Bare `NO` (Norway) becomes `false`. Quote it. *(Lesson [3](../01-beginner/03-yaml.md))*
</details>

<details><summary><strong>33. Difference between `|` and `>` in YAML?</strong></summary>

`|` keeps newlines (use for scripts, config files, certificates). `>` folds them into spaces (use for prose). Using `>` on a shell script joins every line and breaks it. *(Lesson [3](../01-beginner/03-yaml.md))*
</details>

<details><summary><strong>34. What is a selector and why does it matter so much?</strong></summary>

A label query. Services find pods, ReplicaSets own pods, NetworkPolicies target pods — all by label matching. There are no pointers or foreign keys, which is why a one-character typo silently breaks everything. *(Lesson [13](../01-beginner/13-labels-selectors.md))*
</details>

<details><summary><strong>35. Why is a Deployment's selector immutable?</strong></summary>

Changing it would orphan the existing ReplicaSets and pods. To change it you must delete and recreate the Deployment — so never put anything volatile like a version in the selector. *(Lesson [13](../01-beginner/13-labels-selectors.md))*
</details>

<details><summary><strong>36. What is `kubectl port-forward` for?</strong></summary>

Tunnels a cluster Service or pod port to your laptop through the API server. For testing something with no public route. Not for production traffic. *(Lesson [7](../01-beginner/07-first-cluster.md))*
</details>

<details><summary><strong>37. How do you restart all pods of a Deployment safely?</strong></summary>

`kubectl rollout restart deployment/<name>`. It stamps a new annotation into the pod template, changing the template hash, triggering a normal rolling update. Deleting pods by hand is less safe. *(Lesson [10](../01-beginner/10-deployments.md))*
</details>

<details><summary><strong>38. What is `kubectl describe` most useful for?</strong></summary>

The **Events** section at the bottom — a plain-English narrative of everything that happened to the object. Beginners read the top and miss the answer. *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>39. What is the `pause` container?</strong></summary>

A trivial container that holds the pod's network and IPC namespaces open so all other containers can join them. Deliberately minimal so it never crashes. *(Lesson [6](../01-beginner/06-worker-nodes.md))*
</details>

<details><summary><strong>40. What happens when you run `kubectl apply -f deployment.yaml`?</strong></summary>

kubectl POSTs to the API server → authenticate → authorise (RBAC) → mutating admission → validating admission → write to etcd. Then, independently: the Deployment controller creates a ReplicaSet, the ReplicaSet controller creates Pods, the scheduler assigns nodes, the kubelet starts containers, the endpoint controller adds ready pods to Services, kube-proxy updates routing. Six control loops, none calling each other. *(Lesson [4](../01-beginner/04-architecture.md))*
</details>

---

## Intermediate (41–90)

<details><summary><strong>41. Requests vs limits?</strong></summary>

**Requests** are used by the scheduler to reserve capacity — it never looks at actual usage. **Limits** are enforced by the kernel via cgroups. CPU over limit → throttled. Memory over limit → OOMKilled. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>42. What are the QoS classes and why do they matter?</strong></summary>

**Guaranteed** (requests == limits for both CPU and memory), **Burstable** (some requests set), **BestEffort** (nothing set). Under node pressure the kubelet evicts BestEffort first, then Burstable pods exceeding their requests, then Guaranteed. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>43. Should you set CPU limits?</strong></summary>

Often no. CFS quota throttles you even when the node is idle, hurting latency-sensitive services, while CPU **requests** already give fair sharing under contention. Memory limits are essential (memory is incompressible). A defensible default: CPU request only; memory request **and** limit. Set CPU limits for untrusted or multi-tenant workloads. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>44. What is CPU throttling and how do you detect it?</strong></summary>

The kernel freezing your container once it exhausts its CFS quota within a 100ms period. Detect with `container_cpu_cfs_throttled_seconds_total / container_cpu_cfs_periods_total`, or `cat /sys/fs/cgroup/cpu.stat`. It causes latency spikes that are invisible in average CPU graphs. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>45. Explain the three probes.</strong></summary>

**Startup** — "finished booting?" Disables the other two until it passes. **Readiness** — "can I serve now?" Failure removes the pod from Service endpoints, no restart. **Liveness** — "am I fundamentally broken?" Failure restarts the container. *(Lesson [23](../02-intermediate/23-probes.md))*
</details>

<details><summary><strong>46. Why must a liveness probe never check the database?</strong></summary>

A 30-second database blip fails every pod's liveness probe, Kubernetes restarts every pod simultaneously, they cold-start and storm the recovering database, and it falls over again. You converted a blip into a self-sustaining outage. Dependencies belong in **readiness** — shed traffic, keep the process warm. *(Lesson [23](../02-intermediate/23-probes.md))*
</details>

<details><summary><strong>47. Why does a startup probe exist when `initialDelaySeconds` does?</strong></summary>

`initialDelaySeconds` forces a trade-off: long enough for a slow boot means long enough to be blind to a real hang. A startup probe gives a generous boot window and then hands over to a tight liveness probe. *(Lesson [23](../02-intermediate/23-probes.md))*
</details>

<details><summary><strong>48. Explain `maxSurge` and `maxUnavailable`.</strong></summary>

`maxSurge` — how many extra pods above `replicas` may exist during a rollout. `maxUnavailable` — how far below the desired count availability may drop. Production default: `maxSurge: 25%, maxUnavailable: 0%` — never lose capacity. Both zero is a deadlock. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>49. What triggers a rollout?</strong></summary>

Only a change to `spec.template`. Changing `replicas` scales without a rollout. Changing a ConfigMap's contents does **not** trigger one. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>50. Why is `kubectl rollout undo` instant?</strong></summary>

The previous ReplicaSet is retained at `replicas: 0`, so rollback just scales it back up. No image pull, no rebuild. Controlled by `revisionHistoryLimit`. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>51. Your rollout is stuck at "2 of 4 updated". Is the site down?</strong></summary>

No — with `maxUnavailable: 0%` Kubernetes cannot go below the desired available count, so old pods keep serving while the new ones fail readiness. The stall is the safety mechanism working. Investigate the new pods, then `rollout undo`. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>52. What are the five requirements for zero-downtime deploys?</strong></summary>

`maxUnavailable: 0%`; an honest readiness probe; a `preStop` hook; the app handling SIGTERM (with exec-form `CMD`); and enough capacity to surge. Plus backward-compatible migrations for anything with a database. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>53. Why is a `preStop: sleep 15` hook necessary?</strong></summary>

Endpoint removal and SIGTERM happen **in parallel**, and removal takes seconds to reach every node's kube-proxy. Without the pause, traffic is routed to a pod that has already stopped listening — connection-refused errors on every deploy. *(Lesson [40](./40-production-patterns.md))*
</details>

<details><summary><strong>54. Why does exec-form `CMD` matter?</strong></summary>

Shell form makes `/bin/sh` PID 1, and it does not forward SIGTERM. Your app never learns it should stop, gets SIGKILLed at the grace deadline, and drops in-flight requests on every deploy. *(Lesson [2](../01-beginner/02-containers-docker.md))*
</details>

<details><summary><strong>55. Blue/green vs canary?</strong></summary>

Blue/green runs two full versions and flips all traffic at once — instant cutover and rollback, 2× resources. Canary sends a small percentage to the new version and widens gradually — small blast radius, needs metrics to decide. *(Lesson [24](../02-intermediate/24-rollouts.md))*
</details>

<details><summary><strong>56. Taints vs affinity?</strong></summary>

Affinity is the pod saying "I want that node." A taint is the node saying "not you." A toleration lets a pod ignore a taint but does **not** attract it there. A dedicated node pool needs all three: taint the nodes, tolerate the taint, and use affinity to direct the pod. *(Lesson [25](../02-intermediate/25-scheduling.md))*
</details>

<details><summary><strong>57. What does `IgnoredDuringExecution` mean?</strong></summary>

Affinity is evaluated only at scheduling time. Relabelling a node never moves the pods already on it. The only mechanism that evicts running pods based on node state is a `NoExecute` **taint**. *(Lesson [25](../02-intermediate/25-scheduling.md))*
</details>

<details><summary><strong>58. Why can hard pod anti-affinity leave pods `Pending` forever?</strong></summary>

`required` anti-affinity on `kubernetes.io/hostname` allows at most one pod per node, capping replicas at the node count. Use `preferred`, or `topologySpreadConstraints`. *(Lesson [25](../02-intermediate/25-scheduling.md))*
</details>

<details><summary><strong>59. Explain topology spread constraints.</strong></summary>

`maxSkew` caps the difference in pod count between topology domains. `DoNotSchedule` is hard, `ScheduleAnyway` is a scoring preference. Production pattern: hard across **zones**, soft across **hosts**. *(Lesson [25](../02-intermediate/25-scheduling.md))*
</details>

<details><summary><strong>60. Explain the HPA formula.</strong></summary>

`desired = ceil(current × (currentMetric / targetMetric))`, with a ±10% tolerance band. Utilisation is a percentage of **requests**, not of node capacity. *(Lesson [26](../03-advanced/26-hpa.md))*
</details>

<details><summary><strong>61. Your HPA shows `<unknown>`. Why?</strong></summary>

Either metrics-server is not installed/healthy, or — more often — **the pods have no CPU request**, so a percentage of requests is undefined. *(Lesson [26](../03-advanced/26-hpa.md))*
</details>

<details><summary><strong>62. Why is memory a poor HPA metric?</strong></summary>

Adding replicas does not reduce per-pod memory for a fixed JVM heap or a warm cache. Utilisation stays high, you scale to `maxReplicas`, and because memory rarely falls you never scale back down. Scale on CPU, request rate, or queue depth. *(Lesson [26](../03-advanced/26-hpa.md))*
</details>

<details><summary><strong>63. Why do HPA and VPA conflict?</strong></summary>

HPA changes the *number* of pods based on per-pod utilisation; VPA changes the *size* of pods based on the same signal. Each one's action changes the other's input, and they oscillate. Split the signals, or run VPA in `Off` mode as an advisor. *(Lesson [27](../03-advanced/27-autoscaling-more.md))*
</details>

<details><summary><strong>64. Cluster Autoscaler vs Karpenter?</strong></summary>

Cluster Autoscaler scales predefined node groups. Karpenter provisions the right instance type per workload directly, is faster (~40s vs 1–3min), and continuously **consolidates** — replacing several under-used nodes with one right-sized one, typically saving 20–40%. *(Lesson [27](../03-advanced/27-autoscaling-more.md))*
</details>

<details><summary><strong>65. What is KEDA for?</strong></summary>

Event-driven autoscaling from 60+ sources (SQS, Kafka lag, Redis, Prometheus, cron), including **scale to zero**. It creates and drives an HPA underneath, handling the 0↔1 transition itself. Queue depth is a far better worker signal than CPU. *(Lesson [27](../03-advanced/27-autoscaling-more.md))*
</details>

<details><summary><strong>66. Explain RBAC's four objects.</strong></summary>

**Role** (namespaced permissions), **ClusterRole** (cluster-wide, or a reusable template), **RoleBinding** (grants in one namespace, may reference a ClusterRole), **ClusterRoleBinding** (grants cluster-wide). *(Lesson [28](../03-advanced/28-rbac.md))*
</details>

<details><summary><strong>67. Can RBAC deny something?</strong></summary>

No. RBAC is purely **additive** — the union of all matching rules. "Allow everything except X" must be done with an admission controller. *(Lesson [28](../03-advanced/28-rbac.md))*
</details>

<details><summary><strong>68. Why is `create pods` in a namespace so dangerous?</strong></summary>

A pod can mount **any Secret in its namespace**, so pod-create is equivalent to read access to all of them. With permissive Pod Security it is worse — `privileged`, `hostPID`, or `hostPath: /` gives control of the node. *(Lesson [28](../03-advanced/28-rbac.md))*
</details>

<details><summary><strong>69. Someone has `get pods` but `kubectl logs` fails. Why?</strong></summary>

Logs are a **subresource**: `pods/log`. Add it to `resources`. Same for `pods/exec` and `deployments/scale`. *(Lesson [28](../03-advanced/28-rbac.md))*
</details>

<details><summary><strong>70. What is a ServiceAccount?</strong></summary>

A pod's in-cluster identity, named `system:serviceaccount:<ns>:<name>`. Modern tokens are projected and **time-, audience- and object-bound**. Give each workload its own; disable automounting where the app never calls the API. *(Lesson [29](../03-advanced/29-serviceaccounts.md))*
</details>

<details><summary><strong>71. What is IRSA and why is it better than a node IAM role?</strong></summary>

IAM Roles for Service Accounts: the cluster signs a JWT, AWS IAM trusts the cluster's OIDC issuer, and the SDK exchanges the JWT for temporary credentials. A **node** IAM role is inherited by every pod on that node; IRSA scopes permissions to one ServiceAccount. *(Lesson [29](../03-advanced/29-serviceaccounts.md))*
</details>

<details><summary><strong>72. What is the classic IRSA misconfiguration?</strong></summary>

Using `StringLike` with a wildcard `system:serviceaccount:*:*` in the trust policy — any ServiceAccount in any namespace can then assume the role. Use `StringEquals` on the exact subject, and pin `:aud`. *(Lesson [29](../03-advanced/29-serviceaccounts.md))*
</details>

<details><summary><strong>73. What is the default network policy in Kubernetes?</strong></summary>

There isn't one — **every pod can reach every other pod in every namespace**. NetworkPolicies are opt-in, and are silently ignored if your CNI does not implement them. *(Lesson [30](../03-advanced/30-network-policies.md))*
</details>

<details><summary><strong>74. You apply a deny-all NetworkPolicy and nothing changes. Why?</strong></summary>

Your CNI does not enforce NetworkPolicy — Flannel, kindnet, or AWS VPC CNI without its policy agent. The object is stored, nothing enforces it, and there is no warning. Always verify with an actual connectivity test. *(Lesson [30](../03-advanced/30-network-policies.md))*
</details>

<details><summary><strong>75. Everything breaks after a default-deny-egress. What did you forget?</strong></summary>

**DNS.** Allow UDP and TCP port 53 to CoreDNS. Applications report "name not known" and timeouts with no mention of network policy. *(Lesson [30](../03-advanced/30-network-policies.md))*
</details>

<details><summary><strong>76. What is the missing-dash NetworkPolicy bug?</strong></summary>

Two `from` entries (each with a dash) are **OR**ed; one entry containing both a `namespaceSelector` and a `podSelector` is **AND**ed. The dash makes the rule far more permissive than intended, and it fails open. *(Lesson [30](../03-advanced/30-network-policies.md))*
</details>

<details><summary><strong>77. What does `runAsNonRoot: true` do?</strong></summary>

The kubelet **refuses to start** the container if it would run as UID 0. It requires the image to cooperate — `USER 1001` (numeric, so the kubelet can validate it). *(Lesson [31](../03-advanced/31-pod-security.md))*
</details>

<details><summary><strong>78. What should every container's securityContext contain?</strong></summary>

`runAsNonRoot: true`, a non-root `runAsUser`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `readOnlyRootFilesystem: true` (with `emptyDir` for writable paths), and `seccompProfile: RuntimeDefault`. *(Lesson [31](../03-advanced/31-pod-security.md))*
</details>

<details><summary><strong>79. What are the Pod Security Standards, and how do you adopt them?</strong></summary>

`privileged`, `baseline`, `restricted` — applied as namespace labels in `enforce`, `audit` or `warn` mode. Safe adoption: `warn` → `audit` → `enforce: baseline` → `enforce: restricted`. *(Lesson [31](../03-advanced/31-pod-security.md))*
</details>

<details><summary><strong>80. Helm vs Kustomize?</strong></summary>

Helm templates with `{{ }}` and adds packaging, versioning and release history — right for distributing third-party software. Kustomize patches plain YAML with no templating — right for your own manifests, and built into kubectl. Common answer: Helm for third-party, Kustomize for yours. *(Lessons [32](../03-advanced/32-helm.md), [33](../03-advanced/33-kustomize.md))*
</details>

<details><summary><strong>81. What is the most valuable Helm flag?</strong></summary>

`--atomic` — automatically rolls back on any upgrade failure. Without it, a failed upgrade leaves a half-applied release that blocks the next one. Pair with `--wait`. *(Lesson [32](../03-advanced/32-helm.md))*
</details>

<details><summary><strong>82. What does Kustomize's `configMapGenerator` solve?</strong></summary>

It appends a **content hash to the ConfigMap's name** and rewrites every reference. Changing config changes the name, which changes the pod spec, which triggers a rolling update — solving the config-reload problem automatically. *(Lesson [33](../03-advanced/33-kustomize.md))*
</details>

<details><summary><strong>83. Why does `commonLabels` break existing Deployments?</strong></summary>

It injects into `spec.selector.matchLabels`, which is immutable. Use the newer `labels:` field with `includeSelectors: false`. *(Lesson [33](../03-advanced/33-kustomize.md))*
</details>

<details><summary><strong>84. Why must applications log to stdout?</strong></summary>

A file inside the container lives in the ephemeral writable layer and is destroyed on restart, and nothing collects it. stdout is captured by the runtime, written to a known node path, and shipped by the node agent — no volumes, no `hostPath`. *(Lesson [34](../03-advanced/34-logging.md))*
</details>

<details><summary><strong>85. Why are structured logs better?</strong></summary>

They are queryable and aggregatable. Critically, keep `msg` **constant** and put variables in fields — `"payment failed"` with `order_id: 98765`, not `"payment failed for order 98765"`, which creates a unique message per order and destroys grouping. *(Lesson [34](../03-advanced/34-logging.md))*
</details>

<details><summary><strong>86. Why must Loki labels be low-cardinality?</strong></summary>

Each unique label combination creates a separate stream with its own index and chunks. A `user_id` label produces millions of streams and makes Loki unusable. Put identifiers in the log body and filter at query time. *(Lesson [34](../03-advanced/34-logging.md))*
</details>

<details><summary><strong>87. Why does Prometheus pull rather than push?</strong></summary>

A failed scrape *is* a health signal (`up`); service discovery via the API server means new pods are scraped automatically; there is no per-app agent config; and you can curl the endpoint to see exactly what Prometheus sees. *(Lesson [35](../03-advanced/35-metrics.md))*
</details>

<details><summary><strong>88. Histogram vs summary?</strong></summary>

A summary computes quantiles inside each pod, and **percentiles cannot be averaged** — the mean of ten pods' p99 is a meaningless number. A histogram exports raw bucket counts so `histogram_quantile()` computes a correct aggregate. Always prefer histograms. *(Lesson [35](../03-advanced/35-metrics.md))*
</details>

<details><summary><strong>89. Why always wrap counters in `rate()`?</strong></summary>

A counter's raw value is a cumulative total since process start and resets on restart. `rate()` gives a per-second rate over a window and handles resets. Use a window at least 4× the scrape interval. *(Lesson [35](../03-advanced/35-metrics.md))*
</details>

<details><summary><strong>90. Why alert on symptoms rather than causes?</strong></summary>

Error rate and latency mean users are affected — always worth paging. High CPU may have no user impact, and may be absent during real incidents (a deadlocked service uses no CPU). Use causes for diagnosis, symptoms for alerting. And put `for:` on every alert. *(Lesson [35](../03-advanced/35-metrics.md))*
</details>

---

## Advanced (91–130)

<details><summary><strong>91. Walk me through debugging a pod stuck in `Pending`.</strong></summary>

`kubectl describe pod` → Events. The `FailedScheduling` message is a per-node diagnosis: `Insufficient cpu/memory` (requests too high or cluster full), `untolerated taint` (add a toleration), `didn't match node affinity` (fix labels/selector), `volume node affinity conflict` (AZ mismatch — use `WaitForFirstConsumer`), `too many pods` (node pod limit). **No events at all means the scheduler is not running.** *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>92. Your Service returns nothing. Walk me through it.</strong></summary>

1. Does the Service exist? 2. **Does it have endpoints?** (`kubectl get endpointslices`) 3. Does the selector match the pod labels exactly? 4. Are the pods Ready? 5. Is `targetPort` what the app binds? 6. Test from a netshoot pod — **curl the pod IP directly**: if that works and the Service does not, the problem is the Service; if both fail, the problem is the app. *(Lesson [11](../01-beginner/11-services.md))*
</details>

<details><summary><strong>93. 502 vs 503 from an ingress controller?</strong></summary>

**503** — no backend to try; the Service has zero endpoints. A Kubernetes problem (selector or readiness). **502** — a backend was tried and refused or reset. An application problem. That distinction halves your search space immediately. *(Lesson [14](../02-intermediate/14-ingress.md))*
</details>

<details><summary><strong>94. What is the `Multi-Attach error` and what causes it?</strong></summary>

A `ReadWriteOnce` volume cannot attach to a second node. It is the signature of a **Deployment with a PVC and replicas > 1** — all replicas share one PVC. The fix is a StatefulSet with `volumeClaimTemplates`. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>95. Why should StorageClasses use `WaitForFirstConsumer`?</strong></summary>

With `Immediate`, the volume is created in an arbitrary zone and the pod may be scheduled in a different one — a permanent `volume node affinity conflict`. `WaitForFirstConsumer` schedules the pod first, then provisions the disk where it landed. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>96. What happens if you delete a PVC?</strong></summary>

With `reclaimPolicy: Delete` (the default on most clouds) the PV **and the underlying cloud disk are destroyed**, with no prompt and no undo. Production data belongs on a `Retain` class. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>97. A `Released` PV will not bind to a new PVC. Why?</strong></summary>

It still holds a `claimRef` for the deleted PVC. `kubectl patch pv <name> -p '{"spec":{"claimRef":null}}'` returns it to `Available`. *(Lesson [18](../02-intermediate/18-pv-pvc.md))*
</details>

<details><summary><strong>98. Why is a namespace stuck `Terminating`?</strong></summary>

An object inside carries a **finalizer** whose controller is gone (an uninstalled operator, a dead webhook). Find what remains with `kubectl api-resources --verbs=list --namespaced -o name | xargs -n1 kubectl get -n <ns>`. Force-removing finalizers orphans real cloud resources. *(Lesson [12](../01-beginner/12-namespaces.md))*
</details>

<details><summary><strong>99. What does a PodDisruptionBudget protect against?</strong></summary>

**Voluntary** disruption only — drains, autoscaler scale-down, consolidation, evictions. Not node crashes. `minAvailable` equal to your replica count deadlocks every drain; use a percentage. Add `unhealthyPodEvictionPolicy: AlwaysAllow`. *(Lesson [40](./40-production-patterns.md))*
</details>

<details><summary><strong>100. Walk me through graceful pod termination.</strong></summary>

Pod marked Terminating → removed from EndpointSlice **and** `preStop` starts, in parallel → SIGTERM to PID 1 → up to `terminationGracePeriodSeconds` → SIGKILL (137). The race between endpoint removal and SIGTERM is why a `preStop` sleep is required. *(Lessons [8](../01-beginner/08-pods.md), [40](./40-production-patterns.md))*
</details>

<details><summary><strong>101. How long between a node dying and its pods running elsewhere?</strong></summary>

About **5.5 minutes**: ~40s to mark the node `NotReady`, then a 300s `NoExecute` toleration before pods are evicted. Deliberate, so a network blip does not cause a cluster-wide reshuffle. Run more replicas across nodes rather than shortening it. *(Lesson [5](../01-beginner/05-control-plane.md))*
</details>

<details><summary><strong>102. Why is etcd quorum `(N/2)+1` and why odd sizes?</strong></summary>

A majority must acknowledge each write. 4 members tolerate 1 failure — the same as 3 — while adding latency and cost. 5 tolerate 2. Also, no single failure domain may hold a majority: 5 members split 3/2 across two AZs is *worse* than 3 spread 1/1/1. *(Lessons [5](../01-beginner/05-control-plane.md), [41](./41-high-availability.md))*
</details>

<details><summary><strong>103. What happens when etcd loses quorum?</strong></summary>

It goes read-only. `kubectl get` works, writes fail, no scheduling, no self-healing. **Running pods keep serving traffic** — which buys you recovery time. *(Lesson [41](./41-high-availability.md))*
</details>

<details><summary><strong>104. What is level-triggered reconciliation and why does it matter?</strong></summary>

Controllers re-read **current state** and close the gap, rather than reacting to change notifications. A missed event is therefore self-correcting, which is why components can restart safely and why Kubernetes is resilient. *(Lesson [5](../01-beginner/05-control-plane.md))*
</details>

<details><summary><strong>105. Describe the admission chain.</strong></summary>

Authenticate → authorise → **mutating** admission → **validating** admission → schema validation → persist. Mutation runs first so an injected sidecar can still be validated by policy. *(Lesson [5](../01-beginner/05-control-plane.md))*
</details>

<details><summary><strong>106. Why is a validating webhook an availability risk?</strong></summary>

With `failurePolicy: Fail`, if the webhook pods are down **nothing can be created** — including the pods that would restore the webhook. Mitigate with 3+ replicas, a PDB, short timeouts, excluding `kube-system`, and preferring native `ValidatingAdmissionPolicy` for simple rules. *(Lesson [45](./45-security-hardening.md))*
</details>

<details><summary><strong>107. Why combine mutation with validation in policy?</strong></summary>

Validation alone forces every team to rewrite manifests before deploying, generating resistance and exceptions. Mutation adds safe defaults automatically so the secure path is the default; validation catches the rest. *(Lesson [45](./45-security-hardening.md))*
</details>

<details><summary><strong>108. What is GitOps and why is pull better than push?</strong></summary>

Git is the source of truth; an in-cluster agent reconciles continuously. Pull means **cluster credentials never leave the cluster** (CI is a heavily attacked surface), plus continuous drift detection and a Git-based audit trail. *(Lesson [39](../03-advanced/39-gitops.md))*
</details>

<details><summary><strong>109. What breaks when you combine GitOps with an HPA?</strong></summary>

The HPA sets `replicas`, the agent resets it to the Git value, the HPA scales again — permanent churn. Add `/spec/replicas` to `ignoreDifferences` and omit `replicas` from the committed manifest. *(Lesson [39](../03-advanced/39-gitops.md))*
</details>

<details><summary><strong>110. What does `selfHeal` do, and when is it a problem?</strong></summary>

Reverts any manual cluster change to match Git. During an incident your emergency `kubectl scale` gets undone. The fix goes in Git — or you pause auto-sync first. *(Lesson [39](../03-advanced/39-gitops.md))*
</details>

<details><summary><strong>111. Why deploy by git SHA rather than `:latest`?</strong></summary>

With `:latest` the pod template string never changes, so `kubectl apply` performs **no rollout at all** — your deploy silently does nothing. And two pods created at different times under the same tag can run different code. *(Lesson [38](../03-advanced/38-cicd.md))*
</details>

<details><summary><strong>112. Your pipeline is green but production is down. What is missing?</strong></summary>

`kubectl rollout status --timeout` (which exits non-zero on failure) and an automatic `rollout undo` on failure. `kubectl apply` returns success the instant the object is accepted, long before any pod is Ready. *(Lesson [38](../03-advanced/38-cicd.md))*
</details>

<details><summary><strong>113. Why must migrations run before the Deployment update, and be backward-compatible?</strong></summary>

During a rolling update old and new pods run **simultaneously** against one database. New code needs the new schema, so migrate first; old code must still work, so use expand/contract — add, backfill, switch reads, and only drop the old shape in a *later* release. *(Lesson [21](../02-intermediate/21-jobs-cronjobs.md))*
</details>

<details><summary><strong>114. Why should CI never have `cluster-admin`?</strong></summary>

CI is attacked constantly — fork pull requests, dependency compromise, leaked tokens. Scope the ServiceAccount to updating specific Deployments in one namespace, use OIDC federation so there is no long-lived key, and require approval for production. *(Lesson [38](../03-advanced/38-cicd.md))*
</details>

<details><summary><strong>115. What is `ndots:5` and why change it?</strong></summary>

Names with fewer than 5 dots try every search domain first, so `api.stripe.com` triggers **4 DNS queries instead of 1**. Setting `ndots: 1` removes the amplification for external calls while bare Service names (0 dots) still resolve normally. *(Lesson [11](../01-beginner/11-services.md))*
</details>

<details><summary><strong>116. Why is Service load balancing sometimes very uneven?</strong></summary>

kube-proxy balances **per connection**, randomly. Long-lived connections — HTTP keep-alive, gRPC, database pools — pin to one pod and stay. Fix with client-side load balancing, a service mesh, or periodic connection recycling. *(Lesson [6](../01-beginner/06-worker-nodes.md))*
</details>

<details><summary><strong>117. What is a headless Service for?</strong></summary>

`clusterIP: None` — DNS returns pod IPs directly instead of a virtual IP. Required by StatefulSets for per-pod DNS records, and used for client-side load balancing. *(Lessons [11](../01-beginner/11-services.md), [19](../02-intermediate/19-statefulsets.md))*
</details>

<details><summary><strong>118. Why does `OrderedReady` sometimes make a StatefulSet worse?</strong></summary>

Pod N waits for pod N-1 to be Ready. If pod 0 is unhealthy, pods 1..N are **never created**. Use `Parallel` unless your system genuinely requires ordered bootstrap. *(Lesson [19](../02-intermediate/19-statefulsets.md))*
</details>

<details><summary><strong>119. You scale a StatefulSet from 5 to 2. What are you still paying for?</strong></summary>

All **five** PVCs — they are retained so scaling back up restores the data. Set `persistentVolumeClaimRetentionPolicy.whenScaled: Delete` if that is what you want. *(Lesson [19](../02-intermediate/19-statefulsets.md))*
</details>

<details><summary><strong>120. Why must DaemonSet resource requests be small?</strong></summary>

They are reserved on **every** node. A 500m request across 100 nodes permanently removes 50 cores from schedulable capacity. Also give them `priorityClassName: system-node-critical` so the autoscaler cannot evict them. *(Lesson [20](../02-intermediate/20-daemonsets.md))*
</details>

<details><summary><strong>121. How do you debug a distroless container with no shell?</strong></summary>

`kubectl debug -it <pod> --image=nicolaka/netshoot --target=<container>`. The ephemeral container joins the target's network namespace (and with `--share-processes`, its PIDs), giving you a full toolbox against an image that has none. *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>122. Explain `fsGroup`.</strong></summary>

The kubelet chowns mounted volumes to this GID so a non-root process can write to them. The usual fix for "permission denied" after enabling `runAsNonRoot`. Add `fsGroupChangePolicy: OnRootMismatch` to avoid chowning millions of files on every start. *(Lesson [31](../03-advanced/31-pod-security.md))*
</details>

<details><summary><strong>123. Why does a Go service get throttled on a big node?</strong></summary>

`GOMAXPROCS` defaults to the CPU count Go sees, and `/proc/cpuinfo` in a container reports the **node's** cores, not your quota. Go spawns 64 threads, burns the CFS quota instantly in parallel, and freezes. Set `GOMAXPROCS`, or use `automaxprocs`. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>124. Why use `container_memory_working_set_bytes` rather than `usage_bytes`?</strong></summary>

`usage_bytes` includes reclaimable page cache, so it looks alarmingly high and leads to 2–3× over-provisioning. Working set is what the OOM killer actually considers. *(Lesson [22](../02-intermediate/22-resources.md))*
</details>

<details><summary><strong>125. What is an error budget and why is it useful?</strong></summary>

`100% − SLO`. At 99.9% over 30 days that is 43 minutes. Budget remaining → ship features. Budget exhausted → freeze and fix reliability. It replaces an unwinnable argument with a number both engineering and product agreed to in advance. *(Lesson [36](../03-advanced/36-tracing.md))*
</details>

<details><summary><strong>126. Why alert on burn rate rather than a fixed error threshold?</strong></summary>

A static threshold either pages on 30-second blips or misses a slow leak consuming your whole quarter's budget. Burn rate asks "at this pace, when do we run out?" — a fast burn pages, a slow burn opens a ticket. *(Lesson [36](../03-advanced/36-tracing.md))*
</details>

<details><summary><strong>127. Why is tail-based trace sampling better than head-based?</strong></summary>

Head-based decides before knowing the outcome, so 1% sampling keeps 1% of your **errors** — exactly the traces you need. Tail-based buffers the complete trace and keeps 100% of errors and slow requests plus a small sample of the rest. *(Lesson [36](../03-advanced/36-tracing.md))*
</details>

<details><summary><strong>128. Why does a trace appear truncated?</strong></summary>

A service did not propagate the `traceparent` header, so downstream started a new trace. Usual culprits: message queues (context must go in message attributes), background jobs, custom thread pools, hand-rolled HTTP clients. *(Lesson [36](../03-advanced/36-tracing.md))*
</details>

<details><summary><strong>129. What is the highest-value runtime security detection?</strong></summary>

A pod contacting the cloud metadata endpoint `169.254.169.254`. Legitimate apps essentially never do (SDKs use the IRSA path); attackers reach for it immediately to steal node IAM credentials. Very low false-positive rate. Also block it with a NetworkPolicy and enforce IMDSv2. *(Lesson [45](./45-security-hardening.md))*
</details>

<details><summary><strong>130. What is the single biggest source of cloud waste in a Kubernetes cluster?</strong></summary>

**Over-provisioned resource requests.** The scheduler reserves by request, not usage, so a pod requesting 2 cores and using 0.1 blocks 2 cores. Typical clusters request 3–5× what they use. Right-sizing from VPA recommendations typically recovers 30–50% of compute spend. *(Lesson [43](./43-cost.md))*
</details>

---

## Expert / scenario (131–160)

<details><summary><strong>131. Design a platform for 300 microservices.</strong></summary>

**Catalog-driven.** One YAML entry per service (image, port, resources, scaling, hosts, node pool), validated by a JSON Schema in CI. A Helm **library chart** owned by the platform team renders Deployment, Service, Ingress, HPA, PDB, NetworkPolicy and securityContext from it. An Argo CD **ApplicationSet** generates one Application per catalog entry.

Karpenter for nodes, KEDA + HPA for pods, External Secrets for credentials, managed services for data. One nginx ingress controller. Prometheus/Loki/Tempo for observability, with `team` and `cost-center` labels feeding OpenCost.

**The key insight:** the platform's interface should express *intent* (`security_context: true`, `node_type: memory`) and hide implementation, so one commit improves 300 services. *(Lesson [46](./46-architecture-real.md))*
</details>

<details><summary><strong>132. Production is down. Walk me through the first 10 minutes.</strong></summary>

**Declare and communicate** (incident channel, status page, someone owns comms). **Assess blast radius:** `kubectl get pods -A --field-selector=status.phase!=Running`, error-rate and latency dashboards, recent deploys. **Mitigate before diagnosing:** if a deploy preceded it, `kubectl rollout undo` immediately — restore service first, understand later. **Then diagnose:** events sorted by time, logs, `describe`. Keep a running timeline for the post-mortem. *(Lesson [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>133. Design a zero-downtime migration from VMs to Kubernetes.</strong></summary>

1. Containerise, keeping config external. 2. Run in Kubernetes alongside the VMs, taking **no** production traffic. 3. Mirror traffic (or shadow) and compare. 4. Shift traffic gradually at the load balancer — 1%, 5%, 25%, 50%, 100% — watching error rate and latency at each step. 5. Keep the VMs warm as a rollback path for a full release cycle. 6. Decommission.

The critical parts: no big-bang cutover, an instant rollback path at every stage, and the database shared between both (with backward-compatible schema) so traffic can move either way.
</details>

<details><summary><strong>134. How would you cut a $200k/month Kubernetes bill?</strong></summary>

Measure first — OpenCost by namespace and label. Then in value order: **right-size requests** from a week of VPA recommendations (30–50%); **non-prod off out of hours** (60% of non-prod); **spot** for stateless workloads (60–90% of that compute); **Karpenter consolidation** (20–40%); delete orphaned PVs and snapshots; drop health-check access logs (often 50% of log spend); `gp2`→`gp3`; consolidate LoadBalancers behind one Ingress; topology-aware routing. **Then** buy Savings Plans on the right-sized baseline — never commit to waste. *(Lesson [43](./43-cost.md))*
</details>

<details><summary><strong>135. A service has intermittent 2-second latency spikes. Investigate.</strong></summary>

Check **CPU throttling** first (`container_cpu_cfs_throttled_seconds_total` — invisible in average CPU graphs). Then GC pauses; DNS (`ndots:5` amplification, CoreDNS saturation); connection pool exhaustion; a noisy neighbour on the node; disk latency; and uneven load balancing from long-lived connections. Use traces to find *which* span holds the time before guessing. *(Lessons [22](../02-intermediate/22-resources.md), [36](../03-advanced/36-tracing.md))*
</details>

<details><summary><strong>136. How do you upgrade a production cluster safely?</strong></summary>

Read the changelog for removed APIs; scan manifests with `pluto`/`kubent`. Upgrade **dev → staging → prod**, one minor version at a time, with a week between. Control plane first, then node groups. Drain nodes respecting PDBs; use surge upgrades so new nodes join before old ones leave. Verify addon compatibility (CNI, CSI, ingress, metrics-server) *before* starting. Have a rollback plan — for managed control planes that usually means a new cluster, so practise it. *(Lesson [44](./44-multi-env.md))*
</details>

<details><summary><strong>137. Design multi-region for a global service.</strong></summary>

First challenge the requirement — multi-AZ plus tested DR covers most needs at a fraction of the cost. If genuinely required: pick **active-passive warm** unless your data model is conflict-free. Independent clusters per region, GitOps from one repo with region overlays, global load balancing with health-based failover, async database replication with a documented promotion runbook, images replicated to every region, and a quarterly failover drill. Active-active requires solving conflicting writes — only viable for append-only or region-partitioned data. *(Lesson [41](./41-high-availability.md))*
</details>

<details><summary><strong>138. Your etcd is corrupted. What do you do?</strong></summary>

Managed cluster: escalate to the provider; meanwhile running pods keep serving. Self-managed: stop the API servers on all control-plane nodes, restore the latest snapshot into a **new** data directory, point etcd at it, restart. Then reconcile — objects created after the snapshot are gone while the real cloud resources still exist, so expect orphaned load balancers and PVC/PV mismatches. **With GitOps, re-syncing rebuilds the object layer**, which is why GitOps is a DR strategy. *(Lesson [42](./42-disaster-recovery.md))*
</details>

<details><summary><strong>139. How do you achieve multi-tenancy in one cluster?</strong></summary>

Namespace per tenant, plus **all** of: RBAC scoped to the namespace, ResourceQuota and LimitRange, default-deny NetworkPolicies, Pod Security Admission at `restricted`, separate node pools with taints for stronger isolation, and admission policy preventing tenants from creating cluster-scoped objects.

**Be honest about the limit:** this is soft multi-tenancy — a shared kernel means a container escape crosses tenants. For untrusted tenants you need separate clusters, or sandboxed runtimes (gVisor, Kata). *(Lessons [12](../01-beginner/12-namespaces.md), [28](../03-advanced/28-rbac.md), [30](../03-advanced/30-network-policies.md), [31](../03-advanced/31-pod-security.md))*
</details>

<details><summary><strong>140. A pod can reach the internet but not another pod. Debug it.</strong></summary>

Check for NetworkPolicies selecting either pod. Verify the target Service has endpoints and the pods are Ready. Test the **pod IP directly** to isolate Service from application. Check DNS resolution separately from connectivity. Verify the CNI is healthy on both nodes. Check the app binds `0.0.0.0`, not `127.0.0.1`. If a service mesh is present, check its authorization policies and whether the sidecar is ready. *(Lessons [11](../01-beginner/11-services.md), [30](../03-advanced/30-network-policies.md), [37](../03-advanced/37-troubleshooting.md))*
</details>

<details><summary><strong>141. When should a company NOT use Kubernetes?</strong></summary>

One or two small services; a team of one or two with no platform capacity; no scale or uptime pressure; a workload requiring specific physical hardware that must never move; or a strong preference for managed simplicity. A VM or a managed platform (Cloud Run, App Runner, Fly.io, Render) will be cheaper to own and faster to operate. Kubernetes pays off at **many services, many machines, or many teams**. *(Lesson [1](../01-beginner/01-why-kubernetes.md))*
</details>

<details><summary><strong>142. How do you handle stateful workloads properly?</strong></summary>

Prefer **managed services** for the primary transactional database — automatic failover, backups and PITR are hard to build and the failure mode is data loss. In-cluster is reasonable for caches, search, message brokers, and anything with a mature operator (CloudNativePG, Strimzi, Vitess). If in-cluster: StatefulSet with `volumeClaimTemplates`, `Retain` reclaim policy, PDBs, anti-affinity across zones, application-native backups (not just volume snapshots), and a **tested** restore. *(Lessons [19](../02-intermediate/19-statefulsets.md), [41](./41-high-availability.md), [42](./42-disaster-recovery.md))*
</details>

<details><summary><strong>143. Design CI/CD for 50 teams.</strong></summary>

Golden pipeline templates owned by the platform team (reusable workflows), so teams inherit test/scan/build/deploy without writing it. One image per commit, tagged by SHA, promoted by tag. Manifests in a separate repo. GitOps for delivery so no team holds cluster credentials. Preview environments per PR. Policy enforced at admission, not in each pipeline — so a team cannot skip it. Metrics: DORA four keys per team.

**The principle:** make the paved road faster than the alternative, rather than forbidding alternatives. *(Lessons [38](../03-advanced/38-cicd.md), [39](../03-advanced/39-gitops.md), [44](./44-multi-env.md))*
</details>

<details><summary><strong>144. What is your Kubernetes security checklist?</strong></summary>

Cluster: restricted API endpoint, etcd KMS encryption, audit logs, least-privilege RBAC, IMDSv2 hop limit 1. Supply chain: scan in CI and continuously, sign and **verify** at admission, SBOM, pinned minimal base images. Admission: PSA `restricted`, Kyverno/OPA with mutation for defaults. Workload: non-root, no escalation, drop ALL, read-only rootfs, seccomp, no auto-mounted SA token. Network: default-deny, DNS allowed, metadata endpoint blocked. Secrets: external store, mounted as files, scoped RBAC. Runtime: Falco with alerts someone reads. *(Lesson [45](./45-security-hardening.md))*
</details>

<details><summary><strong>145. How do you decide requests and limits for a new service?</strong></summary>

Start conservatively (say 100m/256Mi), deploy to staging, run realistic load, then measure: **CPU request = p95 of actual usage**, **memory request = p95 of working set**, **memory limit = peak × 1.3**, CPU limit omitted or deliberately justified. Confirm with VPA in `Off` mode after a week in production, and re-check quarterly. Never copy another service's numbers. *(Lessons [22](../02-intermediate/22-resources.md), [27](../03-advanced/27-autoscaling-more.md))*
</details>

<details><summary><strong>146. Explain the CAP theorem's relevance to Kubernetes.</strong></summary>

etcd chooses **CP** — consistency and partition tolerance over availability. On a partition, the minority side becomes read-only rather than serving stale data. That is why cluster *changes* stop during a partition while running workloads continue: the data plane is deliberately decoupled from the control plane, so a CP control plane does not make your application unavailable. *(Lesson [41](./41-high-availability.md))*
</details>

<details><summary><strong>147. How would you introduce Kubernetes to a sceptical team?</strong></summary>

Start with a real pain they already feel — a painful deploy, a 3am restart, a scaling incident. Migrate one low-risk service end to end and show the difference in deploy time and recovery. Invest in the paved road (templates, pipeline, dashboards) so the second service takes an hour, not a week. Be honest about the cost: it is a platform commitment, and someone must own it. Do not lead with "everyone uses it."
</details>

<details><summary><strong>148. What is the most common production mistake you see?</strong></summary>

A tie: **no readiness probe** (so broken versions roll out completely and there is no safety brake) and **resource requests copied from another service** (so the scheduler's model of the cluster is fiction and everything from bin-packing to autoscaling to eviction ordering degrades). Both take ten minutes to fix and both cause outages. *(Lessons [22](../02-intermediate/22-resources.md), [23](../02-intermediate/23-probes.md))*
</details>

<details><summary><strong>149. How do you know your DR plan works?</strong></summary>

Because you did it. Daily automated freshness checks on backups with an alert; monthly restore of one namespace into a scratch namespace; monthly database restore verified with a real query; **quarterly full cluster rebuild in a DR region**; annual game day with the on-call team. The quarterly rebuild is the one that finds the undocumented step, the missing secret, and the 24-hour DNS TTL. *(Lesson [42](./42-disaster-recovery.md))*
</details>

<details><summary><strong>150. What would you improve about Kubernetes itself?</strong></summary>

A reasonable answer names real friction: secrets are base64 by default and encryption is opt-in; NetworkPolicies are silently ignored by non-supporting CNIs; the YAML surface is enormous with weak client-side validation; RBAC has no deny; and defaults optimise for "it works" over "it is safe" (root containers, open networking, no resource requests). Note the direction of travel: Pod Security Admission, `ValidatingAdmissionPolicy`, structured authorization, and in-place pod resizing all address exactly these.
</details>

---

## Rapid fire

| Question | Answer |
|---|---|
| Pod IP scope? | Cluster-wide, ephemeral |
| Default `terminationGracePeriodSeconds`? | 30 |
| Default `restartPolicy`? | `Always` |
| Max ConfigMap/Secret size? | 1 MiB |
| Default max pods per node? | 110 (much lower on small AWS instances) |
| NodePort range? | 30000–32767 |
| `kubectl` version skew? | ±1 minor version |
| HPA sync interval? | 15s default |
| HPA tolerance? | 10% |
| Kubelet heartbeat? | 10s |
| Node marked NotReady after? | ~40s |
| Pod eviction after NotReady? | 300s |
| CrashLoop backoff cap? | 5 minutes |
| Container log rotation? | 10 MB, 5 files |
| Default `revisionHistoryLimit`? | 10 |
| Default `progressDeadlineSeconds`? | 600 |
| Job default `backoffLimit`? | 6 |
| `successThreshold` for liveness? | Must be 1 |
| Where are Helm releases stored? | Secrets in the release namespace |
| Which probe gates traffic? | Readiness |
| Which probe gates restarts? | Liveness |
| Exit 137? | SIGKILL — usually OOMKilled |
| Exit 143? | SIGTERM — normal shutdown |
| Exit 127? | Command not found |

---

## How to prepare

**One week out:** re-read the Recap tables in every lesson. Run the "Try it yourself" labs for pods, services, probes and troubleshooting.

**Three days out:** work through the questions above out loud. Build one thing end to end from memory — Deployment, Service, Ingress, HPA, PDB — with no reference.

**The day before:** review the [cheat sheet](../../reference/cheatsheet.md) and the debugging decision tree in Lesson 37. Sleep.

**In the interview:**

- **Think out loud.** Interviewers assess reasoning more than recall.
- **Ask clarifying questions.** "Is this a managed cluster?" "What is the scale?" is a senior signal.
- **Say when you do not know**, then say how you would find out — `kubectl explain`, the docs, an experiment.
- **Give the trade-off, not just the answer.** "I'd use Kustomize here, because the manifests are ours and readability matters — Helm would win if we were distributing this."
- **Use real numbers.** "About 5.5 minutes for node failure detection" beats "a few minutes."

Good luck. You have covered more ground than most people interviewing for these roles.

---

[← Previous: Real-World Architecture](46-architecture-real.md) · [All Lessons](../../index.md)

**You have finished the guide.** Forty-seven lessons, zero to expert. Go build something.
