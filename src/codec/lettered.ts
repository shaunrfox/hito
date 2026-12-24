// The lettered layout: names along the edges, one letter to one line of
// stitches, as in the first Hito.
//
// One line can only start on or off, so one letter over one line cannot say
// which letter it is. The name therefore runs along the edge several times, and
// each pass asks a new yes-or-no question about every letter. The first pass
// asks Hito's own question: is it a vowel? So the first corner of a print is
// exactly the first Hito's pattern for those names. The later passes tell the
// letters apart. The last pass is a check.
//
// After each pass comes one spare line. Those lines say which alphabet it is.
import { hashNames } from './names.ts';

const MAX_REPEAT = 12;
const MODE_BITS = 4;

// - - - Alphabets. Frozen once a print has sold: old prints are read with them. - - -

const SHARED = " -'’.";
type Mode = {
  bits: number;
  /** Letters that start with a stitch in the first pass, then those that do not. */
  on: string[];
  off: string[];
  /** Small letters and their capitals. Capitals are expected at the start of a word. */
  capitals: Map<string, string>;
  rightToLeft: boolean;
  /** Any letter by its Unicode number, from this many bits. */
  raw: boolean;
};

const pairUp = (small: string, big: string) => {
  const b = Array.from(big);
  return new Map(Array.from(small).map((c, i) => [c, b[i]]));
};
const mode = (
  bits: number,
  letters: string,
  vowels = '',
  capitals = new Map<string, string>(),
  rightToLeft = false,
): Mode => {
  const isVowel = new Set([...Array.from(vowels), ' ']);
  const all = Array.from(new Set(Array.from(SHARED + letters)));
  const on = all.filter((c) => isVowel.has(c));
  const off = all.filter((c) => !isVowel.has(c));
  const room = 2 ** (bits - 1);
  // When one side is full, its rarest letters (written last) go to the other.
  // Scripts without marked vowels simply fill both sides this way.
  while (off.length > room && on.length < room) on.push(off.pop() as string);
  while (on.length > room && off.length < room) off.push(on.pop() as string);
  if (on.length > room || off.length > room) throw new Error(`Alphabet too big: ${letters.slice(0, 9)}`);
  return { bits, on, off, capitals, rightToLeft, raw: false };
};
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i)).join('');

const AZ = 'abcdefghijklmnopqrstuvwxyz';
// Written out, not worked out by the browser, so it can never change.
const BIG_OF = pairUp(
  'àáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿāăąćĉċčďđēĕėęěĝğġģĥħĩīĭįĵķĺļľłńņňŋōŏőœŕŗřśŝşšţťŧũūŭůűųŵŷźżžșț',
  'ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞŸĀĂĄĆĈĊČĎĐĒĔĖĘĚĜĞĠĢĤĦĨĪĬĮĴĶĹĻĽŁŃŅŇŊŌŎŐŒŔŖŘŚŜŞŠŢŤŦŨŪŬŮŰŲŴŶŹŻŽȘȚ',
);
// Rarest last. The two lists match letter for letter.
const ACCENTS = 'áéíóúñçüöäåøæèêëàâîïôõãùûìòðþýćčđěłńňřśšşșțťůźżžăąęėěğįıőűāēģīķļņūœďľĺŕţġħċŏĩũĕĭŭŋĉĝĥĵŝŧŵŷŗōÿ'
  .replace(/(.)(?=.*\1)/gu, '')
  .replace('ı', '');
const ACCENTS_BIG = Array.from(ACCENTS, (c) => BIG_OF.get(c) as string).join('');
const ACCENT_VOWELS = 'àáâãäåæèéêëìíîïòóôõöøùúûüāăąēĕėęěĩīĭįōŏőœũūŭůűų';
const VIETNAMESE = 'ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ';
const VIETNAMESE_BIG = 'ĂÂĐÊÔƠƯÁÀẢÃẠẮẰẲẴẶẤẦẨẪẬÉÈẺẼẸẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌỐỒỔỖỘỚỜỞỠỢÚÙỦŨỤỨỪỬỮỰÝỲỶỸỴ';
const VOWELS = 'aeiou';
const CYRILLIC = 'абвгдежзийклмнопрстуфхцчшщъыьэюяёіїєґ';
const CYRILLIC_BIG = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯЁІЇЄҐ';
const GREEK = 'αβγδεζηθικλμνξοπρςστυφχψωάέήίόύώϊϋΐ';
const GREEK_SMALL = 'αβγδεζηθικλμνξοπρστυφχψωάέήίόύώ';
const GREEK_BIG = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΆΈΉΊΌΎΏ';

