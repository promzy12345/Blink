import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { redact } from '../server/db/mongo.ts';
import { ensureDevKey } from '../server/devkey.ts';
import { parseKey } from '../server/security.ts';
import { SPECS } from '../server/db/schema.ts';
import { GOOD_PASSWORD, clientId, startServer, type TestServer } from './helpers/testServer.ts';

let t: TestServer;
before(async () => {
  t = await startServer();
});
after(() => t.stop());

const specOf = (name: string) => SPECS.find((s) => s.name === name)!;
const indexOf = (collection: string, name: string) => specOf(collection).indexes.find((i) => i.name === name);

describe('collections and indexes', () => {
  test('every collection from the design exists, with a validator', () => {
    for (const name of ['users', 'sessions', 'devices', 'chats', 'messages', 'deviceChatPreferences']) {
      const spec = specOf(name);
      assert.ok(spec, `${name} is defined`);
      assert.ok(spec.validator?.$jsonSchema, `${name} has database-level validation`);
    }
  });

  test('usernames are unique at the database level, case-insensitively (stored normalized)', () => {
    const idx = indexOf('users', 'normalizedUsername_unique')!;
    assert.equal(idx.unique, true);
    assert.deepEqual(idx.key, { normalizedUsername: 1 });
  });

  test('indexes exist for sessions, messages and conversations; expiry has a TTL index', () => {
    assert.equal(indexOf('sessions', 'tokenHash_unique')?.unique, true, 'session validation by token hash');
    assert.ok(indexOf('sessions', 'user_active'), 'listing a user’s devices');
    assert.equal(indexOf('sessions', 'expiresAt_ttl')?.ttlSeconds, 0, 'sessions expire');
    assert.equal(indexOf('chats', 'pairKey_unique')?.unique, true, 'one conversation per pair');
    assert.ok(indexOf('chats', 'participant_recent'), 'conversation lookup');
    assert.equal(indexOf('messages', 'chat_seq_unique')?.unique, true, 'ordered pagination within a chat');
    assert.equal(indexOf('messages', 'sender_client_unique')?.unique, true, 'idempotent sends');
    assert.ok(indexOf('messages', 'recipient_chat_seq'), 'message retrieval');
    assert.equal(indexOf('messages', 'expiresAt_ttl')?.ttlSeconds, 0, 'message expiry (secondary cleanup)');
    assert.equal(indexOf('deviceChatPreferences', 'user_device_chat_unique')?.unique, true, 'one preference per user + device + chat');
  });

  test('setting up the database twice changes nothing the second time', async () => {
    const first = await t.server.db.ensureSchema();
    assert.equal(first.indexesCreated.length, 0);
    assert.equal(first.collectionsCreated.length, 0);
    const fresh = await startServer();
    try {
      // (a brand new database reports what it created when the server started; a second pass creates nothing)
      const again = await fresh.server.db.ensureSchema();
      assert.deepEqual(again.indexesCreated, []);
    } finally {
      await fresh.stop();
    }
  });

  test('the database itself refuses malformed documents', async () => {
    const users = t.server.db.collection<any>('users');
    const good = {
      _id: 'validator-ok', username: 'validator_ok', normalizedUsername: 'validator_ok', skeleton: 'validatoroo',
      passwordHash: null, recoveryCodeHash: 'scrypt$x', privateCodeHash: null, authVersion: 0, accountStatus: 'active',
      createdAt: new Date(), updatedAt: new Date(), lastSeenAt: null, passwordChangedAt: null,
    };
    await users.insertOne(good);
    await assert.rejects(users.insertOne({ ...good, _id: 'v2', username: 'v2_x', normalizedUsername: 'v2_x', accountStatus: 'banana' }), /validation/i);
    await assert.rejects(users.insertOne({ ...good, _id: 'v3', username: 'ab', normalizedUsername: 'ab' }), /validation/i);
    await assert.rejects(users.insertOne({ ...good, _id: 'v4', username: 'v4_x', normalizedUsername: 'v4_x', authVersion: 'zero' }), /validation/i);
    const { recoveryCodeHash: _omit, ...missing } = good;
    await assert.rejects(users.insertOne({ ...missing, _id: 'v5', username: 'v5_x', normalizedUsername: 'v5_x' }), /validation/i);
    await assert.rejects(users.insertOne({ ...good, _id: 'v6' }), (e: any) => e.name === 'DuplicateKeyError', 'a second "validator_ok" is a duplicate');
  });

  test('a message document must have the sealed shape and per-person states', async () => {
    const messages = t.server.db.collection<any>('messages');
    const bad = { _id: 'm-bad', chatId: 'c', seq: 1, clientId: 'client-id-0001', senderId: 'a', recipientId: 'b', reply: false, createdAt: new Date(), payload: 'plain text!', expiresAt: null, recipientStates: {}, deletionStatus: 'active' };
    await assert.rejects(messages.insertOne(bad), /validation/i);
  });
});

