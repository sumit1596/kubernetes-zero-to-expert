# Lesson 37 — Troubleshooting Kubernetes

[← Previous: Tracing & SLOs](36-tracing.md) · [All Lessons](../../index.md) · [Next: CI/CD →](38-cicd.md)

---

> **In one sentence:** Almost every Kubernetes problem is one of about fifteen states, and each one has a specific first command.

**What you will learn**

- The universal debugging method
- Every pod state and its exact cause
- Networking, storage, node and performance problems
- Debugging containers with no shell

> **Play with it:** [Interactive troubleshooting trainer →](../../interactive/troubleshoot.html)

---

## The method

Work down the stack. Stop at the first thing that is wrong.

```
1. Does the OBJECT exist?          kubectl get <kind> <name>
2. Is the POD scheduled?           kubectl get pod -o wide      → Pending?
3. Did the CONTAINER start?        kubectl get pod              → Waiting reason?
4. Is it STAYING up?               RESTARTS column              → CrashLoop?
5. Is it READY?                    READY column                 → probe failing?
6. Is it REACHABLE?                kubectl get endpointslices   → empty?
7. Is it CORRECT?                  kubectl logs                 → app errors
```

**The four commands that solve 90% of everything:**

```bash
kubectl get pods -o wide                 # the state, and where
kubectl describe pod <name>              # WHY — read the Events at the bottom
kubectl logs <name> --previous           # what the crashed container said
kubectl get events --sort-by=.lastTimestamp | tail -30
```

> [!IMPORTANT]
> **`kubectl describe` puts Events at the bottom, and that is where the answer usually is.** Beginners read the top (the spec, which they wrote) and miss the bottom (what actually happened). Train yourself to scroll straight down. `kubectl describe pod x | tail -20` is a good habit.

---

## Pod state reference

### `Pending`

The pod exists but no container is running.

```bash
kubectl describe pod <name> | grep -A10 Events
```

| Event | Cause | Fix |
|---|---|---|
| `Insufficient cpu/memory` | No node has room for the **requests** | Lower requests, add nodes, or free capacity |
| `node(s) had untolerated taint` | Taints block placement | Add a toleration (Lesson [25](../02-intermediate/25-scheduling.md)) |
| `didn't match node affinity/selector` | Node labels do not match | Fix the selector or label a node |
| `volume node affinity conflict` | The volume is in another AZ | Use `WaitForFirstConsumer` (Lesson [18](../02-intermediate/18-pv-pvc.md)) |
| `too many pods` | Node pod-count limit reached | Add nodes; check the instance type's ENI limit |
| `pod has unbound immediate PersistentVolumeClaims` | The PVC is not bound | Debug the PVC |
| `didn't match pod topology spread constraints` | Spread rules cannot be satisfied | Relax `maxSkew` or use `ScheduleAnyway` |
| **No events at all** | **The scheduler is not running** | Check the control plane (Lesson [5](../01-beginner/05-control-plane.md)) |

```bash
# how much room is actually left?
kubectl describe node <node> | grep -A6 "Allocated resources"
kubectl get nodes -o custom-columns=NAME:.metadata.name,CPU:.status.allocatable.cpu,MEM:.status.allocatable.memory,PODS:.status.allocatable.pods
```

### `ImagePullBackOff` / `ErrImagePull`

Kubernetes cannot fetch the image.

```bash
kubectl describe pod <name> | grep -A5 "Failed"
```

| Message | Cause |
|---|---|
| `manifest unknown` / `not found` | **The tag does not exist.** Typo, or never pushed. |
| `unauthorized` / `authentication required` | Private registry, missing `imagePullSecrets` |
| `no such host` | Registry hostname wrong or DNS broken |
| `context deadline exceeded` | Network/firewall to the registry |
| `toomanyrequests` | Docker Hub rate limit — authenticate, or mirror |

