// Two names in, one stitch pattern out. The pattern reads back to the names.
//
// Every line of the grid starts on or off, and flips at each step. In the first
// Hito a vowel or a consonant set each start, so many names drew the same thing.
// Now each start is one bit of the packed names.
import { layLetters, readLetters } from './lettered.ts';
import { fromBits, mix, toBits, unmix } from './mix.ts';
import { checkLength, hashNames, packNames, unpackNames } from './names.ts';

/**
 * `mirror`: the left half is reflected on the right, so the names meet in the
 * middle. `open`: no symmetry. In both, the two names are mixed together, so
 * every stitch depends on both.
 * `lettered`: the names run along the top and the side, as in the first Hito,
 * and each letter starts its own line. Dots carry the rest (see lettered.ts).
 */
export type Layout = 'lettered' | 'mirror' | 'open';
export const LAYOUTS: Layout[] = ['lettered', 'mirror', 'open'];
const MIXED: Layout[] = ['mirror', 'open'];

/**
 * `hito`: Hito's own rule (src/pattern.ts). A column sets the flat stitches in
 * it, a row sets the upright ones, so some ends stay loose.
 * `running`: traditional hitomezashi. Each line of the grid is one thread in
 * running stitch, over and under, so the stitches close into steps and loops.
 */
export type Rule = 'hito' | 'running';
export const RULES: Rule[] = ['running', 'hito'];

export type Weave = {
  rule: Rule;
  layout: Layout;
  /**
   * One start per column, left to right. In `hito` a column is a strip of
   * cells. In `running` it is an upright thread, so there is one cell fewer.
   */
  h: boolean[];
  /** One start per row, top to bottom. */
  v: boolean[];
  /** `lettered` only: which cells have a dot, by row. */
  dots?: boolean[][];
};

/** Size in cells. */
export const cellsOf = ({ rule, h, v }: Pick<Weave, 'rule' | 'h' | 'v'>) =>
  rule === 'running'
    ? { cols: h.length - 1, rows: v.length - 1 }
    : { cols: h.length, rows: v.length };

const CHECK_BITS = 20;
const VARIANT_BITS = 7;

/** Starts across and down, smallest first. All are even, near 4 wide to 5 tall. */
export const grid = (step: number) => {
  const cols = 24 + 4 * step;
  return { cols, rows: 2 * Math.round((cols * 1.25) / 2) };
};
const MAX_STEP = 200;

export const capacity = (layout: Layout, cols: number, rows: number) =>
  (layout === 'mirror' ? cols / 2 : cols) + rows;

// - - - Bits to thread starts and back - - -

const lay = (rule: Rule, layout: Layout, cols: number, rows: number, bits: number[]): Weave => {
  const across = layout === 'mirror' ? cols / 2 : cols;
  const half = bits.slice(0, across).map(Boolean);
  return {
    rule,
    layout,
    h: layout === 'mirror' ? [...half, ...half.toReversed()] : half,
    v: bits.slice(across, across + rows).map(Boolean),
  };
};

/**
 * How restless a pattern looks. Lower is calmer. Whole numbers only, so every
 * browser picks the same variant.
 *
 * Where neighbour lines start alternately, the stitches climb in steps and
 * build big nested diamonds. Where two equal neighbours down cross two equal
 * neighbours across, they break up into tiny squares and crosses. So the first
 * part counts those crossings. The second part counts long runs of equal
 * starts, which make bare bars. Both were chosen by ranking hundreds of random
 * patterns and looking at them, for both rules (tools/look-sheet.mjs).
 */
export const restlessness = ({ h, v }: Weave) => {
  const line = (starts: boolean[]) => {
    let pairs = 0;
    let bars = 0;
    let run = 1;
    for (let i = 1; i <= starts.length; i++) {
      if (i < starts.length && starts[i] === starts[i - 1]) {
        run++;
        pairs++;
      } else {
        if (run > 2) bars += (run - 2) ** 2;
        run = 1;
      }
    }
    return { pairs, bars };
  };
  const across = line(h);
  const down = line(v);
  return 16 * across.pairs * down.pairs + across.bars * v.length + down.bars * h.length;
};

/** Draws the pattern for two names. The same names always give the same pattern. */
export const weave = (
  first: string,
  second: string,
  layout: Layout = 'mirror',
  rule: Rule = 'running',
): Weave => {
  checkLength(first, second);
  if (layout === 'lettered') return { rule, layout, ...layLetters(first, second, rule) };
  const check = BigInt(hashNames(first, second, CHECK_BITS));
  const packed = packNames(first, second, check);
  const need = packed.toString(2).length + VARIANT_BITS;
  let step = 0;
  while (capacity(layout, grid(step).cols, grid(step).rows) < need) {
    step++;
    if (step > MAX_STEP) throw new Error('These names are too long to stitch.');
  }
  const { cols, rows } = grid(step);
  const room = capacity(layout, cols, rows);
  let best: Weave | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let variant = 0; variant < 2 ** VARIANT_BITS; variant++) {
    const block = [
      ...toBits(BigInt(variant), VARIANT_BITS),
      ...toBits(packed, room - VARIANT_BITS),
    ];
    const candidate = lay(rule, layout, cols, rows, mix(block, rule));
    const cost = restlessness(candidate);
    if (cost < bestCost) {
      best = candidate;
      bestCost = cost;
    }
  }
  return best as Weave;
};