describe('when the database is unreachable', () => {
  test('the API says so plainly (503), never invents an empty database, and recovers by itself', async () => {
    const a = await t.register('outage_a');
    const b = await t.register('outage_b');
    const kept = await t.api('POST', '/messages', a.session.token, { toId: b.session.user.id, body: 'written before the outage', clientId: clientId() });
    assert.equal(kept.status, 201);

    t.testDb.setDown!(true);
    const health = await fetch(`${t.base}/healthz`);
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { ok: false, database: 'down' });

    const me = await t.api('GET', '/me', a.session.token);
    assert.equal(me.status, 503);
    assert.equal(me.data.reason, 'unavailable');
    assert.match(me.data.error, /data is safe|safe/i);
    const login = await t.login('outage_a');
    assert.equal(login.status, 503, 'a sign-in during an outage is an error, not "wrong password"');
    const reg = await t.api('POST', '/register', undefined, { username: 'outage_new', password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD });
    assert.equal(reg.status, 503);
    assert.equal((await t.api('POST', '/messages', a.session.token, { toId: b.session.user.id, body: 'x', clientId: clientId() })).status, 503);

    t.testDb.setDown!(false);
    assert.equal((await fetch(`${t.base}/healthz`)).status, 200);
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 200, 'the same session works again: nobody was signed out');
    const thread = await t.api('GET', `/chats/${b.session.user.id}`, a.session.token);
    assert.equal(thread.data.outgoing.length, 1, 'the message from before is intact');
    assert.equal(thread.data.outgoing[0].body, 'written before the outage');
    assert.equal((await t.login('outage_new')).status, 401, 'the sign-up that failed during the outage did not half-happen');
  });

  test('a broken request is reported without exposing details', async () => {
    const res = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":' });
    assert.equal(res.status, 400);
    const huge = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(40_000) }) });
    assert.equal(huge.status, 413);
    assert.equal(JSON.stringify(await huge.json()).includes('node_modules'), false);
  });
});

describe('Blink never falls back to another database', () => {
  test('the server code does not use SQLite or any local database file', () => {
    const files = fs.readdirSync('server', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    for (const file of files) {
      const text = fs.readFileSync(path.join('server', file), 'utf8');
      assert.equal(/node:sqlite|better-sqlite|sqlite3|DatabaseSync/.test(text), false, `${file} must not use SQLite`);
    }
    assert.equal(/"(better-sqlite3|sqlite3|sql\.js)"/.test(fs.readFileSync('package.json', 'utf8')), false);
  });

  /** Starts the real entry point with a given environment and returns what happened. */
  function boot(env: Record<string, string>, ms = 20_000) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'blink-boot-'));
    // tsx is given by absolute path because the server is started from an empty temp folder.
    const tsx = pathToFileURL(path.resolve('node_modules/tsx/dist/loader.mjs')).href;
    const result = spawnSync(process.execPath, ['--import', tsx, path.resolve('server/index.ts')], {
      cwd,
      env: { PATH: process.env.PATH ?? '', NODE_PATH: path.resolve('node_modules'), ...env },
      encoding: 'utf8',
      timeout: ms,
    });
    return { ...result, cwd, out: `${result.stdout}\n${result.stderr}` };
  }

  test('without MONGO_URI it stops with a clear message and creates no database file', () => {
    const r = boot({ DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') });
    assert.equal(r.status, 1);
    assert.match(r.out, /MONGO_URI is not set/);
    assert.match(r.out, /will not fall back/i);
    assert.deepEqual(fs.readdirSync(r.cwd), [], 'nothing was written to disk');
  });

  test('in production, without the data key it stops too (a lost key would make every message unreadable)', () => {
    const r = boot({ MONGO_URI: 'mongodb://127.0.0.1:1/blink', NODE_ENV: 'production' });
    assert.equal(r.status, 1);
    assert.match(r.out, /DATA_ENCRYPTION_KEY is not set/);
    assert.deepEqual(fs.readdirSync(r.cwd), [], 'no key file is invented in production');
  });

  test('when MongoDB cannot be reached it stops with an error that does not contain the password', () => {
    const secret = 'S3cretPassw0rdThatMustNeverAppear';
    const r = boot(
      {
        MONGO_URI: `mongodb://blinkuser:${secret}@127.0.0.1:1/blink`,
        DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
        MONGO_CONNECT_ATTEMPTS: '1',
        MONGO_TIMEOUT_MS: '1000',
      },
      30_000,
    );
    assert.equal(r.status, 1);
    assert.match(r.out, /cannot reach MongoDB/i);
    assert.match(r.out, /Nothing was changed/);
    assert.equal(r.out.includes(secret), false, 'the password is never printed');
    assert.equal(r.out.includes('blinkuser'), false, 'neither is the username');
    assert.deepEqual(fs.readdirSync(r.cwd), [], 'no fallback file was created');
  });

  test('error text is scrubbed of connection strings and credentials', () => {
    const uri = 'mongodb+srv://someone:hunter2hunter2@cluster0.example.mongodb.net/blink';
    const text = `connection to ${uri} failed: bad auth for user someone with hunter2hunter2`;
    const clean = redact(text, uri);
    assert.equal(clean.includes('hunter2hunter2'), false);
    assert.equal(clean.includes('someone'), false);
    assert.equal(clean.includes('cluster0.example'), false);
  });
});

