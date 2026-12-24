// The two pages must stand alone once built: nothing loads from another site.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { trialPage } from '../tools/trial.mjs';

const dir = mkdtempSync(join(tmpdir(), 'hito-pages-'));
after(() => rmSync(dir, { recursive: true, force: true }));

let playwright;
for (const from of [import.meta.url, process.execPath])
  try {
    playwright ??= createRequire(from)('playwright');
  } catch {}

test('the trial page is one file that loads nothing', async () => {
  const page = await trialPage();
  assert.doesNotMatch(page, /<script[^>]*\ssrc=|<link\b|@import|url\((?!data:)/i);
  assert.match(page, /SIL OPEN FONT LICENSE/i);
});

test('the trial page works offline from disk', { skip: playwright ? false : 'Playwright is not installed' }, async () => {
  const file = join(dir, 'trial.html');
  writeFileSync(file, await trialPage());
  const browser = await playwright.chromium.launch();
  try {
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage();
    const [errors, asked] = [[], []];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => asked.push(request.url()));
    await page.goto(pathToFileURL(file).href);
    await page.fill('#a', 'Zoë');
    await page.fill('#b', 'Noah');
    await page.waitForFunction(() => document.body.innerText.includes('Zoë & Noah'));
    assert.ok(await page.evaluate(async () => (await document.fonts.load("600 20px 'Source Code Pro'")).length > 0));
    assert.deepEqual(errors, []);
    assert.deepEqual(asked.filter((url) => !/^(file|data):/.test(url)), []);
  } finally {
    await browser.close();
  }
});

test('the shop build carries its fonts and every license', async () => {
  const { build } = await import('vite');
  const out = join(dir, 'shop');
  await build({ configFile: resolve(import.meta.dirname, '../vite.config.ts'), mode: 'shop', logLevel: 'error', build: { outDir: out } });
  const families = readdirSync(join(out, 'fonts'));
  assert.ok(families.includes('source-code-pro') && families.length >= 30);
  for (const family of families) assert.ok(existsSync(join(out, 'fonts', family, 'LICENSE')), family);
  for (const name of ['react', 'harfbuzzjs', 'bidi-js', 'woff2-encoder'])
    assert.ok(readdirSync(join(out, 'licenses')).includes(`${name}.txt`), name);
  assert.doesNotMatch(readFileSync(join(out, 'index.html'), 'utf8'), /(src|href)="(https?:)?\/\//);
});

for (const mode of ['development', 'shop'])
  test(`the ${mode === 'shop' ? 'shop' : 'live site'} runs in dev from a clean cache`, async () => {
    const { createServer } = await import('vite');
    const server = await createServer({
      configFile: resolve(import.meta.dirname, '../vite.config.ts'),
      mode,
      logLevel: 'error',
      cacheDir: join(dir, `cache-${mode}`),
      server: { port: 0, host: '127.0.0.1', hmr: false, ws: false },
    });
    try {
      await server.listen();
      // A failed scan of the packages rejects here.
      await server.environments.client.depsOptimizer?.scanProcessing;
      const { port } = server.httpServer.address();
      assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
    } finally {
      await server.close();
    }
  });
