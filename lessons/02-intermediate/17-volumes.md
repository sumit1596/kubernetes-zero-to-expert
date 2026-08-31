# Lesson 17 — Volumes

[← Previous: Secrets](16-secrets.md) · [All Lessons](../../index.md) · [Next: PV & PVC →](18-pv-pvc.md)

---

> **In one sentence:** A container's filesystem is destroyed when it restarts, so a volume is any directory that outlives the container or is shared between containers.

**What you will learn**

- Why the container filesystem is ephemeral
- `emptyDir`, `hostPath`, `projected`, and the rest
- Volume lifetime: container vs pod vs cluster
- When `hostPath` is legitimate and when it is dangerous

---

## The container filesystem is a lie

A container's writable layer (Lesson [2](../01-beginner/02-containers-docker.md)) exists only as long as **that container instance**. Not the pod — the container.

```
Container restarts (crash, liveness probe kill, OOM)
        │
        ▼
  Writable layer DESTROYED. New empty one created.
  Your /var/log/app.log, your uploads, your SQLite file: gone.
```

Three distinct lifetimes to keep straight:

| Scope | Survives container restart | Survives pod deletion | Survives node loss |
|---|---|---|---|
| Container writable layer | ❌ | ❌ | ❌ |
| `emptyDir` volume | ✅ | ❌ | ❌ |
| `hostPath` volume | ✅ | ✅ | ❌ |
| PersistentVolume (network) | ✅ | ✅ | ✅ |

> [!IMPORTANT]
> **`emptyDir` survives a container restart but not a pod restart.** This distinction matters more than almost anything else in this lesson. A crashed and restarted container rejoins its pod and finds its `emptyDir` intact. But when the *pod* is replaced — every deploy, every eviction, every node drain — the `emptyDir` is deleted forever.

---

## The volume mechanism

Two halves, always:

```yaml
spec:
  volumes:                        # 1. DECLARE it at pod level
    - name: cache
      emptyDir: {}

  containers:
    - name: app
      volumeMounts:               # 2. MOUNT it into a container
        - name: cache             #    (must match the volume name)
          mountPath: /var/cache   #    where it appears in this container
    - name: sidecar
      volumeMounts:
        - name: cache             #    same volume, different container
          mountPath: /data        #    can be a different path
```

The volume belongs to the **pod**. Each container chooses whether and where to mount it. Two containers mounting the same volume see the same files — that is how sidecars work (Lesson [8](../01-beginner/08-pods.md)).

Useful `volumeMounts` fields:

```yaml
volumeMounts:
  - name: data
    mountPath: /data
    readOnly: true            # mount read-only
    subPath: app1             # mount only THIS subdirectory of the volume
    subPathExpr: $(POD_NAME)  # subPath with env var expansion
```

---

## `emptyDir` — scratch space

Created empty when the pod is scheduled, deleted when the pod is removed.

```yaml
volumes:
  - name: cache
    emptyDir:
      sizeLimit: 1Gi            # the pod is EVICTED if it exceeds this
```

```yaml
volumes:
  - name: fast-cache
    emptyDir:
      medium: Memory            # tmpfs — RAM-backed, very fast
      sizeLimit: 256Mi
```

> [!WARNING]
> **`medium: Memory` counts against your container's memory limit.** Writing 500 MB into a RAM-backed `emptyDir` in a pod with a 512 Mi limit gets you OOMKilled — and the culprit is invisible in your application's heap profile. Always set `sizeLimit`, and budget it inside your memory limit.

Good uses:

- Scratch space for processing (image resizing, video transcoding)
- Sharing files between containers in a pod (the sidecar pattern)
- A cache you are happy to lose
- A writable `/tmp` when `readOnlyRootFilesystem: true` (Lesson [31](../03-advanced/31-pod-security.md))

That last one is very common in hardened deployments:

```yaml
securityContext:
  readOnlyRootFilesystem: true
volumeMounts:
  - name: tmp
    mountPath: /tmp
volumes:
  - name: tmp
    emptyDir: {}
```

> [!NOTE]
> Without `sizeLimit`, an `emptyDir` can fill the node's disk, trigger `DiskPressure`, and cause the kubelet to evict pods across the whole node — including other people's. Always set it.

---

## `hostPath` — a directory from the node

Mounts a path from the **node's own filesystem** into the pod.

```yaml
volumes:
  - name: varlog
    hostPath:
      path: /var/log/app
      type: DirectoryOrCreate
```

`type` values: `DirectoryOrCreate`, `Directory`, `FileOrCreate`, `File`, `Socket`, `CharDevice`, `BlockDevice`, or empty (no check).