```bash
# verify the exact string
kubectl get pod <name> -o jsonpath='{.spec.containers[*].image}{"\n"}'

# does the tag exist?
docker manifest inspect myrepo/app:2.3.1

# private registry
kubectl create secret docker-registry regcred \
  --docker-server=<registry> --docker-username=<u> --docker-password=<p>
kubectl patch serviceaccount default \
  -p '{"imagePullSecrets":[{"name":"regcred"}]}'
```

> [!TIP]
> **On kind/minikube, a locally built image is the usual cause.** The cluster nodes have their own image store and cannot see your Docker daemon. `kind load docker-image myapp:v1 --name <cluster>` or `minikube image load myapp:v1`.

### `CrashLoopBackOff`

The container starts, exits, and Kubernetes is waiting before retrying (10s, 20s, 40s… capped at 5m).

```bash
kubectl logs <name> --previous        # ← THE command. The current container is empty.
kubectl describe pod <name> | grep -A8 "Last State"
```

| Exit code | Meaning |
|---|---|
| 0 | Exited cleanly — but `restartPolicy: Always` restarts it anyway. You probably wanted a Job. |
| 1 | Application error — read the logs |
| 2 | Shell misuse / bad command |
| 126 | Command found but not executable |
| 127 | **Command not found** — wrong path, or not in the image |
| 137 | SIGKILL — **OOMKilled**, or grace period expired |
| 139 | Segfault |
| 143 | SIGTERM — normal during shutdown |

Common causes: a missing environment variable or config file; a dependency that is not up yet; a wrong `command`; an OOM; a liveness probe firing during a slow boot (Lesson [23](../02-intermediate/23-probes.md)).

> [!TIP]
> **To debug a container that dies too fast to inspect**, override its command so it stays alive, then look around inside:
> ```bash
> kubectl run debug --image=myrepo/app:2.3.1 --restart=Never \
>   --command -- sleep 3600
> kubectl exec -it debug -- sh
> # now check: ls the paths, cat the config, echo the env vars, run the real command by hand
> ```

### `CreateContainerConfigError`

The pod is scheduled but the container cannot be configured.

| Cause | Check |
|---|---|
| Missing ConfigMap or Secret | `kubectl get cm,secret -n <ns>` |
| A key referenced that does not exist | `kubectl get cm <name> -o yaml` |
| `runAsNonRoot: true` with a root image | Lesson 31 |

### `CreateContainerError` / `RunContainerError`

Usually a bad `command`/`args`, a volume mount permission problem, or an image whose entrypoint does not exist.

### `Running` but `0/1 READY`

**The readiness probe is failing.** The container is alive; the Service is deliberately not routing to it.

```bash
kubectl describe pod <name> | grep -A5 Readiness
kubectl exec <name> -- wget -qO- --timeout=3 http://localhost:8000/ready
```

Common causes: wrong port or path; the app binds `127.0.0.1` instead of `0.0.0.0`; `timeoutSeconds` too short; the probe checks a dependency that is down (Lesson [23](../02-intermediate/23-probes.md)).

### `Terminating` forever

```bash
kubectl get pod <name> -o jsonpath='{.metadata.finalizers}{"\n"}'
kubectl get pod <name> -o jsonpath='{.spec.terminationGracePeriodSeconds}{"\n"}'
```

Causes: a long grace period; the app ignoring SIGTERM; a stuck volume unmount; a finalizer whose controller is gone; the node is unreachable.

```bash
kubectl delete pod <name> --grace-period=0 --force     # last resort
```

> [!CAUTION]
> `--force --grace-period=0` removes the pod **object** without confirming the container stopped. For a StatefulSet member with an attached volume this can produce **two pods writing to the same disk** — genuine data corruption. Use it on stateless pods, and on stateful ones only when you are certain the node is truly dead.

### `Evicted`

The node ran out of a resource and the kubelet reclaimed it.

```bash
kubectl get pods --field-selector status.phase=Failed
kubectl describe pod <name> | grep -i "message\|reason"
kubectl describe node <node> | grep -A5 Conditions
```
`The node was low on resource: ephemeral-storage` / `memory`. Fix by setting requests (BestEffort pods are evicted first — Lesson 22), reducing usage, or adding capacity.

