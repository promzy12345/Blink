import fs from 'node:fs';
import path from 'node:path';
import { createServer } from './app.js';
import { assertStartable, loadConfig } from './config.js';
import { connectMongo, redact } from './db/mongo.js';
import { ensureDevKey } from './devkey.js';

// Optional local files (see .env.example). Real environment variables always win, so a host's dashboard
// settings are never overridden by a file. Neither file is committed to git.
for (const file of ['.env.local', '.env']) if (fs.existsSync(file)) process.loadEnvFile(file);

const isProduction = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
if (ensureDevKey({ production: isProduction })) {
  console.log('Created a local DATA_ENCRYPTION_KEY in .env.local (git-ignored). Keep that file: it is needed to read stored messages.');
}

const config = loadConfig();

/** One clear message, then a non-zero exit. The server never starts on a different database instead. */
function stop(message: string): never {
  console.error(`\n${redact(message, config.mongoUri)}\n`);
  console.error('Nothing was changed. Fix the problem above and start Blink again.');
  process.exit(1);
}

try {
  assertStartable(config);
} catch (err) {
  stop((err as Error).message);
}

let db;
try {
  console.log('Connecting to MongoDB...');
  db = await connectMongo({
    uri: config.mongoUri,
    dbName: config.mongoDbName,
    poolSize: config.mongoPoolSize,
    connectAttempts: config.mongoConnectAttempts,
    timeoutMs: config.mongoTimeoutMs,
    log: (m) => console.log(m),
  });
} catch (err) {
  stop(
    `Blink cannot reach MongoDB, so it will not start (it never falls back to another database).\n${(err as Error).message}\n\n` +
      'Check that MONGO_URI is correct, the database user and password are right, and that Atlas allows connections from this machine\n' +
      '(Atlas > Network Access). Your data is safe in Atlas.',
  );
}

const server = createServer(config, db);
let started;
try {
  started = await server.listen();
} catch (err) {
  stop(`Blink could not prepare the database or open its port: ${(err as Error).message}`);
}

console.log(`Blink server running on http://localhost:${started.port}`);
console.log(`Database: MongoDB "${config.mongoDbName}" (${started.schema.collectionsCreated.length} collections created, ${started.schema.indexesCreated.length} indexes created)`);
for (const warning of started.schema.warnings) console.warn(`Database notice: ${warning}`);
if (!fs.existsSync(path.join(config.clientDir, 'index.html'))) {
  console.log('No client build found. Use "npm run dev" while developing, or "npm run build" before "npm start".');
}
if (config.production && !config.trustProxy) {
  console.warn('Notice: TRUST_PROXY is off. Behind Render, Railway or Nginx set TRUST_PROXY=1 so HTTPS is enforced and rate limits see real client addresses.');
}

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 8000).unref();
  await server.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', (err as Error)?.name ?? 'Error'));
