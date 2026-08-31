#!/usr/bin/env node
/**
 * link-crossrefs.js — turn plain-text "(Lesson 22)" references into real links.
 *
 *   node tools/link-crossrefs.js          # apply
 *   node tools/link-crossrefs.js --dry    # preview only
 *
 * Cross-references written as "(Lesson 22)" or "(Lessons 22, 27)" become
 * markdown links to the lesson file. That makes them clickable both on
 * GitHub (relative .md links) and in the site viewer, which rewrites
 * .md links to lesson.html?id=... automatically.
 *
 * Safe by construction:
 *   - skips fenced code blocks
 *   - skips the prev/next nav rows
 *   - skips references already inside a link
 *   - never links a lesson to itself
 *   - idempotent: running it twice changes nothing
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { LESSONS } = require(path.join(root, 'assets/js/curriculum.js'));
const dry = process.argv.includes('--dry');

// lesson number (1-based position) -> file
const byNumber = new Map();
LESSONS.forEach((l, i) => byNumber.set(i + 1, l));

function relPath(fromFile, toFile) {
  const r = path.relative(path.dirname(fromFile), toFile).split(path.sep).join('/');
  return r.startsWith('.') ? r : './' + r;
}

let filesChanged = 0, linksMade = 0, selfSkipped = 0;

for (const lesson of LESSONS) {
  const abs = path.join(root, lesson.file);
  const src = fs.readFileSync(abs, 'utf8');
  const lines = src.split('\n');
  let inFence = false;
  let changed = 0;

  const out = lines.map((line) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return line; }
    if (inFence) return line;
    if (/\[[^\]]*All Lessons[^\]]*\]\(/.test(line)) return line;   // nav row
    if (!/\(Lessons?\s+\d/.test(line)) return line;

    // "(Lesson 22)" / "(Lessons 22, 27)" / "(Lessons 8-10)"
    return line.replace(/\((Lessons?)\s+([\d,\s–—-]+?)\)/g, (whole, word, nums) => {
      // leave ranges alone - "(Lessons 8-10)" is prose, not a list
      if (/[–—-]/.test(nums)) return whole;

      const parts = nums.split(',').map((s) => s.trim()).filter(Boolean);
      if (!parts.length || !parts.every((p) => /^\d+$/.test(p))) return whole;

      const linked = parts.map((p) => {
        const n = parseInt(p, 10);
        const target = byNumber.get(n);
        if (!target) return p;
        if (target.file === lesson.file) { selfSkipped++; return p; }   // no self-links
        changed++; linksMade++;
        return `[${n}](${relPath(lesson.file, target.file)})`;
      });

      if (parts.length === 1) {
        // "(Lesson 22)" -> "(Lesson [22](path))"
        return `(${word} ${linked[0]})`;
      }
      return `(${word} ${linked.join(', ')})`;
    });
  });

  if (changed) {
    filesChanged++;
    if (!dry) fs.writeFileSync(abs, out.join('\n'));
    console.log(`  ${changed.toString().padStart(3)} links  ${lesson.file}`);
  }
}

console.log('\n' + '-'.repeat(52));
console.log(`files changed : ${filesChanged}`);
console.log(`links created : ${linksMade}`);
if (selfSkipped) console.log(`self-refs kept as text : ${selfSkipped}`);
console.log(dry ? '\n(dry run - nothing written)' : '\nDone. Run `node tools/verify.js` to confirm.');
