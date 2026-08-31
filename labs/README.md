# Hands-On Labs

[🏠 All Lessons](../index.md) · [Debugging Practice →](debugging-practice.md)

Twelve guided labs and four mini-projects. Every lab states what you will build, what you should see, and what it proves.

> [!IMPORTANT]
> **Type the commands. Do not paste them.** Typing forces you to read each flag, and you will remember the shape of the command. The labs are short enough that this is not a burden.

---

## Before you start

```bash
# 1. Create a 3-node cluster (Lesson 7)
cat > kind-cluster.yaml <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: learn
nodes:
  - role: control-plane
    kubeadmConfigPatches:
      - |
        kind: InitConfiguration
        nodeRegistration:
          kubeletExtraArgs:
            node-labels: "ingress-ready=true"
    extraPortMappings:
      - {containerPort: 80,  hostPort: 80,  protocol: TCP}
      - {containerPort: 443, hostPort: 443, protocol: TCP}
  - role: worker
  - role: worker
EOF

kind create cluster --config kind-cluster.yaml
kubectl get nodes

# 2. A scratch namespace so cleanup is one command
kubectl create namespace lab
kubectl config set-context --current --namespace=lab
```

**Cleanup, at any point:**
```bash
kubectl delete namespace lab && kubectl create namespace lab
# or, to start completely fresh:
kind delete cluster --name learn
```

---

## Lab 1 — Your first deployment, end to end
**Level:** Beginner · **Time:** 20 min · **Lessons:** [7](../lesson.html?id=07-first-cluster), [10](../lesson.html?id=10-deployments), [11](../lesson.html?id=11-services)

**Goal:** deploy an app, expose it, scale it, update it, roll it back.

```bash
kubectl create deployment web --image=nginx:1.25 --replicas=3
kubectl get pods -o wide          # note they landed on DIFFERENT nodes
kubectl expose deployment web --port=80 --target-port=80
kubectl get svc,endpointslices
```

Reach it from inside the cluster:
```bash
kubectl run test --rm -it --image=busybox --restart=Never -- wget -qO- web
```
> ✅ nginx's HTML. You used the **name** `web`; cluster DNS resolved it.

Prove self-healing:
```bash
kubectl delete pod -l app=web --wait=false
kubectl get pods --watch          # Ctrl+C when 3 are Running again
```
> ✅ Replacements appeared within seconds. Nobody wrote "if deleted, recreate" — a loop observed 0 and wanted 3.

Update and roll back:
```bash
kubectl set image deployment/web nginx=nginx:1.27
kubectl rollout status deployment/web
kubectl rollout history deployment/web
kubectl rollout undo deployment/web
kubectl rollout status deployment/web
```

**Cleanup:** `kubectl delete deployment web && kubectl delete svc web`

**What it proves:** the whole core loop — declare, reconcile, expose, release, undo.

---

## Lab 2 — Break a Service on purpose
**Level:** Beginner · **Time:** 15 min · **Lessons:** [11](../lesson.html?id=11-services), [13](../lesson.html?id=13-labels-selectors)

**Goal:** produce, then recognise, the single most common Kubernetes bug.

```bash
kubectl create deployment web --image=nginx:1.25 --replicas=2
kubectl expose deployment web --port=80
kubectl get endpointslices -l kubernetes.io/service-name=web
```
> ✅ Two pod IPs listed.

Now break the selector:
```bash
kubectl patch svc web -p '{"spec":{"selector":{"app":"typo"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl run t --rm -it --image=busybox --restart=Never -- wget -qO- --timeout=3 web || echo "FAILED (expected)"
```
> ✅ `ENDPOINTS <unset>`. **An empty EndpointSlice is what a selector typo looks like.** The pods are perfectly healthy — which is why this confuses people.

Fix it:
```bash
kubectl patch svc web -p '{"spec":{"selector":{"app":"web"}}}'
kubectl get endpointslices -l kubernetes.io/service-name=web
```

**Cleanup:** `kubectl delete deployment web && kubectl delete svc web`

**What it proves:** always check endpoints first. Ninety percent of "my service does not work" is here.

---

## Lab 3 — Watch probes make and break your service
**Level:** Intermediate · **Time:** 25 min · **Lesson:** [23](../lesson.html?id=23-probes)

**Goal:** feel the difference between readiness and liveness with the *same* failing check.

**Part A — readiness withholds traffic:**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: probe-ready, labels: {app: probe-ready}}
spec:
  containers:
    - name: app
      image: nginx:1.25
      readinessProbe:
        httpGet: {path: /ready.html, port: 80}   # does NOT exist yet
        periodSeconds: 2
        failureThreshold: 2
