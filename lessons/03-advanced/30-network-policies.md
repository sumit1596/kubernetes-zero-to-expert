# Lesson 30 — Network Policies

[← Previous: ServiceAccounts](29-serviceaccounts.md) · [All Lessons](../../index.md) · [Next: Pod Security →](31-pod-security.md)

---

> **In one sentence:** By default every pod in your cluster can talk to every other pod, in every namespace — a NetworkPolicy is how you stop that.

**What you will learn**

- The flat-network default and why it is dangerous
- Ingress and egress rules, and the three selector types
- The default-deny pattern
- Why your policy might do nothing at all

---

## The default is wide open

```bash
# a pod in "dev" reaching a service in "prod" — works out of the box
kubectl -n dev run probe --rm -it --image=nicolaka/netshoot --restart=Never -- \
  curl -s -m 3 http://payments.prod
```

Kubernetes' networking model requires that **every pod can reach every other pod without NAT**. Namespaces scope names, not traffic (Lesson [12](../01-beginner/12-namespaces.md)).

**Why this matters:** one compromised pod — an outdated dependency, an SSRF, a leaked container — can reach your database, your internal admin panel, and your secrets service. There is no lateral-movement barrier at all.

> [!IMPORTANT]
> **NetworkPolicies are your only in-cluster firewall.** They are opt-in, and most clusters never turn them on. This is one of the largest gaps between "it works" and "it is production-ready."

---

## Your CNI must support them

> [!CAUTION]
> **A NetworkPolicy with an unsupported CNI is silently ignored.** The object is accepted, `kubectl get netpol` shows it, and no traffic is blocked. There is no error, no warning, no event. You believe you are protected and you are not.

| CNI | NetworkPolicy support |
|---|---|
| Calico | ✅ Full, plus rich extensions |
| Cilium | ✅ Full, plus L7 policies via eBPF |
| Weave Net | ✅ |
| Antrea | ✅ |
| **AWS VPC CNI (alone)** | ❌ — needs `enableNetworkPolicy` (v1.14+) or Calico alongside |
| Flannel | ❌ |
| kindnet (kind default) | ❌ |

**Verify before you trust it:**
```bash
kubectl get pods -n kube-system | grep -Ei 'calico|cilium|antrea|weave'
kubectl -n kube-system get ds aws-node -o yaml | grep -i networkpolicy
```
Then *actually test* with a deny-all policy and a curl, as in the lab below.

---

## The manifest

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: checkout-policy
  namespace: prod
spec:
  # 1. WHICH PODS this policy applies to
  podSelector:
    matchLabels:
      app: checkout

  # 2. WHICH DIRECTIONS it governs
  policyTypes:
    - Ingress
    - Egress

  # 3. Allowed INBOUND traffic
  ingress:
    - from:
        - podSelector:                       # pods in THIS namespace
            matchLabels:
              app: api-gateway
        - namespaceSelector:                 # any pod in a matching namespace
            matchLabels:
              kubernetes.io/metadata.name: ingress-nginx
        - ipBlock:                           # CIDR ranges
            cidr: 10.0.0.0/16
            except: [10.0.5.0/24]
      ports:
        - protocol: TCP
          port: 8000

  # 4. Allowed OUTBOUND traffic
  egress:
    - to:
        - podSelector:
            matchLabels:
              app: postgres
      ports:
        - protocol: TCP
          port: 5432

    # DNS — you almost always need this (see below)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
```

### The rules of the rules

1. **`podSelector: {}`** (empty) selects **all pods** in the namespace.
2. **A pod with no policy** allows all traffic. **A pod with any policy** allows only what its policies permit.
3. Policies are **additive** — the union of all matching policies applies. There is no deny.
4. `policyTypes` decides which directions are governed. Listing `Egress` with no `egress:` rules means **deny all egress**.
5. Traffic is evaluated **statefully** — an allowed inbound connection's replies are allowed back automatically. You do not write return rules.

### The selector trap

```yaml
# TWO separate sources — namespace A (any pod) OR any namespace (pods labelled x)
from:
  - namespaceSelector: {matchLabels: {env: prod}}
  - podSelector: {matchLabels: {app: api}}

# ONE source — pods labelled x, IN namespaces labelled prod
from:
  - namespaceSelector: {matchLabels: {env: prod}}
    podSelector: {matchLabels: {app: api}}
```

> [!WARNING]
> **The difference is one dash.** With the dash, the two are separate list items and are **OR**ed — dramatically more permissive than intended. Without it, they are one item and are **AND**ed. This is the most common NetworkPolicy bug, and it fails open.

---

## The default-deny pattern

Start by denying everything, then allow what is needed. This is the only approach that scales.

**Step 1 — deny all ingress in a namespace:**
```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
  namespace: prod
spec:
  podSelector: {}          # every pod
  policyTypes: [Ingress]   # no ingress rules = deny all inbound
