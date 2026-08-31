# Lesson 18 — PersistentVolumes, PVCs & StorageClasses

[← Previous: Volumes](17-volumes.md) · [All Lessons](../../index.md) · [Next: StatefulSets →](19-statefulsets.md)

---

> **In one sentence:** A PersistentVolumeClaim is a coat-check ticket — you ask for "20 GB of fast storage" and get back a disk that survives pods, nodes and reschedules.

**What you will learn**

- The claim-check pattern and why it exists
- PV, PVC, StorageClass and how they bind
- Access modes and what they really mean
- Reclaim policies — and how to avoid deleting data by accident

> **Play with it:** [Interactive storage simulator →](../../interactive/storage.html)

---

## The claim-check pattern

Your application should not know that it is running on an AWS EBS `gp3` volume in `ap-south-1b`. It should say *"I need 20 GB, read-write, reasonably fast"* and get it.

```
  ┌──────────┐   "I need 20Gi, RWO,      ┌──────────────────┐
  │   Pod    │─── fast storage"  ───────►│      PVC         │  the ticket
  └──────────┘                            └────────┬─────────┘
                                                   │ binds to
                                          ┌────────▼─────────┐
                                          │       PV         │  the coat
                                          │  (a real disk)   │
                                          └────────┬─────────┘
                                                   │ provisioned by
                                          ┌────────▼─────────┐
                                          │  StorageClass    │  the cloakroom
                                          │  + CSI driver    │  attendant
                                          └──────────────────┘
```

| Object | Who writes it | Namespaced? | Analogy |
|---|---|---|---|
| **PVC** | The developer | Yes | The ticket you hold |
| **PV** | Usually auto-created | **No** (cluster-wide) | The actual coat |
| **StorageClass** | The platform team | No | The attendant and the rules |

---

## The PVC — what you actually write

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: postgres-data
  namespace: prod
spec:
  accessModes:
    - ReadWriteOnce            # one node may mount it read-write
  resources:
    requests:
      storage: 20Gi            # how much you need
  storageClassName: gp3        # which class; omit to use the default
```

```bash
kubectl apply -f pvc.yaml
kubectl get pvc postgres-data
```
```
NAME            STATUS   VOLUME         CAPACITY   ACCESS MODES   STORAGECLASS   AGE
postgres-data   Bound    pvc-8f3c2a1b   20Gi       RWO            gp3            4s
```

`STATUS: Bound` means a PV was found or created and attached to your claim.

Use it in a pod:

```yaml
spec:
  containers:
    - name: postgres
      image: postgres:16
      volumeMounts:
        - name: data
          mountPath: /var/lib/postgresql/data
          subPath: pgdata          # see the warning below
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: postgres-data
```

> [!TIP]
> **The `subPath: pgdata` here is not optional for Postgres.** Many block-storage volumes contain a `lost+found` directory at their root, and Postgres refuses to initialise into a non-empty directory. Mounting a subdirectory sidesteps it. Several databases have this quirk — if `initdb` complains that the directory is not empty, this is why.

---

## StorageClass — the provisioning rules

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: ebs.csi.aws.com          # which CSI driver
parameters:
  type: gp3
  iops: "3000"
  throughput: "125"
  encrypted: "true"                   # always
  kmsKeyId: alias/eks-ebs
reclaimPolicy: Delete                 # Delete | Retain
allowVolumeExpansion: true            # can grow later
volumeBindingMode: WaitForFirstConsumer
```

Two fields deserve real attention.

### `volumeBindingMode`

| Value | Behaviour |
|---|---|
| `Immediate` | The PV is created as soon as the PVC exists |
| `WaitForFirstConsumer` | Wait until a pod using the PVC is scheduled, **then** create the volume in that pod's zone |

> [!IMPORTANT]
> **Always use `WaitForFirstConsumer` in a multi-AZ cluster.** With `Immediate`, the volume is created in some arbitrary zone. Later, the scheduler may place the pod in a different zone — and an EBS volume cannot cross an availability zone. The pod is stuck `Pending` forever with `volume node affinity conflict`.
>
> `WaitForFirstConsumer` inverts the order: schedule the pod first, then provision the disk where the pod actually landed. This single setting prevents one of the most confusing failures in Kubernetes.

