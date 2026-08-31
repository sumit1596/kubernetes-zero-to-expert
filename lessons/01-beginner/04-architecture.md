# Lesson 4 — Kubernetes Architecture

[← Previous: YAML](03-yaml.md) · [All Lessons](../../index.md) · [Next: Control Plane Deep Dive →](05-control-plane.md)

---

> **In one sentence:** A Kubernetes cluster is a set of machines split into a *brain* (the control plane, which decides) and *muscle* (worker nodes, which run your containers).

**What you will learn**

- Cluster, node, pod, container — the four nested boxes
- Who decides and who executes
- The complete journey of `kubectl apply`, step by step
- What managed Kubernetes (EKS/GKE/AKS) hides from you

> **Play with it:** [Interactive cluster simulator →](../../interactive/architecture.html)

---

## The four nested boxes

Almost all beginner confusion dissolves once you see that these four words are simply boxes inside boxes.

```
┌──────────────────────────────────────────────────────────┐
│ CLUSTER — all the machines, managed as one               │
│                                                          │
│   ┌────────────────────┐    ┌────────────────────┐       │
│   │ NODE (a machine)   │    │ NODE (a machine)   │       │
│   │                    │    │                    │       │
│   │  ┌──────────────┐  │    │  ┌──────────────┐  │       │
│   │  │ POD          │  │    │  │ POD          │  │       │
│   │  │ ┌──────────┐ │  │    │  │ ┌──────────┐ │  │       │
│   │  │ │CONTAINER │ │  │    │  │ │CONTAINER │ │  │       │
│   │  │ └──────────┘ │  │    │  │ └──────────┘ │  │       │
│   │  └──────────────┘  │    │  │ ┌──────────┐ │  │       │
│   │  ┌──────────────┐  │    │  │ │CONTAINER │ │  │       │
│   │  │ POD          │  │    │  │ └──────────┘ │  │       │
│   │  └──────────────┘  │    │  └──────────────┘  │       │
│   └────────────────────┘    └────────────────────┘       │
└──────────────────────────────────────────────────────────┘
```

| Box | What it is | Real-world analogy |
|---|---|---|
| **Cluster** | Every machine, managed as one system | The whole restaurant |
| **Node** | One machine (VM or physical) that runs work | One kitchen station |
| **Pod** | The smallest thing Kubernetes schedules; one or more containers that share a network address and storage | One cook and their assistant, working shoulder to shoulder |
| **Container** | One running program | The actual cooking |

> [!IMPORTANT]
> **Kubernetes never schedules a container. It schedules a pod.** Even a single-container app is wrapped in a pod. This is the number one thing beginners get wrong — and Lesson 8 explains exactly why the extra layer exists.

---

## Brain and muscle

Every node in a cluster has one of two jobs.

```
        ╔═══════════════════════════════════════════════════╗
        ║          CONTROL PLANE  ("the brain")             ║
        ║                                                   ║
        ║   ┌──────────────┐        ┌──────────────────┐    ║
        ║   │  API SERVER  │◄──────►│      etcd        │    ║
        ║   │ front door + │        │  the database    │    ║
        ║   │  only writer │        │ (desired state)  │    ║
        ║   └──────┬───────┘        └──────────────────┘    ║
        ║          │                                        ║
        ║   ┌──────┴───────┐        ┌──────────────────┐    ║
        ║   │  SCHEDULER   │        │   CONTROLLER     │    ║
        ║   │ picks a node │        │    MANAGER       │    ║
        ║   │  for a pod   │        │ the control loops│    ║
        ║   └──────────────┘        └──────────────────┘    ║
        ╚═══════════════════════════════════════════════════╝
                            ▲
                            │  every component talks
                            │  ONLY to the API server
        ┌───────────────────┼──────────────────┐
        │                   │                  │
  ╔═════╧═════╗       ╔═════╧═════╗      ╔═════╧═════╗
  ║  WORKER   ║       ║  WORKER   ║      ║  WORKER   ║
  ║           ║       ║           ║      ║           ║
  ║  kubelet  ║       ║  kubelet  ║      ║  kubelet  ║
  ║kube-proxy ║       ║kube-proxy ║      ║kube-proxy ║
  ║ runtime   ║       ║ runtime   ║      ║ runtime   ║
  ║  [pods]   ║       ║  [pods]   ║      ║  [pods]   ║
  ╚═══════════╝       ╚═══════════╝      ╚═══════════╝
                  "the muscle"
```

