# Lesson 6 — Worker Nodes: kubelet, kube-proxy, runtime

[← Previous: Control Plane](05-control-plane.md) · [All Lessons](../../index.md) · [Next: Your First Cluster →](07-first-cluster.md)

---

> **In one sentence:** Three programs on every worker node turn a database row into a running, reachable process.

**What you will learn**

- What the kubelet actually does, in order
- How kube-proxy makes Service IPs work
- Container runtimes and the CRI
- Node capacity, allocatable, and pressure

---

## The three programs on every node

```
  ╔══════════════════════════════════════════════════════╗
  ║  WORKER NODE (one machine)                           ║
  ║                                                      ║
  ║  ┌────────────┐   "what should run here?"            ║
  ║  │  kubelet   │──────────────────► API server        ║
  ║  │            │◄────────────────── pod specs         ║
  ║  └─────┬──────┘                                      ║
  ║        │ CRI (gRPC)                                  ║
  ║        ▼                                             ║
  ║  ┌────────────┐        ┌───────────────────────┐     ║
  ║  │ containerd │───────►│  pod   pod   pod      │     ║
  ║  │ (runtime)  │        │  ▢     ▢     ▢        │     ║
  ║  └────────────┘        └───────────────────────┘     ║
  ║                                    ▲                 ║
  ║  ┌────────────┐                    │ iptables/IPVS   ║
  ║  │ kube-proxy │────────────────────┘ rules           ║
  ║  └────────────┘                                      ║
  ╚══════════════════════════════════════════════════════╝
```

---

## The kubelet — the node's agent

The kubelet is the **only** thing that starts containers. Not the scheduler, not `kubectl`. Its loop:

1. **Watch** the API server for pods where `spec.nodeName` equals this node.
2. For each new pod, **make it real**.
3. **Report status** back continuously.
4. **Run probes** and act on the results.
5. **Send heartbeats** so the control plane knows this node is alive.

### How the kubelet starts a pod

Precisely, in order — worth knowing because failures map onto specific steps:

**1. Create the pod sandbox.** Before any of your containers start, the runtime creates a `pause` container. It does nothing but sleep — its job is to *hold the network namespace open*. All containers in the pod join this namespace, which is why they share one IP and can reach each other on `localhost`. If the pause container died, the pod would lose its IP, so it is deliberately the simplest program imaginable.

**2. Call the CNI plugin.** A network plugin (Calico, Cilium, AWS VPC CNI) assigns the pod an IP and wires up its virtual interface.

**3. Pull images.** Governed by `imagePullPolicy`:

| Policy | Behaviour |
|---|---|
| `IfNotPresent` | Pull only if not already on the node (default for pinned tags) |
| `Always` | Check the registry every start (default when the tag is `:latest`) |
| `Never` | Only use a locally present image |

Failures here produce `ErrImagePull` → `ImagePullBackOff` (Lesson [37](../03-advanced/37-troubleshooting.md)).

**4. Run init containers**, one at a time, in order, each to completion. If one fails, the pod restarts from the beginning (Lesson [8](./08-pods.md)).

**5. Start app containers**, and run `postStart` hooks.

**6. Start probes** — startup, then liveness and readiness (Lesson [23](../02-intermediate/23-probes.md)).

**7. Report status** — PATCH the pod's `status` so `kubectl get pods` reflects reality.

### Restarts and backoff

When a container exits, the kubelet consults `restartPolicy`:

| Policy | Used by |
|---|---|
| `Always` (default) | Deployments, StatefulSets, DaemonSets |
| `OnFailure` | Jobs that should retry |
| `Never` | Jobs that must not retry |

Restarts use **exponential backoff**: 10s, 20s, 40s, 80s, 160s, capped at **5 minutes**. A pod flapping in `CrashLoopBackOff` is not stuck — it is waiting out the backoff, and the wait grows.

> [!TIP]
> `CrashLoopBackOff` is **not an error message**. It means "your container keeps exiting and I am pausing before trying again." The real error is inside the container's logs:
> ```bash
> kubectl logs <pod> --previous
> ```
> `--previous` is essential — it shows the *crashed* container's output, not the empty new one.

