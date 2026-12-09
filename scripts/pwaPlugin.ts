import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Fills the service worker template with the list of files to store on the device and a version that changes
 * whenever any of them does. Pure, so a test can check what ends up in the worker.
 */
export function renderServiceWorker(template: string, files: { url: string; bytes: Buffer }[]): string {
  const sorted = [...files].sort((a, b) => a.url.localeCompare(b.url));
  const hash = createHash('sha256');
  for (const f of sorted) hash.update(f.url).update('\0').update(f.bytes).update('\0');
  const version = hash.digest('hex').slice(0, 12);
  return template
    .replace("'__PRECACHE__'", () => JSON.stringify(sorted.map((f) => f.url)))
    .replace("'__VERSION__'", () => JSON.stringify(version));
}

/** What belongs in the stored app shell: built scripts and styles, icons, and the few files the shell needs. */
export function isShellFile(url: string): boolean {
  if (url === '/sw.js' || url === '/index.html') return false; // the worker itself; pages always come from the network
  if (url.startsWith('/icons/disguise/')) return false; // only fetched when someone picks a disguise
  return (
    url.startsWith('/assets/') ||
    url.startsWith('/icons/') ||
    url === '/offline.html' ||
    url === '/boot.js' ||
    url === '/manifest.webmanifest' ||
    url.startsWith('/manifests/')
  );
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

/** After the build, rewrites dist/client/sw.js with the real file list. Not used for the single-file demo. */
export function pwaPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'blink-pwa',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      let template: string;
      try {
        template = readFileSync(swPath, 'utf8');
      } catch {
        return; // no service worker in this build
      }
      const files = walk(outDir)
        .map((rel) => '/' + rel)
        .filter(isShellFile)
        .map((url) => ({ url, bytes: readFileSync(path.join(outDir, url)) }));
      writeFileSync(swPath, renderServiceWorker(template, files));
    },
  };
}
