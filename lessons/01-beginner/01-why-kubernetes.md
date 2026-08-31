# Lesson 1 — Why Kubernetes Exists

[All Lessons](../../index.md) · [Next: Containers & Docker Basics →](02-containers-docker.md)

---

> **In one sentence:** Kubernetes exists because running one program on one computer is easy, and running a thousand programs on a hundred computers — without any of them going down — is not.

**What you will learn**

- The actual problem Kubernetes was built to solve
- Why "just run it on a server" stops working
- What *orchestration* means, in plain English
- When you should **not** use Kubernetes

---

## Start with a pizza shop

Forget servers for a moment. You own a pizza shop.

**Day 1.** One oven, one cook. An order comes in, the cook makes the pizza. If the cook is sick, you close for the day. Everybody understands this. Nothing is automated because nothing needs to be.

This is **one app on one server**. It works. Millions of websites run this way today, happily.

**Month 6.** You are famous. Twelve ovens, twenty cooks, three delivery bikes, and a queue out the door. Now you have new problems that did not exist on Day 1:

| Problem | In the pizza shop | On servers |
|---|---|---|
| Someone calls in sick | Who covers their shift? | A server dies at 3am — who restarts the app? |
| Friday night rush | Call in extra staff, fast | Traffic spikes 10x — where do extra copies come from? |
| Tuesday is dead | Send people home, stop paying them | Idle servers still cost money every hour |
| A cook burns everything | Notice quickly, pull them off the line | An app is broken but still receiving traffic |
| New recipe | Roll it out without ruining service | Deploy a new version without downtime |
| "Where's the pepperoni?" | Someone must track supplies | Which app is on which server, using how much memory? |

None of these are *cooking* problems. They are **coordination** problems. And coordination is exactly what a manager does.

**Kubernetes is that manager.** You tell it what you want ("I always want five cooks on the pizza line") and it obsessively makes reality match — hiring, firing, and reassigning without waking you up.

---

## The same story, in software

Here is the honest progression almost every company goes through.

### Stage 1 — One app, one server

```
  ┌────────────────────────┐
  │   Server (a computer)  │
  │  ┌──────────────────┐  │
  │  │   Your web app   │  │
  │  └──────────────────┘  │
  └────────────────────────┘
```

You install the language runtime, copy the code, run it. Done.

**It breaks when:** the server dies. Your site is down until a human notices and fixes it. That human is you, at 3am.

### Stage 2 — Several apps, several servers

You split the app into pieces — a checkout service, a search service, a payments service — because different teams want to ship independently. Now you have:

```
  Server A          Server B          Server C
  ┌────────┐        ┌────────┐        ┌────────┐
  │checkout│        │ search │        │payments│
  └────────┘        └────────┘        └────────┘
```

**Now you have new problems:**

- **Wasted money.** Server A runs at 8% CPU. Server C is on fire at 95%. You cannot move spare capacity from A to C — it is bolted to a machine.
- **"Works on my machine."** Search needs Python 3.11, payments needs Python 3.8. Installing both on one server is a fight.
- **Manual failover.** Server B dies. Search is down until someone SSHs in.
- **Manual scaling.** Sale day, you need 10 checkouts. Someone provisions 9 servers by hand, then forgets to remove them.

### Stage 3 — Containers fix packaging, not coordination

Containers (Lesson [2](./02-containers-docker.md)) solve the "works on my machine" half beautifully. Every app carries its own dependencies in a sealed box. You can now run search and payments side by side on the same machine without them fighting.

But containers by themselves are just a better way to *package and start* a program. They answer nothing about:

- Which machine should this container run on?
- What happens when the container crashes?
- What happens when the whole machine dies?
- How does checkout find the current address of payments, when payments moves constantly?
- How do I go from version 4 to version 5 without dropping a single customer?
- How do I run 40 copies at lunchtime and 4 copies at midnight?

