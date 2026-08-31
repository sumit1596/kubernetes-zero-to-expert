# kubectl Cheat Sheet

[🏠 All Lessons](../index.md) · [Glossary →](glossary.md)

Grouped by **what you are trying to do**, not alphabetically.

---

## Set-up (do this once)

```bash
# Aliases
alias k=kubectl
alias kgp='kubectl get pods'
alias kd='kubectl describe'
alias kl='kubectl logs'
alias kx='kubectl exec -it'
alias kaf='kubectl apply -f'
alias kns='kubectl config set-context --current --namespace'

# Tab completion — the single biggest speed win
source <(kubectl completion bash)        # or zsh
complete -o default -F __start_kubectl k

# Tools worth installing on day one
brew install kubectx      # kubectx = switch clusters, kubens = switch namespaces
brew install k9s          # a terminal UI for the whole cluster
brew install stern        # tail logs from many pods: stern checkout
```

> [!CAUTION]
> **Put your current context in your shell prompt** (`kube-ps1`, Starship). Running a destructive command against production because you forgot to switch contexts is a genuine, career-defining mistake that happens regularly. This is not optional hygiene.

---

## Where am I?

```bash
kubectl config current-context                    # WHICH CLUSTER — check this first
kubectl config get-contexts
kubectl config use-context <name>
kubectl config set-context --current --namespace=prod
kubectl config view --minify                      # just the current context
kubectl cluster-info
kubectl version
kubectl api-resources                             # every kind, with short names
kubectl api-versions
```

---

## Looking around

```bash
kubectl get pods                                  # current namespace
kubectl get pods -A                               # every namespace
kubectl get pods -o wide                          # + node, IP, nominated node
kubectl get pods --watch                          # live stream
kubectl get pods --show-labels
kubectl get all                                   # common resources here
kubectl get deploy,svc,ing -n prod
```

**Filtering:**
```bash
kubectl get pods -l app=web                       # label selector
kubectl get pods -l app=web,tier=backend          # AND
kubectl get pods -l 'env in (stage,prod)'         # set-based
kubectl get pods -l '!canary'                     # key absent
kubectl get pods --field-selector status.phase=Running
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded
kubectl get pods --sort-by=.status.startTime
```

---

## Why is it broken? (the four commands)

```bash
kubectl describe pod <name>                       # READ THE EVENTS AT THE BOTTOM
kubectl logs <pod>
kubectl logs <pod> --previous                     # the CRASHED container ← essential
kubectl get events --sort-by=.lastTimestamp | tail -30
```

**More logs:**
```bash
kubectl logs <pod> -c <container>                 # a specific container
kubectl logs <pod> -f --tail=100                  # follow
kubectl logs -l app=web --prefix --tail=50        # all pods of a service
kubectl logs <pod> --since=15m --timestamps
kubectl logs deployment/web --all-containers
stern web                                          # much nicer for many pods
```

**Cluster-wide triage:**
```bash
# everything not Running
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# the crash-loop leaderboard
kubectl get pods -A --sort-by=.status.containerStatuses[0].restartCount | tail -15

# recent warnings only
kubectl get events -A --field-selector type=Warning --sort-by=.lastTimestamp | tail -30

# what is actually consuming resources
kubectl top pod -A --sort-by=cpu | head -15
kubectl top node
```

---

## Getting inside

```bash
kubectl exec -it <pod> -- sh                      # the -- separates kubectl's flags
kubectl exec <pod> -c <container> -- env
kubectl exec <pod> -- ss -tlnp                    # what is it listening on?

# a debug container for images with NO SHELL (distroless)
kubectl debug -it <pod> --image=nicolaka/netshoot --target=<container>
kubectl debug <pod> -it --image=busybox --copy-to=<pod>-dbg --share-processes

# a shell on the NODE, without SSH
kubectl debug node/<node> -it --image=busybox
# then: chroot /host && journalctl -u kubelet --since "10 min ago"

# a throwaway network toolbox
kubectl run net --rm -it --image=nicolaka/netshoot --restart=Never -- bash

# copy files
kubectl cp <ns>/<pod>:/path/file ./local-file
kubectl cp ./local-file <ns>/<pod>:/tmp/

# tunnel a service to your laptop
kubectl port-forward svc/web 8080:80
kubectl port-forward pod/web-abc 8080:8000
```

---

## Creating and changing

