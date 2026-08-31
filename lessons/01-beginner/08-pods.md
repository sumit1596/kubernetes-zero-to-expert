# Lesson 8 — Pods, The Atom of Kubernetes

[← Previous: Your First Cluster](07-first-cluster.md) · [All Lessons](../../index.md) · [Next: ReplicaSets →](09-replicasets.md)

---

> **In one sentence:** A pod is one or more containers that are born together, live on one node, share an IP address and storage, and die together.

**What you will learn**

- Why pods exist at all (why not just containers?)
- The pod manifest, line by line
- Init containers and sidecars
- The complete pod lifecycle and every phase
- The downward API

> **Play with it:** [Interactive pod lifecycle →](../../interactive/pod-lifecycle.html)

---

## Why does this extra layer exist?

Beginners reasonably ask: *Docker runs containers. Why does Kubernetes wrap them in something else?*

Because some containers genuinely need to be **inseparable**.

Think of a **web server** and a **log shipper** that reads the server's log files. They must:

- run on the same machine (the shipper reads local files)
- start and stop together
- share a filesystem
- be able to reach each other over `localhost`
- be scheduled, scaled and moved as a single unit

If Kubernetes only had containers, you would need extra machinery to say "these two are joined at the hip." The pod *is* that machinery.

> **The analogy:** A pod is an **apartment**; containers are **flatmates**. They share the address (IP), the kitchen (volumes) and the front door (network namespace). They have their own bedrooms (their own filesystems and processes). And if the building is demolished, everyone moves out together.

### What containers in a pod share

| Shared | Not shared |
|---|---|
| Network namespace — one IP, one port space | Filesystem (unless you mount a shared volume) |
| Can reach each other on `localhost` | Process list (by default) |
| Volumes you mount into both | CPU/memory limits (set per container) |
| Lifecycle — scheduled and killed together | Container images |
| The node they run on | |

> [!IMPORTANT]
> **One pod = one IP address.** Containers inside a pod must use **different ports** — they share one port space, exactly like two programs on one machine. Two containers both listening on 8080 in one pod: the second one fails to bind.

---

## The 90% case: one container per pod

Despite all of the above, **most pods contain exactly one container.** That is normal and correct. The pod is just the wrapper that makes it schedulable.

Only add a second container when it genuinely must share the first one's lifecycle and locality.

---

## Your first pod, line by line

```yaml
apiVersion: v1               # Pod is a core object, so just "v1"
kind: Pod
metadata:
  name: web                  # unique within the namespace
  namespace: demo            # optional; defaults to your current namespace
  labels:                    # key/value tags — how everything finds this pod
    app: web
    tier: frontend
spec:                        # the desired state
  containers:                # a LIST — note the dash
    - name: web              # container name, unique within the pod
      image: nginx:1.25      # pinned tag, never :latest
      imagePullPolicy: IfNotPresent
      ports:
        - containerPort: 80  # DOCUMENTATION ONLY — see the warning below
          name: http         # a name other objects can refer to
          protocol: TCP
      env:                   # environment variables
        - name: LOG_LEVEL
          value: "info"      # quoted — env values must be strings
      resources:             # Lesson 22
        requests:
          memory: "64Mi"
          cpu: "50m"
        limits:
          memory: "128Mi"
          cpu: "200m"
  restartPolicy: Always      # Always | OnFailure | Never
```

Create and inspect it:

```bash
kubectl apply -f pod.yaml
kubectl get pod web -o wide
kubectl describe pod web
```

> [!WARNING]
> **`containerPort` does not open or publish anything.** Every port your container listens on is already reachable from inside the cluster at the pod's IP. `containerPort` is metadata — helpful for humans and for named-port references from Services and probes. Removing it does not break connectivity, and adding it does not create it. This misconception is extremely common.

---

## Multi-container patterns

Three patterns, worth naming because they come up in interviews constantly.

### 1. Sidecar — adds a capability