```bash
kubectl delete pods --field-selector status.phase=Failed -A     # clean up
```

### `OOMKilled`

```bash
kubectl describe pod <name> | grep -A4 "Last State"
kubectl get pod <name> -o jsonpath='{.status.containerStatuses[0].lastState.terminated.reason}{"\n"}'
```
Raise the memory limit, fix the leak, or tune the runtime's heap (Lesson 22: `GOMEMLIMIT`, `MaxRAMPercentage`, `--max-old-space-size`).

---

## Networking

### The six-step Service checklist

```bash
# 1. Does the Service exist?
kubectl get svc <name>

# 2. Does it have endpoints?  ← the big one
kubectl get endpointslices -l kubernetes.io/service-name=<name>

# 3. Does the selector match the pod labels?
kubectl get svc <name> -o jsonpath='{.spec.selector}{"\n"}'
kubectl get pods --show-labels

# 4. Are the pods Ready?
kubectl get pods -l <selector>

# 5. Is targetPort what the app listens on?
kubectl exec <pod> -- ss -tlnp 2>/dev/null || kubectl exec <pod> -- netstat -tlnp

# 6. Test from inside
kubectl run net --rm -it --image=nicolaka/netshoot --restart=Never -- bash
```

Inside netshoot:
```bash
nslookup <service>                    # DNS
curl -v http://<service>:80           # via the Service
curl -v http://<pod-ip>:8000          # direct to the pod  ← isolates the layer
dig +short <service>.<ns>.svc.cluster.local
```

> [!IMPORTANT]
> **Pod IP works but Service does not** → the problem is the Service (selector, ports, endpoints).
> **Pod IP also fails** → the problem is the application (not listening, bound to localhost, crashed).
> That one test cuts the search space in half every time.

### DNS

```bash
kubectl -n kube-system get pods -l k8s-app=kube-dns
kubectl -n kube-system logs -l k8s-app=kube-dns --tail=50
kubectl exec <pod> -- cat /etc/resolv.conf

kubectl run dns --rm -it --image=nicolaka/netshoot --restart=Never -- \
  sh -c "nslookup kubernetes.default; nslookup google.com"
```

| Symptom | Cause |
|---|---|
| Nothing resolves | CoreDNS down, or a NetworkPolicy blocking UDP/53 |
| Internal works, external does not | CoreDNS upstream forwarding broken |
| Slow lookups | `ndots:5` (Lesson [11](../01-beginner/11-services.md)) or CoreDNS under-resourced |
| Intermittent failures | CoreDNS needs more replicas, or a conntrack race |

### Ingress

| Response | Meaning |
|---|---|
| Connection refused | No controller, or the LoadBalancer is not provisioned |
| 404 from nginx | No rule matched — check the host and path |
| **503** | **Service has no endpoints** — a Kubernetes problem |
| **502** | **Backend refused/reset** — an application problem |
| 413 | `proxy-body-size` too small |
| 504 | Backend too slow; raise `proxy-read-timeout` |

```bash
kubectl describe ingress <name>
kubectl logs -n ingress-nginx -l app.kubernetes.io/component=controller --tail=50
curl -H "Host: shop.example.com" http://<ingress-ip>/ -v
```

### NetworkPolicy

```bash
kubectl get netpol -A
```
**If a policy seems to have no effect, check your CNI supports them at all** (Lesson [30](./30-network-policies.md)). And if everything broke after a default-deny, you forgot to allow DNS.

---

## Storage

```bash
kubectl get pvc
kubectl describe pvc <name>
kubectl get pv
kubectl get volumeattachment
kubectl logs -n kube-system -l app=ebs-csi-controller -c ebs-plugin --tail=50
```