export type Reading = { first: string; second: string; layout: Layout };

const same = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Reads the names from the thread starts, and the dots on a lettered print. Null when it is not one of ours. */
export const unweave = (h: boolean[], v: boolean[], rule: Rule, dots?: boolean[][]): Reading | null => {
  if (dots?.some((row) => row.includes(true))) {
    const lettered = readLetters(h, v, dots.map((row) => row.map((on) => (on ? 1 : -1))), rule);
    return lettered && { ...lettered, layout: 'lettered' };
  }
  const cols = h.length;
  const rows = v.length;
  const step = (cols - 24) / 4;
  if (!Number.isInteger(step) || step < 0 || step > MAX_STEP || grid(step).rows !== rows) return null;
  const mirrored = same(h, h.toReversed());
  for (const layout of mirrored ? MIXED : (['open'] as Layout[])) {
    const across = layout === 'mirror' ? cols / 2 : cols;
    const bits = unmix([...h.slice(0, across), ...v].map(Number), rule);
    const names = unpackNames(fromBits(bits.slice(VARIANT_BITS)));
    if (!names || names.seed >= 1n << BigInt(CHECK_BITS)) continue;
    if (names.seed !== BigInt(hashNames(names.first, names.second, CHECK_BITS))) continue;
    // Draw it again. A true reading gives back this very pattern.
    const again = weave(names.first, names.second, layout, rule);
    if (same(again.h, h) && same(again.v, v)) return { first: names.first, second: names.second, layout };
  }
  return null;
};

// - - - Stitches - - -

/** A stitch from one grid point to the next. `x`, `y` count cells. */
export type Stitch = { x: number; y: number; across: boolean };

/** Does the stitch that starts at this grid point show? */
export const hasStitch = ({ rule, h, v }: Pick<Weave, 'rule' | 'h' | 'v'>, x: number, y: number, across: boolean) => {
  if (rule === 'running') return across ? v[y] === (x % 2 === 0) : h[x] === (y % 2 === 0);
  return across ? h[x] === (y % 2 === 0) : v[y] === (x % 2 === 0);
};

/** Every stitch, including the closing edges on the right and at the bottom. */
export const stitches = (weave: Pick<Weave, 'rule' | 'h' | 'v'>): Stitch[] => {
  const { cols, rows } = cellsOf(weave);
  const out: Stitch[] = [];
  for (let y = 0; y <= rows; y++)
    for (let x = 0; x < cols; x++) if (hasStitch(weave, x, y, true)) out.push({ x, y, across: true });
  for (let y = 0; y < rows; y++)
    for (let x = 0; x <= cols; x++) if (hasStitch(weave, x, y, false)) out.push({ x, y, across: false });
  return out;
};

/**
 * The two cloths of a running-stitch pattern: crossing a stitch always changes
 * cloth. True cells take the tint. The smaller side is tinted, so the paper
 * leads. `hito` patterns have loose ends, so they have no two sides: null.
 */
export const cloth = (weave: Pick<Weave, 'rule' | 'h' | 'v'>): boolean[][] | null => {
  if (weave.rule !== 'running') return null;
  const { cols, rows } = cellsOf(weave);
  const out: boolean[][] = [];
  let count = 0;
  for (let y = 0; y < rows; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < cols; x++) {
      const from = x > 0 ? row[x - 1] : y > 0 ? out[y - 1][0] : false;
      const crossed = x > 0 ? hasStitch(weave, x, y, false) : y > 0 && hasStitch(weave, 0, y, true);
      row.push(from !== crossed);
      if (row[x]) count++;
    }
    out.push(row);
  }
  return count * 2 > cols * rows ? out.map((row) => row.map((c) => !c)) : out;
};

/** Reads the starts back from the drawn stitches alone. Null if they break the rule. */
export const startsFrom = (drawn: Stitch[], cols: number, rows: number, rule: Rule) => {
  const seen = new Set(drawn.map((s) => `${String(s.x)},${String(s.y)},${String(s.across)}`));
  const has = (x: number, y: number, across: boolean) => seen.has(`${String(x)},${String(y)},${String(across)}`);
  const running = rule === 'running';
  const h = Array.from({ length: running ? cols + 1 : cols }, (_, x) => has(x, 0, !running));
  const v = Array.from({ length: running ? rows + 1 : rows }, (_, y) => has(0, y, running));
  const again = stitches({ rule, h, v });
  if (again.length !== seen.size || !again.every((s) => has(s.x, s.y, s.across))) return null;
  return { h, v };
};
