// Reads the two names back from a phone photo of a finished print.
//
// Only the stitches are used. The steps:
//   1. Keep what looks like thin darker lines (so tint, light and shadow drop out).
//   2. Find a small patch where such lines repeat evenly in two directions.
//   3. Grow outward from it, lining the grid up with the photo as it goes.
//   4. Measure every grid edge: stitch or no stitch. Each start repeats along a
//      whole line, so the line votes on it.
//   5. Try the grid sizes, places and turns that explain the edges best. The
//      checksum in the pattern decides, so a wrong reading is very unlikely.
import { readLetters } from './lettered.ts';
import { grid, unweave, type Layout, type Reading, type Rule } from './weave.ts';

export type Photo = { data: Uint8ClampedArray; width: number; height: number };
export type Point = [x: number, y: number];
export type PhotoReading = {
  first: string;
  second: string;
  rule: Rule;
  layout: Layout;
  /** The pattern's corners in the photo: top left, top right, bottom right, bottom left of the print. */
  corners: [Point, Point, Point, Point];
};

/**
 * The most patterns one photo may put to the checksum. `mirror` and `open`
 * carry 20 bits, so a photo with no true answer in it is misread as one of them
 * with a chance of at most MAX_TRIES * 2 / 2^20, about 1 in 1,000. (One pattern
 * can be checked as both, hence the 2.) A photo that reads at once uses 1 try.
 */
export const MAX_TRIES = 500;
/**
 * `lettered` carries its names in the dots, with a 16-bit checksum. Each try
 * also has to find names whose number of letters, and vowels, match the stitches
 * line for line. For names of a and b letters that is a chance below
 * 2^-(16 + a + b) for each of the few lengths the dots could have.
 */
export const MAX_LETTERED_TRIES = 400;
/** Share of a lettered print's dots that may be misjudged. The copies outvote them. */
const DOTS_WRONG = 0.25;
/** More lines than this on a side is never a lettered print. */
const MOST_LETTERED = 60;

const LONG_SIDE = 2000;
/** Patches grown before giving up, and patches looked at. */
const MAX_GROWN = 24;
const MAX_LOOKS = 150;
/** Fewest thread starts on a side worth trying. */
const LEAST = 6;
/** How well the edges must keep the beat before the checksum is asked, from -1 to 1. */
const CLEAR_BEAT = 0.2;

// - - - Pictures - - -

type Plane = { d: Float32Array; w: number; h: number };

/** Shrinks to at most LONG_SIDE and keeps the log of its brightness, so light and shade become plain shifts. */
const load = ({ data, width, height }: Photo): Plane => {
  const k = Math.max(1, Math.max(width, height) / LONG_SIDE);
  const w = Math.max(1, Math.floor(width / k));
  const h = Math.max(1, Math.floor(height / k));
  const d = new Float32Array(w * h);
  const xs = Int32Array.from({ length: w + 1 }, (_, i) => Math.min(width, Math.round(i * k)));
  for (let y = 0; y < h; y++) {
    const y0 = Math.round(y * k);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.round((y + 1) * k)));
    for (let x = 0; x < w; x++) {
      let sum = 0;
      const x0 = xs[x];
      const x1 = xs[x + 1];
      for (let j = y0; j < y1; j++)
        for (let i = (j * width + x0) * 4, end = (j * width + x1) * 4; i < end; i += 4)
          sum += 3 * data[i] + 6 * data[i + 1] + data[i + 2];
      d[y * w + x] = Math.log(sum / (10 * (y1 - y0) * (x1 - x0)) + 6);
    }
  }
  return { d, w, h };
};

const halve = ({ d, w, h }: Plane): Plane => {
  const W = w >> 1;
  const H = h >> 1;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * W + x] = (d[i] + d[i + 1] + d[i + w] + d[i + w + 1]) / 4;
    }
  return { d: out, w: W, h: H };
};

/** Mean over a square of side 2r + 1. */
const boxMean = ({ d, w, h }: Plane, r: number): Float32Array => {
  const pass = (src: Float32Array, n: number, count: number, step: number, gap: number) => {
    const out = new Float32Array(src.length);
    for (let line = 0; line < count; line++) {
      const o = line * gap;
      let sum = 0;
      let k = 0;
      for (let i = 0; i < Math.min(r, n); i++) {
        sum += src[o + i * step];
        k++;
      }
      for (let i = 0; i < n; i++) {
        if (i + r < n) {
          sum += src[o + (i + r) * step];
          k++;
        }
        if (i - r - 1 >= 0) {
          sum -= src[o + (i - r - 1) * step];
          k--;
        }
        out[o + i * step] = sum / k;
      }
    }
    return out;
  };
  return pass(pass(d, w, h, 1, w), h, w, w, 1);
};

/** How much darker each spot is than its surroundings, capped so strong clutter can't shout. */
const lines = (p: Plane): Plane => {
  const wide = boxMean(p, 5);
  const d = new Float32Array(p.d.length);
  for (let i = 0; i < d.length; i++) d[i] = Math.max(0, Math.min(0.5, wide[i] - p.d[i]));
  return { d, w: p.w, h: p.h };
};

// - - - Finding evenly repeating lines - - -

const N = 128;
const HOP = 64;
const COS = Float32Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N));
const SIN = Float32Array.from({ length: N / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / N));
const FLIP = Int32Array.from({ length: N }, (_, i) => {
  let r = 0;
  for (let b = 1, v = i; b < N; b <<= 1, v >>= 1) r = (r << 1) | (v & 1);
  return r;
});
const HANN = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N));

/** Fourier transform of N numbers from `start`. */
const fft = (re: Float32Array, im: Float32Array, start: number) => {
  for (let i = 0; i < N; i++) {
    const j = FLIP[i];
    if (j <= i) continue;
    const a = start + i;
    const b = start + j;
    let t = re[a];
    re[a] = re[b];
    re[b] = t;
    t = im[a];
    im[a] = im[b];
    im[b] = t;
  }
  for (let half = 1; half < N; half <<= 1) {
    const jump = N / 2 / half;
    for (let from = start; from < start + N; from += 2 * half)
      for (let k = 0; k < half; k++) {
        const c = COS[k * jump];
        const q = SIN[k * jump];
        const a = from + k;
        const b = a + half;
        const x = re[b] * c - im[b] * q;
        const y = re[b] * q + im[b] * c;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
  }
};
const swapSides = (m: Float32Array) => {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < y; x++) {
      const t = m[y * N + x];
      m[y * N + x] = m[x * N + y];
      m[x * N + y] = t;
    }
};

