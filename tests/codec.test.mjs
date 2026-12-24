import assert from 'node:assert/strict';
import { test } from 'node:test';

import { letterMarks, readLetters } from '../src/codec/lettered.ts';
import { packNames, tidyName, unpackNames } from '../src/codec/names.ts';
import { cellsOf, LAYOUTS, RULES, startsFrom, stitches, unweave, weave } from '../src/codec/weave.ts';
import { buildCells } from '../src/pattern.ts';

/** Draws the pattern, throws everything away but the stitches, and reads them. */
const readBack = (a, b, layout, rule) => {
  const w = weave(a, b, layout, rule);
  const { cols, rows } = cellsOf(w);
  const starts = startsFrom(stitches(w), cols, rows, rule);
  return { read: unweave(starts.h, starts.v, rule, w.dots), key: [...w.h, 2, ...w.v, 2, ...(w.dots ?? []).flat()].map(Number).join('') };
};

const PAIRS = [
  ['Sam', 'Tim'], ['Tim', 'Sam'], ['Sam', 'Tom'], ['sam', 'tim'], ['SAM', 'TIM'], ['A', 'B'], ['', ''], ['', 'A'], ['A', ''],
  ['Zoë', 'Zoe'], ['Zoe', 'Zoë'], ['Jo', 'Al'], ['Jean-Luc', 'Marie-Hélène'], ["D'Arcy", 'O’Neil'],
  ['José Ángel', 'María Guadalupe'], ['Łukasz', 'Żaneta'], ['Şule', 'İbrahim'], ['Straße', 'ẞ'],
  ['Дмитрий', 'Анастасія'], ['Αλέξανδρος', 'Ελένη'], ['محمد', 'فاطمة'], ['נועם', 'שירה'],
  ['陳', '李'], ['さくら', '大翔'], ['민준', '서연'], ['สมชาย', 'กนกวรรณ'], ['अर्जुन', 'प्रिया'], ['அருண்', 'கவிதா'],
  ['Nguyễn Thị', 'Trần'], ['😀', '👩‍❤️‍👩'], ['e\u0301', 'é'], ['a b', 'a  b'], [' a', 'a '], ['a', '\u0000'], ['\u0000\u0000', ''],
  ['𠮷', '吉'], ['\ud800', 'x'], ['ab', 'c'], ['a', 'bc'], ['III', 'lll'], ['McDonald', 'MacDonald'], ['DeShawn', 'Deshawn'],
  ['Christopher-James', 'Alexandra-Elizabeth'], ['Wolfeschlegelsteinhausenbergerdorff', 'Anne'],
];

for (const rule of RULES)
  for (const layout of LAYOUTS)
    test(`${rule}, ${layout}: every pair reads back and no two match`, () => {
      const seen = new Map();
      for (const [a, b] of PAIRS) {
        const { read, key } = readBack(a, b, layout, rule);
        assert.deepEqual(read && [read.first, read.second], [a, b]);
        assert.ok(!seen.has(key), `${a} + ${b} matches ${seen.get(key)}`);
        seen.set(key, `${a} + ${b}`);
      }
    });

test('packing is exact for random text and any seed', () => {
  let s = 1;
  const rand = (n) => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 8) % n;
  const pools = [[97, 26], [65, 58], [0x4e00, 20000], [0, 0xd7ff], [0x10000, 0xfffff], [0xc0, 0x100]];
  const word = () => {
    const [from, size] = pools[rand(pools.length)];
    return Array.from({ length: rand(12) }, () => String.fromCodePoint(from + rand(size))).join('');
  };
  for (let i = 0; i < 4000; i++) {
    const [a, b, seed] = [word(), word(), BigInt(rand(1 << 20))];
    assert.deepEqual(unpackNames(packNames(a, b, seed)), { first: a, second: b, seed });
  }
});

test('a damaged pattern is refused, not misread', () => {
  const w = weave('Olivia', 'Noah', 'open', 'running');
  for (let i = 0; i < w.h.length; i++) {
    const h = w.h.with(i, !w.h[i]);
    assert.equal(unweave(h, w.v, 'running'), null);
  }
});

test('the text field tidies spelling, not names', () => {
  assert.equal(tidyName('  Zoe\u0308   Ann '), 'Zoë Ann');
  // Pasted invisible characters go. The joiner that Persian and emoji need stays.
  assert.equal(tidyName('\ufeffA\u200bn\u00adn\u200e\u0007 \u2060 Lee\t'), 'Ann Lee');
  assert.equal(tidyName('علی\u200cرضا'), 'علی\u200cرضا');
  // A family name keeps its own kanji: U+FA19 and U+FA10, not U+795E and U+585A.
  assert.equal(tidyName('\ufa19\ufa10e\u0301'), '\ufa19\ufa10é');
});

test('a name too long to read back is refused, not drawn', () => {
  for (const layout of LAYOUTS)
    for (const pair of [['a'.repeat(400), 'Ann'], ['Ann', 'a'.repeat(400)]])
      assert.throws(() => weave(...pair, layout, 'hito'), /too long/);
  const long = 'Alexandra '.repeat(40).slice(0, 399);
  const w = weave(long, 'Ann', 'open', 'hito');
  assert.deepEqual(unweave(w.h, w.v, 'hito'), { first: long, second: 'Ann', layout: 'open' });
});

test('lettered: the corner is the first Hito, and names repeat a few times', () => {
  for (const [a, b] of [['Sam', 'Tim'], ['Olivia', 'Noah'], ['Christopher', 'Alexandra']]) {
    const w = weave(a, b, 'lettered', 'hito');
    const old = buildCells(a, b);
    const drawn = new Set(stitches(w).map((s) => [s.x, s.y, s.across].join()));
    for (const { row, col, top, left } of old) {
      assert.equal(drawn.has([col, row, true].join()), top);
      assert.equal(drawn.has([col, row, false].join()), left);
    }
    assert.ok(w.h.length <= 3 * a.length && w.v.length <= 3 * b.length, `${a} & ${b}`);
  }
});

test('lettered: one wrong dot in fifty still reads', () => {
  const w = weave('Olivia', 'Noah', 'lettered', 'hito');
  const seen = w.dots.map((row, y) => row.map((on, x) => ((y * row.length + x) % 50 === 7 ? !on : on) ? 1 : -1));
  assert.equal(readLetters(w.h, w.v, seen, 'hito'), null);
  assert.deepEqual(readLetters(w.h, w.v, seen, 'hito', 0.05), { first: 'Olivia', second: 'Noah' });
});

test('lettered: accented vowels start with a stitch, accented consonants do not', () => {
  const starts = (name) => letterMarks(name, 'Bo', 'hito').across.map((mark) => mark.on);
  assert.deepEqual(starts('José'), starts('Jose'));
  for (const letter of 'ÀéîõüÅǟệơƯøÆœı') assert.deepEqual(starts(letter), [true], letter);
  for (const letter of 'ÇñŠžłĐßŷ') assert.deepEqual(starts(letter), [false], letter);
  assert.deepEqual(starts('Zoe\u0308'), starts('Zoë'));
  // The names still differ: only the stitches match, not the dots.
  assert.notDeepEqual(weave('José', 'Bo', 'lettered', 'hito').dots, weave('Jose', 'Bo', 'lettered', 'hito').dots);
});
