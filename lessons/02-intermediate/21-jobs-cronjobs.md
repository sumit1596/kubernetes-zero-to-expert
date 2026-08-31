# Lesson 21 — Jobs & CronJobs

[← Previous: DaemonSets](20-daemonsets.md) · [All Lessons](../../index.md) · [Next: Resources →](22-resources.md)

---

> **In one sentence:** A Job runs a pod until it succeeds and then stops; a CronJob creates Jobs on a schedule.

**What you will learn**

- Run-to-completion workloads
- `completions`, `parallelism`, `backoffLimit`
- CronJob schedules, concurrency policy, missed runs
- Database migrations done properly

---

## Not everything is a server

Deployments assume your pod runs forever. Some work is finite:

- Database migrations
- Nightly reports
- Batch imports
- Image processing queues
- Backups and cleanup

A Deployment would restart these endlessly. A **Job** understands "done".

| | Deployment | Job |
|---|---|---|
| Expected end | Never | Success (exit 0) |
| `restartPolicy` | `Always` | `OnFailure` or `Never` |
| Completion | Meaningless | Tracked |
| Retries | Infinite restarts | Bounded by `backoffLimit` |

---

## A Job, line by line

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: db-migrate
spec:
  backoffLimit: 3              # retry up to 3 times before giving up
  activeDeadlineSeconds: 600   # hard kill after 10 minutes, no matter what
  ttlSecondsAfterFinished: 3600  # auto-delete the Job 1h after it finishes
  completions: 1               # how many successful pods are required
  parallelism: 1               # how many pods may run at once

  template:
    spec:
      restartPolicy: Never     # REQUIRED: Never or OnFailure. Not Always.
      containers:
        - name: migrate
          image: myrepo/app:2.3.1
          command: ["python", "manage.py", "migrate"]
          env:
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef: {name: db-creds, key: url}
          resources:
            requests: {cpu: 100m, memory: 256Mi}
            limits: {memory: 512Mi}
```

```bash
kubectl apply -f job.yaml
kubectl get jobs
```
```
NAME         STATUS     COMPLETIONS   DURATION   AGE
db-migrate   Complete   1/1           12s        30s
```

```bash
kubectl logs job/db-migrate           # logs from its pod
kubectl wait --for=condition=complete job/db-migrate --timeout=300s
```

That `kubectl wait` is what your CI pipeline should use to block until a migration finishes (Lesson [38](../03-advanced/38-cicd.md)). It exits non-zero on failure.

### The four fields that control behaviour

| Field | Meaning | Default |
|---|---|---|
| `completions` | How many pods must succeed | 1 |
| `parallelism` | How many run concurrently | 1 |
| `backoffLimit` | Retries before marking the Job failed | 6 |
| `activeDeadlineSeconds` | Wall-clock limit; overrides `backoffLimit` | none |

> [!IMPORTANT]
> **`restartPolicy: Always` is invalid in a Job** and the API server rejects it. Choose:
> - **`Never`** — a failed pod is left in place (good for post-mortem) and a *new pod* is created for the retry. You accumulate one pod per attempt.
> - **`OnFailure`** — the *same pod* restarts its container. Fewer objects, but the previous logs are harder to reach.
>
> Prefer `Never` when you want to inspect failures, which is most of the time.

---

## Parallel Jobs

**Fixed completion count** — process exactly 12 items, 3 at a time:

```yaml
spec:
  completions: 12
  parallelism: 3
```

**Work queue** — pods pull from a queue and exit when it is empty:

```yaml
spec:
  completions: null      # omit it
  parallelism: 5         # 5 workers
```
With `completions` unset, the Job is complete when **any** pod exits successfully *and* no others are running. Your workers must coordinate through an external queue (SQS, Redis, RabbitMQ).

**Indexed Jobs** — each pod knows its index:

```yaml
spec:
  completions: 10
  parallelism: 5
  completionMode: Indexed
```
Each pod gets `JOB_COMPLETION_INDEX` (0–9) as an env var, so shard 3 can process rows 300–399 with no external coordination. Genuinely useful and underused.

---

## CronJobs

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-report
spec:
  schedule: "0 2 * * *"           # 02:00 every day
  timeZone: "Asia/Kolkata"        # 1.27+; otherwise the controller's TZ (usually UTC)
  concurrencyPolicy: Forbid       # Allow | Forbid | Replace
  startingDeadlineSeconds: 300    # skip a run if it is more than 5 min late
  successfulJobsHistoryLimit: 3   # keep the last 3 successful Jobs
  failedJobsHistoryLimit: 3       # and the last 3 failures
  suspend: false                  # true = pause the schedule

  jobTemplate:
    spec:
      backoffLimit: 2
      activeDeadlineSeconds: 3600
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: report
              image: myrepo/reports:1.4.0
              command: ["python", "-m", "reports.nightly"]
```

### Cron syntax

```
 ┌───────── minute (0-59)
 │ ┌─────── hour (0-23)
 │ │ ┌───── day of month (1-31)
 │ │ │ ┌─── month (1-12)
 │ │ │ │ ┌─ day of week (0-6, Sunday = 0)
 │ │ │ │ │
 * * * * *
```