> [!CAUTION]
> **`hostPath` is a security risk and a portability trap.**
>
> - **Escape vector.** `hostPath: /` with write access effectively owns the node. Mounting `/var/run/docker.sock` or the kubelet's directory gives a pod full control of everything on that machine.
> - **Node-bound.** The data lives on one specific node. If the pod is rescheduled elsewhere it finds an empty directory — silently.
> - **No capacity management.** The pod can fill the node's disk.
> - **Blocked in hardened clusters.** Pod Security `baseline` and `restricted` forbid it (Lesson [31](../03-advanced/31-pod-security.md)).
>
> Never use `hostPath` for application data. Use a PersistentVolume (Lesson [18](./18-pv-pvc.md)).

### When `hostPath` IS legitimate

For **node-level agents** that are *supposed* to be node-bound — always as a DaemonSet (Lesson [20](./20-daemonsets.md)):

| Use | Path |
|---|---|
| Log collection | `/var/log`, `/var/lib/docker/containers` |
| Node metrics | `/proc`, `/sys` (read-only) |
| CNI plugins | `/etc/cni/net.d`, `/opt/cni/bin` |
| Storage drivers | `/var/lib/kubelet` |

The reference repo uses `hostPath` for exactly this — per-pod log directories on the node:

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

Each pod writes into `<namespace>/<pod-name>/` on the node, and a node-level log agent ships it. The `subPathExpr` is the clever part — one shared `hostPath`, but no two pods can collide.

> [!TIP]
> **The modern alternative:** write logs to **stdout** and let the container runtime handle them. Then log collection needs no application-side volumes at all, and it works identically on every platform. The reference repo's approach is a legacy of migrating from VMs, where apps already wrote to files. If you are starting fresh, write to stdout (Lesson [34](../03-advanced/34-logging.md)).

---

## `projected` — combine several sources

Merge ConfigMaps, Secrets, downward API and service account tokens into one directory:

```yaml
volumes:
  - name: combined
    projected:
      defaultMode: 0444
      sources:
        - configMap:
            name: app-config
            items:
              - key: config.json
                path: config.json
        - secret:
            name: db-creds
            items:
              - key: password
                path: db-password
        - downwardAPI:
            items:
              - path: pod-name
                fieldRef:
                  fieldPath: metadata.name
        - serviceAccountToken:
            path: token
            expirationSeconds: 3600      # short-lived, auto-rotated
            audience: vault
```

That last source is how modern, bounded service account tokens are delivered (Lesson [29](../03-advanced/29-serviceaccounts.md)) — every pod gets one automatically.

---

## `downwardAPI` as files

Lesson 8 covered the env-var form. The file form can expose **labels and annotations**, which env vars cannot:

```yaml
volumes:
  - name: podinfo
    downwardAPI:
      items:
        - path: labels
          fieldRef:
            fieldPath: metadata.labels
        - path: annotations
          fieldRef:
            fieldPath: metadata.annotations
        - path: cpu_limit
          resourceFieldRef:
            containerName: app
            resource: limits.cpu
            divisor: 1m
```

And unlike env vars, these **update** when the labels or annotations change.

---

## Ephemeral volume types, summarised

| Type | Lifetime | Use for |
|---|---|---|
| `emptyDir` | Pod | Scratch, sidecar sharing, writable `/tmp` |
| `emptyDir` + `medium: Memory` | Pod | Fast tmpfs cache (counts against memory limit) |
| `hostPath` | Node | Node agents only — never app data |
| `configMap` | Pod | Configuration files (Lesson [15](./15-configmaps.md)) |
| `secret` | Pod | Credentials, tmpfs-backed (Lesson [16](./16-secrets.md)) |
| `projected` | Pod | Several sources merged into one directory |
| `downwardAPI` | Pod | Pod metadata as files |
| `persistentVolumeClaim` | **Cluster** | Real durable data (Lesson [18](./18-pv-pvc.md)) |
| `csi` (ephemeral) | Pod | Driver-provided ephemeral storage |

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Storing uploads in the container filesystem | Lost on every restart |
| Expecting `emptyDir` to survive a deploy | It does not — pod replacement deletes it |
| `hostPath` for application data | Data is stranded when the pod moves nodes |
| No `sizeLimit` on `emptyDir` | Fills the node disk; evicts unrelated pods |
| `medium: Memory` without budgeting | Silent OOMKill |
| Mounting over a populated directory | Hides the original files; container fails to start |
| Mounting a ConfigMap read-write | It is read-only regardless |
| Forgetting the `volumes` entry | `volume not found` — the pod never starts |

---

## Try it yourself

