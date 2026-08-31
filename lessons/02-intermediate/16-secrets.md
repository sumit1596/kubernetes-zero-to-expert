# Lesson 16 — Secrets (and why base64 is not encryption)

[← Previous: ConfigMaps](15-configmaps.md) · [All Lessons](../../index.md) · [Next: Volumes →](17-volumes.md)

---

> **In one sentence:** A Secret is a ConfigMap with slightly better handling and a much worse reputation — it is base64-encoded, not encrypted, unless you take extra steps.

**What you will learn**

- What Secrets actually protect you from (less than you think)
- The Secret types and when each is required
- Encryption at rest
- External secret stores — the real answer
- How to stop leaking secrets

---

## The uncomfortable truth

```bash
kubectl create secret generic db --from-literal=password='hunter2'
kubectl get secret db -o jsonpath='{.data.password}' | base64 -d
```
```
hunter2
```

**base64 is encoding, not encryption.** It exists so binary data survives YAML, not to hide anything. Anyone who can read the Secret can read the value.

By default, a Secret gives you exactly three things over a ConfigMap:

1. **Not printed by default.** `kubectl get secret -o yaml` shows base64, and `kubectl describe` shows `<redacted>` — protection against shoulder-surfing and log leakage, nothing more.
2. **Stored in tmpfs when mounted.** Secret volumes are RAM-backed, so they never touch node disk.
3. **A separate RBAC noun.** You can grant `get configmaps` without granting `get secrets` — this one is genuinely valuable (Lesson [28](../03-advanced/28-rbac.md)).

What it does **not** give you by default: encryption at rest, encryption from cluster admins, or protection from anyone with `get secrets` permission.

> [!CAUTION]
> **Anyone who can create a pod in a namespace can read every Secret in that namespace.** They simply mount it. There is no way around this — it is inherent to how pods consume secrets. Therefore: *pod-create permission in a namespace is equivalent to read access to all its secrets.* Design your RBAC with that in mind.

---

## Creating Secrets

```bash
# from literals — note the quotes for special characters
kubectl create secret generic db-creds \
  --from-literal=username=appuser \
  --from-literal=password='p@ss!w0rd$'

# from files (the file's whole content becomes the value)
kubectl create secret generic tls-certs \
  --from-file=tls.crt=./server.crt \
  --from-file=tls.key=./server.key

# purpose-built types
kubectl create secret tls my-tls --cert=server.crt --key=server.key

kubectl create secret docker-registry ecr-creds \
  --docker-server=<account>.dkr.ecr.<region>.amazonaws.com \
  --docker-username=AWS \
  --docker-password="$(aws ecr get-login-password)"
```

Declaratively — two forms:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: db-creds
type: Opaque
data:                       # values MUST be base64
  username: YXBwdXNlcg==
  password: aHVudGVyMg==
---
apiVersion: v1
kind: Secret
metadata:
  name: db-creds-easy
type: Opaque
stringData:                 # plain text — Kubernetes base64s it for you
  username: appuser
  password: hunter2
```

`stringData` is write-only sugar: it is much easier to read and review, and it is converted to `data` on write.

> [!CAUTION]
> **Never commit either form to Git.** `stringData` is obviously plaintext; `data` is trivially decoded. Committing secrets is the single most common cloud security incident. Use Sealed Secrets, SOPS, or an external store — all covered below.

---

## Secret types

| Type | Required keys | Used for |
|---|---|---|
| `Opaque` | any | Default; arbitrary data |
| `kubernetes.io/tls` | `tls.crt`, `tls.key` | Ingress TLS (Lesson [14](./14-ingress.md)) |
| `kubernetes.io/dockerconfigjson` | `.dockerconfigjson` | Private registry pull credentials |
| `kubernetes.io/basic-auth` | `username`, `password` | Basic auth |
| `kubernetes.io/ssh-auth` | `ssh-privatekey` | Git over SSH |
| `kubernetes.io/service-account-token` | — | Legacy SA tokens (Lesson [29](../03-advanced/29-serviceaccounts.md)) |

The type is not decoration — controllers validate against it. An Ingress will refuse a TLS Secret that is `Opaque`.

---

## Consuming Secrets

**As environment variables:**
```yaml
env:
  - name: DB_PASSWORD
    valueFrom:
      secretKeyRef:
        name: db-creds
        key: password
