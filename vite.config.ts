import { defineConfig } from 'vite';

// `assets/` (cars and other generated files) is served as static files at the site root.
export default defineConfig({
  base: './',
  publicDir: 'assets',
  assetsInclude: ['**/*.glb'],
  build: { outDir: 'dist', chunkSizeWarningLimit: 2000 },
});