### Static pods

A kubelet also runs pods from local files in `/etc/kubernetes/manifests/`, with no API server involvement. This is the bootstrapping trick: on a kubeadm cluster, the API server itself is a static pod. The kubelet starts it from disk, and only then can anything else work.

You can spot them — a static pod's name has the node name appended, and it is owned by the node, so deleting it via the API just makes the kubelet recreate it.

---

## kube-proxy — making Services real

A Service has a stable virtual IP (Lesson [11](./11-services.md)). But no network interface anywhere owns that IP. So how does traffic to it reach a pod?

**kube-proxy** watches Services and EndpointSlices, and programs the node's kernel networking rules. It does not sit in the data path — packets are rewritten by the kernel at full speed.

### iptables mode (the common default)

For a Service `10.96.0.10:80` with three ready pods, kube-proxy writes rules that mean:

```
packet to 10.96.0.10:80
    ├─ 33% chance → DNAT to 10.244.1.5:8080
    ├─ 50% of the rest → DNAT to 10.244.2.7:8080
    └─ otherwise → DNAT to 10.244.3.2:8080
```

The probabilities are chosen so the result is even. Inspect them for real:

```bash
sudo iptables -t nat -L KUBE-SERVICES -n | head
```

Load balancing is **random per connection**, not round-robin. Long-lived connections (HTTP keep-alive, gRPC, database pools) pin to one pod and stay there — which is why gRPC traffic often looks badly balanced and needs a service mesh or client-side load balancing.

### IPVS mode

At thousands of Services, iptables rule evaluation becomes slow (it is a linear chain). IPVS uses kernel hash tables — O(1) instead of O(n) — and supports real algorithms (`rr`, `lc`, `sh`). Large clusters should use IPVS.

### eBPF mode

Cilium can replace kube-proxy entirely with eBPF programs: lower latency, better observability, no iptables at all. Increasingly the choice for new large clusters.

> [!NOTE]
> kube-proxy is a **DaemonSet** (Lesson [20](../02-intermediate/20-daemonsets.md)) — exactly one copy per node, because every node needs its own kernel rules. `kubectl get ds -n kube-system kube-proxy` will show it.

---

## The container runtime and the CRI

The kubelet does not know how to run a container. It speaks the **Container Runtime Interface (CRI)** — a gRPC API — to something that does.

```
kubelet ──CRI(gRPC)──► containerd ──► runc ──► [Linux namespaces + cgroups]
```

| Runtime | Notes |
|---|---|
| **containerd** | The default nearly everywhere, including EKS/GKE/AKS |
| **CRI-O** | Purpose-built for Kubernetes; the OpenShift default |
| **Docker Engine** | **Removed in Kubernetes 1.24.** It never spoke CRI; a shim did. |

> [!IMPORTANT]
> **"Kubernetes deprecated Docker" caused enormous confusion in 2021.** What was removed was `dockershim`, the adapter that let the kubelet drive Docker Engine. **Images built by Docker still work perfectly** — they are OCI-standard images, and containerd runs them happily. You can keep using `docker build` forever. Only the *runtime on the node* changed.

Talking to the runtime directly (for deep debugging, on a node):

```bash
crictl ps                    # containers, as the kubelet sees them
crictl images                # images cached on this node
crictl logs <container-id>
```

`crictl` is the CRI-level equivalent of `docker ps`. You need it when the kubelet and the API server disagree about what is running.

---

## Node capacity, allocatable, and pressure

Not all of a node's resources are yours.

```
┌──────────────────────────── CAPACITY (8 CPU / 32 GB) ────────────────────────────┐
│ kube-reserved  │ system-reserved │ eviction-threshold │      ALLOCATABLE         │
│ kubelet, CRI   │ OS, sshd, logs  │  safety margin     │   what pods can request  │
└────────────────┴─────────────────┴────────────────────┴──────────────────────────┘
```

