// The lettered layout: the first name runs across the top, the second runs down
// the side, and each letter makes its own six threads. This is Hito's first
// idea, where you see the letters combine into the pattern, made reversible.
//
// The same letter always makes the same six threads. After each name comes a
// ten-thread knot. It says which alphabet the name uses and carries a checksum.
// A short name repeats, knot and all, until the piece is no longer a thin strip.
import { hashNames } from './names.ts';

export const LETTER = 6;
export const KNOT = 10;
const MAX_REPEAT = 12;

// Frozen once a print has sold: these tables are how old prints are read back.
// Most common letters first, because the calmest thread groups are handed out
// in order. Up to 57 letters each.
const SHARED = " -'’.";
const ALPHABETS = [
  `aeinrlostmhdcyukvbgjzfpwxqAMJSLCEDRKBTNGHVIPFOWZYXUQ${SHARED}`,
  `аинерлотсвмкдяйюгуьзыпбхчшіжфцєїщёэъґАМСВЕНДИОТКЛЮПЯГ${SHARED.slice(0, 4)}`,
  `αινρςοστελκημδγπυθχφβζωξψίάόέήώύϊΑΜΕΚΓΠΣΝΔΘΧΛΙΒΡΤΦΖ${SHARED}`,
  `اینرمدهبلسویتشفحعجكقطزخصغذضظءأإآةىئؤثکگپچژێۆڕ\u200cەھڵۇ${SHARED}`,
  `ירהלאןמנתבשםדעחגקסטזפוכצךףץ${SHARED}`,
  `ािनरेमसवतीलशकपयद्जहुंणषबगभूआअोधचइऋईॉखृझटौैउठडघथछफञएढऐ${SHARED.slice(0, 2)}`,
  `านรมศวิัพชกยณธลสุดทภตปีบเขจญฐ์ไอคงหฉูแ่ฤ้ะโำผฟซึฒฬใฝ${SHARED.slice(0, 2)}`,
  `いんかうしきりたなみさおゆこまあのとはるよえちくすれけめひやだじせてわもそふほらつがげごぎずぶびゃゅょ${SHARED.slice(0, 1)}`,
].map((text) => Array.from(text));
/** Arabic and Hebrew: across the top, the name runs from the right. */
const RIGHT_TO_LEFT = new Set([3, 4]);

const PAGE = 57; // 57, 58, 59: accented Latin, in two groups
const LONG = 60; // 60, 61, 62: any letter at all, in three to five groups

/** The 64 thread groups, calmest first: long runs of equal starts go last. */
const GROUPS = Array.from({ length: 64 }, (_, value) => {
  const bits = Array.from({ length: LETTER }, (_, i) => (value >> i) & 1);
  let cost = 0;
  let run = 1;
  for (let i = 1; i < LETTER; i++) {
    run = bits[i] === bits[i - 1] ? run + 1 : 1;
    if (run > 2) cost += run;
  }
  return { bits: bits.map(Boolean), order: cost * 64 + ((value * 37) % 64) };
})
  .sort((a, b) => a.order - b.order)
  .map((g) => g.bits);
const groupKey = (bits: boolean[]) => bits.map(Number).join('');
const GROUP_OF = new Map(GROUPS.map((bits, i) => [groupKey(bits), i]));

const digits = (value: number, count: number) =>
  Array.from({ length: count }, (_, i) => (value >> (6 * (count - 1 - i))) & 63);

/** The groups for one character. */
const codesFor = (alphabet: string[], character: string): number[] => {
  const at = alphabet.indexOf(character);
  if (at >= 0) return [at];
  const code = character.codePointAt(0) as number;
  if (code >= 0xc0 && code < 0x180) return [PAGE + ((code - 0xc0) >> 6), (code - 0xc0) & 63];
  if (code < 0x1000) return [LONG, ...digits(code, 2)];
  if (code < 0x41000) return [LONG + 1, ...digits(code - 0x1000, 3)];
  return [LONG + 2, ...digits(code, 4)];
};

type Axis = { alphabet: number; codes: number[][]; threads: number };

const spell = (name: string): Axis => {
  const letters = Array.from(name);
  let best: Axis | null = null;
  ALPHABETS.forEach((alphabet, index) => {
    const codes = letters.map((c) => codesFor(alphabet, c));
    const threads = codes.reduce((n, c) => n + c.length * LETTER, KNOT);
    if (!best || threads < best.threads) best = { alphabet: index, codes, threads };
  });
  return best as unknown as Axis;
};

const repeats = (threads: number, other: number) =>
  Math.min(MAX_REPEAT, Math.max(1, Math.round((other * 10) / (threads * 13))));

const knot = (alphabet: number, check: number) => {
  const value = (alphabet << 7) | check;
  // Flip every other thread, so a plain value is not a bare stripe.
  return Array.from({ length: KNOT }, (_, i) => (((value >> i) & 1) ^ (i & 1)) === 1);
};

