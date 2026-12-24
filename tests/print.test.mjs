import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { letterMarks } from '../src/codec/lettered.ts';
import { LAYOUTS, RULES, startsFrom, unweave } from '../src/codec/weave.ts';
import { STYLES } from '../src/look/look.ts';
import { makeArt, MIN_CELL_MM, sizeReport, sizesFor } from '../src/print/art.ts';
import { tagJpeg, tagPng } from '../src/print/color.ts';
import { toPdf } from '../src/print/pdf.ts';
import { LAB_SIZES, labSizes, turned } from '../src/print/sizes.ts';
import { letter, rasterize, readPrint } from '../tools/print-file.mjs';

const make = async (first, second, options = {}) =>
  makeArt({ first, second, ...options, names: await letter(first, second, { layout: options.layout ?? 'mirror', rule: options.rule }) });
const text = (bytes) => Buffer.from(bytes).toString('latin1');
const box = (pdf, name) => new RegExp(`/${name} \\[([^\\]]+)\\]`).exec(pdf)[1].split(' ').map(Number);

/** Names from line ends in inches. Selvedge stubs past the last thread are skipped. */
const readLines = (lines, middles, { pattern: { x, y, cell, cols, rows, rule } }) => {
  const seen = [];
  for (const [x0, y0, x1, y1] of lines) {
    const mx = ((x0 + x1) / 2 - x) / cell;
    const my = ((y0 + y1) / 2 - y) / cell;
    if (mx < -0.1 || my < -0.1 || mx > cols + 0.1 || my > rows + 0.1) continue;
    const across = Math.abs(x1 - x0) > Math.abs(y1 - y0);
    seen.push({ x: Math.round(across ? mx - 0.5 : mx), y: Math.round(across ? my : my - 0.5), across });
  }
  const dots = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
  for (const [mx, my] of middles) dots[Math.floor((my - y) / cell)][Math.floor((mx - x) / cell)] = true;
  const starts = startsFrom(seen, cols, rows, rule);
  return starts && unweave(starts.h, starts.v, rule, dots);
};
const pdfLines = (pdf, { bleed }) =>
  Array.from(pdf.matchAll(/([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l(?=\n(?:S|[\d.-]+ [\d.-]+ m))/g), (m) =>
    m.slice(1).map((n) => Number(n) / 72),
  );
/** Dot middles in inches. A dot starts at its right end and the first curve ends at its foot. */
const svgDots = (svg) =>
  Array.from((/class="dots"[^>]* d="([^"]+)"/.exec(svg)?.[1] ?? '').matchAll(/M(\S+) ([^C]+)C\S+ \S+ \S+ \S+ ([^ ]+)/g), (m) => [Number(m[3]), Number(m[2])]);
const pdfDots = (pdf, { bleed, drawn }) => {
  const count = (drawn.layers.find((l) => l.part === 'dots')?.steps ?? []).filter(([type]) => type === 'M').length;
  const found = pdf.matchAll(/([\d.-]+) ([\d.-]+) m\n[\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ ([\d.-]+) [\d.-]+ c/g);
  return Array.from(found, (m) => [Number(m[3]) / 72, Number(m[2]) / 72]).slice(0, count);
};
const svgLines = (svg) =>
  Array.from(/class="stitches"[^>]* d="([^"]+)"/.exec(svg)[1].matchAll(/M(\S+) ([^L]+)L(\S+) ([^M]+)/g), (m) =>
    m.slice(1).map(Number),
  );

test('pages are exactly the trim size, and bleed adds an eighth all round', async () => {
  for (const size of LAB_SIZES) {
    const { width, height } = labSizes[size];
    const plain = text(toPdf(await make('Olivia', 'Noah', { size })));
    for (const name of ['MediaBox', 'TrimBox', 'BleedBox'])
      assert.deepEqual(box(plain, name), [0, 0, width * 72, height * 72]);
    const bled = await make('Olivia', 'Noah', { size, bleed: true });
    const pdf = text(toPdf(bled));
    assert.deepEqual(box(pdf, 'MediaBox'), [0, 0, width * 72 + 18, height * 72 + 18]);
    assert.deepEqual(box(pdf, 'BleedBox'), box(pdf, 'MediaBox'));
    assert.deepEqual(box(pdf, 'TrimBox'), [9, 9, width * 72 + 9, height * 72 + 9]);
    assert.match(bled.svg, new RegExp(`width="${width + 0.25}in" height="${height + 0.25}in"`));
  }
});

test('the PDF index points at every object', async () => {
  const pdf = text(toPdf(await make('Olivia', 'Noah')));
  const table = pdf.slice(Number(/startxref\n(\d+)/.exec(pdf)[1]));
  assert.ok(table.startsWith('xref'));
  [...table.matchAll(/(\d{10}) 00000 n/g)].forEach((m, i) =>
    assert.ok(pdf.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)),
  );
});