envFrom:
  - secretRef:
      name: db-creds
```

**As files (preferred):**
```yaml
volumeMounts:
  - name: creds
    mountPath: /etc/secrets
    readOnly: true
volumes:
  - name: creds
    secret:
      secretName: db-creds
      defaultMode: 0400          # owner read-only
      items:
        - key: password
          path: db-password
```

**For pulling private images:**
```yaml
spec:
  imagePullSecrets:
    - name: ecr-creds
```

> [!IMPORTANT]
> **Prefer files over environment variables for secrets.** Environment variables leak in ways files do not:
> - `kubectl describe pod` shows env var *names*, and crash dumps or error pages often print the whole environment
> - Any child process inherits them
> - `/proc/<pid>/environ` is readable by anything in the container
> - Many APM and error-tracking agents capture the environment automatically and ship it off-cluster
>
> Files mounted from Secrets are tmpfs-backed, mode-restricted, and are not swept up by accident. Where your app supports it (most do, via a `_FILE` suffix convention), use files.

---

## Encryption at rest

Without configuration, etcd stores Secrets **base64-encoded, in plaintext on disk**. Anyone with an etcd backup or disk access reads everything.

Fix it with an `EncryptionConfiguration` on the API server:

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
      - configmaps
    providers:
      # KMS is the right answer: the key lives in AWS KMS / Cloud KMS, not on disk
      - kms:
          apiVersion: v2
          name: aws-kms
          endpoint: unix:///var/run/kmsplugin/socket.sock
      # identity LAST = fallback for reading already-unencrypted data
      - identity: {}
```

```bash
# on the API server
kube-apiserver --encryption-provider-config=/etc/kubernetes/encryption.yaml
```

Existing Secrets are **not** re-encrypted automatically. Rewrite them all:

```bash
kubectl get secrets -A -o json | kubectl replace -f -
```

On managed Kubernetes this is a cluster setting — on EKS, `encryption_config` in the cluster definition, backed by a KMS key.

> [!NOTE]
> The reference repo's Terraform currently sets `encryption_config = null` on its EKS cluster. That is a real, common gap: it means Secrets sit base64-only in AWS-managed etcd. Enabling KMS envelope encryption is a one-field change, has no runtime cost worth mentioning, and materially raises the bar for anyone who obtains a snapshot. If you audit a cluster, check this field.

---

## The real answer: external secret stores

The best secret is one that never lives in etcd at all.

### External Secrets Operator

Syncs from a real secret manager into Kubernetes Secrets:

```yaml
apiVersion: external-secrets.io/v1beta1
kind: SecretStore
metadata:
  name: aws-secretsmanager
spec:
  provider:
    aws:
      service: SecretsManager
      region: ap-south-1
      auth:
        jwt:
          serviceAccountRef:
            name: external-secrets        # uses IRSA (Lesson 29)
---
apiVersion: external-secrets.io/v1beta1
kind: ExternalSecret
metadata:
  name: db-creds
spec:
  refreshInterval: 1h                     # re-sync hourly, picks up rotation
  secretStoreRef:
    name: aws-secretsmanager
    kind: SecretStore
  target:
    name: db-creds                        # the K8s Secret it creates
  data:
    - secretKey: password
      remoteRef:
        key: prod/checkout/db
        property: password
```

Now Git contains only a *reference*. The value lives in AWS Secrets Manager with its own audit log, rotation and IAM policy.

### Secrets Store CSI Driver

Mounts secrets directly from the provider into the pod — they never become Kubernetes Secret objects at all:

```yaml
volumes:
  - name: secrets
    csi:
      driver: secrets-store.csi.k8s.io
      readOnly: true
      volumeAttributes:
        secretProviderClass: aws-secrets
```

The strongest option: nothing sensitive is ever written to etcd.

