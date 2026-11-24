import { defineConfig } from 'vite'

const backend = process.env.ODDSUP_BACKEND ?? 'http://127.0.0.1:8787'

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/v1': { target: backend, changeOrigin: true },
    },
  },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
})