### The control plane — decides

| Component | Job | If it dies |
|---|---|---|
| **kube-apiserver** | The only front door. Validates every request, and is the only thing that writes to etcd. | No changes possible. Running pods keep running. |
| **etcd** | The database. Stores all cluster state. The single source of truth. | Catastrophic — this is what you back up (Lesson [42](../04-expert/42-disaster-recovery.md)). |
| **kube-scheduler** | Watches for pods with no node assigned, picks the best node. | New pods stay `Pending` forever. Existing pods unaffected. |
| **kube-controller-manager** | Runs the control loops (ReplicaSet, Node, Job, Endpoint...). | Self-healing stops. Nothing reacts to change. |
| **cloud-controller-manager** | Talks to your cloud: provisions load balancers, attaches disks, deletes removed nodes. | `LoadBalancer` Services stay `<pending>`. |

### The worker node — executes

| Component | Job |
|---|---|
| **kubelet** | The node's agent. Asks the API server "what should run here?", tells the runtime to start it, reports health back. |
| **kube-proxy** | Programs the node's network rules so Service IPs actually route to pods. |
| **Container runtime** | Actually runs the containers (containerd, CRI-O). Pulls images, starts processes. |

> [!NOTE]
> The control plane also runs on machines — usually 3 of them for redundancy (Lesson [41](../04-expert/41-high-availability.md)). On managed Kubernetes (EKS, GKE, AKS) the cloud provider runs the control plane for you and you never see those machines. You only manage workers. That is most of what "managed" means.

---

## The hub-and-spoke rule

Look at the diagram again and notice something crucial:

**Every component talks only to the API server. Never to each other.**

The scheduler does not call the kubelet. The controller manager does not call the scheduler. kube-proxy does not call etcd. They all read from and write to the API server, and they notice changes by *watching* it.

Why this matters:

- **Loose coupling.** Any component can restart without breaking the others.
- **One security boundary.** One place to authenticate, authorise and audit.
- **Extensibility.** You can add your own controller and it is a first-class citizen — this is how KEDA, cert-manager, Argo CD and every operator work (Lesson [39](../03-advanced/39-gitops.md)).
- **One debugging entry point.** If something is not happening, ask the API server what it thinks the state is.

> [!TIP]
> Internalise this now: **"everything goes through the API server."** It explains RBAC (Lesson [28](../03-advanced/28-rbac.md)), admission controllers (Lesson [45](../04-expert/45-security-hardening.md)), why `kubectl` can do everything, and why an API server outage stops *changes* but not *running workloads*.

---

## The full journey of `kubectl apply`

You type one command. Here is everything that happens. Follow it once carefully and Kubernetes stops being magic.

```bash
kubectl apply -f deployment.yaml   # replicas: 3
```

**Step 1 — kubectl prepares the request.**
Reads the file, converts YAML to JSON, finds the cluster address and your credentials in `~/.kube/config`, and sends `POST /apis/apps/v1/namespaces/default/deployments`.

**Step 2 — API server: authentication.** *Who are you?*
Checks your client certificate, bearer token, or cloud IAM identity. Failure → `401 Unauthorized`.

**Step 3 — API server: authorisation.** *Are you allowed?*
RBAC checks: may this user `create` `deployments` in this namespace? Failure → `403 Forbidden`.

**Step 4 — API server: admission control.** *Should this be modified or rejected?*
- *Mutating* webhooks may edit the object (inject a sidecar, add default labels).
- *Validating* webhooks may reject it (policy: "images must not use `:latest`").

**Step 5 — API server: validation and persist.**
Validates against the schema, then writes to **etcd**. The API server replies `201 Created`. Your terminal prints:
```
deployment.apps/checkout created
```
**Nothing is running yet.** All that exists is a row in a database describing what *should* exist.

**Step 6 — Deployment controller notices.**
It is watching Deployments. It sees a new one with `replicas: 3` and no ReplicaSet. It creates a **ReplicaSet**.

**Step 7 — ReplicaSet controller notices.**
It sees a ReplicaSet wanting 3 pods and finding 0. It creates **3 Pod objects** — with `spec.nodeName` empty. They are `Pending`.

