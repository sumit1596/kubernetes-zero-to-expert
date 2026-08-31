# Lesson 31 — Pod Security: securityContext & Admission

[← Previous: Network Policies](30-network-policies.md) · [All Lessons](../../index.md) · [Next: Helm →](32-helm.md)

---

> **In one sentence:** By default your containers run as root with more Linux capabilities than they need — `securityContext` takes those away, and Pod Security Admission makes sure nobody forgets.

**What you will learn**

- Every `securityContext` field and what it actually does
- Why running as root inside a container matters
- Pod Security Standards: privileged, baseline, restricted
- The exact hardening the reference platform applies

---

## The default is root

```bash
kubectl run demo --image=nginx --restart=Never
kubectl exec demo -- id
```
```
uid=0(root) gid=0(root) groups=0(root)
```

**Your container is running as root.** Not "root inside a sandbox that does not matter" — root, with a set of Linux capabilities, on a shared kernel.

Why that is a problem:

1. **Container escapes are real.** Kernel vulnerabilities (`Dirty COW`, `runC` CVE-2019-5736, `CVE-2022-0492`) have allowed root-in-container to become root-on-node. Not running as root breaks that chain.
2. **`hostPath` mounts inherit your UID.** Root in the container writes as root on the node's filesystem.
3. **Defence in depth.** A code-execution bug in your app becomes far less useful if the process cannot write to its own binary, cannot install packages, and holds no capabilities.

---

## securityContext — pod level

Applies to every container in the pod.

```yaml
spec:
  securityContext:
    runAsNonRoot: true          # REFUSE to start if the image's user is root
    runAsUser: 1001             # the UID to run as
    runAsGroup: 1001            # the primary GID
    fsGroup: 1001               # group ownership applied to mounted volumes
    fsGroupChangePolicy: OnRootMismatch    # skip chown if already correct
    supplementalGroups: [2000]
    seccompProfile:
      type: RuntimeDefault      # block ~44 dangerous syscalls
    sysctls:
      - name: net.core.somaxconn
        value: "1024"
```

| Field | Effect |
|---|---|
| `runAsNonRoot: true` | The kubelet **refuses to start** the container if it would run as UID 0 |
| `runAsUser` / `runAsGroup` | The UID/GID for the process |
| `fsGroup` | Volumes are `chown`ed to this GID, so a non-root user can write |
| `seccompProfile: RuntimeDefault` | Applies the runtime's syscall filter |

> [!TIP]
> **`fsGroup` is the fix for "permission denied" on a volume when running as non-root.** The volume is created owned by root; `fsGroup` makes the kubelet chown it to your group so the process can write. Add `fsGroupChangePolicy: OnRootMismatch` — on a large volume, chowning millions of files at every pod start adds minutes to startup.

---

## securityContext — container level

Overrides the pod level and adds container-only fields.

```yaml
containers:
  - name: app
    securityContext:
      allowPrivilegeEscalation: false   # cannot gain more privileges via setuid
      readOnlyRootFilesystem: true      # the container's own filesystem is immutable
      privileged: false                 # never true unless you truly must
      runAsNonRoot: true
      runAsUser: 1001
      capabilities:
        drop: ["ALL"]                   # drop every Linux capability
        add: ["NET_BIND_SERVICE"]       # add back only what you need
```

### Linux capabilities

Root's power is divided into ~40 discrete capabilities. Docker grants 14 by default; almost every application needs **none**.

| Capability | Allows |
|---|---|
| `NET_BIND_SERVICE` | Bind to ports below 1024 |
| `CHOWN` | Change file ownership |
| `SETUID` / `SETGID` | Change process UID/GID |
| `NET_RAW` | Raw sockets — **enables ARP spoofing**; drop this |
| `SYS_ADMIN` | Effectively root. Never add it. |
| `SYS_PTRACE` | Debug other processes |

> [!IMPORTANT]
> **`drop: ["ALL"]` then add back what you need** is the correct pattern. Most web applications need nothing at all — they listen on port 8000, not 80. If you find yourself needing `NET_BIND_SERVICE`, consider changing the app's port instead; a Service can map 80 → 8000 for free (Lesson [11](../01-beginner/11-services.md)).
>
> Dropping `NET_RAW` alone is worth it: it prevents a compromised pod from ARP-spoofing its neighbours on the pod network.

### `allowPrivilegeEscalation: false`

