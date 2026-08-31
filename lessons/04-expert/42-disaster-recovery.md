# Lesson 42 — Disaster Recovery

[← Previous: High Availability](41-high-availability.md) · [All Lessons](../../index.md) · [Next: Cost Optimization →](43-cost.md)

---

> **In one sentence:** HA keeps you running through a failure; DR gets you back after a catastrophe — and a backup you have never restored is not a backup.

**What you will learn**

- RTO, RPO and what they cost
- etcd backup and restore
- Velero for workloads and volumes
- Rebuilding a cluster from nothing

---

## HA is not DR

| | High Availability | Disaster Recovery |
|---|---|---|
| Protects against | Component failure | Catastrophic loss |
| Examples | A node dies, an AZ fails | Region gone, cluster deleted, ransomware, `kubectl delete ns prod` |
| Mechanism | Redundancy | Backup and restore |
| Recovery | Automatic, seconds | Manual, minutes to hours |

**HA does not protect you from:**
- A human deleting a namespace, a PVC, or a cluster
- A bad GitOps sync pruning everything
- Ransomware encrypting your volumes
- A corrupt etcd replicated to every member
- A cloud account being suspended

Redundancy replicates mistakes just as reliably as it replicates data.

---

## RTO and RPO

| Term | Question | Determined by |
|---|---|---|
| **RTO** — Recovery Time Objective | How long may recovery take? | Your restore process |
| **RPO** — Recovery Point Objective | How much data may we lose? | Your backup frequency |

```
   last backup           disaster            service restored
        │                    │                       │
        ├────── RPO ─────────┤                       │
        │  (data lost)       ├───────── RTO ─────────┤
        │                    │  (downtime)           │
```

| Tier | RTO | RPO | Cost |
|---|---|---|---|
| Critical (payments) | < 15 min | < 1 min | Very high — warm standby, continuous replication |
| Important | < 4 h | < 1 h | Moderate — hourly backups, tested runbook |
| Standard | < 24 h | < 24 h | Low — daily backups |
| Dev | Best effort | Rebuild | Near zero |

> [!IMPORTANT]
> **Set these numbers with the business, in writing, before an incident.** "As fast as possible" is not a target — it is an argument waiting to happen at 3am. Once you have a number, the engineering follows from it: RPO of 1 minute means continuous replication, not nightly dumps.

---

## What to back up

| Layer | Contains | How |
|---|---|---|
| **Git** | All manifests | Already versioned — **this is your best backup** |
| **etcd** | Every cluster object | `etcdctl snapshot save` (self-managed only) |
| **Kubernetes objects** | Deployments, ConfigMaps, Secrets | Velero |
| **PersistentVolumes** | Application data | Velero + CSI snapshots, or cloud snapshots |
| **Databases** | The data that matters most | Native tools — `pg_dump`, WAL archiving, RDS snapshots |
| **Container images** | Your artefacts | Registry replication |
| **Infrastructure** | VPC, cluster, IAM | Terraform state + code |

> [!IMPORTANT]
> **If you do GitOps, your recovery story is dramatically better.** Every manifest is in Git; rebuilding means creating a cluster and pointing the agent at the repo. The only things you *must* back up separately are **PersistentVolume data** and **secrets**, because those are the things Git does not (and must not) hold.

---

## etcd backup

Only relevant on self-managed clusters. On EKS/GKE/AKS the provider handles etcd — you back up *objects*, not etcd.

```bash
ETCDCTL_API=3 etcdctl snapshot save /backup/etcd-$(date +%F-%H%M).db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key

ETCDCTL_API=3 etcdctl snapshot status /backup/etcd-2026-08-31-0200.db --write-out=table
```

**Restore** — a serious, disruptive operation:

```bash
# 1. Stop the API server on ALL control-plane nodes
mv /etc/kubernetes/manifests/kube-apiserver.yaml /tmp/

# 2. Restore into a NEW data directory (never overwrite the live one)
ETCDCTL_API=3 etcdctl snapshot restore /backup/etcd-2026-08-31-0200.db \
  --data-dir=/var/lib/etcd-restored \
  --initial-cluster=master1=https://10.0.1.10:2380,master2=... \
  --initial-advertise-peer-urls=https://10.0.1.10:2380 \
  --name=master1

# 3. Point etcd at it
mv /var/lib/etcd /var/lib/etcd-old
mv /var/lib/etcd-restored /var/lib/etcd

# 4. Bring the API servers back
mv /tmp/kube-apiserver.yaml /etc/kubernetes/manifests/
```

