# Lesson 7 — Your First Cluster + kubectl

[← Previous: Worker Nodes](06-worker-nodes.md) · [All Lessons](../../index.md) · [Next: Pods →](08-pods.md)

---

> **In one sentence:** In ten minutes you will have a real, multi-node Kubernetes cluster running on your laptop, and know the twenty commands that do 95% of the work.

**What you will learn**

- Installing `kubectl` and a local cluster
- kubeconfig: contexts, clusters, users
- The command grammar that makes `kubectl` predictable
- The twenty commands you will use forever
- Output formats, aliases and the shortcuts professionals use

---

## Choose your local cluster

| Tool | Best for | Multi-node? |
|---|---|---|
| **kind** | Learning, CI. Runs nodes as Docker containers. Fast. | **Yes** |
| **minikube** | Beginners. Rich addons (dashboard, ingress, metrics). | Yes (`--nodes`) |
| **k3d** | Very lightweight (k3s in Docker). Great on low-RAM machines. | Yes |
| **Docker Desktop** | Already installed? One checkbox. | No (single node) |

This guide uses **kind** because it gives you a genuine multi-node cluster, which makes scheduling lessons real.

---

## Step 1 — Install kubectl

```bash
# macOS
brew install kubectl

# Linux
curl -LO "https://dl.k8s.io/release/$(curl -Ls https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl

# Windows (PowerShell, with winget)
winget install -e --id Kubernetes.kubectl
```

Verify:
```bash
kubectl version --client
```
```
Client Version: v1.30.2
Kustomize Version: v5.0.4
```

> [!NOTE]
> `kubectl` supports **one minor version of skew** either side of the cluster. A v1.30 client works with v1.29–v1.31 clusters. Further apart and you get strange errors.

---

## Step 2 — Install kind (and Docker)

kind needs Docker (or Podman) running.

```bash
# macOS
brew install kind

# Linux
curl -Lo ./kind https://kind.sigs.k8s.io/dl/latest/kind-linux-amd64
chmod +x ./kind && sudo mv ./kind /usr/local/bin/kind
```

---

## Step 3 — Create a three-node cluster

Save as `kind-cluster.yaml`:

```yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: learn
nodes:
  - role: control-plane          # the brain (Lesson 5)
    kubeadmConfigPatches:
      - |
        kind: InitConfiguration
        nodeRegistration:
          kubeletExtraArgs:
            node-labels: "ingress-ready=true"    # lets us add an ingress later
    extraPortMappings:
      - containerPort: 80        # so localhost:80 reaches the cluster
        hostPort: 80
        protocol: TCP
      - containerPort: 443
        hostPort: 443
        protocol: TCP
  - role: worker                 # the muscle
  - role: worker
```

```bash
kind create cluster --config kind-cluster.yaml
```
```
Creating cluster "learn" ...
 ✓ Ensuring node image (kindest/node:v1.30.0)
 ✓ Preparing nodes
 ✓ Writing configuration
 ✓ Starting control-plane
 ✓ Installing CNI
 ✓ Installing StorageClass
 ✓ Joining worker nodes
Set kubectl context to "kind-learn"
```

Confirm:
```bash
kubectl get nodes
```
```
NAME                  STATUS   ROLES           AGE   VERSION
learn-control-plane   Ready    control-plane   62s   v1.30.0
learn-worker          Ready    <none>          40s   v1.30.0
learn-worker2         Ready    <none>          40s   v1.30.0
```

**You have a Kubernetes cluster.** Three "machines" (Docker containers pretending to be nodes), a full control plane, and a CNI.

Useful kind commands:
```bash
kind get clusters
kind delete cluster --name learn      # start completely fresh, any time
kind load docker-image myapp:v1 --name learn   # push a local image into the cluster
```

> [!TIP]
> `kind load docker-image` is the trick for local development. Without it, the cluster tries to pull your locally-built image from a registry, fails, and you get `ErrImagePull`. This confuses everyone once.

---

## Step 4 — Understand kubeconfig

`kubectl` finds your cluster through `~/.kube/config`. Three concepts:

| Concept | Is |
|---|---|
| **cluster** | Where the API server is + its CA certificate |
| **user** | Your credentials (cert, token, or a cloud auth helper) |
| **context** | A named pairing of *cluster + user + default namespace* |

