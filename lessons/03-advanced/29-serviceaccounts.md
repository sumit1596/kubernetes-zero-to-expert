# Lesson 29 — ServiceAccounts & Cloud Identity (IRSA)

[← Previous: RBAC](28-rbac.md) · [All Lessons](../../index.md) · [Next: Network Policies →](30-network-policies.md)

---

> **In one sentence:** A ServiceAccount is a pod's identity inside the cluster — and with OIDC federation, that same identity becomes an AWS/GCP/Azure identity, so you never put cloud keys in a Secret again.

**What you will learn**

- ServiceAccounts and how tokens are delivered
- Bound tokens vs the old forever-tokens
- IRSA / Workload Identity, end to end
- Why static cloud credentials should disappear from your cluster

---

## Every pod has an identity

Whether you asked for one or not:

```bash
kubectl run demo --image=nginx --restart=Never
kubectl get pod demo -o jsonpath='{.spec.serviceAccountName}{"\n"}'
```
```
default
```

Every namespace gets a `default` ServiceAccount, and every pod that does not specify one uses it.

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: checkout
  namespace: prod
automountServiceAccountToken: false      # see below
---
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      serviceAccountName: checkout       # use it
```

The identity's full name — what you use in RBAC — is:
```
system:serviceaccount:<namespace>:<name>
```

```bash
kubectl auth can-i list pods -n prod --as=system:serviceaccount:prod:checkout
```

> [!IMPORTANT]
> **Give every workload its own ServiceAccount.** The `default` SA is shared by everything in the namespace, so any permission you grant it is granted to *everything*. One SA per application is the foundation of least privilege — and it makes audit logs actually tell you who did what.

---

## How the token reaches the pod

Unless you opt out, the kubelet projects a JWT into every container at:

```
/var/run/secrets/kubernetes.io/serviceaccount/
├── token       ← the JWT
├── ca.crt      ← the cluster CA, to verify the API server
└── namespace   ← this pod's namespace
```

```bash
kubectl exec demo -- cat /var/run/secrets/kubernetes.io/serviceaccount/namespace
kubectl exec demo -- ls /var/run/secrets/kubernetes.io/serviceaccount/
```

Any Kubernetes client library finds these automatically — that is what `rest.InClusterConfig()` and `config.load_incluster_config()` do.

### Bound tokens (the modern default)

Before Kubernetes 1.24, each ServiceAccount had a Secret containing a **token that never expired** and was **not tied to any pod**. Steal it once and you had that identity forever.

Since 1.24, tokens are **projected** and:

| Property | Effect |
|---|---|
| Time-bound | Expire (default 1 hour) and are auto-refreshed by the kubelet |
| Audience-bound | Only valid for a named audience |
| Object-bound | Tied to a specific pod; invalid the moment that pod is deleted |

You can request one explicitly with different parameters:

```yaml
volumes:
  - name: vault-token
    projected:
      sources:
        - serviceAccountToken:
            path: token
            expirationSeconds: 3600
            audience: vault             # only Vault will accept this token
```

> [!TIP]
> **Audience binding is genuinely valuable.** A token minted for `vault` cannot be replayed against the Kubernetes API. When integrating with any external system that verifies JWTs, always request an audience-specific token rather than reusing the default API-server one.

Creating a long-lived token (for CI, and only when nothing better exists):

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: ci-token
  annotations:
    kubernetes.io/service-account.name: ci-deployer
type: kubernetes.io/service-account-token
```
Or, better, a short-lived one on demand:
```bash
kubectl create token ci-deployer --duration=1h
```

### Turning the token off

Most applications never call the Kubernetes API. Mounting a credential they do not need is pure attack surface.

```yaml
# per ServiceAccount — applies to all pods using it
apiVersion: v1
kind: ServiceAccount
metadata: {name: checkout}
automountServiceAccountToken: false
```
```yaml
# or per pod
spec:
  automountServiceAccountToken: false
```

