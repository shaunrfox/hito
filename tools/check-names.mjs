// Tries to break the name code. Draws patterns for many name pairs, throws away
// everything but the stitches and the dots, reads the names back, and looks for two pairs
// that share a pattern.
//
//   node tools/check-names.mjs <folder with the npm name packages> [options]
//   node tools/check-names.mjs <pairs.txt> [options]     one "first<TAB>second" a line
//
//   --pairs=100000  real pairs to try (folder only)
//   --twins=600     base pairs that also get near-twins (folder only)
//   --layouts=a,b   only these layouts, such as mirror,open
//   --mixed=6000    how many real pairs also try mirror or open, which are slow
//                   (folder only). Every pair tries lettered. With lettered left
//                   out, every pair tries mirror or open.
//   --full          every pair in both rules and every layout. A list always runs
//                   this way. Without it, each pair takes one rule at random.
//   --slow          reads every pattern with the app's own startsFrom. A list always
//                   does. Without it, a faster reader in this file reads every
//                   pattern and startsFrom checks one in ten.
//   --workers=N     default: one per core
//   --sabotage      spoils one stitch or dot in every 1,000th pattern. The check must then fail.
//
// Exits with 1 if any pair fails, any two pairs share a pattern, or a line is malformed.
import { readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';

import { tidyName } from '../src/codec/names.ts';
import { cellsOf, LAYOUTS, RULES, startsFrom, stitches, unweave, weave } from '../src/codec/weave.ts';
import { loadCorpus } from './corpus.mjs';

const COMBOS = RULES.flatMap((rule) => LAYOUTS.map((layout) => ({ rule, layout })));
const ONLY = process.argv.find((a) => a.startsWith('--layouts='))?.slice(10).split(',') ?? LAYOUTS;
const CHOSEN = COMBOS.flatMap(({ layout }, i) => (ONLY.includes(layout) ? [i] : []));
const LETTERED = CHOSEN.filter((i) => COMBOS[i].layout === 'lettered');
const MIXED = CHOSEN.filter((i) => COMBOS[i].layout !== 'lettered');
const BATCH = 40;

/** Widest pattern, in thread starts, with cells of at least 1.5 mm when it takes 78% of the paper width. */
const PAPERS = [['5x7', 5], ['8x10', 8], ['11x14', 11]].map(([name, inches]) => [name, Math.floor((inches * 25.4 * 0.78) / 1.5) + 1]);


// - - - Worker: draw, keep the stitches, read back - - -

/**
 * The same job as startsFrom, written apart from it and several times faster.
 * Sees only the stitches. Null if any stitch is missing, extra or doubled.
 */
const readStarts = (drawn, cols, rows, rule) => {
  const running = rule === 'running';
  const wide = cols + 1;
  const seen = new Uint8Array(2 * wide * (rows + 1));
  for (const { x, y, across } of drawn) {
    const at = 2 * (y * wide + x) + (across ? 1 : 0);
    if (x < 0 || x > cols || y < 0 || y > rows || seen[at]) return null;
    seen[at] = 1;
  }
  const h = Array.from({ length: running ? cols + 1 : cols }, (_, x) => seen[2 * x + (running ? 0 : 1)] === 1);
  const v = Array.from({ length: running ? rows + 1 : rows }, (_, y) => seen[2 * y * wide + (running ? 1 : 0)] === 1);
  for (let y = 0; y <= rows; y++)
    for (let x = 0; x <= cols; x++) {
      const evenX = x % 2 === 0;
      const evenY = y % 2 === 0;
      const across = x < cols && (running ? v[y] === evenX : h[x] === evenY);
      const down = y < rows && (running ? h[x] === evenY : v[y] === evenX);
      const at = 2 * (y * wide + x);
      if ((seen[at + 1] === 1) !== across || (seen[at] === 1) !== down) return null;
    }
  return { h, v };
};

const run = ([first, second], combo, sabotage, slow) => {
  const { rule, layout } = COMBOS[combo];
  try {
    const w = weave(first, second, layout, rule);
    const { cols, rows } = cellsOf(w);
    const drawn = stitches(w);
    const dots = w.dots?.map((row) => [...row]);
    if (sabotage && dots) dots[0][0] = !dots[0][0];
    else if (sabotage) drawn.pop();
    const starts = slow ? startsFrom(drawn, cols, rows, rule) : readStarts(drawn, cols, rows, rule);
    const read = starts && unweave(starts.h, starts.v, rule, dots);
    const ok = read !== null && read.first === first && read.second === second && read.layout === layout;
    // Every stitch and dot follows from these, so equal keys mean equal prints.
    const key = [...w.h, 2, ...w.v, 2, ...(w.dots ?? []).flat()].map(Number).join('');
    return { key, across: Math.max(w.h.length, Math.ceil(w.v.length / 1.25)), error: ok ? null : `read ${JSON.stringify(read)}` };
  } catch (error) {
    return { key: null, across: 0, error: String(error) };
  }
};

/** Packs a run of 0, 1 and 2 into a short string that is still exact. */
const shorten = (key) => {
  let out = `${key.length}:`;
  for (let i = 0; i < key.length; i += 9) out += String.fromCharCode(parseInt(key.slice(i, i + 9), 3));
  return out;
};

const freeBits = (key, layout) => {
  const [h, v, dots] = key.split('2');
  if (dots) return dots;
  return (layout === 'mirror' ? h.slice(0, h.length / 2) : h) + v;
};

const work = ({ groups, sabotage, slow }) =>
  groups.map(({ start, pairs, combos }) =>
    combos.map((combo) => {
      const results = pairs.map((pair, i) => run(pair, combo, sabotage && (start + i) % 1000 === 0, slow || (start + i) % 10 === 0));
      const near = [];
      if (pairs.length > 1) {
        // How unlike is each twin to its base? Only starts that are free to differ count.
        const base = results[0].key;
        results.slice(1).forEach(({ key }, i) => {
          const shape = (k) => k.split('2').map((part) => part.length).join();
          if (!base || !key || shape(key) !== shape(base)) return;
          const [a, b] = [base, key].map((k) => freeBits(k, COMBOS[combo].layout));
          let differ = 0;
          for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) differ++;
          near.push([i + 1, differ, a.length]);
        });
      }
      return {
        start, combo, near,
        keys: results.map((r) => r.key && shorten(r.key)),
        across: results.map((r) => r.across),
        errors: results.flatMap((r, i) => (r.error ? [[i, r.error]] : [])),
      };
    }),
  ).flat();

