# Lesson 19 — StatefulSets

[← Previous: PV & PVC](18-pv-pvc.md) · [All Lessons](../../index.md) · [Next: DaemonSets →](20-daemonsets.md)

---

> **In one sentence:** A StatefulSet is a Deployment for things that have an identity — each pod gets a stable name, a stable DNS record, and its own disk that follows it around.

**What you will learn**

- What "identity" means and why databases need it
- Ordinal naming, headless Services and per-pod DNS
- `volumeClaimTemplates`
- Ordered rollout, and the traps that come with it

---

## Cattle vs pets

A Deployment treats pods as **cattle** — interchangeable, nameless, replaceable. `web-6d8f-2xk4n` is not special; kill it and an equally good `web-6d8f-9wp1m` appears.

Some workloads cannot work that way:

- A Postgres primary and its replicas — the replicas must know *which* one is primary
- A Kafka broker — each broker owns specific partitions
- Zookeeper, etcd, Cassandra — quorum members must have stable identities
- Elasticsearch — each node owns specific shards

These are **pets**. `postgres-0` is the primary. It has a name, a disk, and other pods depend on both.

| | Deployment | StatefulSet |
|---|---|---|
| Pod names | `web-6d8f-2xk4n` (random) | `db-0`, `db-1`, `db-2` (ordinal) |
| Name after restart | Different | **The same** |
| Storage | Shared or none | **One PVC per pod**, reattached by name |
| DNS | One Service name for all | **Per-pod DNS record** |
| Start order | All at once | **In order**, 0 then 1 then 2 |
| Delete order | All at once | **Reverse order**, N then ... then 0 |
| Scale down | Random pods | **Highest ordinal first** |

---

## The manifest, line by line

```yaml
# 1. A HEADLESS Service — required. It provides per-pod DNS.
apiVersion: v1
kind: Service
metadata:
  name: postgres
spec:
  clusterIP: None              # ← headless: no virtual IP, DNS returns pod IPs
  selector:
    app: postgres
  ports:
    - port: 5432
      name: pg
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
spec:
  serviceName: postgres        # MUST match the headless Service name
  replicas: 3
  podManagementPolicy: OrderedReady   # or Parallel
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      partition: 0             # see "canary" below

  selector:
    matchLabels:
      app: postgres

  template:
    metadata:
      labels:
        app: postgres
    spec:
      terminationGracePeriodSeconds: 30
      containers:
        - name: postgres
          image: postgres:16
          ports:
            - containerPort: 5432
              name: pg
          env:
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef: {name: pg-secret, key: password}
            - name: PGDATA
              value: /var/lib/postgresql/data/pgdata
          volumeMounts:
            - name: data                       # matches the template below
              mountPath: /var/lib/postgresql/data

  # 2. A PVC TEMPLATE — each pod gets its OWN volume from this
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: [ReadWriteOnce]
        storageClassName: gp3
        resources:
          requests:
            storage: 50Gi
```

Result:

```bash
kubectl get pods,pvc -l app=postgres
```
```
NAME             READY   STATUS    AGE
pod/postgres-0   1/1     Running   3m
pod/postgres-1   1/1     Running   2m
pod/postgres-2   1/1     Running   1m

NAME                                STATUS   VOLUME         CAPACITY
persistentvolumeclaim/data-postgres-0   Bound    pvc-a1b2...    50Gi
persistentvolumeclaim/data-postgres-1   Bound    pvc-c3d4...    50Gi
persistentvolumeclaim/data-postgres-2   Bound    pvc-e5f6...    50Gi
```

PVC names follow `<template-name>-<statefulset-name>-<ordinal>`. That naming is the whole mechanism: delete `postgres-1` and the replacement is also called `postgres-1`, so it finds and reattaches `data-postgres-1` — **the same disk with the same data**.

---

## Per-pod DNS

The headless Service gives every pod its own DNS name:

```
<pod-name>.<service-name>.<namespace>.svc.cluster.local
```

```
postgres-0.postgres.prod.svc.cluster.local  → 10.244.1.7
postgres-1.postgres.prod.svc.cluster.local  → 10.244.2.9
postgres-2.postgres.prod.svc.cluster.local  → 10.244.3.4
```

This is why StatefulSets exist. Your application config can say:

```
PRIMARY_HOST=postgres-0.postgres
REPLICA_HOSTS=postgres-1.postgres,postgres-2.postgres
```

...and those names are correct **forever**, across restarts, reschedules and node failures.

The headless Service itself resolves to *all* pod IPs:

```bash
kubectl run dns --rm -it --image=nicolaka/netshoot --restart=Never -- nslookup postgres
```
```
Name: postgres.prod.svc.cluster.local
Address: 10.244.1.7
Address: 10.244.2.9
Address: 10.244.3.4
```

