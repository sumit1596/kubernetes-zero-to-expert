# Lesson 38 — CI/CD with Kubernetes

[← Previous: Troubleshooting](37-troubleshooting.md) · [All Lessons](../../index.md) · [Next: GitOps →](39-gitops.md)

---

> **In one sentence:** CI proves your change is good and produces an immutable image; CD gets that exact image running in production without anyone typing `kubectl`.

**What you will learn**

- The pipeline stages, and what belongs in each
- Image tagging that makes rollbacks possible
- Deployment from CI, safely
- The permissions a pipeline should have

---

## The pipeline

```
  commit
    │
    ▼
 ┌─────────────────────────────────────────────────────────┐
 │ CI                                                      │
 │  lint → test → build image → scan → push → tag          │
 └───────────────────────┬─────────────────────────────────┘
                         ▼
 ┌─────────────────────────────────────────────────────────┐
 │ CD                                                      │
 │  render manifests → validate → deploy to staging        │
 │   → smoke test → promote to prod → verify → notify      │
 └─────────────────────────────────────────────────────────┘
```

**The rule that matters:** CI produces **one immutable artefact**, and CD moves *that same artefact* through environments. If staging and production build separately, you did not test what you shipped.

---

## Image tagging

| Strategy | Example | Verdict |
|---|---|---|
| `latest` | `app:latest` | ❌ Never. Not reproducible, and `apply` becomes a no-op. |
| Semver | `app:2.3.1` | ✅ Good for releases; needs a version-bump process |
| Git SHA | `app:a3f9c21` | ✅ **Best default** — exact, automatic, traceable |
| Branch + SHA | `app:main-a3f9c21` | ✅ Readable and exact |
| Digest | `app@sha256:...` | ✅ Strongest guarantee; unreadable |

Tag with several at once:

```bash
SHA=$(git rev-parse --short HEAD)
docker build -t "$REG/app:$SHA" -t "$REG/app:main" .
docker push "$REG/app:$SHA"
docker push "$REG/app:main"
# deploy by SHA, never by "main"
```

> [!IMPORTANT]
> **Deploy by an immutable tag, always.** With `:latest` or a branch tag, `kubectl apply` sees no change in the pod template and performs **no rollout at all** — your deploy silently does nothing. Worse, two pods created at different times under the same tag can be running different code, which makes debugging impossible.

---

## A complete GitHub Actions pipeline

