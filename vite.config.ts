import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  // GitHub Pages serves the site at shaunfox.com/hito/. Dev stays at the root.
  base: command === 'build' ? '/hito/' : '/',
  // harfbuzzjs, used for the names on lab prints, waits at the top level.
  build: { target: 'es2022' },
  plugins: [react()],
}));