> [!IMPORTANT]
> **Containers are packaging. Kubernetes is coordination.** People conflate these constantly. Docker builds and runs the box; Kubernetes decides how many boxes, where they live, how they find each other, and what happens when one catches fire.

### Stage 4 — Kubernetes

You stop talking to servers. You describe the **outcome** you want, in a file:

```yaml
# "I want five copies of checkout v5 running. Always. Forever."
replicas: 5
image: checkout:v5
```

You hand that file to Kubernetes. From then on, Kubernetes takes it personally:

- Only 4 running? It starts a 5th.
- A machine dies with 2 copies on it? It starts 2 elsewhere, in seconds.
- You change `5` to `20`? Fifteen more appear.
- You change `v5` to `v6`? It replaces them gradually, keeping the site up, and can undo it if things go wrong.

---

## The idea that makes it all work: declarative + control loops

This is *the* mental model. If you take one thing from this lesson, take this.

**Imperative** = you give step-by-step orders. "Start a container. Now start another. Now check if the first is alive. If not, start it again."

**Declarative** = you describe the desired end state. "There should be five." Something else figures out the steps.

Kubernetes is declarative, and it enforces your description with **control loops**. A control loop is a piece of software doing this, forever, a few times a second:

```
    ┌──────────────────────────────────────┐
    │                                      │
    ▼                                      │
 observe  ──►  compare  ──►  act  ─────────┘
 (what IS)     (vs what      (make the
                SHOULD be)    difference
                              smaller)
```

**The thermostat analogy.** You do not tell a thermostat "turn on the heater for 12 minutes." You say **"22 degrees."** The thermostat measures the room, compares it to 22, and acts. Window opens and it gets cold? It reacts. You never gave it instructions about windows — it just keeps closing the gap between *desired* and *actual*.

Kubernetes is a building full of thermostats. One watches pod counts. One watches nodes. One watches storage. One watches certificates. Each one only knows: *what should be, what is, close the gap.*

That is why Kubernetes self-heals. Nobody wrote "if the server dies, do X." Somebody wrote a loop that noticed the count dropped from 5 to 3 and started 2 more — and it does not know or care *why* the count dropped.

> [!TIP]
> Whenever Kubernetes surprises you, ask: **"which control loop is doing this, and what does it think the desired state is?"** That single question solves most confusing behaviour. You deleted a pod and it came back? A loop was told there should be 5 and refuses to accept 4.

---

## What Kubernetes actually gives you

Ten things you get essentially for free once your app is in a cluster:

1. **Self-healing** — crashed containers restart; dead nodes get their work rescheduled.
2. **Bin packing** — the scheduler places work on machines with room, so you buy fewer machines.
3. **Service discovery** — apps find each other by a stable name, not a changing IP.
4. **Load balancing** — traffic is spread across healthy copies automatically.
5. **Horizontal scaling** — add copies with one command, or automatically from CPU/queue depth.
6. **Zero-downtime releases** — replace versions gradually; roll back in seconds.
7. **Configuration and secret management** — config lives outside the image, so one image runs in every environment.
8. **Storage orchestration** — request a disk; the cluster provisions and attaches it.
9. **Batch execution** — one-off jobs and scheduled jobs, with retries.
10. **A single API for everything** — one consistent way to describe and query all of it.

---

## What Kubernetes is *not*

Being honest about limits is how you avoid pain later.

- **Not a PaaS.** It will not build your code from source. That is your CI pipeline's job (Lesson [38](../03-advanced/38-cicd.md)).
- **Not a database, queue, or cache.** It can *run* Postgres; it is not Postgres, and running stateful systems well takes real care (Lesson [19](../02-intermediate/19-statefulsets.md)).
- **Not automatic performance.** A slow app on Kubernetes is a slow app with more moving parts.
- **Not free.** It costs machines, and it costs people who understand it. That is what you are becoming.
- **Not a security boundary by default.** Out of the box, every pod can talk to every other pod (Lesson [30](../03-advanced/30-network-policies.md)) and containers may run as root (Lesson [31](../03-advanced/31-pod-security.md)). Security is opt-in.