```yaml
name: build-and-deploy
on:
  push:
    branches: [main]

env:
  REGISTRY: ${{ secrets.ECR_REGISTRY }}
  IMAGE: checkout

jobs:
  # ---------------------------------------------------------
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: {python-version: '3.11', cache: pip}
      - run: pip install -r requirements-dev.txt
      - run: ruff check .
      - run: pytest --cov=app --cov-fail-under=80

  # ---------------------------------------------------------
  validate-manifests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Render and lint manifests
        run: |
          kubectl kustomize overlays/prod > /tmp/rendered.yaml
          # schema validation without a cluster
          docker run --rm -v /tmp:/data ghcr.io/yannh/kubeconform:latest \
            -strict -summary /data/rendered.yaml
      - name: Policy checks
        run: |
          docker run --rm -v "$PWD":/project zegl/kube-score:latest \
            score /tmp/rendered.yaml || true

  # ---------------------------------------------------------
  build:
    needs: [test, validate-manifests]
    runs-on: ubuntu-latest
    permissions:
      id-token: write            # OIDC to AWS — no static keys
      contents: read
    outputs:
      digest: ${{ steps.push.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_ROLE_ARN }}
          aws-region: ap-south-1

      - uses: aws-actions/amazon-ecr-login@v2

      - uses: docker/setup-buildx-action@v3

      - name: Build and push
        id: push
        uses: docker/build-push-action@v5
        with:
          context: .
          push: true
          tags: |
            ${{ env.REGISTRY }}/${{ env.IMAGE }}:${{ github.sha }}
            ${{ env.REGISTRY }}/${{ env.IMAGE }}:main
          cache-from: type=gha
          cache-to: type=gha,mode=max
          provenance: true          # SLSA attestation

      - name: Scan the image
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: ${{ env.REGISTRY }}/${{ env.IMAGE }}:${{ github.sha }}
          severity: CRITICAL,HIGH
          exit-code: '1'            # FAIL the build on findings
          ignore-unfixed: true      # do not block on CVEs with no patch

  # ---------------------------------------------------------
  deploy-staging:
    needs: build
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: ap-south-1
      - run: aws eks update-kubeconfig --name staging-cluster

      - name: Run migrations first
        run: |
          sed "s|IMAGE_TAG|${{ github.sha }}|g" k8s/migration-job.yaml \
            | kubectl apply -n staging -f -
          kubectl wait -n staging --for=condition=complete \
            job/migrate-${{ github.sha }} --timeout=600s

      - name: Deploy
        run: |
          cd overlays/staging
          kustomize edit set image checkout=${{ env.REGISTRY }}/${{ env.IMAGE }}:${{ github.sha }}
          kubectl apply -k .
          kubectl rollout status deployment/checkout -n staging --timeout=10m

      - name: Smoke test
        run: |
          kubectl run smoke-${{ github.run_id }} -n staging --rm -i --restart=Never \
            --image=curlimages/curl:latest -- \
            curl -fsS --max-time 10 http://checkout/healthz

  # ---------------------------------------------------------
  deploy-prod:
    needs: deploy-staging
    runs-on: ubuntu-latest
    environment: production        # ← requires a manual approval in GitHub
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_PROD_DEPLOY_ROLE_ARN }}
          aws-region: ap-south-1
      - run: aws eks update-kubeconfig --name prod-cluster

      - name: Deploy
        run: |
          cd overlays/prod
          kustomize edit set image checkout=${{ env.REGISTRY }}/${{ env.IMAGE }}:${{ github.sha }}
          kubectl apply -k .
          kubectl annotate deployment/checkout -n prod \
            kubernetes.io/change-cause="${{ github.sha }} — ${{ github.event.head_commit.message }}" \
            --overwrite

      - name: Verify, and roll back if it fails
        run: |
          if ! kubectl rollout status deployment/checkout -n prod --timeout=10m; then
            echo "::error::Rollout failed — rolling back"
            kubectl rollout undo deployment/checkout -n prod
            kubectl rollout status deployment/checkout -n prod --timeout=5m
            exit 1
          fi
```

### The parts that matter most

**`kubectl rollout status ... --timeout`** — returns non-zero on failure, so the pipeline fails when the deploy fails. Without it your pipeline goes green while pods crash-loop.

**Automatic rollback** — the `if !` block above. A deploy that fails and stays failed is worse than one that never happened.

**`environment: production`** — GitHub blocks the job until a reviewer approves. Free change control.

**OIDC instead of static keys** — `id-token: write` lets the runner assume an AWS role directly. No long-lived secrets in the CI system, which is one of the most-targeted places attackers look.

**Migrations before the deploy**, gated by `kubectl wait` (Lesson [21](../02-intermediate/21-jobs-cronjobs.md)).

---

## Manifest validation

Catch bad YAML before the cluster does.

```bash
# schema validation — no cluster needed
kubeconform -strict -summary manifests/

# best-practice linting
kube-score score manifests/*.yaml
kube-linter lint manifests/

# policy as code — the same rules admission control will enforce (Lesson 45)
conftest test manifests/ --policy policies/
kyverno apply policies/ --resource manifests/

# full validation against the real cluster, changing nothing
kubectl apply --dry-run=server -f manifests/

# what would actually change?
kubectl diff -k overlays/prod
```

> [!TIP]
> **`kubectl diff` in a pull-request comment is a huge quality-of-life improvement.** Reviewers see the *effective* change — including everything Kustomize or Helm generated — instead of guessing what a template edit produces. It catches "this patch does not target anything" and "this touches 40 resources, not 1" before merge.

---

## Pipeline permissions

Your CI ServiceAccount should be able to update Deployments and nothing more (Lesson [28](./28-rbac.md)):

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: prod
  name: ci-deployer
rules:
  - apiGroups: ["apps"]
    resources: ["deployments", "statefulsets"]
    verbs: ["get", "list", "patch", "update"]
  - apiGroups: ["apps"]
    resources: ["deployments/status"]
    verbs: ["get"]
  - apiGroups: ["batch"]
    resources: ["jobs"]
    verbs: ["get", "list", "create", "delete"]      # migrations
  - apiGroups: [""]
    resources: ["pods", "pods/log", "events"]
    verbs: ["get", "list"]                          # for rollout status and debugging
