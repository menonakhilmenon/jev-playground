import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./src/app', import.meta.url));

export default defineConfig({
  root,
  server: {
    port: 5173,
    proxy: {
      // regex so the module /api.ts is not proxied
      '^/api/': { target: 'http://localhost:8787', changeOrigin: true },
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist/app', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: `${root}/index.html`,          // UI-motion dashboard
        humanoid: `${root}/humanoid.html`,   // humanoid demo
        render: `${root}/render.html`,       // headless render page used by the capturer
      },
    },
  },
});
