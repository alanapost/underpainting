// Spacing check (DESIGN.md "Spacing"): renders every public page at phone and desktop width and measures
// each visible gap from the baseline of one thing to the cap top of the next, as a reader sees it.
// Each gap is named by what it sits between and must match the rule for that relationship.
// Run: node scripts/spacing-check.mjs [extra-url ...]   (needs playwright-core and a Chromium: CHROMIUM=/path)
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { extname, join } from 'node:path';
import { createRequire } from 'node:module';
const need = createRequire(import.meta.url);
const { chromium } = (() => { try { return need('playwright-core'); } catch { return need('playwright'); } })();

const ROOT = new URL('..', import.meta.url).pathname;
// Rules in px: [phone, desktop]; every gap may be off by TOL (glyph overshoot, rounding).
const RULES = {
  // inside one item
  'text>text': [24, 24], 'head>text': [[16, 24], [16, 32]], 'text>head': [[16, 24], [16, 24]], 'head>head': [[16, 24], [16, 24]],
  'text>action': [24, 24], 'head>action': [24, 24], 'action>text': [[16, 24], [16, 24]], 'action>action': [24, 24],
  'text>field': [[8, 16], [8, 16]], 'field>text': [[8, 16], [8, 16]], 'field>action': [[16, 24], [16, 24]], 'action>field': [[16, 24], [16, 24]],
  'small>small': [[16, 24], [16, 24]], 'small>text': [[16, 24], [16, 24]], 'text>small': [[16, 24], [16, 24]], 'small>action': [24, 24], 'action>small': [[16, 24], [16, 24]], 'head>small': [[16, 24], [16, 24]], 'small>head': [[16, 24], [16, 24]], 'field>small': [[16, 24], [16, 24]],
  // labels and captions sit close to what they name
  'text>meta': [[8, 16], [8, 16]], 'head>meta': [[8, 16], [8, 16]], 'meta>text': [[16, 24], [16, 24]], 'meta>head': [[16, 24], [16, 24]], 'meta>small': [[16, 24], [16, 24]], 'meta>field': [[8, 16], [8, 16]], 'pic>meta': [[8, 16], [8, 16]], 'in-item': [[16, 40], [16, 40]], 'option>option': [[8, 16], [8, 16]], 'head>option': [[8, 16], [8, 16]], 'text>option': [[8, 16], [8, 16]], 'tile dark-edge>content': [40, 40], 'tile content>dark-edge': [40, 40],
  // the picture band's opening text is one composition: looser steps, same scale
  'band head>text': [[8, 40], [8, 40]], 'band text>text': [[16, 40], [16, 40]], 'band head>head': [[8, 40], [8, 40]], 'band text>action': [[24, 40], [24, 40]], 'band head>action': [[24, 40], [24, 40]], 'band action>action': [40, 40], 'band action>text': [[16, 24], [16, 24]],
  // between items, sections and dark edges
  'field-row': [[32, 40], [32, 40]], 'row>row': [[32, 56], [32, 56]], 'tile>tile': [40, 64], 'item>item': [40, 64], 'heading>items': [40, 40],
  'rule balance': [0, 0], 'dark-edge>content': [40, 64], 'content>dark-edge': [40, 64], 'section>section': [64, 96],
};
const TOL = 6;
const WIDTHS = [390, 1280];

