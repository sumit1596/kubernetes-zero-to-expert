# Lesson 14 — Ingress, HTTP Routing at the Edge

[← Previous: Labels & Selectors](../01-beginner/13-labels-selectors.md) · [All Lessons](../../index.md) · [Next: ConfigMaps →](15-configmaps.md)

---

> **In one sentence:** An Ingress is a set of HTTP routing rules — hostnames and paths mapped to Services — so one load balancer can serve hundreds of applications.

**What you will learn**

- Why Ingress exists (the LoadBalancer cost problem)
- Ingress resource vs Ingress controller
- Hosts, paths, `pathType`, TLS
- Annotations, rewrites, and the traps in each
- The Gateway API, Ingress's successor

> **Play with it:** [Interactive networking simulator →](../../interactive/networking.html)

---

## The problem: one load balancer per service does not scale

From Lesson 11: `type: LoadBalancer` gives a Service a real cloud load balancer.

With 20 public services that is **20 load balancers**, each around $20/month, each with its own IP, its own TLS certificate to manage, and its own DNS record. About $400/month before a single byte of traffic — and an operational mess.

**Ingress fixes this.** One load balancer, one IP, one certificate store, unlimited services:

```
                    Internet
                       │
                       ▼
          ┌────────────────────────┐
          │  ONE cloud load        │   $20/month total
          │  balancer              │
          └───────────┬────────────┘
                      ▼
          ┌────────────────────────┐
          │  Ingress Controller    │   nginx/traefik/envoy pods
          │  reads Ingress rules   │   in your cluster
          └───────────┬────────────┘
        ┌─────────────┼──────────────┐
        ▼             ▼              ▼
   shop.example   api.example   admin.example
   /              /checkout     /
        │             │              │
   svc: web      svc: checkout   svc: admin
```

Routing decisions are made by **hostname** and **URL path** — which is exactly what HTTP gives you for free.

---

## Two things called "Ingress"

This distinction confuses everyone. Be precise:

| | Ingress **resource** | Ingress **controller** |
|---|---|---|
| What | A YAML object: rules | A running program: pods |
| You write it | Yes | No — you install it |
| Does anything alone? | **No** | Yes, it does the work |
| Analogy | A signpost | The traffic officer reading the signpost |

> [!IMPORTANT]
> **Creating an Ingress resource in a cluster with no controller does absolutely nothing.** The object is stored, `kubectl get ingress` shows it, and no traffic ever flows. `ADDRESS` stays empty forever. This is the number one Ingress question on every forum.

Popular controllers:

| Controller | Notes |
|---|---|
| **ingress-nginx** | The most common. Huge annotation surface. Community-maintained. |
| **Traefik** | Auto TLS via Let's Encrypt, good dashboard, CRD-based config |
| **HAProxy** | Very high performance |
| **AWS Load Balancer Controller** | Provisions a real ALB per Ingress — cloud-native, no in-cluster proxy |
| **Envoy Gateway / Contour** | Gateway API native |

Install ingress-nginx on kind:

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=120s
```

---

## The Ingress resource, line by line

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: storefront
  namespace: prod
  annotations:
    # Annotations configure the CONTROLLER. Each controller has its own set.
    nginx.ingress.kubernetes.io/proxy-body-size: "20m"      # max upload
    nginx.ingress.kubernetes.io/proxy-read-timeout: "60"    # seconds
    cert-manager.io/cluster-issuer: letsencrypt-prod        # auto TLS
spec:
  ingressClassName: nginx        # WHICH controller handles this Ingress

  tls:
    - hosts:
        - shop.example.com
      secretName: shop-tls       # a Secret holding tls.crt and tls.key

  rules:
    - host: shop.example.com     # match on the HTTP Host header
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web        # Service name in THIS namespace
                port:
                  number: 80

    - host: api.example.com
      http:
        paths:
          - path: /checkout
            pathType: Prefix
            backend:
              service:
                name: checkout
                port:
                  number: 80
          - path: /search
            pathType: Prefix
            backend:
              service:
                name: search
                port:
                  number: 80
```

