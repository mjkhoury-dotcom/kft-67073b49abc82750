#!/usr/bin/env node
import fs from 'node:fs';

const target = process.argv[2] || 'index.html';
const html = target === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(target, 'utf8');

const dataIdx = html.lastIndexOf('const DATA =');
if (dataIdx < 0) {
  console.error('check-no-monkeypatch: could not locate application <script>');
  process.exit(1);
}
const scriptEnd = html.indexOf('</script>', dataIdx);
const appSrc = html.slice(dataIdx, scriptEnd);
const baseLine = html.slice(0, dataIdx).split('\n').length;
const lines = appSrc.split('\n');

const stripComments = line => line.replace(/https?:\/\/\S+/g, '').replace(/\/\/.*$/, '');
const errors = [];

function hasEmptyIfBlock(code) {
  let idx = 0;
  while (true) {
    const m = /\bif\s*\(/.exec(code.slice(idx));
    if (!m) return false;
    let p = idx + m.index + m[0].length - 1;
    let depth = 0;
    for (; p < code.length; p++) {
      if (code[p] === '(') depth++;
      else if (code[p] === ')') { depth--; if (depth === 0) break; }
    }
    if (depth === 0 && /^\s*\{\s*\}/.test(code.slice(p + 1))) return true;
    idx = p + 1;
  }
}

// 1. Collect named function declarations in app script
const declaredFns = new Map();
lines.forEach((line, i) => {
  if (i === 0) return;
  const code = stripComments(line);
  for (const m of code.matchAll(/\bfunction\s+([a-zA-Z_$][\w$]*)\s*\(/g)) {
    if (!declaredFns.has(m[1])) declaredFns.set(m[1], baseLine + i);
  }
});

let inFrameFn = null;
let frameBraceDepth = 0;

lines.forEach((line, i) => {
  if (i === 0) return;
  const ln = baseLine + i;
  const code = stripComments(line);

  // 1a. Reassignment of a declared function (e.g. bkTree = function(){...}, fvSvg = (o=>...)(fvSvg))
  for (const [fn, declLn] of declaredFns) {
    if (ln <= declLn) continue;
    const re = new RegExp(`(?:^|[;{}])\\s*${fn}\\s*=\\s*(?:function\\b|\\([^)]*\\)\\s*=>|\\(\\s*[a-zA-Z_$][\\w$]*\\s*=>)`);
    if (re.test(code)) {
      errors.push(`L${ln}: monkey-patches declared function \`${fn}\` (defined at L${declLn}). Fix: edit \`${fn}\` in place instead of overwriting/wrapping it later.`);
    }
  }

  // 1b. Wrapper pattern `const _x = fn; fn = ...` (e.g. styleNode wrapping)
  const wrapM = code.match(/\bconst\s+(_[a-zA-Z0-9_$]+)\s*=\s*([a-zA-Z_$][\w$]*)\s*;\s*\2\s*=/);
  if (wrapM) {
    errors.push(`L${ln}: wraps \`${wrapM[2]}\` via \`${wrapM[1]}\`. Fix: integrate the behavior directly into \`${wrapM[2]}\` instead of layering a wrapper.`);
  }

  // 1c. Wrapping G.linkVisibility() post-init
  if (/const\s+_[a-zA-Z0-9_$]+\s*=\s*G\.linkVisibility\s*\(\s*\)/.test(code)) {
    errors.push(`L${ln}: wraps G.linkVisibility() post-init. Fix: fold the condition into the initial .linkVisibility(...) callback.`);
  }

  // 2. Empty if (...) {} blocks (handles nested parens in condition)
  if (hasEmptyIfBlock(code)) {
    errors.push(`L${ln}: empty \`if (...){}\` block. Fix: remove dead branch or implement the intended logic.`);
  }

  // 3. Redundant restyleAll(); refresh()
  if (/\brestyleAll\s*\(\s*\)\s*;\s*refresh\s*\(\s*\)/.test(code)) {
    errors.push(`L${ln}: redundant \`restyleAll();refresh()\` (refresh() already calls restyleAll()). Fix: call \`refresh()\` once.`);
  }

  // 4. DOM querySelector inside per-frame rAF callbacks
  const frameStart = code.match(/\b(?:function\s+(bkBranchFrame|bkLoop)|const\s+(posLinkBatch)\s*=)/);
  if (frameStart) {
    inFrameFn = frameStart[1] || frameStart[2];
    frameBraceDepth = 0;
  }
  if (inFrameFn) {
    if (/\bquerySelector(?:All)?\s*\(/.test(code)) {
      errors.push(`L${ln}: DOM \`querySelector\` inside 60fps frame function \`${inFrameFn}\`. Fix: run DOM updates on state transitions (e.g. \`thApply\`) instead of polling every frame.`);
    }
    for (const ch of code) {
      if (ch === '{') frameBraceDepth++;
      else if (ch === '}') frameBraceDepth--;
    }
    if (frameBraceDepth <= 0 && code.includes('}')) {
      inFrameFn = null;
    }
  }
});

// 5. Dead/write-only top-level `let` variables in the app IIFE
const codeAll = lines.slice(1).map(stripComments).join('\n');
const topLetRe = /^let\s+([^;]+);/gm;
for (const m of codeAll.matchAll(topLetRe)) {
  const listStart = m.index + m[0].indexOf(m[1]);
  let depth = 0, part = '', partStart = listStart, parts = [];
  for (let idx = 0; idx < m[1].length; idx++) {
    const ch = m[1][idx];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      parts.push({ text: part, offset: partStart });
      part = '';
      partStart = listStart + idx + 1;
    } else {
      part += ch;
    }
  }
  if (part) parts.push({ text: part, offset: partStart });

  for (const { text, offset } of parts) {
    const nm = text.match(/^\s*([a-zA-Z_$][\w$]*)/);
    if (!nm) continue;
    const id = nm[1];
    const declPos = offset + text.indexOf(id);
    const occ = [...codeAll.matchAll(new RegExp(`(?<!\\.)\\b${id}\\b`, 'g'))];
    const uses = occ.filter(om => om.index !== declPos);
    if (uses.length === 0) {
      errors.push(`unused variable \`${id}\` in application script. Fix: remove dead declaration.`);
      continue;
    }
    const isAssign = om => {
      const before = codeAll.slice(Math.max(0, om.index - 24), om.index);
      const after = codeAll.slice(om.index + id.length, om.index + id.length + 12);
      return /^\s*=(?!=)/.test(after) && !/(?:&&|\|\||\?|:|,|\()\s*$/.test(before);
    };
    const isClearOnly = om => {
      const before = codeAll.slice(Math.max(0, om.index - 24), om.index);
      const after = codeAll.slice(om.index + id.length, om.index + id.length + 12);
      return /(?:clear(?:Timeout|Interval)|cancelAnimationFrame)\s*\(\s*$/.test(before) && /^\s*\)/.test(after);
    };
    const hasRead = uses.some(om => !isAssign(om));
    const onlyCleared = uses.every(om => isClearOnly(om));
    if (!hasRead) {
      errors.push(`write-only / never-read variable \`${id}\` in application script. Fix: remove dead variable.`);
    } else if (onlyCleared) {
      errors.push(`never-assigned timer variable \`${id}\` (only passed to clearTimeout/cancel). Fix: remove dead timer variable.`);
    }
  }
}

if (errors.length) {
  console.error(`check-no-monkeypatch: ${errors.length} violation(s) found:\n` + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log('check-no-monkeypatch: OK');