const MODES: Mode[] = [
  mode(6, AZ, VOWELS, pairUp(AZ, AZ.toUpperCase())),
  mode(6, CYRILLIC, 'аеёиоуыэюяіїє', pairUp(CYRILLIC, CYRILLIC_BIG)),
  mode(6, GREEK, 'αεηιουωάέήίόύώϊϋΐ', pairUp(GREEK_SMALL, GREEK_BIG)),
  mode(6, `ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىيپچژکگیێۆڕەھڵۇ\u200cٔ`, '', undefined, true),
  mode(6, range(0x5d0, 0x5ea), '', undefined, true),
  mode(7, AZ + ACCENTS, VOWELS + ACCENT_VOWELS, pairUp(AZ + ACCENTS, AZ.toUpperCase() + ACCENTS_BIG)),
  mode(7, AZ + VIETNAMESE, VOWELS + VIETNAMESE.replace(/[đýỳỷỹỵ]/gu, ''), pairUp(AZ + VIETNAMESE, AZ.toUpperCase() + VIETNAMESE_BIG)),
  mode(7, range(0x900, 0x963) + '\u200c\u200d'),
  mode(7, range(0xe01, 0xe3a) + range(0xe40, 0xe4e)),
  mode(8, range(0x3041, 0x3096) + range(0x30a1, 0x30fc) + '々'),
  // The same Latin letters with every capital spelled out: McDonald, DeShawn.
  mode(
    8,
    AZ + AZ.toUpperCase() + 'ßıİ&' + ACCENTS + ACCENTS_BIG,
    VOWELS + VOWELS.toUpperCase() + ACCENT_VOWELS + Array.from(ACCENT_VOWELS).map((c) => pairUp(ACCENTS, ACCENTS_BIG).get(c)).join('') + 'ıİ',
  ),
  { bits: 16, on: [], off: [], capitals: new Map(), rightToLeft: false, raw: true },
  { bits: 21, on: [], off: [], capitals: new Map(), rightToLeft: false, raw: true },
];

/** Shuffles the later questions, so common neighbours do not answer alike. */
const scramble = (value: number, bits: number) => (value * 37 + 11) % 2 ** bits;

const CODES = MODES.map(({ bits, on, off }) => {
  const out = new Map<string, number>();
  on.forEach((c, i) => out.set(c, scramble(i, bits - 1) * 2 + 1));
  off.forEach((c, i) => out.set(c, scramble(i, bits - 1) * 2));
  return out;
});
const LETTERS = CODES.map((codes) => new Map([...codes].map(([c, n]) => [n, c])));
const SMALL = MODES.map((m) => new Map([...m.capitals].map(([small, big]) => [big, small])));
const RAW_STEP = 40503; // odd, so it can be undone
const rawBack = (bits: number) => {
  let inverse = 1n;
  const size = 1n << BigInt(bits);
  for (let i = 0; i < 6; i++) inverse = (inverse * (2n - BigInt(RAW_STEP) * inverse)) % size;
  return (inverse + size) % size;
};

const startsWord = (previous: string | undefined) => previous === undefined || SHARED.includes(previous);

/** One number per letter, or null when this alphabet cannot spell the name exactly. */
const spellIn = (index: number, letters: string[]): number[] | null => {
  const m = MODES[index];
  const out: number[] = [];
  for (const [i, letter] of letters.entries()) {
    if (m.raw) {
      const code = letter.codePointAt(0) as number;
      if (code >= 2 ** m.bits) return null;
      out.push(Number((BigInt(code) * BigInt(RAW_STEP)) % (1n << BigInt(m.bits))));
      continue;
    }
    let small = letter;
    if (m.capitals.size > 0) {
      const big = SMALL[index].get(letter);
      const wantsBig = startsWord(letters[i - 1]);
      if (big !== undefined && !wantsBig) return null;
      if (big === undefined && wantsBig && m.capitals.has(letter)) return null;
      small = big ?? letter;
    }
    const code = CODES[index].get(small);
    if (code === undefined) return null;
    out.push(code);
  }
  return out;
};

const readIn = (index: number, codes: number[]): string | null => {
  const m = MODES[index];
  const letters: string[] = [];
  for (const code of codes) {
    if (m.raw) {
      const n = Number((BigInt(code) * rawBack(m.bits)) % (1n << BigInt(m.bits)));
      if (n > 0x10ffff) return null;
      letters.push(String.fromCodePoint(n));
      continue;
    }
    const small = LETTERS[index].get(code);
    if (small === undefined) return null;
    letters.push(startsWord(letters.at(-1)) ? (m.capitals.get(small) ?? small) : small);
  }
  return letters.join('');
};

// - - - Laying the lines - - -

type Side = { letters: string[]; mode: number; codes: number[]; passes: number; size: number };

const spell = (name: string): Side => {
  const letters = Array.from(name);
  for (let index = 0; index < MODES.length; index++) {
    const codes = spellIn(index, letters);
    if (!codes) continue;
    const passes = MODES[index].bits + 1;
    return { letters, mode: index, codes, passes, size: passes * (letters.length + 1) };
  }
  throw new Error('unreachable: the last alphabet holds every letter');
};

/** Checking bits for one side: one per letter in the last pass, and the spare dots. */
const checkBits = (first: string, second: string, side: string, count: number) => {
  const out: boolean[] = [];
  for (let block = 0; out.length < count; block++) {
    const word = hashNames(`${side}${String(block)}${first}`, second, 32);
    for (let i = 0; i < 32 && out.length < count; i++) out.push(((word >>> i) & 1) === 1);
  }
  return out;
};

