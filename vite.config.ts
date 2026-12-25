import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

/**
 * Main build: side panel, offscreen document and the module service worker.
 * The content script has its own IIFE build (vite.content.config.ts) because
 * Manifest V3 content scripts cannot be ES modules.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome116',
    sourcemap: false,
    minify: false,
    rollupOptions: {
      input: {
        sidepanel: 'sidepanel.html',
        workspace: 'workspace.html',
        offscreen: 'offscreen.html',
        sandbox: 'sandbox.html',
        background: 'src/background/index.ts',
      },
      output: {
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