```bash
kubectl describe node <node> | grep -A8 "Allocatable"
```
```
Capacity:
  cpu:                8
  memory:             32536792Ki
  pods:               110
Allocatable:
  cpu:                7910m
  memory:             31434240Ki
  pods:               110
```

> [!WARNING]
> **`pods: 110`** is a real limit and it bites. On AWS with the VPC CNI, the pod limit is derived from the instance type's ENI count — a `t3.medium` allows only **17** pods. You can exhaust pod slots while CPU and memory sit idle, and get `Pending` pods on a nearly empty node. Check `kubectl describe node | grep "pods:"` before blaming resources.

### Node conditions and eviction

The kubelet reports conditions:

| Condition | Meaning |
|---|---|
| `Ready` | Healthy and accepting pods |
| `MemoryPressure` | Available memory below the eviction threshold |
| `DiskPressure` | Disk or inode space low |
| `PIDPressure` | Too many processes |
| `NetworkUnavailable` | Network not configured correctly |

Under pressure the kubelet **evicts** pods to recover, in this order:

1. `BestEffort` pods (no requests or limits set)
2. `Burstable` pods **using more than they requested**
3. `Guaranteed` pods, last

That ordering is exactly why setting requests and limits protects your important workloads (Lesson [22](../02-intermediate/22-resources.md)). A pod with no requests is the first thing thrown overboard.

---

## Node lifecycle: cordon, drain, uncordon

The three commands for taking a node out of service safely.

```bash
# 1. Stop NEW pods landing here. Existing pods keep running.
kubectl cordon node-2
```
Marks the node `SchedulingDisabled`. Nothing moves yet.

```bash
# 2. Evict the existing pods, gracefully.
kubectl drain node-2 --ignore-daemonsets --delete-emptydir-data
```
- `--ignore-daemonsets` — DaemonSet pods cannot be moved (one per node by design), so skip them.
- `--delete-emptydir-data` — acknowledges that `emptyDir` data on this node will be lost.

Drain respects **PodDisruptionBudgets** (Lesson [40](../04-expert/40-production-patterns.md)) and will block rather than take your service below its minimum availability. That is a feature, not a bug.

```bash
# 3. Put it back in service.
kubectl uncordon node-2
```

> [!TIP]
> This trio is the backbone of every node upgrade, instance-type change and kernel patch. Learn it now: **cordon → drain → do the work → uncordon.**

---

## Debugging a node

```bash
kubectl get nodes                                   # is it Ready?
kubectl describe node <node>                        # conditions, capacity, events
kubectl top node                                    # actual usage (needs metrics-server)
kubectl get pods -A -o wide --field-selector spec.nodeName=<node>
```

Getting a shell onto a node without SSH:

```bash
kubectl debug node/<node> -it --image=busybox
# the node's filesystem is mounted at /host
chroot /host
systemctl status kubelet
journalctl -u kubelet --since "10 minutes ago" | tail -50
```

> [!TIP]
> `kubectl debug node/...` works even when SSH is closed, and it is audited through the API server. On locked-down clusters it is often the only way in — and it is far better practice than keeping SSH keys on every machine.

---

## How the reference repo uses node-level features

Two patterns from the production repo worth calling out now, because they are pure worker-node concepts:

**1. Node pools selected by label and taint.** Services declare `node_type: karpenter` (or `protected`, `memory`, `cost-guard`), which the deployment template turns into:

```yaml
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions:
            - key: dedicated_ng
              operator: In
              values: [karpenter]
tolerations:
  - key: dedicated_ng
    operator: Equal
    value: karpenter
    effect: NoSchedule
```

The **taint** keeps everything else off those nodes; the **toleration plus affinity** puts this workload on them. Lesson 25 covers this pair in full.

**2. Node-local log collection via `hostPath`.** Every pod mounts a directory from the node itself:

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

`subPathExpr` expands the pod's namespace and name (injected as env vars via the downward API) so every pod writes to its own subdirectory on the node, and a log agent picks them up. Lesson 34 discusses when this is the right call and when writing to stdout is better.

