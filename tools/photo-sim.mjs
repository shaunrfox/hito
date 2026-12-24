// Makes believable phone photos of a finished print, to test the photo reader.
// These are simulated. They do not replace photos of real prints.
//
// The page is drawn at a real size, then put through: a camera in 3D, lens bend,
// a slightly curled sheet, uneven light, a shadow, glare, white balance, blur,
// sensor noise and JPEG. Everything follows from the seed.
import { cellsOf, cloth, hasStitch, weave } from '../src/codec/weave.ts';
import { COLOURWAYS, lookFor, STYLES } from '../src/look/look.ts';

export const LEVELS = ['easy', 'normal', 'hard'];
/** Paper sizes in mm. */
export const PAGES = { '5x7': [127, 178], '8x10': [203, 254], '11x14': [279, 356] };

const NAMES = ('Olivia Noah Liam Emma Sam Tim Tom Dan Kim Li Bo Ada Max Zoë José Ángel Marie-Hélène Christopher Alexandria ' +
  'Priya Arjun Fatima Omar Yuki Haruto Søren Łukasz Żaneta Дмитрий Анна محمد 陳 さくら 민준 Siobhán Nguyễn Kwame Aaliyah ' +
  'Bartholomew Jo Al Ed Isabella Theodore Charlotte Benjamin Guadalupe Xiomara Wren Kit Bea Ravi Ingrid Thor Mateo Lucía').split(' ');
const LAST = 'Fox Smith Garcia Montgomery Wellington Okafor Nakamura Lindqvist O’Neil Patel Kowalski Fernández Li Ng Abernathy'.split(' ');

export const random = (seed) => {
  let a = (seed * 0x9e3779b1) ^ 0x5bd1e995;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 8; i++) next();
  return Object.assign(next, {
    in: (lo, hi) => lo + (hi - lo) * next(),
    pick: (list) => list[Math.floor(next() * list.length)],
    yes: (chance) => next() < chance,
  });
};

/** Names of all lengths. One in five is made of random letters, so nothing can be learned from the list. */
const someName = (r) => {
  if (r.yes(0.2)) {
    const n = 2 + Math.floor(r() * 9);
    let s = '';
    for (let i = 0; i < n; i++) s += r.pick([...'abcdefghijklmnopqrstuvwxyz']);
    return s[0].toUpperCase() + s.slice(1);
  }
  return r.yes(0.2) ? `${r.pick(NAMES)} ${r.pick(LAST)}` : r.pick(NAMES);
};

// - - - 3 x 3 matrices for the camera - - -
const mul = (a, b) => a.map((_, i) => { const r = Math.floor(i / 3) * 3, c = i % 3; return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]; });
const inv = ([a, b, c, d, e, f, g, h, i]) => {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((x) => x / D);
};
const at = (m, x, y) => { const w = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]; };
const rad = (d) => (d * Math.PI) / 180;

const toLinear = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const toByte = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) { const c = i / 4096; toByte[i] = Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); }
const hex = (s) => [1, 3, 5].map((i) => toLinear[parseInt(s.slice(i, i + 2), 16)]);

/** Smooth noise, 0 to 1. */
const smoothNoise = (r) => {
  const t = Float32Array.from({ length: 4096 }, () => r());
  return (x, y) => {
    const X = Math.floor(x), Y = Math.floor(y), fx = x - X, fy = y - Y;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const g = (i, j) => t[(((X + i) & 63) << 6) | ((Y + j) & 63)];
    return (g(0, 0) * (1 - u) + g(1, 0) * u) * (1 - v) + (g(0, 1) * (1 - u) + g(1, 1) * u) * v;
  };
};

