// Reads the two names back from a phone photo of a finished print. It reads the
// look we sell: letters on the edges, Hito's own rule, any of the five styles.
//
// Only the stitches and the dots are used, never the printed letters. The steps:
//   1. Keep what looks like thin darker lines (so tint, light and shadow drop out).
//   2. Find a small patch where such lines repeat evenly in two directions.
//   3. Grow outward from it, lining the grid up with the photo as it goes.
//   4. Measure every grid edge: stitch or no stitch. Each start repeats along a
//      whole line, so the line votes on it.
//   5. Look for a dot in the middle of every cell.
//   6. Try the grid sizes, places and turns that explain the edges best. The
//      checksum in the dots, and drawing the names again, decide.
import { readLetters } from './lettered.ts';

export type Photo = { data: Uint8ClampedArray; width: number; height: number };
export type Point = [x: number, y: number];
export type PhotoReading = {
  first: string;
  second: string;
  /** The pattern's corners in the photo: top left, top right, bottom right, bottom left of the print. */
  corners: [Point, Point, Point, Point];
};

/** Share of the dots that may be misjudged. Dots at random look right at about 0.17. */
const DOTS_WRONG = 0.1;
/** More lines than this on a side is never one of our prints: the shop takes 40 letters a name. */
const MOST_LINES = 50;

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

/** `d` is how strong the line is. `c` and `s` give its way: strength times cosine and sine of twice the angle of its normal. */
type Lines = Plane & { c: Float32Array; s: Float32Array };

/** Shaded by how much each spot looks like a thin dark line. Dots curve both ways, so they drop out. */
const lines = ({ d: raw, w, h }: Plane): Lines => {
  const pass = (src: Float32Array, step: number) => {
    const out = src.slice();
    for (let i = step; i < src.length - step; i++) out[i] = (src[i - step] + 2 * src[i] + src[i + step]) / 4;
    return out;
  };
  const s = pass(pass(raw, 1), w);
  const d = new Float32Array(raw.length);
  const cos = new Float32Array(raw.length);
  const sin = new Float32Array(raw.length);
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const xx = s[i - 2] + s[i + 2] - 2 * s[i];
      const yy = s[i - 2 * w] + s[i + 2 * w] - 2 * s[i];
      const both = xx + yy;
      if (both <= 0) continue;
      const xy = (s[i - w - 1] + s[i + w + 1] - s[i - w + 1] - s[i + w - 1]);
      // Strong clutter is capped, so it can't shout.
      const apart = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy);
      if (apart < 1e-6) continue;
      d[i] = Math.min(0.5, both, apart);
      cos[i] = (d[i] * (xx - yy)) / apart;
      sin[i] = (d[i] * 2 * xy) / apart;
    }
  return { d, w, h, c: cos, s: sin };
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
          if (Math.max(la, lb) / Math.min(la, lb) > 2.3 || Math.abs(cross) < 0.75 * la * lb) continue;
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

/** Twice the angle of the normal of a line that runs along `along`. */
const normal = ([x, y]: Point): Point => {
  const l = x * x + y * y;
  return [(y * y - x * x) / l, (-2 * x * y) / l];
};

