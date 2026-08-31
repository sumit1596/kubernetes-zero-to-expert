# Lesson 20 — DaemonSets

[← Previous: StatefulSets](19-statefulsets.md) · [All Lessons](../../index.md) · [Next: Jobs & CronJobs →](21-jobs-cronjobs.md)

---

> **In one sentence:** A DaemonSet runs exactly one copy of a pod on every node — automatically, including nodes that do not exist yet.

**What you will learn**

- What a DaemonSet is for and how it differs from a Deployment
- Node selection and tolerations
- Update strategies
- The DaemonSets already running in your cluster

---

## One pod per node

```
      Deployment (replicas: 3)          DaemonSet
   ┌────────┐ ┌────────┐ ┌────────┐   ┌────────┐ ┌────────┐ ┌────────┐
   │ node-1 │ │ node-2 │ │ node-3 │   │ node-1 │ │ node-2 │ │ node-3 │
   │  [p]   │ │  [p]   │ │        │   │  [d]   │ │  [d]   │ │  [d]   │
   │  [p]   │ │        │ │        │   │        │ │        │ │        │
   └────────┘ └────────┘ └────────┘   └────────┘ └────────┘ └────────┘
   scheduler decides placement         exactly one per node, always
```

Add a fourth node and the DaemonSet controller immediately places a pod on it — no scaling command, no configuration change. Remove a node and its pod goes with it.

**You never set `replicas` on a DaemonSet.** The node count *is* the replica count.

---

## What DaemonSets are for

Anything that must observe or serve the **node itself**:

| Purpose | Examples |
|---|---|
| Log collection | Fluent Bit, Fluentd, Filebeat, Promtail, Vector |
| Node metrics | node-exporter, cAdvisor, Datadog agent |
| Networking | Calico, Cilium, AWS VPC CNI, kube-proxy |
| Storage | CSI node plugins, Longhorn, Ceph |
| Security | Falco, Sysdig, antivirus scanners |
| Node config | Kernel tuning, sysctl setters, GPU device plugins |

The pattern: these need `hostPath` access to node directories (`/var/log`, `/proc`, `/sys`), host networking, or per-node placement — none of which a Deployment can guarantee.

Look at what is already running:

```bash
kubectl get daemonsets -A
```
```
NAMESPACE     NAME               DESIRED   CURRENT   READY   NODE SELECTOR   AGE
kube-system   aws-node           3         3         3       <none>          14d
kube-system   kube-proxy         3         3         3       <none>          14d
kube-system   ebs-csi-node       3         3         3       <none>          14d
monitoring    node-exporter      3         3         3       <none>          9d
logging       fluent-bit         3         3         3       <none>          9d
```

`DESIRED` equals your node count. It always will.

---

## The manifest, line by line

A realistic log collector:

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: fluent-bit
  namespace: logging
spec:
  selector:
    matchLabels:
      app: fluent-bit

  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1        # update one node at a time
      # maxSurge: 0            # DaemonSets cannot surge by default

  template:
    metadata:
      labels:
        app: fluent-bit
    spec:
      # 1. Run on EVERY node, including tainted ones
      tolerations:
        - operator: Exists              # tolerate ANY taint — see note below
        - key: node.kubernetes.io/disk-pressure
          operator: Exists
          effect: NoSchedule

      # 2. Node agents usually need elevated access
      serviceAccountName: fluent-bit
      hostNetwork: false                # true only if you really need the host NIC
      dnsPolicy: ClusterFirst

      # 3. Do not let the autoscaler evict this pod to shrink a node
      priorityClassName: system-node-critical

      containers:
        - name: fluent-bit
          image: fluent/fluent-bit:2.2

          resources:                     # ALWAYS set these on DaemonSets
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              memory: 200Mi

          volumeMounts:
            - name: varlog
              mountPath: /var/log
              readOnly: true             # read-only wherever possible
            - name: containers
              mountPath: /var/lib/docker/containers
              readOnly: true
            - name: config
              mountPath: /fluent-bit/etc/

          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]

      volumes:
        - name: varlog
          hostPath: {path: /var/log}
        - name: containers
          hostPath: {path: /var/lib/docker/containers}
        - name: config
          configMap: {name: fluent-bit-config}
