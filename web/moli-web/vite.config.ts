import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5178,
    proxy: {
      '/reignix/api/web-storage': {
        target: process.env.MOLI_WORKSPACE_ORIGIN || 'http://127.0.0.1:8790',
        changeOrigin: true
      },
      '/reignix': {
        target: process.env.MOLI_MEMBERSHIP_ORIGIN || 'http://127.0.0.1:8787',
        changeOrigin: true,
        secure: true
      }
    }
  },
  preview: {
    host: '127.0.0.1',
    port: 4178
  }
});