```bash
kubectl config get-contexts
```
```
CURRENT   NAME         CLUSTER      AUTHINFO     NAMESPACE
*         kind-learn   kind-learn   kind-learn
```

```bash
kubectl config current-context                    # which cluster am I about to hit?
kubectl config use-context kind-learn             # switch clusters
kubectl config set-context --current --namespace=dev   # stop typing -n dev
kubectl config view --minify                      # just the current context
```

> [!CAUTION]
> **Always check `kubectl config current-context` before running anything destructive.** Running `kubectl delete deployment payments` against production because you forgot to switch contexts is a genuine, career-defining mistake that happens regularly. Install `kubectx`/`kubens`, or put the context into your shell prompt with `kube-ps1` or Starship. This is not optional hygiene — do it today.

Multiple kubeconfigs merge with a colon-separated path:
```bash
export KUBECONFIG=~/.kube/config:~/.kube/prod-config
kubectl config get-contexts
```

---

## The kubectl grammar

`kubectl` is regular. Once you see the pattern, you can guess commands you have never used.

```
kubectl  <verb>  <resource-type>  [name]  [flags]
         ─────   ───────────────  ──────  ───────
         get     pods             web     -n prod
         delete  deployment       api     --now
         describe service         db
```

**Verbs:** `get` `describe` `create` `apply` `delete` `edit` `logs` `exec` `scale` `rollout` `patch` `expose` `port-forward` `top` `explain` `label` `annotate` `cp` `wait` `debug` `auth`

**Resource types** — every one has a short name:

```bash
kubectl api-resources
```
```
NAME          SHORTNAMES   APIVERSION   NAMESPACED   KIND
pods          po           v1           true         Pod
services      svc          v1           true         Service
deployments   deploy       apps/v1      true         Deployment
configmaps    cm           v1           true         ConfigMap
namespaces    ns           v1           false        Namespace
```

So `kubectl get po`, `kubectl get svc`, `kubectl get deploy`. Learn the short names — they save real time.

---

## The twenty commands

### Looking around

```bash
kubectl get pods                     # in the current namespace
kubectl get pods -A                  # every namespace
kubectl get pods -o wide             # + node, IP, nominated node
kubectl get pods --watch             # live stream of changes
kubectl get all                      # common resources in this namespace
```

```bash
kubectl describe pod <name>
```
The single most useful debugging command. Shows the pod's full state, its containers, mounted volumes, conditions, and — at the bottom — the **Events**, which is a plain-English narrative of everything that happened to it.

```bash
kubectl get events --sort-by=.lastTimestamp | tail -20
```
Cluster-wide narrative. Unsorted output is nearly useless; always sort it.

### Creating and changing

```bash
kubectl apply -f app.yaml            # create or update — use this, always
kubectl apply -f ./manifests/        # a whole directory
kubectl apply -k ./overlays/prod     # a kustomize overlay (Lesson 33)
kubectl delete -f app.yaml           # delete exactly what that file defines
kubectl edit deployment web          # opens $EDITOR; applies on save
kubectl scale deployment web --replicas=5
```

> [!IMPORTANT]
> **`apply` vs `create`:** `create` fails if the object already exists. `apply` creates it or intelligently merges changes into it, and records your intent in an annotation so it knows which fields you own. **Always use `apply`.** `create` is for one-off scratch objects.

### Debugging

```bash
kubectl logs <pod>                   # stdout of the (single) container
kubectl logs <pod> -c <container>    # a specific container in the pod
kubectl logs <pod> -f                # follow, like tail -f
kubectl logs <pod> --previous        # the PREVIOUS, crashed instance ← essential
kubectl logs -l app=web --tail=50    # all pods matching a label at once
```

```bash
kubectl exec -it <pod> -- sh         # shell inside the container
kubectl exec <pod> -- env            # run one command, print output
```
The `--` separates kubectl's flags from the command you want to run. Forget it and kubectl tries to parse your command's flags.

```bash
kubectl port-forward svc/web 8080:80    # tunnel a cluster service to localhost
```
Then browse `http://localhost:8080`. Perfect for testing something that has no public route yet.

```bash
kubectl top pod                       # actual CPU/memory (needs metrics-server)
kubectl top node
```

```bash
kubectl debug -it <pod> --image=busybox --target=<container>
```
Attaches a temporary debug container that shares the target's namespaces. Indispensable for distroless images with no shell.

### Cleanup