> [!IMPORTANT]
> **Set `automountServiceAccountToken: false` by default.** If an attacker gets code execution in your pod, the first thing they look for is that token — it is a ready-made credential for the cluster API. Ninety percent of application pods have no reason to hold one. This is one of the highest-value, lowest-effort hardening steps available (Lesson [45](../04-expert/45-security-hardening.md)).

---

## IRSA — pods with AWS identities

**The problem:** your pod needs to read from S3. The bad answers:

1. **Static IAM keys in a Secret** — they never rotate, they leak, and they are shared.
2. **An IAM role on the node** — *every* pod on that node inherits it. Your least-privileged frontend gets the same S3 access as your data pipeline.

**IRSA (IAM Roles for Service Accounts)** gives each *ServiceAccount* its own IAM role, using OIDC federation.

### How it works

```
 1. The EKS cluster publishes an OIDC discovery document (public keys)
 2. AWS IAM is configured to TRUST that OIDC provider
 3. The pod gets a projected SA token (a JWT signed by the cluster)
 4. The AWS SDK calls sts:AssumeRoleWithWebIdentity, presenting that JWT
 5. IAM verifies the signature against the cluster's public keys
 6. IAM checks the token's "sub" claim against the role's trust policy
 7. Temporary AWS credentials are returned, valid ~1 hour, auto-refreshed
```

**No static keys anywhere.** The cluster's own signing key is the root of trust.

### Setting it up

**1. Enable the OIDC provider** (the reference repo does this in Terraform):
```hcl
module "eks" {
  source      = "terraform-aws-modules/eks/aws"
  enable_irsa = true          # creates the OIDC provider
  ...
}
```

**2. Create an IAM role trusting that provider for one specific ServiceAccount:**
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::<account>:oidc-provider/oidc.eks.<region>.amazonaws.com/id/<ID>"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "oidc.eks.<region>.amazonaws.com/id/<ID>:sub":
          "system:serviceaccount:prod:checkout",
        "oidc.eks.<region>.amazonaws.com/id/<ID>:aud": "sts.amazonaws.com"
      }
    }
  }]
}
```

> [!CAUTION]
> **Use `StringEquals` on the `sub` claim, never `StringLike` with a wildcard.** A trust policy with `system:serviceaccount:*:*` lets **any** ServiceAccount in **any** namespace assume that role — including one an attacker creates in a namespace they control. This is a well-known and repeatedly exploited misconfiguration. Also always pin the `:aud` condition.

**3. Annotate the ServiceAccount:**
```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: checkout
  namespace: prod
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::<account>:role/checkout-s3-reader
```

**4. Use it.** The EKS pod identity webhook injects the necessary env vars automatically:
```
AWS_ROLE_ARN=arn:aws:iam::<account>:role/checkout-s3-reader
AWS_WEB_IDENTITY_TOKEN_FILE=/var/run/secrets/eks.amazonaws.com/serviceaccount/token
```
Every modern AWS SDK picks these up with no code changes at all.

```bash
kubectl exec -n prod deploy/checkout -- env | grep AWS_
kubectl exec -n prod deploy/checkout -- aws sts get-caller-identity
```

The reference repo uses IRSA for its cluster add-ons — the cluster autoscaler and the EBS CSI driver each get a dedicated role:

```hcl
module "ca_trust_policy_setup" {
  source           = "terraform-aws-modules/iam/aws//modules/iam-assumable-role-with-oidc"
  create_role      = true
  role_name        = "${var.cluster_name_prefix}-cluster-autoscaler"
  provider_url     = replace(module.eks.cluster_oidc_issuer_url, "https://", "")
  role_policy_arns = [aws_iam_policy.ca_autoscalling_policy.arn]
  oidc_fully_qualified_subjects = ["system:serviceaccount:kube-system:cluster-autoscaler"]
}
```

Note `oidc_fully_qualified_subjects` — the exact-match form, not a wildcard. That is the correct pattern.

### EKS Pod Identity — the newer, simpler option

AWS now offers **EKS Pod Identity**, which drops the OIDC trust-policy plumbing:

```bash
aws eks create-pod-identity-association \
  --cluster-name my-cluster \
  --namespace prod \
  --service-account checkout \
  --role-arn arn:aws:iam::<account>:role/checkout-s3-reader