/** Looks at a few cells around a grid point. How far off are the lines, and how clear? */
const look = (p: Lines, centre: Point, du: Point, dv: Point) => {
  let allU = 0, allV = 0, ur = 0, ui = 0, vr = 0, vi = 0, seen = 0;
  // Lines along v tell where u is, and the other way round.
  const [uc, us] = normal(dv);
  const [vc, vs] = normal(du);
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
      seen++;
      const fx = x - X;
      const fy = y - Y;
      const k = Y * p.w + X;
      const m = LOOK_HANN[i] * LOOK_HANN[j];
      const a = m * (1 - fx) * (1 - fy), b = m * fx * (1 - fy), e = m * (1 - fx) * fy, f = m * fx * fy;
      const c = p.c[k] * a + p.c[k + 1] * b + p.c[k + p.w] * e + p.c[k + p.w + 1] * f;
      const s = p.s[k] * a + p.s[k + 1] * b + p.s[k + p.w] * e + p.s[k + p.w + 1] * f;
      const mu = Math.max(0, c * uc + s * us);
      allU += mu;
      ur += mu * LOOK_COS[i];
      ui += mu * LOOK_SIN[i];
      rowSum += Math.max(0, c * vc + s * vs);
    }
    allV += rowSum;
    vr += rowSum * LOOK_COS[j];
    vi += rowSum * LOOK_SIN[j];
  }
  const ok = seen > SAMPLES * SAMPLES * 0.6 && allU > 1e-3 && allV > 1e-3;
  return {
    clear: ok ? Math.min(Math.hypot(ur, ui) / allU, Math.hypot(vr, vi) / allV) : 0,
    du: -Math.atan2(ui, ur) / (2 * Math.PI),
    dv: -Math.atan2(vi, vr) / (2 * Math.PI),
  };
};

const CLEAR = 0.3;

const slopes = (fit: Fit, u: number, v: number): [Point, Point] => {
  const a = fit.at(u - 1, v), b = fit.at(u + 1, v), c = fit.at(u, v - 1), d = fit.at(u, v + 1);
  return [[(b[0] - a[0]) / 2, (b[1] - a[1]) / 2], [(d[0] - c[0]) / 2, (d[1] - c[1]) / 2]];
};

/** `cell`: size in pixels. */
type Grown = { cell: number; fit: Fit; pins: Pin[] };

