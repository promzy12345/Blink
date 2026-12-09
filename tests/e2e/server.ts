// A throwaway Blink server for browser tests: the real app and client build, but an in-memory database.
// Usage: node --import tsx tests/e2e/server.ts [port]     (needs `npm run build:client` first)
import path from 'node:path';
import { createServer } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { createTestDb } from '../helpers/testDb.ts';

const port = Number(process.argv[2] ?? 4173);
const testDb = await createTestDb();
const config = loadConfig({
  port,
  host: '127.0.0.1',
  mongoUri: 'mongodb://test/',
  mongoDbName: 'blink_e2e',
  dataKeys: [Buffer.alloc(32, 9)],
  clientDir: path.resolve('dist', 'client'),
  passwordParams: { N: 2 ** 10, r: 8, p: 1 },
  rateLimitScale: 100,
});
const server = createServer(config, testDb.db);
await server.listen();
console.log(`e2e server on http://127.0.0.1:${port}`);
