# Lesson 10 — Deployments

[← Previous: ReplicaSets](09-replicasets.md) · [All Lessons](../../index.md) · [Next: Services →](11-services.md)

---

> **In one sentence:** A Deployment manages ReplicaSets on your behalf so you can change your app's version without downtime, and undo it instantly if you were wrong.

**What you will learn**

- The three-layer hierarchy and why it exists
- A full production Deployment, every line explained
- How a rollout actually proceeds
- The commands that control releases

---

## The three layers

```
   Deployment           "I want version v2, 3 replicas, rolled out safely"
        │                manages versions and rollout strategy
        ▼
   ReplicaSet           "I want 3 pods matching app=web,pod-template-hash=6d8f"
        │                keeps the count correct
        ▼
   Pods                 the actual running containers
```

Each layer does exactly one job:

| Layer | Responsibility |
|---|---|
| Deployment | **Change over time** — versions, rollout, rollback, history |
| ReplicaSet | **Count** — keep N identical pods alive |
| Pod | **Run** — the containers themselves |

During a rollout there are temporarily **two** ReplicaSets: the old one shrinking, the new one growing. Once complete, the old one stays at 0 replicas so a rollback is instant.

```bash
kubectl get rs -l app=web
```
```
NAME             DESIRED   CURRENT   READY   AGE
web-7c9f8d5b6    3         3         3       30s     ← v2 (current)
web-6d8f9b7c4    0         0         0       4h      ← v1 (kept for rollback)
```

Kubernetes appends a `pod-template-hash` to each ReplicaSet name and adds it as a label on the pods. That hash is computed from the pod template — which is why *any* change to the template produces a new ReplicaSet, and identical templates reuse an existing one.

---

## A production Deployment, line by line

This is a realistic manifest. Every line is annotated.

```yaml
apiVersion: apps/v1                    # Deployments live in the "apps" group
kind: Deployment
metadata:
  name: checkout                       # name, unique in the namespace
  namespace: prod
  labels:
    app.kubernetes.io/name: checkout   # standard label (Lesson 13)
    app.kubernetes.io/version: "2.3.1"
spec:
  # ---------- how many ----------
  replicas: 3                          # ignored if an HPA manages this (Lesson 26)

  # ---------- which pods are mine ----------
  selector:
    matchLabels:
      app: checkout                    # IMMUTABLE after creation — choose carefully

  # ---------- rollout behaviour ----------
  strategy:
    type: RollingUpdate                # or "Recreate" (kill all, then start all)
    rollingUpdate:
      maxSurge: 25%                    # may temporarily exceed replicas by 25%
      maxUnavailable: 0%               # NEVER go below the desired count

  minReadySeconds: 10                  # a new pod must stay Ready 10s before it counts
  revisionHistoryLimit: 10             # keep 10 old ReplicaSets for rollback
  progressDeadlineSeconds: 600         # mark the rollout Failed after 10 min of no progress

  # ---------- the pod blueprint ----------
  template:
    metadata:
      labels:
        app: checkout                  # MUST match spec.selector.matchLabels
      annotations:
        prometheus.io/scrape: "true"   # values are strings — quote them
        prometheus.io/port: "8000"
    spec:
      # spread across nodes so one node failure cannot take the service down
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: checkout

      terminationGracePeriodSeconds: 60
      serviceAccountName: checkout     # identity for API/cloud access (Lesson 29)

      securityContext:                 # pod-level security (Lesson 31)
        runAsNonRoot: true
        runAsUser: 1001
        fsGroup: 1001
        seccompProfile:
          type: RuntimeDefault

      containers:
        - name: checkout
          image: myrepo/checkout:2.3.1 # immutable tag — never :latest
          imagePullPolicy: IfNotPresent

          ports:
            - name: http
              containerPort: 8000

          env:
            - name: LOG_LEVEL
              value: "info"
            - name: POD_NAME
              valueFrom:
                fieldRef:
                  fieldPath: metadata.name
            - name: DB_PASSWORD
              valueFrom:
                secretKeyRef:          # from a Secret (Lesson 16)
                  name: checkout-db
                  key: password

          envFrom:
            - configMapRef:            # every key in a ConfigMap as env vars
                name: checkout-config

          resources:                   # Lesson 22
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              memory: 512Mi            # note: no CPU limit — deliberate, see Lesson 22

          startupProbe:                # Lesson 23 — protects slow starters
            httpGet: {path: /healthz, port: http}
            failureThreshold: 30
            periodSeconds: 2           # allows up to 60s to start

          readinessProbe:              # gates TRAFFIC
            httpGet: {path: /ready, port: http}
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 3

          livenessProbe:               # gates RESTARTS
            httpGet: {path: /healthz, port: http}
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3

          lifecycle:
            preStop:
              exec:
                # let endpoint removal propagate before we stop listening
                command: ["sh", "-c", "sleep 15"]

          securityContext:             # container-level security
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]

          volumeMounts:
            - name: tmp
              mountPath: /tmp          # needed because the root fs is read-only
            - name: config
              mountPath: /app/config.json
              subPath: config.json

      volumes:
        - name: tmp
          emptyDir: {}
        - name: config
          configMap:
            name: checkout-config
```

