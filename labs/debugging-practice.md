# Debugging Practice

[← Labs](README.md) · [🏠 All Lessons](../index.md)

Fifteen broken clusters. Each one gives you a symptom and a manifest that reproduces it. **Diagnose before you expand the answer.**

> [!IMPORTANT]
> The skill being trained is not "know the fix" — it is **run the right command first**. For every exercise, decide what you would type *before* you type it.

**The method** (Lesson 37): work down the stack, stop at the first thing wrong.

```
1. Does the object exist?    kubectl get
2. Is the pod scheduled?     Pending?
3. Did the container start?  a Waiting reason?
4. Is it staying up?         RESTARTS
5. Is it Ready?              READY column
6. Is it reachable?          kubectl get endpointslices
7. Is it correct?            kubectl logs
```

Work in a scratch namespace:
```bash
kubectl create namespace debug
kubectl config set-context --current --namespace=debug
# cleanup at any point:
kubectl delete namespace debug && kubectl create namespace debug
```

---

## 1. The pod that never schedules

```bash
kubectl run ex1 --image=nginx \
  --overrides='{"spec":{"containers":[{"name":"ex1","image":"nginx","resources":{"requests":{"memory":"500Gi","cpu":"64"}}}]}}'
```
**Symptom:** stays `Pending` forever.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl describe pod ex1 | grep -A6 Events
```
```
Warning  FailedScheduling  0/3 nodes are available: 3 Insufficient cpu, 3 Insufficient memory.
```
**Cause:** the requests exceed any node's allocatable capacity.
**Fix:** request what you actually measured. Check headroom with `kubectl describe node | grep -A6 "Allocated resources"`.
**Remember:** the scheduler compares your **request** to remaining capacity — never to actual usage.
</details>

---

## 2. The image that will not pull

```bash
kubectl run ex2 --image=nginx:1.99-does-not-exist
```
**Symptom:** `ImagePullBackOff`.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl describe pod ex2 | grep -A6 "Failed"
```
Read the registry's exact words:
- `not found` / `manifest unknown` → the **tag is wrong**
- `unauthorized` → missing `imagePullSecrets`
- `no such host` → registry hostname or DNS
- `toomanyrequests` → Docker Hub rate limit

**On kind/minikube specifically:** a locally built image is not in the cluster's image store. `kind load docker-image myapp:v1 --name learn`.
</details>

---

## 3. The container that exits immediately

```bash
kubectl run ex3 --image=busybox --restart=Always -- /usr/bin/does-not-exist
```
**Symptom:** `CrashLoopBackOff`, restarts climbing.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl logs ex3                      # empty — the current container has not started
kubectl logs ex3 --previous           # THE command
kubectl describe pod ex3 | grep -A4 "Last State"
```
```
Exit Code: 127
```
**127 = command not found.** The binary is not in the image, or the path is wrong.
**Trick for containers that die too fast to inspect:** override the command so it stays alive, then look around:
```bash
kubectl run debug --image=busybox --restart=Never --command -- sleep 3600
kubectl exec -it debug -- sh
```
</details>

---

## 4. Running, but nobody gets served

```bash
kubectl create deployment ex4 --image=nginx:1.25 --replicas=2
kubectl expose deployment ex4 --port=80
kubectl patch deployment ex4 -p '{"spec":{"template":{"spec":{"containers":[{"name":"nginx","readinessProbe":{"httpGet":{"path":"/nope","port":80},"periodSeconds":2,"failureThreshold":2}}]}}}}'
```
**Symptom:** pods are `Running`, the Service returns nothing.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get pods -l app=ex4                                        # 0/2 READY
kubectl get endpointslices -l kubernetes.io/service-name=ex4       # empty
kubectl describe pod -l app=ex4 | grep -A3 Warning
```
**Cause:** the readiness probe points at a path that does not exist, so the pods are deliberately excluded from the EndpointSlice.
**Remember:** `Running` never means "working". **Read the READY column.**
</details>

---

## 5. The selector typo

```bash
kubectl create deployment ex5 --image=nginx:1.25
kubectl expose deployment ex5 --port=80
kubectl patch svc ex5 -p '{"spec":{"selector":{"app":"ex5-service"}}}'
```
**Symptom:** connection refused via the Service; the pods are healthy.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get endpointslices -l kubernetes.io/service-name=ex5   # <unset>
kubectl get svc ex5 -o jsonpath='{.spec.selector}{"\n"}'       # {"app":"ex5-service"}
kubectl get pods --show-labels                                  # app=ex5
```
**Cause:** the Service selects `app=ex5-service`; the pods are labelled `app=ex5`.
**Remember:** an empty EndpointSlice has exactly two causes — a selector mismatch, or pods not Ready.
</details>

---

## 6. The app that only answers itself

```bash
kubectl run ex6 --image=busybox --restart=Never -- \
  sh -c "while true; do echo -e 'HTTP/1.1 200 OK\n\nhi' | nc -l -s 127.0.0.1 -p 8080; done"
