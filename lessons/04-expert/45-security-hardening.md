# Lesson 45 — End-to-End Security Hardening

[← Previous: Multi-Environment](44-multi-env.md) · [All Lessons](../../index.md) · [Next: Real-World Architecture →](46-architecture-real.md)

---

> **In one sentence:** Kubernetes security is seven layers, each of which is opt-in, and this lesson turns all seven on.

**What you will learn**

- The full attack surface, layer by layer
- Image scanning and supply chain security
- Admission control with Kyverno / OPA
- Runtime detection and audit

---

## The layers

```
  ┌─────────────────────────────────────────────────┐
  │ 7. Runtime detection    Falco, Tetragon         │
  ├─────────────────────────────────────────────────┤
  │ 6. Audit                API audit log, SIEM     │
  ├─────────────────────────────────────────────────┤
  │ 5. Network              NetworkPolicy, mesh mTLS│
  ├─────────────────────────────────────────────────┤
  │ 4. Workload             securityContext, PSA    │
  ├─────────────────────────────────────────────────┤
  │ 3. Admission            Kyverno / OPA / VAP     │
  ├─────────────────────────────────────────────────┤
  │ 2. Supply chain         scanning, signing, SBOM │
  ├─────────────────────────────────────────────────┤
  │ 1. Cluster              API access, RBAC, etcd  │
  └─────────────────────────────────────────────────┘
```

Every one of these is **off or permissive by default**. Kubernetes ships convenient, not secure.

---

## Layer 1 — Cluster

**Restrict the API server.**
```hcl
endpoint_public_access       = true
endpoint_public_access_cidrs = ["203.0.113.0/24"]   # your VPN only
endpoint_private_access      = true
```
Public and unrestricted (`0.0.0.0/0`) means the internet can reach your control plane. Even with strong auth, that is unnecessary exposure.

**Encrypt etcd** (Lesson [16](../02-intermediate/16-secrets.md)) — a KMS provider, not the default plaintext.

**Enable audit logging.**
```hcl
enabled_log_types = ["api", "audit", "authenticator"]
```

> [!NOTE]
> The reference platform's EKS module currently sets `enabled_log_types = []` and `encryption_config = null`, with a comment noting logs are recommended. Both are one-field changes with high value: audit logs are how you answer "who did this?" after an incident, and KMS encryption is what makes an etcd snapshot useless to an attacker. If you audit a cluster, check these two fields first.

**Least-privilege RBAC** (Lesson [28](../03-advanced/28-rbac.md)) — audit `system:masters` and wildcard rules.

**Node hardening:** IMDSv2 with a hop limit of 1, so pods cannot reach the node's credentials:
```hcl
metadata_options = {
  http_tokens                 = "required"
  http_put_response_hop_limit = 1     # ← blocks pod access to node IAM
}
```

---

## Layer 2 — Supply chain

### Scanning

```bash
trivy image --severity HIGH,CRITICAL --ignore-unfixed myrepo/app:2.3.1
trivy fs --scanners vuln,secret,misconfig .
trivy k8s --report summary cluster
```

In CI, fail the build (Lesson [38](../03-advanced/38-cicd.md)):
```yaml
- uses: aquasecurity/trivy-action@master
  with:
    image-ref: ${{ env.IMAGE }}
    severity: CRITICAL,HIGH
    exit-code: '1'
    ignore-unfixed: true
```

> [!TIP]
> **`--ignore-unfixed` is the difference between a useful gate and one everyone disables.** Blocking on CVEs with no available patch means developers cannot ship and will route around the check. Block on *fixable* vulnerabilities, and track unfixed ones separately with an expiry date.

Continuous scanning matters as much as build-time scanning — an image clean today has new CVEs next month. Use Trivy Operator or your registry's scanning to re-scan running images.

### Signing and provenance

```bash
# sign, keylessly, via OIDC
cosign sign --yes myrepo/app:2.3.1

# verify
cosign verify myrepo/app:2.3.1 \
  --certificate-identity-regexp="https://github.com/myorg/.*" \
  --certificate-oidc-issuer="https://token.actions.githubusercontent.com"

# SBOM
syft myrepo/app:2.3.1 -o spdx-json > sbom.json
cosign attest --predicate sbom.json --type spdxjson myrepo/app:2.3.1
```

