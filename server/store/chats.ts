import crypto from 'node:crypto';
import {
  COVER_PAGE,
  DEFAULT_LOCK_MINUTES,
  DEFAULT_THEME,
  type ChatPreference,
  type ChatSummary,
  type CoverMessage,
  type IncomingMessage,
  type MessageKind,
  type OpenedMessage,
  type OutgoingMessage,
  type OutgoingStatus,
  type PublicUser,
  type RevealedText,
  type Thread,
} from '../../shared/protocol.js';
import type { Config } from '../config.js';
import { DuplicateKeyError, type Db, type Filter } from '../db/port.js';
import type { ChatDoc, CopyState, DeviceChatPreferenceDoc, IconDoc, MessageDoc, Retention, SessionDoc, UserDoc } from '../db/types.js';
import type { Vault } from '../security.js';

/** Just enough of a message to route notifications. Never includes the text. */
export interface MessageRef {
  id: string;
  chatId: string;
  senderId: string;
  recipientId: string;
  senderRetention: Retention;
  recipientRetention: Retention;
}

/** A message that ran out before it was read. `sender` / `recipient`: whose copy ran out. */
export type ExpiredRef = MessageRef & { sender: boolean; recipient: boolean };

export type OpenResult =
  | { ok: true; message: OpenedMessage; first: boolean; senderId: string; ref: MessageRef }
  | { ok: false };

export type Chats = ReturnType<typeof createChats>;

const R = 'recipientStates.recipient';
const S = 'recipientStates.sender';
const REF_FIELDS = ['_id', 'chatId', 'senderId', 'recipientId', `${S}.retention`, `${R}.retention`];
const LIST_FIELDS = [
  '_id', 'chatId', 'seq', 'clientId', 'senderId', 'recipientId', 'reply', 'createdAt', 'recipientStates',
];

const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);
const peerOf = (chat: Pick<ChatDoc, 'participantIds'>, me: string) => (chat.participantIds[0] === me ? chat.participantIds[1] : chat.participantIds[0]);
const aad = (m: Pick<MessageDoc, '_id' | 'chatId'>) => `${m._id}|${m.chatId}`;
const copy = (retention: Retention, expiresAt: Date | null): CopyState => ({
  retention,
  deliveredAt: null,
  seenAt: null,
  readAt: null,
  expiresAt,
  purgedAt: null,
});

// What each person can see, by role. "vanish" copies follow the read-once flow; "keep" copies belong to the cover.
const incomingVanish = (chatId: string, me: string): Filter => ({
  chatId, recipientId: me, [`${R}.retention`]: 'vanish', [`${R}.readAt`]: null, [`${R}.purgedAt`]: null,
});
const outgoingVanish = (chatId: string, me: string): Filter => ({
  chatId, senderId: me, [`${S}.retention`]: 'vanish', [`${S}.purgedAt`]: null, [`${R}.readAt`]: null,
});
const keptIn = (chatId: string, me: string): Filter => ({
  chatId, recipientId: me, [`${R}.retention`]: 'keep', [`${R}.purgedAt`]: null,
});
const keptOut = (chatId: string, me: string): Filter => ({
  chatId, senderId: me, [`${S}.retention`]: 'keep', [`${S}.purgedAt`]: null,
});

const statusOf = (m: Pick<MessageDoc, 'recipientStates'>): OutgoingStatus =>
  m.recipientStates.recipient.readAt ? 'read' : m.recipientStates.recipient.deliveredAt ? 'delivered' : 'sent';

const defaults = (): ChatPreference => ({ mode: 'vanish', theme: DEFAULT_THEME, lockMinutes: DEFAULT_LOCK_MINUTES });
export const preferenceView = (d: DeviceChatPreferenceDoc | null | undefined): ChatPreference =>
  d ? { mode: d.mode, theme: d.theme, lockMinutes: d.lockPreferences.inactivityMinutes } : defaults();