EOF
sleep 12 && kubectl get pod probe-ready
```
> ✅ `READY 0/1`, `STATUS Running`, `RESTARTS 0`. Running but not serving.

```bash
kubectl exec probe-ready -- sh -c "echo ok > /usr/share/nginx/html/ready.html"
sleep 6 && kubectl get pod probe-ready
```
> ✅ `READY 1/1`, still `RESTARTS 0`. **Readiness recovered on its own.**

**Part B — liveness destroys the container:**
```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: probe-live}
spec:
  containers:
    - name: app
      image: nginx:1.25
      livenessProbe:
        httpGet: {path: /alive.html, port: 80}   # also does NOT exist
        periodSeconds: 3
        failureThreshold: 2
EOF
sleep 45 && kubectl get pod probe-live
kubectl describe pod probe-live | grep -A3 Events
```
> ✅ `RESTARTS` climbing, events showing `Liveness probe failed` then `Killing`.

**Cleanup:** `kubectl delete pod probe-ready probe-live`

**What it proves:** same missing file, opposite outcomes. This is why database checks belong in readiness and never in liveness.

---

## Lab 4 — Resources, throttling and OOMKill
**Level:** Intermediate · **Time:** 25 min · **Lesson:** [22](../lesson.html?id=22-resources)

```bash
# QoS classes, assigned automatically
kubectl run qos-g --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"qos-g","image":"nginx","resources":{"requests":{"cpu":"100m","memory":"128Mi"},"limits":{"cpu":"100m","memory":"128Mi"}}}]}}'
kubectl run qos-b --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"qos-b","image":"nginx","resources":{"requests":{"cpu":"100m","memory":"128Mi"},"limits":{"memory":"256Mi"}}}]}}'
kubectl run qos-e --image=nginx --restart=Never

sleep 8
kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass
```
> ✅ `Guaranteed`, `Burstable`, `BestEffort`. BestEffort is evicted first under node pressure.

```bash
# Cause an OOMKill
kubectl apply -f ../manifests/01-pods/06-oomkill-demo.yaml
sleep 20
kubectl describe pod oom-demo | grep -A4 "Last State"
```
> ✅ `Reason: OOMKilled`, `Exit Code: 137`.

```bash
# Observe CPU throttling — the invisible latency cause
kubectl run throttled --image=polinux/stress --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"throttled","image":"polinux/stress","command":["stress"],"args":["--cpu","4"],"resources":{"requests":{"cpu":"100m"},"limits":{"cpu":"200m"}}}]}}'
sleep 30
kubectl exec throttled -- cat /sys/fs/cgroup/cpu.stat 2>/dev/null || kubectl exec throttled -- cat /sys/fs/cgroup/cpu/cpu.stat
```
> ✅ `nr_throttled` close to `nr_periods`. The container is alive and permanently strangled. **No crash, no error, just slowness.**

**Cleanup:** `kubectl delete pod qos-g qos-b qos-e oom-demo throttled --ignore-not-found`

---

## Lab 5 — A rollout that stalls instead of breaking production
**Level:** Intermediate · **Time:** 20 min · **Lesson:** [24](../lesson.html?id=24-rollouts)

```bash
kubectl apply -f ../manifests/02-workloads/02-deployment-rollout-strategy.yaml
kubectl rollout status deployment/web-safe

# deploy something broken
kubectl set image deployment/web-safe web=nginx:does-not-exist
kubectl rollout status deployment/web-safe --timeout=45s; echo "exit: $?"
kubectl get pods -l app=web-safe
kubectl get deploy web-safe -o jsonpath='{.status.availableReplicas}{"\n"}'
```
> ✅ A non-zero exit code, one `ImagePullBackOff` pod, and **`availableReplicas: 4`**. The old pods are still serving. The rollout stalled instead of destroying your service.

```bash
kubectl rollout undo deployment/web-safe
kubectl rollout status deployment/web-safe
```

**Cleanup:** `kubectl delete deployment web-safe`

**What it proves:** `maxUnavailable: 0%` plus a readiness probe turns a bad deploy into an alert rather than an outage.

---

## Lab 6 — Measure zero-downtime deploys
**Level:** Advanced · **Time:** 30 min · **Lessons:** [24](../lesson.html?id=24-rollouts), [40](../lesson.html?id=40-production-patterns)

**Goal:** prove the `preStop` hook matters, with numbers.

```bash
kubectl create deployment grace --image=nginx:1.25 --replicas=3
kubectl expose deployment grace --port=80
kubectl rollout status deployment/grace