```

> [!IMPORTANT]
> **`tolerations: [{operator: Exists}]` tolerates every taint in existence**, including `NoExecute` taints on unhealthy nodes. That is usually what you want for a log collector — you especially want logs from a node that is having trouble. But it also means the pod stays on a node being drained for shutdown. Be deliberate: for most agents this is correct; for anything else it is too broad.

> [!WARNING]
> **Always set resource requests on DaemonSets, and keep them small.** A DaemonSet's cost is multiplied by your node count. A request of 500m CPU across 100 nodes reserves **50 cores** permanently — capacity the scheduler will never give to your applications. Node agents should typically request 50–100m CPU and 64–128 Mi memory. Measure with `kubectl top pod` and set requests just above the real p95.

---

## Restricting to some nodes

DaemonSets do not have to run everywhere.

```yaml
spec:
  template:
    spec:
      nodeSelector:
        gpu: "true"                    # only GPU nodes
```

Or with affinity for richer rules:

```yaml
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
              - matchExpressions:
                  - key: node.kubernetes.io/instance-type
                    operator: In
                    values: [g4dn.xlarge, g5.xlarge]
```

Common uses: GPU device plugins on GPU nodes only, a specialised agent on a particular node pool, or an OS-specific agent (`kubernetes.io/os: linux`).

`DESIRED` then reflects only the matching nodes.

---

## Update strategies

| Strategy | Behaviour |
|---|---|
| `RollingUpdate` (default) | Replace pods node by node, `maxUnavailable` at a time |
| `OnDelete` | Only replace a pod when you manually delete it |

`OnDelete` is for changes so sensitive you want to control each node yourself — a CNI upgrade, for instance, where a mistake can partition the cluster.

```bash
kubectl rollout status daemonset/fluent-bit
kubectl rollout undo daemonset/fluent-bit
kubectl rollout restart daemonset/fluent-bit
```

> [!TIP]
> **`maxUnavailable: 1` is slow on a 200-node cluster** — 200 sequential pod replacements. Raise it to a percentage (`maxUnavailable: 10%`) for non-critical agents. For a CNI, keep it at 1: replacing network plugins on many nodes simultaneously can take out the cluster.

---

## DaemonSet vs the alternatives

| Need | Use |
|---|---|
| One pod per node, always | **DaemonSet** |
| N pods, scheduler decides where | Deployment |
| N pods with identity and storage | StatefulSet |
| One pod per node, but only sometimes | DaemonSet + `nodeSelector` |
| A pod on a node before the kubelet is fully up | **Static pod** (Lesson [6](../01-beginner/06-worker-nodes.md)) |

> [!NOTE]
> **Why not a Deployment with anti-affinity?** You could write a Deployment with `replicas: <node count>` and pod anti-affinity to force one per node. It half-works — but you must update `replicas` every time the node count changes, new nodes get nothing until you do, and cluster autoscaling breaks it constantly. A DaemonSet is declarative about the actual intent: "every node."

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Setting `replicas` | Rejected — DaemonSets have no such field |
| No resource requests | Multiplied across every node; can starve the cluster |
| Requests too large | Permanently reserves capacity on every node |
| No tolerations | Missing from tainted nodes — exactly the ones you want logs from |
| `hostPath` mounted read-write | Unnecessary node-level attack surface |
| No `priorityClassName` | The autoscaler evicts your agent while consolidating nodes |
| `maxUnavailable: 1` on 500 nodes | An upgrade takes hours |
| Using a DaemonSet for an app | You wanted a Deployment |

---

## Try it yourself

**1. Inspect the DaemonSets you already have.**
```bash
kubectl get ds -A
kubectl get nodes --no-headers | wc -l        # DESIRED should match
kubectl describe ds kube-proxy -n kube-system | head -30
```

**2. Create your own.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: node-info
spec:
  selector: {matchLabels: {app: node-info}}
  template:
    metadata: {labels: {app: node-info}}
    spec:
      tolerations:
        - operator: Exists
      containers:
        - name: info
          image: busybox:1.36
          command:
            - sh
            - -c
            - |
              echo "pod $POD_NAME running on node $NODE_NAME"
              echo "host /etc/hostname says: $(cat /host/etc/hostname 2>/dev/null || echo n/a)"
              sleep 3600
          env:
            - name: NODE_NAME
              valueFrom: {fieldRef: {fieldPath: spec.nodeName}}
            - name: POD_NAME
              valueFrom: {fieldRef: {fieldPath: metadata.name}}
          resources:
            requests: {cpu: 10m, memory: 16Mi}
            limits: {memory: 32Mi}
          volumeMounts:
            - name: hostetc
              mountPath: /host/etc
              readOnly: true
      volumes:
        - name: hostetc
          hostPath: {path: /etc}
EOF

kubectl get ds node-info
kubectl get pods -l app=node-info -o wide
```
Exactly one pod per node, each on a different node.