| Symptom | Cause |
|---|---|
| PVC `Pending`, no events | No default StorageClass, or a name typo |
| PVC `Pending`, "waiting for first consumer" | **Normal** — create a pod |
| `volume node affinity conflict` | Volume in a different AZ from the pod |
| `Multi-Attach error` | A Deployment with a PVC and replicas > 1 — use a StatefulSet |
| `FailedAttachVolume` | Still attached to a dead node, or a CSI permission problem |
| PV `Released`, new PVC pending | Clear the stale `claimRef` |
| Permission denied inside the pod | Non-root user without `fsGroup` (Lesson [31](./31-pod-security.md)) |

---

## Nodes

```bash
kubectl get nodes
kubectl describe node <name>
kubectl top node
kubectl get pods -A -o wide --field-selector spec.nodeName=<node>

# get onto the node without SSH
kubectl debug node/<node> -it --image=busybox
chroot /host
systemctl status kubelet
journalctl -u kubelet --since "15 min ago" | tail -50
df -h; free -m
```

| Condition | Meaning |
|---|---|
| `NotReady` | kubelet not reporting — check the kubelet and the network |
| `MemoryPressure` | Evictions imminent |
| `DiskPressure` | Image garbage collection and evictions |
| `PIDPressure` | Too many processes |

---

## Performance

```bash
kubectl top pod -A --sort-by=cpu
kubectl top pod -A --sort-by=memory

# CPU throttling — the hidden latency cause
kubectl exec <pod> -- cat /sys/fs/cgroup/cpu.stat
```

| Symptom | Investigate |
|---|---|
| Latency spikes, CPU looks fine | **CPU throttling** (Lesson [22](../02-intermediate/22-resources.md)) |
| Slow DNS | `ndots:5`, CoreDNS scaling |
| Uneven pod load | Long-lived connections pinned by kube-proxy (Lesson [6](../01-beginner/06-worker-nodes.md)) |
| Random slowness cluster-wide | etcd disk latency (Lesson [5](../01-beginner/05-control-plane.md)) |
| Slow pod startup | Large image, no `imagePullPolicy: IfNotPresent`, slow registry |

---

## Debugging containers with no shell

Distroless and `scratch` images have no `sh`. `kubectl exec` fails with `executable file not found`.

**Ephemeral debug containers** share the target's namespaces:

```bash
# a debug container in the SAME pod, sharing its network and (optionally) PIDs
kubectl debug -it <pod> --image=nicolaka/netshoot --target=<container>

# a COPY of the pod with a debug container added and the command overridden
kubectl debug <pod> -it --image=busybox --copy-to=<pod>-debug --share-processes

# a shell on the node itself
kubectl debug node/<node> -it --image=busybox
```

> [!TIP]
> `--target=<container>` is what makes this powerful — the debug container joins the target's **network namespace**, so `curl localhost:8000` reaches the real application, and with `--share-processes` you can see its processes. You get a full toolbox against a container that has none.

Copy files out:
```bash
kubectl cp <ns>/<pod>:/path/to/file ./local-file
kubectl cp ./local-file <ns>/<pod>:/tmp/
```

---

## Cluster-wide triage

```bash
# everything not Running
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# the crash-loop leaderboard
kubectl get pods -A --sort-by=.status.containerStatuses[0].restartCount | tail -15

# recent warnings
kubectl get events -A --field-selector type=Warning --sort-by=.lastTimestamp | tail -30

# unready deployments
kubectl get deploy -A -o json | python3 -c "
import json,sys
for d in json.load(sys.stdin)['items']:
    s, spec = d.get('status',{}), d['spec']
    want, have = spec.get('replicas',0), s.get('readyReplicas',0)
    if have != want:
        print(f\"{d['metadata']['namespace']}/{d['metadata']['name']}: {have}/{want} ready\")
"

# node pressure anywhere?
kubectl get nodes -o json | python3 -c "
import json,sys
for n in json.load(sys.stdin)['items']:
    bad = [c['type'] for c in n['status']['conditions']
           if (c['type']!='Ready' and c['status']=='True') or (c['type']=='Ready' and c['status']!='True')]
    if bad: print(n['metadata']['name'], bad)
"
```

