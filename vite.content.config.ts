import { defineConfig } from 'vite';

/** Content script bundle: one self-contained IIFE at dist/content.js. */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome116',
    sourcemap: false,
    minify: false,
    rollupOptions: {
      input: 'src/content/index.ts',
      output: {
        format: 'iife',
        name: 'AmbientNotesYouTubeObserver',
        entryFileNames: 'content.js',
        inlineDynamicImports: true,
      },
    },
  },
});