test('the stitches in the SVG and the PDF read back to the names', async () => {
  for (const rule of RULES)
    for (const layout of LAYOUTS)
      for (const [a, b] of [['Olivia', 'Noah'], ['محمد', 'Zoë'], ['', '']]) {
        const art = await make(a, b, { rule, layout, bleed: true });
        const want = { first: a, second: b, layout };
        assert.deepEqual(readLines(svgLines(art.svg), svgDots(art.svg), art), want, `svg ${rule} ${layout} ${a}`);
        assert.deepEqual(readLines(pdfLines(text(toPdf(art)), art), pdfDots(text(toPdf(art)), art), art), want, `pdf ${rule} ${layout} ${a}`);
      }
});

test('every style reads back from the SVG and the PDF, and looks different', async () => {
  const seen = new Set();
  for (const { key } of STYLES)
    for (const [a, b] of [['Sam', 'Tim'], ['Sam', 'Tom'], ['محمد', 'Zoë'], ['Christopher', 'Ana']]) {
      const art = await make(a, b, { rule: 'hito', layout: 'lettered', style: key });
      const want = { first: a, second: b, layout: 'lettered' };
      assert.deepEqual(readLines(svgLines(art.svg), svgDots(art.svg), art), want, `svg ${key} ${a}`);
      const pdf = text(toPdf(art));
      assert.deepEqual(readLines(pdfLines(pdf, art), pdfDots(pdf, art), art), want, `pdf ${key} ${a}`);
      seen.add(art.svg);
    }
  assert.equal(seen.size, STYLES.length * 4);
});

const poppler = spawnSync('pdftoppm', ['-v']).error ? 'pdftoppm is not installed' : false;
test('the finished picture reads back from its pixels, at the exact size', { skip: poppler }, async () => {
  for (const rule of RULES)
    for (const layout of LAYOUTS)
      for (const tint of [true, false]) {
        const art = await make('Christopher', 'Ana', { rule, layout, size: '11x14', look: { tint } });
        const ppm = rasterize(toPdf(art), art, 100, 'ppm');
        assert.match(ppm.subarray(0, 20).toString('latin1'), new RegExp(`^P6\\s${art.width * 100} ${art.height * 100}\\s`));
        const read = readPrint(ppm, art);
        assert.deepEqual([read?.first, read?.second], ['Christopher', 'Ana'], `${rule} ${layout} ${tint}`);
      }
});

test('names in many scripts become outlines that stay on the paper', async () => {
  const pairs = {
    Latin: ['Zoë', 'Nguyễn'], Cyrillic: ['Дмитрий', 'Анна'], Greek: ['Ελένη', 'Νίκος'], Arabic: ['محمد', 'فاطمة'],
    Hebrew: ['נועם', 'שירה'], Hindi: ['अर्जुन', 'प्रिया'], Tamil: ['அருண்', 'கவிதா'], Thai: ['สมชาย', 'กิตติ์'],
    Chinese: ['陳', '李'], Japanese: ['さくら', '大翔'], Korean: ['민준', '서연'], Emoji: ['😀', '👩‍❤️‍👩'],
  };
  for (const [script, [a, b]] of Object.entries(pairs))
    for (const layout of ['mirror', 'lettered']) {
      const art = await make(a, b, { size: '11x14', layout });
      assert.deepEqual(art.missing, [], script);
      assert.ok(art.drawn.names.length > 20, script);
      const { width, height, pattern } = art;
      for (const [, ...n] of art.drawn.names)
        for (let i = 0; i < n.length; i += 2) {
          assert.ok(n[i] > 0.2 && n[i] < width - 0.2 && n[i + 1] > 0.2 && n[i + 1] < height - 0.2, `${script} ${layout}`);
          const { box: b2 } = pattern;
          const inside = n[i] > b2.x && n[i] < b2.x + b2.width && n[i + 1] > b2.y && n[i + 1] < b2.y + b2.height;
          assert.ok(!inside, `${script} ${layout}: a letter touches the cloth`);
        }
    }
});

