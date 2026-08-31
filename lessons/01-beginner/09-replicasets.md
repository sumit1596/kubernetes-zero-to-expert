# Lesson 9 — ReplicaSets, Keeping N Copies Alive

[← Previous: Pods](08-pods.md) · [All Lessons](../../index.md) · [Next: Deployments →](10-deployments.md)

---

> **In one sentence:** A ReplicaSet is the control loop from Lesson 1, made real — it counts pods matching a label and creates or deletes them until the count is right.

**What you will learn**

- How a ReplicaSet finds "its" pods (and why that is fragile)
- Owner references and garbage collection
- Why you should never create a ReplicaSet yourself
- The adoption trap

---

## The whole idea in six lines

```go
for {
    desired := rs.spec.replicas                       // e.g. 3
    actual  := countPods(matching: rs.spec.selector)  // e.g. 2
    if actual < desired { createPods(desired - actual) }
    if actual > desired { deletePods(actual - desired) }
}
```

That is genuinely it. Every self-healing behaviour you have seen so far comes from this loop.

Notice what it does **not** do:

- It does not know *why* a pod disappeared. Node crash, `kubectl delete`, an eviction — all the same.
- It does not track *which* pods it made. It only counts pods whose **labels match its selector**.
- It has no concept of versions or upgrades. That is the Deployment's job (Lesson [10](./10-deployments.md)).

---

## The manifest, line by line

```yaml
apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: web-rs
spec:
  replicas: 3                    # how many pods should exist
  selector:                      # HOW IT FINDS ITS PODS — the critical field
    matchLabels:
      app: web
  template:                      # the blueprint for pods it creates
    metadata:
      labels:
        app: web                 # MUST satisfy the selector above
    spec:
      containers:
        - name: web
          image: nginx:1.25
```

Three fields, and the relationship between two of them is everything:

- **`replicas`** — the target count.
- **`selector`** — a label query. *Any* pod matching it is considered owned, regardless of who created it.
- **`template`** — used only when creating **new** pods. Changing it does **not** touch existing pods.

> [!IMPORTANT]
> **`template.metadata.labels` must match `selector.matchLabels`.** Otherwise the ReplicaSet would create a pod, immediately fail to find it, create another, and loop forever making pods. The API server refuses this configuration outright: `selector does not match template labels`.

---

## The adoption trap

Because ownership is decided purely by labels, a ReplicaSet will **adopt any existing pod** that matches its selector — including one it did not create.

Demonstrate it:

```bash
# 1. A lone pod with label app=web
kubectl run orphan --image=nginx:1.25 --labels="app=web"

# 2. A ReplicaSet wanting 3 pods with app=web
cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: web-rs
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: web
          image: nginx:1.25
EOF

kubectl get pods -l app=web
```
```
NAME             READY   STATUS    AGE
orphan           1/1     Running   30s      ← adopted!
web-rs-4k9xz     1/1     Running   3s
web-rs-p2mnl     1/1     Running   3s
```

Only **two** new pods were created, because `orphan` already counted toward the three. And `kubectl get pod orphan -o yaml` now shows an `ownerReferences` block pointing at `web-rs` — deleting the ReplicaSet will delete your unrelated pod too.

```bash
kubectl delete rs web-rs        # takes "orphan" with it
```

> [!CAUTION]
> **This is why label discipline matters.** A generic selector like `app: web` in a shared namespace can silently capture someone else's pods, or be captured by their controller. Use specific, unambiguous selectors (`app.kubernetes.io/name: checkout` plus `app.kubernetes.io/instance: checkout-prod`) — Lesson 13 covers the standard label scheme.

---

## Owner references and garbage collection

When a controller creates an object, it stamps an `ownerReferences` field on it:

```bash
kubectl get pod <pod-name> -o jsonpath='{.metadata.ownerReferences}' | python3 -m json.tool
```
```json
[{
  "apiVersion": "apps/v1",
  "kind": "ReplicaSet",
  "name": "web-6d8f9b7c4",
  "uid": "8f3c...",
  "controller": true,
  "blockOwnerDeletion": true
}]
```

The **garbage collector** watches for objects whose owner no longer exists and deletes them. This is what makes `kubectl delete deployment web` clean up the ReplicaSet *and* all the pods — a cascade down the ownership chain:

```
Deployment ──owns──► ReplicaSet ──owns──► Pods
```

Deletion propagation policies:

```bash
kubectl delete rs web-rs --cascade=background   # default: delete owner now, children async
kubectl delete rs web-rs --cascade=foreground   # delete children first, then owner
kubectl delete rs web-rs --cascade=orphan       # keep the pods, remove the ownership
```

`--cascade=orphan` is genuinely useful once: you can delete a controller while its pods keep serving traffic, then create a replacement controller that adopts them. Rare, but it has saved incidents.

---

## Which pod gets deleted when scaling down?

Not random. Kubernetes ranks candidates and removes the least valuable first:

1. Pods that are **not ready** before ready ones
2. Pods on nodes with **more** replicas of the same set (improves spread)
3. Pods in a **worse** state (Pending before Running)
4. Pods **created more recently** (newer = less proven)
5. Pods with lower deletion cost

You can influence it:

```bash
# Mark a pod as cheap to delete — it goes first on scale-down.
kubectl annotate pod web-abc123 controller.kubernetes.io/pod-deletion-cost=-100
```