/** What is behind the print, in mm. Returns a function that fills `out` with linear colour. */
const background = (r) => {
  const n = smoothNoise(r), kind = r.pick(['wall', 'wood', 'wood', 'tiles', 'cloth', 'dark']);
  const base = {
    wall: r.pick(['#e9e4da', '#cfd8dc', '#f4f2ee', '#8fa3a0']), wood: r.pick(['#a9744a', '#6b4426', '#c9a06f']),
    tiles: '#c8ccd0', cloth: r.pick(['#5a6b8c', '#a04848', '#d8d0c0']), dark: '#2b2b30',
  }[kind];
  const c = hex(base), size = r.in(18, 60);
  return {
    kind,
    paint: (x, y, out) => {
      let k = 0.9 + 0.2 * n(x / 3, y / 3);
      if (kind === 'wood') {
        const plank = Math.floor(y / 95);
        k = 0.65 + 0.5 * n(x / 90 + plank * 7, y / 2.4) + 0.2 * n(x / 30, y / 0.9);
        if (y - plank * 95 < 1.5) k *= 0.35;
      } else if (kind === 'tiles') {
        const a = ((x % size) + size) % size, b = ((y % size) + size) % size;
        if (a < 2 || b < 2) k *= 0.45;
      } else if (kind === 'cloth') {
        const a = Math.floor(x / 4) & 1, b = Math.floor(y / 4) & 1;
        k *= a ^ b ? 1.15 : 0.75;
      }
      out[0] = c[0] * k; out[1] = c[1] * k; out[2] = c[2] * k;
    },
  };
};

/** Every choice for one photo. `options` overrides any of them. */
export const plan = (seed, level = 'normal', options = {}) => {
  const r = random(seed * 3 + LEVELS.indexOf(level));
  const v = { easy: 0, normal: 1, hard: 2 }[level];
  const by = (...list) => list[v];
  const page = r.pick(Object.keys(PAGES));
  const sign = () => (r.yes(0.5) ? 1 : -1);
  const shape = {
    seed, level, first: someName(r), second: someName(r),
    rule: r.pick(['running', 'hito']), layout: r.pick(['mirror', 'open']), page,
    look: { tint: r.yes(0.7), colours: r.pick(COLOURWAYS) },
    megapixels: r.pick([2, 2, 3, 3, 3, 3, 3, 12]),
    fill: r.in(...by([0.6, 0.95], [0.4, 0.9], [0.3, 0.85])),
    tilt: r.in(0, by(10, 25, 40)), tiltWay: r.in(0, 360),
    turn: by(0, r.pick([0, 0, 0, 90, 180, 270]), r.pick([0, 0, 90, 180, 270])) + r.in(-1, 1) * by(4, 12, 40),
    lens: r.in(-1, 1) * by(0.002, 0.008, 0.015), curl: r.in(-1, 1) * by(0, 0.8, 2) / 100,
    light: r.in(0, by(0.15, 0.4, 0.65)), lightWay: r.in(0, 360), exposure: r.in(...by([0.8, 1], [0.6, 1.05], [0.4, 1.15])),
    warmth: r.in(-1, 1) * by(0.08, 0.2, 0.32), warmthSlope: r.in(-1, 1) * by(0.02, 0.1, 0.2),
    shadow: r.yes(by(0, 0.4, 0.6)) ? r.in(...by([0, 0], [0.2, 0.4], [0.3, 0.6])) : 0, shadowSoft: r.in(2, 25),
    glare: r.yes(by(0, 0.35, 0.6)) ? r.in(...by([0, 0], [0.3, 0.8], [0.5, 1.5])) : 0, glareSize: r.in(...by([0, 0], [0.05, 0.12], [0.08, 0.2])),
    blur: r.in(...by([0.3, 0.8], [0.4, 1.4], [0.8, 2.4])), shake: r.yes(by(0, 0.2, 0.4)) ? r.in(1, by(1, 3, 5)) : 0, shakeWay: r.in(0, 180),
    noise: r.in(...by([0.003, 0.008], [0.006, 0.02], [0.012, 0.045])), quality: Math.round(r.in(...by([85, 96], [60, 92], [38, 80]))),
    frame: r.yes(by(0.3, 0.5, 0.5)) ? r.pick(['black', 'wood', 'white', 'mat']) : null, clutter: by(0, 5, 12),
    style: r.pick(STYLES).key, // only prints in Hito's own rule have styles
  };
  const all = { ...shape, ...options };
  if (all.rule !== 'hito' || all.layout !== 'lettered') all.style = 'plain';
  return { ...all, look: { ...lookFor(all.rule, all.style), ...all.look } };
};

