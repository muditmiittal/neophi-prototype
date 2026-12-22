import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import product from './app.config.json' with { type: 'json' };
import manifest from './app.manifest.json' with { type: 'json' };

const theme = readFileSync(new URL('./src/styles/theme.css', import.meta.url), 'utf8').match(/--paper:\s*(#[0-9a-f]+);/i)?.[1];
const manifestBody = JSON.stringify({
  ...manifest,
  name: product.appName,
  short_name: product.appName,
  background_color: theme,
  theme_color: theme,
});


export default defineConfig({
  plugins: [
    react(),
    {
      name: 'app-manifest',
      transformIndexHtml: (html) => html.replace('__APP_THEME_COLOR__', theme ?? ''),
      configureServer(server) {
        server.middlewares.use('/manifest.webmanifest', (_req, res) => {
          res.setHeader('Content-Type', 'application/manifest+json');
          res.end(manifestBody);
        });
      },
      generateBundle() {
        if (!this.environment.config.build.ssr) {
          this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifestBody });
        }
      },
    },
  ],
  build: { target: 'es2022', cssCodeSplit: true, assetsInlineLimit: 0 },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
