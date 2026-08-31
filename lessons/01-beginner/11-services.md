# Lesson 11 — Services & Cluster Networking

[← Previous: Deployments](10-deployments.md) · [All Lessons](../../index.md) · [Next: Namespaces →](12-namespaces.md)

---

> **In one sentence:** Pods get new IP addresses every time they restart, so a Service gives you one stable name and IP that always points at the healthy pods behind it.

**What you will learn**

- The problem Services solve, concretely
- ClusterIP, NodePort, LoadBalancer, ExternalName, headless
- EndpointSlices — where the real work happens
- Cluster DNS and how names resolve
- Debugging "my service doesn't work"

> **Play with it:** [Interactive networking simulator →](../../interactive/networking.html)

---

## The problem

```bash
kubectl get pods -l app=checkout -o wide
```
```
NAME                  STATUS    IP
checkout-6d8f-2xk4n   Running   10.244.1.7
checkout-6d8f-9wp1m   Running   10.244.2.3
```

Now deploy a new version. Both pods are replaced:

```
checkout-7f8a-pp3xz   Running   10.244.1.12
checkout-7f8a-kk4qz   Running   10.244.3.9
```

**Every IP changed.** Any service that hardcoded `10.244.1.7` is now talking to nothing. And even if you tracked the IPs, which of the two should you call? Who balances between them? What if one is unhealthy?

**A Service solves all of that with one stable name.**

```
     frontend pod
          │
          │  http://checkout   ← a name that never changes
          ▼
   ┌──────────────────┐
   │  Service         │  ClusterIP 10.96.42.31 (stable for its whole life)
   │  checkout        │  selector: app=checkout
   └────────┬─────────┘
            │ load balances across READY pods only
     ┌──────┴──────┬──────────────┐
     ▼             ▼              ▼
  10.244.1.12  10.244.3.9    10.244.2.15
```

---

## The four types

| Type | Reachable from | Use for |
|---|---|---|
| **ClusterIP** (default) | Inside the cluster only | Service-to-service. **~95% of Services.** |
| **NodePort** | `<any-node-IP>:30000-32767` | Dev, on-prem, or behind an external LB |
| **LoadBalancer** | The internet, via a cloud LB | One public entry point per service (expensive) |
| **ExternalName** | — (DNS CNAME) | Aliasing an external hostname |

Plus **headless** (`clusterIP: None`) — no virtual IP; DNS returns pod IPs directly. For StatefulSets (Lesson [19](../02-intermediate/19-statefulsets.md)) and client-side load balancing.

---

## ClusterIP, line by line

```yaml
apiVersion: v1
kind: Service
metadata:
  name: checkout                 # THE DNS NAME. This is what callers use.
  namespace: prod
spec:
  type: ClusterIP                # default; can be omitted
  selector:
    app: checkout                # which pods to send traffic to (Lesson 13)
  ports:
    - name: http                 # required when there is more than one port
      port: 80                   # the port the SERVICE listens on
      targetPort: 8000           # the port the POD listens on
      protocol: TCP
```

The two ports confuse everyone once. Say it out loud:

> **`port` is what callers connect to. `targetPort` is where the pod is listening.**

So `curl http://checkout:80` reaches a pod on port 8000. They are decoupled deliberately: every service in your cluster can expose port 80 regardless of what the app inside actually binds to.

> [!TIP]
> Use a **named** `targetPort` instead of a number:
> ```yaml
> # in the Deployment
> ports:
>   - name: http
>     containerPort: 8000
> # in the Service
> targetPort: http     # follows the name, not the number
> ```
> Now changing the app's port only requires editing the Deployment. The Service does not need to know.

Verify it worked:

```bash
kubectl get svc checkout
```
```
NAME       TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
checkout   ClusterIP   10.96.42.31    <none>        80/TCP    10s
```

```bash
kubectl get endpointslices -l kubernetes.io/service-name=checkout
```
```
NAME              ADDRESSTYPE   PORTS   ENDPOINTS
checkout-x7k2p    IPv4          8000    10.244.1.12,10.244.3.9
```

> [!IMPORTANT]
> **This is the single most useful Service debugging command.** If `ENDPOINTS` is empty, your Service is a black hole and nothing will work. Ninety percent of the time the cause is a **selector that does not match any pod's labels** — or pods that are running but not **Ready**. Only ready pods appear here.

---

## EndpointSlices — where the work happens

A Service is really just a **label query plus a stable IP**. The actual list of destinations lives in EndpointSlices, maintained by the endpoint controller.

```
  Service (selector: app=checkout)
      │
      │ endpoint controller watches pods matching the selector
      ▼
  EndpointSlice  [10.244.1.12:8000, 10.244.3.9:8000]   ← only READY pods
      │
      │ kube-proxy on every node watches this
      ▼
  iptables / IPVS / eBPF rules on each node
```

