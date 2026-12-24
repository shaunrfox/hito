import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const PACKAGES = resolve(import.meta.dirname, 'node_modules');
const FONTS = join(PACKAGES, '@fontsource-variable');
/** Other people's code inside the shop. Its licenses travel with the build. */
const CODE = ['react', 'react-dom', 'scheduler', 'harfbuzzjs', 'bidi-js', 'woff2-encoder'];
const wanted = (path: string) => /^[\w-]+\/(unicode\.json|files\/[\w-]+-wght-normal\.woff2)$/.test(path);

/** Serves the fonts that draw names on a print at fonts/, and copies them and all licenses into the build. */
const printFonts = (): Plugin => {
  let out = '';
  return {
    name: 'print-fonts',
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/fonts/', (request, response, next) => {
        const path = (request.url ?? '').slice(1).split('?')[0];
        if (wanted(path) && existsSync(join(FONTS, path))) createReadStream(join(FONTS, path)).pipe(response);
        else next();
      });
    },
    closeBundle() {
      for (const family of readdirSync(FONTS)) {
        cpSync(join(FONTS, family, 'LICENSE'), join(out, 'fonts', family, 'LICENSE'));
        for (const file of ['unicode.json', ...readdirSync(join(FONTS, family, 'files')).map((f) => `files/${f}`)])
          if (wanted(`${family}/${file}`)) cpSync(join(FONTS, family, file), join(out, 'fonts', family, file));
      }
      mkdirSync(join(out, 'licenses'), { recursive: true });
      for (const name of CODE) {
        const file = readdirSync(join(PACKAGES, name)).find((f) => /^licen[cs]e/i.test(f));
        if (!file) throw new Error(`${name} has no license file.`);
        cpSync(join(PACKAGES, name, file), join(out, 'licenses', `${name}.txt`));
      }
    },
  };
};

export default defineConfig(({ command, mode }) =>
  mode === 'shop'
    ? {
        // The shop is a separate site. It builds to its own folder, never to dist/.
        root: resolve(import.meta.dirname, 'shop'),
        base: './',
        // Its own cache, so both dev servers can run at once.
        cacheDir: '../node_modules/.vite-shop',
        build: { target: 'es2022', outDir: '../dist-shop', emptyOutDir: true },
        optimizeDeps: { exclude: ['harfbuzzjs'] },
        plugins: [react(), printFonts()],
      }
    : {
        // GitHub Pages serves the site at shaunfox.com/hito/. Dev stays at the root.
        base: command === 'build' ? '/hito/' : '/',
        // harfbuzzjs, used for the names on lab prints, waits at the top level.
        build: { target: 'es2022' },
        // Without this, dev also scans the shop's page and stops on harfbuzzjs.
        optimizeDeps: { entries: ['index.html'] },
        plugins: [react()],
      },
);