export function createChats(db: Db, config: Config, vault: Vault) {
  const users = db.collection<UserDoc>('users');
  const sessions = db.collection<SessionDoc>('sessions');
  const chats = db.collection<ChatDoc>('chats');
  const messages = db.collection<MessageDoc>('messages');
  const prefs = db.collection<DeviceChatPreferenceDoc>('deviceChatPreferences');
  const icons = db.collection<IconDoc>('icons');

  const toRef = (m: MessageDoc): MessageRef => ({
    id: m._id,
    chatId: m.chatId,
    senderId: m.senderId,
    recipientId: m.recipientId,
    senderRetention: m.recipientStates.sender.retention,
    recipientRetention: m.recipientStates.recipient.retention,
  });

  const toOutgoing = (m: MessageDoc, kind: MessageKind, withBody = true): OutgoingMessage => ({
    id: m._id,
    clientId: m.clientId,
    chatId: m.chatId,
    toId: m.recipientId,
    createdAt: m.createdAt.getTime(),
    kind,
    seq: m.seq,
    reply: m.reply,
    status: statusOf(m),
    // Kept text only leaves the server with the private code, even for the sender's other devices.
    // A device that keeps this chat behind a cover gets the text of its pending messages only after unlocking.
    ...(kind === 'vanish' && withBody ? { body: vault.open(m.payload, aad(m)) } : {}),
  });

  const toIncoming = (m: MessageDoc, fromUsername: string): IncomingMessage => ({
    id: m._id,
    chatId: m.chatId,
    fromId: m.senderId,
    fromUsername,
    createdAt: m.createdAt.getTime(),
    kind: m.recipientStates.recipient.retention === 'keep' ? 'cover' : 'vanish',
    seq: m.seq,
    reply: m.reply,
  });

  const toOpened = (m: MessageDoc): OpenedMessage => ({
    id: m._id,
    chatId: m.chatId,
    fromId: m.senderId,
    body: vault.open(m.payload, aad(m)),
    createdAt: m.createdAt.getTime(),
  });

  // ---------- chats ----------

  const findChat = (a: string, b: string) => chats.findOne({ pairKey: pairKey(a, b) });

  async function getOrCreateChat(a: string, b: string, now: Date): Promise<ChatDoc> {
    const existing = await findChat(a, b);
    if (existing) return existing;
    const doc: ChatDoc = {
      _id: crypto.randomUUID(),
      participantIds: a < b ? [a, b] : [b, a],
      pairKey: pairKey(a, b),
      createdAt: now,
      updatedAt: now,
      nextSeq: 1,
      lastSenderId: null,
      lastEvent: null,
    };
    try {
      await chats.insertOne(doc);
      return doc;
    } catch (err) {
      if (!(err instanceof DuplicateKeyError)) throw err;
      return (await findChat(a, b))!;
    }
  }

  // ---------- per-device preferences ----------

  async function devicePreference(userId: string, deviceId: string, chatId: string): Promise<ChatPreference> {
    return preferenceView(await prefs.findOne({ userId, deviceId, chatId }));
  }

  /** True when any signed-in device of this user has the chat in Cover mode: then their copies are kept. */
  async function keepsMessages(userId: string, chatId: string): Promise<boolean> {
    const covers = await prefs.find({ userId, chatId, mode: 'cover' }, { limit: 50, project: ['deviceId'] });
    if (!covers.length) return false;
    const live = await sessions.countDocuments({
      userId,
      deviceId: { $in: covers.map((p) => p.deviceId) },
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    });
    return live > 0;
  }

  // ---------- summaries ----------

  async function summarize(chat: ChatDoc, me: string, pref: ChatPreference, peer: PublicUser): Promise<ChatSummary> {
    const cover = pref.mode === 'cover';
    const visible: Filter[] = [incomingVanish(chat._id, me), outgoingVanish(chat._id, me)];
    if (cover) visible.push(keptIn(chat._id, me), keptOut(chat._id, me));

    const [unreadVanish, unreadKept, pendingOut, latestOut, lastRows] = await Promise.all([
      messages.countDocuments(incomingVanish(chat._id, me)),
      cover ? messages.countDocuments({ ...keptIn(chat._id, me), [`${R}.seenAt`]: null }) : Promise.resolve(0),
      messages.countDocuments(outgoingVanish(chat._id, me)),
      messages.find(outgoingVanish(chat._id, me), { limit: 1, sort: { seq: -1 }, project: LIST_FIELDS }),
      messages.find({ $or: visible }, { limit: 1, sort: { seq: -1 }, project: LIST_FIELDS }),
    ]);

    const last = lastRows[0];
    const mine = last?.recipientId === me ? last.recipientStates.recipient : last?.recipientStates.sender;
    return {
      id: chat._id,
      peer,
      lastActivityAt: chat.updatedAt.getTime(),
      unread: unreadVanish + unreadKept,
      pendingOut,
      outStatus: pendingOut && latestOut[0] ? (latestOut[0].recipientStates.recipient.deliveredAt ? 'delivered' : 'sent') : null,
      lastEvent: chat.lastEvent ? { type: chat.lastEvent.type, byMe: chat.lastEvent.userId === me, at: chat.lastEvent.at.getTime() } : null,
      mode: pref.mode,
      theme: pref.theme,
      lockMinutes: pref.lockMinutes,
      last:
        last && mine
          ? {
              id: last._id,
              seq: last.seq,
              kind: mine.retention === 'keep' ? 'cover' : 'vanish',
              reply: last.reply,
              fromMe: last.senderId === me,
              at: last.createdAt.getTime(),
              status: statusOf(last),
            }
          : null,
    };
  }

  const publicUser = (u: Pick<UserDoc, '_id' | 'username'>): PublicUser => ({ id: u._id, username: u.username });

  async function chatSummary(chatId: string, me: string, deviceId: string): Promise<ChatSummary | null> {
    const chat = await chats.findOne({ _id: chatId, participantIds: me });
    if (!chat) return null;
    const peer = await users.findOne({ _id: peerOf(chat, me) });
    if (!peer) return null;
    return summarize(chat, me, await devicePreference(me, deviceId, chatId), publicUser(peer));
  }

  async function listChats(me: string, deviceId: string): Promise<ChatSummary[]> {
    const rows = await chats.find({ participantIds: me }, { limit: 200, sort: { updatedAt: -1 } });
    if (!rows.length) return [];
    const [peers, myPrefs] = await Promise.all([
      users.find({ _id: { $in: rows.map((c) => peerOf(c, me)) } }, { limit: rows.length, project: ['username'] }),
      prefs.find({ userId: me, deviceId, chatId: { $in: rows.map((c) => c._id) } }, { limit: rows.length }),
    ]);
    const peerById = new Map(peers.map((u) => [u._id, publicUser(u)]));
    const prefByChat = new Map(myPrefs.map((p) => [p.chatId, preferenceView(p)]));
    const out: ChatSummary[] = [];
    for (let i = 0; i < rows.length; i += 10) {
      const batch = await Promise.all(
        rows.slice(i, i + 10).map(async (chat) => {
          const peer = peerById.get(peerOf(chat, me));
          return peer ? summarize(chat, me, prefByChat.get(chat._id) ?? defaults(), peer) : null;
        }),
      );
      out.push(...batch.filter((s): s is ChatSummary => s !== null));
    }
    return out;
  }

  // ---------- messages ----------

  async function sendMessage(p: { senderId: string; recipientId: string; deviceId: string; body: string; clientId: string }) {
    // The same clientId again means the app retried after a dropped response: hand back the original.
    const existing = await messages.findOne({ senderId: p.senderId, clientId: p.clientId });
    if (existing) return { message: existing, created: false, senderKind: kindOfSender(existing) };

    const nowMs = Date.now();
    const now = new Date(nowMs);
    const chat = await getOrCreateChat(p.senderId, p.recipientId, now);
    const [senderPref, recipientKeeps] = await Promise.all([
      devicePreference(p.senderId, p.deviceId, chat._id),
      keepsMessages(p.recipientId, chat._id),
    ]);
    // Each person's copy follows their own choice: the sending device's mode for me, any cover device for them.
    const senderRetention: Retention = senderPref.mode === 'cover' ? 'keep' : 'vanish';
    const recipientRetention: Retention = recipientKeeps ? 'keep' : 'vanish';

    const before = await chats.findOneAndUpdate(
      { _id: chat._id },
      {
        $inc: { nextSeq: 1 },
        $set: { lastSenderId: p.senderId, updatedAt: now, lastEvent: { type: 'message', userId: p.senderId, at: now } },
      },
      { returnDocument: 'before' },
    );
    const seq = before?.nextSeq ?? chat.nextSeq;
    const reply = before?.lastSenderId ? before.lastSenderId !== p.senderId : false;

    const expires = (r: Retention) => (r === 'vanish' ? new Date(nowMs + config.messageTtlMs) : null);
    const id = crypto.randomUUID();
    const doc: MessageDoc = {
      _id: id,
      chatId: chat._id,
      seq,
      clientId: p.clientId,
      senderId: p.senderId,
      recipientId: p.recipientId,
      reply,
      createdAt: now,
      payload: vault.seal(p.body, `${id}|${chat._id}`),
      expiresAt: senderRetention === 'vanish' && recipientRetention === 'vanish' ? expires('vanish') : null,
      recipientStates: { sender: copy(senderRetention, expires(senderRetention)), recipient: copy(recipientRetention, expires(recipientRetention)) },
      deletionStatus: 'active',
    };
    try {
      await messages.insertOne(doc);
    } catch (err) {
      if (err instanceof DuplicateKeyError && err.index === 'sender_client_unique') {
        const winner = await messages.findOne({ senderId: p.senderId, clientId: p.clientId });
        if (winner) return { message: winner, created: false, senderKind: kindOfSender(winner) };
      }
      throw err;
    }
    return { message: doc, created: true, senderKind: kindOfSender(doc) };
  }

  const kindOfSender = (m: MessageDoc): MessageKind => (m.recipientStates.sender.retention === 'keep' ? 'cover' : 'vanish');

  async function openMessage(me: string, id: string, now = Date.now()): Promise<OpenResult> {
    const retryOrGone = (m: MessageDoc | null): OpenResult => {
      const r = m?.recipientStates.recipient;
      // A retry right after opening (the response was lost on a bad network) gets the same text. After the grace window it is gone.
      return m && m.recipientId === me && r && r.retention === 'vanish' && r.readAt && !r.purgedAt && now - r.readAt.getTime() <= config.openGraceMs
        ? { ok: true, message: toOpened(m), first: false, senderId: m.senderId, ref: toRef(m) }
        : { ok: false };
    };

    const m = await messages.findOne({ _id: id });
    if (!m || m.recipientId !== me || m.recipientStates.recipient.retention !== 'vanish' || m.recipientStates.recipient.purgedAt) return { ok: false };
    if (m.recipientStates.recipient.readAt) return retryOrGone(m);
    // Prove the text can be read before burning the message: if a key is missing or the record was tampered
    // with, this throws and the message stays unread instead of being lost.
    vault.open(m.payload, aad(m));

    const at = new Date(now);
    const graceEnd = new Date(now + config.openGraceMs);
    const claimed = await messages.findOneAndUpdate(
      { _id: id, recipientId: me, [`${R}.readAt`]: null, [`${R}.purgedAt`]: null },
      {
        $set: {
          [`${R}.readAt`]: at,
          [`${R}.seenAt`]: at,
          [`${R}.deliveredAt`]: m.recipientStates.recipient.deliveredAt ?? at,
          [`${R}.expiresAt`]: graceEnd,
        },
      },
      { returnDocument: 'after' },
    );
    // Lost a race with another tap or device: behave like a retry.
    if (!claimed) return retryOrGone(await messages.findOne({ _id: id }));

    // The sender's own copy burns together with it (if it is a vanishing copy).
    await messages.updateOne({ _id: id, [`${S}.retention`]: 'vanish', [`${S}.purgedAt`]: null }, { $set: { [`${S}.expiresAt`]: graceEnd } });
    await chats.updateOne({ _id: m.chatId }, { $set: { lastEvent: { type: 'opened', userId: me, at } } });
    return { ok: true, message: toOpened(claimed), first: true, senderId: m.senderId, ref: toRef(claimed) };
  }

  /**
   * Delivered = a device that shows the message knows about it. A kept copy only counts on a device
   * that has the chat in Cover mode, because other devices never display it.
   */
  async function markAllDelivered(me: string, deviceId: string, now = Date.now()): Promise<MessageRef[]> {
    const coverChats = (await prefs.find({ userId: me, deviceId, mode: 'cover' }, { limit: 500, project: ['chatId'] })).map((p) => p.chatId);
    const eligible: Filter[] = [{ [`${R}.retention`]: 'vanish' }];
    if (coverChats.length) eligible.push({ [`${R}.retention`]: 'keep', chatId: { $in: coverChats } });
    const rows = await messages.find(
      { recipientId: me, [`${R}.deliveredAt`]: null, [`${R}.purgedAt`]: null, $or: eligible },
      { limit: 500, project: REF_FIELDS },
    );
    if (!rows.length) return [];
    await messages.updateMany({ _id: { $in: rows.map((r) => r._id) }, [`${R}.deliveredAt`]: null }, { $set: { [`${R}.deliveredAt`]: new Date(now) } });
    return rows.map(toRef);
  }

  async function markDelivered(me: string, ids: string[], now = Date.now()): Promise<MessageRef[]> {
    const out: MessageRef[] = [];
    for (const id of ids) {
      const m = await messages.findOneAndUpdate(
        { _id: id, recipientId: me, [`${R}.deliveredAt`]: null, [`${R}.purgedAt`]: null, [`${R}.readAt`]: null },
        { $set: { [`${R}.deliveredAt`]: new Date(now) } },
      );
      if (m) out.push(toRef(m));
    }
    return out;
  }

  // ---------- kept ("cover") messages ----------

  async function markCoverSeen(me: string, chatId: string, now = Date.now()): Promise<number> {
    return messages.updateMany({ ...keptIn(chatId, me), [`${R}.seenAt`]: null }, { $set: { [`${R}.seenAt`]: new Date(now) } });
  }

  /** The real owner entered the code and read the chat: ticks turn blue, and a sender's vanishing copy burns. */
  async function markCoverRead(me: string, chatId: string, now = Date.now()): Promise<MessageRef[]> {
    const rows = await messages.find({ ...keptIn(chatId, me), [`${R}.readAt`]: null }, { limit: 500, project: REF_FIELDS });
    if (!rows.length) return [];
    const ids = rows.map((r) => r._id);
    const at = new Date(now);
    await messages.updateMany({ _id: { $in: ids }, [`${R}.seenAt`]: null }, { $set: { [`${R}.seenAt`]: at } });
    await messages.updateMany({ _id: { $in: ids }, [`${R}.readAt`]: null }, { $set: { [`${R}.readAt`]: at } });
    await messages.updateMany(
      { _id: { $in: ids }, [`${S}.retention`]: 'vanish', [`${S}.purgedAt`]: null },
      { $set: { [`${S}.expiresAt`]: new Date(now + config.openGraceMs) } },
    );
    return rows.map(toRef);
  }

  /** The newest kept messages of a chat (both directions) with their real text. Call only after the code was checked. */
  async function coverTexts(chatId: string, me: string, limit = COVER_PAGE): Promise<RevealedText[]> {
    const rows = await messages.find(
      { $or: [keptIn(chatId, me), keptOut(chatId, me), outgoingVanish(chatId, me)] },
      { limit, sort: { seq: -1 } },
    );
    return rows.reverse().map((m) => ({ id: m._id, body: vault.open(m.payload, aad(m)) }));
  }

  async function coverTextsById(chatId: string, me: string, ids: string[]): Promise<RevealedText[]> {
    if (!ids.length) return [];
    const rows = await messages.find(
      { _id: { $in: ids }, $or: [keptIn(chatId, me), keptOut(chatId, me), outgoingVanish(chatId, me)] },
      { limit: ids.length },
    );
    return rows.map((m) => ({ id: m._id, body: vault.open(m.payload, aad(m)) }));
  }

  /** Who sent a message waiting for me, and in which chat. Lets the route decide if this device may open it. */
  async function incomingRef(me: string, id: string): Promise<MessageRef | null> {
    const rows = await messages.find({ _id: id, recipientId: me }, { limit: 1, project: REF_FIELDS });
    return rows[0] ? toRef(rows[0]) : null;
  }

  /** Deletes my kept copies in a chat. The other person's copies are not touched. */
  async function clearKept(me: string, chatId: string, now = Date.now()): Promise<number> {
    const at = new Date(now);
    const a = await messages.updateMany(keptIn(chatId, me), { $set: { [`${R}.purgedAt`]: at, deletionStatus: 'partial' } });
    const b = await messages.updateMany(keptOut(chatId, me), { $set: { [`${S}.purgedAt`]: at, deletionStatus: 'partial' } });
    await messages.deleteMany({ chatId, [`${S}.purgedAt`]: { $ne: null }, [`${R}.purgedAt`]: { $ne: null } });
    return a + b;
  }

  // ---------- threads ----------

  async function thread(me: string, peerId: string, deviceId: string): Promise<Thread | null> {
    const peerDoc = await users.findOne({ _id: peerId });
    if (!peerDoc) return null;
    const peer = publicUser(peerDoc);
    const chat = await findChat(me, peerId);
    if (!chat) return { peer, chat: null, incoming: [], outgoing: [], cover: [] };

    const pref = await devicePreference(me, deviceId, chat._id);
    const [incoming, outgoing, kept] = await Promise.all([
      messages.find(incomingVanish(chat._id, me), { limit: 300, sort: { seq: 1 }, project: LIST_FIELDS }),
      messages.find(outgoingVanish(chat._id, me), { limit: 300, sort: { seq: 1 } }),
      pref.mode === 'cover'
        ? messages.find({ $or: [keptIn(chat._id, me), keptOut(chat._id, me)] }, { limit: COVER_PAGE, sort: { seq: -1 }, project: LIST_FIELDS })
        : Promise.resolve([] as MessageDoc[]),
    ]);
    const cover: CoverMessage[] = kept.reverse().map((m) => ({
      id: m._id,
      clientId: m.senderId === me ? m.clientId : null,
      fromId: m.senderId,
      createdAt: m.createdAt.getTime(),
      seq: m.seq,
      reply: m.reply,
      status: statusOf(m),
    }));
    return {
      peer,
      chat: await summarize(chat, me, pref, peer),
      incoming: incoming.map((m) => toIncoming(m, peer.username)),
      outgoing: outgoing.map((m) => toOutgoing(m, 'vanish', pref.mode !== 'cover')),
      cover,
    };
  }

  // ---------- preferences ----------

  async function setPreference(
    userId: string,
    deviceId: string,
    chatId: string,
    patch: Partial<ChatPreference>,
  ): Promise<ChatPreference> {
    const now = new Date();
    const existing = await prefs.findOne({ userId, deviceId, chatId });
    const merged: ChatPreference = { ...preferenceView(existing), ...patch };
    const set = { mode: merged.mode, theme: merged.theme, lockPreferences: { inactivityMinutes: merged.lockMinutes }, updatedAt: now };
    if (existing) {
      await prefs.updateOne({ _id: existing._id }, { $set: set });
    } else {
      try {
        await prefs.insertOne({ _id: crypto.randomUUID(), userId, deviceId, chatId, createdAt: now, ...set });
      } catch (err) {
        if (!(err instanceof DuplicateKeyError)) throw err;
        await prefs.updateOne({ userId, deviceId, chatId }, { $set: set });
      }
    }
    return merged;
  }

  /** Every device of this user and what it does with the chat. The server uses it to decide who gets which event. */
  async function devicePreferences(userId: string, chatId: string): Promise<Map<string, ChatPreference>> {
    const rows = await prefs.find({ userId, chatId }, { limit: 50 });
    return new Map(rows.map((p) => [p.deviceId, preferenceView(p)]));
  }

  // ---------- upkeep ----------

  /**
   * Purges every copy whose time is up, then deletes messages nobody has a copy of any more.
   * `expired` lists messages that ran out before being read; `sender` / `recipient` say whose copy ran out, so
   * only that person's devices are told (a copy that is kept never expires, and nothing is announced for it).
   * Running it twice, or from two servers at once, does no harm.
   */
  async function sweep(now = Date.now()): Promise<{ expired: ExpiredRef[]; removed: number }> {
    const at = new Date(now);
    const due = await messages.find(
      {
        $or: [
          { [`${S}.expiresAt`]: { $lte: at }, [`${S}.purgedAt`]: null },
          { [`${R}.expiresAt`]: { $lte: at }, [`${R}.purgedAt`]: null },
        ],
      },
      { limit: 500, project: [...REF_FIELDS, `${S}.expiresAt`, `${S}.purgedAt`, `${R}.expiresAt`, `${R}.purgedAt`, `${R}.readAt`] },
    );
    const expired: ExpiredRef[] = [];
    let removed = 0;
    for (const m of due) {
      const s = m.recipientStates.sender;
      const r = m.recipientStates.recipient;
      const unread = !r.readAt;
      let recipientExpired = false;
      let senderExpired = false;
      if (r.expiresAt && r.expiresAt <= at && !r.purgedAt) {
        // Only the sweeper that actually changed the document announces it, so two servers never announce twice.
        const hit = await messages.updateOne({ _id: m._id, [`${R}.purgedAt`]: null }, { $set: { [`${R}.purgedAt`]: at, deletionStatus: 'partial' } });
        recipientExpired = hit > 0 && unread;
      }
      if (s.expiresAt && s.expiresAt <= at && !s.purgedAt) {
        const hit = await messages.updateOne({ _id: m._id, [`${S}.purgedAt`]: null }, { $set: { [`${S}.purgedAt`]: at, deletionStatus: 'partial' } });
        senderExpired = hit > 0 && unread;
      }
      if (recipientExpired || senderExpired) expired.push({ ...toRef(m), sender: senderExpired, recipient: recipientExpired });
      removed += await messages.deleteOne({ _id: m._id, [`${S}.purgedAt`]: { $ne: null }, [`${R}.purgedAt`]: { $ne: null } });
    }
    for (const e of expired) {
      await chats.updateOne(
        { _id: e.chatId, 'lastEvent.type': 'message', 'lastEvent.userId': e.senderId },
        { $set: { lastEvent: { type: 'expired', userId: e.senderId, at } } },
      );
    }
    return { expired, removed };
  }

  // ---------- icons ----------

  async function saveIcon(userId: string, label: string, png512: Buffer, png192: Buffer): Promise<string> {
    const id = crypto.randomBytes(12).toString('base64url');
    await icons.insertOne({ _id: id, userId, label, png512: png512.toString('base64'), png192: png192.toString('base64'), createdAt: new Date() });
    const old = await icons.find({ userId }, { limit: 50, sort: { createdAt: -1 }, skip: 3, project: ['_id'] });
    if (old.length) await icons.deleteMany({ _id: { $in: old.map((i) => i._id) } });
    return id;
  }

  async function icon(id: string) {
    const row = await icons.findOne({ _id: id });
    return row ? { id: row._id, label: row.label, png512: Buffer.from(row.png512, 'base64'), png192: Buffer.from(row.png192, 'base64') } : null;
  }

  return {
    findChat,
    ensureChat: (a: string, b: string) => getOrCreateChat(a, b, new Date()),
    chatSummary,
    listChats,
    thread,
    sendMessage,
    openMessage,
    markDelivered,
    markAllDelivered,
    markCoverSeen,
    markCoverRead,
    coverTexts,
    coverTextsById,
    incomingRef,
    clearKept,
    devicePreference,
    devicePreferences,
    setPreference,
    keepsMessages,
    sweep,
    saveIcon,
    icon,
    toOutgoing,

    /** My vanishing messages the other person has not opened yet (limits how many can pile up). */
    pendingBetween(senderId: string, recipientId: string): Promise<number> {
      return messages.countDocuments({
        senderId, recipientId, [`${R}.retention`]: 'vanish', [`${R}.readAt`]: null, [`${R}.purgedAt`]: null,
      });
    },
  };
}