Sets the kernel's `no_new_privs` bit. The process can never gain privileges through a setuid binary, even if one exists in the image. This costs you nothing for a normal application and closes an entire escalation class. **Set it always.**

### `readOnlyRootFilesystem: true`

The container's filesystem becomes immutable. An attacker cannot drop a webshell, modify your binary, or install tools.

Your app will need writable paths mounted explicitly:

```yaml
securityContext:
  readOnlyRootFilesystem: true
volumeMounts:
  - {name: tmp,   mountPath: /tmp}
  - {name: cache, mountPath: /var/cache/app}
  - {name: run,   mountPath: /var/run}
volumes:
  - {name: tmp,   emptyDir: {}}
  - {name: cache, emptyDir: {}}
  - {name: run,   emptyDir: {}}
```

Find what your app writes:
```bash
kubectl logs <pod> | grep -i "read-only file system"
```

### The things that must be false

```yaml
privileged: false        # true = essentially root on the node
hostNetwork: false       # true = the pod uses the node's network namespace
hostPID: false           # true = the pod sees every process on the node
hostIPC: false
```

> [!CAUTION]
> **`privileged: true` is a full node compromise waiting to happen.** It grants all capabilities, disables seccomp and AppArmor, and gives access to all host devices. From a privileged container you can mount the host filesystem and add your SSH key to `/root/.ssh/authorized_keys`. There are exactly two legitimate uses: CNI/CSI node plugins, and node-level kernel tooling. Both belong in DaemonSets in `kube-system`, and both should be reviewed line by line.

---

## Pod Security Admission

`securityContext` is what *you* write. **PSA** is what *enforces* that everyone writes it.

Three levels:

| Level | Allows |
|---|---|
| `privileged` | Everything. No restrictions. |
| `baseline` | Blocks the obviously dangerous: privileged, hostPath, hostNetwork/PID/IPC, most capabilities, host ports |
| `restricted` | Baseline plus: must run as non-root, `allowPrivilegeEscalation: false`, drop ALL capabilities, seccomp `RuntimeDefault` |

Three modes:

| Mode | Effect |
|---|---|
| `enforce` | Reject non-compliant pods |
| `audit` | Allow, but record a violation in the audit log |
| `warn` | Allow, but return a warning to the user's terminal |

Applied as **namespace labels**:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: prod
  labels:
    pod-security.kubernetes.io/enforce: baseline
    pod-security.kubernetes.io/enforce-version: v1.30
    pod-security.kubernetes.io/audit: restricted
    pod-security.kubernetes.io/warn: restricted
```

```bash
kubectl label namespace prod \
  pod-security.kubernetes.io/enforce=baseline \
  pod-security.kubernetes.io/warn=restricted
```

> [!TIP]
> **The safe adoption path:** start with `warn: restricted` and `audit: restricted` but no `enforce`. Nothing breaks; developers see warnings on every apply; you collect a list of violations from the audit log. Fix the workloads. Then set `enforce: baseline`. Later, `enforce: restricted`.
>
> Going straight to `enforce: restricted` on an existing cluster will block deploys for teams who had no warning, and you will be asked to remove it.

A `restricted`-compliant pod:

```yaml
apiVersion: v1
kind: Pod
metadata: {name: hardened}
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 1001
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: app
      image: myrepo/app:2.3.1
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: ["ALL"]}
      volumeMounts: [{name: tmp, mountPath: /tmp}]
  volumes: [{name: tmp, emptyDir: {}}]
```

---

## The image must cooperate

`runAsNonRoot: true` with an image whose default user is root gives you:

```
Error: container has runAsNonRoot and image will run as root
```

Fix it in the Dockerfile (Lesson [2](../01-beginner/02-containers-docker.md)):
```dockerfile
RUN useradd --create-home --uid 1001 appuser
USER 1001
```

> [!WARNING]
> **Use a numeric UID in `USER`, not a name.** `runAsNonRoot` is validated by the kubelet *before* the container starts, and at that point it can only check a numeric UID — it cannot resolve `appuser` against the image's `/etc/passwd`. `USER appuser` may fail validation; `USER 1001` always works. Set both `USER 1001` in the image and `runAsUser: 1001` in the manifest.

Also make sure the files your app needs are readable by that UID:
```dockerfile
COPY --chown=1001:1001 . /app
```

---

## What the reference platform does

This is a live example worth studying, because it is exactly the change on this repository's current branch.

A service opts in with one flag in the service catalog:

```yaml
- service_name: ecommerce_k8s
  security_context: true        # ← that is the whole developer-facing API