| Expression | Meaning |
|---|---|
| `*/5 * * * *` | Every 5 minutes |
| `0 * * * *` | Every hour, on the hour |
| `0 2 * * *` | 02:00 daily |
| `0 2 * * 1` | 02:00 every Monday |
| `0 0 1 * *` | Midnight on the 1st of each month |
| `@daily` | Shorthand for `0 0 * * *` |

### `concurrencyPolicy` — the one that causes incidents

| Policy | If the previous run is still going |
|---|---|
| `Allow` (default) | Start another anyway — **they overlap** |
| `Forbid` | Skip this run |
| `Replace` | Kill the running one, start fresh |

> [!CAUTION]
> **`Allow` is the default, and it is the wrong default for almost every real job.** A report that normally takes 3 minutes but occasionally takes 40 will, on an hourly schedule, end up with several copies running simultaneously — competing for the same rows, duplicating emails, or exhausting a connection pool. This is a genuinely common production incident.
>
> Set **`concurrencyPolicy: Forbid`** unless you have specifically reasoned that overlap is safe.

> [!WARNING]
> **`startingDeadlineSeconds` has a hidden failure mode.** If the CronJob controller is unavailable for a while and misses more than **100** scheduled runs, the CronJob stops scheduling entirely and reports:
> ```
> Cannot determine if job needs to be started: too many missed start times
> ```
> Setting `startingDeadlineSeconds` bounds how far back the controller looks, which prevents the count from reaching 100. Set it to something slightly longer than your schedule interval.

---

## Migrations done properly

Lesson 8 warned against init containers for migrations. Here is the correct pattern.

**The problem with init containers:** every replica runs them, simultaneously. Five pods, five concurrent `ALTER TABLE`s.

**The problem with a plain Job:** its name must be unique per release, or `kubectl apply` conflicts with the completed Job from last time.

**The pattern:**

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  # version in the name = a new Job per release, no conflicts
  name: migrate-2-3-1
spec:
  backoffLimit: 1               # migrations should not be blindly retried
  ttlSecondsAfterFinished: 86400
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: myrepo/app:2.3.1        # the SAME image as the app
          command: ["python", "manage.py", "migrate"]
```

Pipeline order:

```bash
kubectl apply -f migration-job.yaml
kubectl wait --for=condition=complete job/migrate-2-3-1 --timeout=600s || {
  echo "migration failed"; kubectl logs job/migrate-2-3-1; exit 1
}
kubectl apply -f deployment.yaml     # only deploy the app if the migration worked
kubectl rollout status deployment/app
```

> [!IMPORTANT]
> **Write backward-compatible migrations.** During a rolling update, old and new code run *simultaneously* against one database. A migration that drops a column the old code still selects breaks every remaining old pod.
>
> Use the expand/contract pattern:
> 1. **Expand** — add the new column, nullable. Deploy code that writes both.
> 2. Backfill.
> 3. Deploy code that reads the new column only.
> 4. **Contract** — in a *later* release, drop the old column.
>
> Never combine expand and contract in one release. This discipline is what makes zero-downtime deploys actually zero-downtime.

The reference repo uses exactly this shape: a dedicated `job-template` renders a Job per service that runs `bundle exec rake db:migrate` for Ruby services or `dbmate` for Python ones, mounting the same ConfigMap the app uses, with `backoffLimit: 1` and `restartPolicy: Never`. It runs as part of the release, separate from the Deployment.

---

## Debugging Jobs

```bash
kubectl get jobs
kubectl describe job db-migrate
kubectl get pods -l job-name=db-migrate          # Jobs label their pods
kubectl logs -l job-name=db-migrate --tail=100
kubectl logs job/db-migrate --previous            # a retried pod

kubectl get cronjob nightly-report
kubectl get jobs -l app=nightly-report --sort-by=.metadata.creationTimestamp

# Run a CronJob NOW, without waiting for the schedule
kubectl create job manual-run --from=cronjob/nightly-report
```

That last command is the one to remember — testing a CronJob by waiting until 2am is not a plan.

| Symptom | Cause |
|---|---|
| Job never starts | Quota, unschedulable pod, missing image |
| `BackoffLimitExceeded` | Failed `backoffLimit`+1 times; read the pod logs |
| `DeadlineExceeded` | Exceeded `activeDeadlineSeconds` |
| CronJob never fires | `suspend: true`, bad schedule, or >100 missed runs |
| Overlapping runs | `concurrencyPolicy: Allow` |
| Old Jobs piling up | No `ttlSecondsAfterFinished`, history limits too high |

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| `restartPolicy: Always` | Rejected by the API server |
| Default `concurrencyPolicy: Allow` | Overlapping runs corrupt data |
| Migrations in init containers | Every replica runs them concurrently |
| Non-idempotent job logic | A retry does the work twice |
| No `ttlSecondsAfterFinished` | Completed Jobs and pods accumulate forever |
| No `activeDeadlineSeconds` | A hung job runs indefinitely |
| Same Job name each release | `apply` conflicts with the completed Job |
| Assuming the local timezone | Without `timeZone`, the schedule is the controller's TZ (usually UTC) |
| Non-backward-compatible migrations | Old pods break mid-rollout |

---

## Try it yourself

**1. A simple Job.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: batch/v1
kind: Job
metadata:
  name: hello-job
spec:
  backoffLimit: 2
  ttlSecondsAfterFinished: 300
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: hello
          image: busybox:1.36
          command: ["sh","-c","echo 'working...'; sleep 5; echo 'done'; exit 0"]
EOF

kubectl wait --for=condition=complete job/hello-job --timeout=60s
kubectl logs job/hello-job
kubectl get job hello-job
```

