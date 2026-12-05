#!/usr/bin/env node
import fs from 'node:fs';

const target = process.argv[2] || 'index.html';
const html = target === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(target, 'utf8');

const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
if (!styleMatch) {
  console.error('check-css: could not find <style> block');
  process.exit(1);
}

const styleStartLine = html.slice(0, styleMatch.index).split('\n').length;
const rawCss = styleMatch[1];
// Preserve newlines when stripping comments so line numbers stay exact.
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
const lineAt = idx => styleStartLine + css.slice(0, idx).split('\n').length - 1;

const errors = [];

// Parse CSS rules (handles @media / @supports nesting).
function extractRules(src, offset = 0, out = []) {
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (i >= src.length) break;
    const selStart = i;
    while (i < src.length && src[i] !== '{' && src[i] !== '}') i++;
    if (i >= src.length || src[i] === '}') { i++; continue; }
    const header = src.slice(selStart, i).trim();
    let depth = 1;
    const bodyStart = ++i;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    const body = src.slice(bodyStart, i - 1);
    if (/^@(?:media|supports)\b/i.test(header)) {
      extractRules(body, offset + bodyStart, out);
    } else if (!/^@keyframes\b/i.test(header)) {
      out.push({ selector: header, body, offset: offset + selStart, bodyOffset: offset + bodyStart });
    }
  }
  return out;
}

const rules = extractRules(css);

// 1. 16px font-size floor
const fontPxRe = /(?:^|[;\s])font(?:-size)?\s*:[^;]*?\b(\d+(?:\.\d+)?)px\b/gi;
for (const r of rules) {
  let m;
  fontPxRe.lastIndex = 0;
  while ((m = fontPxRe.exec(r.body))) {
    const px = parseFloat(m[1]);
    if (px < 16) {
      errors.push(`L${lineAt(r.bodyOffset + m.index)} [${r.selector}]: font size ${px}px is below 16px. Fix: raise to >= 16px to preserve mobile readability.`);
    }
  }
}

// 2. 44px touch-target floor on interactive selectors
const interactiveRe = /(?:^|[\s,>+~])(button|input|textarea|summary|\.btn\b|\.chip\b|\.more\b|\.badge\b|\.fbrow\b|#handle\b|#menuBtn\b|#info-close\b|\.editAdd\b|\.relCard\b|\.relUrl\b|\.relSeg\b|\.dd\s+li\b|\.switch\b|\[role=(?:"?(?:button|option)"?)\])/i;
const minDimRe = /\bmin-(height|width)\s*:\s*(\d+(?:\.\d+)?)px\b/gi;
for (const r of rules) {
  if (!interactiveRe.test(r.selector)) continue;
  let m;
  minDimRe.lastIndex = 0;
  while ((m = minDimRe.exec(r.body))) {
    const px = parseFloat(m[2]);
    if (px > 0 && px < 44) {
      errors.push(`L${lineAt(r.bodyOffset + m.index)} [${r.selector}]: min-${m[1]}:${px}px is below 44px. Fix: use >= 44px for interactive touch targets.`);
    }
  }
}

// 3. Single-source border tokens (--edge / --ghost)
const rootRule = rules.find(r => r.selector === ':root');
if (!rootRule || !/--edge\s*:/.test(rootRule.body) || !/--ghost\s*:/.test(rootRule.body)) {
  errors.push(`L${rootRule ? lineAt(rootRule.offset) : styleStartLine} [:root]: missing --edge or --ghost custom property. Fix: define --edge and --ghost once in :root.`);
}

const staleBorderHexRe = /#(?:4A57A6|3A4580|5B69BF|6573A6)\b/gi;
const edgeGhostFallbackRe = /var\(\s*--(edge|ghost)\s*,[^)]+\)/g;
for (const r of rules) {
  if (r.selector === ':root') continue;
  let m;
  edgeGhostFallbackRe.lastIndex = 0;
  while ((m = edgeGhostFallbackRe.exec(r.body))) {
    errors.push(`L${lineAt(r.bodyOffset + m.index)} [${r.selector}]: redundant fallback in ${m[0]}. Fix: use var(--${m[1]}) directly (:root defines the default).`);
  }
  const masked = r.body.replace(edgeGhostFallbackRe, s => ' '.repeat(s.length));
  staleBorderHexRe.lastIndex = 0;
  while ((m = staleBorderHexRe.exec(masked))) {
    errors.push(`L${lineAt(r.bodyOffset + m.index)} [${r.selector}]: hardcoded border colour ${m[0]}. Fix: use var(--edge) or var(--ghost) so dark-mode borders stay in one place.`);
  }
}

// 4. Invalid var(...) token concatenation (e.g., var(--cousinAlt,#ff7ab8)1a)
const badVarRe = /var\([^()]*?(?:\([^()]*\)[^()]*?)*\)[0-9a-fA-F]+\b/g;
{
  let m;
  while ((m = badVarRe.exec(css))) {
    errors.push(`L${lineAt(m.index)}: invalid CSS var() suffix "${m[0]}". Fix: define a dedicated custom property (e.g. --cousinBg) instead of appending hex digits to var().`);
  }
}

// 5. No unused custom properties in html[data-theme=book]
const allUsedVars = new Set();
for (const m of html.matchAll(/var\(\s*(--[\w-]+)/g)) allUsedVars.add(m[1]);
for (const r of rules) {
  if (r.selector !== 'html[data-theme=book]') continue;
  for (const m of r.body.matchAll(/(--[\w-]+)\s*:/g)) {
    if (!allUsedVars.has(m[1])) {
      errors.push(`L${lineAt(r.bodyOffset + m.index)} [${r.selector}]: unused CSS custom property ${m[1]}. Fix: remove ${m[1]} or reference it via var(${m[1]}).`);
    }
  }
}

if (errors.length) {
  console.error(`check-css: ${errors.length} violation(s) found:\n` + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log('check-css: OK');
