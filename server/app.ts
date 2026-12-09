import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Config } from './config.js';
import { DatabaseUnavailableError, type Db, type SchemaReport } from './db/port.js';
import { createRealtime } from './realtime.js';
import { TOKEN_HEADER, createApi } from './routes.js';
import { createStore, type Store } from './store/index.js';

/** Files the browser must always re-check, so an update reaches people at the next visit. */
const NO_CACHE_FILES = ['/sw.js', '/manifest.webmanifest', '/offline.html', '/boot.js', '/index.html'];

export function createServer(config: Config, db: Db) {
  const store = createStore(db, config);
  const app = express();
  const http = createHttpServer(app);
  const rt = createRealtime(http, store, config);

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  // Health check for the host. Answered before the HTTPS redirect: platform probes are plain HTTP.
  app.get('/healthz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await db.ping();
      res.json({ ok: true, database: 'up' });
    } catch {
      res.status(503).json({ ok: false, database: 'down' });
    }
  });

  // Production: never serve the app or the API over plain HTTP.
  if (config.forceHttps) {
    app.use((req, res, next) => {
      if (req.secure) return next();
      if (req.method === 'GET' || req.method === 'HEAD') {
        const host = req.get('host');
        if (host) return void res.redirect(308, `https://${host}${req.originalUrl}`);
      }
      res.status(426).json({ error: 'Blink needs a secure (HTTPS) connection' });
    });
  }

  const sameHostSockets = (req: Request) => {
    const host = req.get('host') ?? '';
    return host ? `ws://${host} wss://${host}` : "'self'";
  };
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'font-src': ["'self'", 'data:'],
          'connect-src': ["'self'", (req) => sameHostSockets(req as Request)],
          'manifest-src': ["'self'"],
          'worker-src': ["'self'"],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          'upgrade-insecure-requests': null,
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });

  // Other origins (and the native app) may call the API only if they are on the list.
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      res.set('Vary', 'Origin');
      if (config.corsOrigins.includes(origin)) {
        res.set('Access-Control-Allow-Origin', origin);
        res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.set('Access-Control-Expose-Headers', TOKEN_HEADER);
        res.set('Access-Control-Max-Age', '600');
      } else if (req.method === 'OPTIONS') {
        res.sendStatus(403);
        return;
      }
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use('/api', createApi(store, rt, config));
  serveDisguiseIcons(app, store);
  serveClient(app, config.clientDir);

  // Last stop for anything that slipped past: no stack traces and no request contents.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseUnavailableError) {
      res.status(503).json({ error: 'Blink cannot reach its database right now. Try again in a moment.', reason: 'unavailable' });
      return;
    }
    console.error('Unhandled error:', (err as Error)?.name ?? 'Error');
    res.status(500).json({ error: 'Something went wrong on our side' });
  });

  // Burn opened messages after the retry grace period and drop unopened ones that expired. The database's own
  // expiry job (TTL index) is only a second line of cleanup.
  let sweeping = false;
  let lastSweepProblem = '';
  const sweeper = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const { expired } = await store.chats.sweep();
      if (expired.length) await rt.notifyExpired(expired);
      lastSweepProblem = '';
    } catch (err) {
      // Say it once per kind of problem, not every few seconds while the database is away.
      const problem = (err as Error)?.name ?? 'Error';
      if (problem !== lastSweepProblem) console.error('Message cleanup is paused:', problem);
      lastSweepProblem = problem;
    } finally {
      sweeping = false;
    }
  }, config.sweepIntervalMs);
  sweeper.unref();

  const sessionSweeper = setInterval(() => void store.accounts.sweepSessions().catch(() => {}), 10 * 60_000);
  sessionSweeper.unref();

  return {
    app,
    http,
    store,
    db,
    rt,
    /** Prepares the database (collections, validators, indexes), then starts accepting connections. */
    async listen(): Promise<{ port: number; schema: SchemaReport }> {
      const schema = await db.ensureSchema();
      const port = await new Promise<number>((resolve, reject) => {
        http.once('error', reject);
        http.listen(config.port, config.host, () => resolve((http.address() as AddressInfo).port));
      });
      return { port, schema };
    },
    async close() {
      clearInterval(sweeper);
      clearInterval(sessionSweeper);
      await rt.close();
      await db.close();
    },
  };
}

// A blank-looking label for the invisible icon (Hangul filler: shows as empty space on home screens).
const INVISIBLE_NAME = 'ㅤ';

/**
 * Home-screen icons cut from the owner's wallpaper, and a web-app manifest that uses them.
 * The page links to /m/<id>.webmanifest when the "invisible" disguise is on, so installing
 * the app puts that icon on the home screen.
 */
function serveDisguiseIcons(app: Express, store: Store) {
  app.get('/i/:file', async (req, res) => {
    const m = /^([A-Za-z0-9_-]{8,40})-(192|512)\.png$/.exec(req.params.file);
    const icon = m ? await store.chats.icon(m[1]!) : null;
    if (!m || !icon) {
      res.sendStatus(404);
      return;
    }
    res.type('png').set('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(m[2] === '512' ? icon.png512 : icon.png192);
  });

  app.get('/m/:file', async (req, res) => {
    const m = /^([A-Za-z0-9_-]{8,40})\.webmanifest$/.exec(req.params.file);
    const icon = m ? await store.chats.icon(m[1]!) : null;
    if (!m || !icon) {
      res.sendStatus(404);
      return;
    }
    const id = m[1]!;
    const name = icon.label || INVISIBLE_NAME;
    res.type('application/manifest+json').set('Cache-Control', 'no-cache');
    res.send(
      JSON.stringify({
        id: '/',
        name,
        short_name: name,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#000000',
        theme_color: '#000000',
        icons: [
          { src: `/i/${id}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `/i/${id}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: `/i/${id}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      }),
    );
  });
}

function serveClient(app: Express, dir: string) {
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) {
    app.get('/', (_req, res) => {
      res.type('text').send('Blink API is running. For the app, run "npm run dev" (development) or "npm run build" then "npm start".');
    });
    return;
  }
  // The service worker, manifest and offline page are re-checked on every visit so updates arrive promptly.
  app.use((req, res, next) => {
    if (NO_CACHE_FILES.includes(req.path)) res.set('Cache-Control', 'no-cache');
    next();
  });
  // Vite puts content-hashed files in /assets, so they can be cached forever.
  app.use('/assets', express.static(path.join(dir, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.use(express.static(dir, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    // Missing files must stay missing (a blank page where a script should be is hard to debug).
    if (path.extname(req.path)) return void res.sendStatus(404);
    res.set('Cache-Control', 'no-cache');
    res.sendFile(index);
  });
}
