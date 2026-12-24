import assert from 'node:assert/strict';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { artOptions, blocker, LONGEST_NAME, SHOP_SIZES, sizesOffered } from '../shop/order.ts';
import { STYLES } from '../src/look/look.ts';
import { makeArt } from '../src/print/art.ts';
import { toPdf } from '../src/print/pdf.ts';
import { letter, rasterize, readPrint } from '../tools/print-file.mjs';

/** The lab's drawing for an order, made in Node from the fonts on disk. */
const labArt = async (order) => {
  const options = artOptions(order);
  return makeArt({ ...options, names: await letter(options.first, options.second, options) });
};

test('an order needs two names that fit the paper', () => {
  const order = { first: 'Sam', second: 'Tim', style: 'plain', size: '8x10' };
  assert.equal(blocker(order), null);
  assert.match(blocker({ ...order, second: ' \u200b ' }), /two names/);
  assert.match(blocker({ ...order, first: 'a'.repeat(LONGEST_NAME + 1) }), /up to 40/);
  assert.deepEqual(sizesOffered(order), SHOP_SIZES);
});

test('the longest names the shop takes still print, in every style', async () => {
  const name = 'Maximiliana-Alexandria Featherstonehaughs'.slice(0, LONGEST_NAME);
  for (const { key } of STYLES) {
    const order = { first: name, second: name, style: key, size: '11x14' };
    assert.equal(blocker(order), null, key);
    assert.deepEqual((await labArt(order)).problems, [], key);
  }
});

let playwright;
for (const from of [import.meta.url, process.execPath])
  try {
    playwright ??= createRequire(from)('playwright');
  } catch {}

const skip = playwright ? false : 'Playwright is not installed';
let dir, server, browser, url;
before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'hito-shop-'));
  const { build } = await import('vite');
  await build({ configFile: resolve(import.meta.dirname, '../vite.config.ts'), mode: 'shop', logLevel: 'error', build: { outDir: dir } });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2' };
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://x').pathname;
    const file = join(dir, path === '/' ? 'index.html' : path);
    if (!existsSync(file)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}/`;
  browser = await playwright.chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the buyer sees exactly the drawing the lab prints, and it reads back', { skip }, async () => {
  const page = await browser.newPage();
  const errors = [];
  const asked = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => asked.push(request.url()));
  await page.goto(url);
  const orders = STYLES.map(({ key }, i) => ({
    ...[['Sam', 'Tim'], ['Zoë', 'José'], ['Olivia', 'Noah'], ['محمد', 'Χλόη'], ['大翔', 'Anne-Marie']][i].reduce((o, name, n) => ({ ...o, [n ? 'second' : 'first']: name }), {}),
    style: key,
    size: SHOP_SIZES[i % 2],
  }));
  for (const order of orders) {
    await page.fill('#first', order.first);
    await page.fill('#second', order.second);
    await page.check(`#style-${order.style}`, { force: true });
    await page.check(`#size-${order.size}`, { force: true });
    await page.waitForSelector('#buy:enabled');
    const art = await labArt(order);
    // Both go through the browser's own parser, so only real differences count.
    const [seen, lab] = await page.evaluate((svg) => {
      const box = document.createElement('div');
      box.innerHTML = svg;
      return [document.querySelector('#print').innerHTML, box.innerHTML];
    }, art.svg);
    assert.ok(seen === lab, `${order.first} & ${order.second}, ${order.style}: the page and the lab file differ`);
    const read = readPrint(rasterize(toPdf(art), art, 100, 'ppm'), art);
    assert.deepEqual([read?.first, read?.second], [order.first, order.second]);
  }
  assert.deepEqual(errors, []);
  // Names stay out of every address, and nothing leaves this site.
  assert.equal(page.url(), url);
  for (const address of asked) assert.ok(address.startsWith(url) || address.startsWith('data:'), address);
  assert.ok(!asked.some((address) => /Sam|Zo%C3%AB|Olivia/i.test(address)));
  await page.close();
});

test('buying does nothing but say so, and a blank name cannot be bought', { skip }, async () => {
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForSelector('#buy:enabled');
  const asked = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.click('#buy');
  assert.match(await page.textContent('#note'), /Nothing was ordered or charged/);
  await page.fill('#second', '  ');
  assert.equal(await page.isDisabled('#buy'), true);
  assert.match(await page.textContent('#note'), /two names/);
  assert.deepEqual(asked, []);
  await page.close();
});

test('names are never cut off, and the page never scrolls sideways', { skip }, async () => {
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForSelector('#buy:enabled');
  const cut = [];
  for (const [first, second] of [['Christopher', 'Alexandra'], ['Maximiliana Rose', '美代子美代子'], ['Mary Elizabeth Anne', 'Bartholomew-Jameson']]) {
    await page.fill('#first', first);
    await page.fill('#second', second);
    for (const width of [360, 390, 430, 600, 720, 860, 861, 900, 1024, 1180, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      const bad = await page.evaluate(() => [
        ...[...document.querySelectorAll('#first, #second')].filter((box) => box.scrollWidth > box.clientWidth).map((box) => box.id),
        ...(document.documentElement.scrollWidth > innerWidth ? ['page'] : []),
      ]);
      cut.push(...bad.map((what) => `${first} & ${second} at ${width}: ${what}`));
    }
  }
  assert.deepEqual(cut, []);
  await page.close();
});
