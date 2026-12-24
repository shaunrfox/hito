// Builds src/codec/model.json, the frozen letter model behind the name code.
// Usage: node tools/build-model.mjs <folder with the npm name packages>
//
// NEVER rebuild model 1 once a print has sold: old prints are read back with it.
import { writeFileSync } from 'node:fs';
import { isHeldOut, loadCorpus } from './corpus.mjs';

const END = '\u0000';
const D = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
const { first, last } = loadCorpus(process.argv[2]);

// Letters with a clean one-to-one capital. Frozen here so that a later Unicode
// version in a browser can never change how an old print reads.
const chars = new Set();
for (const map of [first, last]) for (const s of map.values()) for (const n of s) for (const c of n) chars.add(c);
for (let i = 32; i < 127; i++) chars.add(String.fromCharCode(i));
for (const [a, b] of [[0xa1, 0x17f], [0x386, 0x3ce], [0x400, 0x45f], [0x531, 0x586]])
  for (let i = a; i <= b; i++) if (/\p{L}/u.test(String.fromCodePoint(i))) chars.add(String.fromCodePoint(i));
const pairs = new Map();
for (const c of chars) {
  const lo = c.toLowerCase();
  const up = lo.toUpperCase();
  if (lo !== up && [...lo].length === 1 && [...up].length === 1 && up.toLowerCase() === lo) pairs.set(lo, up);
}
const upToLo = new Map([...pairs].map(([l, u]) => [u, l]));
const fold = (n) => [...n].map((c) => upToLo.get(c) ?? c).join('');

const o0 = new Map(), o1 = new Map(), o2 = new Map(), o3 = new Map();
const bump = (m, ctx, s, w) => {
  const t = m.get(ctx) ?? m.set(ctx, new Map()).get(ctx);
  t.set(s, (t.get(s) ?? 0) + w);
};
const learn = (name, w) => {
  const s = [...fold(name), END];
  let a = END, b = END, z = END;
  for (const c of s) {
    o0.set(c, (o0.get(c) ?? 0) + w);
    bump(o1, b, c, w); bump(o2, a + b, c, w); bump(o3, z + a + b, c, w);
    z = a; a = b; b = c;
  }
};
const EN = new Set(['en', 'en_US', 'en_GB', 'en_AU', 'en_CA', 'en_IE', 'es', 'es_MX']);
for (const [key, set] of first) {
  const w = (EN.has(key) ? 3 : 1) * Math.min(3, Math.sqrt(400 / set.size));
  const lasts = [...(last.get(key) ?? [])].filter((n) => !isHeldOut(n));
  let i = 0;
  for (const n of set) {
    if (isHeldOut(n)) continue;
    learn(n, w);
    if (lasts.length) learn(`${n} ${lasts[i++ % lasts.length]}`, w / 6);
  }
}

const pack = (table, keepMin, max) => {
  const total = [...table.values()].reduce((x, y) => x + y, 0);
  const kept = [...table].filter(([, f]) => f >= keepMin).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  if (!kept.length) return null;
  const scale = Math.min(1, max / kept[0][1]);
  // The escape weight: roughly how often something new turned up here.
  const esc = Math.max(1, Math.min(63, Math.round((table.size * 0.55 + (total - kept.reduce((x, [, f]) => x + f, 0))) * scale)));
  return D[esc] + kept.map(([c, f]) => c + D[Math.max(1, Math.min(63, Math.round(f * scale)))]).join('');
};
const [M1, M2, M3] = [0.5, 1.4, 5].map(Number);
const packAll = (m, min, minTotal) => {
  const out = {};
  for (const ctx of [...m.keys()].sort()) {
    const t = m.get(ctx);
    if ([...t.values()].reduce((x, y) => x + y, 0) < minTotal) continue;
    const p = pack(t, min, 63);
    if (p) out[ctx] = p;
  }
  return out;
};
for (const c of chars) { const k = upToLo.get(c) ?? c; if (!o0.has(k)) o0.set(k, 0.5); }
const zero = [...o0].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
const s0 = 4000 / zero[0][1];
const model = {
  version: 1,
  capitals: [...pairs].sort().map(([l, u]) => l + u).join(''),
  order0: zero.map(([c]) => c).join(''),
  freq0: zero.map(([, f]) => Math.max(1, Math.round(f * s0))),
  order1: packAll(o1, M1, 4),
  order2: packAll(o2, M2, 8),
  order3: packAll(o3, 2, Number(process.env.T3 ?? 12)),
};
const text = JSON.stringify(model);
writeFileSync(new URL('../src/codec/model.json', import.meta.url), text);
console.log('model bytes', Buffer.byteLength(text), 'symbols', zero.length, 'o1', Object.keys(model.order1).length, 'o2', Object.keys(model.order2).length, 'o3', Object.keys(model.order3).length);