Then **enforce** verification at admission (below). Signing without enforcement is a document nobody reads.

### Base images

| Practice | Why |
|---|---|
| Minimal base (distroless, alpine) | Fewer packages, fewer CVEs, no shell for an attacker |
| Pin by digest | `FROM python:3.11-slim@sha256:...` — tags are mutable |
| Rebuild regularly | Base image CVEs are patched upstream; you must rebuild to get them |
| Multi-stage builds | Build tools never reach production |
| Private registry | No dependency on Docker Hub availability or rate limits |

---

## Layer 3 — Admission control

RBAC decides *who*. Admission decides *what is acceptable*. This is where you enforce every rule from the previous lessons.

### Kyverno — policies as Kubernetes resources

```bash
helm repo add kyverno https://kyverno.github.io/kyverno
helm install kyverno kyverno/kyverno -n kyverno --create-namespace
```

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: baseline-security
spec:
  validationFailureAction: Enforce      # or Audit while you roll it out
  background: true
  rules:
    - name: no-latest-tag
      match:
        any:
          - resources: {kinds: [Pod]}
      validate:
        message: "Images must use an explicit, immutable tag (not :latest)."
        pattern:
          spec:
            containers:
              - image: "!*:latest"

    - name: require-resources
      match:
        any:
          - resources: {kinds: [Pod]}
      validate:
        message: "CPU and memory requests, and a memory limit, are required."
        pattern:
          spec:
            containers:
              - resources:
                  requests: {cpu: "?*", memory: "?*"}
                  limits:   {memory: "?*"}

    - name: require-nonroot
      match:
        any:
          - resources: {kinds: [Pod]}
      exclude:
        any:
          - resources: {namespaces: [kube-system]}
      validate:
        message: "Containers must run as non-root with no privilege escalation."
        pattern:
          spec:
            =(securityContext):
              runAsNonRoot: true
            containers:
              - securityContext:
                  allowPrivilegeEscalation: false

    - name: require-probes
      match:
        any:
          - resources: {kinds: [Deployment, StatefulSet]}
      validate:
        message: "A readiness probe is required."
        pattern:
          spec:
            template:
              spec:
                containers:
                  - readinessProbe: {"?*": "?*"}

    - name: verify-signature
      match:
        any:
          - resources: {kinds: [Pod]}
      verifyImages:
        - imageReferences: ["myregistry.example.com/*"]
          attestors:
            - entries:
                - keyless:
                    subject: "https://github.com/myorg/*"
                    issuer: "https://token.actions.githubusercontent.com"
```

Kyverno can also **mutate** — adding defaults so teams do not have to remember them:

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata: {name: add-defaults}
spec:
  rules:
    - name: default-security-context
      match:
        any:
          - resources: {kinds: [Pod]}
      mutate:
        patchStrategicMerge:
          spec:
            securityContext:
              +(runAsNonRoot): true
              +(seccompProfile):
                type: RuntimeDefault
            containers:
              - (name): "*"
                securityContext:
                  +(allowPrivilegeEscalation): false
                  +(capabilities):
                    drop: ["ALL"]
```

`+(...)` means "add only if absent" — existing values are respected.

> [!TIP]
> **Mutation plus validation is the pattern that actually gets adopted.** Mutate to add safe defaults automatically, then validate to catch what remains. Pure validation makes every team rewrite their manifests before they can deploy, which generates resistance. Mutation makes the secure path the default path.

### Validating Admission Policy — built in, no controller

Kubernetes 1.30+ has native policy using CEL, with no webhook to run or fail:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: {name: no-latest}
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: [CREATE, UPDATE]
        resources: [pods]
  validations:
    - expression: "object.spec.containers.all(c, !c.image.endsWith(':latest'))"
      message: "Images must not use the :latest tag"