/** A place where the grid shows: centre, and how far u and v move per pixel. */
type Seed = { rank: number; level: number; x: number; y: number; fu: Point; fv: Point; score: number };

const NEAR = 9;
const FAR = 27;

const seedsIn = (p: Plane, level: number): Seed[] => {
  const re = new Float32Array(N * N);
  const im = new Float32Array(N * N);
  const power = new Float32Array(N * N);
  const out: Seed[] = [];
  // Fine levels have many patches of the same print, so they can lie wider apart.
  const hop = level === 0 && Math.max(p.w, p.h) > 1000 ? 96 : HOP;
  const starts = (size: number) => {
    if (size <= N) return [0];
    const count = Math.ceil((size - N) / hop);
    return Array.from({ length: count + 1 }, (_, i) => Math.round((i * (size - N)) / count));
  };
  const patches: { x0: number; y0: number; mean: number }[] = [];
  for (const y0 of starts(p.h))
    for (const x0 of starts(p.w)) {
      let mean = 0;
      for (let y = 0; y < N; y += 2)
        for (let x = 0; x < N; x += 2) if (y0 + y < p.h && x0 + x < p.w) mean += p.d[(y0 + y) * p.w + x0 + x];
      mean /= (Math.min(N, p.h) * Math.min(N, p.w)) / 4;
      if (mean >= 0.004) patches.push({ x0, y0, mean });
    }
  const fill = (into: Float32Array, patch: (typeof patches)[number] | undefined) => {
    into.fill(0);
    if (!patch) return;
    const { x0, y0, mean } = patch;
    for (let y = 0; y < N && y0 + y < p.h; y++)
      for (let x = 0; x < N && x0 + x < p.w; x++)
        into[y * N + x] = (p.d[(y0 + y) * p.w + x0 + x] - mean) * HANN[x] * HANN[y];
  };
  for (let pair = 0; pair < patches.length; pair += 2) {
    // Two patches go through one transform, one as the real part and one as the imaginary.
    fill(re, patches[pair]);
    fill(im, patches[pair + 1]);
    for (let y = 0; y < N; y++) fft(re, im, y * N);
    swapSides(re);
    swapSides(im);
    for (let x = 0; x < N; x++) if (x <= FAR + 1 || x >= N - FAR - 1) fft(re, im, x * N);
    for (const second of [false, true]) {
      const patch = patches[pair + (second ? 1 : 0)];
      if (!patch) continue;
      const { x0, y0 } = patch;
      // Upper half plane is enough: the picture is real.
      let sum = 0;
      let count = 0;
      const at = (fx: number, fy: number) => power[(fy & (N - 1)) * N + (fx & (N - 1))];
      for (let fy = -1; fy <= FAR + 1; fy++)
        for (let fx = -FAR - 1; fx <= FAR + 1; fx++) {
          const i = (fy & (N - 1)) * N + (fx & (N - 1));
          const k = (fx & (N - 1)) * N + (fy & (N - 1));
          const o = (-fx & (N - 1)) * N + (-fy & (N - 1));
          const a = second ? im[k] + im[o] : re[k] + re[o];
          const b = second ? re[o] - re[k] : im[k] - im[o];
          power[i] = a * a + b * b;
          const r = fx * fx + fy * fy;
          if (r >= NEAR * NEAR && r <= FAR * FAR) {
            sum += power[i];
            count++;
          }
        }
      const floor = sum / count + 1e-9;
      const peaks: { f: Point; p: number }[] = [];
      for (let fy = 0; fy <= FAR; fy++)
        for (let fx = -FAR; fx <= FAR; fx++) {
          const r = fx * fx + fy * fy;
          if (r < NEAR * NEAR || r > FAR * FAR || (fy === 0 && fx < 0)) continue;
          const v = at(fx, fy);
          if (v < 6 * floor) continue;
          const l = at(fx - 1, fy);
          const rr = at(fx + 1, fy);
          const t = at(fx, fy - 1);
          const b = at(fx, fy + 1);
          if (v < l || v < rr || v < t || v < b) continue;
          if (v < at(fx - 1, fy - 1) || v < at(fx + 1, fy - 1) || v < at(fx - 1, fy + 1) || v < at(fx + 1, fy + 1)) continue;
          const bend = (a: number, c: number) => {
            const [A, V, C] = [Math.sqrt(a), Math.sqrt(v), Math.sqrt(c)];
            return (0.5 * (A - C)) / (A - 2 * V + C - 1e-12);
          };
          peaks.push({ f: [(fx + bend(l, rr)) / N, (fy + bend(t, b)) / N], p: v / floor });
        }
      peaks.sort((a, b) => b.p - a.p);
      let best: Seed | null = null;
      for (let i = 0; i < Math.min(8, peaks.length); i++)
        for (let j = 0; j < i; j++) {
          const a = peaks[i].f;
          const b = peaks[j].f;
          const la = Math.hypot(...a);
          const lb = Math.hypot(...b);
          const cross = a[0] * b[1] - a[1] * b[0];
          if (Math.max(la, lb) / Math.min(la, lb) > 1.9 || Math.abs(cross) < 0.75 * la * lb) continue;
          const score = Math.min(peaks[i].p, peaks[j].p);
          if (best && score <= best.score) continue;
          const [fu, fv]: Point[] = Math.abs(a[0]) > Math.abs(b[0]) ? [a, b] : [b, a];
          const su = fu[0] < 0 ? -1 : 1;
          const right = fu[0] * su * fv[1] - fu[1] * su * fv[0] > 0 ? 1 : -1;
          best = {
            rank: 0, level, x: x0 + Math.min(N, p.w) / 2, y: y0 + Math.min(N, p.h) / 2, score,
            fu: [fu[0] * su, fu[1] * su], fv: [fv[0] * right, fv[1] * right],
          };
        }
      if (best) out.push(best);
    }
  }
  // A print shows nearly the same grid in patch after patch. Clutter does not.
  const alike = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.12 * Math.hypot(...a);
  for (const a of out)
    for (const b of out) {
      if (Math.abs(a.x - b.x) > 1.6 * hop || Math.abs(a.y - b.y) > 1.6 * hop) continue;
      const turned: Point = [-b.fv[0], -b.fv[1]];
      const back: Point = [-b.fu[0], -b.fu[1]];
      if ((alike(a.fu, b.fu) && alike(a.fv, b.fv)) || (alike(a.fu, turned) && alike(a.fv, b.fu)) || (alike(a.fu, b.fv) && alike(a.fv, back)))
        a.rank += Math.min(b.score, 60);
    }
  return out.sort((a, b) => b.rank - a.rank);
};

