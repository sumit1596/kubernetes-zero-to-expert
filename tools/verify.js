#!/usr/bin/env node
/**
 * verify.js — check that the whole guide hangs together.
 *
 *   node tools/verify.js
 *
 * Checks:
 *   1. Every lesson file named in curriculum.js exists
 *   2. Every relative link in every .md file resolves to a real file
 *   3. Every local href/src in every .html file resolves
 *   4. Every lesson.html?id=... points at a real lesson id
 *   5. Every lesson has a nav row at the top and bottom
 *   6. Nav prev/next links match the curriculum order exactly
 *   7. Every `demo:` in the curriculum points at a real simulator
 *   8. No unsanitised identifiers leaked into the guide
 *   9. Every lesson renders cleanly through md.js (no unrendered markdown,
 *      balanced fences, every callout and <details> block survives)
 *  10. The viewer's nav-stripping and link rewriting resolve correctly
 *
 * Exits non-zero if anything fails.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const cur = require(path.join(root, 'assets/js/curriculum.js'));
const { LESSONS, EXTRAS } = cur;

let errors = [];
let warnings = [];
let checked = 0;

const err  = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

/* ---------- helpers ---------- */
function walk(dir, filter, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      walk(p, filter, out);
    } else if (filter(e.name)) {
      out.push(p);
    }
  }
  return out;
}
const rel = (p) => path.relative(root, p);

/* ---------- 1. lesson files exist ---------- */
console.log('1. lesson files named in curriculum.js');
for (const l of LESSONS) {
  checked++;
  if (!fs.existsSync(path.join(root, l.file))) err(`curriculum: missing lesson file ${l.file}`);
}
for (const x of EXTRAS) {
  checked++;
  const target = x.file.split('#')[0];
  if (!fs.existsSync(path.join(root, target))) err(`curriculum EXTRAS: missing ${x.file}`);
}
for (const l of LESSONS) {
  if (!l.demo) continue;
  checked++;
  if (!fs.existsSync(path.join(root, l.demo))) err(`curriculum: lesson ${l.id} demo missing: ${l.demo}`);
}

/* ---------- 2. markdown links ---------- */
console.log('2. relative links in .md files');
const mdFiles = walk(root, (n) => n.endsWith('.md'));
const lessonIds = new Set(LESSONS.map((l) => l.id));

for (const f of mdFiles) {
  const src = fs.readFileSync(f, 'utf8');
  const dir = path.dirname(f);

  // strip fenced code blocks so example links inside them are not checked
  const body = src.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '');

  const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = linkRe.exec(body)) !== null) {
    const href = m[1];
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    checked++;

    // lesson.html?id=xxx -> must be a real lesson id
    const q = href.match(/lesson\.html\?id=([\w-]+)/);
    if (q) {
      if (!lessonIds.has(q[1])) err(`${rel(f)}: lesson.html?id=${q[1]} is not a lesson id`);
      const lh = path.resolve(dir, href.split('?')[0]);
      if (!fs.existsSync(lh)) err(`${rel(f)}: missing ${href.split('?')[0]}`);
      continue;
    }

    const target = path.resolve(dir, href.split('#')[0]);
    if (!fs.existsSync(target)) err(`${rel(f)}: broken link -> ${href}`);
  }
}

/* ---------- 3. html hrefs and srcs ---------- */
console.log('3. local href/src in .html files');
const htmlFiles = walk(root, (n) => n.endsWith('.html'));
for (const f of htmlFiles) {
  // strip <script> blocks: JS string concatenation like href="' + x.file + '"
  // is not a real link, and matching it produces noise
  const src = fs.readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '');
  const dir = path.dirname(f);
  const re = /(?:href|src)="([^"]+)"/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const href = m[1];
    if (/^(https?:|mailto:|data:|#|\/\/)/.test(href)) continue;
    checked++;
    const q = href.match(/lesson\.html\?id=([\w-]+)/);
    if (q && !lessonIds.has(q[1])) err(`${rel(f)}: lesson.html?id=${q[1]} is not a lesson id`);
    const target = path.resolve(dir, href.split('?')[0].split('#')[0]);
    if (!fs.existsSync(target)) err(`${rel(f)}: broken ${href}`);
  }
}