### `reclaimPolicy`

| Value | When the PVC is deleted |
|---|---|
| `Delete` | **The PV and the underlying cloud disk are destroyed.** Data gone. |
| `Retain` | The PV remains (status `Released`); the data is safe but needs manual reattachment |

> [!CAUTION]
> **The default StorageClass on most clouds uses `reclaimPolicy: Delete`.** `kubectl delete pvc postgres-data` therefore deletes your production database's disk, immediately and irreversibly. There is no confirmation prompt and no undo.
>
> For anything you care about, use a StorageClass with `reclaimPolicy: Retain`, and add a finalizer or admission policy that blocks accidental PVC deletion.

```bash
kubectl get storageclass
```
```
NAME            PROVISIONER          RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION
gp3 (default)   ebs.csi.aws.com      Delete          WaitForFirstConsumer   true
gp3-retain      ebs.csi.aws.com      Retain          WaitForFirstConsumer   true
efs-sc          efs.csi.aws.com      Delete          Immediate              false
```

---

## Access modes

| Mode | Short | Meaning |
|---|---|---|
| `ReadWriteOnce` | RWO | One **node** may mount it read-write |
| `ReadOnlyMany` | ROX | Many nodes may mount it read-only |
| `ReadWriteMany` | RWX | Many **nodes** may mount it read-write |
| `ReadWriteOncePod` | RWOP | Exactly one **pod**, cluster-wide (1.29+) |

> [!IMPORTANT]
> **RWO means one NODE, not one pod.** Two pods on the *same* node can both mount an RWO volume read-write. This surprises people who assumed RWO gave them a lock — it does not. If you need a genuine single-writer guarantee, use **`ReadWriteOncePod`**.

What actually supports what:

| Storage | RWO | RWX |
|---|---|---|
| AWS EBS, GCE PD, Azure Disk | ✅ | ❌ |
| AWS EFS, Azure Files, GCP Filestore | ✅ | ✅ |
| NFS | ✅ | ✅ |
| CephFS, Longhorn, Portworx | ✅ | ✅ |

> [!WARNING]
> **Block storage cannot do RWX. Ever.** Requesting `ReadWriteMany` with the EBS driver leaves your PVC `Pending` indefinitely with no obvious error. If several pods must share a filesystem, you need a *file* storage backend (EFS, Filestore, NFS) — or, far better, redesign so they do not: use object storage (S3) for shared files and give each pod its own RWO volume.

---

## The PV lifecycle

```
  Available ──► Bound ──► Released ──► (Delete: gone) or (Retain: manual)
                                  │
                                  └──► Failed
```

| Phase | Meaning |
|---|---|
| `Available` | Free, not yet claimed |
| `Bound` | Attached to a PVC — the normal state |
| `Released` | The PVC was deleted; data still there but **not reusable as-is** |
| `Failed` | Automatic reclamation failed |

> [!IMPORTANT]
> A `Released` PV **cannot be re-bound by a new PVC**, even an identical one. It still holds a `claimRef` pointing at the deleted PVC. To reuse it you must clear that reference:
> ```bash
> kubectl patch pv pvc-8f3c2a1b -p '{"spec":{"claimRef":null}}'
> ```
> It returns to `Available` and can be claimed again. Knowing this one command turns "we lost the data" into a five-minute recovery.

---

## Static provisioning

Occasionally you have a disk that already exists and you want Kubernetes to use it:

```yaml
apiVersion: v1
kind: PersistentVolume
metadata:
  name: legacy-nfs
spec:
  capacity:
    storage: 100Gi
  accessModes: [ReadWriteMany]
  persistentVolumeReclaimPolicy: Retain
  storageClassName: ""            # empty = do not use dynamic provisioning
  nfs:
    server: nfs.internal.example.com
    path: /exports/shared
```

A PVC binds to it by matching on capacity, access mode and storage class. To bind one specific pair, use `volumeName` in the PVC.

---

## Expanding a volume

If `allowVolumeExpansion: true`:

```bash
kubectl patch pvc postgres-data -p '{"spec":{"resources":{"requests":{"storage":"50Gi"}}}}'
kubectl get pvc postgres-data -w
```

