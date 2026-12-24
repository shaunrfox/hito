// Turns two names into one whole number and back, with nothing lost.
//
// Common letter sequences cost fewer bits, so most names need only a few
// stitches. Any text at all still works: letters the model has never seen are
// written out in full.
//
// The number is built like a mixed-base number (an "rANS" coder on BigInt), so
// it is exact. There is no floating point anywhere.
import model from './model.json' with { type: 'json' };

type Table = { total: number; esc: number; entry: Map<string, [number, number]>; list: [string, number, number][] };

const END = '\u0000';
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';

const makeTable = (esc: number, items: [string, number][]): Table => {
  const table: Table = { total: esc, esc, entry: new Map(), list: [] };
  for (const [symbol, freq] of items) {
    table.entry.set(symbol, [table.total, freq]);
    table.list.push([symbol, table.total, freq]);
    table.total += freq;
  }
  return table;
};

const unpack = (packed: Record<string, string>) => {
  const out = new Map<string, Table>();
  for (const [context, text] of Object.entries(packed)) {
    const c = Array.from(text);
    const items: [string, number][] = [];
    for (let i = 1; i < c.length; i += 2) items.push([c[i], DIGITS.indexOf(c[i + 1])]);
    out.set(context, makeTable(DIGITS.indexOf(c[0]), items));
  }
  return out;
};

const order0 = makeTable(
  1200,
  Array.from(model.order0).map((c, i) => [c, model.freq0[i]]),
);
const higher = [unpack(model.order3), unpack(model.order2), unpack(model.order1)];

const capitalOf = new Map<string, string>();
const smallOf = new Map<string, string>();
{
  const c = Array.from(model.capitals);
  for (let i = 0; i < c.length; i += 2) {
    capitalOf.set(c[i], c[i + 1]);
    smallOf.set(c[i + 1], c[i]);
  }
}

/** Tables to try for the next letter, longest memory first. */
const tablesFor = (history: string[]) => {
  const n = history.length;
  const contexts = [history.slice(n - 3).join(''), history.slice(n - 2).join(''), history[n - 1]];
  const found: Table[] = [];
  contexts.forEach((context, i) => {
    const table = higher[i].get(context);
    if (table) found.push(table);
  });
  found.push(order0);
  return found;
};

/** Chance out of 64 that the next letter is a capital. */
const capitalOdds = (previous: string, wasCapital: boolean, twoBack: boolean) => {
  if (previous === END || previous === ' ' || previous === '-') return 60;
  if (previous === "'" || previous === '’' || previous === '.') return 40;
  if (!wasCapital) return 1;
  return twoBack ? 58 : 4;
};

/** Where unseen letters live: Chinese characters, Korean, other everyday scripts, then all of Unicode. */
const RANGES: [from: number, size: number][] = [
  [0x4e00, 0x5200],
  [0xac00, 0x2ba4],
  [0, 0x3100],
  [0, 0x110000],
];
/** Odds out of 16 for each range, as [start, size]. */
const RANGE_ODDS: [number, number][] = [
  [0, 7],
  [7, 3],
  [10, 5],
  [15, 1],
];

/** One coding step: a slot of `freq` starting at `start`, out of `total`. */
type Step = [start: number, freq: number, total: number];

const stepsFor = (name: string): Step[] => {
  const steps: Step[] = [];
  const history = [END, END, END];
  let wasCapital = false;
  let twoBack = false;
  let lastRaw = -1;
  for (const typed of [...Array.from(name), null]) {
    const symbol = typed === null ? END : (smallOf.get(typed) ?? typed);
    // A real U+0000 in the text must not read as the end mark.
    const known = typed !== END;
    let done = false;
    for (const table of tablesFor(history)) {
      const hit = known ? table.entry.get(symbol) : undefined;
      if (hit) {
        steps.push([hit[0], hit[1], table.total]);
        done = true;
        break;
      }
      steps.push([0, table.esc, table.total]);
    }
    if (!done) {
      const code = symbol.codePointAt(0) as number;
      const near = lastRaw >= 0 && code >> 7 === lastRaw >> 7;
      const range = RANGES.findIndex(([from, size]) => code >= from && code < from + size);
      const inHan = lastRaw >= 0x4e00 && lastRaw < 0xa000;
      if (lastRaw >= 0 && !inHan) steps.push([near ? 1 : 0, near ? 3 : 1, 4]);
      if (near && !inHan) {
        steps.push([code & 127, 1, 128]);
      } else {
        steps.push([RANGE_ODDS[range][0], RANGE_ODDS[range][1], 16]);
        steps.push([code - RANGES[range][0], 1, RANGES[range][1]]);
      }
      lastRaw = code;
    }
    if (typed === null) break;
    if (capitalOf.has(symbol)) {
      const odds = capitalOdds(history[2], wasCapital, twoBack);
      const capital = typed !== symbol;
      steps.push(capital ? [0, odds, 64] : [odds, 64 - odds, 64]);
      twoBack = wasCapital;
      wasCapital = capital;
    } else {
      twoBack = false;
      wasCapital = false;
    }
    history.shift();
    history.push(symbol);
  }
  return steps;
};