/* ---------- 4. lesson navigation ---------- */
console.log('4. lesson prev/next navigation');
for (let i = 0; i < LESSONS.length; i++) {
  const l = LESSONS[i];
  const p = path.join(root, l.file);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, 'utf8');
  const lines = src.split('\n');
  checked += 3;

  const navLines = lines
    .map((line, n) => ({ line, n }))
    .filter((x) => /\[[^\]]*All Lessons[^\]]*\]\(/.test(x.line));

  if (navLines.length < 2) {
    err(`${l.file}: expected a nav row at the top AND bottom, found ${navLines.length}`);
    continue;
  }

  const top = navLines[0], bottom = navLines[navLines.length - 1];
  if (top.n > 12) warn(`${l.file}: top nav row is at line ${top.n + 1} (expected near the top)`);
  if (bottom.n < lines.length - 8) warn(`${l.file}: bottom nav row is at line ${bottom.n + 1} of ${lines.length}`);

  // index link must resolve
  const idxHref = top.line.match(/\[[^\]]*All Lessons[^\]]*\]\(([^)]+)\)/)[1];
  if (!fs.existsSync(path.resolve(path.dirname(p), idxHref))) {
    err(`${l.file}: "All Lessons" link does not resolve -> ${idxHref}`);
  }

  // prev/next must match curriculum order
  const prev = LESSONS[i - 1], next = LESSONS[i + 1];
  const hrefs = [...bottom.line.matchAll(/\]\(([^)]+)\)/g)].map((x) => x[1]);

  if (prev) {
    const want = path.resolve(root, prev.file);
    const found = hrefs.some((h) => path.resolve(path.dirname(p), h) === want);
    if (!found) err(`${l.file}: bottom nav does not link to previous lesson (${prev.file})`);
  }
  if (next) {
    const want = path.resolve(root, next.file);
    const found = hrefs.some((h) => path.resolve(path.dirname(p), h) === want);
    if (!found) err(`${l.file}: bottom nav does not link to next lesson (${next.file})`);
  }
}

/* ---------- 5. sanitisation ---------- */
console.log('5. sanitisation (no leaked identifiers)');