```

**Step 2 — allow DNS for everyone (do this immediately):**
```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
  namespace: prod
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
```

> [!CAUTION]
> **Forgetting DNS is the number one way to break a cluster with NetworkPolicies.** Apply a default-deny-egress policy without allowing UDP/53 to CoreDNS and *every* name lookup fails. Your apps will not report "network policy blocked me" — they report `Name or service not known`, connection timeouts, and probe failures, and you will spend an hour looking at the wrong thing.
>
> Allow DNS in the same commit as the deny rule. Always.

**Step 3 — allow what each app needs:**
```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: checkout-allow
  namespace: prod
spec:
  podSelector: {matchLabels: {app: checkout}}
  policyTypes: [Ingress, Egress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: ingress-nginx}
      ports: [{protocol: TCP, port: 8000}]
  egress:
    - to: [{podSelector: {matchLabels: {app: postgres}}}]
      ports: [{protocol: TCP, port: 5432}]
```

---

## Useful patterns

**Total lockdown** (deny both directions):
```yaml
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
```

**Allow everything from within the namespace:**
```yaml
spec:
  podSelector: {}
  policyTypes: [Ingress]
  ingress:
    - from: [{podSelector: {}}]
```

**Egress to the internet but not to the cluster** (important for SSRF defence):
```yaml
spec:
  podSelector: {matchLabels: {app: fetcher}}
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              - 10.0.0.0/8          # the VPC
              - 172.16.0.0/12
              - 192.168.0.0/16
              - 169.254.169.254/32  # the cloud metadata endpoint
```

> [!IMPORTANT]
> **Blocking `169.254.169.254` is important.** That is the cloud instance metadata service. Without IMDSv2 enforced (and even with it, in some configurations), a pod that can reach it may retrieve the **node's** IAM credentials — bypassing all your careful IRSA work from Lesson 29. Block it at the network layer *and* enforce IMDSv2 with `HttpPutResponseHopLimit: 1`.

**Allow monitoring to scrape everything:**
```yaml
spec:
  podSelector: {}
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: monitoring}
      ports: [{protocol: TCP, port: 9090}]
```

---

## What NetworkPolicies cannot do

| Limitation | Workaround |
|---|---|
| No L7 rules (paths, methods, headers) | Cilium `CiliumNetworkPolicy`, or a service mesh |
| No FQDN matching (`api.stripe.com`) | Cilium/Calico FQDN policies, or an egress proxy |
| No logging of denied traffic | Calico/Cilium provide flow logs |
| No priority or ordering | Additive only |
| **No deny rules** | Deny by default, then allow |
| Selects pods only, not ServiceAccounts | Cilium supports identity-based policy |

Cilium's L7 extension, for comparison:
```yaml
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
spec:
  endpointSelector: {matchLabels: {app: checkout}}
  egress:
    - toFQDNs:
        - matchName: api.stripe.com     # by DNS name
      toPorts:
        - ports: [{port: "443", protocol: TCP}]
    - toEndpoints: [{matchLabels: {app: users}}]
      toPorts:
        - ports: [{port: "8080", protocol: TCP}]
          rules:
            http:
              - method: GET             # GET /users/* only
                path: "/users/.*"
```

---

## Debugging

```bash
kubectl get netpol -A
kubectl describe netpol checkout-policy -n prod

# which policies select this pod?
kubectl get netpol -n prod -o json | python3 -c "
import json,sys
for p in json.load(sys.stdin)['items']:
    print(p['metadata']['name'], '->', p['spec'].get('podSelector'), p['spec'].get('policyTypes'))
"

# test connectivity
kubectl -n prod run probe --rm -it --image=nicolaka/netshoot --restart=Never -- \
  sh -c "nslookup checkout; curl -sv -m 3 http://checkout:8000"
```

| Symptom | Cause |
|---|---|
| Policy has no effect | **CNI does not enforce NetworkPolicy** — check first |
| Everything broke after applying deny-all | DNS not allowed |
| Ingress controller cannot reach pods | No rule allowing the ingress-nginx namespace |
| Probes failing | The kubelet probes from the **node IP** — allow it, or the pod's own node CIDR |
| Cross-namespace broken | `namespaceSelector` needs the namespace to carry that label |
| Policy more permissive than intended | The missing-dash OR/AND trap |
| Connection hangs rather than refuses | Correct — policies drop packets silently |

> [!TIP]
> **Namespace labels are not automatic.** `namespaceSelector: {matchLabels: {env: prod}}` requires that the namespace object actually has `env: prod`. Kubernetes 1.21+ automatically adds `kubernetes.io/metadata.name: <name>` to every namespace — use that when you just want "namespace X" and do not want to manage extra labels.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| CNI does not support policies | Silently no protection |
| Forgetting DNS | Everything breaks in confusing ways |
| The missing dash | OR instead of AND — far too permissive |
| Forgetting the ingress controller | Public traffic blocked |
| Forgetting kubelet probe traffic | Pods never become Ready |
| No default-deny | Allow-lists are meaningless without it |
| Not blocking the metadata endpoint | Node IAM credentials are reachable |
| Rolling out cluster-wide without testing | Cluster-wide outage |

---

## Try it yourself

> [!NOTE]
> On kind, the default CNI does **not** enforce NetworkPolicies. Create your cluster with `disableDefaultCNI: true` and install Calico, or run this lab on a cluster with Calico/Cilium. The lab includes a check so you find out immediately.

**1. Set up two apps.**
```bash
kubectl create namespace netpol-demo
kubectl -n netpol-demo create deployment web --image=nginxdemos/hello:plain-text
kubectl -n netpol-demo expose deployment web --port=80
kubectl -n netpol-demo run client --image=nicolaka/netshoot --restart=Never -- sleep 3600
sleep 12

