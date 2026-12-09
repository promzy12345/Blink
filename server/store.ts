import crypto from 'node:crypto';
import {
  COVER_PAGE,
  DEFAULT_THEME,
  isTheme,
  type ChatEventType,
  type ChatMode,
  type ChatSummary,
  type CoverMessage,
  type CoverTheme,
  type IncomingMessage,
  type MessageKind,
  type OpenedMessage,
  type OutgoingMessage,
  type OutgoingStatus,
  type PublicUser,
  type RevealedText,
  type Thread,
} from '../shared/protocol.js';
import { statement, transaction, type DB } from './db.js';

interface UserRow {
  id: string;
  username: string;
  recovery_hash: string;
  code_hash: string | null;
  created_at: number;
  last_seen_at: number | null;
}

interface ChatRow {
  id: string;
  user_a: string;
  user_b: string;
  created_at: number;
  last_activity_at: number;
  last_event_type: ChatEventType | null;
  last_event_user: string | null;
  last_event_at: number | null;
  mode: ChatMode;
  mode_by: string | null;
  mode_at: number | null;
  theme_a: string | null;
  theme_b: string | null;
  next_seq: number;
}

interface MessageRow {
  id: string;
  chat_id: string;
  sender_id: string;
  recipient_id: string;
  client_id: string;
  body: string;
  created_at: number;
  delivered_at: number | null;
  opened_at: number | null;
  expires_at: number;
  kind: MessageKind;
  seq: number;
  reply: number;
  seen_at: number | null;
  read_at: number | null;
}

type CoverRow = Pick<
  MessageRow,
  'id' | 'client_id' | 'sender_id' | 'created_at' | 'seq' | 'reply' | 'delivered_at' | 'read_at'
>;

interface SummaryRow {
  id: string;
  last_activity_at: number;
  last_event_type: ChatEventType | null;
  last_event_user: string | null;
  last_event_at: number | null;
  mode: ChatMode;
  mode_by: string | null;
  my_theme: string | null;
  peer_id: string;
  peer_username: string;
  unread: number;
  pending_out: number;
  out_status: OutgoingStatus | null;
  last_id: string | null;
  last_seq: number | null;
  last_kind: MessageKind | null;
  last_reply: number | null;
  last_sender: string | null;
  last_at: number | null;
  last_delivered: number | null;
  last_read: number | null;
}

/** Just enough of a message to route notifications. Never includes the text. */
export interface MessageRef {
  id: string;
  chat_id: string;
  sender_id: string;
  recipient_id: string;
}

export interface StoredUser extends PublicUser {
  recoveryHash: string;
  codeHash: string | null;
  lastSeenAt: number | null;
}

export type OpenResult =
  | { ok: true; message: OpenedMessage; first: boolean; senderId: string }
  | { ok: false };

export type Store = ReturnType<typeof createStore>;

const SESSION_TOUCH_MS = 60 * 60 * 1000;
/** Cover messages are kept until someone deletes them. */
const FOREVER = 8_640_000_000_000_000;

const summarySql = (where: string) => `
  SELECT c.id, c.last_activity_at, c.last_event_type, c.last_event_user, c.last_event_at, c.mode, c.mode_by,
         CASE WHEN c.user_a = @me THEN c.theme_a ELSE c.theme_b END AS my_theme,
         p.id AS peer_id, p.username AS peer_username,
         (SELECT COUNT(*) FROM messages m
            WHERE m.chat_id = c.id AND m.recipient_id = @me
              AND ((m.kind = 'vanish' AND m.opened_at IS NULL) OR (m.kind = 'cover' AND m.seen_at IS NULL))) AS unread,
         (SELECT COUNT(*) FROM messages m
            WHERE m.chat_id = c.id AND m.sender_id = @me AND m.kind = 'vanish' AND m.opened_at IS NULL) AS pending_out,
         (SELECT CASE WHEN m.delivered_at IS NULL THEN 'sent' ELSE 'delivered' END FROM messages m
            WHERE m.chat_id = c.id AND m.sender_id = @me AND m.kind = 'vanish' AND m.opened_at IS NULL
            ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS out_status,
         lm.id AS last_id, lm.seq AS last_seq, lm.kind AS last_kind, lm.reply AS last_reply,
         lm.sender_id AS last_sender, lm.created_at AS last_at, lm.delivered_at AS last_delivered, lm.read_at AS last_read
  FROM chats c
  JOIN users p ON p.id = CASE WHEN c.user_a = @me THEN c.user_b ELSE c.user_a END
  LEFT JOIN messages lm ON lm.id = (
    SELECT m.id FROM messages m
    WHERE m.chat_id = c.id AND (m.kind = 'cover' OR m.opened_at IS NULL)
    ORDER BY m.seq DESC, m.created_at DESC LIMIT 1
  )
  WHERE ${where}`;