Check it:

```bash
kubectl get ingress storefront
```
```
NAME         CLASS   HOSTS                            ADDRESS       PORTS     AGE
storefront   nginx   shop.example.com,api.example.com 10.0.1.42     80, 443   30s
```

> [!WARNING]
> **`ADDRESS` empty after a few minutes** means the controller has not adopted this Ingress. Check, in order: is a controller installed and running? Does `ingressClassName` match an existing IngressClass (`kubectl get ingressclass`)? Is the controller watching this namespace?

---

## `pathType` — three values, real differences

| pathType | Matches | `/foo` matches |
|---|---|---|
| `Prefix` | Path segment prefix | `/foo`, `/foo/`, `/foo/bar` — **not** `/foobar` |
| `Exact` | The exact string | `/foo` only |
| `ImplementationSpecific` | Whatever the controller decides | Controller-defined — often regex |

> [!IMPORTANT]
> **`Prefix` matches whole path segments, not raw string prefixes.** `/foo` matches `/foo/bar` but **not** `/foobar`. This trips people up when they expect string-prefix behaviour. If you need regex, you need `ImplementationSpecific` plus a controller-specific annotation.

When multiple paths match, the **longest** wins:

```yaml
paths:
  - path: /api/v2/checkout    # this wins for /api/v2/checkout/submit
    pathType: Prefix
    backend: {service: {name: checkout-v2, port: {number: 80}}}
  - path: /api                # catches everything else under /api
    pathType: Prefix
    backend: {service: {name: api-gateway, port: {number: 80}}}
```

---

## Path rewriting — the classic trap

Your Service expects requests at `/`, but the Ingress exposes it at `/checkout`. Without a rewrite, your app receives `/checkout/submit` and returns 404.

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /checkout(/|$)(.*)     # capture groups
            pathType: ImplementationSpecific
            backend:
              service: {name: checkout, port: {number: 80}}
```

Reading the regex `(/|$)(.*)`:

| Group | Captures |
|---|---|
| `(/\|$)` | Group 1 — either a slash or end-of-string |
| `(.*)` | Group 2 — everything after |

With `rewrite-target: /$2`, group 2 becomes the new path:

| Incoming | Group 2 | Sent to the app |
|---|---|---|
| `/checkout` | `` (empty) | `/` |
| `/checkout/` | `` | `/` |
| `/checkout/submit` | `submit` | `/submit` |
| `/checkout/v1/pay?x=1` | `v1/pay` | `/v1/pay?x=1` |

The `(/|$)` part is what makes both `/checkout` and `/checkout/` work. Omit it and one of them 404s.

> [!TIP]
> This exact pattern is what the reference repo generates for **every one of its ~279 services**:
> ```yaml
> nginx.ingress.kubernetes.io/rewrite-target: /$2
> ...
> - path: /{{ service }}(/|$)(.*)
>   pathType: Prefix
>   backend:
>     service:
>       name: {{ service | replace('_','-') }}
>       port: {number: 80}
> ```
> One host (`api.example.com`), one path prefix per service, one rewrite rule. Adding a service to the platform means adding one entry to a YAML catalog — the Ingress rule is generated. That is what "platform engineering" means in practice (Lesson [46](../04-expert/46-architecture-real.md)).

> [!CAUTION]
> Mixing `rewrite-target` with `pathType: Prefix` is technically inconsistent — regex capture groups are an `ImplementationSpecific` feature. ingress-nginx tolerates it (which is why so much production YAML does exactly this), but other controllers will not. If you are writing new manifests, use `ImplementationSpecific` when you use regex.

---

## TLS

```yaml
spec:
  tls:
    - hosts:
        - shop.example.com
      secretName: shop-tls
