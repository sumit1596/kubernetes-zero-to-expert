# Lesson 28 — RBAC, Who Can Do What

[← Previous: Autoscaling](27-autoscaling-more.md) · [All Lessons](../../index.md) · [Next: ServiceAccounts →](29-serviceaccounts.md)

---

> **In one sentence:** RBAC answers one question — may *this identity* perform *this verb* on *this resource* in *this namespace*? — and everything else is detail.

**What you will learn**

- Roles, ClusterRoles, and the two kinds of binding
- Verbs and resources, precisely
- `kubectl auth can-i` — the only debugging tool you need
- Least privilege in practice

> **Play with it:** [Interactive RBAC explorer →](../../interactive/rbac.html)

---

## Four objects, one sentence

```
   ┌──────────┐        ┌───────────┐        ┌──────────────┐
   │ SUBJECT  │───────►│  BINDING  │───────►│ ROLE         │
   │ user     │        │           │        │ verbs +      │
   │ group    │        │           │        │ resources    │
   │ SA       │        │           │        │              │
   └──────────┘        └───────────┘        └──────────────┘
        who              connects              what they may do
```

- **Role** / **ClusterRole** — a set of permissions. Grants only; there is **no deny**.
- **RoleBinding** / **ClusterRoleBinding** — attaches a role to subjects.

> [!IMPORTANT]
> **RBAC is purely additive. There are no deny rules.** Permissions from every applicable binding are unioned. You cannot write "allow everything except secrets" — you enumerate what *is* allowed. If you need deny semantics, that is an admission controller's job (Lesson [45](../04-expert/45-security-hardening.md)).

---

## Role vs ClusterRole

| | Role | ClusterRole |
|---|---|---|
| Scope | One namespace | Cluster-wide |
| Can grant access to namespaced resources | Yes, in its namespace | Yes, in any/all |
| Can grant access to cluster resources (nodes, PVs) | **No** | Yes |
| Can grant non-resource URLs (`/healthz`) | No | Yes |

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: prod
  name: pod-reader
