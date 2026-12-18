import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// "@shared": API ile ortak kullanılan saf hesap/doğrulama kodu (portal/api/lib/logistics).
// Tek kaynak: arayüz anlık hesap için, API kayıt sırasında aynı kodu çalıştırır.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@shared': path.resolve(__dirname, '../portal/api/lib/logistics'),
    },
  },
  server: {
    port: 5180,
    fs: { allow: [path.resolve(__dirname, '..')] },
    proxy: { '/api': { target: 'http://localhost:3001', changeOrigin: true } },
  },
})