```

The Secret must be `type: kubernetes.io/tls` with `tls.crt` and `tls.key`:

```bash
kubectl create secret tls shop-tls --cert=shop.crt --key=shop.key
```

In practice you never do that by hand — **cert-manager** issues and renews certificates automatically:

```yaml
metadata:
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  tls:
    - hosts: [shop.example.com]
      secretName: shop-tls       # cert-manager CREATES this Secret for you
```

cert-manager sees the annotation, requests a certificate from Let's Encrypt, completes the ACME challenge (usually by temporarily adding its own Ingress path), writes the Secret, and renews it ~30 days before expiry. Set it up once and TLS stops being a task.

Common TLS annotations:

```yaml
nginx.ingress.kubernetes.io/ssl-redirect: "true"        # 308 http -> https
nginx.ingress.kubernetes.io/force-ssl-redirect: "true"  # even without a tls block
nginx.ingress.kubernetes.io/backend-protocol: "HTTPS"   # re-encrypt to the pod
```

---

## Annotations you will actually use (ingress-nginx)

```yaml
annotations:
  # size and time limits
  nginx.ingress.kubernetes.io/proxy-body-size: "20m"      # default is only 1m!
  nginx.ingress.kubernetes.io/proxy-read-timeout: "300"
  nginx.ingress.kubernetes.io/proxy-buffer-size: "16k"    # for big response headers

  # rate limiting
  nginx.ingress.kubernetes.io/limit-rps: "100"
  nginx.ingress.kubernetes.io/limit-connections: "20"

  # CORS
  nginx.ingress.kubernetes.io/enable-cors: "true"
  nginx.ingress.kubernetes.io/cors-allow-origin: "https://shop.example.com"

  # sticky sessions (better than Service sessionAffinity — cookie-based)
  nginx.ingress.kubernetes.io/affinity: "cookie"
  nginx.ingress.kubernetes.io/session-cookie-name: "route"

  # canary: send 10% of traffic to this Ingress's backend
  nginx.ingress.kubernetes.io/canary: "true"
  nginx.ingress.kubernetes.io/canary-weight: "10"

  # allowlist
  nginx.ingress.kubernetes.io/whitelist-source-range: "10.0.0.0/8,192.168.0.0/16"
```

> [!TIP]
> **`proxy-body-size` defaults to 1 MB.** Every "file upload works locally but returns 413 in the cluster" bug is this annotation. The reference repo sets `20m` globally and raises it per service where needed (`25m` for the vendor-management service, `5m` for one admin UI) — a good pattern: a sane global default, overridden where justified.

> [!TIP]
> **The canary annotations give you weighted traffic splitting for free.** Create a second Ingress with the same host and path, point it at your new version, and set `canary-weight: 10`. Ten percent of traffic goes to the new version. Raise it gradually, and delete the canary Ingress to finish. No service mesh required (Lesson [24](./24-rollouts.md)).

---

## Internal vs external Ingress

Most platforms run **two** ingress controllers:

| | External | Internal |
|---|---|---|
| Load balancer | Internet-facing | VPC-internal only |
| IngressClass | `nginx` | `nginx-internal` |
| For | Customer traffic | Admin panels, dashboards, service-to-service over HTTP |

```yaml
spec:
  ingressClassName: nginx-internal      # routes via the internal LB only
  rules:
    - host: checkout.internal.example.com
```

The reference repo generates exactly this pair: a public `ingress-<service>` with host-and-path rules, and a separate `ingress-internal-<service>` with a simple `path: /` rule on an internal hostname. Internal callers get a clean root path; external callers get the prefixed, rewritten path. Same Service behind both.

---

## Debugging Ingress

**The checklist, in order:**

```bash
# 1. Is a controller running?
kubectl get pods -n ingress-nginx

# 2. Does the IngressClass exist and match?
kubectl get ingressclass
kubectl get ingress storefront -o jsonpath='{.spec.ingressClassName}{"\n"}'

# 3. Has the Ingress been assigned an address?
kubectl get ingress storefront

# 4. Does the backend Service exist, with endpoints? (Lesson 11)
kubectl get svc checkout
kubectl get endpointslices -l kubernetes.io/service-name=checkout

