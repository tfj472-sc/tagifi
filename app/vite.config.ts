import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  define: { 'process.env': {} },
  server: { port: 5199, proxy: { '/api': 'http://127.0.0.1:8792' } },
  build: { chunkSizeWarningLimit: 1500 },
})
