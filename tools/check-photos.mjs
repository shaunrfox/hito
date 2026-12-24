// How often does the reader get the names back from a simulated photo?
//   node tools/check-photos.mjs                      about a minute on 4 cores
//   node tools/check-photos.mjs --n 200 --from 5000  200 photos per level, seeds from 5000
//   --level hard --layout lettered --page 5x7        narrow it down
//   --file                                           photograph the real print file, not the quick drawing (slow; needs pdftoppm)
//   --verbose                                        print every miss
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { readPhoto } from '../src/codec/photo.ts';
import { LEVELS, photograph, plan } from './photo-sim.mjs';

/** The finished print, exactly as a lab would get it. */
const sheetFor = async (p) => {
  const { letter, rasterize } = await import('./print-file.mjs');
  const { makeArt } = await import('../src/print/art.ts');
  const { toPdf } = await import('../src/print/pdf.ts');
  const names = await letter(p.first, p.second, { layout: p.layout });
  const art = makeArt({ first: p.first, second: p.second, rule: p.rule, layout: p.layout, size: p.page, look: p.look, names });
  const mm = 25.4, { x, y, cell } = art.pattern;
  const ppm = rasterize(await toPdf(art), art, 300, 'ppm');
  const [head, w, h] = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 40).toString('latin1'));
  return { data: ppm.subarray(head.length), width: Number(w), height: Number(h), pageW: art.width * mm, pageH: art.height * mm, left: x * mm, top: y * mm, cell: cell * mm };
};

const check = async ({ seed, level, options, file }) => {
  const p = plan(seed, level, options);
  const { photo, truth } = photograph(p, file || p.layout === 'lettered' ? await sheetFor(p) : null);
  const trace = { seeds: 0, tries: 0, steps: [] };
  const started = performance.now();
  const got = readPhoto(photo, trace);
  const ms = performance.now() - started;
  const right = got && got.first === truth.first && got.second === truth.second && got.rule === truth.rule;
  let off = null;
  if (right) off = Math.max(...got.corners.map(([x, y], i) => Math.hypot(x - truth.corners[i][0], y - truth.corners[i][1]))) / truth.pixelsPerCell;
  return { seed, level, result: right ? 'right' : got ? 'WRONG' : 'missed', got: got && [got.first, got.second, got.layout], ms, off, trace, p, truth: { ...truth, corners: undefined } };
};

if (!isMainThread) {
  parentPort.on('message', async (job) => parentPort.postMessage(await check({ ...job, ...workerData })));
} else {
  const arg = (name, other) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]; };
  const n = Number(arg('n', 20)), from = Number(arg('from', 100000));
  const levels = arg('level') ? [arg('level')] : LEVELS;
  const options = {};
  for (const k of ['layout', 'rule', 'page', 'first', 'second', 'style']) if (arg(k)) options[k] = arg(k);
  const verbose = process.argv.includes('--verbose');
  const jobs = Array.from({ length: n }, (_, i) => levels.map((level) => ({ seed: from + i, level }))).flat();
  const all = [];
  const started = performance.now();
  await Promise.all(Array.from({ length: Math.min(jobs.length, availableParallelism()) }, () => new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { options, file: process.argv.includes('--file') } });
    const next = () => { const job = jobs.shift(); if (job) worker.postMessage(job); else void worker.terminate().then(done); };
    worker.on('message', (r) => {
      all.push(r);
      if (r.result === 'WRONG' || (verbose && r.result !== 'right')) {
        const { p, truth: t } = r, f = (x) => x.toFixed(2);
        console.log(`${r.result} ${r.level} ${r.seed} ${p.first} + ${p.second}${r.got ? ` read as ${r.got}` : ''} | ${p.rule} ${p.layout} ${p.style} ${p.look.colours.key} ${t.cols}x${t.rows} ${p.page} cell ${f(t.cell)}mm ${f(t.pixelsPerCell)}px ${t.background} frame ${p.frame} | fill ${f(p.fill)} tilt ${f(p.tilt)} turn ${f(p.turn)} blur ${f(p.blur)} shake ${f(p.shake)} noise ${f(p.noise)} q${p.quality} glare ${f(p.glare)}x${f(p.glareSize)} mp ${p.megapixels} | tries ${r.trace.tries}\n   ${r.trace.steps.slice(0, 5).join('\n   ')}`);
      }
      next();
    });
    worker.on('error', fail);
    next();
  })));

  const table = (title, keyOf) => {
    const groups = new Map();
    for (const r of all) { const k = keyOf(r); groups.set(k, [...(groups.get(k) ?? []), r]); }
    console.log(`\n${title.padEnd(32)}photos   read     missed  WRONG`);
    for (const [k, list] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const c = (x) => list.filter((r) => r.result === x).length;
      console.log(`${String(k).padEnd(32)}${String(list.length).padStart(6)}  ${((100 * c('right')) / list.length).toFixed(1).padStart(5)}%  ${String(c('missed')).padStart(6)}  ${String(c('WRONG')).padStart(5)}`);
    }
  };
  const bin = (x, edges) => { const i = edges.findIndex((e) => x < e); return i < 0 ? `${String(edges.at(-1)).padStart(5)} or more` : `${String(i ? edges[i - 1] : 0).padStart(5)} to ${edges[i]}`; };
  table('Level', (r) => LEVELS.indexOf(r.level) + 1 + ' ' + r.level);
  table('Layout, stitch, style', (r) => `${r.p.layout}, ${r.p.rule}${r.p.look.tint && r.p.rule === 'running' ? ', tinted' : ''}${r.p.layout === 'lettered' && r.p.rule === 'hito' ? `, ${r.p.style}` : ''}`);
  table('Cells across', (r) => bin(r.truth.cols, [10, 20, 30, 40, 50, 60, 70, 80, 90]));
  table('Cell size, mm', (r) => bin(r.truth.cell, [1, 1.25, 1.5, 2, 3, 4, 6, 10]));
  table('Cell size, photo pixels', (r) => bin(r.truth.pixelsPerCell * (Math.min(1, 2000 / Math.sqrt((r.p.megapixels * 1e6 * 4) / 3))), [5, 6, 7, 8, 10, 15, 25]));
  const ms = all.map((r) => r.ms).sort((a, b) => a - b), off = all.filter((r) => r.off !== null).map((r) => r.off).sort((a, b) => a - b);
  const q = (list, k) => (list.length ? list[Math.min(list.length - 1, Math.floor(list.length * k))].toFixed(list === ms ? 0 : 2) : '-');
  console.log(`\nReading time with every core busy: half under ${q(ms, 0.5)} ms, 95% under ${q(ms, 0.95)} ms, longest ${q(ms, 1)} ms`);
  console.log(`Corners are off by: half under ${q(off, 0.5)} cells, 95% under ${q(off, 0.95)} cells`);
  console.log(`Most checksum tries in one photo: ${Math.max(...all.map((r) => r.trace.tries))}. ${all.length} simulated photos in ${((performance.now() - started) / 1000).toFixed(0)} s. Simulated photos are not real photos.`);
  if (all.some((r) => r.result === 'WRONG')) process.exitCode = 1;
}