// - - - Names to try - - -

let state = 20260704;
const rand = (n) => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = (list) => list[rand(list.length)];

/** Pairs a buyer could confuse with this one, each with the kind of change. */
const twinsOf = ([a, b]) => {
  const out = [];
  const add = (kind, first, second = b) => out.push([kind, first, second]);
  const c = Array.from(a);
  const i = rand(c.length);
  const put = (at, text) => [...c.slice(0, at), text, ...c.slice(at + 1)].join('');
  const letter = pick(Array.from(b).length ? Array.from(b) : ['a']);
  add('letter changed', put(i, letter));
  add('letter changed', put(i, String.fromCodePoint(c[i].codePointAt(0) + 1)));
  add('letter dropped', put(i, ''));
  add('letter doubled', put(i, c[i] + c[i]));
  if (c.length > 1) add('letters swapped', [...c.slice(0, -2), c.at(-1), c.at(-2)].join(''));
  add('case', a.toUpperCase());
  add('case', a.toLowerCase());
  add('case', put(i, c[i] === c[i].toUpperCase() ? c[i].toLowerCase() : c[i].toUpperCase()));
  add('accent', a.normalize('NFD').replace(/\p{M}/gu, ''));
  add('accent', put(i, `${c[i]}\u0301`).normalize('NFC'));
  add('unicode form', a.normalize('NFD'));
  add('order', b, a);
  for (const mark of [' ', '-', '\u2010', '\u2011', '\u2013', "'", '\u2019', '\u2018', '\u02bc', '`', '.', '\u00a0'])
    add('mark', c.length > 1 ? `${c.slice(0, 2).join('')}${mark}${c.slice(2).join('')}` : `${a}${mark}`);
  add('mark', a.replaceAll('-', ' '));
  add('mark', a.replaceAll("'", '\u2019'));
  add('space', `${a} `);
  add('space', ` ${a}`);
  add('space', a, `${b} `);
  add('hidden letter', `${a}\u200b`);
  add('hidden letter', `${a}\u200f`);
  add('moved border', `${a}${b}`, '');
  add('moved border', a + (Array.from(b)[0] ?? ''), Array.from(b).slice(1).join(''));
  add('one name', a, '');
  add('one name', '', a);
  add('same twice', a, a);
  return out;
};