// - - - Lining the grid up with the photo - - -

/** Solves a small set of equations in place. Null when they don't pin the answer down. */
const solve = (A: number[][], rhs: number[][]): number[][] | null => {
  const n = A.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    [rhs[c], rhs[p]] = [rhs[p], rhs[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      if (!k) continue;
      for (let i = c; i < n; i++) A[r][i] -= k * A[c][i];
      for (let i = 0; i < rhs[r].length; i++) rhs[r][i] -= k * rhs[c][i];
    }
  }
  return rhs.map((row, i) => row.map((x) => x / A[i][i]));
};

/** A grid point seen in the photo. */
type Pin = { u: number; v: number; x: number; y: number; weight: number };

const BENDS = 10;
const bendTerms = (s: number, t: number) => [1, s, t, s * s, s * t, t * t, s * s * s, s * s * t, s * t * t, t * t * t];

/** Grid to photo: a flat sheet seen at an angle, plus a gentle bend for lens and curl. */
class Fit {
  h: number[];
  u0 = 0;
  v0 = 0;
  size = 1;
  bend: number[][] | null = null;
  constructor(h: number[]) {
    this.h = h;
  }
  at(u: number, v: number): Point {
    const { h } = this;
    const s = (u - this.u0) / this.size;
    const t = (v - this.v0) / this.size;
    const w = h[6] * s + h[7] * t + 1;
    let x = (h[0] * s + h[1] * t + h[2]) / w;
    let y = (h[3] * s + h[4] * t + h[5]) / w;
    if (this.bend) {
      const terms = bendTerms(Math.max(-1.3, Math.min(1.3, s)), Math.max(-1.3, Math.min(1.3, t)));
      for (let i = 0; i < BENDS; i++) {
        x += this.bend[i][0] * terms[i];
        y += this.bend[i][1] * terms[i];
      }
    }
    return [x, y];
  }
}

const fitPins = (pins: Pin[], before: Fit, tilt: boolean, bent: boolean): Fit => {
  let uLo = Infinity, uHi = -Infinity, vLo = Infinity, vHi = -Infinity;
  for (const p of pins) {
    uLo = Math.min(uLo, p.u);
    uHi = Math.max(uHi, p.u);
    vLo = Math.min(vLo, p.v);
    vHi = Math.max(vHi, p.v);
  }
  const u0 = (uLo + uHi) / 2;
  const v0 = (vLo + vHi) / 2;
  const size = Math.max(1, (uHi - uLo) / 2, (vHi - vLo) / 2);
  const [cx, cy] = before.at(u0, v0);
  const n = tilt ? 8 : 6;
  let now = before;
  let bad = pins.map(() => 0);
  for (let round = 0; round < 5; round++) {
    const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const rhs = Array.from({ length: n }, () => [0]);
    pins.forEach((p, k) => {
      const s = (p.u - u0) / size;
      const t = (p.v - v0) / size;
      const x = p.x - cx;
      const y = p.y - cy;
      const w = round && tilt ? 1 + now.h[6] * s + now.h[7] * t : 1;
      const m = (p.weight * bad[k] === Infinity ? 0 : p.weight / (1 + bad[k])) / (w * w);
      const row = (r: number[], b: number) => {
        for (let i = 0; i < n; i++) {
          if (!r[i]) continue;
          for (let j = 0; j < n; j++) A[i][j] += m * r[i] * r[j];
          rhs[i][0] += m * r[i] * b;
        }
      };
      row([s, t, 1, 0, 0, 0, -s * x, -t * x], x);
      row([0, 0, 0, s, t, 1, -s * y, -t * y], y);
    });
    const got = solve(A, rhs);
    if (!got) return before;
    const g = got.map((r) => r[0]);
    const h6 = g[6] ?? 0;
    const h7 = g[7] ?? 0;
    // Move the centre back in.
    const next = new Fit([g[0] + cx * h6, g[1] + cx * h7, g[2] + cx, g[3] + cy * h6, g[4] + cy * h7, g[5] + cy, h6, h7]);
    next.u0 = u0;
    next.v0 = v0;
    next.size = size;
    now = next;
    const cell = Math.hypot(now.h[0], now.h[3]) / size;
    bad = pins.map((p) => {
      const [x, y] = now.at(p.u, p.v);
      return (((x - p.x) ** 2 + (y - p.y) ** 2) / (cell * cell)) * (bent ? 40 : 100);
    });
  }
  if (bent) {
    const A = Array.from({ length: BENDS }, (_, i) => Array.from({ length: BENDS }, (_, j) => (i === j ? 0.3 : 0)));
    const rhs = Array.from({ length: BENDS }, () => [0, 0]);
    const cell = Math.hypot(now.h[0], now.h[3]) / size;
    for (const p of pins) {
      const [x, y] = now.at(p.u, p.v);
      const dx = p.x - x;
      const dy = p.y - y;
      const m = p.weight / (1 + ((dx * dx + dy * dy) / (cell * cell)) * 4);
      const terms = bendTerms((p.u - u0) / size, (p.v - v0) / size);
      for (let i = 0; i < BENDS; i++) {
        for (let j = 0; j < BENDS; j++) A[i][j] += m * terms[i] * terms[j];
        rhs[i][0] += m * terms[i] * dx;
        rhs[i][1] += m * terms[i] * dy;
      }
    }
    now.bend = solve(A, rhs);
  }
  return now;
};

const SPAN = 6; // cells across one look
const FINE = 6; // samples per cell
const SAMPLES = SPAN * FINE;
const LOOK_HANN = Float32Array.from({ length: SAMPLES }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / SAMPLES));
const LOOK_COS = Float32Array.from({ length: SAMPLES }, (_, i) => Math.cos((2 * Math.PI * (i + 0.5)) / FINE));
const LOOK_SIN = Float32Array.from({ length: SAMPLES }, (_, i) => -Math.sin((2 * Math.PI * (i + 0.5)) / FINE));