# hammer it while rolling — WITHOUT a preStop hook
kubectl run hammer --image=nicolaka/netshoot --restart=Never -- \
  sh -c 'ok=0; fail=0; for i in $(seq 1 400); do
           if curl -sf -m 2 -o /dev/null http://grace; then ok=$((ok+1)); else fail=$((fail+1)); fi
           sleep 0.1
         done; echo "ok=$ok fail=$fail"'
sleep 3
kubectl rollout restart deployment/grace
sleep 50
kubectl logs hammer
```
> Record the failure count.

```bash
# now ADD the preStop hook and repeat
kubectl delete pod hammer
kubectl patch deployment grace -p '{"spec":{"template":{"spec":{"terminationGracePeriodSeconds":60,"containers":[{"name":"nginx","lifecycle":{"preStop":{"exec":{"command":["sh","-c","sleep 15"]}}}}]}}}}'
kubectl rollout status deployment/grace

kubectl run hammer --image=nicolaka/netshoot --restart=Never -- \
  sh -c 'ok=0; fail=0; for i in $(seq 1 400); do
           if curl -sf -m 2 -o /dev/null http://grace; then ok=$((ok+1)); else fail=$((fail+1)); fi
           sleep 0.1
         done; echo "ok=$ok fail=$fail"'
sleep 3
kubectl rollout restart deployment/grace
sleep 65
kubectl logs hammer
```
> ✅ The failure count should drop, typically to zero.

**Cleanup:** `kubectl delete deployment grace; kubectl delete svc grace; kubectl delete pod hammer`

**What it proves:** "zero downtime" is a configuration you verify, not a property you assume.

---

## Lab 7 — Ingress, rewrites and the 503
**Level:** Intermediate · **Time:** 25 min · **Lesson:** [14](../lesson.html?id=14-ingress)

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
kubectl wait -n ingress-nginx --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller --timeout=180s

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
            backend: {service: {name: blue, port: {number: 80}}}
          - path: /green(/|$)(.*)
            pathType: ImplementationSpecific
            backend: {service: {name: green, port: {number: 80}}}
EOF

curl -H "Host: demo.local" http://localhost/blue
curl -H "Host: demo.local" http://localhost/green
curl -H "Host: demo.local" http://localhost/blue/deep/path
```
> ✅ Different backends by path, and the rewrite strips the prefix.

Produce a 503 deliberately:
```bash
kubectl patch svc blue -p '{"spec":{"selector":{"app":"nope"}}}'
curl -i -H "Host: demo.local" http://localhost/blue
kubectl patch svc blue -p '{"spec":{"selector":{"app":"blue"}}}'
```
> ✅ `503` = no endpoints = a Kubernetes problem. A `502` would mean the backend failed = an application problem.

**Cleanup:** `kubectl delete ingress demo; kubectl delete deployment blue green; kubectl delete svc blue green`

---

## Lab 8 — Config and secrets, and the reload trap
**Level:** Intermediate · **Time:** 25 min · **Lessons:** [15](../lesson.html?id=15-configmaps), [16](../lesson.html?id=16-secrets)

```bash
kubectl apply -f ../manifests/04-config/01-configmap.yaml
kubectl apply -f ../manifests/04-config/02-configmap-consumption.yaml
sleep 6 && kubectl logs config-demo
```
> ✅ Note `CFG_config.json` is **missing** — `envFrom` silently skips keys that are not valid env var names. Note also that mounted files are **symlinks** into a `..data` directory: that indirection is how the kubelet updates a volume atomically.

The critical contrast:
```bash
kubectl patch configmap app-config -p '{"data":{"LOG_LEVEL":"trace"}}'

kubectl exec config-demo -- sh -c 'echo "env says: $LOG_LEVEL"'
echo "waiting up to 70s for the kubelet sync..."
for i in $(seq 1 14); do
  v=$(kubectl exec config-demo -- cat /etc/demo/LOG_LEVEL 2>/dev/null)
  echo "  t=${i}0s  file says: $v"
  [ "$v" = "trace" ] && break
  sleep 5
done
```
> ✅ The **file** flips to `trace`; the **env var** stays `debug` forever. That contrast is the whole lesson.

**Cleanup:** `kubectl delete pod config-demo; kubectl delete cm app-config`

---

## Lab 9 — Autoscaling with a real load generator
**Level:** Advanced · **Time:** 30 min · **Lesson:** [26](../lesson.html?id=26-hpa)