kubectl expose pod ex6 --port=80 --target-port=8080
```
**Symptom:** works via `kubectl exec ... curl localhost:8080`, fails through the Service.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl exec ex6 -- netstat -tlnp 2>/dev/null || kubectl exec ex6 -- ss -tlnp
```
```
LISTEN  127.0.0.1:8080
```
**Cause:** bound to the container-local loopback, so nothing outside the container's network namespace can reach it — including the kubelet's probes and kube-proxy.
**Fix:** bind `0.0.0.0`.
**Remember:** "works with exec, fails via Service" is the signature of this bug.
</details>

---

## 7. The missing ConfigMap

```bash
kubectl run ex7 --image=nginx --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"ex7","image":"nginx","envFrom":[{"configMapRef":{"name":"nonexistent"}}]}]}}'
```
**Symptom:** `CreateContainerConfigError`.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl describe pod ex7 | grep -A3 Warning
kubectl get cm
```
**Cause:** a referenced ConfigMap or Secret does not exist in this namespace.
**Note:** ConfigMaps are **namespaced** — one in `default` is invisible from `debug`.
**Tip:** add `optional: true` if a reference is genuinely optional.
</details>

---

## 8. The database that eats itself

```bash
kubectl apply -f ../manifests/01-pods/06-oomkill-demo.yaml
```
**Symptom:** restarts, and logs that end mid-sentence.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl describe pod oom-demo | grep -A4 "Last State"
```
```
Reason: OOMKilled   Exit Code: 137
```
**Cause:** the memory limit was exceeded and the kernel SIGKILLed the process.
**The tell:** logs stop **abruptly with no stack trace** — the kernel gives the process no chance to log anything.
**Fix:** raise the limit, fix the leak, or tune the runtime (`GOMEMLIMIT`, `MaxRAMPercentage`, `--max-old-space-size`).
</details>

---

## 9. Latency with no errors

```bash
kubectl run ex9 --image=polinux/stress --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"ex9","image":"polinux/stress","command":["stress"],"args":["--cpu","4"],"resources":{"requests":{"cpu":"100m"},"limits":{"cpu":"150m"}}}]}}'
```
**Symptom:** p99 latency tripled. CPU graphs look normal. No errors, no restarts, no events.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl exec ex9 -- cat /sys/fs/cgroup/cpu.stat 2>/dev/null || kubectl exec ex9 -- cat /sys/fs/cgroup/cpu/cpu.stat
```
```
nr_periods   4210
nr_throttled 4103      <- throttled in 97% of periods
```
**Cause:** **CPU throttling.** The container exhausts its CFS quota early in each 100ms window and is frozen for the rest.
**Why graphs look normal:** it *is* using its full quota. That is precisely the problem.
**In Prometheus:** `rate(container_cpu_cfs_throttled_seconds_total[5m]) / rate(container_cpu_cfs_periods_total[5m])`
</details>

---

## 10. The init container that blocks forever

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata: {name: ex10}
spec:
  initContainers:
    - name: wait
      image: busybox:1.36
      command: ["sh","-c","until nc -z nonexistent-service 5432; do echo waiting; sleep 3; done"]
  containers:
    - name: app
      image: nginx:1.25
EOF
```
**Symptom:** stuck at `Init:0/1` forever.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get pod ex10                            # Init:0/1
kubectl logs ex10 -c wait                       # -c names the INIT container
```
**Cause:** the init container is waiting for a dependency that does not exist. App containers were never created.
**Remember:** to read an init container's logs you must name it with `-c`. And init containers re-run from the beginning on every pod restart — which is exactly why migrations belong in a Job, not here.
</details>

---

## 11. A Deployment that only runs once

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: ex11-pvc}
spec:
  accessModes: [ReadWriteOnce]
  resources: {requests: {storage: 1Gi}}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: ex11}
spec:
  replicas: 3
  selector: {matchLabels: {app: ex11}}
  template:
    metadata: {labels: {app: ex11}}
    spec:
      containers:
        - name: app
          image: busybox:1.36
          command: ["sh","-c","sleep 3600"]
          volumeMounts: [{name: d, mountPath: /data}]
      volumes:
        - name: d
          persistentVolumeClaim: {claimName: ex11-pvc}
EOF
```
**Symptom:** one pod Running, the others stuck `ContainerCreating`.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl describe pod -l app=ex11 | grep -A3 "FailedAttachVolume\|Multi-Attach"
```
```
Multi-Attach error for volume "pvc-..." — Volume is already exclusively attached to one node
```
**Cause:** all three replicas share one `ReadWriteOnce` PVC, which is mountable by one **node** at a time.
**Fix:** a **StatefulSet with `volumeClaimTemplates`**, so each replica gets its own volume.
**Note:** on a single-node kind cluster they may all start — which itself demonstrates that RWO is a *node* constraint, not a pod one.
</details>

---

## 12. The whole namespace goes dark

```bash
kubectl create deployment ex12 --image=nginx:1.25
kubectl expose deployment ex12 --port=80
cat <<'EOF' | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: ex12-deny}
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
EOF
```
**Symptom:** every application reports "name or service not known".

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get netpol
kubectl describe netpol ex12-deny
kubectl run t --rm -it --image=nicolaka/netshoot --restart=Never -- nslookup ex12
```
**Cause:** a default-deny-egress policy blocks UDP/53 to CoreDNS, so every lookup fails.
**The tell:** the error mentions **name resolution**, never network policy.
**Fix:** apply the DNS allow rule — see [`07-networkpolicy-default-deny.yaml`](../manifests/03-networking/07-networkpolicy-default-deny.yaml).
**And check first:** if nothing changed at all, your CNI may not implement NetworkPolicy.
</details>

