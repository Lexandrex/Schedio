import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // `ws` leva junto o WebSocket da edição em tempo real (/api/colaboracao).
      '/api': { target: 'http://127.0.0.1:4173', ws: true },
    },
  },
})