When a pod becomes ready, it is added. When it fails readiness or starts terminating, it is removed — which is exactly how zero-downtime deploys work.

> [!NOTE]
> **Endpoints vs EndpointSlices.** The original `Endpoints` object crammed every pod IP into one object; at thousands of endpoints, every change rewrote a huge object and hammered the API server. `EndpointSlice` shards them into chunks of 100. Both exist for compatibility; EndpointSlice is what is actually used from Kubernetes 1.21+.

---

## Cluster DNS

CoreDNS runs in the cluster and gives every Service a name.

**The full form:**
```
<service>.<namespace>.svc.cluster.local
```

**But you can use short forms from inside a pod:**

| From a pod in... | To reach `checkout` in `prod` | Works because |
|---|---|---|
| namespace `prod` | `checkout` | Same namespace — search domain resolves it |
| namespace `dev` | `checkout.prod` | Cross-namespace, still short |
| anywhere | `checkout.prod.svc.cluster.local` | Fully qualified — always correct |

Look inside any pod:

```bash
kubectl exec -it <pod> -- cat /etc/resolv.conf
```
```
nameserver 10.96.0.10
search prod.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
```

### The ndots:5 performance trap

`ndots:5` means: *if a name has fewer than 5 dots, try each search domain first before treating it as absolute.*

So looking up `api.stripe.com` (2 dots) triggers:

```
api.stripe.com.prod.svc.cluster.local   → NXDOMAIN
api.stripe.com.svc.cluster.local        → NXDOMAIN
api.stripe.com.cluster.local            → NXDOMAIN
api.stripe.com                          → finally, the answer
```

**Four DNS queries instead of one**, for every external call. Under load this saturates CoreDNS and adds latency to everything.

Two fixes:

```yaml
# Fix 1: lower ndots for this pod
spec:
  dnsConfig:
    options:
      - name: ndots
        value: "1"
```

```
# Fix 2: use a trailing dot in your code — "api.stripe.com." is absolute
```

> [!TIP]
> The reference repo sets **`ndots: "1"`** on every single pod, cluster-wide:
> ```yaml
> dnsPolicy: ClusterFirst
> dnsConfig:
>   options:
>     - name: ndots
>       value: "1"
> ```
> With ~279 services making constant external API calls, this is a meaningful latency and CoreDNS-load win — one of the highest-value one-line changes you can make to a busy cluster.
>
> And nothing breaks: a bare Service name like `checkout` has **zero** dots, which is still fewer than 1, so the search domains are applied and it resolves exactly as before. Only names with a dot in them — `api.stripe.com`, `db.example.internal` — skip the search list and go straight out. That is precisely the traffic you wanted to speed up.

---

## NodePort

```yaml
spec:
  type: NodePort
  selector:
    app: checkout
  ports:
    - port: 80
      targetPort: 8000
      nodePort: 30080          # optional; auto-assigned from 30000–32767
```

Opens port 30080 on **every node**. Traffic to any node's IP on that port reaches the Service — even if no pod runs on that node (kube-proxy forwards it).

A NodePort Service is also a ClusterIP Service. The types are cumulative:

```
LoadBalancer  ⊃  NodePort  ⊃  ClusterIP
```

**Downsides:** an ugly high port, an allocation you must track across all services, and it exposes every node. Fine for local development and for sitting behind an external load balancer; not for public traffic.

`externalTrafficPolicy` is worth knowing:

| Value | Behaviour |
|---|---|
| `Cluster` (default) | Any node accepts and forwards, possibly to another node. Even spread, but **the client IP is lost** to SNAT. |
| `Local` | Only nodes running a pod accept traffic. **Preserves the client IP**, but spread depends on pod placement. |

Set `Local` when you need real client IPs for rate limiting, geo-routing or audit logs.

---

## LoadBalancer

```yaml
spec:
  type: LoadBalancer
  selector:
    app: checkout
  ports:
    - port: 80
      targetPort: 8000
```

The cloud controller manager provisions a real cloud load balancer and writes its address into `status`:

```bash
kubectl get svc checkout
```
```
NAME       TYPE           CLUSTER-IP     EXTERNAL-IP                             PORT(S)
checkout   LoadBalancer   10.96.42.31    a1b2c3.elb.ap-south-1.amazonaws.com     80:31234/TCP
```

> [!WARNING]
> **One cloud load balancer per Service, and each one costs money** — roughly $18–25/month on AWS before data transfer. Ten public services = ten load balancers. This is why almost nobody uses `type: LoadBalancer` per service. Instead you run **one** LoadBalancer in front of an **Ingress controller**, and route all HTTP traffic through it by hostname and path (Lesson [14](../02-intermediate/14-ingress.md)). One bill, unlimited services.

