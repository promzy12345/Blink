// One-time move of an older Blink database (SQLite) into MongoDB.
//
// What it promises:
//  - The SQLite file is copied to a backup folder first, and is never modified or deleted by this script.
//  - Nothing is written if the move would clash with accounts that already exist in MongoDB.
//  - It cannot be run twice over the same data: once these accounts are in MongoDB it refuses and changes nothing, so
//    messages that were read or deleted since, and sign-ins that were revoked, can never come back.
//  - At the end it checks every collection, and decrypts every migrated message to compare it with the original.
//
// It lives outside server/ on purpose: the running server never touches SQLite.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { COVER_THEMES, DEFAULT_LOCK_MINUTES, DEFAULT_THEME, type CoverTheme } from '../shared/protocol.ts';
import { DuplicateKeyError, type Db } from '../server/db/port.ts';
import type { ChatDoc, DeviceChatPreferenceDoc, DeviceDoc, IconDoc, MessageDoc, SessionDoc, UserDoc } from '../server/db/types.ts';
import type { Vault } from '../server/security.ts';
import { usernameSkeleton } from '../server/usernames.ts';

type Row = Record<string, any>;
type SqliteDb = {
  prepare(sql: string): { all(...p: unknown[]): Row[]; get(...p: unknown[]): Row | undefined };
  close(): void;
};

/** Node's built-in SQLite, used here only to read the old file. Its "experimental" notice is hidden. */
function openSqlite(file: string): SqliteDb {
  const require = createRequire(import.meta.url);
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (text.includes('SQLite is an experimental feature')) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string, o?: object) => SqliteDb };
    return new DatabaseSync(file, { readOnly: true });
  } finally {
    process.emitWarning = original;
  }
}

export interface MigrateOptions {
  sqliteFile: string;
  db: Db;
  vault: Vault;
  backupDir: string;
  dryRun?: boolean;
  now?: number;
  sessionIdleMs?: number;
  sessionMaxMs?: number;
  log?: (message: string) => void;
}

export interface Counts {
  users: number;
  chats: number;
  messages: number;
  sessions: number;
  preferences: number;
  icons: number;
}

export interface MigrateReport {
  dryRun: boolean;
  backupFile: string | null;
  sourceSha256: string;
  sourceUntouched: boolean;
  /** Rows found in the SQLite file. */
  source: Counts;
  /** Documents written by this run. */
  written: Counts;
  /** Documents that were already in MongoDB from an earlier run. */
  alreadyThere: Counts;
  /** Rows deliberately not moved, with the reason. */
  skipped: { openedVanishMessages: number; expiredVanishMessages: number; staleSessions: number; orphans: number };
  /** Messages given a new position number because the old one clashed (only very old messages had none). */
  renumbered: number;
  conflicts: string[];
  problems: string[];
  verified: boolean;
}

const zero = (): Counts => ({ users: 0, chats: 0, messages: 0, sessions: 0, preferences: 0, icons: 0 });
const ts = (v: unknown): Date | null => (typeof v === 'number' && Number.isFinite(v) ? new Date(v) : null);
const theme = (v: unknown): CoverTheme | null => ((COVER_THEMES as readonly string[]).includes(v as string) ? (v as CoverTheme) : null);
const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);
const MAX_SESSIONS_PER_USER = 5;
const DAY = 86_400_000;