**Step 8 — Scheduler notices.**
It is watching for pods with no node. For each pod it:
- **Filters** — removes nodes that cannot work (not enough CPU/memory, taints not tolerated, node selector mismatch, no ports free).
- **Scores** — ranks the survivors (spread across nodes, image already cached locally, least loaded).
- **Binds** — writes `spec.nodeName: node-2` back to the API server.

**Step 9 — kubelet on node-2 notices.**
It watches for pods assigned to *its* node. It sees one and gets to work:
- Asks the container runtime to pull the image
- Creates the pod sandbox (the shared network namespace)
- Starts init containers, then app containers
- Begins running probes

**Step 10 — kubelet reports back.**
It PATCHes the pod's `status` — `ContainerCreating`, then `Running`, then `Ready`.

**Step 11 — Endpoints controller notices.**
The pod is now Ready and matches a Service's selector, so its IP is added to that Service's EndpointSlice.

**Step 12 — kube-proxy on every node notices.**
The EndpointSlice changed, so it updates iptables/IPVS rules. Traffic to the Service IP now reaches your new pod.

**Your app is live.** Steps 6–12 took a couple of seconds and involved *six* independent control loops, none of which called each other. Each one only watched the API server, noticed a gap between desired and actual, and closed it.

> [!TIP]
> **Watch it happen for real.** Open two terminals. In one:
> ```bash
> kubectl get events --watch
> ```
> In the other, `kubectl apply` something. You will see `Scheduled`, `Pulling`, `Pulled`, `Created`, `Started` stream past in order. This is the best five minutes you can spend learning Kubernetes.

---

## Reading the cluster

```bash
kubectl get nodes -o wide
```
```
NAME              STATUS   ROLES    AGE   VERSION   INTERNAL-IP   OS-IMAGE
ip-10-0-1-23      Ready    <none>   14d   v1.29.3   10.0.1.23     Amazon Linux 2
ip-10-0-2-91      Ready    <none>   14d   v1.29.3   10.0.2.91     Amazon Linux 2
```
`ROLES` is `<none>` on managed clusters because the control-plane nodes are hidden from you.

```bash
kubectl get pods -n kube-system
```
This is the cluster's own machinery. Typically: `coredns` (cluster DNS), `kube-proxy` (one per node), your CNI plugin (`aws-node`, `calico-node`), and `metrics-server`.

```bash
kubectl cluster-info
kubectl describe node <node-name>    # capacity, allocatable, conditions, pods
kubectl get componentstatuses        # deprecated but still informative on self-hosted
```

> [!TIP]
> `kubectl describe node` is a goldmine. Look for **Conditions** (`MemoryPressure`, `DiskPressure`, `Ready`), **Allocatable** (capacity minus what the system reserves), and **Allocated resources** (the sum of *requests*, not actual usage). A pod stuck `Pending` is usually explained here (Lesson [37](../03-advanced/37-troubleshooting.md)).

---

## Managed vs self-managed

| | Self-managed (kubeadm, kops) | Managed (EKS, GKE, AKS) |
|---|---|---|
| Control plane | You run and patch it | Cloud runs it, with an SLA |
| etcd backups | Your job | Handled (still back up your *objects*) |
| Upgrades | You orchestrate them | One API call, still needs care |
| Cost | Machine cost only | ~$70/month per cluster + machines |
| Access to control plane | Full SSH | None — API only |
| Best for | Learning, bare metal, strict compliance | Almost everyone else |

The reference repo in this project uses **AWS EKS**, provisioned with Terraform (`terraform/components/eks-cluster`). The relevant bits:

```hcl
module "eks" {
  source             = "terraform-aws-modules/eks/aws"
  version            = "21.3.2"
  name               = local.cluster_name
  kubernetes_version = var.cluster_version

  subnet_ids  = concat(var.public_subnets, var.private_subnets)
  enable_irsa = var.enable_irsa            # pods get AWS identities (Lesson 29)

  endpoint_private_access = var.private_access
  endpoint_public_access  = var.public_access
  endpoint_public_access_cidrs = var.public_access_cidrs   # who may reach the API

  eks_managed_node_groups = local.node_groups_expanded     # the workers
}
```

Reading it line by line teaches the architecture:

- **`kubernetes_version`** — the control plane version AWS runs for you.
- **`subnet_ids`** — which VPC subnets nodes and load balancers may use. Multiple subnets across availability zones is what makes multi-AZ HA possible (Lesson [41](../04-expert/41-high-availability.md)).
- **`enable_irsa`** — turns on the OIDC provider so pods can assume AWS IAM roles without static keys.
- **`endpoint_public_access_cidrs`** — an allowlist of who can even reach the API server. This is the front door's lock.
- **`eks_managed_node_groups`** — the worker machines. AWS handles their provisioning, AMI updates and draining.