```

Which expands to a **pod-level** context:

```json
{
  "runAsUser": 1001,
  "runAsGroup": 1001,
  "fsGroup": 1001,
  "runAsNonRoot": true,
  "seccompProfile": {"type": "RuntimeDefault"}
}
```

and a **container-level** context:

```json
{
  "allowPrivilegeEscalation": false,
  "runAsUser": 1001,
  "runAsGroup": 1001,
  "runAsNonRoot": true,
  "readOnlyRootFilesystem": false,
  "capabilities": {"drop": ["ALL"], "add": ["NET_BIND_SERVICE"]},
  "seccompProfile": {"type": "RuntimeDefault"}
}
```

**What is good here:**

- `runAsNonRoot` + a fixed non-root UID/GID — the highest-value control
- `drop: ["ALL"]` — no capabilities by default
- `seccompProfile: RuntimeDefault` at both levels
- `allowPrivilegeEscalation: false`
- `fsGroup` set so volumes remain writable — the practical detail people miss
- **Opt-in per service**, so ~279 services can migrate one at a time rather than in a big-bang change that breaks half of them

**Where it could go further:**

- `readOnlyRootFilesystem: false` is the pragmatic choice for a first pass (many apps write to `/tmp` or a framework cache), but it leaves the container's filesystem writable. The migration is mechanical: turn it on, read the "read-only file system" errors, mount an `emptyDir` at each path.
- `add: ["NET_BIND_SERVICE"]` is only needed for ports below 1024. Since these services listen on high ports and the Service maps 80 → app port, this could likely be dropped entirely.
- The flag defaults to `false` (`default_security_context: false`), so a service that never sets it stays unhardened. Pairing this with **PSA in `warn` mode** would make the gap visible on every deploy rather than silent.

> [!IMPORTANT]
> **The design lesson here is more valuable than the specific fields.** Making hardening a single boolean in a service catalog — rather than 15 lines of YAML each team must copy correctly — is what makes it actually get adopted across hundreds of services. Platform teams should expose *intent* (`security_context: true`), not *implementation*.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Running as root by default | Escapes become node compromise |
| `runAsNonRoot` with a root image | Container refuses to start |
| `USER appuser` instead of `USER 1001` | `runAsNonRoot` validation can fail |
| `readOnlyRootFilesystem` with no `/tmp` | App crashes on first write |
| Non-root without `fsGroup` | Permission denied on volumes |
| `privileged: true` "to make it work" | Full node compromise available |
| Keeping default capabilities | `NET_RAW` allows ARP spoofing |
| `enforce: restricted` with no warning period | Blocked deploys and angry teams |
| Hardening the pod but not the image | Mismatch at startup |

---

## Try it yourself

**1. See the default.**
```bash
kubectl run rooty --image=nginx --restart=Never
sleep 6
kubectl exec rooty -- id
kubectl exec rooty -- sh -c "grep Cap /proc/1/status"
kubectl exec rooty -- sh -c "touch /root/i-can-write-anywhere && echo 'wrote to /root'"
```
Root, with capabilities, and a fully writable filesystem.

**2. Harden it and watch each control bite.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: hardened}
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 101              # nginx's own uid in the nginx image
    runAsGroup: 101
    fsGroup: 101
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: app
      image: nginxinc/nginx-unprivileged:1.25
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: ["ALL"]}
      volumeMounts:
        - {name: tmp,   mountPath: /tmp}
        - {name: cache, mountPath: /var/cache/nginx}
        - {name: run,   mountPath: /var/run}
  volumes:
    - {name: tmp,   emptyDir: {}}
    - {name: cache, emptyDir: {}}
    - {name: run,   emptyDir: {}}
EOF

sleep 10
kubectl get pod hardened
kubectl exec hardened -- id
kubectl exec hardened -- sh -c "grep CapEff /proc/1/status"
kubectl exec hardened -- sh -c "touch /etc/nope" 2>&1 | tail -1
kubectl exec hardened -- sh -c "touch /tmp/yes && echo '/tmp is writable'"
```
Expected: uid 101, `CapEff: 0000000000000000` (**zero capabilities**), `/etc` read-only, `/tmp` writable.

