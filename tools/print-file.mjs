#!/usr/bin/env node
// Makes the files a print lab needs, from two names:
//   node tools/print-file.mjs Olivia Noah --size 8x10 --out prints
// Writes a 300 dpi PNG, the one to send, and a PDF. Reads the names back from
// the PNG's pixels before it says the print is ready. Needs `pdftoppm` (poppler).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { tidyName } from '../src/codec/names.ts';
import { LAYOUTS, startsFrom, unweave } from '../src/codec/weave.ts';
import { COLOURWAYS, STYLES } from '../src/look/look.ts';
import { makeArt } from '../src/print/art.ts';
import { tagJpeg, tagPng } from '../src/print/color.ts';
import { makeLetterer } from '../src/print/lettering.ts';
import { toPdf } from '../src/print/pdf.ts';
import { LAB_SIZES } from '../src/print/sizes.ts';

const require = createRequire(import.meta.url);

/** Font files from node_modules. */
export const readFont = (path) => {
  const [family, ...rest] = path.split('/');
  const root = dirname(require.resolve(`@fontsource-variable/${family}/package.json`));
  return readFile(join(root, ...rest));
};

export const letter = makeLetterer(readFont);

/** Draws a PDF as pixels. `format` is png, jpeg or ppm. */
export const rasterize = (pdf, art, dpi, format) => {
  const dir = mkdtempSync(join(tmpdir(), 'hito-'));
  try {
    writeFileSync(join(dir, 'in.pdf'), pdf);
    const px = (inches) => String(Math.round((inches + 2 * art.bleed) * dpi));
    execFileSync('pdftoppm', [
      '-singlefile', '-r', String(dpi), '-scale-to-x', px(art.width), '-scale-to-y', px(art.height),
      ...(format === 'png' ? ['-png'] : format === 'jpeg' ? ['-jpeg', '-jpegopt', 'quality=95'] : []),
      join(dir, 'in.pdf'), join(dir, 'out'),
    ]);
    return readFileSync(join(dir, `out.${format === 'jpeg' ? 'jpg' : format}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Reads the names from the pixels of a finished print. Null if they do not come back. */
export const readPrint = (ppm, art) => {
  const [head, w, h] = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 40).toString('latin1'));
  const data = ppm.subarray(head.length);
  const { pattern, bleed, colours } = art;
  const { cell, cols, rows, rule } = pattern;
  const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  // Dots and stitches are told from everything they can lie on.
  const under = art.drawn.layers.filter((layer) => ['ground', 'cloth', 'petals'].includes(layer.part));
  const inks = [colours.thread, colours.paper, ...under.map((layer) => layer.colour)].map(rgb);
  const scale = Number(w) / (art.width + 2 * bleed);
  const near = (cx, cy, ink, others) => {
    const x = Math.floor((bleed + pattern.x + cx * cell) * scale);
    const y = Math.min(Number(h) - 1, Math.floor((bleed + pattern.y + cy * cell) * scale));
    const i = (y * Number(w) + x) * 3;
    const far = (of) => of.reduce((sum, v, k) => sum + (v - data[i + k]) ** 2, 0);
    return others.every((other) => far(ink) < far(other));
  };
  const isThread = (cx, cy) => near(cx, cy, inks[0], inks.slice(1));
  const dots = Array.from({ length: rows }, (_, y) =>
    Array.from({ length: cols }, (_, x) => near(x + 0.5, y + 0.5, rgb(art.drawn.dotColour), inks.slice(1))),
  );
  const seen = [];
  for (let y = 0; y <= rows; y++)
    for (let x = 0; x <= cols; x++) {
      if (x < cols && isThread(x + 0.5, y)) seen.push({ x, y, across: true });
      if (y < rows && isThread(x, y + 0.5)) seen.push({ x, y, across: false });
    }
  const starts = startsFrom(seen, cols, rows, rule);
  return starts && unweave(starts.h, starts.v, rule, dots);
};

const HELP = `node tools/print-file.mjs <first name> <second name> [options]
  --size ${LAB_SIZES.join(' | ')}     paper, in inches (8x10)
  --rule running | hito        kind of stitch (running)
  --layout lettered | mirror | open   names on the edges, or below (mirror)
  --style ${STYLES.map((s) => s.key).join(' | ')}   for --rule hito (plain)
  --no-tint                    thread only
  --colour ${COLOURWAYS.map((c) => c.key).join(' | ')}
  --thread, --tint, --ink      your own colours, such as #6fa9c4
  --no-caption                 leave the names off
  --han jp | sc | tc | kr      style of Chinese characters (a guess from the names)
  --bleed                      add 1/8 in on every side
  --jpg                        also write a JPEG
  --dpi 300
  --out <folder>               (prints)`;

const main = async () => {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      size: { type: 'string', default: '8x10' },
      rule: { type: 'string', default: 'running' },
      layout: { type: 'string', default: 'mirror' },
      style: { type: 'string', default: 'plain' },
      tint: { type: 'string' },
      'no-tint': { type: 'boolean' },
      colour: { type: 'string', default: COLOURWAYS[0].key },
      thread: { type: 'string' },
      ink: { type: 'string' },
      'no-caption': { type: 'boolean' },
      han: { type: 'string' },
      bleed: { type: 'boolean' },
      jpg: { type: 'boolean' },
      dpi: { type: 'string', default: '300' },
      out: { type: 'string', default: 'prints' },
      help: { type: 'boolean' },
    },
  });
  if (o.help || positionals.length !== 2) {
    console.log(HELP);
    process.exitCode = o.help ? 0 : 2;
    return;
  }
  const oneOf = (name, choices) => {
    if (o[name] !== undefined && !choices.includes(o[name])) throw new Error(`--${name} must be ${choices.join(' or ')}.`);
  };
  oneOf('size', LAB_SIZES);
  oneOf('rule', ['running', 'hito']);
  oneOf('layout', LAYOUTS);
  oneOf('style', STYLES.map((s) => s.key));
  if (o.style !== 'plain' && o.rule !== 'hito') throw new Error('--style needs --rule hito.');
  oneOf('han', ['jp', 'sc', 'tc', 'kr']);
  const dpi = Number(o.dpi);
  if (!Number.isInteger(dpi) || dpi < 72 || dpi > 1200) throw new Error('--dpi must be a whole number from 72 to 1200.');

  const [first, second] = positionals.map(tidyName);
  const found = COLOURWAYS.find((c) => c.key === o.colour);
  if (!found) throw new Error(`--colour must be ${COLOURWAYS.map((c) => c.key).join(' or ')}.`);
  const own = Object.fromEntries(['thread', 'tint', 'ink'].filter((k) => o[k]).map((k) => [k, o[k]]));
  const art = makeArt({
    first,
    second,
    size: o.size,
    rule: o.rule,
    layout: o.layout,
    style: o.style,
    look: { colours: { ...found, ...own }, tint: !o['no-tint'] },
    bleed: o.bleed,
    names: o['no-caption'] ? false : await letter(first, second, { layout: o.layout, rule: o.rule, han: o.han }),
  });
  if (art.problems.length > 0) throw new Error(art.problems.join('\n'));

  const pdf = toPdf(art);
  const read = readPrint(rasterize(pdf, art, dpi, 'ppm'), art);
  if (read?.first !== first || read.second !== second)
    throw new Error('The names did not read back from the picture. No files written.');

  mkdirSync(o.out, { recursive: true });
  const slug = [first, second].map((n) => n.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').slice(0, 24) || 'blank').join('_');
  const base = resolve(o.out, `hito_${o.size}_${o.layout}_${o.style === 'plain' ? '' : `${o.style}_`}${slug}`);
  const files = { png: await tagPng(rasterize(pdf, art, dpi, 'png'), dpi), pdf };
  if (o.jpg) files.jpg = tagJpeg(rasterize(pdf, art, dpi, 'jpeg'), dpi);
  for (const [type, data] of Object.entries(files)) {
    writeFileSync(`${base}.${type}`, data);
    console.log(`${base}.${type}`);
  }
  console.log(`Reads back as ${read.first || '(blank)'} & ${read.second || '(blank)'}. ${String(art.width)} x ${String(art.height)} in, ${String(art.pattern.cols)} x ${String(art.pattern.rows)} cells of ${art.cellMm.toFixed(2)} mm${art.letterPt ? `, ${art.letterPt.toFixed(1)} pt letters` : ''}.`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