const pages = execSync('git ls-files "*.html"', { cwd: ROOT }).toString().split('\n')
  .filter(f => f && !/^(brand|members)\//.test(f)).map(f => '/' + f.replace(/index\.html$/, ''));
const extra = process.argv.slice(2);

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const server = createServer((q, s) => {
  let p = join(ROOT, decodeURIComponent(q.url.split(/[?#]/)[0]));
  if (p.endsWith('/')) p += 'index.html';
  if (!existsSync(p)) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }); s.end(readFileSync(p));
}).listen(0);
const base = `http://localhost:${server.address().port}`;

// Runs in the page: finds visible blocks, their ink top (cap height) and baseline, and the gaps between them.
function measure() {
  const LEAF = 'h1,h2,h3,p,li,summary,figcaption,label,legend,.help,.area,.t,input,textarea,button,a.btn,a.textlink,img,video,aside';
  const GROUP = '.item,.tile,.tier,details,.agroup,.field,fieldset,form,.body,.stack,.more>div,.hero-in,.prose,aside,figure,footer';
  const ROWS = 'details,.qs>*';
  const ctx = document.createElement('canvas').getContext('2d');
  const shown = e => { const r = e.getBoundingClientRect(); if (r.height < 1 || r.width < 1) return false; const d = e.closest('details:not([open])'); if (d && !e.closest('summary')) return false; for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x); if (c.visibility === 'hidden' || c.display === 'none') return false; } return true; };
  const dark = (e, self) => { for (let x = self ? e : e.parentElement; x && x !== document.body; x = x.parentElement) { const c = getComputedStyle(x); const m = c.backgroundColor.match(/[\d.]+/g); if (c.backgroundImage !== 'none' && x.tagName !== 'HTML') return x; if (m && (m[3] ?? 1) > .5 && (+m[0] + +m[1] + +m[2]) / 3 < 80) return x; } return null; };
  const boxy = e => /^(INPUT|TEXTAREA|IMG|VIDEO|ASIDE)$/.test(e.tagName) || (e.matches('button,a.btn') && getComputedStyle(e).borderTopStyle !== 'none');
  const ink = e => { // [top, bottom] of what you see: box edges for boxes, cap top and last baseline for text
    const r = e.getBoundingClientRect(), y = scrollY;
    if (boxy(e)) return [r.top + y, r.bottom + y];
    const c = getComputedStyle(e), pt = parseFloat(c.paddingTop), pb = parseFloat(c.paddingBottom);
    if (c.textBoxTrim && c.textBoxTrim !== 'none') return [r.top + y + pt, r.bottom + y - pb];
    ctx.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    const m = ctx.measureText('H'), fa = m.fontBoundingBoxAscent, fd = m.fontBoundingBoxDescent, cap = m.actualBoundingBoxAscent;
    const lh = c.lineHeight === 'normal' ? fa + fd : parseFloat(c.lineHeight), half = (lh - fa - fd) / 2;
    return [r.top + y + pt + half + fa - cap, r.bottom + y - pb - half - fd];
  };
  const kind = e => e.matches('img,video') ? 'pic' : e.matches('.area,.help,figcaption') ? 'meta' : e.matches('input,textarea,.row > *') ? 'field' : e.closest('.choices') ? 'option' : (e.matches('a.btn,a.textlink,button') || (e.tagName === 'P' && e.children.length === 1 && e.children[0].tagName === 'A' && e.textContent.trim() === e.children[0].textContent.trim())) ? 'action' : e.matches('h1,h2,h3,legend,.line,.big,.price,summary') ? 'head' : parseFloat(getComputedStyle(e).fontSize) < 17 ? 'small' : 'text';
  const leaves = [...document.querySelectorAll(LEAF)].filter(e => shown(e) && !e.closest('header.top,nav,.vh,.hp,.ground,[aria-hidden=true]') && !(e.parentElement.closest(LEAF.replace(',img,video', '')))).map(e => {
    const [t, b] = ink(e), r = e.getBoundingClientRect(), sec = e.closest('section,footer'), d = dark(e);
    const head2 = e.tagName === 'H2' && !e.parentElement.closest(GROUP);
    return { e, t, b, x: r.left, x2: r.right, k: kind(e), sec, grp: head2 ? e : (e.closest(GROUP) || e.parentElement), head2, d: d && d !== sec ? d : null, txt: (e.textContent || e.alt || '').trim().slice(0, 30) };
  });
  const gaps = [], add = (rel, a, b, gap, why) => gaps.push({ rel, gap: Math.round(gap), at: `${why || ''}"${a}" → "${b}"` });
  const over = (a, b) => Math.min(a.x2, b.x2) - Math.max(a.x, b.x) > 20;
  // 1. inside a group: each block to the lowest block above it in the same column
  for (const c of leaves) {
    const a = leaves.filter(a => a !== c && a.grp === c.grp && a.b <= c.t + 2 && over(a, c)).sort((p, q) => q.b - p.b)[0];
    if (a && !(a.k === 'head' && c.k === 'head' && Math.abs(a.x - c.x) > 40)) add((a.e.closest('.hero-in') ? 'band ' : '') + a.k + '>' + c.k, a.txt, c.txt, c.t - a.b);
  }
  // 2. between groups in a section: a dark box counts as one group with its own edges
  const G = new Map();
  for (const l of leaves) {
    const key = l.d || l.grp, r = l.d ? l.d.getBoundingClientRect() : null;
    if (!G.has(key)) G.set(key, { t: r ? r.top + scrollY : 1e9, b: r ? r.bottom + scrollY : -1, x: 1e9, x2: -1, sec: l.sec, dark: !!l.d, head2: l.head2, row: !!(l.grp.closest && l.grp.closest(ROWS)), tile: !!(l.grp.closest && l.grp.closest('.tile')), field: !!(l.grp.closest && l.grp.closest('.field,fieldset')), txt: l.txt, inner: [] });
    const g = G.get(key); g.x = Math.min(g.x, l.x); g.x2 = Math.max(g.x2, l.x2); g.inner.push(l);
    if (!g.dark) { g.t = Math.min(g.t, l.t); g.b = Math.max(g.b, l.b); }
  }
  for (const g of G.values()) if (g.dark) {
    add((g.inner[0].e.closest('.tile') ? 'tile ' : '') + 'dark-edge>content', '[dark box]', g.txt, Math.min(...g.inner.map(l => l.t)) - g.t);
    add((g.inner[0].e.closest('.tile') ? 'tile ' : '') + 'content>dark-edge', g.inner.at(-1).txt, '[dark box]', g.b - Math.max(...g.inner.map(l => l.b)));
  }
  const groups = [...G.values()];
  for (const c of groups) {
    let a = groups.filter(a => a !== c && a.sec === c.sec && a.b <= c.t + 2 && over(a, c)).sort((p, q) => q.b - p.b)[0];
    if (!a) continue;
    // a block wider than the one above starts a new row: measure from the lowest line of that whole row
    if (c.x < a.x - 2 || c.x2 > a.x2 + 2) for (const m of groups) if (m !== c && m.sec === c.sec && m.b <= c.t + 2 && m.b > a.b && m.t < a.b && m.b > a.t && !over(m, a)) a = m;
    const host = x => x.inner[0].e.closest('.item,.tile,.tier');
    const rel = a.head2 ? 'heading>items' : host(a) && host(a) === host(c) ? 'in-item' : a.tile && c.tile ? 'tile>tile' : a.field && c.field ? 'field-row' : a.row && c.row ? 'row>row' : 'item>item';
    add(rel, a.txt, c.txt, c.t - a.b);
  }
  // 3. between sections: a dark section counts by its edges, a light one by its ink
  const S = new Map();
  for (const l of leaves) { if (!l.sec) continue; if (!S.has(l.sec)) S.set(l.sec, { t: 1e9, b: -1, txt: l.txt, el: l.sec }); const s = S.get(l.sec); s.t = Math.min(s.t, l.t); s.b = Math.max(s.b, l.b); }
  const secs = [...S.values()].sort((p, q) => p.t - q.t);
  for (const s of secs) if (dark(s.el, true) === s.el) {
    const r = s.el.getBoundingClientRect(); s.dt = r.top + scrollY; s.db = r.bottom + scrollY;
    if (s.el.matches(':not(.hero)')) add('dark-edge>content', '[dark section]', s.txt, s.t - s.dt);
    add('content>dark-edge', s.txt, '[dark section end]', s.db - s.b);
  }
  for (let i = 1; i < secs.length; i++) { const a = secs[i - 1], c = secs[i]; add(a.dt != null || c.dt != null ? 'content>dark-edge' : 'section>section', a.txt, c.txt, (c.dt ?? c.t) - (a.db ?? a.b)); }
  // 4. a rule between two blocks sits halfway: the gap above it matches the gap below it
  for (const el of document.querySelectorAll('main *')) {
    const c = getComputedStyle(el), prev = el.previousElementSibling;
    if (!(parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== 'none') || !prev || prev.matches('h1,h2,h3') || el.matches(LEAF) || boxy(el) || !shown(el)) continue;
    const line = el.getBoundingClientRect().top + scrollY;
    if (prev.getBoundingClientRect().bottom + scrollY > line + 1) continue; // side by side, not above
    const up = leaves.filter(l => prev.contains(l.e)), down = leaves.filter(l => el.contains(l.e));
    if (!up.length || !down.length) continue;
    const above = line - Math.max(...up.map(l => l.b)), below = Math.min(...down.map(l => l.t)) - line;
    add('rule balance', up.at(-1).txt, down[0].txt, Math.abs(above - below), `above ${Math.round(above)} below ${Math.round(below)}: `);
  }
  return gaps;
}

function icons() {
  return [...document.querySelectorAll('svg.icon')].map(s => {
    const a = s.closest('button') || s, cs = getComputedStyle(a.parentElement);
    for (let h = s.closest('[hidden]'); h; h = s.closest('[hidden]')) h.hidden = false;
    const c = document.createElement('canvas').getContext('2d');
    c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const x = c.measureText('x').actualBoundingBoxAscent, H = c.measureText('H').actualBoundingBoxAscent;
    const mk = document.createElement('span');
    mk.style.cssText = 'display:inline-block;width:0;height:0';
    a.parentNode.insertBefore(mk, a);
    const base = mk.getBoundingClientRect().bottom; mk.remove();
    const r = s.getBoundingClientRect(), mid = base - (r.top + r.bottom) / 2;
    return { mid: +mid.toFixed(1), lo: +(x / 2).toFixed(1), hi: +(H / 2).toFixed(1), at: ((s.closest('button, a') || a).getAttribute('aria-label') || (s.closest('button, a') || a).textContent).trim().slice(0, 40) };
  });
}

function covered() {
  return [...document.querySelectorAll('header a, nav a, main a, footer a')].filter(a => {
    const r = a.getClientRects()[0];
    if (!r || !r.width || !r.height || getComputedStyle(a).visibility === 'hidden') return false;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (y < 0 || y > innerHeight) return false;
    const e = document.elementFromPoint(x, y);
    return e && e !== a && !a.contains(e);
  }).map(a => a.textContent.trim().slice(0, 30) || a.getAttribute('aria-label'));
}

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
let count = 0, bad = 0, icount = 0;
for (const url of [...pages.map(p => base + p), ...extra]) for (const w of WIDTHS) {
  const page = await browser.newPage({ viewport: { width: w, height: 900 } });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const gaps = await page.evaluate(measure);
  for (const g of gaps) {
    const rule = RULES[g.rel]; if (!rule) continue; count++;
    const want = rule[w < 800 ? 0 : 1], [lo, hi] = Array.isArray(want) ? want : [want, want];
    if (g.gap < lo - TOL || g.gap > hi + TOL) { bad++; console.log(`SPACING ${url.replace(base, '')} @${w}: ${g.rel} is ${g.gap}px, rule ${lo === hi ? lo : lo + '–' + hi}px  ${g.at}`); }
  }
  await page.evaluate(() => scrollTo(0, 0));
  for (const t of await page.evaluate(covered)) { bad++; console.log(`TAP ${url.replace(base, '')} @${w}: link "${t}" is covered by another element, so a tap misses it`); }
  for (const i of await page.evaluate(icons)) {
    icount++;
    if (i.mid < i.lo - 1 || i.mid > i.hi + 1) { bad++; console.log(`ICON ${url.replace(base, '')} @${w}: centre ${i.mid}px above the baseline, rule ${i.lo}–${i.hi}px (x-height to cap-height middle)  ${i.at}`); }
  }
  await page.close();
}
await browser.close(); server.close();
console.log(`${count} gaps and ${icount} icons measured, ${bad} break a rule.`);
process.exit(bad ? 1 : 0);