```bash
kubectl delete pod <name>
kubectl delete pod <name> --grace-period=0 --force   # last resort only
kubectl delete deployment web
kubectl delete all --all -n scratch   # empty a namespace (careful!)
```

---

## Output formats — where kubectl becomes powerful

```bash
kubectl get pod web -o yaml          # full object, as stored
kubectl get pod web -o json
kubectl get pods -o name             # pod/web-1 pod/web-2  (great for piping)
```

```bash
# Pick out exactly one field
kubectl get pod web -o jsonpath='{.status.podIP}'
```
```
10.244.1.7
```

```bash
# Build your own table
kubectl get pods -o custom-columns=\
NAME:.metadata.name,\
NODE:.spec.nodeName,\
STATUS:.status.phase,\
IMAGE:.spec.containers[0].image
```
```
NAME              NODE           STATUS    IMAGE
web-6f9c-2xk4     learn-worker   Running   nginx:1.25
web-6f9c-9wp1     learn-worker2  Running   nginx:1.25
```

```bash
# Sort and filter
kubectl get pods --sort-by=.status.startTime
kubectl get pods --field-selector status.phase=Running
kubectl get pods -l app=web,tier=frontend           # label selector (Lesson 13)
kubectl get pods -l 'env in (stage,prod)'
```

Genuinely useful one-liners:

```bash
# Every image running in the cluster
kubectl get pods -A -o jsonpath='{range .items[*]}{.spec.containers[*].image}{"\n"}{end}' | sort -u

# Pods that are not Running
kubectl get pods -A --field-selector=status.phase!=Running

# Pods sorted by restart count — your crash-loop leaderboard
kubectl get pods -A --sort-by=.status.containerStatuses[0].restartCount | tail -10

# What is actually consuming CPU
kubectl top pod -A --sort-by=cpu | head -10
```

---

## Make yourself fast

Add to `~/.bashrc` or `~/.zshrc`:

```bash
alias k=kubectl
alias kgp='kubectl get pods'
alias kgs='kubectl get svc'
alias kgd='kubectl get deploy'
alias kd='kubectl describe'
alias kl='kubectl logs'
alias kx='kubectl exec -it'
alias kaf='kubectl apply -f'
alias kns='kubectl config set-context --current --namespace'

# tab completion (the biggest win of all)
source <(kubectl completion bash)     # or zsh
complete -o default -F __start_kubectl k

# a scratch pod, instantly
alias kbusy='kubectl run tmp-$RANDOM --rm -it --image=nicolaka/netshoot --restart=Never --'
```

> [!TIP]
> **`nicolaka/netshoot`** is a container image packed with network tools — `dig`, `curl`, `nslookup`, `tcpdump`, `netstat`, `mtr`. When you need to test whether pod A can reach service B, spin one up:
> ```bash
> kubectl run netshoot --rm -it --image=nicolaka/netshoot --restart=Never -- bash
> ```
> `--rm` deletes it on exit so you never leave debris behind. This will become your reflex for every networking problem (Lessons [11](./11-services.md), [30](../03-advanced/30-network-policies.md), [37](../03-advanced/37-troubleshooting.md)).

Two more tools worth installing on day one:

```bash
brew install kubectx      # kubectx = switch clusters, kubens = switch namespaces
brew install k9s          # a terminal UI for the whole cluster — try it, it's excellent
brew install stern        # tail logs from many pods at once: stern web
```

---

## Lab: deploy something real, end to end

Every command explained. Type them, do not paste.

**1. Create a namespace to work in.**
```bash
kubectl create namespace demo
kubectl config set-context --current --namespace=demo
```
*Why:* keeps your experiments separate and makes cleanup one command (Lesson [12](./12-namespaces.md)).

**2. Deploy nginx.**
```bash
kubectl create deployment web --image=nginx:1.25 --replicas=3
```
```
deployment.apps/web created
```

**3. Watch the pods appear.**
```bash
kubectl get pods -o wide
```
```
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE
web-6d8f9b7c4-4xr2n    1/1     Running   0          8s    10.244.1.4   learn-worker
web-6d8f9b7c4-c9k7m    1/1     Running   0          8s    10.244.2.3   learn-worker2
web-6d8f9b7c4-vt8pq    1/1     Running   0          8s    10.244.1.5   learn-worker
```
Note they landed on **different nodes** — the scheduler spreading load (Lesson [5](./05-control-plane.md)).

