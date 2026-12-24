// Draws the sheets used to judge the look. Needs Playwright with Chromium.
//   node tools/look-sheet.mjs <out folder> [Source Code Pro .woff2]
// choice.png      today's choice of variant beside the first one, typical and worst
// colourways.png  the four colourways, framed on a wall, to scale
// closeup.png     part of an 11 x 14 inch print at about twice its real size
// blind.png       today's card and the new print for the same names, unlabelled
// blind-large.png the same, with today's pattern enlarged to fill the card, so
//                 size alone does not decide it
// blind-lettered*.png  the same two, with the names along the top and side
// lettered.png    three lettered prints
// blind-key.json  which is which, for all four
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { restlessness, weave } from '../src/codec/weave.ts';
import { letterMarks } from '../src/codec/lettered.ts';
import { COLOURWAYS, drawing, LOOK } from '../src/look/look.ts';
import { buildCells } from '../src/pattern.ts';

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? '.');
const font = process.argv[3];
mkdirSync(out, { recursive: true });

let playwright;
for (const from of [import.meta.url, process.execPath]) {
  try {
    playwright ??= createRequire(from)('playwright');
  } catch {}
}
const browser = await playwright.chromium.launch();

const face = font
  ? `@font-face{font-family:'Source Code Pro';font-weight:200 900;src:url(data:font/woff2;base64,${readFileSync(font).toString('base64')})}`
  : '';
const base = `<style>${face}*{box-sizing:border-box}body{margin:0;background:#fff;font:15px/1.4 'Source Code Pro',monospace;color:#33444d}svg{display:block}figure{margin:0}</style>`;

const shot = async (html, name, width, scale = 1) => {
  const page = await browser.newPage({ viewport: { width: Math.ceil(width), height: 400 }, deviceScaleFactor: scale });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ path: name && join(out, name), fullPage: true });
  await page.close();
  return png;
};

const pattern = (w, look, width, crop) => {
  const d = drawing(w, look);
  const box = crop ?? [d.x, d.y, d.width, d.height];
  return `<svg width="${width}" height="${(width * box[3]) / box[2]}" viewBox="${box.join(' ')}"><path d="${d.tint}" fill="${look.colours.tint}"/><path d="${d.thread}" fill="none" stroke="${look.colours.thread}" stroke-width="${d.threadWidth}" stroke-linecap="${d.cap}"/></svg>`;
};

/** The lettered print: names along the top and the side, pattern in the middle. */
const lettered = (names, look, width, height, margin = 0.1) => {
  const w = weave(...names, 'lettered');
  const d = drawing(w, look);
  const { across, down } = letterMarks(...names, w.rule);
  const text = (m, x, y) => `<text x="${x}" y="${y}" fill="${m.on ? '#16242c' : '#8fa6b1'}">${m.text}</text>`;
  const letters = [...across.map((m) => text(m, m.at, -1)), ...down.map((m) => text(m, -0.97, m.at))].join('');
  const dots = d.dots.map((o) => `<circle cx="${o.x}" cy="${o.y}" r="${d.dotRadius}"/>`).join('');
  // The same room is kept on all four sides, so the pattern stays in the middle.
  const room = 1.8;
  const s = Math.min((width * (1 - 2 * margin)) / (d.width + 2 * room), (height - 2 * margin * width) / (d.height + 2 * room));
  const [x, y] = [(width - d.width * s) / 2 - d.x * s, (height - d.height * s) / 2 - d.y * s];
  return `<svg width="${width}" height="${height}" style="background:${look.colours.paper}"><g transform="translate(${x} ${y}) scale(${s})"><svg x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" viewBox="${d.x} ${d.y} ${d.width} ${d.height}"><path d="${d.tint}" fill="${look.colours.tint}"/><g fill="${d.tint ? look.colours.thread : look.colours.dot}">${dots}</g><path d="${d.thread}" fill="none" stroke="${look.colours.thread}" stroke-width="${d.threadWidth}" stroke-linecap="${d.cap}"/></svg><g font-family="'Source Code Pro',monospace" font-size="0.88" font-weight="600" text-anchor="middle" dominant-baseline="central">${letters}</g></g></svg>`;
};

