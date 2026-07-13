import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// virtiofs 上の node_modules/.vite は遅いので、可能なら native FS にキャッシュを置く
const nativeCacheDir = '/home/agent/.vite-ckf';
const cacheDir = fs.existsSync('/home/agent') ? nativeCacheDir : undefined;

export default defineConfig({
  plugins: [react()],
  cacheDir,
  server: {
    port: 5173,
    // サンドボックス内で起動してホストのブラウザから使うため全インターフェースで listen
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