> [!WARNING]
> **You should probably NOT use Kubernetes if:** you have one small app, a team of one or two, no traffic spikes, and no need for zero-downtime releases. A single virtual machine or a managed platform (Render, Fly.io, App Runner, Cloud Run) will be faster to run and cheaper to own. Kubernetes pays for itself at **many services, many machines, or many teams** — not before.
>
> Learn it anyway. It is the industry's shared vocabulary now, and this guide will make it genuinely easy.

---

## Where the name comes from

**Kubernetes** (κυβερνήτης) is Greek for *helmsman* — the person steering the ship. Containers ship in containers; Kubernetes steers them. Hence the ship's-wheel logo.

Written **K8s** — "K", eight letters, "s". Google built it from lessons learned running an internal system called *Borg*, open-sourced it in 2014, and donated it to the vendor-neutral Cloud Native Computing Foundation (CNCF) in 2015. That neutrality is why every cloud supports it and why the skill is portable — learn it once, use it on AWS, Google Cloud, Azure, or a rack in your basement.

---

## Recap

| Question | Answer |
|---|---|
| What problem does it solve? | Coordinating many programs across many machines, automatically |
| What is the core idea? | You declare desired state; control loops make reality match |
| What is a control loop? | observe → compare → act, forever |
| Containers vs Kubernetes? | Containers package one app; Kubernetes orchestrates many |
| Best analogy? | A manager (or a thermostat) that never sleeps |
| When to skip it? | Small app, small team, no scale or uptime pressure |

---

## Check yourself

Answer out loud before you look.

1. Your app runs 3 copies. You delete one by hand. What happens, and why?
2. A colleague says "we use Docker, so we don't need Kubernetes." What is the flaw?
3. Give a non-computing example of a control loop that is not a thermostat.
4. Name two situations where Kubernetes is the wrong tool.

<details>
<summary><strong>Answers</strong></summary>

1. **A third copy appears within seconds.** A controller was told the desired count is 3, it observed 2, and it closed the gap. It does not know or care that a human caused the change.
2. Docker packages and runs *one container on one machine*. It has nothing to say about which machine, what happens when that machine dies, how services find each other, or how to release a new version without downtime. Packaging ≠ coordination.
3. Cruise control (target speed vs actual speed, adjust throttle). A toilet cistern float valve (target water level vs actual, open/close the inlet). Your body's temperature regulation.
4. A single low-traffic app with a two-person team; a workload that must run on one specific physical machine with special hardware and never move; anything where the team has no capacity to learn and operate it.

</details>

---

## Try it yourself — no cluster needed

You do not need Kubernetes to feel the control loop. Simulate one in your terminal:

```bash
# Pretend "3 replicas" is our desired state.
# Run this, then in another terminal kill one of the sleep processes.
DESIRED=3
while true; do
  ACTUAL=$(pgrep -f "sleep 99999" | wc -l | tr -d ' ')
  if [ "$ACTUAL" -lt "$DESIRED" ]; then
    echo "$(date +%T)  actual=$ACTUAL desired=$DESIRED  -> starting one"
    sleep 99999 &
  else
    echo "$(date +%T)  actual=$ACTUAL desired=$DESIRED  -> nothing to do"
  fi
  sleep 2
done
```

**What this does:** counts how many `sleep` processes exist, compares to 3, starts one if short.
**Why it matters:** this ten-line loop is conceptually the entire ReplicaSet controller (Lesson [9](./09-replicasets.md)).
**Expected output:** it settles at 3 and reports "nothing to do". Now open another terminal and run `pkill -f "sleep 99999"` — watch it notice and rebuild back to 3.

Stop it with `Ctrl+C`, then clean up: `pkill -f "sleep 99999"`.

> [!NOTE]
> You just wrote a controller. Everything else in this guide is that idea, applied to harder problems, at bigger scale, with better failure handling.

---

[All Lessons](../../index.md) · [Next: Containers & Docker Basics →](02-containers-docker.md)
