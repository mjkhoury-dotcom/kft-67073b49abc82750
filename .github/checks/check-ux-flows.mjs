#!/usr/bin/env node
import fs from 'node:fs';

const target = process.argv[2] || 'index.html';
const html = target === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(target, 'utf8');

const dataIdx = html.lastIndexOf('const DATA =');
if (dataIdx < 0) {
  console.error('check-ux-flows: could not locate application <script>');
  process.exit(1);
}
const scriptEnd = html.indexOf('</script>', dataIdx);
const appSrc = html.slice(dataIdx, scriptEnd);
const baseLine = html.slice(0, dataIdx).split('\n').length;
const lines = appSrc.split('\n');

const stripComments = line => line.replace(/https?:\/\/\S+/g, '').replace(/\/\/.*$/, '');
const errors = [];

// 1. `goMe` must use REL_ME (never tree owner `ME`) and delegate missing-me to startFindYourself
const goMeStart = lines.findIndex((l, i) => i > 0 && /\b(?:const|let|var)\s+goMe\s*=|\bfunction\s+goMe\b/.test(l));
if (goMeStart < 0) {
  errors.push('could not find `goMe` handler in application script.');
} else {
  const goMeChunk = lines.slice(goMeStart, goMeStart + 6).join('\n');
  const goMeEndIdx = goMeChunk.indexOf("$('pinMe')");
  const goMeBody = (goMeEndIdx > 0 ? goMeChunk.slice(0, goMeEndIdx) : lines[goMeStart]).replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\bME\b/.test(goMeBody)) {
    errors.push(`L${baseLine + goMeStart}: \`goMe\` references tree owner \`ME\`. Fix: only jump to \`REL_ME\` (saved visitor identity), otherwise call \`startFindYourself(null)\`.`);
  }
  if (!/\bstartFindYourself\s*\(/.test(goMeBody)) {
    errors.push(`L${baseLine + goMeStart}: \`goMe\` does not call \`startFindYourself(null)\` when no \`REL_ME\` is saved. Fix: use the shared \`startFindYourself\` helper.`);
  }
}

// 2. Single source of truth for toast, find-yourself flow, mailto links, and no stale opening-view comment
lines.forEach((line, i) => {
  if (i === 0) return;
  const ln = baseLine + i;
  const code = stripComments(line);

  // 2a. Raw $('toast') access outside showToast/hideToast
  if (/\$\(['"]toast['"]\)/.test(code) && !/\bfunction\s+(?:showToast|hideToast)\b/.test(code)) {
    errors.push(`L${ln}: direct \`$('toast')\` manipulation outside \`showToast\`/\`hideToast\`. Fix: call \`showToast(msg, ms)\` / \`hideToast()\` so timers cancel cleanly.`);
  }

  // 2b. Duplicated find-yourself prompt setup outside startFindYourself
  if (/\bfindMeHintShow\s*\(/.test(code) && !/\bfunction\s+(?:findMeHintShow|startFindYourself)\b/.test(code)) {
    errors.push(`L${ln}: calls \`findMeHintShow\` directly instead of \`startFindYourself(pid)\`. Fix: route all "find yourself" flows through \`startFindYourself\`.`);
  }

  // 2c. Direct 'mailto:' string construction outside mailtoLink
  if (/['"]mailto:['"]/.test(code) && !/\bfunction\s+mailtoLink\b/.test(code)) {
    errors.push(`L${ln}: builds \`mailto:\` URL inline. Fix: use \`mailtoLink(subject, body)\`.`);
  }

  // 2d. Stale comment contradicting overview-by-default opening view
  if (/opening view:\s*zoom onto Me/i.test(line)) {
    errors.push(`L${ln}: stale comment claims opening view zooms onto Me (it opens on the whole-tree overview unless linked or REL_ME is saved). Fix: remove or update the comment.`);
  }
});

if (errors.length) {
  console.error(`check-ux-flows: ${errors.length} violation(s) found:\n` + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log('check-ux-flows: OK');