/** Picked at random, so no locale is tied to one rule or layout. */
const someCombos = (mixed) => [
  ...(LETTERED.length ? [pick(LETTERED)] : []),
  ...(MIXED.length && (mixed || !LETTERED.length) ? [pick(MIXED)] : []),
];

const groupsFrom = (path, options) => {
  const pairs = [];
  const kinds = [];
  const groups = [];
  const seen = new Set();
  const isNew = ([a, b]) => {
    const key = `${a}\u0000${a.length}\u0000${b}`;
    return !seen.has(key) && Boolean(seen.add(key));
  };
  const push = (list, tags, combos) => {
    groups.push({ start: pairs.length, pairs: list, combos });
    pairs.push(...list);
    kinds.push(...tags);
  };
  const all = CHOSEN;

  if (!statSync(path).isDirectory()) {
    const malformed = [];
    let blank = 0;
    let repeated = 0;
    readFileSync(path, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/).forEach((line, i) => {
      if (line === '') return void blank++;
      const pair = line.split('\t');
      if (pair.length !== 2) malformed.push(i + 1);
      else if (isNew(pair)) push([pair], ['list'], all);
      else repeated++;
    });
    return { pairs, kinds, groups, malformed, repeated };
  }

  const { first, last } = loadCorpus(resolve(path));
  const locales = [...first.keys()].filter((key) => first.get(key).size > 1);
  const names = new Map(locales.map((key) => [key, [...first.get(key)]]));
  const lasts = new Map(locales.map((key) => [key, [...(last.get(key) ?? [])]]));
  const everyone = locales.flatMap((key) => names.get(key));
  /** Two in three: first names. Then full names, and couples from two places. */
  const draw = (locale, i) => {
    const own = names.get(locale);
    if (i % 6 === 4 && lasts.get(locale).length) {
      const full = () => `${pick(own)} ${pick(lasts.get(locale))}`;
      return [[full(), full()], `full names|${locale}`];
    }
    if (i % 6 === 5) return [[pick(own), pick(everyone)], `two places|${locale}`];
    return [[pick(own), pick(own)], `first names|${locale}`];
  };
  let missed = 0;
  let made = 0;
  for (let i = 0; made < options.pairs && missed < options.pairs * 3; i++) {
    const [pair, tag] = draw(locales[i % locales.length], Math.floor(i / locales.length));
    if (isNew(pair)) push([pair], [tag], options.full ? all : someCombos(made < options.mixed));
    else missed++;
    made = pairs.length;
  }
  const real = pairs.length;
  for (let i = 0; i < options.twins; i++) {
    const [base] = draw(locales[i % locales.length], Math.floor(i / locales.length));
    if (!isNew(base)) continue;
    const twins = twinsOf(base).filter(([, a, b]) => isNew([a, b]));
    push([base, ...twins.map(([, a, b]) => [a, b])], ['twin base', ...twins.map(([kind]) => `twin|${kind}`)],
      options.full ? all : someCombos(i % 4 === 0));
  }
  return { pairs, kinds, groups, malformed: [], repeated: 0, real, locales: locales.length };
};