> [!CAUTION]
> **An etcd restore rewinds the entire cluster.** Everything created after the snapshot is gone — Deployments, Secrets, PVC bindings. Meanwhile the *actual* cloud resources (disks, load balancers) still exist, so you get objects and reality out of sync: PVCs referencing PVs that etcd no longer knows about, orphaned load balancers still billing.
>
> Restore etcd only when the cluster is genuinely unrecoverable. For "someone deleted a namespace", a Velero restore of those objects is far safer and more surgical.

---

## Velero

The standard tool for backing up Kubernetes objects and volumes.

```bash
velero install \
  --provider aws \
  --plugins velero/velero-plugin-for-aws:v1.9.0 \
  --bucket my-velero-backups \
  --backup-location-config region=ap-south-1 \
  --snapshot-location-config region=ap-south-1 \
  --use-node-agent \
  --default-volumes-to-fs-backup=false
```

**Scheduled backups:**

```yaml
apiVersion: velero.io/v1
kind: Schedule
metadata:
  name: daily-full
  namespace: velero
spec:
  schedule: "0 2 * * *"
  template:
    includedNamespaces: ["*"]
    excludedNamespaces: [kube-system, velero]
    snapshotVolumes: true
    defaultVolumesToFsBackup: false
    ttl: 720h                       # keep 30 days
    storageLocation: default
---
apiVersion: velero.io/v1
kind: Schedule
metadata:
  name: hourly-prod
  namespace: velero
spec:
  schedule: "0 * * * *"
  template:
    includedNamespaces: [prod]
    ttl: 168h                       # 7 days of hourly
    snapshotVolumes: true
```

**Hooks for consistent database backups:**

```yaml
metadata:
  annotations:
    pre.hook.backup.velero.io/container: postgres
    pre.hook.backup.velero.io/command: '["/bin/bash","-c","psql -c \"SELECT pg_start_backup(''velero'');\""]'
    post.hook.backup.velero.io/container: postgres
    post.hook.backup.velero.io/command: '["/bin/bash","-c","psql -c \"SELECT pg_stop_backup();\""]'
```

**Commands:**
```bash
velero backup create manual-$(date +%F) --include-namespaces prod --wait
velero backup get
velero backup describe manual-2026-08-31 --details
velero backup logs manual-2026-08-31

velero restore create --from-backup manual-2026-08-31 --wait
velero restore create --from-backup daily-full-20260831020015 \
  --include-namespaces prod \
  --namespace-mappings prod:prod-restored          # restore into a DIFFERENT namespace
velero restore describe <name>
```

> [!TIP]
> **`--namespace-mappings prod:prod-restored` is the safest way to verify a backup.** It restores everything into a parallel namespace where you can inspect it, without touching production. Make this your routine restore test — it is low-risk enough that you will actually do it.

---

## Volume backups

Three approaches, with real trade-offs:

| Method | Consistency | Speed | Portability |
|---|---|---|---|
| **CSI snapshots** | Crash-consistent | Fast (cloud-native) | Same cloud/region only |
| **Restic / Kopia** (file-level) | Crash-consistent | Slow | **Any storage, any cloud** |
| **Application-native** (`pg_dump`, WAL) | **Application-consistent** | Varies | Fully portable |

> [!CAUTION]
> **A volume snapshot of a running database is crash-consistent, not application-consistent** — the equivalent of pulling the power cable. Postgres and MySQL usually recover from their write-ahead log, but "usually" is doing a lot of work in that sentence.
>
> For databases, use the database's own tooling as the primary backup: `pg_dump`/`pgBackRest` with WAL archiving, `mysqldump`/Percona XtraBackup, or the managed service's automated backups plus point-in-time recovery. Treat volume snapshots as a fast secondary option, not the plan.

---

## Rebuilding a cluster from nothing

With GitOps and Terraform this is genuinely routine — which is the point.

```bash
# 1. Infrastructure
cd terraform/components/eks-cluster
terraform apply -var-file=prod.tfvars
aws eks update-kubeconfig --name prod-cluster --region ap-south-1

# 2. The GitOps agent (the only manual step)
kubectl create namespace argocd
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml

# 3. Secrets (from your external store, never from Git)
kubectl apply -f external-secrets-operator.yaml
kubectl apply -f secret-stores/

# 4. The root Application — everything else follows
kubectl apply -f bootstrap/root-app.yaml

# 5. Restore volume data
velero restore create --from-backup daily-full-latest \
  --include-resources persistentvolumeclaims,persistentvolumes --wait

# 6. Verify
kubectl get pods -A | grep -v Running | grep -v Completed
kubectl get application -n argocd
./scripts/smoke-test.sh
```