/** Looks at a few cells around a grid point. How far off are the lines, and how clear? */
const look = (p: Plane, centre: Point, du: Point, dv: Point) => {
  let all = 0, ur = 0, ui = 0, vr = 0, vi = 0, seen = 0;
  for (let j = 0; j < SAMPLES; j++) {
    const v = (j + 0.5) / FINE - SPAN / 2;
    let rowSum = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const u = (i + 0.5) / FINE - SPAN / 2;
      const x = centre[0] + u * du[0] + v * dv[0];
      const y = centre[1] + u * du[1] + v * dv[1];
      const X = Math.floor(x);
      const Y = Math.floor(y);
      if (X < 0 || Y < 0 || X >= p.w - 1 || Y >= p.h - 1) continue;
      const fx = x - X;
      const fy = y - Y;
      const k = Y * p.w + X;
      const value = (p.d[k] * (1 - fx) + p.d[k + 1] * fx) * (1 - fy) + (p.d[k + p.w] * (1 - fx) + p.d[k + p.w + 1] * fx) * fy;
      const m = value * LOOK_HANN[i] * LOOK_HANN[j];
      seen++;
      rowSum += m;
      ur += m * LOOK_COS[i];
      ui += m * LOOK_SIN[i];
    }
    all += rowSum;
    vr += rowSum * LOOK_COS[j];
    vi += rowSum * LOOK_SIN[j];
  }
  const ok = seen > SAMPLES * SAMPLES * 0.6 && all > 1e-6;
  return {
    clear: ok ? Math.min(Math.hypot(ur, ui), Math.hypot(vr, vi)) / all : 0,
    strong: all / (SAMPLES * SAMPLES),
    du: -Math.atan2(ui, ur) / (2 * Math.PI),
    dv: -Math.atan2(vi, vr) / (2 * Math.PI),
  };
};

const CLEAR = 0.14;

const slopes = (fit: Fit, u: number, v: number): [Point, Point] => {
  const a = fit.at(u - 1, v), b = fit.at(u + 1, v), c = fit.at(u, v - 1), d = fit.at(u, v + 1);
  return [[(b[0] - a[0]) / 2, (b[1] - a[1]) / 2], [(d[0] - c[0]) / 2, (d[1] - c[1]) / 2]];
};

/** `cell`: size in pixels. */
type Grown = { cell: number; fit: Fit; pins: Pin[] };

const grow = (p: Plane, seed: Seed): Grown | null => {
  const { fu, fv } = seed;
  const D = fu[0] * fv[1] - fu[1] * fv[0];
  const du: Point = [fv[1] / D, -fv[0] / D];
  const dv: Point = [-fu[1] / D, fu[0] / D];
  // Cells between looks. A small grid needs every one.
  const hops = Math.max(p.w, p.h) * Math.hypot(...fu) < 50 ? 1 : 2;
  const start = look(p, [seed.x, seed.y], du, dv);
  if (start.clear < CLEAR) return null;
  const x0 = seed.x + start.du * du[0] + start.dv * dv[0];
  const y0 = seed.y + start.du * du[1] + start.dv * dv[1];
  let fit = new Fit([du[0], dv[0], x0, du[1], dv[1], y0, 0, 0]);
  const key = (i: number, j: number) => (i + 500) * 1000 + j + 500;
  const pins = new Map<number, Pin & { i: number; j: number }>();
  const tried = new Map<number, number>();
  let edge: [number, number][] = [[0, 0]];
  for (let round = 0; round < 90 && edge.length; round++) {
    let added = 0;
    for (const [i, j] of edge) {
      const u = i * hops;
      const v = j * hops;
      let [x, y] = fit.at(u, v);
      // Neighbours know the local bend better than the whole sheet does.
      let ex = 0, ey = 0, k = 0;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++) {
          const q = pins.get(key(i + a, j + b));
          if (!q) continue;
          const [qx, qy] = fit.at(q.u, q.v);
          ex += q.x - qx;
          ey += q.y - qy;
          k++;
        }
      if (k) {
        x += ex / k;
        y += ey / k;
      }
      const [su, sv] = slopes(fit, u, v);
      const got = look(p, [x, y], su, sv);
      tried.set(key(i, j), (tried.get(key(i, j)) ?? 0) + 1);
      if (got.clear < CLEAR || Math.abs(got.du) > 0.3 || Math.abs(got.dv) > 0.3) continue;
      pins.set(key(i, j), {
        i, j, u, v, weight: got.clear,
        x: x + got.du * su[0] + got.dv * sv[0], y: y + got.du * su[1] + got.dv * sv[1],
      });
      added++;
    }
    if (added) {
      const list = [...pins.values()];
      const wide = Math.max(...list.map((q) => q.i)) - Math.min(...list.map((q) => q.i));
      const tall = Math.max(...list.map((q) => q.j)) - Math.min(...list.map((q) => q.j));
      if (list.length >= 5 && wide && tall) fit = fitPins(list, fit, Math.min(wide, tall) * hops >= 8, false);
    }
    const next = new Map<number, [number, number]>();
    for (const q of pins.values())
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++) {
          const k = key(q.i + a, q.j + b);
          if (!pins.has(k) && (tried.get(k) ?? 0) < 2 && Math.abs(q.i + a) < 90 && Math.abs(q.j + b) < 90)
            next.set(k, [q.i + a, q.j + b]);
        }
    edge = [...next.values()];
    if (!added && round) break;
  }
  if (pins.size < 12) return null;
  return settle(p, fit, [...pins.values()], 2);
};

/** Looks again at every pin with the whole sheet known, and lets the sheet bend. */
const settle = (p: Plane, start: Fit, pins: Pin[], rounds: number): Grown | null => {
  let list = pins;
  let fit = start;
  for (let round = 0; round < rounds; round++) {
    fit = fitPins(list, fit, true, true);
    list = list.flatMap((q) => {
      const c = fit.at(q.u, q.v);
      const [su, sv] = slopes(fit, q.u, q.v);
      const got = look(p, c, su, sv);
      if (got.clear < CLEAR || Math.abs(got.du) > 0.3 || Math.abs(got.dv) > 0.3) return [];
      return [{ ...q, weight: got.clear, x: c[0] + got.du * su[0] + got.dv * sv[0], y: c[1] + got.du * su[1] + got.dv * sv[1] }];
    });
    if (list.length < 12) return null;
  }
  fit = fitPins(list, fit, true, true);
  const [du, dv] = slopes(fit, list[0].u, list[0].v);
  return { cell: Math.sqrt(Math.abs(du[0] * dv[1] - du[1] * dv[0])), fit, pins: list };
};