/** Packs the names on top of `seed`. A pattern keeps its checksum in the seed. */
export const packNames = (first: string, second: string, seed: bigint): bigint => {
  const steps = [...stepsFor(first), ...stepsFor(second)];
  let x = seed;
  for (let i = steps.length - 1; i >= 0; i--) {
    const [start, freq, total] = steps[i];
    const f = BigInt(freq);
    x = (x / f) * BigInt(total) + (x % f) + BigInt(start);
  }
  return x;
};

/** Reads the names back, with the seed that was underneath. Null if it is not a name. */
export const unpackNames = (
  packed: bigint,
  maxLetters = TOO_LONG,
): { first: string; second: string; seed: bigint } | null => {
  let x = packed;
  const peek = (total: number) => Number(x % BigInt(total));
  const drop = ([start, freq, total]: Step) => {
    const t = BigInt(total);
    x = BigInt(freq) * (x / t) + (x % t) - BigInt(start);
  };
  const readName = (): string | null => {
    const history = [END, END, END];
    let wasCapital = false;
    let twoBack = false;
    let lastRaw = -1;
    let out = '';
    for (let count = 0; count < maxLetters; count++) {
      let symbol: string | null = null;
      let raw = false;
      for (const table of tablesFor(history)) {
        const at = peek(table.total);
        if (at < table.esc) {
          drop([0, table.esc, table.total]);
          continue;
        }
        const hit = table.list.find(([, start, freq]) => at < start + freq);
        if (!hit) return null;
        drop([hit[1], hit[2], table.total]);
        symbol = hit[0];
        break;
      }
      if (symbol === null) {
        raw = true;
        let near = false;
        const inHan = lastRaw >= 0x4e00 && lastRaw < 0xa000;
        if (lastRaw >= 0 && !inHan) {
          near = peek(4) >= 1;
          drop(near ? [1, 3, 4] : [0, 1, 4]);
        }
        let from = lastRaw & ~127;
        let size = 128;
        if (!near) {
          const at = peek(16);
          const range = RANGE_ODDS.findIndex(([start, odds]) => at < start + odds);
          drop([RANGE_ODDS[range][0], RANGE_ODDS[range][1], 16]);
          [from, size] = RANGES[range];
        }
        const low = peek(size);
        drop([low, 1, size]);
        const code = from + low;
        lastRaw = code;
        symbol = String.fromCodePoint(code);
      }
      if (symbol === END && !raw) return out;
      const capital = capitalOf.get(symbol);
      if (capital !== undefined) {
        const odds = capitalOdds(history[2], wasCapital, twoBack);
        const isCapital = peek(64) < odds;
        drop(isCapital ? [0, odds, 64] : [odds, 64 - odds, 64]);
        out += isCapital ? capital : symbol;
        twoBack = wasCapital;
        wasCapital = isCapital;
      } else {
        out += symbol;
        twoBack = false;
        wasCapital = false;
      }
      history.shift();
      history.push(symbol);
    }
    return null;
  };
  const first = readName();
  if (first === null) return null;
  const second = readName();
  if (second === null) return null;
  return { first, second, seed: x };
};

/** The checksum: a hash of both names, in order. */
export const hashNames = (first: string, second: string, bits: number): number => {
  let a = 0x9e3779b9;
  let b = 0x85ebca6b;
  for (const c of [...Array.from(first), null, ...Array.from(second)]) {
    const v = c === null ? 0x1fffff : (c.codePointAt(0) as number);
    a = Math.imul(a ^ v, 0x01000193);
    a ^= a >>> 15;
    b = Math.imul(b + v, 0xcc9e2d51 | 0);
    b ^= b >>> 13;
  }
  let h = Math.imul(a ^ (b >>> 7), 0x2c1b3c6d) ^ b;
  h ^= h >>> 16;
  return (h >>> 0) % 2 ** bits;
};

/** The longest name, in characters, that can be read back is one less than this. */
export const TOO_LONG = 400;

/** Throws rather than draw a pattern that could never be read. */
export const checkLength = (...names: string[]) => {
  if (names.some((name) => Array.from(name).length >= TOO_LONG))
    throw new Error('These names are too long to stitch.');
};

/** Characters nobody can see. Not U+200C and U+200D: Persian and emoji need them. */
const UNSEEN = /[\p{Cc}\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;
/** Kanji that NFC would swap for another shape. Some family names use them on purpose. */
const OWN_SHAPE = /([\uf900-\ufaff\u{2f800}-\u{2fa1f}])/u;

/**
 * What a buyer types, tidied: one Unicode spelling for each letter, nothing
 * invisible, no stray spaces. The code itself keeps any text exactly; this runs
 * at the text field.
 */
export const tidyName = (typed: string) =>
  typed
    .replace(/\s+/g, ' ')
    .replace(UNSEEN, '')
    .split(OWN_SHAPE)
    .map((part, i) => (i % 2 === 1 ? part : part.normalize('NFC')))
    .join('')
    .replace(/ +/g, ' ')
    .trim();