```

> [!IMPORTANT]
> **A webhook is a availability dependency.** With `failurePolicy: Fail`, if your Kyverno/OPA pods are down, **nothing can be created in the cluster** — including the pods that would restore Kyverno. This has caused real outages.
>
> Mitigate: run the webhook with 3+ replicas and a PDB, exclude `kube-system` from the match, set a short `timeoutSeconds`, and prefer native `ValidatingAdmissionPolicy` for simple rules since it has no runtime dependency at all.

---

## Layer 4 — Workload

Lesson 31 in full: `runAsNonRoot`, non-root UID, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `readOnlyRootFilesystem: true`, `seccompProfile: RuntimeDefault`, and Pod Security Admission at `restricted`.

Plus: `automountServiceAccountToken: false` (Lesson [29](../03-advanced/29-serviceaccounts.md)) and a dedicated ServiceAccount per workload.

---

## Layer 5 — Network

Lesson 30 in full: default-deny, explicit allows, DNS allowed, and `169.254.169.254` blocked.

**Service mesh mTLS** if you need identity-based authorisation between services:

```yaml
# Istio: require mTLS cluster-wide
apiVersion: security.istio.io/v1beta1
kind: PeerAuthentication
metadata: {name: default, namespace: istio-system}
spec:
  mtls: {mode: STRICT}
---
# and authorise by identity, not IP
apiVersion: security.istio.io/v1beta1
kind: AuthorizationPolicy
metadata: {name: checkout, namespace: prod}
spec:
  selector: {matchLabels: {app: checkout}}
  rules:
    - from:
        - source:
            principals: ["cluster.local/ns/prod/sa/api-gateway"]
      to:
        - operation:
            methods: [GET, POST]
            paths: ["/checkout/*"]
```

> [!NOTE]
> A service mesh is a significant operational commitment — sidecars everywhere (or an ambient data plane), extra latency, and a lot of new failure modes. Adopt it when you need **identity-based authorisation, mTLS everywhere, or fine-grained traffic control** — not because it is fashionable. NetworkPolicies cover most segmentation needs at a fraction of the cost.

---

## Layer 6 — Audit

```yaml
# audit-policy.yaml
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages: [RequestReceived]
rules:
  # log secret access at metadata level (never the contents)
  - level: Metadata
    resources:
      - group: ""
        resources: [secrets, configmaps]

  # log all changes with full detail
  - level: RequestResponse
    verbs: [create, update, patch, delete]
    resources:
      - group: ""
      - group: apps
      - group: rbac.authorization.k8s.io

  # exec and port-forward are high-signal
  - level: RequestResponse
    resources:
      - group: ""
        resources: [pods/exec, pods/portforward, pods/attach]

  # drop the noise
  - level: None
    users: [system:kube-proxy]
    verbs: [watch]
  - level: None
    resources:
      - group: ""
        resources: [events, endpoints, leases]
```

**Alerts worth having:**

| Event | Why |
|---|---|
| `pods/exec` in production | Someone got a shell in a production container |
| Secret `get`/`list` by an unexpected identity | Possible credential theft |
| ClusterRoleBinding created | Privilege escalation |
| A privileged pod created | Node compromise attempt |
| `system:anonymous` doing anything | Misconfigured auth |
| Repeated 403s from one identity | Enumeration |

---

## Layer 7 — Runtime detection

Everything above is preventive. Runtime detection catches what got through.

**Falco** watches syscalls via eBPF:

```yaml
- rule: Shell spawned in a container
  desc: A shell was executed inside a running container
  condition: >
    spawned_process and container
    and shell_procs
    and not user_expected_terminal_shell_in_container_conditions
  output: >
    Shell in container (user=%user.name container=%container.name
    image=%container.image.repository cmd=%proc.cmdline)
  priority: WARNING

- rule: Write below /etc
  desc: An attempt to modify system configuration
  condition: >
    open_write and container and fd.name startswith /etc
    and not proc.name in (known_etc_writers)
  output: "Write to /etc (file=%fd.name container=%container.name)"
  priority: ERROR

- rule: Contact cloud metadata service
  desc: A pod tried to reach the instance metadata endpoint
  condition: >
    outbound and fd.sip="169.254.169.254" and container
  output: "Metadata endpoint contacted (container=%container.name)"
  priority: WARNING
