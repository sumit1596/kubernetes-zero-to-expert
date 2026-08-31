#!/usr/bin/env node
/**
 * build-index.js — regenerate index.md from assets/js/curriculum.js
 *
 * index.md is the entry point for people browsing the repo on GitHub
 * (index.html is the entry point for the published site). Both are driven
 * by the same curriculum manifest, so they can never drift apart.
 *
 *   node tools/build-index.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { LEVELS, LESSONS, EXTRAS, byLevel, totalMinutes } = require(path.join(root, 'assets/js/curriculum.js'));

const hours = Math.round(totalMinutes() / 60);

const out = [];
const w = (s = '') => out.push(s);

w('# Kubernetes: Zero to Expert');
w();
w('> A free, interactive study guide that assumes you know nothing about containers, networking, YAML, clusters or the cloud — and takes you to designing and defending production systems.');
w();
w(`**${LESSONS.length} lessons · ~${hours} hours · 10 simulators · 12 labs · 73 runnable manifests · 150+ interview questions**`);
w();
w('[**▶ Open the interactive site**](index.html) — best experience, with animations and progress tracking.');
w('Reading on GitHub? Every lesson below is a normal Markdown file. Just start at lesson 1.');
w();
w('---');
w();
w('## Start here');
w();
w('| If you are... | Start at |');
w('|---|---|');
w('| Completely new to all of this | [Lesson 1 — Why Kubernetes Exists](lessons/01-beginner/01-why-kubernetes.md) |');
w('| Comfortable with Docker already | [Lesson 4 — Architecture](lessons/01-beginner/04-architecture.md) |');
w('| Able to deploy but not to debug | [Lesson 37 — Troubleshooting](lessons/03-advanced/37-troubleshooting.md) |');
w('| Preparing for an interview | [Lesson 47 — Interview Prep](lessons/04-expert/47-interview.md) |');
w('| Looking for something to copy | [Runnable manifests](manifests/README.md) |');
w();
w('---');
w();
w('## Curriculum');
w();

let n = 0;
for (const lv of LEVELS) {
  const items = byLevel(lv.id);
  const mins = items.reduce((a, l) => a + l.min, 0);
  w(`### ${lv.name} — ${items.length} lessons, ~${Math.round(mins / 60)}h`);
  w();
  w(`*${lv.blurb}*`);
  w();
  w('| # | Lesson | What it covers | Time |');
  w('|---|---|---|---|');
  for (const l of items) {
    n++;
    const extras = [];
    if (l.demo) extras.push(`[▶ simulator](${l.demo})`);
    const title = `[${l.title}](${l.file})`;
    w(`| ${n} | ${title}${extras.length ? ' ' + extras.join(' ') : ''} | ${l.desc} | ${l.min}m |`);
  }
  w();
}

w('---');
w();
w('## Beyond the lessons');
w();
w('| | | |');
w('|---|---|---|');
for (const x of EXTRAS) {
  w(`| ${x.icon} | [**${x.title}**](${x.file}) | ${x.desc} |`);
}
w();
w('---');
w();
w('## How to use this guide');
w();
w('1. **Read the lesson.** Plain-English explanation first, real analogy second, YAML explained line by line third. Nothing is assumed.');
w('2. **Run the commands.** Every one shows what it does, why you would use it, and the output to expect. Type them — do not paste them.');
w('3. **Play with the simulator.** When a concept is hard to picture — the scheduler, rolling updates, probes — there is an animation you can drive.');
w('4. **Break something.** Each level ends with debugging practice: a broken cluster and no hints. This is the part that turns knowledge into skill.');
w();
w('You need a cluster for the labs. [Lesson 7](lessons/01-beginner/07-first-cluster.md) sets one up in five minutes with `kind`.');
w();
w('---');
w();
w('## Running the site locally');
w();
w('```bash');
w('cd k8s-guide');
w('python3 -m http.server 8080');
w('# then open http://localhost:8080/');
w('```');
w();
w('> The site fetches Markdown at runtime, which browsers block on `file://` URLs. A local server is required — or just read the `.md` files directly, which works everywhere.');
w();
w('---');
w();
w('## Licence and contributing');
w();
w('See the [README](README.md) for licence, publishing instructions and how to contribute.');
w();
w('---');
w();
w(`*${LESSONS.length} lessons. Zero to expert. Go build something.*`);
w();

fs.writeFileSync(path.join(root, 'index.md'), out.join('\n'));
console.log(`index.md written: ${LESSONS.length} lessons, ${out.length} lines`);