**Steps 1, 2 and 4 rebuild the entire platform.** That is the payoff for the discipline of the last few lessons.

---

## The runbook

Write this **before** you need it, and keep it outside the systems it describes.

```markdown
# DR Runbook: Total Cluster Loss — Production

**RTO: 2 hours   RPO: 1 hour**
**Owner:** Platform team   **Last tested:** 2026-08-15

## Prerequisites (verify quarterly)
- [ ] Terraform state accessible (S3 bucket, different account)
- [ ] Velero backups present and < 2h old
- [ ] Container images replicated to the DR region
- [ ] Secrets in the external store, in the DR region
- [ ] This runbook readable when the cluster is down (printed / separate wiki)

## 0. Declare (5 min)
- [ ] Open the incident channel; assign an incident commander
- [ ] Update the status page
- [ ] Notify stakeholders with the RTO

## 1. Assess (10 min)
- [ ] Is the cluster recoverable, or must it be rebuilt?
- [ ] Is the region healthy?  → check the cloud status page
- [ ] Is data intact?  → check RDS / snapshots

## 2. Provision (30 min)
- [ ] `terraform apply` in the target region
- [ ] `aws eks update-kubeconfig`
- [ ] Verify nodes are Ready

## 3. Bootstrap (20 min)
- [ ] Install the GitOps agent
- [ ] Restore secrets
- [ ] Apply the root Application; watch sync

## 4. Data (30 min)
- [ ] Restore PVs via Velero, or promote the database replica
- [ ] Verify row counts / integrity checks

## 5. Traffic (15 min)
- [ ] Verify health endpoints
- [ ] Run smoke tests
- [ ] Update DNS / global load balancer
- [ ] Watch error rates for 15 minutes

## 6. Close
- [ ] Update the status page
- [ ] Schedule the post-mortem within 48 hours
- [ ] Log what was slower than expected and fix it
```

> [!IMPORTANT]
> **Store the runbook somewhere that survives the disaster.** A runbook in a wiki hosted on the cluster you are recovering is a joke with a very long setup. Print it, or keep it in a separate provider.

---

## Testing

**Untested backups fail.** The common causes are mundane and universal: the backup job silently stopped weeks ago; credentials expired; the bucket filled; snapshots exclude the volume you care about; nobody knows the restore procedure.

| Test | Frequency | Effort |
|---|---|---|
| Verify backups exist and are recent | **Daily, automated with an alert** | Minutes |
| Restore one namespace to a scratch namespace | Monthly | 30 min |
| Restore a database to a scratch instance and query it | Monthly | 1 hour |
| Full cluster rebuild in a DR region | Quarterly | Half a day |
| Full game day with the on-call team | Yearly | 1 day |

Alert on stale backups:
```promql
# Velero exports metrics — alert if the last successful backup is old
time() - velero_backup_last_successful_timestamp{schedule="daily-full"} > 90000
```

> [!TIP]
> **The quarterly full rebuild is the one that finds the real problems**: an undocumented manual step, a secret nobody knew about, an image only present in the primary region, a DNS record with a 24-hour TTL. Every single one of those is discovered cheaply in a drill and expensively in an incident.

---

## What the reference repo does

It has a dedicated `disaster-recovery/` module — a Python framework that snapshots and re-creates AWS infrastructure per service: VPC, EKS, RDS, ElastiCache, SQS, IAM, Route53, security groups, ELB, secrets and API Gateway, each with its own module, driven by a `master.py` orchestrator and run from a Jenkins pipeline.

The philosophy is **infrastructure-level DR**: capture the cloud resources needed to rebuild the environment elsewhere, rather than relying on cluster-level backups.

There is also a nice touch in the cost-saving path: the nightly HPA scaler backs up every HPA's `minReplicas` to a JSON file **and uploads it to S3** — both a `latest` copy and a timestamped archive — before scaling down. That is exactly right: any automated process that mutates production state should snapshot what it is about to change, somewhere durable and outside the cluster, so the change can always be undone.

**What a setup like this benefits from adding:** Velero, for the Kubernetes-object and PV layer. Infrastructure DR rebuilds the *platform*; Velero restores the *workloads and their data*. They solve different halves, and you want both.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Never testing a restore | The backup is decorative |
| Backups in the same account/region | The disaster takes them too |
| No monitoring on backup jobs | Silent failure for months |
| Snapshots as the only DB backup | Crash-consistent, not app-consistent |
| Runbook on the failed cluster | Unreadable when needed |
| No documented RTO/RPO | Arguments during the incident |
| Forgetting secrets | Restored cluster cannot start anything |
| Images only in the primary region | Nothing can be pulled |
| Not backing up before a risky operation | No undo |