> [!TIP]
> You usually want **two** Services for a database: the headless one (required, for identity) and a normal ClusterIP one for clients that just need "any replica". Point the ClusterIP Service at a label that only replicas carry, and you get read-replica load balancing for free.

---

## Ordered operations

### Startup — `podManagementPolicy`

| Policy | Behaviour |
|---|---|
| `OrderedReady` (default) | `db-0` must be **Ready** before `db-1` starts, and so on |
| `Parallel` | All pods start at once |

`OrderedReady` matters when pod N must join a cluster formed by pod N-1 — the classic bootstrap sequence for etcd, Zookeeper and Kafka.

> [!WARNING]
> `OrderedReady` has a sharp edge: if `db-0` is unhealthy and never becomes Ready, `db-1` and `db-2` **never start**. A single broken pod blocks the entire StatefulSet. If your system does not require ordered bootstrap, use `Parallel` — it is dramatically more resilient.

### Scale-down — always in reverse

```bash
kubectl scale statefulset postgres --replicas=1
```
Deletes `postgres-2`, then `postgres-1`. Never `postgres-0`.

> [!CAUTION]
> **Scaling down does NOT delete the PVCs.** `data-postgres-1` and `data-postgres-2` remain, still costing money. This is deliberate — it means scaling back up restores the pods with their original data. But it also means abandoned StatefulSets quietly accumulate disks for months.
>
> From Kubernetes 1.27 you can automate it:
> ```yaml
> spec:
>   persistentVolumeClaimRetentionPolicy:
>     whenScaled: Delete       # delete PVCs when scaling down
>     whenDeleted: Retain      # but keep them if the StatefulSet is deleted
> ```
> Choose deliberately. `whenDeleted: Delete` on a database is a footgun.

### Rolling update — reverse order, one at a time

Updates go highest ordinal first: `db-2`, then `db-1`, then `db-0`. Each pod must become Ready before the next begins.

**Canary with `partition`:** pods with an ordinal **below** `partition` are not updated.

```yaml
updateStrategy:
  rollingUpdate:
    partition: 2        # only postgres-2 updates; 0 and 1 stay on the old version
```

Verify `postgres-2`, then lower the partition to 1, then 0. A built-in, controlled canary for stateful systems — genuinely elegant.

---

## Deleting safely

```bash
# Delete the StatefulSet but KEEP the pods running
kubectl delete statefulset postgres --cascade=orphan
```

Useful for major surgery: remove the controller, do the work, recreate it and let it adopt the pods.

```bash
# Delete the StatefulSet and its pods; PVCs remain unless the retention policy says otherwise
kubectl delete statefulset postgres

# Delete the data — irreversible
kubectl delete pvc -l app=postgres
```

---

## Should you run databases on Kubernetes?

An honest answer, because this is a real decision.

**Arguments against:**

- Managed services (RDS, Cloud SQL, Aurora) handle backups, failover, patching and point-in-time recovery, and they do it better than most teams will
- Storage failure modes on Kubernetes are subtle: node affinity conflicts, attach/detach races, zone pinning
- A bad `kubectl delete pvc` is unrecoverable
- Kubernetes' failure detection (~5 minutes, Lesson 5) is slow for a database primary

**Arguments for:**

- Operators (CloudNativePG, Zalando Postgres, Strimzi for Kafka, Vitess) automate failover, backups and upgrades genuinely well now
- One control plane and one deployment model for everything
- No cloud lock-in
- Cost, at scale

> [!IMPORTANT]
> **A pragmatic rule:** use a managed service for your primary transactional database unless you have a specific reason not to and someone on the team who will own it. Use Kubernetes StatefulSets happily for caches, search indexes, message brokers and anything with an excellent operator — these are systems designed for node churn.
>
> The reference platform follows exactly this split: ~279 stateless services on EKS, while Postgres, Redis and Elasticsearch live in managed AWS services (there is Terraform and Ansible tooling for RDS, ElastiCache and Elasticsearch, and none of it deploys a database into the cluster). That is a very common and very defensible architecture.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| No headless Service | Pods get no per-pod DNS; `serviceName` must match |
| `serviceName` typo | Same — DNS records never appear |
| Using a Deployment for a database | `Multi-Attach error` (Lesson [18](./18-pv-pvc.md)) |
| `OrderedReady` with a broken pod 0 | The whole StatefulSet is stuck |
| Assuming scale-down frees storage | PVCs persist and keep billing |
| `whenDeleted: Delete` on production data | Deleting the StatefulSet destroys the data |
| Expecting Deployment-style rollback | StatefulSets have no `rollout undo` for data |
| Not testing the failover path | You discover it does not work during an incident |

