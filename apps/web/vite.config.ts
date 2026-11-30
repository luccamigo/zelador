import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// CAPATAZ_CORE_URL permite apontar o dev server para outro core (padrão: core local na 8080).
const CORE = process.env.CAPATAZ_CORE_URL ?? 'http://127.0.0.1:8080'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: CORE, changeOrigin: false },
      '/ws': { target: CORE, ws: true, changeOrigin: false },
      // Servidor MCP (o comando `claude mcp add` da tela de tokens aponta para `<origem>/mcp`).
      '/mcp': { target: CORE, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
})