Notice what is absent: no `apiserver`, no `etcd`, no `scheduler` configuration. AWS runs those. You describe workers and policy; the brain is rented.

---

## Common mistakes

| Mistake | Reality |
|---|---|
| "I'll deploy a container" | You deploy a **pod**, which contains containers |
| "The scheduler starts my container" | The scheduler only *picks a node*. The **kubelet** starts containers. |
| "kubectl talks to the node" | `kubectl` only ever talks to the **API server** |
| "Control plane down = site down" | Running pods keep serving. You just cannot *change* anything. |
| SSHing to a node to fix a pod | Almost never right. Use `kubectl` — the node is cattle, not a pet. |
| "Nodes talk to each other to coordinate" | They do not. Everything flows through the API server. |

---

## Try it yourself

If you do not have a cluster yet, Lesson 7 sets one up in five minutes — come back to this then.

**1. Map your cluster.**
```bash
kubectl get nodes
kubectl get pods -n kube-system -o wide
```
For each `kube-system` pod, ask: is this control plane or node agent? Is there one per node (a DaemonSet, Lesson 20) or just one or two?

**2. Watch a pod's whole life.**
```bash
# terminal 1
kubectl get pods --watch
# terminal 2
kubectl run nginx --image=nginx:1.25
```
Watch it go `Pending` → `ContainerCreating` → `Running`. Each transition is a different component finishing its part of steps 8–10.

**3. See the decisions.**
```bash
kubectl describe pod nginx | tail -20
```
The **Events** section at the bottom is a literal transcript of the journey:
```
Scheduled   Successfully assigned default/nginx to node-2
Pulling     Pulling image "nginx:1.25"
Pulled      Successfully pulled image in 2.1s
Created     Created container nginx
Started     Started container nginx
```
`Scheduled` came from the scheduler. `Pulling`/`Created`/`Started` came from the kubelet. Two different components, doing steps 8 and 9.

**4. Prove self-healing.**
```bash
kubectl delete pod nginx
kubectl get pods
```
A bare pod created with `kubectl run` has no controller, so it stays deleted. Now do it with a Deployment and watch a replacement appear instantly. That difference *is* Lesson 9.

```bash
kubectl create deployment web --image=nginx:1.25 --replicas=3
kubectl delete pod -l app=web --wait=false
kubectl get pods -l app=web    # a new one is already coming up
kubectl delete deployment web  # cleanup
```

---

## Recap

| Term | One line |
|---|---|
| Cluster | All machines, managed as one |
| Node | One machine that runs pods |
| Pod | The smallest schedulable unit; 1+ containers sharing network and storage |
| Control plane | Decides: api-server, etcd, scheduler, controller-manager |
| Worker node | Executes: kubelet, kube-proxy, container runtime |
| API server | The only front door; the only writer to etcd |
| etcd | The database of record; back this up |
| Hub-and-spoke | Everything talks only to the API server |
| Managed K8s | The cloud runs your control plane |

---

## Check yourself

1. The API server goes down for ten minutes. Is your website down?
2. What is the difference between what the scheduler does and what the kubelet does?
3. Why do components never talk directly to each other?
4. Where is the desired state stored, and where does actual state come from?

<details>
<summary><strong>Answers</strong></summary>

1. **No.** Running pods keep serving traffic; kube-proxy rules stay in place. What stops is *change*: no new deploys, no scaling, no self-healing, no `kubectl`. When it returns, controllers catch up on everything they missed.
2. The **scheduler** only decides *which node* a pod belongs on and writes that decision down (`spec.nodeName`). The **kubelet** on that node then does the real work: pull image, create sandbox, start containers, run probes. Decision vs execution.
3. Loose coupling (any component can restart independently), one security and audit boundary, and extensibility — your own controller becomes a peer of the built-in ones with no special integration.
4. Desired state lives in **etcd**, written there by the API server. Actual state is reported *up* by the kubelet on each node, also into etcd via the API server, in the object's `status` field.

</details>

---

[← Previous: YAML](03-yaml.md) · [All Lessons](../../index.md) · [Next: Control Plane Deep Dive →](05-control-plane.md)