describe('secrets in the repository', () => {
  const tracked = () =>
    fs
      .readdirSync('.', { recursive: true, encoding: 'utf8' })
      .filter((f) => !/^(node_modules|dist|\.git|android\/(app\/build|build|\.gradle)|data)(\/|$)/.test(f))
      .filter((f) => fs.statSync(f).isFile() && !/\.(png|jpg|ico|jar|keystore|jks|webp|woff2?)$/.test(f));

  test('no connection string with a password is written anywhere in the project', () => {
    for (const file of tracked()) {
      if (file === '.env' || file === '.env.local') continue; // local, git-ignored
      if (file.startsWith('tests/database.test.ts')) continue;
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(/mongodb(\+srv)?:\/\/[^\s:@/<'"]+:[^\s@<'"]+@/.test(text), false, `${file} contains a connection string with credentials`);
    }
  });

  test('.env.example has placeholders only, and .gitignore keeps real secrets out', () => {
    const example = fs.readFileSync('.env.example', 'utf8');
    assert.match(example, /MONGO_URI=/);
    assert.match(example, /^MONGO_URI=mongodb\+srv:\/\/<user>:<password>@/m, 'a placeholder, not a real credential');
    const ignore = fs.readFileSync('.gitignore', 'utf8');
    for (const entry of ['.env', '.env.*', 'node_modules/', 'dist/', '*.db', '*.keystore', '*.jks', 'keystore.properties']) {
      assert.ok(ignore.split('\n').map((l) => l.trim()).includes(entry), `.gitignore lists ${entry}`);
    }
  });
});

describe('local development key', () => {
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blink-key-')), '.env.local');

  test('is created once for local development, kept private, and never printed', () => {
    const file = tmp();
    const env: NodeJS.ProcessEnv = {};
    const logs: string[] = [];
    const original = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(' '));
    try {
      assert.equal(ensureDevKey({ production: false, file, env }), true);
    } finally {
      console.log = original;
    }
    assert.equal(parseKey(env.DATA_ENCRYPTION_KEY!).length, 32);
    assert.match(fs.readFileSync(file, 'utf8'), /^DATA_ENCRYPTION_KEY=\S{43}=$/m);
    assert.equal(fs.statSync(file).mode & 0o077, 0, 'readable by the owner only');
    assert.equal(logs.join('').includes(env.DATA_ENCRYPTION_KEY!), false);
  });

  test('never overwrites an existing key or file, and is not used in production', () => {
    const file = tmp();
    fs.writeFileSync(file, 'MONGO_URI=placeholder', 'utf8');
    assert.equal(ensureDevKey({ production: false, file, env: { DATA_ENCRYPTION_KEY: 'already-set' } }), false);
    assert.equal(ensureDevKey({ production: true, file, env: {} }), false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'MONGO_URI=placeholder');
    assert.equal(ensureDevKey({ production: false, file, env: {} }), true);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith('MONGO_URI=placeholder\n'), 'the existing line is kept');
    assert.equal((text.match(/DATA_ENCRYPTION_KEY=/g) ?? []).length, 1);
  });
});