// - - - Report - - -

const percentiles = (counts) => {
  const total = [...counts.values()].reduce((x, y) => x + y, 0);
  const sorted = [...counts].sort((x, y) => x[0] - y[0]);
  return [1, 10, 50, 90, 99, 99.9, 100].map((p) => {
    let sum = 0;
    for (const [size, n] of sorted) if ((sum += n) >= (total * p) / 100) return size;
    return sorted.at(-1)[0];
  });
};
/** Percent of patterns no wider than `most`. */
const share = (counts, most) => {
  let [fit, total] = [0, 0];
  for (const [size, n] of counts) {
    total += n;
    if (size <= most) fit += n;
  }
  return ((100 * fit) / total).toFixed(1);
};
const bump = (map, key, size) => {
  const inner = map.get(key) ?? map.set(key, new Map()).get(key);
  inner.set(size, (inner.get(size) ?? 0) + 1);
};

const main = async () => {
  const args = process.argv.slice(2);
  const path = args.find((a) => !a.startsWith('--'));
  const number = (name, otherwise) => {
    const found = args.find((a) => a.startsWith(`--${name}=`));
    return found ? Number(found.split('=')[1]) : otherwise;
  };
  if (!path) {
    console.error('Usage: node tools/check-names.mjs <package folder | pairs.txt> [--pairs=N] [--twins=N] [--full] [--slow] [--workers=N]');
    process.exit(2);
  }
  if (!CHOSEN.length) {
    console.error(`--layouts takes ${LAYOUTS.join(', ')}.`);
    process.exit(2);
  }
  const began = performance.now();
  const sabotage = args.includes('--sabotage');
  const { pairs, kinds, groups, malformed, repeated, real, locales } = groupsFrom(path, {
    pairs: number('pairs', 100_000), twins: number('twins', 600), mixed: number('mixed', 6_000), full: args.includes('--full'),
  });
  const slow = real === undefined || args.includes('--slow');
  if (!pairs.length) {
    console.error('No name pairs found.');
    process.exit(1);
  }

  const seen = COMBOS.map(() => new Map());
  const sizes = new Map();
  const byLocale = new Map();
  const nearness = new Map();
  const failures = [];
  const duplicates = [];
  let trips = 0;
  const take = ({ start, combo, keys, across, errors, near }) => {
    const { rule, layout } = COMBOS[combo];
    keys.forEach((key, i) => {
      const id = start + i;
      trips++;
      if (key === null) return;
      const [kind, locale] = kinds[id].split('|');
      if (!kind.startsWith('twin')) {
        bump(sizes, `${layout}, ${kind}`, across[i]);
        if (kind === 'first names') bump(byLocale, `${layout}|${locale}`, across[i]);
      }
      const other = seen[combo].get(key);
      if (other === undefined) seen[combo].set(key, id);
      else duplicates.push(`${rule}, ${layout}: ${JSON.stringify(pairs[other])} and ${JSON.stringify(pairs[id])}`);
    });
    for (const [i, error] of errors) failures.push(`${rule}, ${layout}: ${JSON.stringify(pairs[start + i])} ${error}`);
    for (const [i, differ, bits] of near) {
      const kind = `${layout === 'lettered' ? 'lettered' : 'mixed'}, ${kinds[start + i].split('|')[1]}`;
      const n = nearness.get(kind) ?? nearness.set(kind, { n: 0, share: 0, least: 1, text: '' }).get(kind);
      n.n++;
      n.share += differ / bits;
      if (differ / bits < n.least) {
        n.least = differ / bits;
        n.text = `${differ} of ${bits}: ${JSON.stringify(pairs[start])} and ${JSON.stringify(pairs[start + i])}`;
      }
    }
  };

  const batches = [];
  let batch = [];
  let weight = 0;
  for (const group of groups) {
    batch.push(group);
    weight += group.pairs.length * group.combos.length;
    if (weight >= BATCH) {
      batches.push(batch);
      batch = [];
      weight = 0;
    }
  }
  if (batch.length) batches.push(batch);

  let next = 0;
  const workers = Math.min(batches.length, number('workers', availableParallelism()));
  await Promise.all(Array.from({ length: workers }, () => new Promise((done, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url));
    const feed = () => {
      if (next < batches.length) worker.postMessage({ groups: batches[next++], sabotage, slow });
      else void worker.terminate().then(done);
    };
    worker.on('message', (results) => {
      results.forEach(take);
      feed();
    });
    worker.on('error', reject);
    feed();
  })));

  console.log(`${pairs.length} different pairs${real === undefined ? '' : ` (${real} real from ${locales} locales, ${pairs.length - real} near-twins and their bases)`}`);
  console.log(`${trips} patterns drawn and read back from stitches (and dots, when lettered) alone, ${workers} workers, ${((performance.now() - began) / 1000).toFixed(0)} s`);
  if (repeated) console.log(`${repeated} repeated lines skipped`);
  console.log(`Failures: ${failures.length}`);
  for (const f of failures.slice(0, 20)) console.log(`  ${f}`);
  console.log(`Pairs that share a pattern: ${duplicates.length}`);
  for (const d of duplicates.slice(0, 20)) console.log(`  ${d}`);
  if (malformed.length) console.log(`Lines without exactly one tab: ${malformed.length} (${malformed.slice(0, 20).join(', ')})`);

  if (real === undefined) {
    const changed = pairs.filter(([a, b]) => tidyName(a) !== a || tidyName(b) !== b);
    console.log(`Pairs that tidyName would change before weaving: ${changed.length}`);
    for (const p of changed.slice(0, 10)) console.log(`  ${JSON.stringify(p)} becomes ${JSON.stringify(p.map(tidyName))}`);
  }

  console.log('\nSize in thread starts: the width, or the height / 1.25 where that is larger.');
  console.log(`  percentile                    1   10   50   90   99 99.9  max   cells of 1.5 mm on ${PAPERS.map(([name]) => name).join(', ')}`);
  for (const [key, counts] of [...sizes].sort())
    console.log(`  ${key.padEnd(26)}${percentiles(counts).map((n) => String(n).padStart(5)).join('')}   ${PAPERS.map(([, most]) => `${share(counts, most)}%`).join(', ')}`);

  if (byLocale.size) {
    const rows = new Map();
    for (const [key, counts] of byLocale) {
      const [layout, locale] = key.split('|');
      const row = rows.get(locale) ?? rows.set(locale, {}).get(locale);
      row[layout] = percentiles(counts);
    }
    const middles = (row) => LAYOUTS.reduce((n, l) => n + (row[l]?.[2] ?? 0), 0);
    const sorted = [...rows].sort((x, y) => middles(y[1]) - middles(x[1]));
    console.log('\nLargest locales, first names: middle / 99th percentile');
    for (const [locale, row] of sorted.slice(0, 16))
      console.log(`  ${locale.padEnd(12)}${LAYOUTS.map((l) => `  ${l} ${String(row[l]?.[2] ?? '-').padStart(3)} /${String(row[l]?.[4] ?? '-').padStart(4)}`).join('')}`);
  }
  if (nearness.size) {
    console.log('\nNear-twins on the same grid: share of free starts, or of dots when lettered, that differ. Half is ideal.');
    for (const [kind, { n, share, least, text }] of [...nearness].sort())
      console.log(`  ${kind.padEnd(26)} ${String(n).padStart(6)} compared, mean ${((100 * share) / n).toFixed(1)}%, least ${(100 * least).toFixed(1)}%  ${text}`);
  }
  process.exitCode = failures.length || duplicates.length || malformed.length ? 1 : 0;
};

if (isMainThread) await main();
else parentPort.on('message', (job) => parentPort.postMessage(work(job)));
