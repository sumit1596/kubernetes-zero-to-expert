<div align="center">

# Kubernetes: Zero to Expert

**A free, interactive study guide for people who know nothing about containers, networking, YAML, clusters, or the cloud.**

47 lessons · ~18 hours · 10 simulators · 12 labs · 73 runnable manifests · 150+ interview questions

[**Start Lesson 1 →**](lessons/01-beginner/01-why-kubernetes.md) · [Browse all lessons](index.md) · [Open the site](index.html)

</div>

---

## What this is

Most Kubernetes material is either a five-minute "deploy nginx" tutorial or 400 pages of API reference. This is the thing in between: a **guided path from absolutely zero to production judgement**, where every concept is explained in plain English first, given a real-world analogy second, and shown as annotated YAML third.

It assumes nothing. Lesson 1 does not mention a single command.

**What makes it different:**

- **Every YAML file explained line by line.** Not "here is a Deployment" — every field, and why it is there.
- **Every command has three parts:** what it does, why you would use it, and the output to expect.
- **Ten interactive simulators** for the concepts that are genuinely hard to picture from prose — the scheduler filtering nodes, a rolling update holding capacity, a liveness probe causing its own outage.
- **Deliberate failure.** Half the labs break something on purpose, because recognising a failure's signature is worth more than knowing the happy path.
- **A real production case study.** A 279-service platform dissected honestly — what it gets right, what it compromised on, and what you would build today.

---

## Two ways to read it

### On GitHub — zero setup

Every lesson is a normal Markdown file with prev/next links at the top and bottom. Start at **[index.md](index.md)** or dive straight into [Lesson 1](lessons/01-beginner/01-why-kubernetes.md).

### As a website — animations, search, progress tracking

```bash
cd k8s-guide
python3 -m http.server 8080
```
Open **http://localhost:8080/**

> [!NOTE]
> A local server is required because the site fetches Markdown at runtime, which browsers block on `file://` URLs. There is no build step and no dependency to install — it is plain HTML, CSS and vanilla JavaScript.

---

## Publishing it

### GitHub Pages

1. Push this directory to a repository.
2. **Settings → Pages → Source: Deploy from a branch**, pick `main` and `/` (or `/docs` if you move it there).
3. Wait a minute. Your guide is at `https://<user>.github.io/<repo>/`.

If the guide lives in a subdirectory, either move `k8s-guide/*` to the repository root, or set Pages to serve from `/docs` and rename the folder.

### Anywhere else

It is a static site with no build step — Netlify, Vercel, Cloudflare Pages, S3 + CloudFront, or any nginx container will serve it as-is.

---

## What is inside

```
k8s-guide/
├── index.html              # the site landing page
├── index.md                # the GitHub landing page (generated)
├── lesson.html             # renders any lesson, with TOC and prev/next
│
├── lessons/
│   ├── 01-beginner/        # 13 lessons — why K8s, containers, YAML,
│   │                       #   architecture, pods, deployments, services
│   ├── 02-intermediate/    # 12 lessons — ingress, config, storage,
│   │                       #   resources, probes, rollouts, scheduling
│   ├── 03-advanced/        # 14 lessons — autoscaling, RBAC, security,
│   │                       #   Helm, observability, troubleshooting, GitOps
│   └── 04-expert/          #  8 lessons — production patterns, HA, DR,
│                           #   cost, multi-env, hardening, case study, interview
│
├── interactive/            # 10 simulators (vanilla JS, no dependencies)
│   ├── architecture.html   #   the full kubectl apply journey
│   ├── scheduler.html      #   filter and score, with real FailedScheduling output
│   ├── probes.html         #   6 scenarios on a live timeline
│   ├── rollout.html        #   maxSurge/maxUnavailable, and a stalled rollout
│   ├── hpa.html            #   the scaling formula computed live
│   ├── networking.html     #   9 hops from browser to pod
│   ├── storage.html        #   PVC binding and its 4 classic failures
│   ├── rbac.html           #   can-i, with a full permission matrix
│   ├── pod-lifecycle.html  #   every stage, including the shutdown race
│   └── troubleshoot.html   #   10 real failures to diagnose, scored
│
├── manifests/              # 47 files, 73 objects, every line commented
├── labs/                   # 12 guided labs + 4 mini-projects + 15 debugging exercises
├── quizzes/                # 60 self-marking questions across 4 levels
├── reference/              # kubectl cheat sheet + 180-term glossary
├── case-study/             # the 279-service platform, dissected
├── assets/                 # one stylesheet, four small JS files
└── tools/build-index.js    # regenerates index.md from the curriculum manifest
```