The cloud disk grows, then the filesystem is resized — usually online, sometimes requiring a pod restart (watch for the `FileSystemResizePending` condition).

> [!CAUTION]
> **Volumes can only grow, never shrink.** To reduce size you must create a smaller volume and copy the data across. Start conservative; you can always expand.

---

## Snapshots

```yaml
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata:
  name: postgres-backup-2026-08-31
spec:
  volumeSnapshotClassName: csi-aws-vsc
  source:
    persistentVolumeClaimName: postgres-data
```

Restore by creating a PVC from the snapshot:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: postgres-restored
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 20Gi
  dataSource:
    name: postgres-backup-2026-08-31
    kind: VolumeSnapshot
    apiGroup: snapshot.storage.k8s.io
```

> [!WARNING]
> A volume snapshot of a running database is **crash-consistent**, not **application-consistent** — equivalent to pulling the power cable. Postgres and MySQL will recover from their write-ahead log, usually. For a backup you can rely on, use the database's own tooling (`pg_dump`, `pgBackRest`, `mysqldump`, WAL archiving) and treat snapshots as a fast secondary option (Lesson [42](../04-expert/42-disaster-recovery.md)).

---

## Debugging storage

```bash
kubectl get pvc                                    # is it Bound?
kubectl describe pvc postgres-data                 # events explain why not
kubectl get pv
kubectl describe pv <pv-name>
kubectl get storageclass
kubectl get volumeattachment                       # is it attached to a node?
kubectl logs -n kube-system -l app=ebs-csi-controller -c ebs-plugin --tail=50
```

| Symptom | Cause |
|---|---|
| PVC `Pending`, no events | No default StorageClass, or a typo in `storageClassName` |
| PVC `Pending`, "waiting for first consumer" | **Normal** with `WaitForFirstConsumer` — create the pod |
| PVC `Pending`, "no persistent volumes available" | Static provisioning with no matching PV |
| Pod `Pending`, `volume node affinity conflict` | Volume is in a different AZ than the node — use `WaitForFirstConsumer` |
| Pod stuck `ContainerCreating`, `FailedAttachVolume` | RWO volume still attached to a dead node; or CSI driver permission issue |
| `Multi-Attach error` | Two pods on different nodes want the same RWO volume — the classic Deployment-with-PVC mistake |
| PV `Released`, new PVC `Pending` | Clear the stale `claimRef` |

> [!IMPORTANT]
> **`Multi-Attach error for volume` is the signature of a Deployment with a PVC and more than one replica.** All replicas share one PVC; the first pod attaches the RWO volume on node A; the second lands on node B and cannot attach. You will see one pod `Running` and the rest stuck forever.
>
> The fix is a **StatefulSet** with `volumeClaimTemplates`, which gives every replica its own volume (Lesson [19](./19-statefulsets.md)). A Deployment with a PVC only works at `replicas: 1` — and even then, `strategy: Recreate` is required, or a rolling update deadlocks trying to attach the volume to the new pod before releasing it from the old.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Deployment + PVC + replicas > 1 | `Multi-Attach error`; only one pod runs |
| Default `reclaimPolicy: Delete` on production data | `kubectl delete pvc` destroys the disk |
| `Immediate` binding in a multi-AZ cluster | `volume node affinity conflict` |
| Requesting RWX from block storage | PVC `Pending` forever |
| Assuming RWO means one pod | It means one **node** |
| No `allowVolumeExpansion` | Cannot grow; must migrate |
| Snapshot as the only DB backup | Crash-consistent, not app-consistent |
| Forgetting `subPath` for Postgres | `initdb` refuses a non-empty directory |

---

## Try it yourself

**1. See what your cluster offers.**
```bash
kubectl get storageclass
kubectl get sc -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.reclaimPolicy}{"\t"}{.volumeBindingMode}{"\n"}{end}'
```
On kind you get `standard` with the local-path provisioner.

**2. Claim, use, and prove persistence across pod deletion.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: demo-pvc
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
EOF

kubectl get pvc demo-pvc
```
On kind, expect `Pending` with `waiting for first consumer` — that is `WaitForFirstConsumer` working correctly.

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  restartPolicy: Never
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","echo \"written at $(date)\" >> /data/log.txt; cat /data/log.txt; sleep 3600"]
      volumeMounts: [{name: d, mountPath: /data}]
  volumes:
    - name: d
      persistentVolumeClaim: {claimName: demo-pvc}
