// Moves an older Blink SQLite database into MongoDB.
//
//   npm run migrate:sqlite -- --dry-run          (look, change nothing)
//   npm run migrate:sqlite                       (do it; uses DB_PATH or ./data/blink.db)
//   npm run migrate:sqlite -- --file ./old.db --backup-dir ./backups
//
// It reads the same .env / .env.local as the server (MONGO_URI, DATA_ENCRYPTION_KEY).
// The SQLite file is backed up first and never changed or deleted.

import fs from 'node:fs';
import path from 'node:path';
import { assertStartable, loadConfig } from '../server/config.ts';
import { connectMongo, redact } from '../server/db/mongo.ts';
import { createVault } from '../server/security.ts';
import { migrateSqlite, type Counts } from './migrateSqlite.ts';

for (const file of ['.env.local', '.env']) if (fs.existsSync(file)) process.loadEnvFile(file);

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadConfig();
const sqliteFile = path.resolve(value('--file') ?? process.env.DB_PATH ?? './data/blink.db');
const backupDir = path.resolve(value('--backup-dir') ?? './backups');

function stop(message: string, code = 1): never {
  console.error(`\n${redact(message, config.mongoUri)}\n`);
  process.exit(code);
}

try {
  assertStartable(config);
} catch (err) {
  stop((err as Error).message);
}
if (!fs.existsSync(sqliteFile)) {
  stop(`There is no SQLite database at ${sqliteFile}.\nPass the right one with --file <path>. If you never used the older version, there is nothing to migrate.`);
}

console.log(`Source:      ${sqliteFile}`);
console.log(`Destination: MongoDB database "${config.mongoDbName}"`);
console.log(flag('--dry-run') ? 'Mode:        dry run (nothing will be written to MongoDB)\n' : 'Mode:        migrate\n');

const db = await connectMongo({ uri: config.mongoUri, dbName: config.mongoDbName, poolSize: 3, connectAttempts: config.mongoConnectAttempts, timeoutMs: config.mongoTimeoutMs }).catch((err) =>
  stop(`Could not connect to MongoDB:\n${(err as Error).message}`),
);

try {
  await db.ensureSchema();
  const report = await migrateSqlite({
    sqliteFile,
    db,
    vault: createVault(config.dataKeys, config.passwordParams),
    backupDir,
    dryRun: flag('--dry-run'),
    sessionIdleMs: config.sessionIdleMs,
    sessionMaxMs: config.sessionMaxMs,
    log: (m) => console.log(m),
  });

  const row = (label: string, c: Counts) =>
    console.log(`  ${label.padEnd(14)} users ${c.users}  chats ${c.chats}  messages ${c.messages}  sessions ${c.sessions}  cover settings ${c.preferences}  icons ${c.icons}`);
  console.log('');
  row('In SQLite', report.source);
  row(report.dryRun ? 'Would write' : 'Written', report.written);
  row('Already there', report.alreadyThere);
  const s = report.skipped;
  console.log(`  Not moved:     ${s.openedVanishMessages} already-read vanishing messages, ${s.expiredVanishMessages} expired ones, ${s.staleSessions} old sign-ins, ${s.orphans} orphaned rows`);
  if (report.renumbered) console.log(`  Renumbered:    ${report.renumbered} very old messages that had no position`);

  if (report.conflicts.length) {
    console.error('\nNothing was written, because:');
    for (const c of report.conflicts) console.error(`  - ${c}`);
    process.exit(2);
  }
  if (report.problems.length) {
    console.error('\nProblems:');
    for (const p of report.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`\nSQLite file unchanged: ${report.sourceUntouched ? 'yes' : 'NO'}   Backup: ${report.backupFile}`);
  if (report.dryRun) {
    console.log('Dry run finished. Run again without --dry-run to migrate.');
  } else {
    console.log('Verified: every account, chat, message and icon is in MongoDB and reads back the same.');
    console.log('Your SQLite file was NOT deleted. Keep it and the backup until you have used Blink on MongoDB for a while.');
    console.log('People who were signed in stay signed in and are asked to add a password. Others sign in with their recovery code.');
  }
} finally {
  await db.close();
}
