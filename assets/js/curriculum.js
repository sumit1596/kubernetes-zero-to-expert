/* ============================================================
   curriculum.js — single source of truth for the whole guide.
   index.html builds its cards from this; lesson.html builds
   breadcrumbs, prev/next and the reading order from this.
   Add a lesson here and it appears everywhere automatically.
   ============================================================ */

const LEVELS = [
  { id: 'beginner',     name: 'Beginner',     tag: 'b',
    blurb: 'Zero assumptions. What containers are, why Kubernetes exists, and how to run your first pod.' },
  { id: 'intermediate', name: 'Intermediate', tag: 'i',
    blurb: 'Real applications: traffic, config, storage, health, scheduling and safe releases.' },
  { id: 'advanced',     name: 'Advanced',     tag: 'a',
    blurb: 'Scaling, security, packaging and observability — the things that separate hobby from production.' },
  { id: 'expert',       name: 'Expert',       tag: 'e',
    blurb: 'How large fleets are actually run: HA, DR, cost, multi-env, and a real 279-service case study.' },
];

const LESSONS = [
  /* ---------------- BEGINNER ---------------- */
  { id:'01-why-kubernetes', lvl:'beginner', min:14,
    title:'Why Kubernetes Exists',
    desc:'The pain that created Kubernetes — told through a pizza shop that grew too fast.',
    file:'lessons/01-beginner/01-why-kubernetes.md',
    tags:['history','concepts','orchestration'] },

  { id:'02-containers-docker', lvl:'beginner', min:22,
    title:'Containers & Docker Basics',
    desc:'Images, layers, registries and why "it works on my machine" finally stopped being a problem.',
    file:'lessons/01-beginner/02-containers-docker.md',
    tags:['docker','images','containers','registry'] },

  { id:'03-yaml', lvl:'beginner', min:16,
    title:'YAML — The Language of Kubernetes',
    desc:'Indentation, lists, maps, multi-line strings, and the five YAML traps that bite everyone.',
    file:'lessons/01-beginner/03-yaml.md',
    tags:['yaml','syntax','manifests'] },

  { id:'04-architecture', lvl:'beginner', min:20,
    title:'Kubernetes Architecture',
    desc:'Cluster, node, pod, container — and the control plane that keeps them all honest.',
    file:'lessons/01-beginner/04-architecture.md',
    demo:'interactive/architecture.html',
    tags:['architecture','cluster','nodes','control plane'] },

  { id:'05-control-plane', lvl:'beginner', min:24,
    title:'Control Plane Deep Dive',
    desc:'API server, etcd, scheduler and controller manager — follow one request through all four.',
    file:'lessons/01-beginner/05-control-plane.md',
    demo:'interactive/architecture.html',
    tags:['api server','etcd','scheduler','controller manager'] },

  { id:'06-worker-nodes', lvl:'beginner', min:18,
    title:'Worker Nodes: kubelet, kube-proxy, runtime',
    desc:'What actually runs on the machine that runs your code.',
    file:'lessons/01-beginner/06-worker-nodes.md',
    tags:['kubelet','kube-proxy','containerd','cri'] },

  { id:'07-first-cluster', lvl:'beginner', min:26,
    title:'Your First Cluster + kubectl',
    desc:'Install kind, create a cluster, and learn the 20 kubectl commands you will use forever.',
    file:'lessons/01-beginner/07-first-cluster.md',
    lab:true,
    tags:['kubectl','kind','minikube','setup'] },

  { id:'08-pods', lvl:'beginner', min:24,
    title:'Pods — The Atom of Kubernetes',
    desc:'Why a pod is not a container, multi-container patterns, and the full pod lifecycle.',
    file:'lessons/01-beginner/08-pods.md',
    demo:'interactive/pod-lifecycle.html',
    tags:['pods','sidecar','init containers','lifecycle'] },

  { id:'09-replicasets', lvl:'beginner', min:14,
    title:'ReplicaSets — Keeping N Copies Alive',
    desc:'The controller loop that makes self-healing real, and why you never create one by hand.',
    file:'lessons/01-beginner/09-replicasets.md',
    tags:['replicaset','controller','self-healing'] },

  { id:'10-deployments', lvl:'beginner', min:22,
    title:'Deployments',
    desc:'The workload object you will use 90% of the time — plus its full YAML, line by line.',
    file:'lessons/01-beginner/10-deployments.md',
    tags:['deployment','rollout','replicas'] },

  { id:'11-services', lvl:'beginner', min:26,
    title:'Services & Cluster Networking',
    desc:'Pods die and change IP. Services are the stable address that makes that survivable.',
    file:'lessons/01-beginner/11-services.md',
    demo:'interactive/networking.html',
    tags:['service','clusterip','nodeport','loadbalancer','dns','endpoints'] },

  { id:'12-namespaces', lvl:'beginner', min:13,
    title:'Namespaces',
    desc:'Virtual clusters inside one cluster — and the naming rules that trip up beginners.',
    file:'lessons/01-beginner/12-namespaces.md',
    tags:['namespace','quota','isolation'] },

  { id:'13-labels-selectors', lvl:'beginner', min:16,
    title:'Labels, Selectors & Annotations',
    desc:'The string-matching glue that connects every object in Kubernetes to every other one.',
    file:'lessons/01-beginner/13-labels-selectors.md',
    tags:['labels','selectors','annotations'] },

  /* ---------------- INTERMEDIATE ---------------- */
  { id:'14-ingress', lvl:'intermediate', min:24,
    title:'Ingress — HTTP Routing at the Edge',
    desc:'One load balancer, hundreds of services. Hosts, paths, TLS, rewrites and controllers.',
    file:'lessons/02-intermediate/14-ingress.md',
    demo:'interactive/networking.html',
    tags:['ingress','nginx','tls','routing'] },

  { id:'15-configmaps', lvl:'intermediate', min:18,
    title:'ConfigMaps',
    desc:'Get configuration out of your image — env vars, files, subPath, and the reload gotcha.',
    file:'lessons/02-intermediate/15-configmaps.md',
    tags:['configmap','config','env'] },

  { id:'16-secrets', lvl:'intermediate', min:20,
    title:'Secrets (and why base64 is not encryption)',
    desc:'Secret types, encryption at rest, external secret stores, and how to stop leaking them.',
    file:'lessons/02-intermediate/16-secrets.md',
    tags:['secrets','vault','encryption','security'] },

  { id:'17-volumes', lvl:'intermediate', min:20,
    title:'Volumes',
    desc:'emptyDir, hostPath, projected volumes — where container data actually lives.',
    file:'lessons/02-intermediate/17-volumes.md',
    tags:['volumes','emptydir','hostpath','storage'] },

  { id:'18-pv-pvc', lvl:'intermediate', min:24,
    title:'PersistentVolumes, PVCs & StorageClasses',
    desc:'The claim-check pattern for storage, dynamic provisioning, and access modes explained.',
    file:'lessons/02-intermediate/18-pv-pvc.md',
    demo:'interactive/storage.html',
    tags:['pv','pvc','storageclass','csi','ebs'] },

  { id:'19-statefulsets', lvl:'intermediate', min:22,
    title:'StatefulSets',
    desc:'Stable names, stable disks, ordered rollout — for databases and anything with identity.',
    file:'lessons/02-intermediate/19-statefulsets.md',
    tags:['statefulset','database','headless service','ordinal'] },

  { id:'20-daemonsets', lvl:'intermediate', min:15,
    title:'DaemonSets',
    desc:'One pod per node: log shippers, metrics agents, CNI plugins and node-level tooling.',
    file:'lessons/02-intermediate/20-daemonsets.md',
    tags:['daemonset','logging','node agent','fluentd'] },

  { id:'21-jobs-cronjobs', lvl:'intermediate', min:20,
    title:'Jobs & CronJobs',
    desc:'Run-to-completion work: migrations, batch imports, and scheduled tasks that must not double-fire.',
    file:'lessons/02-intermediate/21-jobs-cronjobs.md',
    tags:['job','cronjob','batch','migration'] },

  { id:'22-resources', lvl:'intermediate', min:24,
    title:'Resource Requests, Limits & QoS',
    desc:'The single most misunderstood topic in Kubernetes — CPU throttling, OOMKill and QoS classes.',
    file:'lessons/02-intermediate/22-resources.md',
    demo:'interactive/scheduler.html',
    tags:['requests','limits','cpu','memory','oomkilled','qos'] },

  { id:'23-probes', lvl:'intermediate', min:22,
    title:'Probes: Liveness, Readiness, Startup',
    desc:'Three probes, three completely different jobs. Get this wrong and you cause your own outage.',
    file:'lessons/02-intermediate/23-probes.md',
    demo:'interactive/probes.html',
    tags:['liveness','readiness','startup','health check'] },

  { id:'24-rollouts', lvl:'intermediate', min:22,
    title:'Rolling Updates & Rollbacks',
    desc:'maxSurge, maxUnavailable, revision history — and how to undo a bad release in 5 seconds.',
    file:'lessons/02-intermediate/24-rollouts.md',
    demo:'interactive/rollout.html',
    tags:['rollout','rollback','strategy','canary','blue-green'] },

  { id:'25-scheduling', lvl:'intermediate', min:26,
    title:'Scheduling: Affinity, Taints & Spread',
    desc:'How pods choose nodes — nodeSelector, affinity, taints/tolerations, topology spread.',
    file:'lessons/02-intermediate/25-scheduling.md',
    demo:'interactive/scheduler.html',
    tags:['scheduling','affinity','taints','tolerations','topology spread','spot'] },

  /* ---------------- ADVANCED ---------------- */
  { id:'26-hpa', lvl:'advanced', min:24,
    title:'Horizontal Pod Autoscaling',
    desc:'The HPA formula, custom metrics, scaling behaviour, and why your HPA is flapping.',
    file:'lessons/03-advanced/26-hpa.md',
    demo:'interactive/hpa.html',
    tags:['hpa','autoscaling','metrics server','custom metrics'] },

  { id:'27-autoscaling-more', lvl:'advanced', min:24,
    title:'VPA, Cluster Autoscaler, Karpenter & KEDA',
    desc:'Scaling the pods, the nodes, and scaling on queue depth instead of CPU.',
    file:'lessons/03-advanced/27-autoscaling-more.md',
    tags:['vpa','cluster autoscaler','karpenter','keda','sqs','kafka'] },

  { id:'28-rbac', lvl:'advanced', min:26,
    title:'RBAC — Who Can Do What',
    desc:'Verbs, resources, Roles vs ClusterRoles, bindings, and how to debug "Forbidden".',
    file:'lessons/03-advanced/28-rbac.md',
    demo:'interactive/rbac.html',
    tags:['rbac','role','rolebinding','authorization','can-i'] },

  { id:'29-serviceaccounts', lvl:'advanced', min:20,
    title:'ServiceAccounts & Cloud Identity (IRSA)',
    desc:'How a pod proves who it is — to the API server and to AWS/GCP/Azure.',
    file:'lessons/03-advanced/29-serviceaccounts.md',
    tags:['serviceaccount','irsa','oidc','workload identity','token'] },

  { id:'30-network-policies', lvl:'advanced', min:22,
    title:'Network Policies',
    desc:'Default-allow is the real default. Here is how to build a zero-trust pod network.',
    file:'lessons/03-advanced/30-network-policies.md',
    tags:['networkpolicy','cni','calico','zero trust','firewall'] },

  { id:'31-pod-security', lvl:'advanced', min:26,
    title:'Pod Security: securityContext & Admission',
    desc:'runAsNonRoot, dropped capabilities, seccomp, read-only root — the exact hardening this repo ships.',
    file:'lessons/03-advanced/31-pod-security.md',
    tags:['securitycontext','psa','seccomp','capabilities','nonroot'] },

  { id:'32-helm', lvl:'advanced', min:28,
    title:'Helm — Basics to Advanced',
    desc:'Charts, values, templates, hooks, subcharts, library charts and release management.',
    file:'lessons/03-advanced/32-helm.md',
    tags:['helm','charts','templating','values','release'] },

  { id:'33-kustomize', lvl:'advanced', min:20,
    title:'Kustomize',
    desc:'Bases, overlays and patches — templating without templates. When to pick it over Helm.',
    file:'lessons/03-advanced/33-kustomize.md',
    tags:['kustomize','overlays','patches','bases'] },

  { id:'34-logging', lvl:'advanced', min:20,
    title:'Observability I — Logs',
    desc:'stdout, node agents, structured logs, and why your logs vanish when a pod restarts.',
    file:'lessons/03-advanced/34-logging.md',
    tags:['logs','fluentd','fluent-bit','loki','elasticsearch'] },

  { id:'35-metrics', lvl:'advanced', min:28,
    title:'Observability II — Prometheus & Grafana',
    desc:'The pull model, PromQL you will actually use, exporters, recording rules and alerts.',
    file:'lessons/03-advanced/35-metrics.md',
    tags:['prometheus','grafana','promql','metrics','alertmanager'] },

  { id:'36-tracing', lvl:'advanced', min:18,
    title:'Observability III — Tracing & SLOs',
    desc:'OpenTelemetry, spans, context propagation, and turning signals into service objectives.',
    file:'lessons/03-advanced/36-tracing.md',
    tags:['tracing','opentelemetry','jaeger','slo','sli'] },

  { id:'37-troubleshooting', lvl:'advanced', min:34,
    title:'Troubleshooting Kubernetes',
    desc:'A decision tree for every pod state, plus 20 real failures with their exact fixes.',
    file:'lessons/03-advanced/37-troubleshooting.md',
    demo:'interactive/troubleshoot.html',
    tags:['debug','crashloopbackoff','imagepullbackoff','pending','oomkilled'] },

  { id:'38-cicd', lvl:'advanced', min:24,
    title:'CI/CD with Kubernetes',
    desc:'Build, scan, push, deploy — pipeline anatomy, image tagging strategy and safe promotion.',
    file:'lessons/03-advanced/38-cicd.md',
    tags:['ci/cd','jenkins','github actions','pipeline','image tags'] },

  { id:'39-gitops', lvl:'advanced', min:24,
    title:'GitOps: Argo CD, Flux & Devtron',
    desc:'Git as the only source of truth. Pull vs push, drift detection, sync waves and app-of-apps.',
    file:'lessons/03-advanced/39-gitops.md',
    tags:['gitops','argocd','flux','devtron','drift'] },

  /* ---------------- EXPERT ---------------- */
  { id:'40-production-patterns', lvl:'expert', min:28,
    title:'Production Deployment Patterns',
    desc:'PDBs, anti-affinity, graceful shutdown, preStop hooks, and the pre-flight checklist.',
    file:'lessons/04-expert/40-production-patterns.md',
    tags:['pdb','anti-affinity','graceful shutdown','prestop','checklist'] },

  { id:'41-high-availability', lvl:'expert', min:24,
    title:'High Availability',
    desc:'HA control plane, etcd quorum, multi-AZ, and where single points of failure actually hide.',
    file:'lessons/04-expert/41-high-availability.md',
    tags:['ha','etcd','quorum','multi-az','failure domain'] },

  { id:'42-disaster-recovery', lvl:'expert', min:24,
    title:'Disaster Recovery',
    desc:'RTO/RPO, etcd backups, Velero, cluster rebuild, and testing the restore you never tested.',
    file:'lessons/04-expert/42-disaster-recovery.md',
    tags:['dr','backup','velero','etcd','rto','rpo'] },

  { id:'43-cost', lvl:'expert', min:26,
    title:'Cost Optimization',
    desc:'Right-sizing, spot, bin-packing, night scaling, scale-to-zero — where the money leaks.',
    file:'lessons/04-expert/43-cost.md',
    tags:['finops','spot','right-sizing','karpenter','scale to zero'] },

  { id:'44-multi-env', lvl:'expert', min:22,
    title:'Multi-Environment: dev, stage, prod',
    desc:'Four models compared, promotion flows, config divergence, and keeping envs honest.',
    file:'lessons/04-expert/44-multi-env.md',
    tags:['environments','promotion','staging','parity'] },

  { id:'45-security-hardening', lvl:'expert', min:28,
    title:'End-to-End Security Hardening',
    desc:'Image scanning, admission control, supply chain, secrets, runtime and audit — one pass.',
    file:'lessons/04-expert/45-security-hardening.md',
    tags:['trivy','opa','kyverno','admission','supply chain','sbom','audit'] },

  { id:'46-architecture-real', lvl:'expert', min:30,
    title:'Real-World Architecture Case Study',
    desc:'A 279-service EKS platform, dissected: catalog → template → render → apply.',
    file:'lessons/04-expert/46-architecture-real.md',
    tags:['case study','eks','ansible','platform engineering','scale'] },

  { id:'47-interview', lvl:'expert', min:45,
    title:'Interview Preparation',
    desc:'150+ questions from "what is a pod" to "design a multi-region platform" — with answers.',
    file:'lessons/04-expert/47-interview.md',
    tags:['interview','questions','ckad','cka','scenarios'] },
];