Useful when one pod holds a long-running task you would rather not interrupt: give it a high cost.

---

## Why you should never create one directly

A ReplicaSet has **no concept of change**. Update `template.image` from `v1` to `v2` and... nothing happens. Existing pods keep running `v1`. The new image only appears if a pod happens to die and get recreated.

To actually roll out `v2` with a bare ReplicaSet you would have to:

1. Create a second ReplicaSet with `v2` and a different selector
2. Scale it up one pod at a time
3. Scale the old one down one pod at a time
4. Watch health at each step
5. Reverse all of it manually if something breaks

**That entire procedure is what a Deployment does for you.** Which is why in real life you always write a Deployment, and a ReplicaSet appears underneath it automatically.

```
You write:      Deployment
Kubernetes:     Deployment ──creates──► ReplicaSet ──creates──► Pods
```

> [!TIP]
> You will still *see* ReplicaSets constantly — one per version of your Deployment. Understanding them is how you read rollout state:
> ```bash
> kubectl get rs -l app=web
> ```
> ```
> NAME             DESIRED   CURRENT   READY   AGE
> web-6d8f9b7c4    3         3         3       2m     ← current version
> web-5b7d8f6a2    0         0         0       1h     ← previous version, kept for rollback
> ```
> The old ReplicaSet is scaled to zero, not deleted. That is exactly what makes `kubectl rollout undo` instant (Lesson [24](../02-intermediate/24-rollouts.md)).

---

## ReplicationController — the ancestor

You may see `kind: ReplicationController` in old documentation. It is the deprecated v1 predecessor. The only meaningful difference: ReplicaSets support **set-based selectors** (`in`, `notin`, `exists`), ReplicationControllers only support equality.

```yaml
selector:
  matchLabels:
    app: web
  matchExpressions:
    - key: tier
      operator: In
      values: [frontend, web]
    - key: deprecated
      operator: DoesNotExist
```

Never write a new ReplicationController. Recognise it, migrate it.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Creating ReplicaSets directly | No rollout, no rollback, manual version juggling |
| Generic selectors like `app: web` | Adopts unrelated pods; controllers fight |
| Changing `template` and expecting a rollout | Nothing happens until pods are recreated |
| Trying to change the selector later | Immutable — you must delete and recreate |
| Deleting a pod to "fix" it | The RS recreates the same broken pod immediately |
| Assuming deleting an RS keeps pods | Cascading delete removes them; use `--cascade=orphan` |

---

## Try it yourself

**1. Watch the loop defend its count.**
```bash
kubectl create deployment web --image=nginx:1.25 --replicas=3
kubectl get pods -l app=web --watch &
kubectl delete pod -l app=web --wait=false
sleep 8; kill %1
```
Every deleted pod is replaced within seconds. Nobody wrote "if deleted, recreate" — the loop simply observed 0 and wanted 3.

**2. See the ownership chain.**
```bash
POD=$(kubectl get pod -l app=web -o name | head -1)
kubectl get $POD -o jsonpath='{.metadata.ownerReferences[0].name}{"\n"}'   # the ReplicaSet
kubectl get rs -l app=web -o jsonpath='{.items[0].metadata.ownerReferences[0].name}{"\n"}'   # the Deployment
```

**3. Break ownership by relabelling.**
```bash
POD=$(kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl label pod $POD app=orphaned --overwrite
kubectl get pods -l app=web        # a replacement appeared — count dropped to 2
kubectl get pods -l app=orphaned   # your pod still runs, now unmanaged
```
You just performed the classic debugging move: **isolate a misbehaving pod from its controller** so you can inspect it at leisure while the service stays at full capacity.

```bash
kubectl delete pod $POD
kubectl delete deployment web
```

---

## Recap

| Concept | One line |
|---|---|
| ReplicaSet | Keeps exactly N pods matching a label selector alive |
| Selector | Decides ownership — matching pods are owned, whoever made them |
| Template | Blueprint for **new** pods only; changes do not affect existing ones |
| ownerReferences | The link the garbage collector follows for cascading deletes |
| Adoption | Any matching pod is adopted, including ones you made by hand |
| Scale-down order | Not-ready → better-spread → worse-state → newest first |
| Use directly? | No. Use a Deployment; the ReplicaSet appears underneath. |

---

## Check yourself

1. You change a ReplicaSet's image from v1 to v2. What happens to the running pods?
2. Why does relabelling a pod cause a new pod to appear?
3. What is `ownerReferences` for?
4. Two ReplicaSets have the same selector. What happens?

<details>
<summary><strong>Answers</strong></summary>

1. **Nothing.** The template is only consulted when creating new pods. Existing pods keep running v1 until they are individually deleted and recreated. This is precisely the gap that Deployments fill.
2. Ownership is by **label match**, not by a stored list of pod names. Relabelling removes the pod from the selector's result set, so the controller counts 2 instead of 3 and creates a replacement. The relabelled pod keeps running, now orphaned.
3. It records which object created this one. The garbage collector uses it to cascade deletes — removing a Deployment removes its ReplicaSets and their pods automatically.
4. They **fight**. Both count the same pods toward their own targets, and both create and delete to hit their numbers. You get thrashing and unpredictable pod counts. This is why selectors must be unique.

</details>

---

[← Previous: Pods](08-pods.md) · [All Lessons](../../index.md) · [Next: Deployments →](10-deployments.md)
