import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'serve-static-site-index',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/site' || req.url === '/site/') {
            req.url = '/site/index.html';
          }
          next();
        });
      },
    },
  ],
  optimizeDeps: {
    entries: ['index.html'],
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
    watch: {
      ignored: [
        '**/source/**',
        '**/c_src/**',
        '**/scripts/**',
        '**/calibre_plugin/**',
        '**/public/books/**',
        '**/public/assets/**',
        '**/.playwright-cli/**',
      ],
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
});
