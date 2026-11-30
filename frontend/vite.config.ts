import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // The Express API runs on :4000 in development. Proxying /api through the Vite dev server
  // means the browser only ever talks to one origin (localhost:3000), exactly like production,
  // where Express serves this built app and the API from the same server.
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const proxy = {
    '/api': { target: env.VITE_API_PROXY_TARGET || 'http://localhost:4000', changeOrigin: true }
  };

  return {
    plugins: [react()],
    server: { port: 3000, open: false, proxy },
    preview: { port: 3000, proxy }
  };
});
