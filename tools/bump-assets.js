#!/usr/bin/env node
/**
 * bump-assets.js — stamp a content hash onto every asset URL.
 *
 *   node tools/bump-assets.js         # apply
 *   node tools/bump-assets.js --check  # fail if stamps are stale (for CI)
 *
 * Why
 *   The guide has no build step, so browsers see the same URL for
 *   assets/js/md.js forever. Any server that does not send a strong validator
 *   lets a stale copy survive a refresh, and an edit appears not to have
 *   worked. Appending ?v=<hash-of-the-file> makes the URL change whenever the
 *   file changes, so a new version is always fetched and an unchanged one is
 *   still cached properly.
 *
 * The hash is over the file's own bytes, so running this twice with no edits
 * changes nothing.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const check = process.argv.includes('--check');

const ASSETS = [
  'assets/css/style.css',
  'assets/js/curriculum.js',
  'assets/js/md.js',
  'assets/js/app.js',
];

/* short, stable content hash */
const hashes = {};
for (const a of ASSETS) {
  const p = path.join(root, a);
  if (!fs.existsSync(p)) { console.error('missing asset: ' + a); process.exit(1); }
  hashes[a] = crypto.createHash('sha256')
    .update(fs.readFileSync(p))
    .digest('hex')
    .slice(0, 8);
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

let changed = 0, stale = [];

for (const file of walk(root)) {
  const before = fs.readFileSync(file, 'utf8');
  let after = before;

  for (const a of ASSETS) {
    const base = a.split('/').pop();               // e.g. md.js
    const dir  = a.split('/').slice(0, -1).join('/'); // assets/js
    // match any relative path ending in this asset, with or without an existing ?v=
    const re = new RegExp(
      '((?:\\.\\./)*' + dir.replace(/\//g, '\\/') + '\\/' + base.replace('.', '\\.') + ')(\\?v=[a-f0-9]+)?',
      'g'
    );
    after = after.replace(re, (m, p1) => p1 + '?v=' + hashes[a]);
  }

  if (after !== before) {
    changed++;
    stale.push(path.relative(root, file));
    if (!check) fs.writeFileSync(file, after);
  }
}

console.log('asset hashes:');
for (const a of ASSETS) console.log('  ' + hashes[a] + '  ' + a);

if (check) {
  if (changed) {
    console.log('\n' + changed + ' file(s) have stale asset stamps:');
    stale.forEach((f) => console.log('  ' + f));
    console.log('\nrun: node tools/bump-assets.js');
    process.exit(1);
  }
  console.log('\nall asset stamps are current');
} else {
  console.log('\n' + (changed ? changed + ' HTML file(s) updated' : 'already current'));
}
