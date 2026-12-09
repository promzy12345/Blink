import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { pwaPlugin } from './scripts/pwaPlugin.ts';

// `npm run build:demo` makes one self-contained HTML file that runs without the server,
// with simulated contacts. Handy for showing the app around.
const DEMO_DESCRIPTION =
  'A WhatsApp-style messenger demo where every message is view-once. Pick a username, tap a sealed bubble ' +
  'to read a message, then watch its letters drift away as it vanishes. Chat with simulated contacts, reply, ' +
  'and see sent, delivered and opened ticks. Also called disappearing messages, burn after reading or ephemeral chat.';

function demoHtml(): Plugin {
  return {
    name: 'demo-html',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/<!-- pwa:start -->[\s\S]*?<!-- pwa:end -->/, '')
          .replace('</title>', `</title>\n    <meta name="claude:search" content="${DEMO_DESCRIPTION}" />`);
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    root: 'client',
    publicDir: demo ? false : 'public',
    plugins: [react(), ...(demo ? [demoHtml(), viteSingleFile()] : [pwaPlugin()])],
    resolve: {
      alias: { '@shared': path.resolve(import.meta.dirname, 'shared') },
    },
    build: {
      outDir: path.resolve(import.meta.dirname, demo ? 'dist/demo' : 'dist/client'),
      emptyOutDir: true,
      assetsInlineLimit: demo ? 100_000_000 : 8192,
    },
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/api': 'http://localhost:3000',
        '/socket.io': { target: 'http://localhost:3000', ws: true },
      },
    },
  };
});
