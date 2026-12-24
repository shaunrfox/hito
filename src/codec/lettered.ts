// The lettered layout: Hito as it always was, plus dots.
//
// Each name shows once, one letter over one line of stitches, and the first
// Hito's rule sets how that line starts: vowels with a stitch, consonants with a
// gap (src/pattern.ts). Accented vowels count as vowels here. The names then repeat a few times, unlettered.
//
// Vowels and consonants cannot tell Sam & Tim from Sam & Tom, so their stitches
// are the same. The dots tell them apart: small seeds in the middle of some
// cells, which carry both names exactly, with a checksum.
import { isOn } from '../pattern.ts';
import { fromBits, mix, toBits, unmix } from './mix.ts';
import { hashNames, packNames, unpackNames } from './names.ts';

const CHECK_BITS = 16;
/** The dots carry a whole number of bytes, and at least this many. */
const STEP = 8;
const LEAST = 32;
/** Every bit is dotted this many times on average, or more, so a scratch does no harm. */
const COPIES = 1.5;

type Rule = 'hito' | 'running';

/** Letters as people see them: accents and joined emoji stay with their letter. */
const lettersOf = (name: string) => {
  const out: string[] = [];
  for (const c of name) {
    const last = out.length - 1;
    if (last >= 0 && (/^[\p{M}\u200d\u200c]/u.test(c) || out[last].endsWith('\u200d'))) out[last] += c;
    else out.push(c);
  }
  return out;
};
/** Hebrew and Arabic run from the right. */
const fromRight = (name: string) => /^[^\p{L}]*[\u0590-\u08ff]/u.test(name);

const cellCount = (across: number, down: number, rule: Rule) =>
  rule === 'running' ? (across - 1) * (down - 1) : across * down;
const enough = (cells: number, bits: number) => cells >= bits * COPIES;

/** How often a name of this length repeats, before the two are balanced. */
const usualRepeats = (letters: number) => (letters <= 2 ? 4 : letters <= 7 ? 3 : letters <= 14 ? 2 : 1);

const plan = (first: string, second: string, rule: Rule) => {
  const a = lettersOf(first);
  const b = lettersOf(second);
  const wide = Math.max(1, a.length);
  const tall = Math.max(1, b.length);
  let timesA = usualRepeats(wide);
  let timesB = usualRepeats(tall);
  const packed = packNames(first, second, BigInt(hashNames(first, second, CHECK_BITS)));
  const bits = Math.max(LEAST, Math.ceil(packed.toString(2).length / STEP) * STEP);
  // Repeat the shorter side more while the piece is a strip or has too few cells.
  for (;;) {
    const [x, y] = [wide * timesA, tall * timesB];
    if (Math.max(x, y) <= Math.min(x, y) * 1.7 && enough(cellCount(x, y, rule), bits)) break;
    if (x <= y) timesA++;
    else timesB++;
  }
  return { a, b, timesA, timesB, packed, bits };
};

/**
 * The first Hito's rule, plus vowels it did not know: É, Ö and Å start with a
 * stitch as E, O and A do, and so do Ø, Æ, Œ and the dotless ı.
 */
const startsOn = (letter: string) => isOn(letter) || /^[aeiou\u00f8\u00e6\u0153\u0131]/i.test(letter.normalize('NFD'));

const startsOf = (letters: string[], times: number, reverse: boolean) => {
  const one = letters.length === 0 ? [false] : letters.map(startsOn);
  const all = Array.from({ length: times }, () => one).flat();
  return reverse ? all.toReversed() : all;
};

/** For each cell in reading order: which bit it shows, and whether it shows it inverted. */
const cellBits = (cells: number, bits: number) => {
  let state = Math.imul(cells, 0x9e3779b1) ^ Math.imul(bits, 0x85ebca77);
  const next = () => {
    state = (state + 0x9e3779b9) | 0;
    let t = state ^ (state >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    return (t ^ (t >>> 15)) >>> 0;
  };
  // A fixed shuffle, so the copies of one bit lie far apart.
  const order = Array.from({ length: cells }, (_, i) => i);
  for (let i = cells - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.map((place) => ({ bit: place % bits, inverted: (next() & 1) === 1 }));
};

export const layLetters = (first: string, second: string, rule: Rule) => {
  const { a, b, timesA, timesB, packed, bits } = plan(first, second, rule);
  const h = startsOf(a, timesA, fromRight(first));
  const v = startsOf(b, timesB, false);
  const wide = rule === 'running' ? h.length - 1 : h.length;
  const cells = cellCount(h.length, v.length, rule);
  const data = mix(toBits(packed, bits), 'dots');
  const flat = cellBits(cells, bits).map(({ bit, inverted }) => (data[bit] === 1) !== inverted);
  const dots = Array.from({ length: cells / wide }, (_, y) => flat.slice(y * wide, (y + 1) * wide));
  return { h, v, dots };
};

const same = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Reads both names. `dots` holds one number per cell, above 0 for a dot. A photo
 * can pass how sure it is, from -1 to 1, and the copies of each bit are added up.
 * `maxWrong` is the share of dots that may disagree with the names found.
 */
export const readLetters = (h: boolean[], v: boolean[], dots: number[][], rule: Rule, maxWrong = 0) => {
  const flat = dots.flat();
  if (h.length === 0 || v.length === 0 || flat.length !== cellCount(h.length, v.length, rule)) return null;
  for (let bits = LEAST; enough(flat.length, bits); bits += STEP) {
    const sums = new Array<number>(bits).fill(0);
    cellBits(flat.length, bits).forEach(({ bit, inverted }, i) => {
      sums[bit] += inverted ? -flat[i] : flat[i];
    });
    const names = unpackNames(fromBits(unmix(sums.map((n) => (n > 0 ? 1 : 0)), 'dots')));
    if (!names || names.seed !== BigInt(hashNames(names.first, names.second, CHECK_BITS))) continue;
    // Draw it again. The stitches must match these names too.
    const again = layLetters(names.first, names.second, rule);
    if (!same(again.h, h) || !same(again.v, v)) continue;
    const wrong = again.dots.flat().filter((on, i) => on !== flat[i] > 0).length;
    if (wrong <= maxWrong * flat.length) return { first: names.first, second: names.second };
  }
  return null;
};

/** A letter beside the pattern, over line `at` counted from 0. `on`: its line starts with a stitch. */
export type Mark = { text: string; at: number; on: boolean; lines: number[] };

/** Hito shows capitals. Letters whose capital is more than one character stay as typed. */
const shown = (text: string) => {
  const big = text.toUpperCase();
  return Array.from(big).length === Array.from(text).length ? big : text;
};

/** Each name once, over its first lines. `lines` is every line the letter starts. */
export const letterMarks = (first: string, second: string, rule: Rule): { across: Mark[]; down: Mark[] } => {
  const { a, b, timesA, timesB } = plan(first, second, rule);
  const side = (letters: string[], times: number, reverse: boolean) => {
    const place = (i: number) => (reverse ? times * letters.length - 1 - i : i);
    const marks = letters.map((letter, i): Mark => ({
      text: shown(letter),
      at: place(i),
      on: startsOn(letter),
      lines: Array.from({ length: times }, (_, t) => place(t * letters.length + i)),
    }));
    return reverse ? marks.toReversed() : marks;
  };
  return { across: side(a, timesA, fromRight(first)), down: side(b, timesB, false) };
};
