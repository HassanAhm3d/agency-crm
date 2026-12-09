import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  root: 'web',
  cacheDir: `../node_modules/.vite-${process.env.WEB_PORT ?? 5173}`,
  plugins: [react()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: { assetsInlineLimit: 0, outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { port: Number(process.env.WEB_PORT ?? 5173), strictPort: true, proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT ?? 4100}` } },
});