/** Copies the database (and its WAL files, if any) into a new folder under `backupDir`. */
function backup(file: string, backupDir: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const dir = path.join(backupDir, `blink-sqlite-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, path.basename(file));
  fs.copyFileSync(file, target);
  for (const suffix of ['-wal', '-shm']) if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, target + suffix);
  return target;
}

export async function migrateSqlite(opts: MigrateOptions): Promise<MigrateReport> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? Date.now();
  const idleMs = opts.sessionIdleMs ?? 30 * DAY;
  const maxMs = opts.sessionMaxMs ?? 180 * DAY;
  const dry = opts.dryRun === true;

  if (!fs.existsSync(opts.sqliteFile)) throw new Error(`There is no database file at ${opts.sqliteFile}`);
  const sourceSha256 = sha256(opts.sqliteFile);

  // 1. Back it up before anything else, and read from the backup, so the original is never opened at all.
  const backupFile = backup(opts.sqliteFile, opts.backupDir, now);
  log(`Backed up to ${backupFile}`);
  const lite = openSqlite(backupFile);

  const report: MigrateReport = {
    dryRun: dry,
    backupFile,
    sourceSha256,
    sourceUntouched: true,
    source: zero(),
    written: zero(),
    alreadyThere: zero(),
    skipped: { openedVanishMessages: 0, expiredVanishMessages: 0, staleSessions: 0, orphans: 0 },
    renumbered: 0,
    conflicts: [],
    problems: [],
    verified: false,
  };

  try {
    const users = lite.prepare('SELECT * FROM users').all();
    const sessions = lite.prepare('SELECT * FROM sessions').all();
    const chats = lite.prepare('SELECT * FROM chats').all();
    const messages = lite.prepare('SELECT * FROM messages ORDER BY created_at, seq').all();
    const icons = lite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='icons'").get()
      ? lite.prepare('SELECT * FROM icons').all()
      : [];
    report.source = { users: users.length, chats: chats.length, messages: messages.length, sessions: sessions.length, preferences: 0, icons: icons.length };
    log(`Found ${users.length} users, ${chats.length} chats, ${messages.length} messages, ${sessions.length} sessions, ${icons.length} icons`);

    const usersColl = opts.db.collection<UserDoc>('users');
    const chatsColl = opts.db.collection<ChatDoc>('chats');
    const msgColl = opts.db.collection<MessageDoc>('messages');
    const sessColl = opts.db.collection<SessionDoc>('sessions');
    const devColl = opts.db.collection<DeviceDoc>('devices');
    const prefColl = opts.db.collection<DeviceChatPreferenceDoc>('deviceChatPreferences');
    const iconColl = opts.db.collection<IconDoc>('icons');

    // 2. Preflight: stop before writing anything if an account in MongoDB already has one of these usernames.
    const userIds = new Set(users.map((u) => String(u.id)));
    let alreadyMigrated = 0;
    for (const u of users) {
      const name = String(u.username);
      if (name.length < 3 || name.length > 20) report.conflicts.push(`Username "${name}" does not fit the new length rules (3 to 20)`);
      const clash = await usersColl.findOne({ normalizedUsername: name.toLowerCase() });
      if (clash && clash._id !== String(u.id)) report.conflicts.push(`The username "${name}" is already used by a different account in MongoDB`);
      else if (clash) alreadyMigrated++;
    }
    if (alreadyMigrated) {
      // Running a second time after Blink has been used would bring back messages that were read or deleted since,
      // and sign-ins that were revoked. So a database that already holds these accounts is never touched again.
      report.alreadyThere.users = alreadyMigrated;
      report.conflicts.push(
        `${alreadyMigrated} of these ${users.length} accounts are already in MongoDB (from an earlier run, or because Blink has been used since). ` +
          'Nothing was changed, so messages that were read or deleted since cannot come back. To migrate again from scratch, use an empty database.',
      );
    }
    if (report.conflicts.length) {
      report.sourceUntouched = sha256(opts.sqliteFile) === sourceSha256;
      return report;
    }

    // Inserts one document. A document that is already there (same _id) counts as done, so reruns are safe.
    // `key` is null for supporting records (a device row follows its session) that are not counted on their own.
    async function put<T extends { _id: string }>(coll: { insertOne(d: T): Promise<void> }, doc: T, key: keyof Counts | null, what: string) {
      if (dry) {
        if (key) report.written[key]++;
        return;
      }
      try {
        await coll.insertOne(doc);
        if (key) report.written[key]++;
      } catch (err) {
        if (err instanceof DuplicateKeyError && err.index === '_id_') {
          if (key) report.alreadyThere[key]++;
        } else {
          report.problems.push(`${what}: ${(err as Error).message}`);
        }
      }
    }

    // 3. Accounts. The recovery code and private code hashes are carried over as they are: the server still
    //    understands the old format, and upgrades each hash the first time its owner uses it.
    for (const u of users) {
      const created = ts(u.created_at) ?? new Date(now);
      await put<UserDoc>(
        usersColl,
        {
          _id: String(u.id),
          username: String(u.username),
          normalizedUsername: String(u.username).toLowerCase(),
          skeleton: usernameSkeleton(String(u.username)),
          passwordHash: null,
          recoveryCodeHash: String(u.recovery_hash),
          privateCodeHash: u.code_hash ? String(u.code_hash) : null,
          authVersion: 0,
          accountStatus: 'active',
          createdAt: created,
          updatedAt: created,
          lastSeenAt: ts(u.last_seen_at),
          passwordChangedAt: null,
        },
        'users',
        `user ${u.username}`,
      );
    }

    // 4. Devices that are still signed in. Their tokens are stored as the same SHA-256 hashes, so people who are
    //    signed in on their phone stay signed in, and they are asked to add a password.
    const liveSessions = new Map<string, Array<{ userId: string; deviceId: string }>>();
    const perUser = new Map<string, Row[]>();
    for (const s of sessions) {
      if (!userIds.has(String(s.user_id))) {
        report.skipped.orphans++;
        continue;
      }
      const list = perUser.get(String(s.user_id)) ?? [];
      list.push(s);
      perUser.set(String(s.user_id), list);
    }
    for (const [userId, list] of perUser) {
      list.sort((a, b) => Number(b.last_used_at) - Number(a.last_used_at));
      for (const [i, s] of list.entries()) {
        const lastUsed = Number(s.last_used_at) || 0;
        if (i >= MAX_SESSIONS_PER_USER || now - lastUsed > idleMs) {
          report.skipped.staleSessions++;
          continue;
        }
        const tokenHash = String(s.token_hash);
        const deviceId = `legacy-${tokenHash.slice(32, 56)}`;
        const created = ts(s.created_at) ?? new Date(lastUsed);
        const last = new Date(lastUsed);
        await put<SessionDoc>(
          sessColl,
          {
            _id: `legacy-${tokenHash.slice(0, 32)}`,
            userId,
            deviceId,
            tokenHash,
            prevTokenHash: null,
            prevValidUntil: null,
            authVersion: 0,
            deviceMetadata: { name: 'Earlier sign-in', type: 'other', app: 'web', browser: null, os: null, ipMasked: null },
            createdAt: created,
            lastActiveAt: last,
            rotatedAt: last,
            expiresAt: new Date(now + idleMs),
            absoluteExpiresAt: new Date(now + maxMs),
            revokedAt: null,
            revokedReason: null,
          },
          'sessions',
          'session',
        );
        await put<DeviceDoc>(
          devColl,
          {
            _id: `legacy-dev-${tokenHash.slice(0, 24)}`,
            userId,
            deviceId,
            deviceName: 'Earlier sign-in',
            platform: 'web',
            browser: null,
            os: null,
            deviceType: 'other',
            firstSeenAt: created,
            lastSeenAt: last,
            revokedAt: null,
          },
          null,
          'device',
        );
        const l = liveSessions.get(userId) ?? [];
        l.push({ userId, deviceId });
        liveSessions.set(userId, l);
      }
    }

    // 5. Chats, with the position counter and the last thing that happened.
    const chatById = new Map<string, Row>();
    const lastSender = new Map<string, string>();
    const maxSeq = new Map<string, number>();
    for (const m of messages) {
      const best = maxSeq.get(String(m.chat_id)) ?? -1;
      if (Number(m.seq) >= best) {
        maxSeq.set(String(m.chat_id), Number(m.seq));
        lastSender.set(String(m.chat_id), String(m.sender_id));
      }
    }
    for (const c of chats) {
      const a = String(c.user_a);
      const b = String(c.user_b);
      if (!userIds.has(a) || !userIds.has(b)) {
        report.skipped.orphans++;
        continue;
      }
      chatById.set(String(c.id), c);
      const eventType = ['message', 'opened', 'expired'].includes(c.last_event_type) ? c.last_event_type : null;
      await put<ChatDoc>(
        chatsColl,
        {
          _id: String(c.id),
          participantIds: a < b ? [a, b] : [b, a],
          pairKey: pairKey(a, b),
          createdAt: ts(c.created_at) ?? new Date(now),
          updatedAt: ts(c.last_activity_at) ?? new Date(now),
          nextSeq: Math.max(Number(c.next_seq) || 1, (maxSeq.get(String(c.id)) ?? 0) + 1),
          lastSenderId: lastSender.get(String(c.id)) ?? null,
          lastEvent: eventType && c.last_event_user ? { type: eventType, userId: String(c.last_event_user), at: ts(c.last_event_at) ?? new Date(now) } : null,
        },
        'chats',
        `chat ${c.id}`,
      );
    }

    // 6. Cover chats: every device that is still signed in keeps the chat in cover mode with its disguise.
    for (const c of chatById.values()) {
      if (c.mode !== 'cover') continue;
      const sides: Array<[string, CoverTheme | null]> = [
        [String(c.user_a), theme(c.theme_a)],
        [String(c.user_b), theme(c.theme_b)],
      ];
      for (const [i, [userId, mine]] of sides.entries()) {
        const chosen = mine ?? sides[1 - i]![1] ?? DEFAULT_THEME;
        for (const device of liveSessions.get(userId) ?? []) {
          await put<DeviceChatPreferenceDoc>(
            prefColl,
            {
              _id: `legacy-pref-${crypto.createHash('sha256').update(`${userId}|${device.deviceId}|${c.id}`).digest('hex').slice(0, 24)}`,
              userId,
              deviceId: device.deviceId,
              chatId: String(c.id),
              mode: 'cover',
              theme: chosen,
              lockPreferences: { inactivityMinutes: DEFAULT_LOCK_MINUTES },
              createdAt: new Date(now),
              updatedAt: new Date(now),
            },
            'preferences',
            'preference',
          );
        }
      }
    }

    // 7. Messages. Read-once messages that were already opened are gone for good (that is the point of Blink), and
    //    ones that ran out of time would be deleted by the cleanup on the first run, so neither is moved.
    //    Kept (cover) messages are moved with their sealed text, for both people.
    const taken = new Map<string, Set<number>>();
    const nextFree = new Map<string, number>();
    const migratedBodies = new Map<string, string>();
    for (const m of messages) {
      const chat = chatById.get(String(m.chat_id));
      if (!chat || !userIds.has(String(m.sender_id)) || !userIds.has(String(m.recipient_id))) {
        report.skipped.orphans++;
        continue;
      }
      const kept = m.kind === 'cover';
      if (!kept && m.opened_at) {
        report.skipped.openedVanishMessages++;
        continue;
      }
      if (!kept && Number(m.expires_at) <= now) {
        report.skipped.expiredVanishMessages++;
        continue;
      }
      const chatId = String(m.chat_id);
      const used = taken.get(chatId) ?? new Set<number>();
      taken.set(chatId, used);
      let seq = Number(m.seq);
      if (!(seq >= 1) || used.has(seq)) {
        // Only the very first version of Blink stored no position. Give such a message the next free one.
        const start = nextFree.get(chatId) ?? Math.max(Number(chat.next_seq) || 1, (maxSeq.get(chatId) ?? 0) + 1);
        seq = start;
        nextFree.set(chatId, start + 1);
        report.renumbered++;
      }
      used.add(seq);
      const id = String(m.id);
      const expires = kept ? null : ts(m.expires_at);
      const copy = (isRecipient: boolean) => ({
        retention: kept ? ('keep' as const) : ('vanish' as const),
        deliveredAt: isRecipient ? ts(m.delivered_at) : null,
        seenAt: isRecipient ? ts(m.seen_at) : null,
        readAt: isRecipient ? ts(m.read_at) : null,
        expiresAt: expires,
        purgedAt: null,
      });
      migratedBodies.set(id, String(m.body));
      await put<MessageDoc>(
        msgColl,
        {
          _id: id,
          chatId,
          seq,
          clientId: String(m.client_id),
          senderId: String(m.sender_id),
          recipientId: String(m.recipient_id),
          reply: Boolean(m.reply),
          createdAt: ts(m.created_at) ?? new Date(now),
          payload: opts.vault.seal(String(m.body), `${id}|${chatId}`),
          expiresAt: expires,
          recipientStates: { sender: copy(false), recipient: copy(true) },
          deletionStatus: 'active',
        },
        'messages',
        `message ${id}`,
      );
    }
    if (report.renumbered && !dry) {
      // Keep each chat's counter ahead of every number handed out.
      for (const [chatId, next] of nextFree) await chatsColl.updateOne({ _id: chatId, nextSeq: { $lt: next } }, { $set: { nextSeq: next } });
    }

    // 8. Icons.
    for (const i of icons) {
      if (!userIds.has(String(i.user_id))) {
        report.skipped.orphans++;
        continue;
      }
      await put<IconDoc>(
        iconColl,
        {
          _id: String(i.id),
          userId: String(i.user_id),
          label: String(i.label ?? ''),
          png512: Buffer.from(i.png512 as Uint8Array).toString('base64'),
          png192: Buffer.from(i.png192 as Uint8Array).toString('base64'),
          createdAt: ts(i.created_at) ?? new Date(now),
        },
        'icons',
        `icon ${i.id}`,
      );
    }

    // 9. Verify. Every account, chat, message and icon must now be in MongoDB, and every message must read back
    //    exactly as it was.
    if (!dry) {
      const has = async (coll: { countDocuments(f: object): Promise<number> }, ids: string[]) =>
        ids.length ? coll.countDocuments({ _id: { $in: ids } }) : 0;
      const wanted = {
        users: users.map((u) => String(u.id)),
        chats: [...chatById.keys()],
        messages: [...migratedBodies.keys()],
        icons: icons.filter((i) => userIds.has(String(i.user_id))).map((i) => String(i.id)),
      };
      for (const [name, coll] of [['users', usersColl], ['chats', chatsColl], ['messages', msgColl], ['icons', iconColl]] as const) {
        const found = await has(coll, wanted[name]);
        if (found !== wanted[name].length) report.problems.push(`${name}: expected ${wanted[name].length} in MongoDB, found ${found}`);
      }
      for (const u of users) {
        const doc = await usersColl.findOne({ _id: String(u.id) });
        if (!doc || doc.username !== u.username || doc.recoveryCodeHash !== u.recovery_hash || doc.privateCodeHash !== (u.code_hash ?? null)) {
          report.problems.push(`user ${u.username}: stored details differ from the original`);
        }
      }
      for (const [id, body] of migratedBodies) {
        const doc = await msgColl.findOne({ _id: id });
        let same = false;
        try {
          same = doc !== null && opts.vault.open(doc.payload, `${doc._id}|${doc.chatId}`) === body;
        } catch {
          same = false;
        }
        if (!same) report.problems.push(`message ${id}: does not read back the same`);
      }
      report.verified = report.problems.length === 0;
    }
    report.sourceUntouched = sha256(opts.sqliteFile) === sourceSha256;
    if (!report.sourceUntouched) report.problems.push('The SQLite file changed while the migration was running');
    return report;
  } finally {
    lite.close();
  }
}