---

## 13. Config changed, nothing happened

```bash
kubectl create configmap ex13-cfg --from-literal=MODE=old
kubectl run ex13 --image=busybox --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"ex13","image":"busybox","command":["sh","-c","while true; do echo \"MODE=$MODE\"; sleep 10; done"],"envFrom":[{"configMapRef":{"name":"ex13-cfg"}}]}]}}'
sleep 6
kubectl patch configmap ex13-cfg -p '{"data":{"MODE":"new"}}'
sleep 20
kubectl logs ex13 --tail=2
```
**Symptom:** still prints `MODE=old`.

<details><summary><strong>Diagnose</strong></summary>

**Cause:** environment variables are handed to the process at exec time and **cannot change**. That is an operating-system property, not a Kubernetes limitation.
**Fixes:**
1. `kubectl rollout restart deployment/<name>`
2. Better: hash the config into a pod-template annotation, so any config change triggers a rollout automatically
3. Best with Kustomize: `configMapGenerator` appends a content hash to the ConfigMap *name*, doing this for free

**Also remember:** volume-mounted ConfigMaps *do* update — unless mounted with `subPath`, which never does.
</details>

---

## 14. Nothing can be evicted

```bash
kubectl create deployment ex14 --image=nginx:1.25 --replicas=2
kubectl create pdb ex14 --selector=app=ex14 --min-available=2
kubectl get pdb ex14
```
**Symptom:** `kubectl drain` hangs; the cluster autoscaler never removes a node.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get pdb ex14
```
```
ALLOWED DISRUPTIONS: 0
```
**Cause:** `minAvailable` equals the replica count, so **no pod may ever be voluntarily evicted**. Node upgrades hang, the autoscaler cannot consolidate, and the cluster slowly ossifies.
**Fix:** use a percentage.
```bash
kubectl patch pdb ex14 -p '{"spec":{"minAvailable":"50%"}}'
kubectl get pdb ex14        # ALLOWED DISRUPTIONS: 1
```
**Also add** `unhealthyPodEvictionPolicy: AlwaysAllow`, or a fully broken Deployment becomes undrainable too.
</details>

---

## 15. The namespace that will not die

```bash
kubectl create namespace ex15
# a finalizer whose controller does not exist
kubectl create configmap stuck -n ex15 --from-literal=k=v
kubectl patch configmap stuck -n ex15 -p '{"metadata":{"finalizers":["example.com/nonexistent-controller"]}}'
kubectl delete namespace ex15 --timeout=20s
```
**Symptom:** `Terminating` forever.

<details><summary><strong>Diagnose</strong></summary>

```bash
kubectl get namespace ex15 -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['status'])"
kubectl api-resources --verbs=list --namespaced -o name \
  | xargs -n1 kubectl get -n ex15 --ignore-not-found 2>/dev/null
```
**Cause:** an object still carries a finalizer, and the controller that would remove it is not running.
**Correct fix:** reinstall the controller so it cleans up properly.
**Last resort** (understand the cost — force-stripping finalizers orphans real cloud resources that keep billing you):
```bash
kubectl patch configmap stuck -n ex15 -p '{"metadata":{"finalizers":null}}' --type=merge
```
**Note:** `kubectl get all` does **not** include custom resources, which is why the culprit is often invisible at first.
</details>

---

## Cleanup

```bash
kubectl delete namespace debug ex15 --ignore-not-found --force --grace-period=0 2>/dev/null
kubectl create namespace debug
```

---

## Scoring yourself

| Score | Meaning |
|---|---|
| 13–15 without hints | You can debug Kubernetes. Go do [interview prep](../lesson.html?id=47-interview). |
| 9–12 | Solid. Re-read [Lesson 37](../lesson.html?id=37-troubleshooting) for the ones you missed. |
| 5–8 | Good progress. Work through the [Debugging Trainer](../interactive/troubleshoot.html) and retry. |
| Under 5 | Re-read the lessons behind each exercise — every answer links to one. |

**The single most valuable habit from all fifteen:** run `kubectl describe pod <name>` and **read the Events at the bottom** before forming a theory. That is where the answer usually already is.

---

[← Labs](README.md) · [🏠 All Lessons](../index.md) · [Debugging Trainer →](../interactive/troubleshoot.html)