const layAxis = ({ alphabet, codes }: Axis, check: number, times: number, flip: boolean) => {
  const one = [...codes.flat().flatMap((c) => GROUPS[c]), ...knot(alphabet, check)];
  const all = Array.from({ length: times }, () => one).flat();
  return flip ? all.toReversed() : all;
};

const plan = (first: string, second: string) => {
  const a = spell(first);
  const b = spell(second);
  return {
    a,
    b,
    timesA: repeats(a.threads, b.threads),
    timesB: repeats(b.threads, a.threads),
    flip: RIGHT_TO_LEFT.has(a.alphabet),
  };
};

/** Thread starts for the first name (`h`, across) and the second (`v`, down). */
export const letterStarts = (first: string, second: string) => {
  const { a, b, timesA, timesB, flip } = plan(first, second);
  const check = hashNames(first, second, 14);
  return {
    h: layAxis(a, check >> 7, timesA, flip),
    v: layAxis(b, check & 127, timesB, false),
  };
};

/** Every way one side could be read. The caller redraws to find the true one. */
const readAxis = (starts: boolean[]) => {
  const found: string[] = [];
  for (let times = 1; times <= MAX_REPEAT; times++) {
    const size = starts.length / times;
    if (!Number.isInteger(size) || size < KNOT || (size - KNOT) % LETTER !== 0) continue;
    if (!starts.every((s, i) => s === starts[i % size])) continue;
    const end = starts.slice(size - KNOT, size);
    const alphabet = end.reduce((n, s, i) => n | ((Number(s) ^ (i & 1)) << i), 0) >> 7;
    const codes: number[] = [];
    for (let i = 0; i < size - KNOT; i += LETTER)
      codes.push(GROUP_OF.get(groupKey(starts.slice(i, i + LETTER))) as number);
    let name = '';
    let good = true;
    for (let i = 0; i < codes.length && good; ) {
      const c = codes[i++];
      if (c < ALPHABETS[alphabet].length) {
        name += ALPHABETS[alphabet][c];
        continue;
      }
      const extra = c >= PAGE && c < LONG ? 1 : c >= LONG && c < LONG + 3 ? c - LONG + 2 : 0;
      if (extra === 0 || i + extra > codes.length) {
        good = false;
        break;
      }
      const value = codes.slice(i, i + extra).reduce((n, x) => n * 64 + x, 0);
      i += extra;
      const code = c < LONG ? 0xc0 + (c - PAGE) * 64 + value : value + (c === LONG + 1 ? 0x1000 : 0);
      if (code > 0x10ffff) good = false;
      else name += String.fromCodePoint(code);
    }
    if (good) found.push(name);
  }
  return found;
};

const same = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Reads both names from the thread starts. Null when it is not a lettered print. */
export const readLetters = (h: boolean[], v: boolean[]) => {
  const across = [...readAxis(h), ...readAxis(h.toReversed())];
  if (across.length === 0) return null;
  for (const second of readAxis(v))
    for (const first of across) {
      const again = letterStarts(first, second);
      if (same(again.h, h) && same(again.v, v)) return { first, second };
    }
  return null;
};

/** A letter beside the pattern. `at` counts starts from 0, to the letter's middle. */
export type Mark = { text: string; at: number };
/** Drawn beside each knot. */
export const KNOT_MARK = '·';

/** Where each letter goes: over (or beside) the threads it makes. */
export const letterMarks = (first: string, second: string): { across: Mark[]; down: Mark[] } => {
  const { a, b, timesA, timesB, flip } = plan(first, second);
  const side = (name: string, axis: Axis, times: number, reverse: boolean) => {
    const letters = Array.from(name);
    const marks: Mark[] = [];
    for (let t = 0; t < times; t++) {
      let start = t * axis.threads;
      let group: { text: string; from: number; to: number } | null = null;
      const close = () => {
        if (group) marks.push({ text: group.text, at: (group.from + group.to - 1) / 2 });
        group = null;
      };
      letters.forEach((letter, i) => {
        const size = axis.codes[i].length * LETTER;
        // An accent, vowel sign or joined emoji shares its letter's threads.
        const joins = group !== null && (/^[\p{M}\u200d\u200c]/u.test(letter) || (group as { text: string }).text.endsWith('\u200d'));
        if (joins && group) {
          group = { text: (group as { text: string }).text + letter, from: (group as { from: number }).from, to: start + size };
        } else {
          close();
          group = { text: letter, from: start, to: start + size };
        }
        start += size;
      });
      close();
      marks.push({ text: KNOT_MARK, at: start + (KNOT - 1) / 2 });
    }
    const last = times * axis.threads - 1;
    return reverse ? marks.map((m) => ({ ...m, at: last - m.at })).toReversed() : marks;
  };
  return { across: side(first, a, timesA, flip), down: side(second, b, timesB, false) };
};