---

## Try it yourself

**1. Install Velero with MinIO (local, no cloud account).**
```bash
kubectl create namespace velero
kubectl -n velero create deployment minio --image=minio/minio -- server /data --console-address ":9001"
kubectl -n velero expose deployment minio --port=9000
kubectl -n velero set env deployment/minio MINIO_ROOT_USER=minio MINIO_ROOT_PASSWORD=minio123
kubectl -n velero rollout status deployment/minio

cat > /tmp/credentials-velero <<'EOF'
[default]
aws_access_key_id=minio
aws_secret_access_key=minio123
EOF

kubectl -n velero exec deploy/minio -- mkdir -p /data/velero

velero install \
  --provider aws \
  --plugins velero/velero-plugin-for-aws:v1.9.0 \
  --bucket velero \
  --secret-file /tmp/credentials-velero \
  --use-volume-snapshots=false \
  --backup-location-config region=minio,s3ForcePathStyle=true,s3Url=http://minio.velero.svc:9000
kubectl -n velero rollout status deployment/velero
```

**2. Create something worth losing.**
```bash
kubectl create namespace precious
kubectl -n precious create deployment app --image=nginx:1.25 --replicas=2
kubectl -n precious create configmap important --from-literal=key=irreplaceable-value
kubectl -n precious expose deployment app --port=80
kubectl -n precious get all,configmap
```

**3. Back it up.**
```bash
velero backup create precious-backup --include-namespaces precious --wait
velero backup describe precious-backup --details
```

**4. Simulate the disaster.**
```bash
kubectl delete namespace precious
kubectl get namespace precious
```
Gone.

**5. Restore.**
```bash
velero restore create --from-backup precious-backup --wait
kubectl -n precious get all,configmap
kubectl -n precious get configmap important -o jsonpath='{.data.key}{"\n"}'
```
Expected: `irreplaceable-value`. **You just recovered from a deleted namespace.**

**6. Practise the safe verification pattern.**
```bash
velero restore create verify-$(date +%s) \
  --from-backup precious-backup \
  --namespace-mappings precious:precious-verify --wait
kubectl -n precious-verify get all
```
The same backup restored to a parallel namespace — **this is how you test restores without risking production.**

**7. Clean up.**
```bash
kubectl delete namespace precious precious-verify --ignore-not-found
velero backup delete precious-backup --confirm
```

---

## Recap

| Concept | One line |
|---|---|
| HA vs DR | Redundancy vs recovery; HA replicates your mistakes too |
| RTO | How long recovery may take |
| RPO | How much data you may lose |
| Best backup | **Git**, if you do GitOps |
| Must back up separately | PV data and secrets |
| etcd restore | Rewinds the whole cluster; last resort only |
| Velero | Objects + volumes; scheduled; hooks for DB consistency |
| `--namespace-mappings` | Test restores safely in a parallel namespace |
| DB backups | Application-native, not just snapshots |
| Runbook | Written in advance, stored outside the cluster |
| Testing | Daily freshness check, monthly restore, quarterly rebuild |

---

## Check yourself

1. Why does HA not protect against `kubectl delete namespace prod`?
2. Why is a volume snapshot not a good database backup?
3. If you do GitOps, what must you still back up separately?
4. Why is a quarterly full rebuild drill worth half a day?

<details>
<summary><strong>Answers</strong></summary>

1. Because deletion is a **legitimate, replicated API operation**. Every replica dutifully removes its pods; the controllers cascade the delete; etcd records it on every member. Redundancy propagates correct instructions faithfully — including destructive ones. Only a point-in-time backup can undo it.
2. It is **crash-consistent**, equivalent to pulling the power cable mid-transaction. The database usually recovers from its write-ahead log, but you have no guarantee, no integrity verification, and no ability to restore to a point in time between snapshots. Use the database's own tooling (`pg_dump`, WAL archiving, managed automated backups) as the primary.
3. **PersistentVolume data and secrets.** Git holds every manifest, so the cluster's shape is fully recoverable. But application data is not in Git (it is in volumes and databases), and secrets must not be in Git in plaintext — they live in an external secret store that needs its own backup and its own DR plan.
4. Because it finds the failures that only appear under real conditions: an undocumented manual step, a secret nobody knew existed, an image present only in the primary region, a DNS record with a 24-hour TTL, an IAM role that does not exist in the DR account. Each of those costs half an hour in a drill and several hours during an actual outage, with everyone watching.

</details>

---

[← Previous: High Availability](41-high-availability.md) · [All Lessons](../../index.md) · [Next: Cost Optimization →](43-cost.md)