const lay = (side: Side, check: boolean[], times: number, flip: boolean) => {
  const { letters, codes, passes } = side;
  const one: boolean[] = [];
  for (let pass = 0; pass < passes; pass++) {
    const last = pass === passes - 1;
    letters.forEach((_, i) => one.push(last ? check[i] : ((codes[i] >> pass) & 1) === 1));
    const dot = letters.length + pass - MODE_BITS;
    one.push(pass < MODE_BITS ? ((side.mode >> pass) & 1) !== (pass & 1) : check[dot]);
  }
  const all = Array.from({ length: times }, () => one).flat();
  return flip ? all.toReversed() : all;
};

const timesFor = (size: number, other: number) =>
  Math.min(MAX_REPEAT, Math.max(1, Math.round((other * 10) / (size * 13))));

const plan = (first: string, second: string) => {
  const a = spell(first);
  const b = spell(second);
  return { a, b, timesA: timesFor(a.size, b.size), timesB: timesFor(b.size, a.size), flip: MODES[a.mode].rightToLeft };
};

/** Line starts for the first name (`h`, across) and the second (`v`, down). */
export const letterStarts = (first: string, second: string) => {
  const { a, b, timesA, timesB, flip } = plan(first, second);
  return {
    h: lay(a, checkBits(first, second, '>', a.letters.length + a.passes), timesA, flip),
    v: lay(b, checkBits(first, second, 'v', b.letters.length + b.passes), timesB, false),
  };
};

const same = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Every way one side could be read. The caller redraws to find the true one. */
const readSide = (starts: boolean[]) => {
  const found: string[] = [];
  for (let times = 1; times <= MAX_REPEAT; times++) {
    const size = starts.length / times;
    if (!Number.isInteger(size)) continue;
    if (!starts.every((s, i) => s === starts[i % size])) continue;
    MODES.forEach((m, index) => {
      const width = size / (m.bits + 1);
      if (!Number.isInteger(width) || width < 1) return;
      for (let pass = 0; pass < MODE_BITS; pass++) {
        const dot = starts[pass * width + width - 1];
        if (dot !== (((index >> pass) & 1) !== (pass & 1))) return;
      }
      const codes = Array.from({ length: width - 1 }, (_, i) => {
        let code = 0;
        for (let pass = 0; pass < m.bits; pass++) if (starts[pass * width + i]) code += 2 ** pass;
        return code;
      });
      const name = readIn(index, codes);
      if (name !== null) found.push(name);
    });
  }
  return found;
};

/** Reads both names from the line starts. Null when it is not a lettered print. */
export const readLetters = (h: boolean[], v: boolean[]) => {
  const across = [...readSide(h), ...readSide(h.toReversed())];
  if (across.length === 0) return null;
  for (const second of readSide(v))
    for (const first of across) {
      const again = letterStarts(first, second);
      if (same(again.h, h) && same(again.v, v)) return { first, second };
    }
  return null;
};

// - - - The letters beside the pattern - - -

/**
 * A letter beside the pattern. Each name shows once, over the lines of its first
 * pass, where the letters follow the first Hito's rule. The later passes and
 * the dots have lines but no lettering.
 *
 * It sits over line `at`, counted from 0. An accent typed as its own character
 * shares its letter's place, so `at` can fall between two lines, and `from` to
 * `to` are the lines it covers. `on` is the start of the first of those lines.
 * `lines` is every line the letter sets, over all the passes, nearest first.
 */
export type Mark = { text: string; at: number; from: number; to: number; on: boolean; lines: number[] };

/** Hito shows capitals. Letters whose capital is more than one character stay as typed. */
const shown = (text: string) => {
  const big = text.toUpperCase();
  return Array.from(big).length === Array.from(text).length ? big : text;
};

export const letterMarks = (first: string, second: string): { across: Mark[]; down: Mark[] } => {
  const { a, b, timesA, timesB, flip } = plan(first, second);
  const starts = letterStarts(first, second);
  const marksFor = ({ letters, passes, size }: Side, times: number, line: boolean[], reverse: boolean) => {
    // Accents and joined emoji stay with the letter before them.
    const groups: { text: string; from: number; to: number }[] = [];
    letters.forEach((letter, i) => {
      const before = groups.at(-1);
      if (before && (/^[\p{M}\u200d\u200c]/u.test(letter) || before.text.endsWith('\u200d'))) {
        before.text += letter;
        before.to = i;
      } else groups.push({ text: letter, from: i, to: i });
    });
    // A right-to-left name starts from the far end.
    const place = (index: number) => (reverse ? times * size - 1 - index : index);
    const marks = groups.map((g): Mark => {
      const ends = [place(g.from), place(g.to)].sort((x, y) => x - y);
      const lines: number[] = [];
      for (let run = 0; run < times * passes; run++)
        for (let i = g.from; i <= g.to; i++) lines.push(place(run * (letters.length + 1) + i));
      return { text: shown(g.text), at: (ends[0] + ends[1]) / 2, from: ends[0], to: ends[1], on: line[place(g.from)], lines };
    });
    return reverse ? marks.toReversed() : marks;
  };
  return { across: marksFor(a, timesA, starts.h, flip), down: marksFor(b, timesB, starts.v, false) };
};