EOF

sleep 8
kubectl get pvc demo-pvc        # now Bound
kubectl logs writer
```

**3. Delete the pod, create a new one, prove the data is still there.**
```bash
kubectl delete pod writer
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: reader
spec:
  restartPolicy: Never
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","echo '--- surviving data ---'; cat /data/log.txt; sleep 3600"]
      volumeMounts: [{name: d, mountPath: /data}]
  volumes:
    - name: d
      persistentVolumeClaim: {claimName: demo-pvc}
EOF

sleep 8
kubectl logs reader
```
Expected: the line written by the *first* pod. **The data outlived the pod.** That is the entire point of a PV.

**4. Reproduce the Multi-Attach mistake.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: Deployment
metadata:
  name: bad-stateful
spec:
  replicas: 3
  selector: {matchLabels: {app: bad}}
  template:
    metadata: {labels: {app: bad}}
    spec:
      containers:
        - name: app
          image: busybox:1.36
          command: ["sh","-c","sleep 3600"]
          volumeMounts: [{name: d, mountPath: /data}]
      volumes:
        - name: d
          persistentVolumeClaim: {claimName: demo-pvc}
EOF

sleep 15
kubectl get pods -l app=bad
```
On a real multi-node cloud cluster you would see one `Running` and the others stuck in `ContainerCreating` with `Multi-Attach error`. (On single-node kind they may all start — which itself demonstrates that RWO is a *node* constraint, not a pod one.)

```bash
kubectl delete deployment bad-stateful
```

**5. Clean up.**
```bash
kubectl delete pod reader --ignore-not-found
kubectl delete pvc demo-pvc
kubectl get pv        # note what happened to the PV — that is your reclaimPolicy
```

---

## Recap

| Concept | One line |
|---|---|
| PVC | Your request for storage; namespaced; the ticket |
| PV | The actual volume; cluster-scoped; usually auto-created |
| StorageClass | The rules for provisioning; picks the CSI driver and parameters |
| `WaitForFirstConsumer` | Provision the disk **after** the pod is scheduled — essential multi-AZ |
| `reclaimPolicy: Delete` | Deleting the PVC destroys the data |
| `reclaimPolicy: Retain` | Data survives; needs a manual `claimRef` clear to reuse |
| RWO | One **node**, not one pod |
| RWOP | Genuinely one pod, cluster-wide |
| RWX | Requires file storage (EFS/NFS), never block storage |
| Multi-Attach error | A Deployment with a PVC and replicas > 1 — use a StatefulSet |
| Expansion | Grow only, never shrink |

---

## Check yourself

1. Why does a Deployment with 3 replicas and one PVC fail?
2. Your PVC is `Pending` with "waiting for first consumer". Is something wrong?
3. You delete a PVC and the data disappears. What setting caused that?
4. Why can a `Released` PV not be claimed by a new PVC?

<details>
<summary><strong>Answers</strong></summary>

1. All three replicas reference the **same** PVC, which is `ReadWriteOnce` — mountable by one node at a time. The first pod attaches it; pods scheduled to other nodes fail with `Multi-Attach error` and sit in `ContainerCreating`. The correct object is a **StatefulSet** with `volumeClaimTemplates`, giving each replica its own volume.
2. **No — that is correct behaviour** for a StorageClass with `volumeBindingMode: WaitForFirstConsumer`. The volume is deliberately not provisioned until a pod using it is scheduled, so it can be created in the right availability zone. Create a pod and it will bind.
3. The StorageClass had `reclaimPolicy: Delete`, which is the default on most clouds. Deleting the PVC deleted the PV and the underlying cloud disk, with no prompt and no undo. Production data belongs on a `Retain` class.
4. The PV still carries a `claimRef` pointing at the deleted PVC, which reserves it for a claim that no longer exists. Clear it with `kubectl patch pv <name> -p '{"spec":{"claimRef":null}}'` and it becomes `Available` again.

</details>

---

[← Previous: Volumes](17-volumes.md) · [All Lessons](../../index.md) · [Next: StatefulSets →](19-statefulsets.md)