/** A finished print: the pattern with the names under it. All in one unit. */
const print = (names, look, width, height) => {
  const w = weave(...names);
  const d = drawing(w, look);
  const wide = Math.min(width * 0.74, (height * 0.74 * d.width) / d.height);
  return `<div style="width:${width}px;height:${height}px;background:${look.colours.paper};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${height * 0.045}px">${pattern(w, look, wide)}<div style="font:600 ${width * 0.03}px 'Source Code Pro',monospace;letter-spacing:.08em;color:${look.colours.ink}">${names.join(' &amp; ')}</div></div>`;
};

// - - - 1. The choice of variant - - -
const old = await (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hito-'));
  writeFileSync(join(dir, 'weave.ts'), execFileSync('git', ['show', 'a133b6e:src/codec/weave.ts'], { cwd: root }));
  for (const f of ['names.ts', 'model.json']) copyFileSync(join(root, 'src/codec', f), join(dir, f));
  return import(pathToFileURL(join(dir, 'weave.ts')).href);
})();
{
  const names = 'Olivia Noah Sam Tim Christopher Alexandra Grace Liam Priya Arjun Charlotte Benjamin Mia Leo Hannah Jack José Zoë Freya Emily'.split(' ');
  const pairs = names.flatMap((a) => names.filter((b) => b !== a).map((b) => [a, b]));
  // Scores are divided by the grid, so a long name is not worse for being long.
  const score = (w) => restlessness(w) / (w.h.length * w.v.length);
  const ranked = (make) => pairs.map((p) => ({ p, w: make(...p) })).sort((a, b) => score(a.w) - score(b.w));
  const picks = (all) => [...[0.3, 0.5, 0.7].map((f) => all[Math.floor(all.length * f)]), ...all.slice(-4)];
  const row = (title, chosen) => {
    const cells = chosen.map(({ p, w }) => `<figure>${pattern(w, LOOK, 220)}<figcaption>${p.join(' + ')}</figcaption></figure>`);
    return `<h2 style="font-size:17px;margin:28px 0 10px">${title}</h2><div style="display:flex;gap:18px">${cells.slice(0, 3).join('')}<div style="border-left:2px solid #33444d"></div>${cells.slice(3).join('')}</div>`;
  };
  const before = picks(ranked(old.weave));
  await shot(
    `${base}<div style="padding:4px 24px 28px">${row(`Before. Left: three typical. Right: the four worst of ${pairs.length} pairs, by the new score`, before)}${row('The same seven pairs now', before.map(({ p }) => ({ p, w: weave(...p) })))}${row('After. Left: three typical. Right: the new four worst', picks(ranked(weave)))}</div>`,
    'choice.png',
    1740,
  );
}

// - - - 2. On a wall, to scale - - -
{
  const u = 24; // pixels per inch
  const framed = (names, colours, wide, high, draw) => `<div style="padding:${0.7 * u}px;background:linear-gradient(135deg,#e2c9a3,#cda878);box-shadow:0 2px 4px #0003,6px 14px 26px #0003"><div style="box-shadow:inset 0 1px 5px #0004">${draw(names, { ...LOOK, colours }, wide * u, high * u)}</div></div>`;
  for (const [file, draw, pairs] of [
    ['colourways.png', print, [['Olivia', 'Noah'], ['Hannah', 'Jack'], ['Priya', 'Arjun'], ['Freya', 'Leo']]],
    ['colourways-lettered.png', lettered, [['Sam', 'Tim'], ['Shaun', 'Emily'], ['Emily', 'Christopher'], ['Mia', 'Leo']]],
  ])
    await shot(`${base}<div style="background:linear-gradient(#ece9e3,#e4e0d8);height:${38 * u}px;position:relative;padding-top:${6 * u}px"><div style="display:flex;justify-content:center;gap:${3 * u}px">${COLOURWAYS.map((c, i) => framed(pairs[i], c, 11, 14, draw)).join('')}</div>
<div style="position:absolute;left:7%;right:7%;bottom:0;height:${10 * u}px;background:linear-gradient(#b98d5f,#a77c50);border-top:${0.9 * u}px solid #c99d6e"></div></div>`, file, 70 * u);
  const w = weave('Olivia', 'Noah');
  const inches = (11 * 0.74) / (w.h.length);
  const across = 10;
  await shot(`${base}<div style="display:flex;gap:16px;padding:16px;flex-wrap:wrap">${COLOURWAYS.map((colours) => pattern(w, { ...LOOK, colours }, across * inches * 2 * 96 * 1.4, [-0.5, -0.5, across, across])).join('')}</div>`, 'closeup.png', 2 * across * inches * 2 * 96 * 1.4 + 60);
}