That is a genuinely production-grade Deployment. Every block maps to a later lesson, and by the end of this guide you will have written each one yourself.

---

## The two strategies

### RollingUpdate (default)

Replaces pods gradually. Two dials control it:

| Field | Meaning |
|---|---|
| `maxSurge` | How many **extra** pods above `replicas` may exist during the rollout |
| `maxUnavailable` | How many pods below `replicas` may be unavailable during the rollout |

```
replicas: 4, maxSurge: 25% (=1), maxUnavailable: 0%

step 0:  [v1][v1][v1][v1]                4 old, 0 new    (4 available)
step 1:  [v1][v1][v1][v1][v2]            surge +1        (4 available)
step 2:  [v1][v1][v1]     [v2]           old removed     (4 available)
step 3:  [v1][v1][v1][v2][v2]            surge again     (4 available)
...
step N:            [v2][v2][v2][v2]      done
```

| Setting | Behaviour | Use when |
|---|---|---|
| `maxSurge: 25%, maxUnavailable: 25%` | Kubernetes default. Fast, but capacity can dip. | Dev, non-critical |
| `maxSurge: 25%, maxUnavailable: 0%` | Never lose capacity. Needs headroom for extra pods. | **Production default** |
| `maxSurge: 0%, maxUnavailable: 1` | No extra pods. Slower, capacity dips. | Fixed node capacity, expensive pods |
| `maxSurge: 100%, maxUnavailable: 0%` | Start a whole second copy, then switch. Blue/green-ish. | Fast rollout, plenty of capacity |

> [!NOTE]
> The reference repo standardises on **`maxSurge: 25%, maxUnavailable: 0%`** for every one of its ~279 services. That is the right default: it guarantees full capacity throughout a release, at the cost of temporarily needing 25% more room. Combined with `minReadySeconds` and real readiness probes, it makes deploys invisible to users.

### Recreate

```yaml
strategy:
  type: Recreate
```

Kills **all** old pods, then starts new ones. Guaranteed downtime.

Use when versions genuinely cannot coexist: a single-writer application, an incompatible database schema migration, or a `ReadWriteOnce` volume that only one pod may mount.

---

## Rollout commands

```bash
# Change the image — the most common deploy action
kubectl set image deployment/checkout checkout=myrepo/checkout:2.3.2
```

```bash
# Watch it happen, and block until it finishes
kubectl rollout status deployment/checkout
```
```
Waiting for deployment "checkout" rollout to finish: 1 out of 3 new replicas have been updated...
Waiting for deployment "checkout" rollout to finish: 2 of 3 updated replicas are available...
deployment "checkout" successfully rolled out
```
Exit code is 0 on success, non-zero on failure — so this is exactly what your CI pipeline should run after applying (Lesson [38](../03-advanced/38-cicd.md)).

```bash
kubectl rollout history deployment/checkout            # list revisions
kubectl rollout history deployment/checkout --revision=3   # detail of one
kubectl rollout undo deployment/checkout               # back to the previous revision
kubectl rollout undo deployment/checkout --to-revision=3
kubectl rollout pause deployment/checkout              # freeze mid-rollout
kubectl rollout resume deployment/checkout
kubectl rollout restart deployment/checkout            # restart all pods, same image
```

> [!TIP]
> **`kubectl rollout restart`** is the correct way to restart an app — to pick up a changed ConfigMap, or to clear a bad in-memory state. It works by stamping a fresh annotation (`kubectl.kubernetes.io/restartedAt`) into the pod template, which changes the template hash, which triggers a normal rolling update. Zero downtime, unlike deleting pods by hand.

> [!TIP]
> Make rollout history useful by recording the reason:
> ```bash
> kubectl annotate deployment/checkout \
>   kubernetes.io/change-cause="Bump to 2.3.2 — fixes payment timeout PROJ-1421"
> ```
> It then shows in `kubectl rollout history`. Future-you, mid-incident, will be grateful.

---

## How a rollout actually proceeds

1. You change something in `spec.template`.
2. The Deployment controller computes a new `pod-template-hash` and creates a **new ReplicaSet** (or reuses a matching old one).
3. It scales the new RS up by `maxSurge` and the old RS down by `maxUnavailable`, respecting both limits at every step.
4. After each new pod becomes **Ready** — and stays ready for `minReadySeconds` — it counts as available and the next step proceeds.
5. If no progress happens for `progressDeadlineSeconds`, the Deployment is marked `Failed` with `ProgressDeadlineExceeded`.
6. On success, the old RS sits at 0 replicas, retained for rollback.

> [!IMPORTANT]
> **A rollout is gated entirely by your readiness probe.** With no readiness probe, a container counts as "ready" the moment it starts — so Kubernetes cheerfully replaces every pod with a broken version in seconds, and your rollout "succeeds" while your site is down. With a good readiness probe, the first bad pod never becomes ready, the rollout stalls, and the remaining old pods keep serving. **The readiness probe is your automatic safety brake.** This is why Lesson 23 matters so much.

---

## Common mistakes

