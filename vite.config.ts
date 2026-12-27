import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readPdxInfoVersion(): string {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'source/pdxinfo'), 'utf-8');
    const match = raw.match(/^\s*version\s*=\s*([^\r\n#]+)/m);
    if (match && match[1].trim()) return match[1].trim();
  } catch {
    // Fallback if source/pdxinfo is absent
  }
  return '1.1.6-a10';
}

export default defineConfig({
  define: {
    __FOLIO_VERSION__: JSON.stringify(readPdxInfoVersion()),
  },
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
