import { cpSync, createReadStream, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const FONTS = resolve(import.meta.dirname, 'node_modules/@fontsource-variable');
const wanted = (path: string) => /^[\w-]+\/(unicode\.json|files\/[\w-]+-wght-normal\.woff2)$/.test(path);

/** Serves the fonts that draw names on a print at fonts/, and copies them into the build. */
const printFonts = (): Plugin => {
  let out = '';
  return {
    name: 'print-fonts',
    configResolved(config) {
      out = resolve(config.root, config.build.outDir, 'fonts');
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
        for (const file of ['unicode.json', ...readdirSync(join(FONTS, family, 'files')).map((f) => `files/${f}`)])
          if (wanted(`${family}/${file}`)) cpSync(join(FONTS, family, file), join(out, family, file));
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
        build: { target: 'es2022', outDir: '../dist-shop', emptyOutDir: true },
        optimizeDeps: { exclude: ['harfbuzzjs'] },
        plugins: [react(), printFonts()],
      }
    : {
        // GitHub Pages serves the site at shaunfox.com/hito/. Dev stays at the root.
        base: command === 'build' ? '/hito/' : '/',
        // harfbuzzjs, used for the names on lab prints, waits at the top level.
        build: { target: 'es2022' },
        plugins: [react()],
      },
);