```

The trust policy becomes a simple `pods.eks.amazonaws.com` principal, roles are reusable across clusters, and there is no per-cluster OIDC provider to manage. Prefer it for new clusters; IRSA remains fully supported.

### The equivalents elsewhere

**GCP Workload Identity:**
```yaml
metadata:
  annotations:
    iam.gke.io/gcp-service-account: checkout@project.iam.gserviceaccount.com
```

**Azure Workload Identity:**
```yaml
metadata:
  labels:
    azure.workload.identity/use: "true"
  annotations:
    azure.workload.identity/client-id: <client-id>
```

Same mechanism everywhere: the cluster signs a JWT, the cloud's IAM trusts the cluster's OIDC issuer, the SDK exchanges the JWT for temporary credentials.

---

## Debugging

```bash
kubectl get sa checkout -n prod -o yaml
kubectl get pod <pod> -o jsonpath='{.spec.serviceAccountName}{"\n"}'
kubectl auth can-i --list -n prod --as=system:serviceaccount:prod:checkout

# is the token mounted?
kubectl exec <pod> -- ls -la /var/run/secrets/kubernetes.io/serviceaccount/

# IRSA specifics
kubectl exec <pod> -- env | grep AWS_
kubectl exec <pod> -- ls -la /var/run/secrets/eks.amazonaws.com/serviceaccount/
kubectl exec <pod> -- aws sts get-caller-identity

# decode the token to inspect its claims
kubectl exec <pod> -- cat /var/run/secrets/kubernetes.io/serviceaccount/token \
  | cut -d. -f2 | base64 -d 2>/dev/null | python3 -m json.tool
```

| Symptom | Cause |
|---|---|
| `Forbidden` from the API | The SA has no RBAC — check `auth can-i --list` |
| No `AWS_ROLE_ARN` env var | Missing annotation, or the pod started before it was added |
| `AccessDenied` from AWS | The IAM role's *policy* lacks the permission |
| `InvalidIdentityToken` / `NotAuthorized` for AssumeRole | The trust policy's `sub` does not match this SA |
| Works for one pod, not another | They use different ServiceAccounts |
| Token file missing | `automountServiceAccountToken: false` |

> [!TIP]
> **Adding the IRSA annotation does not affect running pods.** The webhook injects the env vars at pod *creation*. After annotating a ServiceAccount you must `kubectl rollout restart` the workloads that use it. This wastes a lot of people's afternoons.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Every app uses the `default` SA | No least privilege, no attribution |
| Token auto-mounted where it is not needed | A free cluster credential for any attacker |
| Static AWS keys in a Secret | Never rotate, leak, shared across workloads |
| Node IAM role instead of IRSA | Every pod on the node inherits the permissions |
| `StringLike` with `*` in the trust policy | Any SA in any namespace can assume the role |
| Not restarting pods after annotating | Env vars never injected |
| Long-lived SA token Secrets | A permanent credential if leaked |
| Granting the SA more than it needs | Compromise of the pod compromises the cloud account |

---

## Try it yourself

**1. See the default identity and its token.**
```bash
kubectl create namespace sa-demo
kubectl run demo -n sa-demo --image=nginx --restart=Never
sleep 6
kubectl get pod demo -n sa-demo -o jsonpath='{.spec.serviceAccountName}{"\n"}'
kubectl exec demo -n sa-demo -- ls /var/run/secrets/kubernetes.io/serviceaccount/
```

**2. Decode the token and read its claims.**
```bash
kubectl exec demo -n sa-demo -- cat /var/run/secrets/kubernetes.io/serviceaccount/token \
  | cut -d. -f2 | base64 -d 2>/dev/null | python3 -m json.tool