```

That last rule is a genuinely high-value detection: legitimate applications almost never contact the metadata endpoint directly, and attackers reach for it immediately to steal node credentials.

---

## The audit checklist

Run this against a real cluster.

**Cluster**
- [ ] API server endpoint restricted by CIDR
- [ ] etcd encrypted at rest with KMS
- [ ] Audit logging enabled and shipped off-cluster
- [ ] No unnecessary `system:masters` bindings
- [ ] No wildcard ClusterRoles outside `system:`
- [ ] IMDSv2 required, hop limit 1
- [ ] Kubernetes version supported and patched

**Supply chain**
- [ ] Images scanned in CI, build fails on fixable HIGH/CRITICAL
- [ ] Running images re-scanned continuously
- [ ] Images signed, and signatures verified at admission
- [ ] SBOM generated and stored
- [ ] Base images pinned by digest, rebuilt regularly
- [ ] No `:latest` anywhere

**Admission**
- [ ] Pod Security Admission at `baseline` minimum, `restricted` where possible
- [ ] A policy engine enforcing organisational rules
- [ ] Webhook has 3+ replicas and a PDB
- [ ] Policies tested in `Audit` mode before `Enforce`

**Workload**
- [ ] `runAsNonRoot` everywhere
- [ ] `allowPrivilegeEscalation: false`
- [ ] `capabilities.drop: ["ALL"]`
- [ ] `readOnlyRootFilesystem: true`
- [ ] `seccompProfile: RuntimeDefault`
- [ ] No `privileged`, `hostNetwork`, `hostPID`, `hostPath` outside `kube-system`
- [ ] `automountServiceAccountToken: false` by default
- [ ] A dedicated ServiceAccount per workload

**Network**
- [ ] CNI supports NetworkPolicy — **verified with a test**
- [ ] Default-deny in every production namespace
- [ ] DNS explicitly allowed
- [ ] `169.254.169.254` blocked in egress

**Secrets**
- [ ] No secrets in Git
- [ ] External secret store, or Sealed Secrets/SOPS
- [ ] Secrets mounted as files, not env vars
- [ ] `get secrets` RBAC scoped by `resourceNames`
- [ ] Rotation tested

**Runtime**
- [ ] Falco or equivalent deployed
- [ ] Alerts routed to a real destination someone reads
- [ ] Incident response runbook exists

---

## Try it yourself

**1. Scan for real.**
```bash
docker run --rm aquasec/trivy:latest image \
  --severity HIGH,CRITICAL --ignore-unfixed nginx:1.20 | head -40

echo "--- and a modern one for comparison ---"
docker run --rm aquasec/trivy:latest image \
  --severity HIGH,CRITICAL --ignore-unfixed nginx:1.27-alpine | head -20
```
The difference between an old image and a current minimal one is usually dramatic. **That gap is your patching backlog.**

**2. Install Kyverno and enforce a real policy.**
```bash
helm repo add kyverno https://kyverno.github.io/kyverno
helm repo update
helm install kyverno kyverno/kyverno -n kyverno --create-namespace --wait

cat <<'EOF' | kubectl apply -f -
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata: {name: no-latest-tag}
spec:
  validationFailureAction: Enforce
  background: false
  rules:
    - name: check-tag
      match:
        any:
          - resources: {kinds: [Pod]}
      exclude:
        any:
          - resources: {namespaces: [kube-system, kyverno]}
      validate:
        message: "Using ':latest' is not allowed. Use an explicit tag."
        pattern:
          spec:
            containers:
              - image: "!*:latest"
EOF

sleep 10
kubectl run bad --image=nginx:latest
```
Expected:
```
Error from server: admission webhook "validate.kyverno.svc-fail" denied the request:
  resource Pod/default/bad was blocked due to the following policies
  no-latest-tag:
    check-tag: 'validation error: Using '':latest'' is not allowed. Use an explicit tag.'
```
```bash
kubectl run good --image=nginx:1.27       # allowed
kubectl delete pod good
```

**3. Add mutation so the secure path is the default.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata: {name: add-security-defaults}
spec:
  rules:
    - name: default-securitycontext
      match:
        any:
          - resources: {kinds: [Pod]}
      exclude:
        any:
          - resources: {namespaces: [kube-system, kyverno]}
      mutate:
        patchStrategicMerge:
          spec:
            containers:
              - (name): "*"
                securityContext:
                  +(allowPrivilegeEscalation): false
                  +(capabilities):
                    drop: ["ALL"]
EOF

sleep 8
kubectl run mutated --image=nginx:1.27
sleep 5
kubectl get pod mutated -o jsonpath='{.spec.containers[0].securityContext}{"\n"}'
```
Expected: `{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}` — **applied automatically, with no change to the manifest the user wrote.**