const blurRow = (src, dst, n, count, gap, step, kernel) => {
  const R = (kernel.length - 1) / 2;
  for (let line = 0; line < count; line++) {
    const o = line * gap;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = -R; k <= R; k++) { const j = i + k; s += kernel[k + R] * src[o + (j < 0 ? 0 : j >= n ? n - 1 : j) * step]; }
      dst[o + i * step] = s;
    }
  }
};
const gaussian = (sigma) => {
  const R = Math.max(1, Math.ceil(sigma * 2.6));
  const k = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  const s = k.reduce((a, b) => a + b);
  return Float32Array.from(k, (x) => x / s);
};

// - - - JPEG: the loss only (blocks, 4:2:0 colour, rounding), without writing a file - - -
const Q_LIGHT = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_COLOUR = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)];
const COS = Float32Array.from({ length: 64 }, (_, i) => { const u = i >> 3, x = i & 7; return (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16); });
const squeeze = (plane, w, h, table, quality) => {
  const scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;
  const q = table.map((t) => Math.max(1, Math.min(255, Math.floor((t * scale + 50) / 100))));
  const a = new Float32Array(64), b = new Float32Array(64);
  for (let by = 0; by < h; by += 8) for (let bx = 0; bx < w; bx += 8) {
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
      let s = 0; const row = Math.min(h - 1, by + y) * w;
      for (let x = 0; x < 8; x++) s += COS[u * 8 + x] * plane[row + Math.min(w - 1, bx + x)];
      a[y * 8 + u] = s;
    }
    for (let u = 0; u < 8; u++) for (let t = 0; t < 8; t++) {
      let s = 0; for (let y = 0; y < 8; y++) s += COS[t * 8 + y] * a[y * 8 + u];
      const i = t * 8 + u; b[i] = Math.round(s / q[i]) * q[i];
    }
    for (let u = 0; u < 8; u++) for (let y = 0; y < 8; y++) { let s = 0; for (let t = 0; t < 8; t++) if (b[t * 8 + u]) s += COS[t * 8 + y] * b[t * 8 + u]; a[y * 8 + u] = s; }
    for (let y = 0; y < 8 && by + y < h; y++) for (let x = 0; x < 8 && bx + x < w; x++) { let s = 0; for (let u = 0; u < 8; u++) s += COS[u * 8 + x] * a[y * 8 + u]; plane[(by + y) * w + bx + x] = s; }
  }
};
export const jpegLoss = (data, w, h, quality) => {
  const Y = new Float32Array(w * h), cw = (w + 1) >> 1, ch = (h + 1) >> 1;
  const B = new Float32Array(cw * ch), R = new Float32Array(cw * ch), N = new Float32Array(cw * ch);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], c = (y >> 1) * cw + (x >> 1);
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    B[c] += -0.1687 * r - 0.3313 * g + 0.5 * b; R[c] += 0.5 * r - 0.4187 * g - 0.0813 * b; N[c]++;
  }
  for (let i = 0; i < N.length; i++) { B[i] /= N[i]; R[i] /= N[i]; }
  squeeze(Y, w, h, Q_LIGHT, quality); squeeze(B, cw, ch, Q_COLOUR, quality); squeeze(R, cw, ch, Q_COLOUR, quality);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const c = (y >> 1) * cw + (x >> 1), l = Y[i] + 128;
    data[i * 4] = l + 1.402 * R[c]; data[i * 4 + 1] = l - 0.3441 * B[c] - 0.7141 * R[c]; data[i * 4 + 2] = l + 1.772 * B[c];
  }
};

/**
 * Takes the photo. Returns pixels, plus the truth. `sheet` is a finished print
 * as pixels: { data, width, height }, 3 bytes each, and where things are in mm:
 * { pageW, pageH, left, top, cell }. Without it the page is drawn here, to the
 * same measures. That is quicker, but only right for `mirror` and `open`.
 */