```bash
kubectl apply -f app.yaml                         # ALWAYS use apply, not create
kubectl apply -f ./manifests/
kubectl apply -k ./overlays/prod                  # kustomize
kubectl delete -f app.yaml
kubectl edit deployment web                       # opens $EDITOR, applies on save
kubectl scale deployment web --replicas=5
kubectl set image deployment/web nginx=nginx:1.27
kubectl set resources deployment web --requests=cpu=200m,memory=512Mi
kubectl label pod web env=prod --overwrite
kubectl label pod web env-                        # remove (trailing minus)
kubectl annotate deployment web kubernetes.io/change-cause="v2.3.1 — PROJ-1421"
kubectl patch svc web -p '{"spec":{"selector":{"app":"green"}}}'
```

**Generate manifests without touching the cluster** — the professional shortcut:
```bash
kubectl create deployment web --image=nginx:1.27 --dry-run=client -o yaml > web.yaml
kubectl create service clusterip web --tcp=80:8080 --dry-run=client -o yaml
kubectl create configmap cfg --from-file=config.json --dry-run=client -o yaml
kubectl create secret generic s --from-literal=k=v --dry-run=client -o yaml
kubectl create job j --from=cronjob/nightly                    # run a CronJob NOW
kubectl create role r --verb=get,list --resource=pods --dry-run=client -o yaml
```

**Validate before applying:**
```bash
kubectl apply -f app.yaml --dry-run=server        # FULL validation, changes nothing
kubectl diff -f app.yaml                          # what would change
kubectl diff -k ./overlays/prod
```

---

## Releases

```bash
kubectl rollout status deployment/web --timeout=5m   # non-zero exit on failure
kubectl rollout history deployment/web
kubectl rollout history deployment/web --revision=3
kubectl rollout undo deployment/web
kubectl rollout undo deployment/web --to-revision=3
kubectl rollout restart deployment/web            # restart all pods, same image
kubectl rollout pause deployment/web
kubectl rollout resume deployment/web
```

---

## Output formats

```bash
kubectl get pod web -o yaml
kubectl get pod web -o json
kubectl get pods -o name                          # pod/web-1 — great for piping

# one field
kubectl get pod web -o jsonpath='{.status.podIP}{"\n"}'
kubectl get pod web -o jsonpath='{.spec.containers[0].image}{"\n"}'
kubectl get pod web -o jsonpath='{.status.qosClass}{"\n"}'

# your own table
kubectl get pods -o custom-columns=\
NAME:.metadata.name,\
NODE:.spec.nodeName,\
STATUS:.status.phase,\
IMAGE:.spec.containers[0].image
```

**One-liners worth keeping:**
```bash
# every image running in the cluster
kubectl get pods -A -o jsonpath='{range .items[*]}{.spec.containers[*].image}{"\n"}{end}' | sort -u

# every single-replica Deployment (potential SPOFs)
kubectl get deploy -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,R:.spec.replicas | awk '$3==1'

# BestEffort pods — invisible to the scheduler, first to be evicted
kubectl get pods -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,QOS:.status.qosClass | grep BestEffort

# which zones are my nodes in?
kubectl get nodes -L topology.kubernetes.io/zone

# LoadBalancer Services (each one a monthly bill)
kubectl get svc -A --field-selector spec.type=LoadBalancer

# orphaned PersistentVolumes
kubectl get pv --field-selector status.phase=Available
kubectl get pv --field-selector status.phase=Released
```

---

## Networking

```bash
kubectl get svc
kubectl get endpointslices -l kubernetes.io/service-name=web   # ← check FIRST
kubectl get ingress
kubectl describe ingress <name>
kubectl get netpol -A
kubectl get svc <name> -o jsonpath='{.spec.selector}{"\n"}'

# test from inside the cluster
kubectl run net --rm -it --image=nicolaka/netshoot --restart=Never -- bash
#   nslookup web
#   curl -v http://web:80              # via the Service
#   curl -v http://10.244.1.7:8000     # DIRECT to the pod — isolates the layer
```

---

## Storage

```bash
kubectl get pvc
kubectl get pv
kubectl get storageclass
kubectl describe pvc <name>
kubectl get volumeattachment

# expand a volume (grow only, never shrink)
kubectl patch pvc <name> -p '{"spec":{"resources":{"requests":{"storage":"50Gi"}}}}'

# a Released PV will not re-bind until you clear the stale claimRef
kubectl patch pv <name> -p '{"spec":{"claimRef":null}}'
```

---

## Nodes