**1. Watch the container filesystem vanish.**
```bash
kubectl run ephemeral --image=busybox --restart=Never -- sh -c "sleep 3600"
kubectl exec ephemeral -- sh -c "echo 'important data' > /data.txt; cat /data.txt"

# force a container restart by killing PID 1
kubectl exec ephemeral -- kill 1
sleep 12
kubectl exec ephemeral -- cat /data.txt
```
Expected: `cat: can't open '/data.txt': No such file or directory`. **The file is gone.**
```bash
kubectl delete pod ephemeral
```

**2. Now with an `emptyDir` — survives the restart.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: persisted
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","sleep 3600"]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      emptyDir:
        sizeLimit: 100Mi
EOF

sleep 5
kubectl exec persisted -- sh -c "echo 'important data' > /data/file.txt"
kubectl exec persisted -- kill 1
sleep 12
kubectl exec persisted -- cat /data/file.txt
```
Expected: `important data`. **Survived the container restart.**

**3. But not the pod restart.**
```bash
kubectl delete pod persisted
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: persisted
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","sleep 3600"]
      volumeMounts: [{name: data, mountPath: /data}]
  volumes:
    - name: data
      emptyDir: {}
EOF
sleep 6
kubectl exec persisted -- ls -la /data/
```
Expected: an empty directory. **New pod, new `emptyDir`.** That is the boundary to remember.
```bash
kubectl delete pod persisted
```

**4. Share a volume between containers.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: shared
spec:
  volumes:
    - name: work
      emptyDir: {}
  containers:
    - name: producer
      image: busybox:1.36
      command: ["sh","-c","n=0; while true; do echo \"item $n\" >> /w/queue.txt; n=$((n+1)); sleep 3; done"]
      volumeMounts: [{name: work, mountPath: /w}]
    - name: consumer
      image: busybox:1.36
      command: ["sh","-c","sleep 4; tail -f /w/queue.txt"]
      volumeMounts: [{name: work, mountPath: /input}]   # different path, same data
EOF

sleep 12
kubectl logs shared -c consumer
kubectl delete pod shared
```

**5. Prove Secret volumes are tmpfs.**
```bash
kubectl create secret generic tmpfs-demo --from-literal=k=v
kubectl run tmpfs-check --image=busybox --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"tmpfs-check","image":"busybox","command":["sh","-c","mount | grep -E \"secret|tmpfs\" | head -5; sleep 60"],"volumeMounts":[{"name":"s","mountPath":"/s"}]}],"volumes":[{"name":"s","secret":{"secretName":"tmpfs-demo"}}]}}'
sleep 6
kubectl logs tmpfs-check
kubectl delete pod tmpfs-check; kubectl delete secret tmpfs-demo
```
The mount type is `tmpfs` — RAM, never the node's disk.

---

## Recap

| Concept | One line |
|---|---|
| Container filesystem | Destroyed on every container restart |
| Volume | A directory that outlives the container or is shared between containers |
| Declared at pod level | Mounted per container, at any path |
| `emptyDir` | Survives container restart, dies with the pod |
| `medium: Memory` | tmpfs; counts against the memory limit |
| `sizeLimit` | Always set it, or you risk evicting the whole node |
| `hostPath` | Node's filesystem; node agents only, never app data |
| `subPathExpr` | `subPath` with env var expansion — per-pod directories |
| `projected` | Merge ConfigMap + Secret + downward API + SA token |
| Real durability | PersistentVolume (next lesson) |

---

## Check yourself

1. A container OOMKills and restarts. Does its `emptyDir` data survive?
2. Why is `hostPath` dangerous for application data?
3. You set `readOnlyRootFilesystem: true` and the app crashes. What is the likely fix?
4. Your `emptyDir` with `medium: Memory` causes OOMKills. Why?

<details>
<summary><strong>Answers</strong></summary>

1. **Yes.** `emptyDir` belongs to the **pod**, not the container. A restarted container rejoins the same pod and remounts the same volume. It is only deleted when the pod itself is removed — which happens on every deploy, eviction and node drain.
2. The data lives on **one specific node**. When the pod is rescheduled — after a node upgrade, an eviction or a scale event — it lands elsewhere and finds an empty directory, with no error. Add the security risk (`hostPath` can expose the node's filesystem and sockets) and it is disqualified for application data.
3. The app needs somewhere to write — usually `/tmp`, and often a framework cache or PID directory. Mount an `emptyDir` at each writable path. Find them with `kubectl logs` looking for "read-only file system" errors.
4. A `Memory`-backed `emptyDir` is **tmpfs**, which is RAM, and it is charged to the pod's memory cgroup. Files written there count toward the container's memory limit exactly like heap allocations. Set `sizeLimit` and make sure `limit ≥ heap + tmpfs + overhead`.

</details>

---

[← Previous: Secrets](16-secrets.md) · [All Lessons](../../index.md) · [Next: PV & PVC →](18-pv-pvc.md)