test('Arabic letters join, and Arabic and Hebrew read from the right', async () => {
  const start = (line) => Math.min(...line.steps.filter((s) => s[0] !== 'Z').map((s) => s[1]));
  const one = async (a, b = '') => (await letter(a, b, { layout: 'mirror' })).one;
  // Joined letters have other shapes, so other widths, than the same letters apart.
  const apart = (await Promise.all([...'محمد'].map((c) => one(c)))).reduce((sum, l) => sum + l.width, 0);
  assert.ok(Math.abs((await one('محمد')).width - apart) > 0.1);
  // The first letter of the Hebrew name is drawn last from the left: its outline
  // sits at the right end, and the same letter alone has the same shape there.
  for (const [word, first] of [['שלום', 'ש'], ['נועם', 'נ']]) {
    const [whole, alone] = [await one(word), await one(first)];
    const shift = whole.width - alone.width;
    const tail = whole.steps.slice(-alone.steps.length);
    assert.ok(Math.abs(tail[0][1] - alone.steps[0][1] - shift) < 0.02, word);
  }
  // With a right-to-left first name, the first name stands on the right.
  const pair = await one('שלום', 'Anna');
  const anna = await one('Anna');
  assert.ok(Math.abs(start(pair) - start(anna)) < 1e-6);
});

test('a letter no font has is named, and never printed', async () => {
  for (const [a, layout] of [['\u{13000}', 'mirror'], ['A\u{13000}', 'lettered'], ['\ue000', 'mirror'], ['\u0001x', 'open']]) {
    const art = await make(a, 'Bo', { layout, size: '11x14' });
    assert.equal(art.missing.length, 1);
    assert.match(art.problems.join(), /No font/);
    assert.throws(() => toPdf(art), /No font/);
  }
});

test('lettered prints centre each letter on its own line, and turn the paper', async () => {
  for (const rule of RULES) {
    const art = await make('Olivia', 'Noah', { layout: 'lettered', rule });
    const { x, y, cell, box: cloth } = art.pattern;
    const { across, down } = letterMarks('Olivia', 'Noah', rule);
    assert.equal(art.names.length, across.length + down.length);
    assert.equal(art.svg.match(/class="names"/g).length, 1, 'every letter is one colour');
    // In `hito` a line is a strip, so its middle is half a cell on.
    const shift = rule === 'hito' ? 0.5 : 0;
    [...across, ...down].forEach((mark, i) => {
      const placed = art.names[i];
      assert.equal(placed.text, mark.text);
      if (i < across.length) {
        assert.ok(Math.abs(placed.x + (placed.width * placed.em) / 2 - (x + (mark.at + shift) * cell)) < 1e-9);
        assert.ok(Math.abs(placed.y - (cloth.y - 0.7 * cell)) < 0.05 * cell);
      } else {
        const middle = y + (mark.at + shift) * cell;
        assert.ok(Math.abs(placed.y - 0.33 * placed.em - middle) < 0.15 * cell);
      }
    });
    assert.equal(art.orientation, cloth.width > cloth.height ? 'landscape' : 'portrait');
  }
  assert.throws(() => makeArt({ first: 'a', second: 'b', layout: 'open', names: { edges: { across: [], down: [] }, missing: [] } }), /another layout/);
});

test('long names ask for bigger paper', () => {
  const short = { first: 'Jo', second: 'Al' };
  const long = { first: 'Alexandria-Magdalena Featherstonehaugh', second: 'Bartholomew-Christopher Cholmondeley' };
  assert.deepEqual(sizesFor(short), LAB_SIZES);
  assert.ok(sizesFor(long).length < LAB_SIZES.length);
  assert.ok(sizeReport(long)[0].cellMm < MIN_CELL_MM);
  const [small, , large] = sizeReport({ ...short, layout: 'lettered' });
  assert.ok(large.cellMm > small.cellMm && large.letterPt > small.letterPt);
  const art = makeArt({ ...long, size: '5x7', names: false });
  assert.match(art.problems.join(), /too small at 5x7/);
});

test('pictures carry an sRGB profile and their dots per inch', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTjSDwAAAABJRU5ErkJggg==', 'base64');
  const tagged = Buffer.from(await tagPng(png, 300));
  assert.ok(tagged.includes('iCCP') && tagged.indexOf('iCCP') < tagged.indexOf('IDAT'));
  assert.equal(tagged.readUInt32BE(tagged.indexOf('pHYs') + 4), 11811);
  assert.deepEqual(Buffer.from(await tagPng(tagged, 300)), tagged, 'tagging twice changes nothing');
  const jpeg = tagJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xda, 0, 2, 0xff, 0xd9]), 300);
  assert.ok(Buffer.from(jpeg).includes('ICC_PROFILE'));
});

test('preview paper turns to its orientation', () => {
  assert.deepEqual(turned({ width: 5, height: 7 }, 'landscape'), { width: 7, height: 5 });
  assert.deepEqual(turned({ width: 7, height: 5 }, 'portrait'), { width: 5, height: 7 });
});