```

> [!CAUTION]
> **Never give CI `cluster-admin`.** A compromised CI system with cluster-admin is a total compromise, and CI systems are attacked constantly — through dependency confusion, malicious pull requests from forks, and leaked tokens. Scope credentials per environment and per namespace, use OIDC federation rather than static keys, and require approval for production.
>
> Also: never run pipelines from **fork pull requests** with access to production secrets. That is a well-known, repeatedly exploited path into build systems.

---

## Building images inside Kubernetes

Docker-in-Docker needs `privileged: true` — a node compromise waiting to happen (Lesson [31](./31-pod-security.md)). Use a daemonless builder instead:

| Tool | Notes |
|---|---|
| **Kaniko** | Builds from a Dockerfile in an unprivileged container |
| **BuildKit (rootless)** | Fast, good caching, `--oci-worker-no-process-sandbox` |
| **Buildah** | Rootless, from the Podman ecosystem |
| **ko** | Go apps only — no Dockerfile at all, very fast |

```yaml
apiVersion: batch/v1
kind: Job
metadata: {name: build-checkout}
spec:
  template:
    spec:
      restartPolicy: Never
      serviceAccountName: kaniko          # IRSA for ECR push (Lesson 29)
      containers:
        - name: kaniko
          image: gcr.io/kaniko-project/executor:latest
          args:
            - --context=git://github.com/org/repo.git#refs/heads/main
            - --dockerfile=Dockerfile
            - --destination=<registry>/checkout:$(GIT_SHA)
            - --cache=true
            - --cache-repo=<registry>/build-cache
```

---

## Push-based CD vs GitOps

Everything above is **push-based**: CI holds cluster credentials and runs `kubectl apply`.

| | Push (this lesson) | Pull / GitOps (Lesson [39](./39-gitops.md)) |
|---|---|---|
| Who applies | The CI runner | An in-cluster agent |
| Cluster credentials | In CI | **Never leave the cluster** |
| Drift detection | None | Continuous |
| Audit trail | CI logs | Git history |
| Works across firewalls | Needs inbound access | Agent pulls outbound |
| Multi-cluster | Credentials per cluster in CI | Agent per cluster |

Push is simpler and perfectly reasonable to start with. GitOps is where most platforms end up, for the credential and drift properties.

---

## How the reference repo does it

Its pipeline is Ansible-driven and push-based, and it illustrates the pattern well:

1. **Build** — a Jinja2-rendered Dockerfile per framework, built and pushed to ECR.
2. **Tag by revision** — production images are `<service>:<repo_version>`; staging images are `staging:<service>_<git_revision>`. **No `latest` anywhere**, which is the important part.
3. **Generate config** — `config.json` rendered from Vault per service and environment, then created as a ConfigMap.
4. **Render manifests** — Deployment, Service, Ingress, HPA/KEDA and Job templates rendered with the merged service definition.
5. **Apply** — via the Ansible `k8s` module, which is `kubectl apply` with idempotency.
6. **Migrate** — a separate `job-template` runs `rake db:migrate` or `dbmate` before the app rolls.

Two design details worth stealing:

- **A `timestamp` annotation in the pod template** (`annotations: {timestamp: "{{ curr_time }}"}`) forces a rollout on every deploy even when nothing else changed. That is a pragmatic answer to the ConfigMap-reload problem (Lesson [15](../02-intermediate/15-configmaps.md)) — though a content hash would be better, since it only rolls when something *actually* changed.
- **One service catalog drives everything.** Adding a service is one YAML entry, not a new pipeline.

The main gap versus a modern setup: no image scanning gate, and no automatic rollback on a failed rollout. Both are small additions with large returns.

---

## Common mistakes

| Mistake | Consequence |
|---|---|
| Deploying `:latest` | No rollout happens; not reproducible |
| Rebuilding per environment | You did not test what you shipped |
| No `rollout status` | Green pipeline, broken production |
| No automatic rollback | Broken state persists until a human notices |
| `cluster-admin` for CI | A CI compromise is a cluster compromise |
| Static cloud keys in CI | Long-lived, widely-scoped, frequently leaked |
| No manifest validation | Bad YAML discovered in production |
| Docker-in-Docker with `privileged` | Node compromise from a build |
| Migrations after the deploy | New code hits an old schema |
| Fork PRs with production secrets | A known attack path |

---

## Try it yourself

**1. Validate manifests with no cluster.**
```bash
mkdir -p ci-demo && cd ci-demo
cat > deploy.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata: {name: demo}
spec:
  replicas: 2
  selector: {matchLabels: {app: demo}}
  template:
    metadata: {labels: {app: demo}}
    spec:
      containers:
        - name: demo
          image: nginx:latest
          ports: [{containerPort: 80}]