Two tools worth installing:
```bash
kubectl krew install sniff        # tcpdump into Wireshark for a pod
brew install k9s                  # a full terminal UI — genuinely excellent
```

---

## Twenty real failures

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | `Pending`, `Insufficient cpu` | Requests exceed free capacity | Lower requests / add nodes |
| 2 | `Pending`, no events | Scheduler down | Check the control plane |
| 3 | `ImagePullBackOff`, `manifest unknown` | Tag does not exist | Fix the tag; verify the push |
| 4 | `ImagePullBackOff` on kind | Local image not in the cluster | `kind load docker-image` |
| 5 | `CrashLoopBackOff`, exit 127 | Command not in the image | Fix `command`, or the image |
| 6 | `CrashLoopBackOff`, exit 137 | OOMKilled | Raise the limit / fix the leak |
| 7 | `CrashLoop` on a slow-booting app | Liveness fires during boot | Add a startup probe |
| 8 | `0/1 READY` | Readiness failing | Fix the probe or the app |
| 9 | `0/1 READY` after adding a DB check | Dependency down; probe cascade | Move the check to readiness only |
| 10 | Service returns 503 | No endpoints | Selector or readiness |
| 11 | Service works by pod IP, not by name | Selector typo / wrong `targetPort` | Compare them |
| 12 | Nothing resolves after a policy change | NetworkPolicy blocks DNS | Allow UDP/TCP 53 |
| 13 | 413 on upload | `proxy-body-size` 1 MB default | Raise the annotation |
| 14 | 502s on every deploy | No `preStop`; SIGTERM race | Add `preStop: sleep 15` |
| 15 | PVC `Pending` forever | RWX on block storage | Use EFS/NFS or a StatefulSet |
| 16 | `Multi-Attach error` | Deployment + PVC + replicas > 1 | StatefulSet |
| 17 | Config change has no effect | `envFrom` never updates | `rollout restart` or hash the config |
| 18 | HPA shows `<unknown>` | No metrics-server / no CPU request | Install it; add requests |
| 19 | Latency spikes, CPU normal | CPU throttling | Raise or remove the CPU limit |
| 20 | Namespace `Terminating` forever | A finalizer with no controller | Find the blocking object |

---

## Try it yourself — break it and fix it

Each of these is a real failure you should recognise on sight.

**1. `Pending` — insufficient resources.**
```bash
kubectl run huge --image=nginx \
  --overrides='{"spec":{"containers":[{"name":"huge","image":"nginx","resources":{"requests":{"memory":"900Gi"}}}]}}'
sleep 5
kubectl describe pod huge | grep -A4 Events
kubectl delete pod huge
```

**2. `ImagePullBackOff`.**
```bash
kubectl run badimage --image=nginx:this-tag-is-not-real
sleep 15
kubectl describe pod badimage | grep -A5 "Failed\|Warning"
kubectl delete pod badimage
```

**3. `CrashLoopBackOff` with exit 127.**
```bash
kubectl run nocmd --image=busybox --restart=Always -- /usr/bin/not-a-real-binary
sleep 25
kubectl get pod nocmd
kubectl describe pod nocmd | grep -A4 "Last State"
kubectl logs nocmd --previous 2>&1 | tail -3
kubectl delete pod nocmd
```

**4. `CreateContainerConfigError` — missing ConfigMap.**
```bash
kubectl run missingcm --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"missingcm","image":"nginx","envFrom":[{"configMapRef":{"name":"does-not-exist"}}]}]}}'
sleep 10
kubectl get pod missingcm
kubectl describe pod missingcm | grep -A3 "Warning"
kubectl delete pod missingcm
```