### Sealed Secrets — GitOps-friendly

Encrypt with a public key; only the in-cluster controller holds the private key. The encrypted form is safe in Git.

```bash
kubeseal --format yaml < secret.yaml > sealed-secret.yaml
git add sealed-secret.yaml       # safe to commit
```

### SOPS + age/KMS

Encrypts values in place, leaving keys readable so diffs stay meaningful. Integrates with Flux and Argo CD.

| Approach | Secret in Git | Secret in etcd | Rotation |
|---|---|---|---|
| Plain Secret | Plaintext ❌ | base64 ❌ | Manual |
| Sealed Secrets | Encrypted ✅ | Plaintext ⚠️ | Manual reseal |
| SOPS | Encrypted ✅ | Plaintext ⚠️ | Manual |
| External Secrets | Reference only ✅ | Plaintext ⚠️ | **Automatic** ✅ |
| CSI Driver | Reference only ✅ | **Never there** ✅ | **Automatic** ✅ |

> [!TIP]
> Note the `⚠️` column: Sealed Secrets and SOPS protect **Git**, not **etcd**. They still create ordinary Secrets in the cluster. So combine either of them with **encryption at rest**. Only the CSI driver keeps secrets out of etcd entirely.

The reference repo takes the external-store approach: config is generated from **HashiCorp Vault** at deploy time by `generate_config_vault_k8s`. Secrets live in Vault with its own access control and audit trail; the cluster receives only the rendered result. The improvement worth making is to move from *render-at-deploy* to *sync-at-runtime* (External Secrets Operator), so rotating a credential in Vault propagates without a redeploy.

---

## Rotation

Changing a secret is only half the job — pods must pick it up.

| Consumption | Picks up a change? |
|---|---|
| Env var | **Never** — restart required |
| Volume mount | Yes, within ~60s |
| Volume with `subPath` | **Never** |
| CSI driver | Yes, per its rotation poll interval |

```bash
kubectl create secret generic db-creds \
  --from-literal=password='new-password' \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl rollout restart deployment/checkout
```

> [!TIP]
> **Dual-secret rotation** for zero downtime: have the app accept *either* the old or the new credential. Add the new one, roll pods, verify, then revoke the old one. Rotating a single credential in one step means every pod that has not yet restarted is broken.

---

## Stopping leaks

**1. Scan your repos and history.**
```bash
gitleaks detect --source . --verbose
trufflehog git file://. --only-verified
```

**2. Pre-commit hook.**
```yaml
# .pre-commit-config.yaml
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.18.0
    hooks:
      - id: gitleaks
```

**3. Never log the environment.** Audit for `print(os.environ)`, `console.log(process.env)`, and error handlers that dump context.

**4. Restrict RBAC.**
```yaml
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    verbs: ["get"]
    resourceNames: ["checkout-db"]     # THIS secret only
```

**5. Audit who reads them.** Enable API audit logging and alert on `get`/`list` of Secrets by unexpected identities (Lesson [45](../04-expert/45-security-hardening.md)).

> [!WARNING]
> **`kubectl get secrets -A -o yaml > backup.yaml` is a data breach waiting to happen.** It writes every credential in the cluster to a plaintext file, which then lands in a home directory, a ticket attachment, or a chat message. If you must export Secrets, encrypt the output immediately and delete the plaintext.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Committing Secrets to Git | Permanent exposure — history keeps it after deletion |
| Believing base64 is security | Trivially decoded |
| Secrets as env vars | Leak via crash dumps, `describe`, child processes, APM agents |
| No encryption at rest | An etcd snapshot exposes everything |
| Broad `get secrets` RBAC | Any pod-creator reads everything in the namespace |
| Rotating without restarting | Half your pods use the old value |
| Same secret across environments | One dev leak compromises production |
| `describe pod` on a debug call | Reveals env var names and volume references |

---

## Try it yourself

**1. Prove base64 is not security.**
```bash
kubectl create secret generic demo --from-literal=api-key='super-secret-123'
kubectl get secret demo -o yaml
kubectl get secret demo -o jsonpath='{.data.api-key}' | base64 -d; echo
```
Anyone with read access sees it.