**3. Read all their logs at once.**
```bash
kubectl logs -l app=node-info --prefix --tail=3
```
The `--prefix` flag labels each line with its pod — invaluable for DaemonSets.

**4. Watch it react to a new node.** (kind)
```bash
# In another terminal, if you have a kind cluster named "learn":
# docker exec ... is complex; simplest is to note DESIRED tracks nodes:
kubectl get ds node-info -o jsonpath='{.status.desiredNumberScheduled}{"\n"}'
kubectl get nodes --no-headers | wc -l
```
The two numbers are always equal. That relationship is maintained by the controller, not by you.

**5. Prove you cannot set replicas.**
```bash
kubectl scale daemonset node-info --replicas=1
```
Expected: `error: cannot scale resource daemonsets`. There is no such concept.

**6. Clean up.**
```bash
kubectl delete ds node-info
```

---

## Recap

| Concept | One line |
|---|---|
| DaemonSet | Exactly one pod per node, automatically |
| No `replicas` | The node count is the replica count |
| Use for | Log agents, metrics, CNI, CSI node plugins, security agents |
| Tolerations | Needed to reach tainted/control-plane nodes |
| `nodeSelector` | Restrict to a subset of nodes |
| Resource requests | Multiplied by node count — keep them small, always set them |
| `priorityClassName` | Stops the autoscaler evicting your agent |
| `RollingUpdate` / `OnDelete` | Node-by-node, or fully manual |

---

## Check yourself

1. Why does a DaemonSet have no `replicas` field?
2. Your log agent is missing on three nodes. What is the most likely cause?
3. Why do DaemonSet resource requests matter more than a Deployment's?
4. When would you choose `OnDelete`?

<details>
<summary><strong>Answers</strong></summary>

1. Because the desired count is not a number you choose — it is derived from the set of nodes that match the pod's constraints. The controller recomputes it whenever nodes join or leave, which is exactly the behaviour you want for a node agent.
2. Those nodes have **taints the DaemonSet does not tolerate** — a dedicated node pool, a control-plane taint, or a `NoSchedule` taint from an autoscaler. Check `kubectl describe node <node> | grep Taints` and add matching tolerations. Second possibility: a `nodeSelector` or affinity rule that excludes them.
3. The request is reserved on **every** node. A 500m request on a 100-node cluster permanently removes 50 cores from schedulable capacity — capacity you are paying for and cannot use. A Deployment's requests are consumed once per replica, wherever they land.
4. When a rolling update is dangerous enough that you want to control it node by node. The classic case is a **CNI plugin** upgrade: an automated rollout that goes wrong can partition the cluster network, and you would rather validate one node before touching the rest.

</details>

---

[← Previous: StatefulSets](19-statefulsets.md) · [All Lessons](../../index.md) · [Next: Jobs & CronJobs →](21-jobs-cronjobs.md)