**4. Audit your cluster's RBAC.**
```bash
kubectl get clusterrolebindings -o json | python3 -c "
import json,sys
for b in json.load(sys.stdin)['items']:
    if b['roleRef']['name'] in ('cluster-admin',):
        subs = ', '.join(f\"{s['kind']}/{s.get('name')}\" for s in b.get('subjects') or [])
        print(f\"cluster-admin -> {b['metadata']['name']}: {subs}\")
"
```

**5. Find privileged and host-sharing pods.**
```bash
kubectl get pods -A -o json | python3 -c "
import json,sys
for p in json.load(sys.stdin)['items']:
    ns, name = p['metadata']['namespace'], p['metadata']['name']
    s = p['spec']
    flags = []
    if s.get('hostNetwork'): flags.append('hostNetwork')
    if s.get('hostPID'):     flags.append('hostPID')
    if any(v.get('hostPath') for v in (s.get('volumes') or [])): flags.append('hostPath')
    for c in s['containers']:
        if (c.get('securityContext') or {}).get('privileged'): flags.append('privileged')
    if flags: print(f'{ns}/{name}: {sorted(set(flags))}')
"
```
Anything outside `kube-system` deserves a justification.

**6. Clean up.**
```bash
kubectl delete pod mutated bad --ignore-not-found
kubectl delete clusterpolicy no-latest-tag add-security-defaults
# helm uninstall kyverno -n kyverno
```

---

## Recap

| Layer | Key controls |
|---|---|
| Cluster | Restricted API endpoint, etcd KMS encryption, audit logs, least-privilege RBAC, IMDSv2 |
| Supply chain | Scan in CI + continuously, sign and **verify**, SBOM, minimal pinned base images |
| Admission | Kyverno/OPA/VAP; mutate defaults, then validate; webhook needs its own HA |
| Workload | Non-root, no escalation, drop ALL, read-only rootfs, seccomp, PSA `restricted` |
| Network | Default-deny, DNS allowed, metadata endpoint blocked, mTLS if needed |
| Audit | Log secret access, mutations, exec; alert on the high-signal events |
| Runtime | Falco/Tetragon; alert on shells, `/etc` writes, metadata access |

---

## Check yourself

1. Why is a validating webhook an availability risk?
2. Why combine mutation with validation?
3. Why is `--ignore-unfixed` important in a CI scan gate?
4. What is the single highest-value runtime detection rule?

<details>
<summary><strong>Answers</strong></summary>

1. With `failurePolicy: Fail`, every create and update is routed through the webhook — so if the webhook pods are unavailable, **nothing can be created**, including the pods that would restore the webhook itself. Mitigate with 3+ replicas, a PDB, a short timeout, excluding `kube-system` from the match, and preferring the built-in `ValidatingAdmissionPolicy` (CEL) for simple rules, which has no runtime dependency.
2. Validation alone forces every team to rewrite their manifests before they can deploy anything, which generates resistance and exception requests. Mutation adds the safe defaults automatically so the secure configuration is what you get by *not* thinking about it; validation then catches the remaining cases that genuinely need attention.
3. Blocking on vulnerabilities with **no available fix** means developers cannot ship no matter what they do — so the gate gets disabled, and you lose the protection for fixable issues too. Block on what is actionable; track unfixed CVEs separately with owners and expiry dates.
4. **Detecting contact with the cloud metadata endpoint (`169.254.169.254`).** Legitimate applications essentially never call it directly (SDKs use IRSA/Workload Identity paths), while attackers reach for it immediately to steal the node's IAM credentials and escape the cluster into the cloud account. Very low false-positive rate, very high signal. Runner-up: a shell spawning inside a production container.

</details>

---

[← Previous: Multi-Environment](44-multi-env.md) · [All Lessons](../../index.md) · [Next: Real-World Architecture →](46-architecture-real.md)