/** The same grid on a sharper picture, `scale` times as large. */
const sharpen = (p: Plane, grown: Grown, scale: number): Grown | null => {
  const pins = grown.pins.map((q) => ({ ...q, x: (q.x + 0.5) * scale - 0.5, y: (q.y + 0.5) * scale - 0.5 }));
  return settle(p, fitPins(pins, scaled(grown.fit, scale), true, true), pins, 2);
};
const scaled = (fit: Fit, scale: number): Fit => {
  const h = fit.h.map((x, i) => (i < 6 ? x * scale : x));
  const out = new Fit(h);
  out.u0 = fit.u0;
  out.v0 = fit.v0;
  out.size = fit.size;
  out.bend = fit.bend && fit.bend.map((row) => row.map((x) => x * scale));
  return out;
};

/**
 * What the grid we found may be. Dots sit in the middle of cells, so with the
 * lines they can look like a grid of half the size, or one on the slant, or the
 * right one moved by half a cell. Each entry turns the pattern's own grid points
 * (u, v) into points of the grid we found: a * u + b * v + shift.
 */
type Meaning = { a: Point; b: Point; shift: Point };
const MEANINGS: Meaning[] = [
  { a: [1, 0], b: [0, 1], shift: [0, 0] },
  ...([[0, 0], [1, 0], [0, 1], [1, 1]] as Point[]).map((shift): Meaning => ({ a: [2, 0], b: [0, 2], shift })),
  ...([[0, 0], [1, 0]] as Point[]).map((shift): Meaning => ({ a: [1, -1], b: [1, 1], shift })),
  ...([[0.5, 0.5], [0.5, 0], [0, 0.5]] as Point[]).map((shift): Meaning => ({ a: [1, 0], b: [0, 1], shift })),
];

/** A grid ready to measure: pattern points to photo points, and the points it covers. */
type Sheet = { at: (u: number, v: number) => Point; u: [number, number]; v: [number, number] };
const MARGIN = 4;

const sheetFor = ({ fit, pins }: Grown, { a, b, shift }: Meaning): Sheet => {
  const D = a[0] * b[1] - a[1] * b[0];
  const range = (get: (q: Pin) => number): [number, number] => {
    const all = pins.map(get);
    return [Math.floor(Math.min(...all)) - MARGIN, Math.ceil(Math.max(...all)) + MARGIN];
  };
  return {
    at: (u, v) => fit.at(a[0] * u + b[0] * v + shift[0], a[1] * u + b[1] * v + shift[1]),
    u: range((q) => ((q.u - shift[0]) * b[1] - (q.v - shift[1]) * b[0]) / D),
    v: range((q) => ((q.v - shift[1]) * a[0] - (q.u - shift[0]) * a[1]) / D),
  };
};

// - - - Measuring the edges - - -

/**
 * Votes per edge, from -1 (no stitch) to 1 (stitch), on a board of
 * `w` by `h` grid points. `across[y * w + x]` runs right from the point,
 * `up[y * w + x]` runs down from it. `dots` says how much darker the middle of
 * the cell right of and below the point is than the cloth around it, and
 * `trust`, up to 1, how clear the picture is there.
 */
type Edges = { w: number; h: number; across: Float32Array; up: Float32Array; dots: Float32Array; trust: Float32Array };

const sampler = ({ d, w: pw, h: ph }: Plane) =>
  (x: number, y: number) => {
    const X = Math.max(0, Math.min(pw - 2, Math.floor(x)));
    const Y = Math.max(0, Math.min(ph - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - X));
    const fy = Math.max(0, Math.min(1, y - Y));
    const k = Y * pw + X;
    return (d[k] * (1 - fx) + d[k + 1] * fx) * (1 - fy) + (d[k + pw] * (1 - fx) + d[k + pw + 1] * fx) * fy;
  };

const measure = (p: Plane, { at, u, v }: Sheet): Edges => {
  const w = u[1] - u[0] + 1;
  const h = v[1] - v[0] + 1;
  const across = new Float32Array(w * h);
  const up = new Float32Array(w * h);
  const { w: pw, h: ph } = p;
  const sample = sampler(p);
  const ALONG = [-0.28, -0.14, 0, 0.14, 0.28];
  const SIDE = 0.33;
  const one = (cu: number, cv: number, isAcross: boolean) => {
    const [x, y] = at(cu, cv);
    if (x < 1 || y < 1 || x > pw - 2 || y > ph - 2) return 0;
    const a = at(cu - 0.5, cv), b = at(cu + 0.5, cv), e = at(cu, cv - 0.5), f = at(cu, cv + 0.5);
    const su: Point = [b[0] - a[0], b[1] - a[1]];
    const sv: Point = [f[0] - e[0], f[1] - e[1]];
    const [l, s] = isAcross ? [su, sv] : [sv, su];
    let sum = 0;
    for (const t of ALONG) {
      const mx = x + t * l[0];
      const my = y + t * l[1];
      const mid = 0.5 * sample(mx, my) + 0.25 * (sample(mx + 0.05 * s[0], my + 0.05 * s[1]) + sample(mx - 0.05 * s[0], my - 0.05 * s[1]));
      sum += (sample(mx + SIDE * s[0], my + SIDE * s[1]) + sample(mx - SIDE * s[0], my - SIDE * s[1])) / 2 - mid;
    }
    return Math.max(-0.7, Math.min(0.7, sum / ALONG.length));
  };
  const dots = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      across[y * w + x] = one(u[0] + x + 0.5, v[0] + y, true);
      up[y * w + x] = one(u[0] + x, v[0] + y + 0.5, false);
    }
  // About half the edges carry a stitch, so twice the local mean is one stitch.
  const both: Plane = { d: Float32Array.from(across, (a, i) => a + up[i]), w, h };
  const local = boxMean(both, 3);
  const typical = Float32Array.from(local).sort()[Math.floor(local.length * 0.6)];
  const least = Math.max(0.004, typical * 0.4);
  const trust = new Float32Array(w * h);
  for (let i = 0; i < across.length; i++) {
    const stitch = Math.max(least, local[i]);
    across[i] = Math.max(-1, Math.min(1, (2 * across[i]) / stitch - 1));
    up[i] = Math.max(-1, Math.min(1, (2 * up[i]) / stitch - 1));
    trust[i] = Math.min(1, stitch / (typical + 1e-9));
  }
  return { w, h, across, up, dots, trust };
};

