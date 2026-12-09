import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as Database, SQLInputValue, StatementSync } from 'node:sqlite';

// Node's built-in SQLite (Node 22.13+): nothing native to compile, works the same on Windows, macOS and Linux.
const { DatabaseSync } = loadSqlite();

function loadSqlite(): typeof import('node:sqlite') {
  // node:sqlite prints an "experimental feature" notice when it loads. Hide just that one line.
  const require = createRequire(import.meta.url);
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (text.includes('SQLite is an experimental feature')) return;
    return (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return require('node:sqlite') as typeof import('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

export type DB = Database;

// Each entry runs once, in order. Append new migrations; never edit old ones.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE,
    recovery_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    last_seen_at  INTEGER
  );

  CREATE TABLE sessions (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  -- One row per pair of people. It outlives the messages, so the chat list keeps the username.
  CREATE TABLE chats (
    id               TEXT PRIMARY KEY,
    user_a           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at       INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    last_event_type  TEXT,
    last_event_user  TEXT,
    last_event_at    INTEGER,
    UNIQUE (user_a, user_b)
  );
  CREATE INDEX chats_a ON chats(user_a, last_activity_at);
  CREATE INDEX chats_b ON chats(user_b, last_activity_at);

  -- Messages live here only until they are opened (plus a short retry grace) or expire.
  CREATE TABLE messages (
    id           TEXT PRIMARY KEY,
    chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id    TEXT NOT NULL,
    body         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    delivered_at INTEGER,
    opened_at    INTEGER,
    expires_at   INTEGER NOT NULL,
    UNIQUE (sender_id, client_id)
  );
  CREATE INDEX messages_chat ON messages(chat_id, created_at);
  CREATE INDEX messages_recipient ON messages(recipient_id, opened_at);
  CREATE INDEX messages_opened ON messages(opened_at) WHERE opened_at IS NOT NULL;
  CREATE INDEX messages_expires ON messages(expires_at) WHERE opened_at IS NULL;
  `,

  // 2: cover mode (kept messages shown as a decoy chat), the secret code, and disguise icons.
  `
  ALTER TABLE users ADD COLUMN code_hash TEXT;

  ALTER TABLE chats ADD COLUMN mode TEXT NOT NULL DEFAULT 'vanish';
  ALTER TABLE chats ADD COLUMN mode_by TEXT;
  ALTER TABLE chats ADD COLUMN mode_at INTEGER;
  ALTER TABLE chats ADD COLUMN theme_a TEXT;
  ALTER TABLE chats ADD COLUMN theme_b TEXT;
  ALTER TABLE chats ADD COLUMN next_seq INTEGER NOT NULL DEFAULT 1;

  ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'vanish';
  ALTER TABLE messages ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN reply INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN seen_at INTEGER;
  ALTER TABLE messages ADD COLUMN read_at INTEGER;
  CREATE INDEX messages_chat_seq ON messages(chat_id, seq);

  -- Home-screen icons made from a crop of the owner's wallpaper.
  CREATE TABLE icons (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label      TEXT NOT NULL,
    png512     BLOB NOT NULL,
    png192     BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX icons_user ON icons(user_id, created_at);
  `,
];

export function openDatabase(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    -- Overwrite deleted rows with zeros instead of leaving them in free pages.
    PRAGMA secure_delete = ON;
  `);
  migrate(db);
  return db;
}

/** Wraps fn so each call runs in one transaction, rolled back if it throws. */
export function transaction<A extends unknown[], R>(db: DB, fn: (...args: A) => R): (...args: A) => R {
  return (...args: A) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* SQLite already rolled back */
      }
      throw err;
    }
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Params = any[];

/** A prepared statement whose rows have a known shape. */
export function statement<Row = never>(db: DB, sql: string) {
  const s: StatementSync = db.prepare(sql);
  return {
    run: (...params: Params) => s.run(...(params as SQLInputValue[])),
    get: (...params: Params) => s.get(...(params as SQLInputValue[])) as Row | undefined,
    all: (...params: Params) => s.all(...(params as SQLInputValue[])) as Row[],
  };
}

function migrate(db: DB) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
}