---

## Common mistakes

| Mistake | Reality |
|---|---|
| SSHing to a node to restart a container | Use `kubectl delete pod` — the controller replaces it correctly |
| "Docker was removed, my images break" | Only `dockershim` was removed. OCI images are unaffected. |
| Ignoring the pod-count limit | You can hit `110` (or 17 on small AWS instances) with resources to spare |
| `kubectl logs` on a crashlooping pod | Add `--previous` to see the crash |
| Deleting a node object to "reset" it | Deletes the registration; the kubelet must re-register. Use cordon/drain. |
| Draining without `--ignore-daemonsets` | The command refuses to proceed |

---

## Try it yourself

**1. Find every component on a node.**
```bash
kubectl get pods -n kube-system -o wide | grep <node-name>
```
You should see `kube-proxy` and a CNI pod. Both are DaemonSets — one per node.

**2. Prove containers in a pod share a network namespace.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: shared-net
spec:
  containers:
    - name: server
      image: nginx:1.25
    - name: client
      image: busybox
      command: ["sh","-c","sleep 3600"]
EOF

kubectl exec shared-net -c client -- wget -qO- localhost:80 | head -3
```
Expected: nginx's welcome HTML. The `client` container reached `nginx` on **localhost** — different containers, one network namespace, courtesy of the pause container.
```bash
kubectl delete pod shared-net
```

**3. Watch backoff grow.**
```bash
kubectl run crasher --image=busybox --restart=Always -- sh -c "exit 1"
kubectl get pod crasher --watch
```
Watch `RESTARTS` climb while the state alternates between `Error` and `CrashLoopBackOff`, with the gaps getting longer.
```bash
kubectl delete pod crasher
```

**4. Cordon and drain safely.**
```bash
kubectl cordon <node>
kubectl get nodes                    # STATUS shows Ready,SchedulingDisabled
kubectl drain <node> --ignore-daemonsets --dry-run=client
kubectl uncordon <node>
```
Keep `--dry-run=client` on a cluster you care about.

---

## Recap

| Component | One line |
|---|---|
| kubelet | Watches for pods assigned to this node; starts them; reports status; runs probes |
| pause container | Holds the pod's network namespace so all containers share one IP |
| CNI plugin | Assigns the pod IP and wires the interface |
| kube-proxy | Programs iptables/IPVS/eBPF so Service IPs route to pods |
| Container runtime | containerd/CRI-O; speaks CRI to the kubelet |
| Capacity vs allocatable | Allocatable = capacity minus reserved minus eviction threshold |
| Eviction order | BestEffort → Burstable over-request → Guaranteed |
| cordon / drain / uncordon | Safe node maintenance |

---

## Check yourself

1. What is the pause container for?
2. Why does `kubectl logs` show nothing useful for a crashlooping pod?
3. A node has 6 free CPUs and 20 GB free memory, but new pods stay `Pending`. Name a cause.
4. Does removing Docker support mean rebuilding your images?

<details>
<summary><strong>Answers</strong></summary>

1. It holds the pod's **network namespace** (and IPC namespace) open. All other containers in the pod join it, which is why they share one IP and can talk over `localhost`. Keeping it trivially simple means it never crashes and the pod never loses its identity.
2. `kubectl logs` shows the *current* container, which just started and has produced nothing. The crash output belongs to the previous instance: `kubectl logs <pod> --previous`.
3. The node hit its **maximum pod count** (`110` by default, as low as 17 on small AWS instance types with the VPC CNI). Also possible: a taint the pod does not tolerate, a node selector mismatch, or a volume that cannot attach in that availability zone.
4. **No.** Only `dockershim` — the kubelet's adapter for Docker Engine — was removed. Images are OCI-standard and containerd runs them unchanged. `docker build` remains perfectly valid.

</details>

---

[← Previous: Control Plane](05-control-plane.md) · [All Lessons](../../index.md) · [Next: Your First Cluster →](07-first-cluster.md)