```bash
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
kubectl wait -n kube-system --for=condition=available deployment/metrics-server --timeout=180s
kubectl top nodes
```

```bash
kubectl create deployment php-apache --image=registry.k8s.io/hpa-example
kubectl set resources deployment php-apache --requests=cpu=200m --limits=cpu=500m
kubectl expose deployment php-apache --port=80
kubectl autoscale deployment php-apache --cpu-percent=50 --min=1 --max=10
sleep 45 && kubectl get hpa php-apache
```
> ✅ `TARGETS 0%/50%`. If it says `<unknown>`, wait another minute.

```bash
# terminal 1
kubectl get hpa php-apache --watch
# terminal 2
kubectl run load --rm -it --image=busybox --restart=Never -- \
  sh -c "while true; do wget -q -O- http://php-apache; done"
```
> ✅ Replicas climb. Stop the load and watch it scale down far more slowly — that asymmetry is deliberate.

Prove the dependency:
```bash
kubectl patch deployment php-apache --type=json \
  -p='[{"op":"remove","path":"/spec/template/spec/containers/0/resources/requests"}]'
sleep 60 && kubectl get hpa php-apache
```
> ✅ `TARGETS <unknown>/50%`. **No CPU request, no autoscaling.**

**Cleanup:** `kubectl delete hpa php-apache; kubectl delete deployment php-apache; kubectl delete svc php-apache`

---

## Lab 10 — RBAC least privilege, verified from a pod
**Level:** Advanced · **Time:** 25 min · **Lesson:** [28](../lesson.html?id=28-rbac)

```bash
kubectl create serviceaccount tester
SA=system:serviceaccount:lab:tester

kubectl auth can-i list pods   --as=$SA      # no
kubectl auth can-i get secrets --as=$SA      # no
```
> ✅ Default is **no permissions at all**.

```bash
kubectl create role pod-reader --verb=get,list,watch --resource=pods,pods/log
kubectl create rolebinding tester-reads --role=pod-reader --serviceaccount=lab:tester

kubectl auth can-i list pods    --as=$SA     # yes
kubectl auth can-i delete pods  --as=$SA     # no
kubectl auth can-i get secrets  --as=$SA     # no
kubectl auth can-i --list       --as=$SA
```

Verify it for real, from inside a pod:
```bash
kubectl run rbac-test --image=bitnami/kubectl:latest --restart=Never \
  --overrides='{"spec":{"serviceAccountName":"tester","containers":[{"name":"rbac-test","image":"bitnami/kubectl:latest","command":["sh","-c","echo PODS:; kubectl get pods; echo; echo SECRETS:; kubectl get secrets; sleep 300"]}]}}'
sleep 12 && kubectl logs rbac-test
```
> ✅ Pods listed, secrets `Forbidden`.

**Cleanup:** `kubectl delete pod rbac-test; kubectl delete rolebinding tester-reads; kubectl delete role pod-reader; kubectl delete sa tester`

---

## Lab 11 — Harden a workload until PSA accepts it
**Level:** Advanced · **Time:** 25 min · **Lesson:** [31](../lesson.html?id=31-pod-security)

```bash
kubectl run rooty --image=nginx --restart=Never
sleep 6
kubectl exec rooty -- id                                   # uid=0(root)
kubectl exec rooty -- sh -c "grep CapEff /proc/1/status"   # non-zero
```
> ✅ Root, with capabilities, and a writable filesystem.

```bash
kubectl apply -f ../manifests/07-security/01-securitycontext-hardened.yaml
sleep 10
kubectl exec hardened -- id                                   # uid=101
kubectl exec hardened -- sh -c "grep CapEff /proc/1/status"   # all zeroes
kubectl exec hardened -- sh -c "touch /etc/nope" 2>&1 | tail -1
kubectl exec hardened -- sh -c "touch /tmp/yes && echo '/tmp is writable'"
```
> ✅ `CapEff: 0000000000000000` — **zero capabilities**.

Now turn on enforcement:
```bash
kubectl create namespace psa-demo
kubectl label namespace psa-demo pod-security.kubernetes.io/enforce=restricted
kubectl -n psa-demo run bad --image=nginx --restart=Never
```
> ✅ Rejected, with a message listing **exactly** what to fix.

**Cleanup:** `kubectl delete pod rooty hardened --ignore-not-found; kubectl delete namespace psa-demo`

---

## Lab 12 — StatefulSet identity survives deletion
**Level:** Intermediate · **Time:** 20 min · **Lesson:** [19](../lesson.html?id=19-statefulsets)