Stuck at `EXTERNAL-IP: <pending>`? Check: are you on a cloud that supports it (kind/minikube do not by default)? Does the controller have IAM permissions? Are the subnets tagged correctly (`kubernetes.io/role/elb`)?

---

## ExternalName and headless

**ExternalName** — a DNS alias, no proxying at all:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: database
spec:
  type: ExternalName
  externalName: prod-db.abc123.ap-south-1.rds.amazonaws.com
```

Now pods connect to `database` and CoreDNS returns a CNAME to RDS. The value: your app config says `database` in every environment, and each environment's Service points somewhere different. Migrating from RDS to an in-cluster database becomes a Service change, not a code change.

**Headless** — no ClusterIP, DNS returns pod IPs:

```yaml
spec:
  clusterIP: None
  selector:
    app: cassandra
  ports:
    - port: 9042
```

```bash
kubectl exec -it client -- nslookup cassandra
```
```
Name: cassandra.prod.svc.cluster.local
Address: 10.244.1.7
Address: 10.244.2.9
Address: 10.244.3.4      ← all pods, not one virtual IP
```

Use for: StatefulSets (each pod gets its own DNS name — Lesson 19), client-side load balancing, and databases whose clients need to know every node.

---

## Session affinity

By default, each **connection** is balanced independently.

```yaml
spec:
  sessionAffinity: ClientIP
  sessionAffinityConfig:
    clientIP:
      timeoutSeconds: 10800     # 3 hours
```

Same client IP → same pod. Useful for legacy apps with in-memory sessions.

> [!CAUTION]
> `sessionAffinity: ClientIP` is a crutch, not a design. It breaks when clients share an IP (NAT, mobile carriers), it makes scaling uneven, and it turns a pod restart into lost sessions for those users. Prefer stateless apps with sessions in Redis. If you truly need stickiness for HTTP, do it at the Ingress with a cookie (Lesson [14](../02-intermediate/14-ingress.md)) — that is far more precise.

---

## Debugging: the six-step checklist

Memorise this order. It resolves almost every "my service doesn't work" ticket.

**1. Does the Service exist and have the right ports?**
```bash
kubectl get svc checkout -o wide
```

**2. Does it have endpoints?** ← the big one
```bash
kubectl get endpointslices -l kubernetes.io/service-name=checkout
```
Empty? Go to step 3. Populated? Go to step 5.

**3. Do the selector and the pod labels actually match?**
```bash
kubectl get svc checkout -o jsonpath='{.spec.selector}{"\n"}'    # e.g. {"app":"checkout"}
kubectl get pods --show-labels | grep checkout
```
A single character of difference (`app=checkout` vs `app=checkout-svc`) is the most common bug in Kubernetes.

**4. Are the pods Ready?**
```bash
kubectl get pods -l app=checkout
```
`0/1 READY` means the readiness probe is failing, so the pod is deliberately excluded (Lesson [23](../02-intermediate/23-probes.md)).

**5. Is `targetPort` the port the app actually listens on?**
```bash
kubectl exec -it <pod> -- netstat -tlnp 2>/dev/null || \
kubectl exec -it <pod> -- ss -tlnp
```
An app listening on `127.0.0.1:8000` instead of `0.0.0.0:8000` is unreachable from outside the container — a classic and maddening bug.

**6. Test connectivity from inside the cluster.**
```bash
kubectl run netshoot --rm -it --image=nicolaka/netshoot --restart=Never -- bash

# inside:
nslookup checkout                     # does DNS resolve?
curl -v http://checkout:80            # via the Service
curl -v http://10.244.1.12:8000       # direct to a pod IP — isolates Service vs pod
```

> [!TIP]
> **Curling the pod IP directly is the key diagnostic split.** If the pod IP works but the Service does not, the problem is the Service (selector, ports, endpoints). If the pod IP also fails, the problem is the application (not listening, listening on localhost, crashed).

---

## How the reference repo does it

Every one of the ~279 services gets the same generated Service:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: <service-name-with-dashes>
  namespace: <env>
spec:
  type: ClusterIP                       # always ClusterIP — Ingress handles the edge
  selector:
    app: <service-name-with-dashes>
  ports:
    - port: 80                          # every service is on 80 internally
      targetPort: <app-port>            # whatever the app binds
      name: http
```

Three deliberate decisions:

1. **Always ClusterIP.** Public traffic enters through one nginx Ingress controller, not 279 load balancers (Lesson [14](../02-intermediate/14-ingress.md)). Massive cost saving.
2. **Always `port: 80`.** Callers never need to know a service's internal port. `http://checkout` just works, whatever it binds to.
3. **Underscores become dashes.** `checkout_service` in the catalog becomes `checkout-service` as a Kubernetes name — because DNS labels may not contain underscores (RFC 1123). Every template does `service_name | replace('_','-')`. If you build your own platform, decide this rule once and apply it everywhere.