/* Extra destinations that are not sequential lessons */
const EXTRAS = [
  { title:'Interactive Playground', file:'interactive/index.html',
    desc:'Ten animated simulators for the concepts that are hardest to picture.', icon:'🎮' },
  { title:'Hands-On Labs',          file:'labs/README.md',
    desc:'Twelve guided labs plus four mini-projects you build end to end.',      icon:'🧪' },
  { title:'Quizzes',                file:'quizzes/index.html',
    desc:'Self-marking quizzes per level, with an explanation for every answer.', icon:'❓' },
  { title:'Debugging Practice',     file:'labs/debugging-practice.md',
    desc:'Fifteen broken clusters. Your job is to find out why.',                 icon:'🔧' },
  { title:'kubectl Cheat Sheet',    file:'reference/cheatsheet.md',
    desc:'Every command worth memorising, grouped by what you are trying to do.', icon:'⌨️' },
  { title:'Glossary',               file:'reference/glossary.md',
    desc:'180 terms in plain English, from Admission Controller to Workload.',    icon:'📖' },
  { title:'Runnable Manifests',     file:'manifests/README.md',
    desc:'Sixty commented YAML files you can kubectl apply right now.',           icon:'📦' },
  { title:'Repo Case Study',        file:'case-study/README.md',
    desc:'How the reference production platform in this repo really works.',      icon:'🏭' },
];

/* Helpers shared by index.html and lesson.html */
function lessonIndex(id)  { return LESSONS.findIndex(l => l.id === id); }
function byLevel(levelId) { return LESSONS.filter(l => l.lvl === levelId); }
function levelOf(id)      { return LEVELS.find(v => v.id === id); }
function totalMinutes()   { return LESSONS.reduce((a, l) => a + l.min, 0); }

if (typeof module !== 'undefined') {
  module.exports = { LEVELS, LESSONS, EXTRAS, lessonIndex, byLevel, levelOf, totalMinutes };
}