export const photograph = (p, sheet = null) => {
  const r = random(p.seed * 7919 + 17);
  const w = weave(p.first, p.second, p.layout, p.rule);
  const { cols, rows } = cellsOf(w);
  // Placed as src/print/art.ts places it: the same margins, room for a caption, sideways if that is bigger.
  const lettered = p.layout === 'lettered', look = p.look;
  const over = p.rule === 'running' && look.edge === 'selvedge' ? 0.5 : 0, pad = over || look.thread / 2;
  const wide = cols + 2 * pad, high = rows + 2 * pad;
  let [pageW, pageH, cell, em] = (lettered ? [0, 1] : [0]).map((side) => {
    const [w, h] = side ? PAGES[p.page].toReversed() : PAGES[p.page];
    const short = Math.min(w, h), m = short * (lettered ? 0.115 : 0.12), e = short * 0.026;
    return [w, h, Math.min((w - 2 * m) / wide, (h - 2 * m - (lettered ? 0 : e * 4.96)) / high), e];
  }).reduce((a, b) => (b[2] > a[2] ? b : a));
  let left = (pageW - cols * cell) / 2, top = (pageH - rows * cell - (lettered ? 0 : em * 3.3)) / 2;
  if (sheet) ({ pageW, pageH, left, top, cell } = sheet);
  else if (lettered) throw new Error('A lettered print needs its finished sheet: use --file.');
  const thread = hex(look.colours.thread), tint = hex(look.colours.tint), ink = hex(look.colours.ink), half = look.thread / 2;
  const cut = look.gap / 2 + (look.cap === 'round' && look.gap > 0 ? half : 0);
  // Stitches and tinted cells, with one more line all around for the cut edge.
  const stride = cols + 3;
  const on = [true, false].map((across) => {
    const m = new Uint8Array(stride * (rows + 3));
    for (let y = over ? -1 : 0; y <= rows; y++) for (let x = over ? -1 : 0; x <= cols; x++) {
      if (across ? y < 0 || (!over && x === cols) : x < 0 || (!over && y === rows)) continue;
      if (hasStitch(w, x, y, across)) m[(y + 1) * stride + x + 1] = 1;
    }
    return m;
  });
  const inner = look.tint ? cloth(w) : null, tinted = inner && new Uint8Array(stride * (rows + 3));
  if (inner) for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) tinted[(y + 1) * stride + x + 1] = inner[y][x] ? 1 : 0;
  if (inner && over) {
    for (let y = 0; y < rows; y++) for (const [x, from, line] of [[-1, 0, 0], [cols, cols - 1, cols]]) tinted[(y + 1) * stride + x + 1] = inner[y][from] !== hasStitch(w, line, y, false) ? 1 : 0;
    for (let x = -1; x <= cols; x++) for (const [y, from, line] of [[-1, 0, 0], [rows, rows - 1, rows]]) tinted[(y + 1) * stride + x + 1] = (tinted[(from + 1) * stride + x + 1] === 1) !== hasStitch(w, x, line, true) ? 1 : 0;
  }
  // The names: letter-like strokes, the same for the same letter. The reader must not need them.
  const SIX = [[0, 0, 0, 1], [1, 0, 1, 1], [0, 0, 1, 0], [0, 1, 1, 1], [0, 0.5, 1, 0.5], [0.5, 0, 0.5, 1], [0, 0, 1, 1], [0, 1, 1, 0], [0, 0, 0.5, 1], [0.5, 1, 1, 0]];
  const strokes = [], letter = (text, x, y, size) => { // x is the middle, y the baseline
    const wide = size * 0.48, tall = size * 0.66;
    if (text === '·') { strokes.push([x, y - tall / 2, x, y - tall / 2]); return; }
    let code = 7; for (const ch of text) code = Math.imul(code ^ ch.codePointAt(0), 0x9e3779b1) >>> 0;
    for (let k = 0; k < 3; k++) { const [x0, y0, x1, y1] = SIX[(code >>> (k * 8 + 3)) % 10]; strokes.push([x + (x0 - 0.5) * wide, y - y0 * tall, x + (x1 - 0.5) * wide, y - y1 * tall]); }
  };
  let size = em;
  if (!sheet) {
    const text = [...p.first, ' ', '&', ' ', ...p.second];
    size = Math.min(em, (pageW * 0.76) / text.length / 0.6);
    text.forEach((ch, i) => { if (ch !== ' ') letter(ch, pageW / 2 + (i - (text.length - 1) / 2) * size * 0.6, top + (rows + pad) * cell + em * 3.26, size); });
  }
  const pen = size * 0.05, marks = new Map(), slot = (x, y) => Math.floor(y / size) * 4096 + Math.floor(x / size);
  for (const m of strokes) {
    const keys = new Set();
    for (let y = Math.min(m[1], m[3]) - pen; y <= Math.max(m[1], m[3]) + pen + size; y += size) for (let x = Math.min(m[0], m[2]) - pen; x <= Math.max(m[0], m[2]) + pen + size; x += size) keys.add(slot(x, y));
    for (const k of keys) marks.set(k, [...(marks.get(k) ?? []), m]);
  }

  // Camera.
  const shape = 4 / 3, tall = p.megapixels ? r.yes(0.75) : true;
  const long = Math.round(Math.sqrt(p.megapixels * 1e6 * shape)), short = Math.round(long / shape);
  const W = tall ? short : long, H = tall ? long : short;
  const f = long * 0.75, t = rad(p.tilt), a = rad(p.tiltWay), z = rad(p.turn);
  const rot = (m, n) => mul(m, n);
  const Rz = (q) => [Math.cos(q), -Math.sin(q), 0, Math.sin(q), Math.cos(q), 0, 0, 0, 1];
  const Rx = [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
  const R = rot(rot(rot(Rz(a), Rx), Rz(-a)), Rz(z));
  const view = (dist, dx, dy) => {
    const c = [-pageW / 2, -pageH / 2];
    const T = [R[0], R[1], R[0] * c[0] + R[1] * c[1], R[3], R[4], R[3] * c[0] + R[4] * c[1], R[6], R[7], R[6] * c[0] + R[7] * c[1] + dist];
    return mul([f, 0, W / 2 + dx, 0, f, H / 2 + dy, 0, 0, 1], T);
  };
  const cornersOf = (m) => [[0, 0], [pageW, 0], [pageW, pageH], [0, pageH]].map(([x, y]) => at(m, x, y));
  const area = (q) => Math.abs(q.reduce((s, [x, y], i) => { const [u, v] = q[(i + 1) % 4]; return s + x * v - u * y; }, 0)) / 2;
  const box = (q) => [Math.min(...q.map((c) => c[0])), Math.min(...q.map((c) => c[1])), Math.max(...q.map((c) => c[0])), Math.max(...q.map((c) => c[1]))];
  // Step back until the print covers `fill` of the photo, or just fits.
  let near = Math.max(pageW, pageH) * 0.6, far = Math.max(pageW, pageH) * 12;
  for (let i = 0; i < 40; i++) {
    const mid = (near + far) / 2, q = cornersOf(view(mid, 0, 0)), b = box(q);
    if (b[2] - b[0] > W * 0.97 || b[3] - b[1] > H * 0.97 || area(q) > p.fill * W * H) near = mid; else far = mid;
  }
  const b0 = box(cornersOf(view(far, 0, 0)));
  const slack = [r.in(-b0[0], W - b0[2]) * 0.8, r.in(-b0[1], H - b0[3]) * 0.8];
  const M = view(far, ...slack), back = inv(M);

  // Smaller copies of the finished print, so far away parts stay smooth.
  const copies = [];
  if (sheet) {
    copies.push({ w: sheet.width, h: sheet.height, d: Float32Array.from(sheet.data, (v) => toLinear[v]) });
    while (copies.at(-1).w > 200) {
      const a = copies.at(-1), w = a.w >> 1, h = a.h >> 1, d = new Float32Array(w * h * 3);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let j = 0; j < 3; j++) {
        const i = (2 * y * a.w + 2 * x) * 3 + j; d[(y * w + x) * 3 + j] = (a.d[i] + a.d[i + 3] + a.d[i + a.w * 3] + a.d[i + a.w * 3 + 3]) / 4;
      }
      copies.push({ w, h, d });
    }
  }
  const bg = background(r), n = smoothNoise(r);
  const boxes = Array.from({ length: p.clutter }, () => {
    const q = r.in(0, 6.283), d = Math.hypot(pageW, pageH) * r.in(0.45, 1), s = r.in(10, 70);
    return { x: pageW / 2 + Math.cos(q) * d, y: pageH / 2 + Math.sin(q) * d, s, c: [r() ** 2, r() ** 2, r() ** 2], lines: r.yes(0.5) ? r.in(2, 7) : 0, round: r.yes(0.4), q: r.in(0, 3.14) };
  });
  const frame = p.frame && { w: pageW * r.in(0.05, 0.1), c: hex({ black: '#1c1c1e', wood: '#8a5a33', white: '#f3f3f1', mat: '#22252a' }[p.frame]), mat: p.frame === 'mat' ? pageW * r.in(0.08, 0.2) : 0 };
  const lx = Math.cos(rad(p.lightWay)), ly = Math.sin(rad(p.lightWay));
  const sq = r.in(0, 6.283), sx = Math.cos(sq), sy = Math.sin(sq), so = r.in(-0.3, 0.3) * pageW;
  const spots = p.glare ? Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({ x: r.in(0.1, 0.9) * pageW, y: r.in(0.1, 0.9) * pageH, a: pageW * p.glareSize * r.in(0.6, 1.3), b: pageW * p.glareSize * r.in(0.4, 1.5), hard: r.yes(0.3) })) : [];
  const wbR = 1 + p.warmth, wbB = 1 - p.warmth;

  const img = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
  const c = [0, 0, 0], cx = W / 2, cy = H / 2, r2 = 1 / (cx * cx + cy * cy);
  const paperTone = [0.93, 0.93, 0.92];
  for (let py = 0, i = 0; py < H; py++) for (let px = 0; px < W; px++, i++) {
    const ex = px - cx, ey = py - cy, k = 1 + p.lens * (ex * ex + ey * ey) * r2;
    const qx = cx + ex * k, qy = cy + ey * k;
    const iw = 1 / (back[6] * qx + back[7] * qy + back[8]);
    let X = (back[0] * qx + back[1] * qy + back[2]) * iw, Y = (back[3] * qx + back[4] * qy + back[5]) * iw;
    const foot = Math.abs(iw) * 0.5 * Math.sqrt(Math.abs(back[0] * back[4] - back[1] * back[3])); // half a pixel, in mm
    let lit = 1;
    if (X >= 0 && Y >= 0 && X <= pageW && Y <= pageH) {
      if (p.curl) { const s = Math.sin((Math.PI * Y) / pageH) * p.curl * pageW; X += s * 0.6; Y += s * Math.sin((Math.PI * X) / pageW); lit = 1 + p.curl * 5 * Math.cos((Math.PI * Y) / pageH); }
      c[0] = paperTone[0]; c[1] = paperTone[1]; c[2] = paperTone[2];
      const gx = (X - left) / cell, gy = (Y - top) / cell, soft = Math.max(1e-6, foot / cell);
      if (sheet) {
        const wide = (2 * foot * sheet.width) / pageW, { w: sw, h: sh, d } = copies[Math.max(0, Math.min(copies.length - 1, Math.floor(Math.log2(wide) + 0.3)))];
        const u = Math.max(0, Math.min(sw - 1.001, (X / pageW) * sw - 0.5)), v = Math.max(0, Math.min(sh - 1.001, (Y / pageH) * sh - 0.5));
        const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0, i = (y0 * sw + x0) * 3, k = sw * 3;
        for (let j = 0; j < 3; j++) c[j] = paperTone[j] * ((d[i + j] * (1 - fx) + d[i + 3 + j] * fx) * (1 - fy) + (d[i + k + j] * (1 - fx) + d[i + k + 3 + j] * fx) * fy);
      } else if (gx > -pad && gy > -pad && gx < cols + pad && gy < rows + pad) {
        const cxi = Math.floor(gx), cyi = Math.floor(gy);
        if (tinted && tinted[(cyi + 1) * stride + cxi + 1]) for (let j = 0; j < 3; j++) c[j] *= tint[j];
        // Nearest threads: the ones around the nearest grid point.
        const nx = Math.round(gx), ny = Math.round(gy), dx = gx - nx, dy = gy - ny;
        let near2 = 9;
        const test = (x, y, k, u, v) => { // u along, v off the stitch
          if (x < -1 || y < -1 || x > cols || y > rows || !on[k][(y + 1) * stride + x + 1]) return;
          const e = u < cut ? cut - u : u > 1 - cut ? u - 1 + cut : 0;
          if (e > 0 && look.cap === 'butt') return;
          const q = e * e + v * v; if (q < near2) near2 = q;
        };
        test(nx, ny, 0, dx, dy); test(nx - 1, ny, 0, dx + 1, dy);
        test(nx, ny, 1, dy, dx); test(nx, ny - 1, 1, dy + 1, dx);
        if (near2 < 9) {
          // Coverage of the pixel by the thread.
          const d = Math.sqrt(near2), cover = Math.max(0, Math.min(1, (Math.min(half, d + soft) - Math.max(-half, d - soft)) / (2 * soft)));
          for (let j = 0; j < 3; j++) c[j] += (paperTone[j] * thread[j] - c[j]) * cover;
        }
      } else {
        const list = marks.get(slot(X, Y));
        if (list) {
          let near2 = 1e9;
          for (const [x0, y0, x1, y1] of list) {
            const ux = x1 - x0, uy = y1 - y0, s = Math.max(0, Math.min(1, ((X - x0) * ux + (Y - y0) * uy) / (ux * ux + uy * uy + 1e-9)));
            near2 = Math.min(near2, (X - x0 - s * ux) ** 2 + (Y - y0 - s * uy) ** 2);
          }
          const cover = Math.max(0, Math.min(1, (pen - Math.sqrt(near2)) / (2 * foot) + 0.5));
          for (let j = 0; j < 3; j++) c[j] += (paperTone[j] * ink[j] - c[j]) * cover;
        }
      }
    } else {
      const out = Math.max(-X, X - pageW, -Y, Y - pageH);
      if (frame && out < frame.mat) { c[0] = 0.86; c[1] = 0.85; c[2] = 0.82; if (out < 0.8) lit = 0.75; }
      else if (frame && out < frame.mat + frame.w) { const g = 0.8 + 0.3 * n(X / 4, Y / 40); c[0] = frame.c[0] * g; c[1] = frame.c[1] * g; c[2] = frame.c[2] * g; }
      else {
        bg.paint(X, Y, c);
        const edge = out - (frame ? frame.mat + frame.w : 0);
        for (const q of boxes) {
          const dx = X - q.x, dy = Y - q.y; if (Math.abs(dx) > q.s || Math.abs(dy) > q.s) continue;
          const u = dx * Math.cos(q.q) + dy * Math.sin(q.q), v = dy * Math.cos(q.q) - dx * Math.sin(q.q);
          if (q.round ? u * u + v * v > q.s * q.s * 0.5 : Math.abs(u) > q.s * 0.7 || Math.abs(v) > q.s * 0.5) continue;
          const k = q.lines && ((v / q.lines) % 1 + 1) % 1 < 0.4 ? 0.3 : 1;
          c[0] = q.c[0] * k; c[1] = q.c[1] * k; c[2] = q.c[2] * k;
        }
        if (edge < 6) lit *= 0.45 + 0.09 * edge;
      }
    }
    const ax = ex / W, ay = ey / H, way = ax * lx + ay * ly;
    lit *= p.exposure * (1 + 1.4 * p.light * way) * (1 - 0.25 * (ex * ex + ey * ey) * r2);
    if (p.shadow) { const d = (X - pageW / 2) * sx + (Y - pageH / 2) * sy - so + 12 * n(X / 40, Y / 40); lit *= 1 - p.shadow / (1 + Math.exp(-d / (p.shadowSoft * 0.4))); }
    const warm = 1 + p.warmthSlope * 2 * (ax * ly - ay * lx);
    let shine = 0;
    for (const s of spots) { const d = ((X - s.x) / s.a) ** 2 + ((Y - s.y) / s.b) ** 2; shine += s.hard ? 1 / (1 + Math.exp((d - 1) * 6)) : Math.exp(-d); }
    shine *= p.glare;
    img[0][i] = c[0] * lit * wbR * warm + shine; img[1][i] = c[1] * lit + shine; img[2][i] = (c[2] * lit * wbB) / warm + shine;
  }

  // Blur is given for a 3 megapixel photo, so it is the same share of the picture at any size.
  const big = Math.sqrt(p.megapixels / 3), g = gaussian(p.blur * big), tmp = new Float32Array(W * H);
  const out = new Uint8ClampedArray(W * H * 4);
  const grain = Float32Array.from({ length: 65536 }, () => (r() + r() + r() - 1.5) * 2);
  const shake = p.shake * big, taps = Math.ceil(shake) + 1, vx = Math.cos(rad(p.shakeWay)), vy = Math.sin(rad(p.shakeWay));
  for (let ch = 0; ch < 3; ch++) {
    blurRow(img[ch], tmp, W, H, W, 1, g); blurRow(tmp, img[ch], H, W, 1, W, g);
    let src = img[ch];
    if (shake) {
      tmp.fill(0);
      for (let k = 0; k < taps; k++) {
        const ox = Math.round((k / (taps - 1) - 0.5) * shake * vx), oy = Math.round((k / (taps - 1) - 0.5) * shake * vy);
        for (let y = 0; y < H; y++) { const yy = Math.max(0, Math.min(H - 1, y + oy)) * W; for (let x = 0; x < W; x++) tmp[y * W + x] += src[yy + Math.max(0, Math.min(W - 1, x + ox))] / taps; }
      }
      src = tmp;
    }
    // Shot and read noise, a little coarse, as after a phone's own clean-up.
    let last = 0, next = Math.floor(r() * 65536);
    for (let i = 0; i < W * H; i++) {
      if ((i & 4095) === 0) next = Math.floor(r() * 65536);
      const v = src[i], e = grain[(next + i) & 65535] * p.noise * Math.sqrt(0.15 + Math.max(0, v));
      const x = v + 0.8 * e + 0.5 * last; last = e;
      out[i * 4 + ch] = toByte[x <= 0 ? 0 : x >= 1 ? 4096 : (x * 4096) | 0];
    }
  }
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  jpegLoss(out, W, H, p.quality);
  // True corners of the pattern in the photo (before curl).
  const corners = [[0, 0], [cols, 0], [cols, rows], [0, rows]].map(([x, y]) => {
    const [qx, qy] = at(M, left + x * cell, top + y * cell); let ex = qx - cx, ey = qy - cy;
    for (let i = 0; i < 6; i++) { const k = 1 + p.lens * (ex * ex + ey * ey) * r2; ex = (qx - cx) / k; ey = (qy - cy) / k; }
    return [cx + ex, cy + ey];
  });
  const side = Math.min(...corners.map(([x, y], i) => { const [u, v] = corners[(i + 1) % 4]; return Math.hypot(u - x, v - y) / (i % 2 ? rows : cols); }));
  return { photo: { data: out, width: W, height: H }, truth: { first: p.first, second: p.second, rule: p.rule, layout: p.layout, cols, rows, cell, corners, pixelsPerCell: side, background: bg.kind } };
};
