import type { Server as HttpServer } from 'node:http';
import { Server, type RemoteSocket } from 'socket.io';
import type {
  ChatPreference,
  ClientToServerEvents,
  OpenedMessage,
  PublicUser,
  ServerToClientEvents,
} from '../shared/protocol.js';
import type { Config } from './config.js';
import type { MessageDoc } from './db/types.js';
import type { ExpiredRef, MessageRef, Store } from './store/index.js';

interface SocketData {
  userId: string;
  sessionId: string;
  deviceId: string;
}

type IO = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type Remote = RemoteSocket<ServerToClientEvents, SocketData>;

const userRoom = (id: string) => `user:${id}`;
const sessionRoom = (id: string) => `session:${id}`;
const presenceRoom = (id: string) => `presence:${id}`;

export type Realtime = ReturnType<typeof createRealtime>;

/**
 * Socket.IO is used only to push events. Every action that changes data goes through the REST API,
 * so it can be retried safely. Each socket belongs to one session, and a revoked session loses its sockets.
 *
 * What a device is told depends on what that device does with the chat: a kept message is only announced
 * to devices that have the chat in Cover mode, so a device in Vanish mode never learns it exists.
 */
export function createRealtime(http: HttpServer, store: Store, config: Config) {
  const { accounts, chats } = store;
  const io: IO = new Server(http, {
    cors: config.corsOrigins.length ? { origin: config.corsOrigins } : undefined,
    maxHttpBufferSize: 32 * 1024,
    serveClient: false,
  });

  // userId -> number of connected devices/tabs
  const online = new Map<string, number>();
  const isOnline = (id: string) => (online.get(id) ?? 0) > 0;
  // Sessions ended on this server. Checked on every socket event, so an old tab goes quiet at once.
  const revoked = new Set<string>();

  io.use(async (socket, next) => {
    try {
      const token: unknown = socket.handshake.auth?.token;
      const auth = typeof token === 'string' && token ? await accounts.authenticate(token, { rotate: false }) : null;
      if (!auth) return next(new Error('unauthorized'));
      socket.data.userId = auth.user._id;
      socket.data.sessionId = auth.session._id;
      socket.data.deviceId = auth.session.deviceId;
      next();
    } catch {
      next(new Error('unavailable'));
    }
  });

  io.on('connection', (socket) => {
    const me = socket.data.userId;
    void socket.join([userRoom(me), sessionRoom(socket.data.sessionId)]);

    const count = (online.get(me) ?? 0) + 1;
    online.set(me, count);
    if (count === 1) io.to(presenceRoom(me)).emit('presence', { userId: me, online: true, lastSeenAt: null });

    /** False (and the socket is closed) when this session has been signed out. */
    const alive = () => {
      if (!revoked.has(socket.data.sessionId)) return true;
      socket.emit('session:revoked');
      socket.disconnect(true);
      return false;
    };

    // Only people who share a chat may see each other's typing and presence.
    const talked = new Set<string>();
    const mayInteract = async (other: string) => {
      if (talked.has(other)) return true;
      if (!(await chats.findChat(me, other))) return false;
      talked.add(other);
      return true;
    };

    let typingWindow = 0;
    let typingCount = 0;
    socket.on('typing', async (p) => {
      if (!alive() || !p || typeof p.to !== 'string' || p.to === me) return;
      const now = Date.now();
      if (now - typingWindow > 10_000) {
        typingWindow = now;
        typingCount = 0;
      }
      if (++typingCount > 30) return;
      try {
        if (await mayInteract(p.to)) io.to(userRoom(p.to)).emit('typing', { from: me, typing: p.typing === true });
      } catch {
        /* database busy: a typing indicator is not worth an error */
      }
    });

    socket.on('delivered', async (p) => {
      if (!alive() || !p || !Array.isArray(p.ids)) return;
      const ids = p.ids.filter((x): x is string => typeof x === 'string').slice(0, 200);
      try {
        await notifyDelivered(await chats.markDelivered(me, ids));
      } catch {
        /* the app asks again the next time it fetches its chats */
      }
    });

    socket.on('presence:watch', async (userId, ack) => {
      if (typeof ack !== 'function') return;
      if (!alive() || typeof userId !== 'string') return ack(null);
      try {
        // One watched person per connection: the chat that is open.
        for (const room of [...socket.rooms]) if (room.startsWith('presence:')) void socket.leave(room);
        const user = (await mayInteract(userId)) ? await accounts.userById(userId) : null;
        if (!user) return ack(null);
        void socket.join(presenceRoom(userId));
        ack({ userId, online: isOnline(userId), lastSeenAt: user.lastSeenAt ? user.lastSeenAt.getTime() : null });
      } catch {
        ack(null);
      }
    });

    socket.on('presence:unwatch', (userId) => {
      if (typeof userId === 'string') void socket.leave(presenceRoom(userId));
    });

    socket.on('disconnect', () => {
      const left = (online.get(me) ?? 1) - 1;
      if (left > 0) {
        online.set(me, left);
        return;
      }
      online.delete(me);
      const now = Date.now();
      void accounts.touchLastSeen(me, now).catch(() => {});
      io.to(presenceRoom(me)).emit('presence', { userId: me, online: false, lastSeenAt: now });
    });
  });

  // Catches sessions that ended somewhere this process did not see (another server, a database cleanup).
  const audit = setInterval(async () => {
    try {
      const sockets = await io.fetchSockets();
      const ids = [...new Set(sockets.map((s) => s.data.sessionId))];
      const live = await accounts.liveSessionIds(ids);
      for (const id of ids) if (!live.has(id)) await revokeSessions([id]);
    } catch {
      /* try again next time */
    }
  }, 60_000);
  audit.unref();

  // ---------- who gets what ----------

  const socketsOf = (userId: string): Promise<Remote[]> => io.in(userRoom(userId)).fetchSockets();

  /** One entry per device the user has connected, with what that device does with this chat. */
  async function devicesFor(userId: string, chatId: string) {
    const [sockets, prefs] = await Promise.all([socketsOf(userId), chats.devicePreferences(userId, chatId)]);
    return sockets.map((socket) => ({ socket, pref: prefs.get(socket.data.deviceId) as ChatPreference | undefined }));
  }

  async function emitChat(userId: string, chatId: string) {
    const sockets = await socketsOf(userId);
    const byDevice = new Map<string, Awaited<ReturnType<Store['chats']['chatSummary']>>>();
    for (const socket of sockets) {
      const device = socket.data.deviceId;
      if (!byDevice.has(device)) byDevice.set(device, await chats.chatSummary(chatId, userId, device));
      const summary = byDevice.get(device);
      if (summary) socket.emit('chat:update', summary);
    }
  }

  /** A message was just sent. Recipient devices learn it exists (never the text); the sender's devices get their copy. */
  async function notifySent(m: MessageDoc, sender: PublicUser) {
    const rKeep = m.recipientStates.recipient.retention === 'keep';
    const sKeep = m.recipientStates.sender.retention === 'keep';
    for (const { socket, pref } of await devicesFor(m.recipientId, m.chatId)) {
      if (rKeep && pref?.mode !== 'cover') continue;
      socket.emit('message:new', {
        id: m._id,
        chatId: m.chatId,
        fromId: sender.id,
        fromUsername: sender.username,
        createdAt: m.createdAt.getTime(),
        kind: rKeep ? 'cover' : 'vanish',
        seq: m.seq,
        reply: m.reply,
      });
    }
    for (const { socket, pref } of await devicesFor(m.senderId, m.chatId)) {
      if (sKeep && pref?.mode !== 'cover') continue;
      socket.emit('message:sent', chats.toOutgoing(m, sKeep ? 'cover' : 'vanish', pref?.mode !== 'cover'));
    }
    await Promise.all([emitChat(m.recipientId, m.chatId), emitChat(m.senderId, m.chatId)]);
  }

  /** The recipient read these (opened them, or unlocked their chat): ticks turn blue, or the sender's copy burns. */
  async function notifyRead(refs: MessageRef[], at = Date.now()) {
    const touched = new Set<string>();
    for (const r of refs) {
      for (const { socket, pref } of await devicesFor(r.senderId, r.chatId)) {
        if (r.senderRetention === 'vanish') {
          socket.emit('message:opened', { id: r.id, chatId: r.chatId, peerId: r.recipientId, byMe: false, at });
        } else if (pref?.mode === 'cover') {
          socket.emit('message:read', { ids: [r.id], chatId: r.chatId, peerId: r.recipientId });
        }
      }
      touched.add(`${r.chatId}|${r.senderId}|${r.recipientId}`);
    }
    for (const key of touched) {
      const [chatId, senderId, recipientId] = key.split('|') as [string, string, string];
      await Promise.all([emitChat(senderId, chatId), emitChat(recipientId, chatId)]);
    }
  }

  /** A vanishing message was opened: the reader's other devices drop the sealed bubble, the sender's copy reacts. */
  async function notifyOpened(m: OpenedMessage, ref: MessageRef, readerId: string, at: number) {
    for (const socket of await socketsOf(readerId)) {
      socket.emit('message:opened', { id: m.id, chatId: m.chatId, peerId: m.fromId, byMe: true, at });
    }
    await notifyRead([ref], at);
  }

  /** My own chat settings changed on one device. Only that user's devices are refreshed. */
  const notifyChat = (chatId: string, userIds: string[]) => Promise.all(userIds.map((id) => emitChat(id, chatId)));

  async function notifyDelivered(refs: MessageRef[]) {
    if (!refs.length) return;
    const touched = new Set<string>();
    for (const r of refs) {
      for (const { socket, pref } of await devicesFor(r.senderId, r.chatId)) {
        if (r.senderRetention === 'keep' && pref?.mode !== 'cover') continue;
        socket.emit('message:delivered', { id: r.id, chatId: r.chatId, peerId: r.recipientId });
      }
      touched.add(`${r.chatId}|${r.senderId}`);
    }
    for (const key of touched) {
      const [chatId, senderId] = key.split('|') as [string, string];
      await emitChat(senderId, chatId);
    }
  }

  async function notifyExpired(refs: ExpiredRef[]) {
    const touched = new Set<string>();
    for (const r of refs) {
      if (r.sender) {
        io.to(userRoom(r.senderId)).emit('message:expired', { id: r.id, chatId: r.chatId, peerId: r.recipientId });
        touched.add(`${r.chatId}|${r.senderId}`);
      }
      if (r.recipient) {
        io.to(userRoom(r.recipientId)).emit('message:expired', { id: r.id, chatId: r.chatId, peerId: r.senderId });
        touched.add(`${r.chatId}|${r.recipientId}`);
      }
    }
    for (const key of touched) {
      const [chatId, userId] = key.split('|') as [string, string];
      await emitChat(userId, chatId);
    }
  }

  /** Tells these sessions they are signed out and closes their sockets. Nothing more reaches them. */
  async function revokeSessions(sessionIds: string[]) {
    for (const id of sessionIds) {
      revoked.add(id);
      io.in(sessionRoom(id)).emit('session:revoked');
      io.in(sessionRoom(id)).disconnectSockets(true);
    }
  }

  return {
    io,
    isOnline,
    notifySent,
    notifyDelivered,
    notifyOpened,
    notifyRead,
    notifyChat,
    notifyExpired,
    revokeSessions,
    close: async () => {
      clearInterval(audit);
      await io.close();
    },
  };
}