**3. Prove `runAsNonRoot` blocks a root image.**
```bash
kubectl run blocked --image=nginx --restart=Never \
  --overrides='{"spec":{"securityContext":{"runAsNonRoot":true}}}'
sleep 8
kubectl get pod blocked
kubectl describe pod blocked | grep -i "Error\|Message" | head -3
```
Expected: `CreateContainerConfigError` — `container has runAsNonRoot and image will run as root`. **The kubelet refused to start it.**

**4. Turn on Pod Security Admission and watch it reject.**
```bash
kubectl create namespace psa-demo
kubectl label namespace psa-demo \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/warn=restricted

kubectl -n psa-demo run bad --image=nginx --restart=Never
```
Expected — and notice how specific it is:
```
Error from server (Forbidden): pods "bad" is forbidden: violates PodSecurity "restricted:latest":
  allowPrivilegeEscalation != false (container "bad" must set ...),
  unrestricted capabilities (container "bad" must set securityContext.capabilities.drop=["ALL"]),
  runAsNonRoot != true, seccompProfile (pod or container must set ... "RuntimeDefault" or "Localhost")
```
It tells you exactly what to fix.

```bash
# now the compliant version
kubectl -n psa-demo apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: {name: good}
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 101
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: app
      image: nginxinc/nginx-unprivileged:1.25
      securityContext:
        allowPrivilegeEscalation: false
        capabilities: {drop: ["ALL"]}
EOF
kubectl -n psa-demo get pod good
```
Accepted.

**5. Try `warn` mode — the adoption-friendly setting.**
```bash
kubectl create namespace psa-warn
kubectl label namespace psa-warn pod-security.kubernetes.io/warn=restricted
kubectl -n psa-warn run warned --image=nginx --restart=Never
```
Expected: a `Warning:` line listing every violation — **and the pod is created**. This is what you turn on first.

**6. Clean up.**
```bash
kubectl delete pod rooty hardened blocked --ignore-not-found
kubectl delete namespace psa-demo psa-warn
```

---

## Recap

| Setting | Why |
|---|---|
| `runAsNonRoot: true` | Highest-value single control |
| `runAsUser: 1001` | An explicit non-root UID |
| `fsGroup: 1001` | So the non-root user can write to volumes |
| `allowPrivilegeEscalation: false` | Blocks setuid escalation; free to set |
| `readOnlyRootFilesystem: true` | No webshells, no tampering; mount `emptyDir` for writes |
| `capabilities.drop: ["ALL"]` | Most apps need none |
| `seccompProfile: RuntimeDefault` | Blocks ~44 dangerous syscalls |
| `privileged: false` | Anything else is a node compromise |
| PSA `baseline` | Blocks the obviously dangerous |
| PSA `restricted` | The hardened target |
| Adoption order | `warn` → `audit` → `enforce: baseline` → `enforce: restricted` |

---

## Check yourself

1. Why does `runAsNonRoot: true` sometimes prevent a container from starting?
2. Your app crashes with `readOnlyRootFilesystem: true`. How do you fix it properly?
3. Why drop `NET_RAW` specifically?
4. What is the safe order for adopting Pod Security Admission?

<details>
<summary><strong>Answers</strong></summary>

1. Because the **image's default user is root**. The kubelet validates before starting and refuses: `container has runAsNonRoot and image will run as root`. Fix the image with `USER 1001` (numeric, so the kubelet can validate it without resolving `/etc/passwd`) and set a matching `runAsUser`.
2. Find every path the app writes to — `kubectl logs <pod> | grep -i "read-only file system"` — and mount an `emptyDir` at each one, typically `/tmp`, a framework cache directory, and `/var/run`. Do **not** solve it by turning the setting off; the explicit writable paths are the security benefit.
3. `NET_RAW` allows creating raw sockets, which lets a compromised pod craft arbitrary packets — ARP spoofing its neighbours on the pod network, intercepting traffic between other pods, and performing man-in-the-middle attacks. Virtually no application needs it, and Docker grants it by default.
4. **`warn` → `audit` → `enforce: baseline` → `enforce: restricted`.** Warnings and audit entries let you discover every violation without breaking anything, so teams can fix their workloads before enforcement begins. Jumping straight to `enforce: restricted` blocks deploys with no notice and gets the policy rolled back.

</details>

---

[← Previous: Network Policies](30-network-policies.md) · [All Lessons](../../index.md) · [Next: Helm →](32-helm.md)