---

## Try it yourself

**1. Create a StatefulSet and watch ordered startup.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Service
metadata:
  name: demo
spec:
  clusterIP: None
  selector: {app: demo}
  ports: [{port: 80, name: web}]
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: demo
spec:
  serviceName: demo
  replicas: 3
  selector: {matchLabels: {app: demo}}
  template:
    metadata: {labels: {app: demo}}
    spec:
      containers:
        - name: app
          image: busybox:1.36
          command: ["sh","-c","echo \"I am $(hostname)\" > /data/id.txt; sleep 3600"]
          volumeMounts: [{name: data, mountPath: /data}]
  volumeClaimTemplates:
    - metadata: {name: data}
      spec:
        accessModes: [ReadWriteOnce]
        resources: {requests: {storage: 100Mi}}
EOF

kubectl get pods -l app=demo --watch
```
Watch `demo-0` become Ready **before** `demo-1` is created. `Ctrl+C` when all three are up.

**2. See the stable names and separate volumes.**
```bash
kubectl get pods,pvc -l app=demo
kubectl exec demo-0 -- cat /data/id.txt
kubectl exec demo-2 -- cat /data/id.txt
```

**3. Prove identity survives deletion.**
```bash
kubectl exec demo-1 -- sh -c "echo 'data written by the original demo-1' >> /data/id.txt"
kubectl delete pod demo-1
sleep 20
kubectl get pods -l app=demo
kubectl exec demo-1 -- cat /data/id.txt
```
Expected: the pod is called **`demo-1`** again, and it contains the line the original wrote. **Same name, same disk.** A Deployment could not do this.

**4. Per-pod DNS.**
```bash
kubectl run dns --rm -it --image=nicolaka/netshoot --restart=Never -- sh -c \
  "nslookup demo-0.demo; echo '---'; nslookup demo"
```
The first resolves to one specific pod; the second returns all three.

**5. Reverse-order scale-down, and the PVCs that stay.**
```bash
kubectl scale statefulset demo --replicas=1
kubectl get pods -l app=demo
kubectl get pvc -l app=demo
```
Pods `demo-2` and `demo-1` are gone. **All three PVCs remain.** That is the storage-leak trap.

**6. Clean up — note it takes two commands.**
```bash
kubectl delete statefulset demo
kubectl delete svc demo
kubectl delete pvc -l app=demo        # the data does not go with the StatefulSet
```

---

## Recap

| Concept | One line |
|---|---|
| StatefulSet | Workload for pods with a durable identity |
| Ordinal names | `db-0`, `db-1` — stable across restarts |
| Headless Service | `clusterIP: None`; provides per-pod DNS. Required. |
| `serviceName` | Must match the headless Service |
| `volumeClaimTemplates` | One PVC per pod, named `<tpl>-<sts>-<ordinal>` |
| `OrderedReady` | Pod N waits for pod N-1; a broken pod 0 blocks everything |
| `Parallel` | Start all at once — more resilient when order does not matter |
| Scale down | Reverse order; **PVCs are kept** |
| `partition` | Built-in canary for stateful rollouts |
| Databases | Prefer managed services unless you have an operator and an owner |

---

## Check yourself

1. Why must a StatefulSet have a headless Service?
2. You delete `postgres-1`. What is the replacement called, and what data does it have?
3. You scale from 5 to 2. How much storage are you still paying for?
4. Why does `OrderedReady` sometimes make things worse?

<details>
<summary><strong>Answers</strong></summary>

1. The headless Service (`clusterIP: None`) is what creates the per-pod DNS records `pod-N.service.namespace.svc.cluster.local`. Without stable per-pod addresses, cluster members cannot find each other reliably — which is the entire reason to use a StatefulSet. `spec.serviceName` must name it.
2. It is called **`postgres-1`** again, and it reattaches **`data-postgres-1`** — the identical volume with all its data. Stable identity is the name plus the disk, and both are derived from the ordinal.
3. All **five** volumes. Scaling down deletes pods but retains PVCs so that scaling back up restores the data. Set `persistentVolumeClaimRetentionPolicy.whenScaled: Delete` if you want them cleaned up, and be certain that is what you mean.
4. Because it serialises everything on the health of the lowest ordinal. If `pod-0` cannot become Ready — a bad image, a failing probe, a corrupt volume — pods 1 through N are never even created. Use `Parallel` unless your system genuinely requires ordered bootstrap.

</details>

---

[← Previous: PV & PVC](18-pv-pvc.md) · [All Lessons](../../index.md) · [Next: DaemonSets →](20-daemonsets.md)