# 5. What does the controller think the config is?
kubectl describe ingress storefront
kubectl logs -n ingress-nginx -l app.kubernetes.io/component=controller --tail=50

# 6. Test with an explicit Host header (no DNS needed)
curl -H "Host: shop.example.com" http://<ingress-ip>/ -v
```

| Symptom | Cause |
|---|---|
| `ADDRESS` empty | No controller, or `ingressClassName` mismatch |
| 404 from nginx | No rule matched — wrong host or path |
| 503 Service Unavailable | Service has **no endpoints** — go debug the Service (Lesson [11](../01-beginner/11-services.md)) |
| 502 Bad Gateway | Backend pod refused or reset the connection; check the app and `targetPort` |
| 413 Payload Too Large | `proxy-body-size` too small |
| 504 Gateway Timeout | Backend too slow; raise `proxy-read-timeout` |
| Works on `/` but not `/foo` | Rewrite rule missing or wrong |
| Redirect loop | `ssl-redirect` on while an upstream LB already terminates TLS |

> [!IMPORTANT]
> **503 vs 502 is a genuinely useful distinction.** 503 means nginx has **nowhere to send** the request — the Service has zero endpoints, so the problem is in Kubernetes (selector, readiness). 502 means nginx **tried and failed** — the pod is there but refused, reset, or crashed, so the problem is in your application. That single fact routes you to the right half of the system immediately.

---

## Gateway API — the successor

Ingress has real limitations: HTTP-only, and everything beyond basic routing requires controller-specific annotations, which makes manifests non-portable.

**Gateway API** is the replacement, now GA for core resources:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: checkout
spec:
  parentRefs:
    - name: prod-gateway
  hostnames: ["api.example.com"]
  rules:
    - matches:
        - path: {type: PathPrefix, value: /checkout}
          headers:
            - name: x-version
              value: v2                    # header-based routing, no annotations
      backendRefs:
        - name: checkout-v2
          port: 80
          weight: 90                       # native traffic splitting
        - name: checkout-canary
          port: 80
          weight: 10
```

Key improvements:

- **Role separation.** `GatewayClass` (infra team) → `Gateway` (cluster operator) → `HTTPRoute` (app team). Each role owns its own object with its own RBAC.
- **Native features.** Traffic splitting, header matching, request mirroring, timeouts — as real fields, not annotations.
- **Protocol support.** `HTTPRoute`, `GRPCRoute`, `TCPRoute`, `TLSRoute`.
- **Cross-namespace routing**, with explicit permission via `ReferenceGrant`.

> [!NOTE]
> **Ingress is not going away** — it is stable and used everywhere. Learn Ingress first, because that is what you will meet in existing clusters. Know Gateway API exists, and prefer it for greenfield platforms.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| No controller installed | Ingress does nothing; `ADDRESS` stays empty |
| Missing `ingressClassName` | Ignored by every controller, or claimed by the wrong one |
| Backend Service in another namespace | Ingress can only reference Services in **its own** namespace |
| Forgetting the rewrite | App receives `/checkout/x` and 404s |
| Copying nginx annotations to Traefik | Silently ignored — annotations are controller-specific |
| Default `proxy-body-size` | 413 on any upload over 1 MB |
| `ssl-redirect` behind an existing TLS-terminating LB | Infinite redirect loop |
| Two Ingresses claiming the same host+path | Undefined behaviour; usually the oldest wins |

---

## Try it yourself

**1. Install the controller (kind).**
```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
kubectl wait -n ingress-nginx --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller --timeout=180s
```

**2. Two apps behind one entry point.**
```bash
kubectl create deployment blue  --image=nginxdemos/hello:plain-text
kubectl create deployment green --image=nginxdemos/hello:plain-text
kubectl expose deployment blue  --port=80
kubectl expose deployment green --port=80

cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: demo
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  ingressClassName: nginx
  rules:
    - host: demo.local
      http:
        paths:
          - path: /blue(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service: {name: blue, port: {number: 80}}
          - path: /green(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service: {name: green, port: {number: 80}}
EOF
```