| Mistake | Consequence | Fix |
|---|---|---|
| No readiness probe | Broken releases roll out fully; no safety brake | Add one that checks real dependencies |
| `maxUnavailable: 25%` in production | Capacity dips during every deploy | Use `0%` |
| Using `:latest` | `kubectl apply` sees no change; no rollout happens | Immutable tags |
| Changing `selector` | Rejected — it is immutable | Delete and recreate, or use a new name |
| `replicas` in Git while an HPA is active | They fight; replica count oscillates | Omit `replicas` when an HPA owns it |
| `revisionHistoryLimit: 0` | No rollback possible | Keep 5–10 |
| Editing pods directly | Overwritten on the next reconcile | Edit the Deployment |
| Expecting a ConfigMap change to restart pods | It does not | `kubectl rollout restart`, or hash the config into an annotation |

---

## Try it yourself

**1. Create and observe the hierarchy.**
```bash
kubectl create deployment web --image=nginx:1.25 --replicas=4
kubectl get deploy,rs,pods -l app=web
```
Note the ReplicaSet name contains a hash, and pod names extend it.

**2. Do a real rolling update and watch capacity hold.**
```bash
# terminal 1 — watch pods
kubectl get pods -l app=web --watch

# terminal 2
kubectl set image deployment/web nginx=nginx:1.27
kubectl rollout status deployment/web
```
Count the pods in terminal 1: it goes **above** 4 (surge), never below 4 available.

**3. Break a release on purpose and watch the brake engage.**
```bash
kubectl set image deployment/web nginx=nginx:this-tag-does-not-exist
kubectl rollout status deployment/web --timeout=60s
```
Expected:
```
Waiting for deployment "web" rollout to finish: 1 out of 4 new replicas have been updated...
error: timed out waiting for the condition
```
```bash
kubectl get pods -l app=web
```
```
NAME                   READY   STATUS             RESTARTS   AGE
web-6d8f9b7c4-2xk4n    1/1     Running            0          5m    ← old, still serving
web-6d8f9b7c4-9wp1m    1/1     Running            0          5m    ← old, still serving
web-6d8f9b7c4-kk4qz    1/1     Running            0          5m    ← old, still serving
web-7f8a9c2d1-pp3xz    0/1     ImagePullBackOff   0          40s   ← new, broken
```
**Three old pods are still serving traffic.** `maxUnavailable: 0%` plus a failing new pod means the rollout stalled instead of destroying your service. This is the safety property that makes Kubernetes deploys trustworthy.

**4. Roll back.**
```bash
kubectl rollout undo deployment/web
kubectl rollout status deployment/web
kubectl get pods -l app=web
```
Back to healthy in seconds.

**5. Read the history.**
```bash
kubectl rollout history deployment/web
```

**6. Restart without changing anything.**
```bash
kubectl rollout restart deployment/web
kubectl rollout status deployment/web
```

**7. Clean up.**
```bash
kubectl delete deployment web
```

---

## Recap

| Concept | One line |
|---|---|
| Deployment | Manages ReplicaSets to change versions safely |
| pod-template-hash | Derived from the template; any change makes a new ReplicaSet |
| RollingUpdate | Gradual replacement, governed by maxSurge/maxUnavailable |
| Recreate | All down, then all up. Guaranteed downtime. |
| `maxUnavailable: 0%` | The production default — never lose capacity |
| minReadySeconds | A new pod must stay ready this long before counting |
| Readiness probe | The automatic brake that stops bad rollouts |
| `rollout undo` | Instant rollback, because the old ReplicaSet is kept at 0 |
| `rollout restart` | Restart all pods safely, no image change |

---

## Check yourself

1. Why does changing an environment variable create a new ReplicaSet?
2. `maxSurge: 0` and `maxUnavailable: 0`. What happens?
3. You deploy a broken image with `maxUnavailable: 0%`. Is your site down?
4. Your ConfigMap changed but pods still use the old values. Why, and what fixes it?

<details>
<summary><strong>Answers</strong></summary>

1. The ReplicaSet is identified by a hash of the entire **pod template**. An env var lives in the template, so the hash changes, so the Deployment creates a new ReplicaSet and rolls to it. Any template change — image, env, labels, resources, annotations — triggers a rollout.
2. **Deadlock.** Kubernetes may not add a pod (surge 0) and may not remove one (unavailable 0), so no step is legal. The rollout never progresses and eventually fails with `ProgressDeadlineExceeded`. At least one must be non-zero.
3. **No.** Kubernetes may not take capacity below the desired count, and the new pod never becomes ready, so the rollout stalls with all old pods still serving. You get an alert, not an outage — provided you have a readiness probe.
4. ConfigMaps mounted as **env vars** are read once at container start and never change. (Mounted as **files** they do update, after a delay, but most apps do not re-read the file.) Fix: `kubectl rollout restart deployment/x`, or better, put a hash of the ConfigMap into a pod-template annotation so any config change automatically triggers a rollout (Lesson [15](../02-intermediate/15-configmaps.md)).

</details>

---

[← Previous: ReplicaSets](09-replicasets.md) · [All Lessons](../../index.md) · [Next: Services →](11-services.md)