**5. A Service with no endpoints — the 503.**
```bash
kubectl create deployment svc-demo --image=nginx:1.25
kubectl expose deployment svc-demo --port=80
sleep 10
kubectl get endpointslices -l kubernetes.io/service-name=svc-demo

kubectl patch svc svc-demo -p '{"spec":{"selector":{"app":"wrong-label"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=svc-demo
kubectl run t --rm -it --image=busybox --restart=Never -- wget -qO- --timeout=3 svc-demo || echo "FAILED as expected"

kubectl patch svc svc-demo -p '{"spec":{"selector":{"app":"svc-demo"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=svc-demo
kubectl delete deployment svc-demo; kubectl delete svc svc-demo
```

**6. Readiness blocking traffic.**
```bash
kubectl run notready --image=nginx:1.25 \
  --overrides='{"spec":{"containers":[{"name":"notready","image":"nginx:1.25","readinessProbe":{"httpGet":{"path":"/nope","port":80},"periodSeconds":2}}]}}'
sleep 15
kubectl get pod notready
kubectl describe pod notready | grep -A3 "Warning"
kubectl delete pod notready
```

**7. Debug a container with no shell.**
```bash
kubectl run distroless --image=gcr.io/distroless/static-debian12 --restart=Never -- /bin/sleep 3600 2>/dev/null
kubectl run target --image=nginx:1.25 --restart=Never
sleep 8
kubectl debug -it target --image=nicolaka/netshoot --target=target -- curl -s -o /dev/null -w "reached the app: %{http_code}\n" localhost:80
kubectl delete pod target distroless --ignore-not-found
```

---

## Recap

| Step | Command |
|---|---|
| What state? | `kubectl get pods -o wide` |
| Why? | `kubectl describe pod <name>` — **read the Events** |
| What did it say? | `kubectl logs <name> --previous` |
| What is happening cluster-wide? | `kubectl get events -A --sort-by=.lastTimestamp` |
| Is it reachable? | `kubectl get endpointslices -l kubernetes.io/service-name=<svc>` |
| Test connectivity | `kubectl run net --rm -it --image=nicolaka/netshoot --restart=Never -- bash` |
| No shell in the image | `kubectl debug -it <pod> --image=netshoot --target=<container>` |
| Get on the node | `kubectl debug node/<node> -it --image=busybox` |

| State | First command |
|---|---|
| `Pending` | `describe` → Events |
| `ImagePullBackOff` | `describe` → the exact registry error |
| `CrashLoopBackOff` | `logs --previous` |
| `CreateContainerConfigError` | `get cm,secret` |
| `0/1 READY` | `describe` → Readiness |
| `Terminating` | check finalizers and grace period |
| `Evicted` | `describe node` → Conditions |

---

## Check yourself

1. A pod is `Pending` with no events at all. What does that tell you?
2. `kubectl logs` returns nothing for a crashlooping pod. Why, and what do you run?
3. Your ingress returns 503. Is the problem in Kubernetes or in your app?
4. How do you get a shell "inside" a distroless container?

<details>
<summary><strong>Answers</strong></summary>

1. **The scheduler is not running** (or cannot reach the API server). A functioning scheduler that cannot place a pod *always* records a `FailedScheduling` event explaining exactly which nodes were rejected and why. Complete silence means nothing is even looking at the pod.
2. `kubectl logs` shows the **current** container, which was just created and has produced no output yet. The failure belongs to the previous instance: `kubectl logs <pod> --previous`. Also check `kubectl describe pod <pod> | grep -A5 "Last State"` for the exit code and reason.
3. **In Kubernetes.** 503 means the ingress controller had **no backend to send to** — the Service's EndpointSlice is empty, because the selector does not match or the pods are not Ready. (A 502 would mean the opposite: a backend existed, was tried, and failed — an application problem.)
4. You cannot `exec` into it — there is no shell. Use an **ephemeral debug container**: `kubectl debug -it <pod> --image=nicolaka/netshoot --target=<container>`. It joins the target container's network namespace (and, with `--share-processes`, its process namespace), so you get a full toolbox pointed at an image that contains none.

</details>

---

[← Previous: Tracing & SLOs](36-tracing.md) · [All Lessons](../../index.md) · [Next: CI/CD →](38-cicd.md)