```bash
kubectl get nodes -o wide
kubectl describe node <name>                      # conditions, capacity, events
kubectl top node
kubectl get pods -A -o wide --field-selector spec.nodeName=<node>

# maintenance: cordon -> drain -> work -> uncordon
kubectl cordon <node>
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
kubectl uncordon <node>

kubectl taint node <node> key=value:NoSchedule
kubectl taint node <node> key=value:NoSchedule-   # remove
kubectl label node <node> disktype=ssd
```

---

## Security

```bash
kubectl auth can-i create deployments -n prod
kubectl auth can-i --list -n prod
kubectl auth can-i get secrets -n prod --as=system:serviceaccount:prod:checkout
kubectl auth can-i list pods -n prod --as=alice --as-group=developers
kubectl auth whoami

kubectl get roles,rolebindings -n prod
kubectl get clusterroles,clusterrolebindings
kubectl describe clusterrole edit
kubectl create token <serviceaccount> --duration=1h

# who has cluster-admin?
kubectl get clusterrolebindings -o json | python3 -c "
import json,sys
for b in json.load(sys.stdin)['items']:
    if b['roleRef']['name']=='cluster-admin':
        print(b['metadata']['name'], [s.get('name') for s in b.get('subjects') or []])"
```

---

## Deleting

```bash
kubectl delete pod <name>
kubectl delete deployment web
kubectl delete -f app.yaml
kubectl delete pods -l app=web
kubectl delete namespace scratch                  # everything inside it
kubectl delete pods --field-selector status.phase=Failed -A   # clean up Evicted

# cascade behaviour
kubectl delete rs <name> --cascade=orphan         # keep the pods running
kubectl delete rs <name> --cascade=foreground     # children first

# LAST RESORT ONLY
kubectl delete pod <name> --grace-period=0 --force
```

> [!CAUTION]
> `--force --grace-period=0` removes the pod object without confirming the container stopped. On a StatefulSet member with an attached volume this can produce **two pods writing to the same disk** — real data corruption. Stateless pods only, unless the node is genuinely dead.

---

## Waiting (for scripts and CI)

```bash
kubectl wait --for=condition=ready pod -l app=web --timeout=120s
kubectl wait --for=condition=available deployment/web --timeout=300s
kubectl wait --for=condition=complete job/migrate --timeout=600s
kubectl wait --for=delete pod/web --timeout=60s
kubectl rollout status deployment/web --timeout=10m    # exits non-zero on failure
```

---

## Numbers worth memorising

| Thing | Value |
|---|---|
| Default `terminationGracePeriodSeconds` | 30 |
| Default `restartPolicy` | `Always` |
| Max ConfigMap / Secret size | 1 MiB |
| Default max pods per node | 110 (far lower on small AWS instances) |
| NodePort range | 30000–32767 |
| kubectl version skew | ±1 minor |
| HPA sync interval / tolerance | 15s / 10% |
| Kubelet heartbeat | 10s |
| Node marked NotReady after | ~40s |
| Pod eviction after NotReady | 300s (so ~5.5 min total) |
| CrashLoop backoff cap | 5 minutes |
| Container log rotation | 10 MB, 5 files |
| Default `revisionHistoryLimit` | 10 |
| Default `progressDeadlineSeconds` | 600 |
| Job default `backoffLimit` | 6 |

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Clean exit |
| 1 | Application error |
| **137** | SIGKILL — usually **OOMKilled** |
| 143 | SIGTERM — normal shutdown |
| 127 | Command not found |
| 126 | Found but not executable |
| 139 | Segfault |

## Pod states → first command

| State | Run this |
|---|---|
| `Pending` | `kubectl describe pod` → Events |
| `ImagePullBackOff` | `kubectl describe pod` → the registry's exact error |
| `CrashLoopBackOff` | `kubectl logs <pod> --previous` |
| `CreateContainerConfigError` | `kubectl get cm,secret` |
| `Running` + `0/1 READY` | `kubectl describe pod` → Readiness |
| `Terminating` forever | check finalizers and grace period |
| `Evicted` | `kubectl describe node` → Conditions |
| `OOMKilled` | `kubectl describe pod` → Last State |

## HTTP errors from an ingress

| Code | Meaning |
|---|---|
| 404 | No Ingress rule matched the host/path |
| **503** | **Service has no endpoints** — a Kubernetes problem |
| **502** | **Backend refused/reset** — an application problem |
| 413 | `proxy-body-size` too small (default is only 1m) |
| 504 | Backend too slow |

---

[🏠 All Lessons](../index.md) · [Glossary →](glossary.md) · [Troubleshooting Lesson →](../lesson.html?id=37-troubleshooting)