Some services also expose a second, non-HTTP port for an internal RPC protocol, which is why the template conditionally adds a `name: tcp` port. Multi-port Services require **named** ports — that is not optional.

---

## Common mistakes

| Mistake | Symptom | Fix |
|---|---|---|
| Selector does not match pod labels | No endpoints; connection refused | Compare them character by character |
| `targetPort` wrong | Connection refused | Check what the app actually binds |
| App listens on `127.0.0.1` | Works via exec, fails via Service | Bind `0.0.0.0` |
| Readiness probe failing | Endpoints empty though pods "Running" | Fix the probe or the app |
| Multiple ports without `name` | Rejected by the API server | Name every port |
| Using pod IPs in config | Breaks on every restart | Use the Service name |
| `type: LoadBalancer` per service | Enormous cloud bill | One Ingress for all of them |
| Forgetting the namespace | `checkout` not found from another namespace | Use `checkout.prod` |

---

## Try it yourself

**1. Build the whole thing.**
```bash
kubectl create deployment web --image=nginx:1.25 --replicas=3
kubectl expose deployment web --port=80 --target-port=80
kubectl get svc web
kubectl get endpointslices -l kubernetes.io/service-name=web
```

**2. Resolve it by name and see the load balancing.**
```bash
kubectl run netshoot --rm -it --image=nicolaka/netshoot --restart=Never -- bash
```
```bash
# inside the pod:
nslookup web
curl -s web | head -3
for i in $(seq 1 10); do curl -s -o /dev/null -w "%{remote_ip}\n" web; done
exit
```

**3. Break it on purpose — the number one real-world bug.**
```bash
kubectl patch svc web -p '{"spec":{"selector":{"app":"typo"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=web
```
Expected: `ENDPOINTS  <unset>` — the Service now matches nothing. Any caller gets a connection failure. **This is what a selector typo looks like.** Recognise it instantly.

```bash
kubectl patch svc web -p '{"spec":{"selector":{"app":"web"}}}'   # fix it
kubectl get endpointslices -l kubernetes.io/service-name=web     # endpoints return
```

**4. Watch readiness gate the endpoints.**
```bash
POD=$(kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{.items[0].endpoints[*].addresses}{"\n"}'
kubectl delete pod $POD --wait=false
kubectl get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{.items[0].endpoints[*].addresses}{"\n"}'
```
The terminating pod's IP disappears from the list **before** it stops. That removal is what makes zero-downtime deploys possible.

**5. Clean up.**
```bash
kubectl delete deployment web
kubectl delete svc web
```

---

## Recap

| Concept | One line |
|---|---|
| Service | A stable name and virtual IP in front of a changing set of pods |
| `port` vs `targetPort` | Callers connect to `port`; pods listen on `targetPort` |
| ClusterIP | Internal only. The default and the right answer ~95% of the time. |
| NodePort | A high port on every node. Dev and on-prem. |
| LoadBalancer | A real cloud LB. One per Service — expensive. |
| ExternalName | A DNS CNAME to something outside the cluster |
| Headless (`clusterIP: None`) | DNS returns pod IPs; for StatefulSets |
| EndpointSlice | The live list of **ready** pod IPs — check this first when debugging |
| DNS | `<svc>.<ns>.svc.cluster.local`, short forms work |
| `ndots:5` | Causes 4x DNS queries for external names; set `ndots: 1` |

---

## Check yourself

1. `kubectl get endpointslices` shows nothing for your Service. Name two causes.
2. What is the difference between `port` and `targetPort`?
3. Why do people avoid `type: LoadBalancer` for every service?
4. Your app works via `kubectl exec ... curl localhost:8000` but not through the Service. What is a likely cause?

<details>
<summary><strong>Answers</strong></summary>

1. (a) The Service's **selector does not match** any pod's labels — a typo, or the labels changed. (b) Pods match but are **not Ready** — the readiness probe is failing, so they are deliberately excluded. Both look identical from the caller's side: connection refused.
2. `port` is what the Service listens on (what callers use). `targetPort` is the port on the pod that traffic is forwarded to. They are decoupled so every service can expose 80 regardless of what the app binds internally.
3. Each one provisions a separate cloud load balancer at roughly $18–25/month plus data transfer. Ten services means ten bills and ten public IPs to manage. One Ingress controller behind a single LoadBalancer routes unlimited services by host and path instead.
4. The app is bound to `127.0.0.1:8000` rather than `0.0.0.0:8000`. Inside the container `localhost` works; from outside the container's network namespace nothing can reach it. Other candidates: `targetPort` is wrong, or the readiness probe is failing.

</details>

---

[← Previous: Deployments](10-deployments.md) · [All Lessons](../../index.md) · [Next: Namespaces →](12-namespaces.md)