```bash
kubectl apply -f ../manifests/02-workloads/03-statefulset.yaml
kubectl get pods -l app=demo-sts --watch     # Ctrl+C once all 3 are Running
kubectl get pods,pvc -l app=demo-sts
```
> ✅ Ordered startup: `demo-sts-0` becomes Ready **before** `-1` is created.

```bash
kubectl exec demo-sts-1 -- sh -c "echo 'written by the ORIGINAL demo-sts-1' >> /data/id.txt"
kubectl delete pod demo-sts-1
sleep 25
kubectl exec demo-sts-1 -- cat /data/id.txt
```
> ✅ Same name, **same data**. A Deployment could not do this.

```bash
kubectl run dns --rm -it --image=nicolaka/netshoot --restart=Never -- \
  sh -c "nslookup demo-sts-0.demo-sts; echo '---'; nslookup demo-sts"
```
> ✅ Per-pod DNS, plus the headless Service returning all three.

```bash
kubectl scale statefulset demo-sts --replicas=1
kubectl get pods,pvc -l app=demo-sts
```
> ✅ Pods gone, **all three PVCs remain**. That is the storage-leak trap.

**Cleanup:** `kubectl delete statefulset demo-sts; kubectl delete svc demo-sts; kubectl delete pvc -l app=demo-sts`

---

# Mini-projects

Longer, open-ended builds. No step-by-step commands — that is the point.

## Project 1 — A complete three-tier application
**Time:** 2–3 hours · **Level:** Intermediate

Build: a React/nginx frontend, a Python or Node API, and a Postgres StatefulSet.

**Requirements**
- Frontend and API as Deployments with 3 replicas each
- Postgres as a StatefulSet with a PVC
- One Ingress routing `/` to the frontend and `/api` to the API (with a rewrite)
- API config in a ConfigMap, database credentials in a Secret
- All three probes on every workload
- A migration Job that runs before the API deploys
- HPA on the API
- PDBs on everything with >1 replica
- NetworkPolicies: only the ingress controller may reach the frontend; only the API may reach Postgres

**Done when:** you can `kubectl delete namespace` and rebuild the whole thing from your manifests in under two minutes.

## Project 2 — A GitOps pipeline
**Time:** 3–4 hours · **Level:** Advanced

Build: Argo CD deploying Project 1 from a Git repository.

**Requirements**
- Separate repos for application code and manifests
- Kustomize base plus dev/staging/prod overlays
- An ApplicationSet generating one Application per environment
- `ignoreDifferences` on `/spec/replicas` so the HPA does not fight it
- Sync waves: namespace → database → migration → apps → ingress
- Secrets via Sealed Secrets or SOPS (never plaintext in Git)

**Done when:** a commit to the manifests repo deploys automatically, and a manual `kubectl scale` is reverted within minutes.

## Project 3 — Full observability
**Time:** 3–4 hours · **Level:** Advanced

Build: metrics, logs and traces for Project 1, with alerts you would actually page on.

**Requirements**
- kube-prometheus-stack, with a ServiceMonitor for your API
- Application metrics: request rate, error rate, latency **histogram** (not summary)
- Loki plus Promtail; structured JSON logs including `trace_id`
- Jaeger or Tempo with OpenTelemetry auto-instrumentation
- A Grafana dashboard showing the four golden signals
- Alerts on error rate and latency, each with a runbook link and a `for:` clause
- Bonus: multi-window burn-rate alerting against a 99.9% SLO

**Done when:** you can break the app, get paged, and go alert → dashboard → trace → log line in under two minutes.

## Project 4 — A miniature platform
**Time:** 4–6 hours · **Level:** Expert

Build: a catalog-driven deployment system, like [Lesson 46](../lesson.html?id=46-architecture-real).

**Requirements**
- One YAML entry per service, validated by a JSON Schema in CI
- A Helm library chart (or Kustomize components) rendering Deployment, Service, Ingress, HPA, PDB and NetworkPolicy
- Sensible defaults with per-service overrides
- A `security_context: true` style flag that expands to a full hardened context
- An ApplicationSet generating one Argo CD Application per catalog entry
- Onboarding a new service = one file, one pull request

**Done when:** adding a `securityContext` field to *every* service is a single commit — and you can show the diff proving it.

---

## When you are done

- **[Debugging Practice →](debugging-practice.md)** — fifteen broken clusters, no hints
- **[Interview Preparation →](../lesson.html?id=47-interview)** — 150+ questions with answers
- **[Interactive Playground →](../interactive/index.html)** — ten simulators

[🏠 All Lessons](../index.md)