rules:
  - apiGroups: [""]                      # "" = the core API group
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["apps"]
    resources: ["deployments", "replicasets"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["secrets"]
    verbs: ["get"]
    resourceNames: ["checkout-db"]       # ONLY this one secret
```

Field by field:

| Field | Meaning |
|---|---|
| `apiGroups` | `""` for core (pods, services, secrets); `"apps"` for deployments; `"*"` for all |
| `resources` | Plural names. Subresources use a slash: `pods/log`, `pods/exec`, `deployments/scale` |
| `verbs` | `get list watch create update patch delete deletecollection` |
| `resourceNames` | Restrict to specific object names |

> [!WARNING]
> **`resourceNames` does not work with `list` or `watch`.** Listing is inherently a collection operation — the API server cannot filter a list by name at the authorization layer. So `verbs: ["list"], resourceNames: ["x"]` grants nothing. Use `get` with `resourceNames`, and grant `list` only where the whole collection is acceptable.

---

## The bindings

**RoleBinding** — grants within one namespace:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: read-pods
  namespace: prod
subjects:
  - kind: User
    name: alice@example.com
    apiGroup: rbac.authorization.k8s.io
  - kind: Group
    name: developers
    apiGroup: rbac.authorization.k8s.io
  - kind: ServiceAccount
    name: monitoring
    namespace: observability        # SAs may come from another namespace
roleRef:
  kind: Role                        # or ClusterRole — see below
  name: pod-reader
  apiGroup: rbac.authorization.k8s.io
```

**ClusterRoleBinding** — grants cluster-wide:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: cluster-viewers
subjects:
  - kind: Group
    name: sre-team
    apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: view
  apiGroup: rbac.authorization.k8s.io
```

> [!TIP]
> **The most useful combination: a RoleBinding that references a ClusterRole.** Define the permission set once, cluster-wide, then grant it *per namespace*:
> ```yaml
> kind: RoleBinding
> metadata: {namespace: team-a}
> roleRef: {kind: ClusterRole, name: edit}
> ```
> Alice gets `edit` in `team-a` only. This is how multi-tenant clusters are actually built — one ClusterRole, many namespace-scoped bindings. The alternative (copying the same Role into 40 namespaces) is unmaintainable.

`roleRef` is **immutable**. To point a binding at a different role, delete and recreate it.

---

## The built-in ClusterRoles

```bash
kubectl get clusterroles | grep -v '^system:'
```

| ClusterRole | Grants |
|---|---|
| `cluster-admin` | **Everything.** `*` on `*`. |
| `admin` | Full access within a namespace, including RBAC — but not quotas or the namespace itself |
| `edit` | Read/write most objects; **cannot** view Roles/RoleBindings |
| `view` | Read-only; **cannot** read Secrets |

> [!IMPORTANT]
> **`view` deliberately excludes Secrets**, because reading a Secret is reading a credential. If someone asks for "read-only access", `view` is the right answer — and if they then need a specific secret, grant it explicitly with `resourceNames`. Do not reach for `edit` or `admin` to solve it.

Start from these. Writing custom roles from scratch is usually unnecessary and often less secure.

---

## `kubectl auth can-i` — the whole debugging story

```bash
# as yourself
kubectl auth can-i create deployments -n prod
kubectl auth can-i delete nodes
kubectl auth can-i get secrets/checkout-db -n prod

# everything you can do here
kubectl auth can-i --list -n prod

# as someone else (needs impersonation rights)
kubectl auth can-i list pods -n prod --as=alice@example.com
kubectl auth can-i get secrets -n prod --as=system:serviceaccount:prod:checkout

# as a group
kubectl auth can-i create deployments -n prod --as=alice --as-group=developers
```

```bash
kubectl auth can-i --list -n prod --as=system:serviceaccount:prod:checkout
```
```
Resources          Non-Resource URLs   Resource Names   Verbs
configmaps         []                  []               [get list watch]
pods               []                  []               [get list]
secrets            []                  [checkout-db]    [get]
```

> [!TIP]
> **`--as` impersonation is the single best RBAC tool.** Before granting anything, check what the identity can already do. After granting, verify it can do what it needs *and nothing more*. Put `kubectl auth can-i --list --as=...` in your review checklist for every RBAC change.

Also useful:
```bash
kubectl describe clusterrole edit
kubectl get rolebindings,clusterrolebindings -A -o wide | grep alice
kubectl api-resources -o wide          # shows the verbs each resource supports
```

---

## Least privilege in practice

**A read-only auditor:**
```yaml
kind: ClusterRoleBinding
metadata: {name: auditor}
subjects:
  - kind: User
    name: auditor@example.com
    apiGroup: rbac.authorization.k8s.io
roleRef: {kind: ClusterRole, name: view, apiGroup: rbac.authorization.k8s.io}
```

**A developer, in their own namespace only:**
```yaml
kind: RoleBinding
metadata: {name: dev-edit, namespace: team-a}
subjects:
  - kind: Group
    name: team-a-devs
    apiGroup: rbac.authorization.k8s.io
roleRef: {kind: ClusterRole, name: edit, apiGroup: rbac.authorization.k8s.io}
```

**A CI pipeline that may only deploy:**
```yaml
kind: Role
metadata: {namespace: prod, name: deployer}
rules:
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list", "patch", "update"]
  - apiGroups: ["apps"]
    resources: ["deployments/status"]
    verbs: ["get"]
  - apiGroups: [""]
    resources: ["pods", "pods/log", "events"]
    verbs: ["get", "list"]
```
No `create`, no `delete`, no secrets. It can roll out a new image and watch the result — exactly what a pipeline needs.

**An application that reads one ConfigMap:**
```yaml
kind: Role
metadata: {namespace: prod, name: checkout-app}
rules:
  - apiGroups: [""]
    resources: ["configmaps"]
    verbs: ["get", "watch"]
    resourceNames: ["checkout-config"]
```

---

## The dangerous permissions

These are effectively cluster-admin, even though they do not look it. Audit for them.

| Permission | Why it is dangerous |
|---|---|
| `create pods` | Mount any Secret in the namespace; run a privileged pod; mount the host filesystem |
| `create pods/exec` | Shell into any pod, becoming its identity |
| `get secrets` (unrestricted) | Every credential in scope |
| `escalate` on roles | Grant yourself permissions you do not have |
| `bind` on rolebindings | Bind yourself to `cluster-admin` |
| `impersonate` | Become any user or ServiceAccount |
| `create` on `serviceaccounts/token` | Mint tokens for other identities |
| `patch nodes` | Remove taints, change labels, redirect scheduling |
| `*` on `*` | cluster-admin by another name |

> [!CAUTION]
> **`create pods` in a namespace is equivalent to reading every Secret in it.** There is no way to prevent this — a pod can simply mount any Secret. So a namespace is only a security boundary if you also control *who can create pods in it*.
>
> Similarly, unrestricted `create pods` plus permissive Pod Security lets someone run `hostPID: true, privileged: true` and own the node. This is why Pod Security Admission (Lesson [31](./31-pod-security.md)) is a required companion to RBAC, not an optional extra.

Find over-privileged bindings:
```bash
# who has cluster-admin?
kubectl get clusterrolebindings -o json | python3 -c "
import json,sys
for b in json.load(sys.stdin)['items']:
    if b['roleRef']['name'] == 'cluster-admin':
        subs = ', '.join(f\"{s['kind']}/{s.get('name')}\" for s in b.get('subjects') or [])
        print(f\"{b['metadata']['name']}: {subs}\")
"

# any wildcard rules?
kubectl get clusterroles -o json | python3 -c "
import json,sys
for r in json.load(sys.stdin)['items']:
    if r['metadata']['name'].startswith('system:'): continue
    for rule in r.get('rules') or []:
        if '*' in rule.get('verbs',[]) and '*' in rule.get('resources',[]):
            print('WILDCARD:', r['metadata']['name']); break
"
```

Or use a purpose-built tool:
```bash
kubectl krew install rbac-tool
kubectl rbac-tool who-can get secrets -n prod
kubectl rbac-tool viz --outformat html      # a visual graph of your whole RBAC
```

---

## How users get identities

Kubernetes has **no User object**. Users come from outside:

| Method | How |
|---|---|
| **Client certificates** | CN = username, O = groups. Signed by the cluster CA. |
| **OIDC** | Google, Okta, Azure AD, Dex. Claims map to user and groups. |
| **Cloud IAM** | EKS `aws-auth` / access entries, GKE IAM, AKS Azure AD |
| **ServiceAccounts** | The only *in-cluster* identity (Lesson [29](./29-serviceaccounts.md)) |

On EKS, IAM identities are mapped to Kubernetes groups. The reference repo does this in Terraform:

```hcl
module "aws_auth" {
  source                    = "terraform-aws-modules/eks/aws//modules/aws-auth"
  manage_aws_auth_configmap = true
  aws_auth_roles            = var.map_roles
  aws_auth_users            = var.map_users
}
```

Each entry maps an IAM role or user to a Kubernetes username and groups:
```yaml
- rolearn: arn:aws:iam::<account>:role/platform-engineers
  username: platform:{{SessionName}}
  groups: ["system:masters"]          # ← this is cluster-admin
```

> [!CAUTION]
> **`system:masters` is a hard-coded superuser group that bypasses RBAC entirely.** It is not a ClusterRoleBinding you can inspect or scope — the API server short-circuits authorization for it, and its actions are harder to attribute in audit logs. Map only true break-glass identities to it. Everyone else should get a real group bound to a real ClusterRole.
>
> Note that `aws-auth` is now legacy; **EKS access entries** are the current mechanism and are managed as first-class AWS resources rather than a ConfigMap that a bad edit can lock you out of.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Granting `cluster-admin` to make an error go away | Total compromise from one leaked credential |
| Expecting deny rules | RBAC is additive only |
| `resourceNames` with `list` | Grants nothing; silently useless |
| Forgetting `pods/log` is a subresource | `kubectl logs` denied despite `get pods` |
| Role in namespace A bound in namespace B | `roleRef` for a Role must be in the same namespace |
| Ignoring `create pods` implications | Equivalent to reading all Secrets in the namespace |
| One ServiceAccount shared by every app | No least privilege, no attribution |
| Not auditing `system:masters` | Invisible superusers |

---

## Try it yourself

**1. Create a ServiceAccount and see it has nothing.**
```bash
kubectl create namespace rbac-demo
kubectl create serviceaccount tester -n rbac-demo

kubectl auth can-i list pods -n rbac-demo --as=system:serviceaccount:rbac-demo:tester
kubectl auth can-i get secrets -n rbac-demo --as=system:serviceaccount:rbac-demo:tester
```
Expected: `no` and `no`. **Default = no permissions.**

**2. Grant exactly pod reading.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {namespace: rbac-demo, name: pod-reader}
rules:
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {namespace: rbac-demo, name: tester-reads-pods}
subjects:
  - kind: ServiceAccount
    name: tester
    namespace: rbac-demo
roleRef:
  kind: Role
  name: pod-reader
  apiGroup: rbac.authorization.k8s.io
EOF

SA=system:serviceaccount:rbac-demo:tester
kubectl auth can-i list pods    -n rbac-demo --as=$SA     # yes
kubectl auth can-i delete pods  -n rbac-demo --as=$SA     # no
kubectl auth can-i get secrets  -n rbac-demo --as=$SA     # no
kubectl auth can-i list pods    -n default   --as=$SA     # no — Role is namespaced
kubectl auth can-i --list       -n rbac-demo --as=$SA
```

**3. Prove it from inside a pod.**
```bash
kubectl run rbac-test -n rbac-demo --image=bitnami/kubectl:latest --restart=Never \
  --overrides='{"spec":{"serviceAccountName":"tester","containers":[{"name":"rbac-test","image":"bitnami/kubectl:latest","command":["sh","-c","echo PODS:; kubectl get pods; echo; echo SECRETS:; kubectl get secrets; sleep 300"]}]}}'
sleep 12
kubectl logs rbac-test -n rbac-demo
```
Expected: pods listed, then `Error from server (Forbidden): secrets is forbidden`. **RBAC enforced on a real workload.**

**4. Grant one specific secret and watch it change.**
```bash
kubectl create secret generic allowed -n rbac-demo --from-literal=k=v
kubectl create secret generic denied  -n rbac-demo --from-literal=k=v

kubectl patch role pod-reader -n rbac-demo --type=json -p='[{"op":"add","path":"/rules/-","value":{"apiGroups":[""],"resources":["secrets"],"verbs":["get"],"resourceNames":["allowed"]}}]'

kubectl auth can-i get secret/allowed -n rbac-demo --as=$SA    # yes
kubectl auth can-i get secret/denied  -n rbac-demo --as=$SA    # no
kubectl auth can-i list secrets       -n rbac-demo --as=$SA    # no
```
**Exactly one secret.** That is least privilege made concrete.

**5. Clean up.**
```bash
kubectl delete namespace rbac-demo
```

---

## Recap

| Concept | One line |
|---|---|
| Role | Namespaced permissions |
| ClusterRole | Cluster-wide permissions, or a reusable template |
| RoleBinding | Grants in one namespace — may reference a ClusterRole |
| ClusterRoleBinding | Grants cluster-wide |
| Additive only | No deny rules; use admission control for that |
| Built-ins | `view` (no secrets), `edit`, `admin`, `cluster-admin` |
| `resourceNames` | Works with `get`, not with `list`/`watch` |
| Subresources | `pods/log`, `pods/exec`, `deployments/scale` |
| `auth can-i --as` | The debugging tool. Use it before and after every change. |
| `create pods` | Effectively read access to every Secret in the namespace |
| `system:masters` | Bypasses RBAC entirely — break-glass only |

---

## Check yourself

1. Can you write a rule that allows everything except deleting secrets?
2. Someone has `get pods` but `kubectl logs` fails. Why?
3. Why is `create pods` in a namespace so dangerous?
4. How do you grant `edit` in one namespace using a ClusterRole?

<details>
<summary><strong>Answers</strong></summary>

1. **No.** RBAC has no deny rules — it is purely additive, and the union of all matching rules applies. You must enumerate the permitted verbs and resources instead. To express "everything except X", use a validating admission policy or an OPA/Kyverno policy (Lesson [45](../04-expert/45-security-hardening.md)).
2. Logs are a **subresource**: `pods/log`. Granting `get` on `pods` does not include it. Add `resources: ["pods", "pods/log"]`. The same applies to `pods/exec`, `pods/portforward` and `deployments/scale`.
3. Because a pod can mount **any Secret in its namespace**, so pod-create is equivalent to read access to all of them. With permissive Pod Security it is worse: `hostPID`, `privileged`, or a `hostPath: /` mount gives control of the node. RBAC on pods must be paired with Pod Security Admission (Lesson [31](./31-pod-security.md)).
4. Create a **RoleBinding** in that namespace whose `roleRef` points at the **ClusterRole** `edit`. The binding's namespace scopes the grant, while the ClusterRole supplies the permission set. This is the standard multi-tenant pattern — define permissions once, bind them per namespace.

</details>

---

[← Previous: Autoscaling](27-autoscaling-more.md) · [All Lessons](../../index.md) · [Next: ServiceAccounts →](29-serviceaccounts.md)