/**
 * Fills in `dots` around one box. The dots are small and the grid can sit a
 * little off, since petals pull it to one side. So this looks at a few spots
 * around each middle, and lets neighbouring cells agree on the best one.
 */
const findDots = (p: Plane, { at, u, v }: Sheet, { w, h, dots, trust }: Edges, x0: number, y0: number, x1: number, y1: number) => {
  const sample = sampler(p);
  const REACH = 3;
  const PACE = 0.05;
  const side = 2 * REACH + 1;
  const wide = x1 - x0;
  const tall = y1 - y0;
  const all = new Float32Array(wide * tall * side * side);
  for (let y = 0; y < tall; y++)
    for (let x = 0; x < wide; x++) {
      const cu = u[0] + x0 + x + 0.5;
      const cv = v[0] + y0 + y + 0.5;
      const c = at(cu, cv);
      const a = at(cu + 0.5, cv), b = at(cu - 0.5, cv), e = at(cu, cv + 0.5), f = at(cu, cv - 0.5);
      const ux = a[0] - b[0], uy = a[1] - b[1], vx = e[0] - f[0], vy = e[1] - f[1];
      const spot = (du: number, dv: number) => sample(c[0] + du * ux + dv * vx, c[1] + du * uy + dv * vy);
      const clear = Math.max(0.05, trust[(y0 + y) * w + x0 + x]);
      for (let j = 0; j < side; j++)
        for (let i = 0; i < side; i++) {
          const du = (i - REACH) * PACE;
          const dv = (j - REACH) * PACE;
          const around = spot(du + 0.24, dv) + spot(du - 0.24, dv) + spot(du, dv + 0.24) + spot(du, dv - 0.24);
          const inside = 2 * spot(du, dv) + (spot(du + 0.04, dv + 0.04) + spot(du - 0.04, dv + 0.04) + spot(du + 0.04, dv - 0.04) + spot(du - 0.04, dv - 0.04)) / 2;
          // Glare and blur fade dots and stitches alike, so weigh by the stitches near by.
          all[((y * wide + x) * side + j) * side + i] = (around - inside) / 4 / clear;
        }
    }
  for (let y = 0; y < tall; y++)
    for (let x = 0; x < wide; x++) {
      let best = 0;
      let top = -Infinity;
      for (let k = 0; k < side * side; k++) {
        let sum = 0;
        for (let j = Math.max(0, y - 2); j <= Math.min(tall - 1, y + 2); j++)
          for (let i = Math.max(0, x - 2); i <= Math.min(wide - 1, x + 2); i++)
            sum += Math.max(0, Math.min(1, all[(j * wide + i) * side * side + k])) * trust[(y0 + j) * w + x0 + i];
        if (sum > top) {
          top = sum;
          best = k;
        }
      }
      if (y0 + y < h) dots[(y0 + y) * w + x0 + x] = all[(y * wide + x) * side * side + best];
    }
};

/** How well every short stretch of edges alternates, whatever the pattern: near 1 for a print, near 0.3 for chance. */
const beat = ({ w, h, across, up }: Edges) => {
  const RUN = 6;
  let running = 0;
  let hito = 0;
  let count = 0;
  for (let y = MARGIN; y < h - MARGIN - RUN; y++)
    for (let x = MARGIN; x < w - MARGIN - RUN; x++) {
      let ax = 0, ay = 0, ux = 0, uy = 0;
      for (let k = 0; k < RUN; k++) {
        const s = k % 2 ? -1 : 1;
        ax += s * across[y * w + x + k];
        ay += s * across[(y + k) * w + x];
        ux += s * up[y * w + x + k];
        uy += s * up[(y + k) * w + x];
      }
      running += Math.abs(ax) + Math.abs(uy);
      hito += Math.abs(ay) + Math.abs(ux);
      count += 2 * RUN;
    }
  return count ? Math.max(running, hito) / count : 0;
};

/** The same board, turned a quarter clockwise. */
const quarter = ({ w, h, across, up, dots, trust }: Edges): Edges => {
  const out: Edges = { w: h, h: w, across: new Float32Array(w * h).fill(-1), up: new Float32Array(w * h).fill(-1), dots: new Float32Array(w * h), trust: new Float32Array(w * h) };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      out.up[x * h + (h - 1 - y)] = across[y * w + x];
      if (y < h - 1) {
        out.across[x * h + (h - 2 - y)] = up[y * w + x];
        out.dots[x * h + (h - 2 - y)] = dots[y * w + x];
        out.trust[x * h + (h - 2 - y)] = trust[y * w + x];
      }
    }
  return out;
};

// - - - Placing the pattern on the board - - -

/** Running sums of every second edge along each line, so any stretch sums in one step. */
const sums = (get: (line: number, i: number) => number, count: number, n: number) => {
  const s = new Float64Array(count * (n + 2));
  for (let line = 0; line < count; line++)
    for (let i = 0; i < n; i++) s[line * (n + 2) + i + 2] = s[line * (n + 2) + i] + get(line, i);
  /** Edges from, from + 2, ... below `to`. */
  return (line: number, from: number, to: number) => {
    const last = to - 1 - ((to - 1 - from) & 1);
    return s[line * (n + 2) + last + 2] - s[line * (n + 2) + from];
  };
};

type Place = { rule: Rule; turned: boolean; cols: number; rows: number; x: number; y: number; score: number; h: number[]; v: number[]; dots: number[][] | null };

/** For each cell, from -1 (no dot) to 1 (dot). Null when the cells don't fall into two kinds. */
const dotVotes = ({ w, dots, trust }: Edges, x: number, y: number, cols: number, rows: number): number[][] | null => {
  if (Math.max(cols, rows) > MOST_LETTERED) return null;
  const cells = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => dots[(y + j) * w + x + i]));
  const sorted = cells.flat().sort((a, b) => a - b);
  // About half the cells have a dot. Split where the two groups are tightest.
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
  let cut = mean(sorted);
  let low = 0;
  let high = 0;
  for (let i = 0; i < 8; i++) {
    low = mean(sorted.filter((d) => d <= cut));
    high = mean(sorted.filter((d) => d > cut));
    cut = (low + high) / 2;
  }
  const half = (high - low) / 2;
  if (half < 0.003) return null;
  return cells.map((row, j) => row.map((d, i) => Math.max(-1, Math.min(1, (d - cut) / half)) * trust[(y + j) * w + x + i]));
};