kubectl -n netpol-demo exec client -- curl -s -m 3 -o /dev/null -w "before policy: %{http_code}\n" http://web
```
Expected: `before policy: 200`.

**2. Deny all ingress and verify enforcement.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: default-deny-ingress, namespace: netpol-demo}
spec:
  podSelector: {}
  policyTypes: [Ingress]
EOF

sleep 5
kubectl -n netpol-demo exec client -- curl -s -m 3 -o /dev/null -w "after deny: %{http_code}\n" http://web || echo "after deny: BLOCKED (correct)"
```
Expected: a timeout / `BLOCKED`. **If you still get 200, your CNI does not enforce NetworkPolicies** — stop and fix that before trusting any policy.

**3. Allow only the labelled client.**
```bash
kubectl -n netpol-demo label pod client role=allowed

cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: allow-client, namespace: netpol-demo}
spec:
  podSelector: {matchLabels: {app: web}}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: {matchLabels: {role: allowed}}
      ports: [{protocol: TCP, port: 80}]
EOF

sleep 5
kubectl -n netpol-demo exec client -- curl -s -m 3 -o /dev/null -w "allowed client: %{http_code}\n" http://web
```
Expected: `200`.

**4. Prove an unlabelled pod is still blocked.**
```bash
kubectl -n netpol-demo run intruder --rm -it --image=nicolaka/netshoot --restart=Never -- \
  curl -s -m 3 -o /dev/null -w "intruder: %{http_code}\n" http://web || echo "intruder: BLOCKED (correct)"
```
Expected: blocked. **Same namespace, same service, different label — that is micro-segmentation.**

**5. Demonstrate the DNS trap.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: deny-egress, namespace: netpol-demo}
spec:
  podSelector: {matchLabels: {run: client}}
  policyTypes: [Egress]
EOF

sleep 5
kubectl -n netpol-demo exec client -- nslookup web 2>&1 | tail -3
```
Expected: DNS resolution fails. **This is what "everything is broken" looks like** — no mention of network policies anywhere in the error. Now fix it:

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: allow-dns, namespace: netpol-demo}
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: kube-system}}
          podSelector: {matchLabels: {k8s-app: kube-dns}}
      ports: [{protocol: UDP, port: 53}, {protocol: TCP, port: 53}]
EOF

sleep 5
kubectl -n netpol-demo exec client -- nslookup web 2>&1 | tail -3
```
DNS works again.

**6. Clean up.**
```bash
kubectl delete namespace netpol-demo
```

---

## Recap

| Concept | One line |
|---|---|
| Default | Every pod can reach every pod, in every namespace |
| CNI support | Required — otherwise policies are silently ignored |
| `podSelector: {}` | All pods in the namespace |
| No policy selects a pod | All traffic allowed |
| Any policy selects a pod | Only listed traffic allowed |
| Policies are additive | No deny rules — deny by default instead |
| Stateful | Return traffic is automatic |
| Missing dash | Turns AND into OR — the classic fail-open bug |
| DNS | Allow UDP/TCP 53 to CoreDNS, always |
| Metadata endpoint | Block `169.254.169.254` to protect node IAM credentials |
| L7 / FQDN | Needs Cilium, Calico extensions, or a service mesh |

---

## Check yourself

1. You apply a deny-all policy and nothing is blocked. Why?
2. Everything breaks after a default-deny-egress. What did you forget?
3. What is the difference between one `from` entry with two selectors and two `from` entries?
4. Why can NetworkPolicies not block a specific URL path?

<details>
<summary><strong>Answers</strong></summary>

1. Your **CNI does not implement NetworkPolicy** — Flannel, kindnet, or the AWS VPC CNI without its network policy agent enabled. The API server happily stores the object; nothing enforces it, and there is no warning. Install Calico or Cilium, then re-test with an actual curl.
2. **DNS.** A default-deny-egress blocks UDP/53 to CoreDNS, so every hostname lookup fails. Applications report `Name or service not known` or connection timeouts, with no hint that a network policy is responsible. Always ship the DNS allow rule in the same change as the deny rule.
3. **Two entries** (each with its own dash) are **OR**ed — traffic matching *either* is allowed. **One entry** containing both selectors is **AND**ed — only pods matching the pod selector *within* namespaces matching the namespace selector. The two-entry form is much more permissive, and the difference is a single dash.
4. NetworkPolicies operate at **L3/L4** — IP addresses, protocols and ports. HTTP paths, methods and headers are L7, which requires inspecting the request body. Use Cilium's `CiliumNetworkPolicy` (eBPF-based L7 filtering) or a service mesh such as Istio or Linkerd.

</details>

---

[← Previous: ServiceAccounts](29-serviceaccounts.md) · [All Lessons](../../index.md) · [Next: Pod Security →](31-pod-security.md)