/* Generic, structural patterns — safe to publish, useful to anyone. */
const FORBIDDEN = [
  { re: /\b\d{12}\b(?!["'`\w])/,            what: 'a 12-digit cloud account id' },
  { re: /\bAKIA[0-9A-Z]{16}\b/,             what: 'an AWS access key id' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY/,     what: 'a private key' },
  { re: /hooks\.slack\.com\/services\/\S/,   what: 'a live Slack webhook' },
  { re: /api\.flock\.com\/hooks\/\S/,        what: 'a live Flock webhook' },
  { re: /sqs\.[a-z0-9-]+\.amazonaws\.com\/\d{6,}/, what: 'a real SQS queue URL' },
  { re: /\d{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/, what: 'a real ECR registry host' },
];

/* Organisation-specific terms (company names, internal domains) must NOT be
   committed — a public repo should not contain the very strings it scrubs.
   Put them in tools/sanitise-local.json, which .gitignore excludes:

     { "terms": ["acme", "acme-internal.com", "<your-account-id>"] }

   Without that file the generic patterns above still run. */
try {
  const localCfg = path.join(__dirname, 'sanitise-local.json');
  if (fs.existsSync(localCfg)) {
    const extra = JSON.parse(fs.readFileSync(localCfg, 'utf8')).terms || [];
    extra.forEach((t) => FORBIDDEN.push({
      re: new RegExp(String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      what: 'an organisation-specific term from sanitise-local.json'
    }));
    if (extra.length) console.log(`   (+${extra.length} local term(s) from sanitise-local.json)`);
  }
} catch (e) {
  warn('could not read tools/sanitise-local.json: ' + e.message);
}

// tools/ is excluded: this file necessarily contains the patterns it detects
const allText = walk(root, (n) => /\.(md|html|yaml|js|css)$/.test(n))
  .filter((f) => !rel(f).startsWith('tools' + path.sep));
for (const f of allText) {
  const src = fs.readFileSync(f, 'utf8');
  for (const g of FORBIDDEN) {
    checked++;
    if (g.re.test(src)) err(`${rel(f)}: contains ${g.what} — must be sanitised before publishing`);
  }
}

/* ---------- 6. markdown renders cleanly ---------- */
console.log('6. every lesson renders cleanly through md.js');
const MD = require(path.join(root, 'assets/js/md.js'));
const render = { headings: 0, code: 0, tables: 0, alerts: 0, details: 0 };

for (const l of LESSONS) {
  const p = path.join(root, l.file);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, 'utf8');
  const html = MD.render(src);
  const toc = MD.toc(src);
  checked += 6;

  if (!/^<h1 id="/.test(html))  err(`${l.file}: rendered output does not start with an H1`);
  if (!MD.title(src))           err(`${l.file}: no title could be extracted`);
  if (toc.length < 3)           warn(`${l.file}: only ${toc.length} TOC entries`);

  const fences = (src.match(/^```/gm) || []).length;
  if (fences % 2 !== 0) err(`${l.file}: unbalanced code fences (${fences})`);

  // unrendered markdown leaking into the output (ignoring code spans/blocks)
  const bare = html.replace(/<code[\s\S]*?<\/code>/g, '').replace(/<pre[\s\S]*?<\/pre>/g, '');
  if (/\*\*[^*<>]{2,60}\*\*/.test(bare))              err(`${l.file}: unrendered **bold** in output`);
  if (/\[[^\]<>]{2,60}\]\([^)<>]{2,80}\)/.test(bare)) err(`${l.file}: unrendered link in output`);
  if (/^\s*\|.*\|/m.test(bare))                       err(`${l.file}: unrendered table row in output`);

  const markers = (src.match(/^> \[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gm) || []).length;
  const boxes   = (html.match(/class="alert alert-/g) || []).length;
  if (markers !== boxes) err(`${l.file}: ${markers} alert markers but ${boxes} rendered`);

  /* <details> blocks must survive AND be closed. Counting only the opening
     tags once hid a bug where every block was left unclosed, so the browser
     nested them and each answer opened inside the previous one. */
  const detIn    = (src.match(/<details\b/gi) || []).length;
  const detOpen  = (html.match(/<details>/g) || []).length;
  const detClose = (html.match(/<\/details>/g) || []).length;
  const sumIn    = (src.match(/<summary\b/gi) || []).length;
  const sumOut   = (html.match(/<summary>/g) || []).length;

  if (detIn !== detOpen)   err(`${l.file}: ${detIn} <details> in source, ${detOpen} rendered`);
  if (detOpen !== detClose) err(`${l.file}: ${detOpen} <details> but ${detClose} </details> — unclosed blocks nest`);
  if (sumIn !== sumOut)    err(`${l.file}: ${sumIn} <summary> in source, ${sumOut} rendered`);

  // no HTML tag may leak into the page as escaped, visible text
  const leaked = (html.match(/&lt;\/?(details|summary)\b/gi) || []).length;
  if (leaked) err(`${l.file}: ${leaked} details/summary tag(s) leaking as visible text`);

  render.headings += toc.length;
  render.code     += (html.match(/class="codeblock"/g) || []).length;
  render.tables   += (html.match(/class="tablewrap"/g) || []).length;
  render.alerts   += boxes;
  render.details  += detOpen;
}

/* ---------- 7. viewer link rewriting ---------- */
console.log('7. viewer nav-stripping and link rewriting');
function stripNav(src) {
  const lines = src.split('\n');
  const keep = lines.map((line) => !/\[[^\]]*All Lessons[^\]]*\]\(/.test(line));
  lines.forEach((line, i) => {
    if (keep[i]) return;
    [i - 1, i - 2, i + 1, i + 2].forEach((j) => {
      if (j >= 0 && j < lines.length && lines[j].trim() === '---') keep[j] = false;
    });
  });
  return lines.filter((_, i) => keep[i]).join('\n');
}
function normalise(p) {
  const out = [];
  p.split('/').forEach((s) => { if (s === '.' || s === '') return; if (s === '..') out.pop(); else out.push(s); });
  return out.join('/');
}
let toLesson = 0, toFile = 0;

for (const l of LESSONS) {
  const p = path.join(root, l.file);
  if (!fs.existsSync(p)) continue;
  const stripped = stripNav(fs.readFileSync(p, 'utf8'));
  const dir = l.file.replace(/[^/]+$/, '');
  checked += 2;

  if (/All Lessons/.test(stripped)) err(`${l.file}: a nav row survived stripping`);
  const first = stripped.split('\n').find((x) => x.trim());
  if (!/^# /.test(first)) err(`${l.file}: after stripping, content does not start with the H1`);

  const body = stripped.replace(/```[\s\S]*?```/g, '');
  let mm;
  const re = /\[[^\]]*\]\(([^)\s]+)\)/g;
  while ((mm = re.exec(body)) !== null) {
    const href = mm[1];
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    checked++;
    const norm = normalise(dir + href.split('#')[0]);
    if (LESSONS.some((x) => x.file === norm)) { toLesson++; continue; }
    toFile++;
    if (!fs.existsSync(path.join(root, norm))) {
      err(`${l.file}: "${href}" resolves to "${norm}", which does not exist from the site root`);
    }
  }
}

/* ---------- 8. inventory ---------- */
console.log('8. inventory');
const counts = {
  lessons:     walk(path.join(root, 'lessons'), (n) => n.endsWith('.md')).length,
  // index.html is the hub, not a simulator
  interactive: walk(path.join(root, 'interactive'), (n) => n.endsWith('.html') && n !== 'index.html').length,
  manifests:   walk(path.join(root, 'manifests'), (n) => n.endsWith('.yaml')).length,
};
if (counts.lessons !== LESSONS.length) {
  err(`lesson file count (${counts.lessons}) does not match curriculum (${LESSONS.length})`);
}

/* ---------- report ---------- */
console.log('\n' + '─'.repeat(58));
console.log(`checks run          : ${checked}`);
console.log(`lesson files        : ${counts.lessons}`);
console.log(`simulators          : ${counts.interactive}`);
console.log(`manifest files      : ${counts.manifests}`);
console.log('─'.repeat(58));
console.log(`headings rendered   : ${render.headings}`);
console.log(`code blocks         : ${render.code}`);
console.log(`tables              : ${render.tables}`);
console.log(`callout boxes       : ${render.alerts}`);
console.log(`collapsible answers : ${render.details}`);
console.log(`cross-lesson links  : ${toLesson}`);
console.log(`links to other files: ${toFile}`);
console.log('─'.repeat(58));

if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`);
  warnings.forEach((w) => console.log('  ! ' + w));
}

if (errors.length) {
  console.log(`\n${errors.length} ERROR(S):`);
  errors.forEach((e) => console.log('  x ' + e));
  console.log('\nFAILED');
  process.exit(1);
}

console.log('\nALL CHECKS PASSED');