/** Places worth trying, best first. */
const places = (e: Edges, turned: boolean): Place[] => {
  const { w, h, across, up } = e;
  const table = {
    running: {
      v: sums((y, x) => across[y * w + x], h, w),
      h: sums((x, y) => up[y * w + x], w, h),
    },
    hito: {
      h: sums((x, y) => across[y * w + x], w, h),
      v: sums((y, x) => up[y * w + x], h, w),
    },
  };
  const out: Place[] = [];
  for (const rule of ['running', 'hito'] as Rule[]) {
    const { h: H, v: V } = table[rule];
    // Edges on one line: one fewer than the lines it crosses for running, one more for hito.
    const more = rule === 'running' ? -1 : 1;
    const room = rule === 'running' ? 0 : 1;
    const memo = new Map<number, number>();
    const scoreOf = (x: number, y: number, cols: number, rows: number) => {
      if (x < 0 || y < 0 || cols < LEAST || rows < LEAST || x + cols + room > w || y + rows + room > h) return -Infinity;
      const key = ((x * 400 + y) * 400 + cols) * 400 + rows;
      const known = memo.get(key);
      if (known !== undefined) return known;
      let score = 0;
      const down = y + rows + more;
      const right = x + cols + more;
      // A true line has stitches on every second edge and none between. Bare
      // paper, glare and lettering have no such beat, so they cost.
      for (let i = x; i < x + cols; i++) score += Math.abs(H(i, y, down) - H(i, y + 1, down));
      for (let i = y; i < y + rows; i++) score += Math.abs(V(i, x, right) - V(i, x + 1, right));
      score -= 0.5 * (cols * (rows + more) + rows * (cols + more));
      memo.set(key, score);
      return score;
    };
    // Any size: slide one side at a time to where the edges agree best.
    let best = [0, 0, 0, 0];
    let top = -Infinity;
    for (const part of [0.9, 0.6, 0.35]) {
      const cols = Math.max(LEAST, Math.floor(w * part) - 1);
      const rows = Math.max(LEAST, Math.floor(h * part) - 1);
      let box = [Math.floor((w - cols - room) / 2), Math.floor((h - rows - room) / 2), cols, rows];
      let now = scoreOf(box[0], box[1], box[2], box[3]);
      for (let round = 0; round < 12; round++) {
        const before = now;
        for (let side = 0; side < 4; side++) {
          const [x, y, c, r] = box;
          for (let at = 0; at < (side % 2 ? h : w); at++) {
            const next =
              side === 0 ? [at, y, x + c - at, r] : side === 1 ? [x, at, c, y + r - at] : side === 2 ? [x, y, at, r] : [x, y, c, at];
            const score = scoreOf(next[0], next[1], next[2], next[3]);
            if (score > now) {
              now = score;
              box = next;
            }
          }
        }
        if (now === before) break;
      }
      if (now > top) {
        top = now;
        best = box;
      }
    }
    if (top === -Infinity) continue;
    // Close to that: every box one line bigger or smaller, and the sizes `mirror` and `open` use.
    const [x, y, cols, rows] = best;
    const boxes = new Map<string, number[]>();
    const add = (box: number[]) => boxes.set(box.join(), box);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) add([x + a, y + b, cols - a + c, rows - b + d]);
    for (let step = 0; ; step++) {
      const size = grid(step);
      if (size.cols > cols + 6) break;
      if (size.cols < cols - 6 || Math.abs(size.rows - rows) > 8) continue;
      for (let a = -6; a <= 6; a++) for (let b = -8; b <= 8; b++) add([x + a, y + b, size.cols, size.rows]);
    }
    const ranked = [...boxes.values()]
      .map((box) => ({ box, score: scoreOf(box[0], box[1], box[2], box[3]) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    for (const { box, score } of ranked) {
      if (score === -Infinity) continue;
      const [bx, by, c, r] = box;
      const down = by + r + more;
      const right = bx + c + more;
      out.push({
        dots: null,
        rule, turned, cols: c, rows: r, x: bx, y: by, score,
        h: Array.from({ length: c }, (_, i) => (H(bx + i, by, down) - H(bx + i, by + 1, down)) / (r + more)),
        v: Array.from({ length: r }, (_, i) => (V(by + i, bx, right) - V(by + i, bx + 1, right)) / (c + more)),
      });
    }
  }
  return out;
};

/** Flip sets for the shakiest votes, likeliest first. The first is "flip nothing". */
const flips = (votes: number[], most: number, sure = 0.3): number[][] => {
  const shaky = votes
    .map((v, i): [number, number] => [Math.abs(v), i])
    .filter(([v]) => v < sure)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 10);
  const all: { cost: number; set: number[] }[] = [];
  for (let m = 0; m < 1 << shaky.length; m++) {
    const set = shaky.filter((_, k) => (m >> k) & 1);
    all.push({ cost: set.reduce((s, [v]) => s + v, 0), set: set.map(([, i]) => i) });
  }
  return all.sort((a, b) => a.cost - b.cost).slice(0, most).map((f) => f.set);
};

type Budget = { tries: number; lettered: number };

const decode = (place: Place, most: number, skip: number, budget: Budget): (Reading & { back: boolean }) | null => {
  const { rule, cols, h, v } = place;
  const half = Math.floor(cols / 2);
  const pooled = Array.from({ length: half }, (_, i) => (h[i] + h[cols - 1 - i]) / 2);
  const total = h.reduce((s, x) => s + Math.abs(x), 0) / 2;
  const mirrored = cols % 2 === 0 && pooled.reduce((s, x) => s + Math.abs(x), 0) / (total + 1e-9) > 0.8;
  for (const mirror of mirrored ? [true, false] : [false]) {
    const votes = mirror ? [...pooled, ...v] : [...h, ...v];
    const sets = flips(votes, most);
    for (const set of skip && place.dots ? sets : sets.slice(skip)) {
      const bits = votes.map((x) => x > 0);
      for (const i of set) bits[i] = !bits[i];
      const H = mirror ? [...bits.slice(0, half), ...bits.slice(0, half).reverse()] : bits.slice(0, cols);
      const V = bits.slice(mirror ? half : cols);
      for (const back of [false, true]) {
        if (budget.tries >= MAX_TRIES) return null;
        budget.tries++;
        // Upside down, the far end of a line comes first. With an odd count that swaps on and off.
        const hs = back ? H.toReversed().map((b) => b !== (V.length % 2 === 1)) : H;
        const vs = back ? V.toReversed().map((b) => b !== (H.length % 2 === 1)) : V;
        if (place.dots && !mirror && budget.lettered < MAX_LETTERED_TRIES) {
          const dots = back ? place.dots.toReversed().map((row) => row.toReversed()) : place.dots;
          // On the second visit, also turn over the shakiest dots.
          const flat = dots.flat();
          const wide = dots[0].length;
          for (const turn of skip && set.length === 0 ? flips(flat, 128, 0.7).slice(1) : skip ? [] : [[]]) {
            budget.lettered++;
            const votes = turn.length ? dots.map((row) => row.slice()) : dots;
            for (const i of turn) votes[Math.floor(i / wide)][i % wide] = flat[i] > 0 ? -1 : 1;
            const got = readLetters(hs, vs, votes, rule, DOTS_WRONG);
            if (got) return { ...got, layout: 'lettered', back };
          }
        }
        const got = unweave(hs, vs, rule);
        if (got) return { ...got, back };
      }
    }
  }
  return null;
};

/** Set by tests to see how far a photo got. */
export type Trace = { seeds: number; tries: number; steps: string[] };

/** Reads a print from a photo. Null when no print can be read; never a guess. */
export const readPhoto = (photo: Photo, trace?: Trace): PhotoReading | null => {
  const levels = [load(photo)];
  while (Math.max(levels[levels.length - 1].w, levels[levels.length - 1].h) > 180) levels.push(halve(levels[levels.length - 1]));
  const thin = levels.map(lines);
  // Take turns between the scales: each has its own clutter.
  const lists = thin.map((p, i) => seedsIn(p, i));
  const seeds: Seed[] = [];
  for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++) for (const l of lists) if (i < l.length) seeds.push(l[i]);
  if (trace) trace.seeds = seeds.length;
  const budget: Budget = { tries: 0, lettered: 0 };
  const done: { level: number; grown: Grown }[] = [];
  let looks = 0;
  for (const seed of seeds) {
    if (done.length >= MAX_GROWN || looks >= MAX_LOOKS || budget.tries >= MAX_TRIES) break;
    // Skip spots an earlier attempt has already covered with cells of this size.
    const cell = 1 / Math.hypot(...seed.fu);
    const covered = done.some(({ level, grown }) => level === seed.level && Math.abs(Math.log(cell / grown.cell)) < 0.2 && grown.pins.some((q) => Math.hypot(q.x - seed.x, q.y - seed.y) < 24));
    if (covered) continue;
    looks++;
    const grown = grow(thin[seed.level], seed);
    if (!grown) {
      trace?.steps.push(`L${String(seed.level)} ${seed.score.toFixed(0)}: no growth`);
      continue;
    }
    done.push({ level: seed.level, grown });
    // Line up again on a picture where one cell is at least 16 pixels, if there is one.
    let fine = seed.level;
    const scaleTo = (level: number) => levels[level].w / levels[seed.level].w;
    while (fine > 0 && grown.cell * scaleTo(fine) < 16) fine--;
    const sharp = fine === seed.level ? grown : (sharpen(thin[fine], grown, scaleTo(fine)) ?? { ...grown, fit: scaled(grown.fit, scaleTo(fine)) });
    const boards = MEANINGS.map((meaning) => {
      const sheet = sheetFor(sharp, meaning);
      if (sheet.u[1] - sheet.u[0] < LEAST + MARGIN || sheet.v[1] - sheet.v[0] < LEAST + MARGIN) return null;
      const edges = measure(levels[fine], sheet);
      return { sheet, edges, beat: beat(edges) };
    })
      .filter((b) => b !== null)
      .sort((a, b) => b.beat - a.beat);
    trace?.steps.push(`L${String(seed.level)} ${seed.score.toFixed(0)}: ${String(grown.pins.length)} pins, beats ${boards.slice(0, 3).map((b) => b.beat.toFixed(2)).join(' ')}`);
    for (const { sheet, edges, beat: clear } of boards.slice(0, 2)) {
    if (clear < 0.36) break;
    // The score runs from -1 (no beat at all) to 1 (every edge as it should be).
    const quality = (q: Place) => q.score / (q.cols * q.rows);
    const best = places(edges, false).sort((a, b) => b.score - a.score);
    trace?.steps.push(`  ${String(edges.w)}x${String(edges.h)} ` + best.slice(0, 3).map((q) => `${q.rule} ${String(q.cols)}x${String(q.rows)} ${quality(q).toFixed(2)}`).join(', '));
    if (!best.length || quality(best[0]) < CLEAR_BEAT) continue;
    if (Math.max(best[0].cols, best[0].rows) <= MOST_LETTERED) {
      const { x, y, cols, rows } = best[0];
      findDots(levels[fine], sheet, edges, Math.max(0, x - 1), Math.max(0, y - 1), Math.min(edges.w, x + cols + 1), Math.min(edges.h, y + rows + 1));
    }
    const turned = quarter(edges);
    const both = [...best, ...places(turned, true)].sort((a, b) => b.score - a.score);
    for (const q of both) {
      const less = q.rule === 'running' ? 1 : 0;
      q.dots = dotVotes(q.turned ? turned : edges, q.x, q.y, q.cols - less, q.rows - less);
    }
    for (const [most, skip, count] of [[1, 0, 10], [48, 1, 2]])
      for (const place of both.slice(0, count)) {
        if (quality(place) < CLEAR_BEAT) continue;
        const got = decode(place, most, skip, budget);
        if (trace) trace.tries = budget.tries;
        if (!got) continue;
        // Corners, from the turned board back to the photo.
        const [wide, tall] = place.rule === 'running' ? [place.cols - 1, place.rows - 1] : [place.cols, place.rows];
        const { x, y } = place;
        let corners = ([[x, y], [x + wide, y], [x + wide, y + tall], [x, y + tall]] as Point[]).map(([a, b]): Point => {
          const [bx, by] = place.turned ? [b, edges.h - 1 - a] : [a, b];
          const [px, py] = sheet.at(sheet.u[0] + bx, sheet.v[0] + by);
          const k = photo.width / levels[fine].w;
          return [(px + 0.5) * k - 0.5, (py + 0.5) * k - 0.5];
        });
        if (got.back) corners = [...corners.slice(2), ...corners.slice(0, 2)];
        return { first: got.first, second: got.second, rule: place.rule, layout: got.layout, corners: corners as PhotoReading['corners'] };
      }
    }
  }
  return null;
};