**2. Mount it as a file and inspect the permissions.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: secret-demo
spec:
  restartPolicy: Never
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh","-c","ls -la /etc/creds/; echo '--- content ---'; cat /etc/creds/api-key; echo; echo '--- mount type ---'; mount | grep creds; sleep 300"]
      volumeMounts:
        - name: creds
          mountPath: /etc/creds
          readOnly: true
  volumes:
    - name: creds
      secret:
        secretName: demo
        defaultMode: 0400
EOF

sleep 5
kubectl logs secret-demo
```
Note `mount | grep creds` shows **tmpfs** — the secret is in RAM, never written to the node's disk.

**3. Show that env vars do not rotate.**
```bash
kubectl create secret generic rot --from-literal=v=old
kubectl run rotdemo --image=busybox --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"rotdemo","image":"busybox","command":["sh","-c","while true; do echo \"env=$V file=$(cat /s/v)\"; sleep 10; done"],"env":[{"name":"V","valueFrom":{"secretKeyRef":{"name":"rot","key":"v"}}}],"volumeMounts":[{"name":"s","mountPath":"/s"}]}],"volumes":[{"name":"s","secret":{"secretName":"rot"}}]}}'

sleep 5
kubectl logs rotdemo --tail=1

kubectl create secret generic rot --from-literal=v=NEW --dry-run=client -o yaml | kubectl apply -f -
echo "waiting 70s for the kubelet sync..."; sleep 70
kubectl logs rotdemo --tail=1
```
Expected final line: `env=old file=NEW`. **The file rotated; the environment variable did not.**

**4. Clean up.**
```bash
kubectl delete pod secret-demo rotdemo
kubectl delete secret demo rot
```

---

## Recap

| Concept | One line |
|---|---|
| base64 | Encoding, not encryption |
| vs ConfigMap | Redacted output, tmpfs mounts, separate RBAC noun |
| Types | `Opaque`, `kubernetes.io/tls`, `dockerconfigjson`, `basic-auth`, `ssh-auth` |
| `stringData` | Write plaintext; Kubernetes encodes it |
| Files > env vars | Env vars leak through dumps, `describe`, child processes, APM |
| Encryption at rest | `EncryptionConfiguration` with a KMS provider — not on by default |
| External Secrets | Git holds a reference; the value lives in a real secret manager |
| CSI driver | Secrets never enter etcd at all |
| Sealed Secrets / SOPS | Protect Git, not etcd |
| Rotation | Files update; env vars require a restart |

---

## Check yourself

1. Why is a Secret barely more secure than a ConfigMap out of the box?
2. Why prefer file mounts over environment variables for secrets?
3. What does Sealed Secrets protect, and what does it not?
4. You rotate a database password. Which pods break, and why?

<details>
<summary><strong>Answers</strong></summary>

1. It is only **base64-encoded**, which anyone can decode. Without `EncryptionConfiguration` it sits in etcd effectively in plaintext. The real differences are operational: redacted CLI output, tmpfs-backed mounts, and a separate RBAC resource you can restrict independently.
2. Environment variables are exposed through `/proc/<pid>/environ`, inherited by every child process, printed by crash handlers and error pages, and hoovered up by APM agents. File mounts are tmpfs-backed, permission-restricted, and only read by code that deliberately opens them.
3. Sealed Secrets protects the secret **in Git** — the encrypted form is safe to commit because only the in-cluster controller can decrypt it. It does **not** protect etcd: the controller creates an ordinary Secret in the cluster. Pair it with encryption at rest.
4. Any pod consuming the password as an **environment variable** keeps using the old value until it restarts — so it breaks the moment the old credential is revoked. Pods using a **volume mount** get the new value within about a minute, if the app re-reads the file. Safe rotation: accept both credentials, roll all pods, then revoke the old one.

</details>

---

[← Previous: ConfigMaps](15-configmaps.md) · [All Lessons](../../index.md) · [Next: Volumes →](17-volumes.md)
