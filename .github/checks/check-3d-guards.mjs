#!/usr/bin/env node
import fs from 'node:fs';

const target = process.argv[2] || 'index.html';
const html = target === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(target, 'utf8');

const dataIdx = html.lastIndexOf('const DATA =');
if (dataIdx < 0) {
  console.error('check-3d-guards: could not locate application <script>');
  process.exit(1);
}
const scriptEnd = html.indexOf('</script>', dataIdx);
const appSrc = html.slice(dataIdx, scriptEnd);
const baseLine = html.slice(0, dataIdx).split('\n').length;
const lines = appSrc.split('\n');

const errors = [];

lines.forEach((line, i) => {
  if (i === 0) return; // skip `const DATA = ...`
  const ln = baseLine + i;
  // Strip single-line comments (preserving URLs) for code pattern checks
  const code = line.replace(/https?:\/\/\S+/g, '').replace(/\/\/.*$/, '');

  // 1. Direct G.controls().target access crashes before OrbitControls initializes
  if (/G\.controls\(\)\s*\.\s*target\b/.test(code)) {
    errors.push(`L${ln}: direct G.controls().target access. Fix: use ctrlTarget() which safely guards G.controls() and .target.`);
  }

  // 2. Direct nById(...).x/y/z crashes when a node is missing or pre-layout
  if (/nById\([^)]*\)\s*\.\s*[xyz]\b/.test(code)) {
    errors.push(`L${ln}: unguarded nById(...).x/y/z access. Fix: use nodePos(nById(...)) so missing/pre-layout coordinates default safely.`);
  }

  // 3. Hand-rolled link endpoint checks (historically missed checking target `t` or finite coords)
  if (/typeof\s+[a-z_$][\w$]*\s*[!=]==?\s*['"]object['"]/.test(code) && !/\blinkEnds\s*=/.test(code) && /\b(?:l\.source|l\.target)\b/.test(code)) {
    errors.push(`L${ln}: ad-hoc link endpoint guard. Fix: use linkEnds(l) so both source and target objects and coordinates are validated together.`);
  }

  // 4. O(N) nodes.find(...) scans instead of O(1) nById(...)
  if (/\bnodes\.find\s*\(/.test(code)) {
    errors.push(`L${ln}: O(N) nodes.find(...) lookup. Fix: use O(1) nById(id) backed by the nodeById Map.`);
  }

  // 5. Unguarded fallback card element `fb.classList` in focus-view projection
  if (/\bfb\.classList\b/.test(code) && !/\bfb\s*&&\s*\(?fb\.classList\b/.test(code)) {
    errors.push(`L${ln}: unguarded fb.classList access. Fix: guard \`fb&&(fb.classList...)\` (or use fvFallbackDot(T)) in case the focus card is absent.`);
  }
});

if (errors.length) {
  console.error(`check-3d-guards: ${errors.length} violation(s) found:\n` + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log('check-3d-guards: OK');