const statusOf = (r: { delivered_at: number | null; read_at: number | null }): OutgoingStatus =>
  r.read_at ? 'read' : r.delivered_at ? 'delivered' : 'sent';

export function createStore(db: DB, opts: { messageTtlMs: number; openGraceMs: number }) {
  const q = {
    insertUser: statement(db, 'INSERT INTO users (id, username, recovery_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)'),
    userByName: statement<UserRow>(db, 'SELECT * FROM users WHERE username = ?'),
    userById: statement<UserRow>(db, 'SELECT * FROM users WHERE id = ?'),
    setRecovery: statement(db, 'UPDATE users SET recovery_hash = ? WHERE id = ?'),
    setCode: statement(db, 'UPDATE users SET code_hash = ? WHERE id = ?'),
    setLastSeen: statement(db, 'UPDATE users SET last_seen_at = ? WHERE id = ?'),
    search: statement<PublicUser>(
      db,
      `SELECT id, username FROM users
       WHERE instr(username, ?) > 0 AND id <> ?
       ORDER BY instr(username, ?) = 1 DESC, length(username), username
       LIMIT 20`,
    ),

    insertSession: statement(db, 'INSERT INTO sessions (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)'),
    sessionUser: statement<UserRow & { last_used_at: number }>(
      db,
      'SELECT u.*, s.last_used_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
    ),
    touchSession: statement(db, 'UPDATE sessions SET last_used_at = ? WHERE token_hash = ?'),
    deleteSession: statement(db, 'DELETE FROM sessions WHERE token_hash = ?'),

    chatByPair: statement<ChatRow>(db, 'SELECT * FROM chats WHERE user_a = ? AND user_b = ?'),
    insertChat: statement(db, 'INSERT INTO chats (id, user_a, user_b, created_at, last_activity_at) VALUES (?, ?, ?, ?, ?)'),
    touchChat: statement(
      db,
      `UPDATE chats SET last_activity_at = ?, last_event_type = 'message', last_event_user = ?, last_event_at = ?
       WHERE id = ?`,
    ),
    nextSeq: statement<{ seq: number }>(db, 'UPDATE chats SET next_seq = next_seq + 1 WHERE id = ? RETURNING next_seq - 1 AS seq'),
    setChatEvent: statement(db, 'UPDATE chats SET last_event_type = ?, last_event_user = ?, last_event_at = ? WHERE id = ?'),
    markChatExpired: statement(
      db,
      `UPDATE chats SET last_event_type = 'expired', last_event_at = ?
       WHERE id = ? AND last_event_type = 'message' AND last_event_user = ?`,
    ),
    setMode: statement(db, 'UPDATE chats SET mode = ?, mode_by = ?, mode_at = ? WHERE id = ?'),
    setThemeA: statement(db, 'UPDATE chats SET theme_a = ? WHERE id = ?'),
    setThemeB: statement(db, 'UPDATE chats SET theme_b = ? WHERE id = ?'),
    listChats: statement<SummaryRow>(db, summarySql('(c.user_a = @me OR c.user_b = @me) ORDER BY c.last_activity_at DESC LIMIT 500')),
    chatSummary: statement<SummaryRow>(db, summarySql('c.id = @chat AND (c.user_a = @me OR c.user_b = @me)')),

    insertMessage: statement(
      db,
      `INSERT INTO messages (id, chat_id, sender_id, recipient_id, client_id, body, created_at, expires_at, kind, seq, reply)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    messageById: statement<MessageRow>(db, 'SELECT * FROM messages WHERE id = ?'),
    messageByClient: statement<MessageRow>(db, 'SELECT * FROM messages WHERE sender_id = ? AND client_id = ?'),
    lastSender: statement<{ sender_id: string }>(
      db,
      'SELECT sender_id FROM messages WHERE chat_id = ? ORDER BY seq DESC, created_at DESC LIMIT 1',
    ),
    pendingBetween: statement<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM messages
       WHERE sender_id = ? AND recipient_id = ? AND kind = 'vanish' AND opened_at IS NULL`,
    ),
    vanishThread: statement<MessageRow>(
      db,
      `SELECT * FROM messages WHERE chat_id = ? AND kind = 'vanish' AND opened_at IS NULL ORDER BY created_at, rowid`,
    ),
    coverThread: statement<CoverRow>(
      db,
      `SELECT id, client_id, sender_id, created_at, seq, reply, delivered_at, read_at FROM messages
       WHERE chat_id = ? AND kind = 'cover' ORDER BY seq DESC LIMIT ?`,
    ),
    coverTexts: statement<RevealedText>(
      db,
      `SELECT id, body FROM messages WHERE chat_id = ? AND kind = 'cover' ORDER BY seq DESC LIMIT ?`,
    ),
    coverText: statement<RevealedText>(db, `SELECT id, body FROM messages WHERE id = ? AND chat_id = ? AND kind = 'cover'`),
    markSeen: statement(
      db,
      `UPDATE messages SET seen_at = ?
       WHERE chat_id = ? AND recipient_id = ? AND kind = 'cover' AND seen_at IS NULL`,
    ),
    markRead: statement<MessageRef>(
      db,
      `UPDATE messages SET read_at = ?, seen_at = COALESCE(seen_at, ?)
       WHERE chat_id = ? AND recipient_id = ? AND kind = 'cover' AND read_at IS NULL
       RETURNING id, chat_id, sender_id, recipient_id`,
    ),
    markOpened: statement(
      db,
      'UPDATE messages SET opened_at = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND opened_at IS NULL',
    ),
    markDeliveredOne: statement<MessageRef>(
      db,
      `UPDATE messages SET delivered_at = ?
       WHERE id = ? AND recipient_id = ? AND delivered_at IS NULL AND opened_at IS NULL
       RETURNING id, chat_id, sender_id, recipient_id`,
    ),
    markDeliveredAll: statement<MessageRef>(
      db,
      `UPDATE messages SET delivered_at = ?
       WHERE recipient_id = ? AND delivered_at IS NULL AND opened_at IS NULL
       RETURNING id, chat_id, sender_id, recipient_id`,
    ),
    deleteOpened: statement(db, `DELETE FROM messages WHERE kind = 'vanish' AND opened_at IS NOT NULL AND opened_at <= ?`),
    deleteExpired: statement<MessageRef>(
      db,
      `DELETE FROM messages WHERE kind = 'vanish' AND opened_at IS NULL AND expires_at <= ?
       RETURNING id, chat_id, sender_id, recipient_id`,
    ),

    insertIcon: statement(db, 'INSERT INTO icons (id, user_id, label, png512, png192, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    iconById: statement<{ id: string; label: string; png512: Uint8Array; png192: Uint8Array }>(
      db,
      'SELECT id, label, png512, png192 FROM icons WHERE id = ?',
    ),
    pruneIcons: statement(
      db,
      `DELETE FROM icons WHERE user_id = ? AND id NOT IN
         (SELECT id FROM icons WHERE user_id = ? ORDER BY created_at DESC LIMIT 3)`,
    ),
  };

  const toStoredUser = (r: UserRow): StoredUser => ({
    id: r.id,
    username: r.username,
    recoveryHash: r.recovery_hash,
    codeHash: r.code_hash,
    lastSeenAt: r.last_seen_at,
  });

  const toSummary = (r: SummaryRow, me: string): ChatSummary => ({
    id: r.id,
    peer: { id: r.peer_id, username: r.peer_username },
    lastActivityAt: r.last_activity_at,
    unread: r.unread,
    pendingOut: r.pending_out,
    outStatus: r.out_status,
    lastEvent:
      r.last_event_type && r.last_event_at !== null
        ? { type: r.last_event_type, byMe: r.last_event_user === me, at: r.last_event_at }
        : null,
    mode: r.mode,
    theme: isTheme(r.my_theme) ? r.my_theme : DEFAULT_THEME,
    modeBy: r.mode_by ? (r.mode_by === me ? 'me' : 'peer') : null,
    last:
      r.last_id && r.last_kind && r.last_at !== null
        ? {
            id: r.last_id,
            seq: r.last_seq ?? 0,
            kind: r.last_kind,
            reply: r.last_reply === 1,
            fromMe: r.last_sender === me,
            at: r.last_at,
            status: statusOf({ delivered_at: r.last_delivered, read_at: r.last_read }),
          }
        : null,
  });

  const toOutgoing = (r: MessageRow): OutgoingMessage => ({
    id: r.id,
    clientId: r.client_id,
    chatId: r.chat_id,
    toId: r.recipient_id,
    createdAt: r.created_at,
    kind: r.kind,
    seq: r.seq,
    reply: r.reply === 1,
    status: statusOf(r),
    // Cover text is only handed out with the code, even to the sender's other devices.
    ...(r.kind === 'vanish' ? { body: r.body } : {}),
  });

  const toIncoming = (r: MessageRow, fromUsername: string): IncomingMessage => ({
    id: r.id,
    chatId: r.chat_id,
    fromId: r.sender_id,
    fromUsername,
    createdAt: r.created_at,
    kind: r.kind,
    seq: r.seq,
    reply: r.reply === 1,
  });

  const toOpened = (r: MessageRow): OpenedMessage => ({
    id: r.id,
    chatId: r.chat_id,
    fromId: r.sender_id,
    body: r.body,
    createdAt: r.created_at,
  });

  const pair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

  function findChat(a: string, b: string): ChatRow | undefined {
    const [x, y] = pair(a, b);
    return q.chatByPair.get(x, y);
  }

  function getOrCreateChat(a: string, b: string, now: number): ChatRow {
    const existing = findChat(a, b);
    if (existing) return existing;
    const [x, y] = pair(a, b);
    q.insertChat.run(crypto.randomUUID(), x, y, now, now);
    return q.chatByPair.get(x, y)!;
  }

  function chatSummary(chatId: string, me: string): ChatSummary | null {
    const r = q.chatSummary.get({ me, chat: chatId });
    return r ? toSummary(r, me) : null;
  }

  const sendTx = transaction(
    db,
    (p: { senderId: string; recipientId: string; body: string; clientId: string; now: number }) => {
      // Same clientId again means the client retried after a dropped response: return the original.
      const existing = q.messageByClient.get(p.senderId, p.clientId);
      if (existing) return { row: existing, created: false };
      const chat = getOrCreateChat(p.senderId, p.recipientId, p.now);
      const previous = q.lastSender.get(chat.id);
      const reply = previous ? previous.sender_id !== p.senderId : false;
      const { seq } = q.nextSeq.get(chat.id)!;
      // The chat's mode at the moment of sending decides what kind of message this is.
      const kind: MessageKind = chat.mode === 'cover' ? 'cover' : 'vanish';
      const expires = kind === 'cover' ? FOREVER : p.now + opts.messageTtlMs;
      const id = crypto.randomUUID();
      q.insertMessage.run(id, chat.id, p.senderId, p.recipientId, p.clientId, p.body, p.now, expires, kind, seq, reply ? 1 : 0);
      q.touchChat.run(p.now, p.senderId, p.now, chat.id);
      return { row: q.messageById.get(id)!, created: true };
    },
  );

  const openTx = transaction(db, (me: string, id: string, now: number): OpenResult => {
    const r = q.messageById.get(id);
    if (!r || r.recipient_id !== me || r.kind !== 'vanish') return { ok: false };
    if (r.opened_at !== null) {
      // A retry right after opening (e.g. the response was lost on a bad network) gets the same text.
      // After the grace window the row is gone for good.
      return now - r.opened_at <= opts.openGraceMs
        ? { ok: true, message: toOpened(r), first: false, senderId: r.sender_id }
        : { ok: false };
    }
    q.markOpened.run(now, now, id);
    q.setChatEvent.run('opened', me, now, r.chat_id);
    return { ok: true, message: toOpened(r), first: true, senderId: r.sender_id };
  });

  const deliveredTx = transaction(db, (me: string, ids: string[], now: number) => {
    const out: MessageRef[] = [];
    for (const id of ids) {
      const row = q.markDeliveredOne.get(now, id, me);
      if (row) out.push(row);
    }
    return out;
  });

  const sweepTx = transaction(db, (now: number) => {
    q.deleteOpened.run(now - opts.openGraceMs);
    const expired = q.deleteExpired.all(now);
    for (const e of expired) q.markChatExpired.run(now, e.chat_id, e.sender_id);
    return expired;
  });

  const modeTx = transaction(db, (me: string, peerId: string, mode: ChatMode, theme: CoverTheme | null, now: number) => {
    const chat = getOrCreateChat(me, peerId, now);
    const iAmA = chat.user_a === me;
    q.setMode.run(mode, me, now, chat.id);
    if (theme) {
      (iAmA ? q.setThemeA : q.setThemeB).run(theme, chat.id);
      // The other person starts with the same disguise; they can pick their own.
      if (!(iAmA ? chat.theme_b : chat.theme_a)) (iAmA ? q.setThemeB : q.setThemeA).run(theme, chat.id);
    }
    return chat.id;
  });

  const themeTx = transaction(db, (me: string, peerId: string, theme: CoverTheme, now: number) => {
    const chat = getOrCreateChat(me, peerId, now);
    (chat.user_a === me ? q.setThemeA : q.setThemeB).run(theme, chat.id);
    return chat.id;
  });

  const iconTx = transaction(db, (userId: string, label: string, png512: Buffer, png192: Buffer, now: number) => {
    const id = crypto.randomBytes(12).toString('base64url');
    q.insertIcon.run(id, userId, label, png512, png192, now);
    q.pruneIcons.run(userId, userId);
    return id;
  });

  return {
    createUser(username: string, recoveryHash: string): PublicUser {
      const id = crypto.randomUUID();
      const now = Date.now();
      q.insertUser.run(id, username, recoveryHash, now, now);
      return { id, username };
    },

    userByName(username: string): StoredUser | null {
      const r = q.userByName.get(username);
      return r ? toStoredUser(r) : null;
    },

    userById(id: string): StoredUser | null {
      const r = q.userById.get(id);
      return r ? toStoredUser(r) : null;
    },

    setRecoveryHash(userId: string, hash: string) {
      q.setRecovery.run(hash, userId);
    },

    setCodeHash(userId: string, hash: string) {
      q.setCode.run(hash, userId);
    },

    setLastSeen(userId: string, at: number) {
      q.setLastSeen.run(at, userId);
    },

    searchUsers(query: string, excludeId: string): PublicUser[] {
      return q.search.all(query, excludeId, query).map((u) => ({ id: u.id, username: u.username }));
    },

    createSession(userId: string, tokenHash: string) {
      const now = Date.now();
      q.insertSession.run(tokenHash, userId, now, now);
    },

    userForToken(tokenHash: string): PublicUser | null {
      const r = q.sessionUser.get(tokenHash);
      if (!r) return null;
      const now = Date.now();
      if (now - r.last_used_at > SESSION_TOUCH_MS) q.touchSession.run(now, tokenHash);
      return { id: r.id, username: r.username };
    },

    deleteSession(tokenHash: string) {
      q.deleteSession.run(tokenHash);
    },

    listChats(me: string): ChatSummary[] {
      return q.listChats.all({ me }).map((r) => toSummary(r, me));
    },

    chatSummary,

    chatWith(me: string, peerId: string): { id: string } | null {
      const chat = findChat(me, peerId);
      return chat ? { id: chat.id } : null;
    },

    /** Everything between me and peerId. Incoming vanishing messages and all cover messages come without text. */
    thread(me: string, peerId: string): Thread | null {
      const peer = q.userById.get(peerId);
      if (!peer) return null;
      const who = { id: peer.id, username: peer.username };
      const chat = findChat(me, peerId);
      if (!chat) return { peer: who, chat: null, incoming: [], outgoing: [], cover: [] };
      const vanish = q.vanishThread.all(chat.id);
      const cover: CoverMessage[] = q
        .coverThread.all(chat.id, COVER_PAGE)
        .reverse()
        .map((r) => ({
          id: r.id,
          clientId: r.sender_id === me ? r.client_id : null,
          fromId: r.sender_id,
          createdAt: r.created_at,
          seq: r.seq,
          reply: r.reply === 1,
          status: statusOf(r),
        }));
      return {
        peer: who,
        chat: chatSummary(chat.id, me),
        incoming: vanish.filter((r) => r.recipient_id === me).map((r) => toIncoming(r, peer.username)),
        outgoing: vanish.filter((r) => r.sender_id === me).map(toOutgoing),
        cover,
      };
    },

    pendingBetween(senderId: string, recipientId: string): number {
      return q.pendingBetween.get(senderId, recipientId)?.n ?? 0;
    },

    sendMessage(p: { senderId: string; recipientId: string; body: string; clientId: string }) {
      const { row, created } = sendTx({ ...p, now: Date.now() });
      return { message: toOutgoing(row), created };
    },

    openMessage(me: string, id: string, now = Date.now()): OpenResult {
      return openTx(me, id, now);
    },

    markDelivered(me: string, ids: string[], now = Date.now()): MessageRef[] {
      return ids.length ? deliveredTx(me, ids, now) : [];
    },

    markAllDelivered(me: string, now = Date.now()): MessageRef[] {
      return q.markDeliveredAll.all(now, me);
    },

    /** The chat was looked at: its cover messages no longer count as unread. Returns how many changed. */
    markCoverSeen(me: string, chatId: string, now = Date.now()): number {
      return Number(q.markSeen.run(now, chatId, me).changes);
    },

    /** Real text of the newest cover messages in a chat. Only call after the code was checked. */
    coverTexts(chatId: string, limit = COVER_PAGE): RevealedText[] {
      return q.coverTexts.all(chatId, limit).reverse().map((r) => ({ id: r.id, body: r.body }));
    },

    coverTextsById(chatId: string, ids: string[]): RevealedText[] {
      const out: RevealedText[] = [];
      for (const id of ids) {
        const r = q.coverText.get(id, chatId);
        if (r) out.push({ id: r.id, body: r.body });
      }
      return out;
    },

    /** The real owner has read the chat: the sender's ticks turn blue. */
    markCoverRead(me: string, chatId: string, now = Date.now()): MessageRef[] {
      return q.markRead.all(now, now, chatId, me);
    },

    setChatMode(me: string, peerId: string, mode: ChatMode, theme: CoverTheme | null): string {
      return modeTx(me, peerId, mode, theme, Date.now());
    },

    setChatTheme(me: string, peerId: string, theme: CoverTheme): string {
      return themeTx(me, peerId, theme, Date.now());
    },

    saveIcon(userId: string, label: string, png512: Buffer, png192: Buffer): string {
      return iconTx(userId, label, png512, png192, Date.now());
    },

    icon(id: string) {
      return q.iconById.get(id) ?? null;
    },

    /** Deletes opened vanishing messages past the grace window and unopened ones past their TTL. */
    sweep(now = Date.now()): MessageRef[] {
      return sweepTx(now);
    },
  };
}