EOF

docker run --rm -v "$PWD":/data ghcr.io/yannh/kubeconform:latest -strict -summary /data/deploy.yaml
docker run --rm -v "$PWD":/project zegl/kube-score:latest score /project/deploy.yaml
```
`kube-score` will flag the missing resource limits, missing probes, `:latest` tag, and missing `securityContext` — every issue from Lessons 22, 23, 2 and 31, in one command. **This is what a CI gate should catch.**

**2. Simulate a deploy with verification and rollback.**
```bash
kubectl apply -f deploy.yaml
kubectl rollout status deployment/demo --timeout=2m

# a bad deploy
kubectl set image deployment/demo demo=nginx:nonexistent-tag
if ! kubectl rollout status deployment/demo --timeout=60s; then
  echo "FAILED — rolling back"
  kubectl rollout undo deployment/demo
  kubectl rollout status deployment/demo --timeout=2m
fi
kubectl get pods -l app=demo
```
**That `if !` block is the most valuable four lines in any deployment pipeline.**

**3. See `kubectl diff` before applying.**
```bash
sed -i.bak 's/replicas: 2/replicas: 5/' deploy.yaml
kubectl diff -f deploy.yaml
```

**4. Scan an image.**
```bash
docker run --rm aquasec/trivy:latest image --severity HIGH,CRITICAL --ignore-unfixed nginx:1.25 | head -30
```

**5. Clean up.**
```bash
kubectl delete deployment demo
cd .. && rm -rf ci-demo
```

---

## Recap

| Stage | Key point |
|---|---|
| Test | Fail fast, before building |
| Build | One immutable image per commit |
| Tag | Git SHA — **never** `latest` |
| Scan | Fail on CRITICAL/HIGH; `--ignore-unfixed` |
| Validate | `kubeconform`, `kube-score`, `--dry-run=server`, `kubectl diff` |
| Migrate | Before the app rolls; gated by `kubectl wait` |
| Deploy | The same artefact through every environment |
| Verify | `kubectl rollout status --timeout` — a non-zero exit fails the build |
| Roll back | Automatically, on failure |
| Credentials | OIDC federation, scoped per namespace, never `cluster-admin` |
| Build in-cluster | Kaniko/BuildKit — never privileged Docker-in-Docker |

---

## Check yourself

1. Why is deploying `:latest` broken in Kubernetes specifically?
2. Your pipeline is green but production is down. What is missing?
3. Why should CI not have `cluster-admin`?
4. Why must migrations run before the Deployment update?

<details>
<summary><strong>Answers</strong></summary>

1. `kubectl apply` compares the pod template. With `:latest`, the template string is unchanged, so Kubernetes sees no change and performs **no rollout** — your new code never runs. On top of that, two pods created at different times under the same tag can be running different images, which makes any incident impossible to reason about.
2. **`kubectl rollout status --timeout`**, and an automatic rollback on failure. Without the status check, `kubectl apply` returns success the instant the object is accepted — long before any pod is Ready. The pipeline reports green while every new pod crash-loops.
3. CI systems are among the most-attacked parts of an engineering org — through malicious pull requests from forks, compromised dependencies, and leaked tokens. If those credentials are `cluster-admin`, a single CI compromise is a total cluster compromise. Scope the ServiceAccount to updating specific Deployments in a specific namespace, and use OIDC so there is no long-lived key to steal.
4. Because during a rolling update the **new code runs against the current schema**. If the schema change lands after the new code, the new pods fail on missing columns. Run migrations first — and make them backward-compatible (expand/contract, Lesson 21) so the *old* pods still work during the overlap.

</details>

---

[← Previous: Troubleshooting](37-troubleshooting.md) · [All Lessons](../../index.md) · [Next: GitOps →](39-gitops.md)