// - - - 3. The blind sheet - - -
{
  const css = readFileSync(join(root, 'src/index.css'), 'utf8').replaceAll("'Source Code Pro Variable'", "'Source Code Pro'");
  const W = 480; // a 5 x 7 inch card at 96 to the inch
  const H = 672;
  /** The card as the app draws it now: the same markup and stylesheet. */
  const card = async ([a, b], fill) => {
    const across = Array.from(a).length;
    const down = Array.from(b).length;
    const natural = (letters) => 102 + 24 * letters;
    const fit = Math.min((W - 48) / natural(across), (H - 48) / natural(down));
    const scale = fill ? fit : Math.max(0.6, Math.min(0.75, fit));
    const cells = buildCells(a, b)
      .map((c) => `<div class="block${c.top ? ' h-on' : ''}${c.left ? ' v-on' : ''}">${c.top ? '<div class="h-line"></div>' : ''}${c.left ? '<div class="v-line"></div>' : ''}</div>`)
      .join('');
    const html = `<style>${face}${css}</style><div style="width:${W}px;height:${H}px"><div class="card" style="padding:.25in"><div class="card-scale" style="transform:scale(${scale})"><div class="composition"><div class="h-phrase">${a}</div><div class="v-phrase">${b}</div><div class="pattern"><div class="pattern-container" style="width:calc(${across}*var(--box-size));height:calc(${down}*var(--box-size))">${cells}</div></div></div></div></div></div>`;
    const png = await shot(html, null, W, 2);
    return `<img width="${W}" height="${H}" style="display:block" src="data:image/png;base64,${png.toString('base64')}">`;
  };
  const pairs = [['Olivia', 'Noah'], ['Hannah', 'Jack'], ['Priya', 'Arjun'], ['Charlotte', 'Benjamin'], ['Sam', 'Tim'], ['Emily', 'Christopher'], ['Zoë', 'José'], ['Grace', 'Liam']];
  // A fixed shuffle, so the sheet and its key can always be made again.
  let s = 20261224;
  const shuffle = (list) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      const j = (s >>> 8) % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const order = shuffle(pairs);
  const newFirst = shuffle([1, 1, 1, 1, 0, 0, 0, 0]);
  const key = {};
  for (const [file, fill, make] of [
    ['blind.png', false, print],
    ['blind-large.png', true, print],
    ['blind-lettered.png', false, lettered],
    ['blind-lettered-large.png', true, lettered],
  ]) {
  let html = '';
  for (const [i, names] of order.entries()) {
    const both = { today: await card(names, fill), new: make(names, LOOK, W, H) };
    const sides = newFirst[i] ? ['new', 'today'] : ['today', 'new'];
    key[i + 1] = { names: names.join(' & '), A: sides[0], B: sides[1] };
    html += `<div><div style="font-weight:600;font-size:26px;margin-bottom:10px">${i + 1}</div><div style="display:flex;gap:20px">${sides.map((k, n) => `<figure><div style="box-shadow:0 1px 3px #0004,0 6px 18px #0002">${both[k]}</div><figcaption style="text-align:center;font-size:22px;margin-top:12px">${'AB'[n]}</figcaption></figure>`).join('')}</div></div>`;
  }
  await shot(`${base}<div style="display:grid;grid-template-columns:auto auto;justify-content:center;gap:56px 72px;padding:44px;background:#f1f0ec">${html}</div>`, file, 2180);
  }
  writeFileSync(
    join(out, 'blind-key.json'),
    `${JSON.stringify({ about: 'today = the 2024 Hito card, new = the name print. Four of eight have the new one on the left. Nobody has been asked yet: this sheet is a test, not a result.', key }, null, 2)}\n`,
  );
}

// - - - 4. The lettered print - - -
await shot(
  `${base}<div style="display:flex;gap:28px;align-items:center;padding:28px;background:#f1f0ec">${lettered(['Olivia', 'Noah'], LOOK, 1050, 825)}${lettered(['Emily', 'Christopher'], LOOK, 825, 1050)}${lettered(['Sam', 'Tim'], LOOK, 825, 1050)}</div>`,
  'lettered.png',
  2812,
);

await browser.close();