**3. Test both routes.** (kind maps host port 80 to the cluster.)
```bash
curl -H "Host: demo.local" http://localhost/blue
curl -H "Host: demo.local" http://localhost/green
```
Expected: each returns a page naming a different server pod. **One IP, one port, two applications, routed by path.**

**4. See the rewrite working.**
```bash
curl -H "Host: demo.local" http://localhost/blue/some/deep/path
```
The backend receives `/some/deep/path`, not `/blue/some/deep/path`.

**5. Break it deliberately — the 503.**
```bash
kubectl patch svc blue -p '{"spec":{"selector":{"app":"nope"}}}'
curl -i -H "Host: demo.local" http://localhost/blue
```
Expected: `HTTP/1.1 503 Service Temporarily Unavailable`. **503 = no endpoints.** Now you know that signature.
```bash
kubectl patch svc blue -p '{"spec":{"selector":{"app":"blue"}}}'
```

**6. Try a canary split.**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: demo-canary
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "50"
spec:
  ingressClassName: nginx
  rules:
    - host: demo.local
      http:
        paths:
          - path: /blue
            pathType: Prefix
            backend:
              service: {name: green, port: {number: 80}}
EOF

for i in $(seq 1 10); do curl -s -H "Host: demo.local" http://localhost/blue | grep -i "server address"; done
```
Roughly half the responses come from a `green` pod. Weighted traffic splitting, two annotations.

**7. Clean up.**
```bash
kubectl delete ingress demo demo-canary
kubectl delete deployment blue green
kubectl delete svc blue green
```

---

## Recap

| Concept | One line |
|---|---|
| Ingress resource | HTTP routing rules: host + path → Service |
| Ingress controller | The pods that read those rules and proxy traffic |
| Why | One load balancer for unlimited services |
| `ingressClassName` | Selects which controller handles this Ingress |
| `pathType` | `Prefix` (segment-aware), `Exact`, `ImplementationSpecific` |
| Rewrite | `rewrite-target: /$2` with `(/\|$)(.*)` capture groups |
| TLS | A `kubernetes.io/tls` Secret; automate it with cert-manager |
| Annotations | Controller-specific configuration; not portable |
| 503 vs 502 | 503 = no endpoints (K8s problem); 502 = backend failed (app problem) |
| Gateway API | The typed, portable successor to Ingress |

---

## Check yourself

1. You create an Ingress and nothing happens. `ADDRESS` is empty. What is the first thing to check?
2. What is the difference between a 502 and a 503 from your ingress controller?
3. Why does `/checkout` 404 while `/checkout/` works?
4. Can an Ingress in namespace `prod` route to a Service in namespace `staging`?

<details>
<summary><strong>Answers</strong></summary>

1. Whether an **ingress controller is installed and running** (`kubectl get pods -n ingress-nginx`). The Ingress object is only data — without a controller reading it, nothing routes. Second check: does `ingressClassName` match an existing IngressClass?
2. **503** — nginx had no backend to try: the Service has zero endpoints (selector mismatch or pods not Ready). The problem is in Kubernetes. **502** — nginx tried a backend and the connection failed or reset. The problem is in your application or the `targetPort`.
3. The rewrite regex is missing the `(/|$)` alternation. With only `/checkout(.*)`, the path `/checkout` leaves the capture group empty and the rewrite produces an invalid or unmatched path. `(/|$)(.*)` explicitly handles both the bare path and the trailing-slash form.
4. **No.** An Ingress may only reference Services in its own namespace. Workarounds: an `ExternalName` Service in `prod` pointing at `checkout.staging.svc.cluster.local`, or Gateway API with a `ReferenceGrant`, which supports cross-namespace routing by design.

</details>

---

[← Previous: Labels & Selectors](../01-beginner/13-labels-selectors.md) · [All Lessons](../../index.md) · [Next: ConfigMaps →](15-configmaps.md)