**2. A parallel indexed Job.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: batch/v1
kind: Job
metadata:
  name: shards
spec:
  completions: 6
  parallelism: 3
  completionMode: Indexed
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: worker
          image: busybox:1.36
          command: ["sh","-c","echo \"shard $JOB_COMPLETION_INDEX processing rows $((JOB_COMPLETION_INDEX*100))-$((JOB_COMPLETION_INDEX*100+99))\"; sleep 4"]
EOF

kubectl get pods -l job-name=shards --watch
```
`Ctrl+C` once all six complete, then:
```bash
kubectl logs -l job-name=shards --prefix --tail=1
```
Each pod handled a different shard, with no coordination service.

**3. Watch a failing Job exhaust its retries.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: batch/v1
kind: Job
metadata:
  name: doomed
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: fail
          image: busybox:1.36
          command: ["sh","-c","echo 'attempting...'; exit 1"]
EOF

sleep 45
kubectl get job doomed
kubectl get pods -l job-name=doomed
kubectl describe job doomed | grep -A5 Events
```
Expected: three pods (the original plus two retries), all `Error`, and the Job condition `BackoffLimitExceeded`. **Note the pods are kept** — that is `restartPolicy: Never`, preserving evidence.

**4. A CronJob, and running it on demand.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: batch/v1
kind: CronJob
metadata:
  name: every-minute
spec:
  schedule: "* * * * *"
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 2
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      ttlSecondsAfterFinished: 120
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: tick
              image: busybox:1.36
              command: ["sh","-c","date; echo tick"]
EOF

# don't wait a minute — trigger it now
kubectl create job manual-tick --from=cronjob/every-minute
kubectl wait --for=condition=complete job/manual-tick --timeout=60s
kubectl logs job/manual-tick
```

Then watch the schedule fire, and see history pruning:
```bash
sleep 150
kubectl get jobs -l app=  --sort-by=.metadata.creationTimestamp
kubectl get cronjob every-minute
```
Only 2 successful Jobs are retained — `successfulJobsHistoryLimit` at work.

**5. Clean up.**
```bash
kubectl delete cronjob every-minute
kubectl delete job hello-job shards doomed manual-tick --ignore-not-found
```

---

## Recap

| Concept | One line |
|---|---|
| Job | Runs pods until `completions` succeed, then stops |
| `restartPolicy` | `Never` (keeps failed pods) or `OnFailure`. Never `Always`. |
| `backoffLimit` | Retries before the Job is marked failed (default 6) |
| `activeDeadlineSeconds` | Hard wall-clock limit |
| `ttlSecondsAfterFinished` | Auto-cleanup — set it, or Jobs accumulate |
| `parallelism` / `completions` | Concurrency and total successes required |
| `completionMode: Indexed` | Each pod gets `JOB_COMPLETION_INDEX` |
| CronJob | Creates Jobs on a cron schedule |
| `concurrencyPolicy: Forbid` | What you almost always want |
| `kubectl create job --from=cronjob/x` | Test a CronJob immediately |
| Migrations | A versioned Job, run before the Deployment, backward-compatible |

---

## Check yourself

1. Why is `restartPolicy: Always` invalid in a Job?
2. Your hourly report sometimes takes 90 minutes. What goes wrong, and how do you fix it?
3. Why must job logic be idempotent?
4. How do you test a CronJob scheduled for 3am without waiting until 3am?

<details>
<summary><strong>Answers</strong></summary>

1. `Always` means "restart the container whenever it exits, including on success" — which contradicts the entire concept of a job that completes. The API server rejects it. Use `Never` or `OnFailure`.
2. With the default `concurrencyPolicy: Allow`, the next hourly run starts while the previous one is still going, so you get overlapping executions competing for the same data — duplicate emails, double-counted rows, exhausted connection pools. Set `concurrencyPolicy: Forbid` (skip) or `Replace` (kill and restart), and add `activeDeadlineSeconds` so a hung run cannot last forever.
3. Because pods can be retried (`backoffLimit`), preempted, evicted, or rescheduled after a node failure — including *after* partially completing their work. Kubernetes guarantees at-least-once execution, not exactly-once. Design so running twice produces the same result: upserts instead of inserts, idempotency keys, checkpointing.
4. `kubectl create job manual-run --from=cronjob/nightly-report`. It creates a Job from the CronJob's template immediately, independent of the schedule. Delete the manual Job afterwards.

</details>

---

[← Previous: DaemonSets](20-daemonsets.md) · [All Lessons](../../index.md) · [Next: Resources →](22-resources.md)