---

## The curriculum at a glance

| Level | Lessons | You will be able to |
|---|---|---|
| **Beginner** | 1–13 | Explain what Kubernetes is, run a cluster, deploy an app, expose it, and reason about how objects find each other |
| **Intermediate** | 14–25 | Run stateful and batch workloads, route real traffic, manage config and storage, size resources honestly, write correct probes, and ship without downtime |
| **Advanced** | 26–39 | Scale, secure, package, observe, debug and automatically deliver workloads |
| **Expert** | 40–47 | Design for HA and DR, control cost, harden end to end, run multiple environments, and pass a senior interview |

Full table with descriptions: **[index.md](index.md)**

---

## Design notes

A few decisions worth knowing if you fork this:

**One source of truth for content.** Every lesson is a single Markdown file. The website renders it at runtime with a small hand-written Markdown parser (`assets/js/md.js`, ~250 lines, no dependencies). Nothing is duplicated, and there is no build step to forget.

**One source of truth for navigation.** `assets/js/curriculum.js` defines every lesson. The landing page builds its cards from it, `lesson.html` derives breadcrumbs and prev/next from it, and `tools/build-index.js` generates `index.md` from it. Add a lesson there and it appears everywhere.

**GitHub-native callouts.** Lessons use `> [!NOTE]` / `> [!TIP]` / `> [!WARNING]` syntax, which GitHub renders as styled callouts natively — and the site's renderer handles them too. Same file, both places, no compromise.

**No dependencies.** No npm, no bundler, no CDN, no framework. One stylesheet, four small scripts. It will still work in ten years.

---

## Contributing

Corrections and improvements are welcome.

- **Found an error?** Open an issue with the lesson number.
- **Adding a lesson?** Add it to `assets/js/curriculum.js`, create the Markdown file, and run `node tools/build-index.js`.
- **Style:** plain English first, real analogy second, annotated YAML third. Every command gets what/why/expected-output. Prefer showing a failure to describing one.

Verification helpers:

```bash
node tools/verify.js          # 2,700+ checks: links, nav order, rendering, sanitisation
node tools/build-index.js     # regenerate index.md from the curriculum manifest
node tools/link-crossrefs.js  # turn "(Lesson 22)" into real links (idempotent)
```

`verify.js` is the one that matters. It checks that every link resolves, that
prev/next navigation matches the curriculum order exactly, that every lesson
renders cleanly through the site's Markdown parser, and that no unsanitised
identifier from the source repository has leaked in.

---

## A note on the case study

[Lesson 46](lessons/04-expert/46-architecture-real.md) and [case-study/](case-study/README.md) dissect a real production platform running ~279 microservices on EKS. It is included because most tutorials stop at three pods, and the interesting problems only begin at three hundred.

**Everything is sanitised.** Account IDs, hostnames, queue URLs, registry paths, webhook URLs and internal identifiers have all been replaced with placeholders. The architecture and the patterns are faithful; no credential or internal address appears anywhere in this guide.

The case study is also deliberately even-handed: it names what the platform gets right *and* the compromises it made, with the modern alternative for each. That balance is the actual skill — reading a system, naming its trade-offs precisely, and ranking fixes by value per effort.

---

## Licence

Released under the **MIT Licence**. Use it, fork it, teach from it, translate it, build a course on it. Attribution appreciated but not required.

Kubernetes and the Kubernetes logo are trademarks of The Linux Foundation. This guide is not affiliated with or endorsed by the Kubernetes project or the CNCF.

---

<div align="center">

**[Start Lesson 1 →](lessons/01-beginner/01-why-kubernetes.md)**

*47 lessons. Zero to expert. Go build something.*

</div>