**4. Expose it with a Service.**
```bash
kubectl expose deployment web --port=80 --target-port=80
kubectl get svc
```
```
NAME   TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
web    ClusterIP   10.96.142.31   <none>        80/TCP    5s
```
*Why:* pods come and go with changing IPs; a Service is the stable address (Lesson [11](./11-services.md)).

**5. Reach it from inside the cluster.**
```bash
kubectl run test --rm -it --image=busybox --restart=Never -- wget -qO- web
```
Expected: nginx's HTML. Notice you used the name **`web`** — cluster DNS resolved it to the Service IP.

**6. Reach it from your laptop.**
```bash
kubectl port-forward svc/web 8080:80
```
Open `http://localhost:8080`. `Ctrl+C` to stop.

**7. Prove self-healing.**
```bash
kubectl delete pod -l app=web --wait=false
kubectl get pods --watch
```
Watch old pods terminate and new ones appear immediately. The ReplicaSet controller (Lesson [9](./09-replicasets.md)) refuses to accept fewer than 3.

**8. Scale it.**
```bash
kubectl scale deployment web --replicas=6
kubectl get pods
```

**9. Roll out a new version.**
```bash
kubectl set image deployment/web nginx=nginx:1.27
kubectl rollout status deployment/web
```
```
Waiting for deployment "web" rollout to finish: 3 of 6 updated replicas are available...
deployment "web" successfully rolled out
```

**10. Undo it.**
```bash
kubectl rollout undo deployment/web
kubectl rollout history deployment/web
```
*Why:* rollback in five seconds is one of Kubernetes' best features (Lesson [24](../02-intermediate/24-rollouts.md)).

**11. Look at everything you made.**
```bash
kubectl get all
```

**12. Clean up.**
```bash
kubectl config set-context --current --namespace=default
kubectl delete namespace demo
```
Deleting the namespace deletes everything inside it. One command, total cleanup.

---

## Common mistakes

| Mistake | Symptom | Fix |
|---|---|---|
| Wrong context | You changed the wrong cluster | `kubectl config current-context` first, every time |
| Forgot `-n <namespace>` | "No resources found" | Set a default namespace, or use `kubens` |
| Forgot `--` in `exec` | kubectl eats your flags | `kubectl exec pod -- ls -la` |
| Locally built image not found | `ErrImagePull` on kind | `kind load docker-image myapp:v1` |
| `kubectl create` on an existing object | `AlreadyExists` | Use `apply` |
| `kubectl delete pod` expecting it gone | It comes back | Delete the **Deployment**, not the pod |
| `--force --grace-period=0` as a habit | Data corruption on stateful apps | Only when a pod is genuinely stuck |

---

## Recap

| Task | Command |
|---|---|
| Which cluster am I on? | `kubectl config current-context` |
| What is running? | `kubectl get pods -o wide` |
| Why is it broken? | `kubectl describe pod <name>` |
| What did it print? | `kubectl logs <pod> --previous` |
| Get inside it | `kubectl exec -it <pod> -- sh` |
| Reach it locally | `kubectl port-forward svc/<name> 8080:80` |
| Apply changes | `kubectl apply -f file.yaml` |
| Undo a release | `kubectl rollout undo deployment/<name>` |
| What fields exist? | `kubectl explain <resource>.<field>` |

---

## Check yourself

1. What is the difference between `kubectl create` and `kubectl apply`?
2. Your pod restarts every minute. Which single command shows you why?
3. You built `myapp:v1` locally and kind says `ErrImagePull`. Why?
4. How do you check which cluster you are about to modify?

<details>
<summary><strong>Answers</strong></summary>

1. `create` fails if the object exists. `apply` creates or merges, and stores your last applied configuration so it can compute a three-way diff. Use `apply` for anything you keep in version control.
2. `kubectl describe pod <name>` — the Events section at the bottom shows the restart reason (`OOMKilled`, `Error`, failing probe). Then `kubectl logs <pod> --previous` for the crashed container's output.
3. The image only exists in your local Docker daemon. kind's nodes are separate containers with their own image stores, so they try the registry and fail. Fix: `kind load docker-image myapp:v1 --name learn`.
4. `kubectl config current-context`. Make it visible permanently in your shell prompt — this prevents the single most damaging class of operator error.

</details>

---

[← Previous: Worker Nodes](06-worker-nodes.md) · [All Lessons](../../index.md) · [Next: Pods →](08-pods.md)