The most common pattern. A helper container augments the main one.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web-with-logging
spec:
  volumes:
    - name: logs
      emptyDir: {}                 # scratch space, shared by both containers
  containers:
    - name: app                    # the main container: writes logs to a file
      image: nginx:1.25
      volumeMounts:
        - name: logs
          mountPath: /var/log/nginx
    - name: log-shipper            # the sidecar: reads those same files
      image: busybox:1.36
      command: ["sh", "-c", "tail -F /var/log/nginx/access.log"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/nginx    # SAME volume, so it sees the same files
```

Both mount the same `emptyDir`. The app writes, the sidecar reads and forwards. Real-world sidecars: Fluent Bit (logs), Envoy (service mesh proxy), `cloud-sql-proxy` (database tunnel), `oauth2-proxy` (authentication).

### 2. Ambassador — proxies outbound traffic

The app connects to `localhost:6379`; the ambassador container handles sharding, TLS or failover to the real Redis cluster. The app stays simple.

### 3. Adapter — reshapes output

The app emits logs in its own format; the adapter transforms them into the standard your platform expects. Common for exposing Prometheus metrics from an app that only speaks something else.

> [!NOTE]
> **Kubernetes 1.29+ has native sidecars.** Declare a container in `initContainers` with `restartPolicy: Always` and it starts *before* the app containers, keeps running alongside them, and is terminated *after* them. This fixes two long-standing problems: a service-mesh proxy that was not ready when the app started, and a log shipper that was killed before it could flush the app's final logs.
> ```yaml
> initContainers:
>   - name: log-shipper
>     image: fluent-bit:2.2
>     restartPolicy: Always     # ← this makes it a native sidecar
> ```

---

## Init containers — run first, run once

Init containers run **before** app containers, **one at a time, in order**, each to completion.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: app-with-init
spec:
  initContainers:
    - name: wait-for-db          # runs first
      image: busybox:1.36
      command:
        - sh
        - -c
        - |
          until nc -z postgres 5432; do
            echo "waiting for postgres..."
            sleep 2
          done
          echo "postgres is up"
    - name: run-migrations       # runs second, only if the first succeeded
      image: myrepo/app:v2
      command: ["python", "manage.py", "migrate"]
  containers:
    - name: app                  # only starts after BOTH init containers exit 0
      image: myrepo/app:v2
```

| | Init container | App container |
|---|---|---|
| When | Before app containers | After all init containers succeed |
| How many at once | One at a time, in order | All in parallel |
| Must it finish? | Yes, exit 0 required | No, runs forever |
| Restart on failure | Whole pod restarts and re-runs init | Per `restartPolicy` |
| Probes | Not supported | Supported |

Good uses: waiting for a dependency, running schema migrations, fetching config or secrets, setting file permissions on a volume, cloning a git repo.

> [!TIP]
> Init containers are also a **security** win. Give the init container the privileges it needs (say, to `chown` a volume) and keep the app container unprivileged. The privilege exists for two seconds instead of forever.

> [!WARNING]
> Init containers run on **every** pod restart and on every new replica. Putting database migrations in an init container means N replicas run the migration simultaneously. Use a **Job** for migrations instead (Lesson [21](../02-intermediate/21-jobs-cronjobs.md)) — and note the reference repo does exactly that, with a dedicated `job-template` that runs `rake db:migrate` or `dbmate` once per release, separate from the Deployment.

---

## The pod lifecycle

### Phases

```
   Pending ──► Running ──┬──► Succeeded
      │                  └──► Failed
      └──► Failed
                             (Unknown: node unreachable)
```

| Phase | Meaning |
|---|---|
| `Pending` | Accepted, but not yet running. Waiting to be scheduled, or pulling images. |
| `Running` | Bound to a node, all containers created, at least one running. |
| `Succeeded` | All containers exited 0 and will not restart. (Jobs.) |
| `Failed` | All containers terminated, at least one non-zero. |
| `Unknown` | The node stopped reporting. |

> [!IMPORTANT]
> **`Running` does not mean "working".** A pod can be `Running` with a failing readiness probe, in which case it gets **no traffic**. That is why `kubectl get pods` shows `READY 0/1` next to `STATUS Running`. **Always read the READY column** — `1/1` means one of one container is ready; `0/1` means it is running but not serving.

### Conditions — the detail behind the phase

```bash
kubectl get pod web -o jsonpath='{.status.conditions}' | python3 -m json.tool
```

| Condition | True when |
|---|---|
| `PodScheduled` | A node has been chosen |
| `Initialized` | All init containers completed |
| `ContainersReady` | All containers report ready |
| `Ready` | The pod can receive traffic (this one drives Service endpoints) |

### Container states

Each container is in exactly one of:

- **Waiting** — with a reason: `ContainerCreating`, `ImagePullBackOff`, `CrashLoopBackOff`
- **Running** — with a start time
- **Terminated** — with an exit code and reason: `Completed`, `Error`, `OOMKilled`

```bash
kubectl get pod web -o jsonpath='{.status.containerStatuses[0].state}'
```

Exit codes you will meet:

| Code | Meaning |
|---|---|
| 0 | Clean exit |
| 1 | Generic application error |
| 137 | `SIGKILL` — **128+9**. Usually **OOMKilled**, or a grace period expiry. |
| 143 | `SIGTERM` — 128+15. Graceful shutdown; normal during a rollout. |

### Graceful termination — exactly what happens

When a pod is deleted:

1. The pod is marked `Terminating`, and **immediately removed from Service endpoints** — it stops receiving new traffic.
2. The `preStop` hook runs, if defined. The grace period clock starts.
3. `SIGTERM` is sent to PID 1 in each container. **Your app should start draining here.**
4. Kubernetes waits up to `terminationGracePeriodSeconds` (default **30**).
5. Anything still alive gets `SIGKILL`. Exit code 137.

```yaml
spec:
  terminationGracePeriodSeconds: 60
  containers:
    - name: app
      image: myrepo/app:v2
      lifecycle:
        preStop:
          exec:
            # Pause so in-flight requests finish and endpoint removal
            # propagates to every node's kube-proxy before we shut down.
            command: ["sh", "-c", "sleep 15"]
```

> [!IMPORTANT]
> **The famous race condition.** Steps 1 and 3 happen in *parallel*, not in sequence. Endpoint removal has to propagate to every node's kube-proxy, which takes a second or two — meanwhile your app may already have received SIGTERM and stopped listening. Result: a handful of connection-refused errors on every deploy.
>
> The fix is the `preStop: sleep` above. It delays SIGTERM just long enough for endpoint removal to reach every node. The reference repo enables exactly this via a `pod_life_cycle` flag that emits a `preStop` hook plus `terminationGracePeriodSeconds: 60`. Lesson 40 covers the full pattern.

---

## The downward API — a pod learning about itself

Apps often need to know their own name, namespace or node — for logging, metrics or service registration. The downward API injects that without any API calls.

```yaml
env:
  - name: POD_NAME
    valueFrom:
      fieldRef:
        fieldPath: metadata.name
  - name: POD_NAMESPACE
    valueFrom:
      fieldRef:
        fieldPath: metadata.namespace
  - name: POD_IP
    valueFrom:
      fieldRef:
        fieldPath: status.podIP
  - name: NODE_NAME
    valueFrom:
      fieldRef:
        fieldPath: spec.nodeName
  - name: MEMORY_LIMIT           # resource values, not just metadata
    valueFrom:
      resourceFieldRef:
        containerName: app
        resource: limits.memory
```

The reference repo injects `KUBERNETES_NODE_NAME`, `KUBERNETES_POD_NAME`, `KUBERNETES_NAMESPACE`, `MY_POD_IP` and `MY_POD_SERVICE_ACCOUNT` into every single container, then uses them in a `subPathExpr` so each pod writes logs into its own directory:

```yaml
volumeMounts:
  - name: varlog
    mountPath: /var/log/app/<service>
    subPathExpr: $(KUBERNETES_NAMESPACE)/$(KUBERNETES_POD_NAME)
```

That is a neat trick: one `hostPath` volume, but every pod gets an isolated subdirectory named after itself.

> [!TIP]
> `MEMORY_LIMIT` via `resourceFieldRef` is genuinely useful for JVM and Node.js apps. A JVM that does not know its cgroup limit will size its heap from the *node's* memory and get OOMKilled. Passing the limit in lets you set `-Xmx` correctly. (Modern JVMs detect this themselves with `-XX:+UseContainerSupport`, on by default since JDK 10.)

---

## Common mistakes

| Mistake | Reality |
|---|---|
| Creating bare pods in production | Nothing recreates them. Use a Deployment (Lesson [10](./10-deployments.md)). |
| Two containers on the same port in one pod | They share a port space; the second fails to bind |
| Expecting containers to share a filesystem | They do not, unless you mount a shared volume |
| Treating `Running` as healthy | Read the **READY** column; readiness governs traffic |
| Migrations in an init container | Runs on every replica and restart. Use a Job. |
| No `terminationGracePeriodSeconds` for slow apps | Killed mid-request after 30s |
| No `preStop` hook | Connection-refused errors on every deploy |
| `kubectl delete pod` to "restart" a Deployment | Works, but `kubectl rollout restart deploy/x` is correct |

---

## Try it yourself

**1. A pod with a sidecar sharing a volume.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: sidecar-demo
spec:
  volumes:
    - name: shared
      emptyDir: {}
  containers:
    - name: writer
      image: busybox:1.36
      command: ["sh","-c","i=0; while true; do echo \"line $i\" >> /data/log.txt; i=$((i+1)); sleep 2; done"]
      volumeMounts: [{name: shared, mountPath: /data}]
    - name: reader
      image: busybox:1.36
      command: ["sh","-c","sleep 5; tail -f /data/log.txt"]
      volumeMounts: [{name: shared, mountPath: /data}]
EOF

kubectl logs sidecar-demo -c reader -f
```
Expected: the reader streams lines the writer created. Two containers, one shared volume. `Ctrl+C`, then:
```bash
kubectl delete pod sidecar-demo
```

**2. Prove the shared network namespace.**
```bash
kubectl run nettest --image=nginx:1.25 --restart=Never
kubectl exec nettest -- hostname -i     # the pod IP
kubectl delete pod nettest
```

**3. Watch init containers gate the app.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: init-demo
spec:
  initContainers:
    - name: wait
      image: busybox:1.36
      command: ["sh","-c","echo waiting 15s; sleep 15; echo done"]
  containers:
    - name: app
      image: nginx:1.25
EOF

kubectl get pod init-demo --watch
```
Expected sequence: `Init:0/1` → `PodInitializing` → `Running`. The app container did not exist for the first 15 seconds.
```bash
kubectl logs init-demo -c wait
kubectl delete pod init-demo
```

**4. See an OOMKill and its exit code.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: oom-demo
spec:
  restartPolicy: Never
  containers:
    - name: hungry
      image: polinux/stress
      command: ["stress"]
      args: ["--vm","1","--vm-bytes","250M","--vm-hang","1"]
      resources:
        limits:
          memory: "100Mi"     # deliberately too small
EOF

sleep 15
kubectl get pod oom-demo
kubectl describe pod oom-demo | grep -A3 "Last State"
```
Expected:
```
Last State:     Terminated
  Reason:       OOMKilled
  Exit Code:    137
```
You have now seen the most common production failure in Kubernetes, on purpose (Lesson [22](../02-intermediate/22-resources.md)).
```bash
kubectl delete pod oom-demo
```

**5. Read your own metadata.**
```bash
kubectl run downward --restart=Never --image=busybox \
  --overrides='{"spec":{"containers":[{"name":"downward","image":"busybox","command":["sh","-c","env | grep -E \"POD_|NODE_\"; sleep 30"],"env":[{"name":"POD_NAME","valueFrom":{"fieldRef":{"fieldPath":"metadata.name"}}},{"name":"NODE_NAME","valueFrom":{"fieldRef":{"fieldPath":"spec.nodeName"}}}]}]}}'
kubectl logs downward
kubectl delete pod downward
```

---

## Recap

| Concept | One line |
|---|---|
| Pod | 1+ containers sharing an IP, volumes and a lifecycle; the unit of scheduling |
| Shared | Network namespace, mounted volumes, node, lifecycle |
| Not shared | Filesystem, processes, per-container resource limits |
| Sidecar | Helper container adding a capability |
| Init container | Runs to completion before app containers, in order |
| Native sidecar (1.29+) | `initContainers` entry with `restartPolicy: Always` |
| Phases | Pending, Running, Succeeded, Failed, Unknown |
| READY column | The one that decides whether traffic flows |
| Exit 137 | SIGKILL — usually OOMKilled |
| Graceful shutdown | Endpoint removal ‖ preStop → SIGTERM → grace → SIGKILL |
| Downward API | Injects pod metadata as env vars or files |

---

## Check yourself

1. Why can two containers in a pod talk over `localhost`, but two containers in *different* pods cannot?
2. A pod shows `Running` and `0/1 READY`. Is it receiving traffic?
3. You put a database migration in an init container and scale to 5 replicas. What happens?
4. A container exits with code 137. What are the two likely causes?

<details>
<summary><strong>Answers</strong></summary>

1. Containers in one pod share a **network namespace** (held open by the pause container), so they share the loopback interface and one IP. Different pods have different namespaces and different IPs, so they must talk over the pod network by IP or, better, through a Service name.
2. **No.** `Ready` is false, so the pod's IP is not in the Service's EndpointSlice and kube-proxy will not route to it. The container is running but its readiness probe is failing — check `kubectl describe pod` and the app's logs.
3. All 5 pods run the migration **simultaneously**, racing each other. Depending on your migration tool you get lock contention, duplicate-key errors, or genuine corruption. Migrations belong in a **Job** that runs exactly once per release.
4. 137 = 128 + 9 (SIGKILL). Either (a) the container exceeded its **memory limit** and the kernel OOM-killed it — check `Reason: OOMKilled`; or (b) it ignored SIGTERM and was force-killed when `terminationGracePeriodSeconds` expired.

</details>

---

[← Previous: Your First Cluster](07-first-cluster.md) · [All Lessons](../../index.md) · [Next: ReplicaSets →](09-replicasets.md)
