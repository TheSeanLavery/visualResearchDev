import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: process.env.VITE_PORT ? parseInt(process.env.VITE_PORT) : 5173,
    strictPort: !!process.env.VITE_PORT,
  },
});