```
Look for `"sub": "system:serviceaccount:sa-demo:default"`, an `exp` about an hour out, and a `kubernetes.io.pod` block — that is the object binding.

**3. Turn the token off and confirm.**
```bash
kubectl delete pod demo -n sa-demo
kubectl run demo -n sa-demo --image=nginx --restart=Never \
  --overrides='{"spec":{"automountServiceAccountToken":false}}'
sleep 6
kubectl exec demo -n sa-demo -- ls /var/run/secrets/kubernetes.io/ 2>&1
```
Expected: the `serviceaccount` directory does not exist. **No credential to steal.**

**4. Give an app a dedicated identity with real permissions.**
```bash
kubectl create serviceaccount reader -n sa-demo
kubectl create role pod-lister -n sa-demo --verb=get,list --resource=pods
kubectl create rolebinding reader-lists -n sa-demo --role=pod-lister --serviceaccount=sa-demo:reader

kubectl run kubectl-pod -n sa-demo --image=bitnami/kubectl:latest --restart=Never \
  --overrides='{"spec":{"serviceAccountName":"reader","containers":[{"name":"kubectl-pod","image":"bitnami/kubectl:latest","command":["sh","-c","echo AS: $(kubectl auth whoami -o jsonpath=\"{.status.userInfo.username}\" 2>/dev/null || echo n/a); echo; echo PODS:; kubectl get pods; echo; echo DEPLOYMENTS:; kubectl get deployments; sleep 300"]}]}}'
sleep 12
kubectl logs kubectl-pod -n sa-demo
```
Expected: pods listed successfully, deployments `Forbidden`. **A pod acting as itself, with exactly the permissions you granted.**

**5. Mint a short-lived token by hand.**
```bash
kubectl create token reader -n sa-demo --duration=10m | cut -d. -f2 | base64 -d 2>/dev/null | python3 -m json.tool
```

**6. Clean up.**
```bash
kubectl delete namespace sa-demo
```

---

## Recap

| Concept | One line |
|---|---|
| ServiceAccount | A pod's in-cluster identity |
| Identity name | `system:serviceaccount:<ns>:<name>` |
| `default` SA | Used if you do not specify one — do not rely on it |
| Bound tokens | Time-, audience- and object-bound; auto-rotated |
| `automountServiceAccountToken: false` | Default this to false; most apps never call the API |
| IRSA | SA ↔ IAM role via OIDC federation; no static keys |
| Trust policy | `StringEquals` on `sub`, never a wildcard |
| EKS Pod Identity | The simpler modern alternative to IRSA |
| GCP / Azure | Workload Identity — the same mechanism |
| After annotating | Restart pods; env vars are injected at creation |

---

## Check yourself

1. Why is IRSA better than an IAM role on the node?
2. What are the three bindings on a modern SA token?
3. You annotate a SA for IRSA but the pod still has no AWS credentials. Why?
4. Why disable token automounting?

<details>
<summary><strong>Answers</strong></summary>

1. A node IAM role is inherited by **every pod on that node**, so your lowest-privilege service gets the same access as your highest. IRSA binds permissions to a **ServiceAccount**, so each workload gets exactly its own role — real least privilege, and audit logs that attribute API calls to the right application.
2. **Time** (expires, typically 1 hour, auto-refreshed by the kubelet), **audience** (only valid for the named audience, so it cannot be replayed elsewhere), and **object** (tied to a specific pod — deleting the pod invalidates the token immediately).
3. The env vars (`AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`) are injected by a mutating webhook at **pod creation time**. Existing pods are untouched. Run `kubectl rollout restart deployment/<name>`. Second possibility: the IAM trust policy's `sub` condition does not exactly match `system:serviceaccount:<ns>:<sa>`.
4. Because a mounted token is a ready-made cluster credential sitting in the container's filesystem. Any code execution — a deserialisation bug, an SSRF, a compromised dependency — hands the attacker your pod's API identity. Most applications never call the Kubernetes API, so mounting it is pure downside.

</details>

---

[← Previous: RBAC](28-rbac.md) · [All Lessons](../../index.md) · [Next: Network Policies →](30-network-policies.md)
