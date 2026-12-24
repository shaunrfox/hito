// Builds the trial page into one HTML file with nothing to load: scripts, fonts
// and their licenses are all inside. It opens with a double-click, offline.
//
//   node tools/trial.mjs            writes dist-trial/index.html
//   node tools/trial.mjs --serve    serves it, built again on every reload
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '..');
const text = (...path) => readFileSync(join(ROOT, ...path), 'utf8');

const FAMILIES = [
  { name: 'Source Sans 3', folder: 'source-sans-3' },
  { name: 'Source Code Pro', folder: 'source-code-pro' },
];

const fonts = () => {
  const faces = FAMILIES.flatMap(({ name, folder }) => {
    const from = ['node_modules/@fontsource-variable', folder];
    const ranges = JSON.parse(text(...from, 'unicode.json'));
    return ['latin', 'latin-ext'].map((part) => {
      const file = readFileSync(join(ROOT, ...from, 'files', `${folder}-${part}-wght-normal.woff2`)).toString('base64');
      return `@font-face{font-family:'${name}';font-weight:200 900;font-display:swap;src:url(data:font/woff2;base64,${file}) format('woff2');unicode-range:${ranges[part]}}`;
    });
  });
  const licenses = FAMILIES.map(({ name, folder }) => `${name}\n\n${text('node_modules/@fontsource-variable', folder, 'LICENSE')}`);
  // A comment in HTML must not hold two hyphens in a row.
  return `<!--\n${licenses.join('\n\n').replaceAll('--', '- -')}\n-->\n<style>\n${faces.join('\n')}\n</style>`;
};

const scripts = async () => {
  const { outputFiles } = await build({
    entryPoints: [join(ROOT, 'trial/entry.ts')],
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    globalName: 'Hito',
    charset: 'utf8',
  });
  return [outputFiles[0].text, text('trial/status.js')]
    .map((code) => `<script>\n${code.replace(/<\/script/gi, '<\\/script').trim()}\n</script>`)
    .join('\n');
};

/** The whole page, as one string. */
export const trialPage = async () => {
  let page = text('trial/index.html');
  for (const [mark, part] of [['<!-- build: fonts -->', fonts()], ['<!-- build: scripts -->', await scripts()]]) {
    if (page.split(mark).length !== 2) throw new Error(`trial/index.html must hold ${mark} once.`);
    page = page.replace(mark, () => part);
  }
  return page;
};

const serve = (port) => {
  const server = createServer((request, response) => {
    if (request.url !== '/') return void response.writeHead(404).end();
    trialPage().then(
      (page) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page),
      (error) => response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(String(error)),
    );
  });
  server.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    serve(port + 1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`Trial page: http://localhost:${port}/\nReload it to see your changes.`));
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--serve')) serve(5180);
  else {
    const page = await trialPage();
    mkdirSync(join(ROOT, 'dist-trial'), { recursive: true });
    writeFileSync(join(ROOT, 'dist-trial/index.html'), page);
    console.log(`dist-trial/index.html, ${Math.round(Buffer.byteLength(page) / 1024)} kB. Open it in any browser.`);
  }
}