/** Follows the grid outward from (0, 0), as far as it goes. */
const grow = (bright: Plane, p: Lines, from: Fit): Grown | null => {
  const [du, dv] = slopes(from, 0, 0);
  // Cells between looks. A small grid needs every one.
  const hops = Math.max(p.w, p.h) / Math.hypot(...du) < 50 ? 1 : 2;
  const middle = from.at(0, 0);
  const first = look(p, middle, du, dv);
  if (first.clear < CLEAR) return null;
  const x0 = middle[0] + first.du * du[0] + first.dv * dv[0];
  const y0 = middle[1] + first.du * du[1] + first.dv * dv[1];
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
      const [px, py] = [x + got.du * su[0] + got.dv * sv[0], y + got.du * su[1] + got.dv * sv[1]];
      // Tiles and other grids have lines too, but not the beat of stitches.
      if (beatAt(bright, new Fit([su[0], sv[0], px, su[1], sv[1], py, 0, 0])) < 0.35) continue;
      pins.set(key(i, j), {
        i, j, u, v, weight: got.clear,
        x: px, y: py,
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
const settle = (p: Lines, start: Fit, pins: Pin[], rounds: number): Grown | null => {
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
const sharpen = (p: Lines, grown: Grown, scale: number): Grown | null => {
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
type Meaning = { a: Point; b: Point };
const MEANINGS: Meaning[] = [
  { a: [1, 0], b: [0, 1] },
  // Names with no vowels, or in other scripts, start every line alike. Then lines lie two cells apart.
  { a: [0.5, 0], b: [0, 0.5] },
  { a: [0.5, 0], b: [0, 1] },
  { a: [1, 0], b: [0, 0.5] },
  // Steps of stitches on the slant can hide the finer grid, or the coarser one.
  { a: [0.5, -0.5], b: [0.5, 0.5] },
  { a: [1, -1], b: [1, 1] },
  { a: [2, 0], b: [0, 2] },
  { a: [2, 0], b: [0, 1] },
  { a: [1, 0], b: [0, 2] },
];

/** Lines the grid up around one spot, trying every meaning. The best beat wins. */
const start = (p: Plane, thin: Lines, { x, y, fu, fv }: Seed): { fit: Fit; beat: number } | null => {
  const D = fu[0] * fv[1] - fu[1] * fv[0];
  const u: Point = [fv[1] / D, -fv[0] / D];
  const v: Point = [-fu[1] / D, fu[0] / D];
  let best: { fit: Fit; beat: number } | null = null;
  for (const { a, b } of MEANINGS) {
    const du: Point = [a[0] * u[0] + a[1] * v[0], a[0] * u[1] + a[1] * v[1]];
    const dv: Point = [b[0] * u[0] + b[1] * v[0], b[0] * u[1] + b[1] * v[1]];
    if (Math.min(Math.hypot(...du), Math.hypot(...dv)) < 4) continue;
    const got = look(thin, [x, y], du, dv);
    if (got.clear < CLEAR) continue;
    const fit = new Fit([du[0], dv[0], x + got.du * du[0] + got.dv * dv[0], du[1], dv[1], y + got.du * du[1] + got.dv * dv[1], 0, 0]);
    const clear = beatAt(p, fit);
    if (!best || clear > best.beat) best = { fit, beat: clear };
  }
  return best;
};
const PATCH = 4;
/** The beat of the few cells around (0, 0). */
const beatAt = (p: Plane, fit: Fit) =>
  beat(measure(p, { at: (s, t) => fit.at(s, t), u: [-PATCH, PATCH], v: [-PATCH, PATCH] }), 0);

/** A grid ready to measure: pattern points to photo points, and the points it covers. */
type Sheet = { at: (u: number, v: number) => Point; u: [number, number]; v: [number, number] };
const MARGIN = 4;

const sheetFor = ({ fit, pins }: Grown): Sheet => {
  const range = (all: number[]): [number, number] => [Math.min(...all) - MARGIN, Math.max(...all) + MARGIN];
  return { at: (u, v) => fit.at(u, v), u: range(pins.map((q) => q.u)), v: range(pins.map((q) => q.v)) };
};

// - - - Measuring the edges - - -

/**
 * Votes per edge, from -1 (no stitch) to 1 (stitch), on a board of
 * `w` by `h` grid points. `across[y * w + x]` runs right from the point,
 * `up[y * w + x]` runs down from it. `rawAcross` and `rawUp` say how much
 * darker the edge is than the paper beside it. `dots` says that of the middle
 * of the cell right of and below the point, and `stitch` of a stitch near by.
 */
type Edges = {
  w: number;
  h: number;
  across: Float32Array;
  up: Float32Array;
  rawAcross: Float32Array;
  rawUp: Float32Array;
  dots: Float32Array;
  stitch: Float32Array;
};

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
  const stitch = new Float32Array(w * h);
  const rawAcross = across.slice();
  const rawUp = up.slice();
  for (let i = 0; i < across.length; i++) {
    stitch[i] = Math.max(least, local[i]);
    across[i] = Math.max(-1, Math.min(1, (2 * across[i]) / stitch[i] - 1));
    up[i] = Math.max(-1, Math.min(1, (2 * up[i]) / stitch[i] - 1));
  }
  return { w, h, across, up, rawAcross, rawUp, dots, stitch };
};

/**
 * Fills in `dots` around one box. The dots are small and the grid can sit a
 * little off, since petals pull it to one side. So this looks at a few spots
 * around each middle, and lets neighbouring cells agree on the best one.
 */
const findDots = (p: Plane, { at, u, v }: Sheet, { w, h, dots, stitch }: Edges, x0: number, y0: number, x1: number, y1: number) => {
  const sample = sampler(p);
  const REACH = 1;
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
      for (let j = 0; j < side; j++)
        for (let i = 0; i < side; i++) {
          const du = (i - REACH) * PACE;
          const dv = (j - REACH) * PACE;
          const around = spot(du + 0.24, dv) + spot(du - 0.24, dv) + spot(du, dv + 0.24) + spot(du, dv - 0.24);
          const inside = 2 * spot(du, dv) + (spot(du + 0.04, dv + 0.04) + spot(du - 0.04, dv + 0.04) + spot(du + 0.04, dv - 0.04) + spot(du - 0.04, dv - 0.04)) / 2;
          all[((y * wide + x) * side + j) * side + i] = (around - inside) / 4;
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
            sum += Math.max(0, Math.min(stitch[(y0 + j) * w + x0 + i], all[(j * wide + i) * side * side + k]));
        if (sum > top) {
          top = sum;
          best = k;
        }
      }
      if (y0 + y < h) dots[(y0 + y) * w + x0 + x] = all[(y * wide + x) * side * side + best];
    }
};

/** How well every short stretch of edges alternates, whatever the pattern: near 1 for a print, near 0.3 for chance. */
const beat = ({ w, h, across, up }: Edges, most = MARGIN) => {
  const RUN = 6;
  // A small print leaves few whole runs inside the margin.
  const margin = Math.max(0, Math.min(most, Math.floor((Math.min(w, h) - RUN - 4) / 2)));
  let sum = 0;
  let count = 0;
  for (let y = margin; y < h - margin - RUN; y++)
    for (let x = margin; x < w - margin - RUN; x++) {
      let a = 0;
      let b = 0;
      for (let k = 0; k < RUN; k++) {
        const s = k % 2 ? -1 : 1;
        a += s * across[(y + k) * w + x];
        b += s * up[y * w + x + k];
      }
      sum += Math.abs(a) + Math.abs(b);
      count += 2 * RUN;
    }
  return count ? sum / count : 0;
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

/** The pattern as seen: votes for each start, and for each cell from -1 (no dot) to 1 (dot). */
type Seen = { h: number[]; v: number[]; dots: number[][] };
type Place = { cols: number; rows: number; x: number; y: number; score: number; h: number[]; v: number[] };

/** The same pattern, turned a quarter clockwise. */
const quarter = ({ h, v, dots }: Seen): Seen => {
  const flip = v.length % 2 ? -1 : 1;
  return {
    h: v.toReversed(),
    v: h.map((x) => x * flip),
    dots: h.map((_, x) => v.map((_, i) => dots[v.length - 1 - i][x])),
  };
};

/**
 * Lines the grid up once more, on the stitches themselves. The first fit looks
 * at patches several cells wide, so it can drift at the corners of a bent sheet.
 */
const refine = (p: Plane, { at, u, v }: Sheet, { x, y, cols, rows, h, v: starts }: Place): Sheet => {
  const sample = sampler(p);
  const PACE = 0.03;
  const SIDE = 11;
  const size = Math.max(cols, rows) / 2;
  const u0 = u[0] + x;
  const v0 = v[0] + y;
  const terms = (a: number, b: number) =>
    bendTerms(Math.max(-1.1, Math.min(1.1, (a - u0 - cols / 2) / size)), Math.max(-1.1, Math.min(1.1, (b - v0 - rows / 2) / size)));
  /** How far each stitch is off its line, in cells, as a smooth function of the place. */
  const offs = (across: boolean): number[] | null => {
    const seen: { terms: number[]; off: number; depth: number }[] = [];
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        if (across ? i === cols || h[i] > 0 !== (j % 2 === 0) : j === rows || starts[j] > 0 !== (i % 2 === 0)) continue;
        const cu = u0 + i + (across ? 0.5 : 0);
        const cv = v0 + j + (across ? 0 : 0.5);
        const [px, py] = at(cu, cv);
        const a = at(cu - 0.5, cv), b = at(cu + 0.5, cv), e = at(cu, cv - 0.5), f = at(cu, cv + 0.5);
        const right: Point = [b[0] - a[0], b[1] - a[1]];
        const down: Point = [f[0] - e[0], f[1] - e[1]];
        const [l, s] = across ? [right, down] : [down, right];
        const line = Array.from({ length: 2 * SIDE + 1 }, (_, k) => {
          const o = (k - SIDE) * PACE;
          let sum = 0;
          for (const t of [-0.24, -0.12, 0, 0.12, 0.24]) sum += sample(px + t * l[0] + o * s[0], py + t * l[1] + o * s[1]);
          return sum / 5;
        });
        const paper = line.toSorted((c, d) => c - d)[Math.floor(line.length * 0.7)];
        let low = 0;
        for (let k = 1; k < line.length; k++) if (line[k] < line[low]) low = k;
        const depth = paper - line[low];
        // The middle of the thread, between where it is half as dark.
        let sum = 0;
        let weight = 1e-9;
        for (const way of [-1, 1])
          for (let k = way < 0 ? low : low + 1; k >= 0 && k < line.length && line[k] < paper - depth / 2; k += way) {
            const m = paper - depth / 2 - line[k];
            sum += m * (k - SIDE) * PACE;
            weight += m;
          }
        seen.push({ terms: terms(cu, cv), off: sum / weight, depth });
      }
    const typical = seen.map((q) => q.depth).sort((a, b) => a - b)[Math.floor(seen.length / 2)];
    const good = seen.filter((q) => q.depth > 0.35 * typical);
    if (good.length < 2 * BENDS) return null;
    let answer = new Array<number>(BENDS).fill(0);
    for (let round = 0; round < 6; round++) {
      const A = Array.from({ length: BENDS }, (_, i) => Array.from({ length: BENDS }, (_, j) => (i === j ? 0.05 : 0)));
      const rhs = Array.from({ length: BENDS }, () => [0]);
      for (const q of good) {
        const miss = q.off - q.terms.reduce((sum, t, i) => sum + t * answer[i], 0);
        const m = round ? 1 / (1 + (miss / 0.04) ** 2) : 1;
        for (let i = 0; i < BENDS; i++) {
          for (let j = 0; j < BENDS; j++) A[i][j] += m * q.terms[i] * q.terms[j];
          rhs[i][0] += m * q.terms[i] * q.off;
        }
      }
      const got = solve(A, rhs);
      if (!got) return null;
      answer = got.map((r) => r[0]);
    }
    return answer;
  };
  const du = offs(false);
  const dv = offs(true);
  if (!du || !dv) return { at, u, v };
  return {
    u, v,
    at: (a, b) => {
      const t = terms(a, b);
      return at(a + t.reduce((sum, x, i) => sum + x * du[i], 0), b + t.reduce((sum, x, i) => sum + x * dv[i], 0));
    },
  };
};

/** Null when the cells don't fall into two kinds. */
const dotVotes = ({ w, dots, rawAcross, rawUp }: Edges, { x, y, cols, rows, h, v }: Place): number[][] | null => {
  // Every cell has one stitch above or below it, and one to its left or right.
  // Glare fades dots and stitches alike, so those two tell how much a dot would show.
  const cells = Array.from({ length: cols * rows }, (_, k) => {
    const i = k % cols;
    const j = Math.floor(k / cols);
    const at = (y + j) * w + x + i;
    const a = h[i] > 0 === (j % 2 === 0) ? at : at + w;
    const b = v[j] > 0 === (i % 2 === 0) ? at : at + 1;
    return { d: dots[at], raw: Math.min(rawAcross[a], rawUp[b]) };
  });
  const typical = cells.map((c) => c.raw).sort((a, b) => a - b)[Math.floor(cells.length / 2)];
  const trust = cells.map((c) => Math.max(0.1, Math.min(1, (c.raw / typical - 0.25) * 2)));
  const size = cells.map((c) => c.d / Math.max(0.08, Math.min(1.5, c.raw / typical)));
  // About half the cells have a dot. Split where the two groups are tightest.
  const mean = (on: (d: number) => boolean) => {
    let sum = 0;
    let count = 1e-9;
    size.forEach((d, i) => {
      if (!on(d)) return;
      sum += d * trust[i];
      count += trust[i];
    });
    return sum / count;
  };
  let split = mean(() => true);
  let low = 0;
  let high = 0;
  for (let i = 0; i < 8; i++) {
    low = mean((d) => d <= split);
    high = mean((d) => d > split);
    split = (low + high) / 2;
  }
  const half = (high - low) / 2;
  if (half < 0.003) return null;
  const votes = size.map((d, i) => Math.max(-1, Math.min(1, (d - split) / half)) * trust[i]);
  return Array.from({ length: rows }, (_, j) => votes.slice(j * cols, (j + 1) * cols));
};

/** Most lines that glare may hide at one edge. */
const HIDDEN = 3;
/** Places tried at once, and only when nothing reads. */
const FIRST = 8;
const LATER = 72;

/** Places worth trying, best first. */
const places = (e: Edges): Place[] => {
  const { w, h, across, up } = e;
  const H = sums((x, y) => across[y * w + x], w, h);
  const V = sums((y, x) => up[y * w + x], h, w);
  const memo = new Map<number, number>();
  // A line that hardly keeps the beat costs double, or the edge of the paper could pay for it.
  const worth = (sum: number, length: number) => (sum - 0.5 * length) * (sum < 0.5 * length ? 2 : 1);
  const scoreOf = ([x, y, cols, rows]: number[]) => {
    if (x < 0 || y < 0 || cols < LEAST || rows < LEAST || x + cols + 1 > w || y + rows + 1 > h) return -Infinity;
    const key = ((x * 400 + y) * 400 + cols) * 400 + rows;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let score = 0;
    const down = y + rows + 1;
    const right = x + cols + 1;
    // A true line has stitches on every second edge and none between. Bare
    // paper, glare and lettering have no such beat, so they cost.
    for (let i = x; i < x + cols; i++) score += worth(Math.abs(H(i, y, down) - H(i, y + 1, down)), rows + 1);
    for (let i = y; i < y + rows; i++) score += worth(Math.abs(V(i, x, right) - V(i, x + 1, right)), cols + 1);
    memo.set(key, score);
    return score;
  };
  // Any size: slide one side at a time to where the edges agree best.
  let best = [0, 0, 0, 0];
  let top = -Infinity;
  for (const part of [0.9, 0.6, 0.35]) {
    const cols = Math.max(LEAST, Math.floor(w * part) - 1);
    const rows = Math.max(LEAST, Math.floor(h * part) - 1);
    let box = [Math.floor((w - cols - 1) / 2), Math.floor((h - rows - 1) / 2), cols, rows];
    let now = scoreOf(box);
    for (let round = 0; round < 12; round++) {
      const before = now;
      for (let side = 0; side < 4; side++) {
        const [x, y, c, r] = box;
        for (let at = 0; at < (side % 2 ? h : w); at++) {
          const next = side === 0 ? [at, y, x + c - at, r] : side === 1 ? [x, at, c, y + r - at] : side === 2 ? [x, y, at, r] : [x, y, c, at];
          const score = scoreOf(next);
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
  if (top === -Infinity) return [];
  // That box, and those a little bigger or smaller. Glare can hide whole lines at an edge.
  const [x, y, cols, rows] = best;
  const near: { box: number[]; score: number }[] = [];
  for (let a = -1; a <= HIDDEN; a++)
    for (let b = -1; b <= HIDDEN; b++)
      for (let c = -1; c <= HIDDEN; c++)
        for (let d = -1; d <= HIDDEN; d++) {
          const box = [x - a, y - b, cols + a + c, rows + b + d];
          near.push({ box, score: scoreOf(box) });
        }
  return near
    .filter((q) => q.score > -Infinity)
    .sort((a, b) => b.score - a.score)
    .slice(0, FIRST + LATER)
    .map(({ box: [bx, by, c, r], score }) => {
      const down = by + r + 1;
      const right = bx + c + 1;
      return {
        cols: c, rows: r, x: bx, y: by, score,
        h: Array.from({ length: c }, (_, i) => (H(bx + i, by, down) - H(bx + i, by + 1, down)) / (r + 1)),
        v: Array.from({ length: r }, (_, i) => (V(by + i, bx, right) - V(by + i, bx + 1, right)) / (c + 1)),
      };
    });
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

/** Tries left. One more try on a big board costs far more than on a small one. */
type Budget = { tries: number; work: number };
const EASY: Budget = { tries: 2000, work: 3e7 };
const HARD: Budget = { tries: 2400, work: 1.5e7 };

/** `hard`: also turn over the shakiest stitches and dots. `turns` counts quarters the photo must be turned. */
const decode = (upright: Seen, hard: boolean, budget: Budget): { first: string; second: string; turns: number } | null => {
  let seen = upright;
  for (let turns = 0; turns < 4; turns++) {
    if (turns) seen = quarter(seen);
    const { h, v, dots } = seen;
    const votes = [...h, ...v];
    for (const set of hard ? flips(votes, 8) : [[]]) {
      const bits = votes.map((x) => x > 0);
      for (const i of set) bits[i] = !bits[i];
      for (const turn of hard && !set.length ? flips(dots.flat(), 200, 0.7).slice(1) : [[]]) {
        if (budget.tries <= 0 || budget.work <= 0) return null;
        budget.tries--;
        budget.work -= dots.length ** 2 * h.length ** 2 / 12;
        const cells = turn.length ? dots.map((row) => row.slice()) : dots;
        for (const i of turn) cells[Math.floor(i / h.length)][i % h.length] *= -1;
        const got = readLetters(bits.slice(0, h.length), bits.slice(h.length), cells, 'hito', DOTS_WRONG);
        if (got) return { ...got, turns };
      }
    }
  }
  return null;
};

type View = { q: Place; seen: Seen; quality: number; level: number; sheet: Sheet };

/** Set by tests to see how far a photo got. */
export type Trace = { seeds: number; tries: number; steps: string[]; views?: Seen[] };

/** Reads a print from a photo. Null when no print can be read; never a guess. */
export const readPhoto = (photo: Photo, trace?: Trace): PhotoReading | null => {
  const levels = [load(photo)];
  while (Math.max(levels[levels.length - 1].w, levels[levels.length - 1].h) > 180) levels.push(halve(levels[levels.length - 1]));
  const thin = levels.map(lines);
  const easy = { ...EASY };
  const hard = { ...HARD };
  const done: { level: number; grown: Grown }[] = [];
  // Most prints show at the coarser scales. The finest is slow, so it comes last.
  for (const scales of [thin.slice(1).map((_, i) => i + 1), [0]]) {
    const starts = scales
      .flatMap((level) => seedsIn(thin[level], level))
      .flatMap((seed) => {
        const got = start(levels[seed.level], thin[seed.level], seed);
        return got && got.beat > 0.4 ? [{ ...got, level: seed.level }] : [];
      })
      .sort((a, b) => b.beat - a.beat);
    if (trace) trace.seeds += starts.length;
    let looks = 0;
    const boards: View[][] = [];
    /** Reads one view, and finds its corners. */
    const read = ({ q, seen, level, sheet }: View, turnOver: boolean): PhotoReading | null => {
      const got = decode(seen, turnOver, turnOver ? hard : easy);
      if (trace) trace.tries = EASY.tries - easy.tries + HARD.tries - hard.tries;
      if (!got) return null;
      // Turning the picture clockwise puts its bottom left corner first.
      const corners = [[0, 0], [q.cols, 0], [q.cols, q.rows], [0, q.rows]].map(([a, b]): Point => {
        const [px, py] = sheet.at(sheet.u[0] + q.x + a, sheet.v[0] + q.y + b);
        const k = photo.width / levels[level].w;
        return [(px + 0.5) * k - 0.5, (py + 0.5) * k - 0.5];
      });
      const at = (i: number) => corners[(i + 4 - got.turns) % 4];
      return { first: got.first, second: got.second, corners: [at(0), at(1), at(2), at(3)] };
    };
    for (const { fit, level, beat: first } of starts) {
      if (looks >= MAX_GROWN || easy.tries <= 0 || easy.work <= 0) break;
      // Skip spots an earlier attempt has already covered with cells of this size.
      const at = fit.at(0, 0);
      const [du, dv] = slopes(fit, 0, 0);
      const cell = Math.sqrt(Math.abs(du[0] * dv[1] - du[1] * dv[0]));
      const covered = done.some(({ level: other, grown }) => {
        const k = levels[level].w / levels[other].w;
        return grown.pins.some((q) => {
          if (Math.hypot(q.x * k - at[0], q.y * k - at[1]) > 2 * cell) return false;
          const [su, sv] = slopes(grown.fit, q.u, q.v);
          return Math.abs(Math.log(cell / (k * Math.sqrt(Math.abs(su[0] * sv[1] - su[1] * sv[0]))))) < 0.2;
        });
      });
      if (covered) continue;
      looks++;
      const grown = grow(levels[level], thin[level], fit);
      if (!grown) {
        trace?.steps.push(`L${String(level)} ${first.toFixed(2)}: no growth`);
        continue;
      }
      done.push({ level, grown });
      // Line up again on a picture where one cell is at least 16 pixels, if there is one.
      let fine = level;
      const scaleTo = (to: number) => levels[to].w / levels[level].w;
      while (fine > 0 && grown.cell * scaleTo(fine) < 16) fine--;
      const sharp = fine === level ? grown : (sharpen(thin[fine], grown, scaleTo(fine)) ?? { ...grown, fit: scaled(grown.fit, scaleTo(fine)) });
      let sheet = sheetFor(sharp);
      const sides = [sheet.u[1] - sheet.u[0], sheet.v[1] - sheet.v[0]];
      if (Math.min(...sides) < LEAST + MARGIN || Math.max(...sides) > 2 * MOST_LINES) continue;
      let edges = measure(levels[fine], sheet);
      const clear = beat(edges);
      trace?.steps.push(`L${String(level)} ${first.toFixed(2)}: ${String(grown.pins.length)} pins, cell ${(sharp.cell * photo.width / levels[fine].w).toFixed(0)}, beat ${clear.toFixed(2)}`);
      if (clear < 0.36) continue;
      // The score runs from -1 (no beat at all) to 1 (every edge as it should be).
      const quality = (q: Place) => q.score / (q.cols * q.rows);
      const placed = () => places(edges).filter((q) => quality(q) >= CLEAR_BEAT && Math.max(q.cols, q.rows) <= MOST_LINES);
      let found = placed();
      for (let round = 0; round < 2 && found.length; round++) {
        sheet = refine(levels[fine], sheet, found[0]);
        edges = measure(levels[fine], sheet);
        found = placed();
      }
      if (!found.length) continue;
      const { x, y, cols, rows } = found[0];
      findDots(levels[fine], sheet, edges, Math.max(0, x - HIDDEN), Math.max(0, y - HIDDEN), Math.min(edges.w - 1, x + cols + HIDDEN), Math.min(edges.h - 1, y + rows + HIDDEN));
      const seenHere = found.flatMap((q) => {
        const dots = dotVotes(edges, q);
        return dots ? [{ q, seen: { h: q.h, v: q.v, dots }, quality: quality(q), level: fine, sheet }] : [];
      });
      trace?.steps.push(`  ${String(edges.w)}x${String(edges.h)} ` + seenHere.slice(0, 4).map(({ q }) => `${String(q.cols)}x${String(q.rows)} ${quality(q).toFixed(2)} weak ${String([...q.h, ...q.v].filter((a) => Math.abs(a) < 0.3).length)}`).join(', '));
      if (trace) trace.views = [...(trace.views ?? []), ...seenHere.map((view) => view.seen)];
      for (const view of seenHere.slice(0, FIRST)) {
        const got = read(view, false);
        if (got) return got;
      }
      if (seenHere.length && seenHere[0].quality > 0.4) boards.push(seenHere);
    }
    // Nothing read at once. Go back to the clearest boards. First allow for hidden
    // lines, then turn over what was least sure.
    boards.sort((a, b) => b[0].q.score - a[0].q.score);
    for (const turnOver of [false, true])
      for (const board of boards.slice(0, 3))
        for (const view of turnOver ? board.slice(0, 2) : board.slice(FIRST)) {
          const got = read(view, turnOver);
          if (got) return got;
        }
  }
  return null;
};
