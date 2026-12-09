import {
  DEFAULT_LOCK_MINUTES,
  DEFAULT_THEME,
  MESSAGE_MAX,
  codeProblem,
  normalizeUsername,
  passwordProblem,
  usernameProblem,
  type ChatEventType,
  type ChatMode,
  type ChatSummary,
  type CoverMessage,
  type CoverTheme,
  type DeviceInfo,
  type IncomingMessage,
  type Me,
  type MessageKind,
  type OpenedMessage,
  type OutgoingMessage,
  type Presence,
  type PublicUser,
  type RevealedText,
  type Session,
  type Thread,
  type Unlocked,
} from '@shared/protocol';
import {
  ApiError,
  type Backend,
  type BackendEvents,
  type ChatProof,
  type ChatSettingsPatch,
  type PasswordProof,
} from './backend';
import { Emitter } from './emitter';

/**
 * Runs the whole app in the browser with simulated contacts, for the demo build.
 * Same interface as the real server; nothing leaves the page.
 */

interface Bot {
  username: string;
  online: boolean;
  lastSeenMinutesAgo?: number;
  welcome?: string;
  /** Messages already waiting in a cover chat when the demo starts. */
  coverSeed?: { theme: CoverTheme; lines: string[] };
  replies: string[];
  /** How long the bot takes to read your message, in ms. */
  readDelay: [number, number];
}

const BOTS: Bot[] = [
  {
    username: 'ada',
    online: true,
    welcome:
      "Hey! 👋 I'm Ada. This message disappears once you've read it. Then open Bisi's chat: it's disguised as school talk. Tap her photo to see what she really sent.",
    replies: [
      'Got it 👀 and your message just vanished from my screen.',
      "Nothing stays in this chat. Read once, then it's gone.",
      'Tip: press and hold a message to pause its timer while you read.',
      'Try the menu (⋮) in a chat: you can switch it to cover mode.',
      'In your profile you can disguise the whole app as a calculator 🧮',
      'Still here! Send another one.',
    ],
    readDelay: [1800, 3000],
  },
  {
    username: 'bisi',
    online: true,
    coverSeed: {
      theme: 'school',
      lines: ["I'm sending the 10,000 naira now", 'Check your account and tell me when it lands 🙏', "Don't tell anybody o 🤫"],
    },
    replies: [
      'Did it land? 👀',
      "Okay, I'll explain everything when we see 🤫",
      'Nobody can read this chat without your code 😄',
      "Lol, I'll call you later",
    ],
    readDelay: [1800, 3200],
  },
  {
    username: 'tunde',
    online: true,
    welcome: 'How far? 😄 Send me something and see what happens when I open it.',
    replies: [
      'Seen ✅ and e don vanish. No chat history, no wahala.',
      'Haha this one sweet. Nobody fit scroll back to see wetin we talk 😎',
      'Send another one make I see.',
      'Your message dey disappear as I open am. Clean!',
    ],
    readDelay: [2200, 3800],
  },
  {
    username: 'chioma',
    online: true,
    replies: [
      'Hi! Your message vanished the moment I opened it ✨',
      'That disappearing animation is so smooth 😍',
      'Talk soon!',
    ],
    readDelay: [1600, 2800],
  },
  {
    username: 'emeka',
    online: false,
    lastSeenMinutesAgo: 25,
    replies: ["Just saw this, and it's already gone from my screen 😅", 'Okay, noted 👍'],
    readDelay: [5000, 7500],
  },
  {
    username: 'zainab',
    online: false,
    lastSeenMinutesAgo: 190,
    replies: ['😂😂', 'Read it. It disappeared right after 👌'],
    readDelay: [6000, 9000],
  },
];

interface DemoUser extends PublicUser {
  bot?: Bot;
  online: boolean;
  lastSeenAt: number | null;
  replyIndex: number;
  replying: boolean;
  offlineTimer?: number;
}

interface DemoMessage {
  id: string;
  clientId: string;
  chatId: string;
  fromId: string;
  toId: string;
  body: string;
  createdAt: number;
  kind: MessageKind;
  seq: number;
  reply: boolean;
  deliveredAt: number | null;
  seenAt: number | null;
  readAt: number | null;
}

interface DemoChat {
  id: string;
  a: string;
  b: string;
  lastActivityAt: number;
  lastEvent: { type: ChatEventType; by: string; at: number } | null;
  mode: ChatMode;
  /** The disguise on this device. */
  theme: CoverTheme | null;
  lockMinutes: number;
  nextSeq: number;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pub = (u: PublicUser): PublicUser => ({ id: u.id, username: u.username });

function fakeRecoveryCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

const sameCode = (a: string, b: string) => a.toUpperCase().replace(/[^A-Z0-9]/g, '') === b.toUpperCase().replace(/[^A-Z0-9]/g, '');

export class DemoBackend implements Backend {
  readonly demo = true;
  private events = new Emitter<BackendEvents>();
  private users = new Map<string, DemoUser>();
  private messages = new Map<string, DemoMessage>();
  private chatMap = new Map<string, DemoChat>();
  private timers = new Set<number>();
  private unlocks = new Map<string, string>();
  private self: PublicUser | null = null;
  private code: string | null = null;
  private password = '';
  private recoveryCode = '';
  private otherDevices: DeviceInfo[] = [];
  private seq = 0;

  constructor() {
    this.seedBots();
  }

  on<K extends keyof BackendEvents>(event: K, fn: BackendEvents[K]) {
    return this.events.on(event, fn);
  }

  private seedBots() {
    const now = Date.now();
    for (const bot of BOTS) {
      const id = `bot-${bot.username}`;
      this.users.set(id, {
        id,
        username: bot.username,
        bot,
        online: bot.online,
        lastSeenAt: bot.online ? null : now - (bot.lastSeenMinutesAgo ?? 30) * 60_000,
        replyIndex: 0,
        replying: false,
      });
    }
  }

  private later(ms: number, fn: () => void) {
    const t = window.setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private newId() {
    return `demo-${Date.now().toString(36)}-${(this.seq++).toString(36)}`;
  }

  private meId(): string {
    if (!this.self) throw new ApiError(401, 'Please sign in again');
    return this.self.id;
  }

  private findUserByName(username: string) {
    const u = normalizeUsername(username);
    return [...this.users.values()].find((x) => x.username === u) ?? null;
  }

  private chatFor(a: string, b: string, create: boolean): DemoChat | null {
    const [x, y] = a < b ? [a, b] : [b, a];
    const id = `chat-${x}-${y}`;
    let chat = this.chatMap.get(id) ?? null;
    if (!chat && create) {
      chat = { id, a: x, b: y, lastActivityAt: Date.now(), lastEvent: null, mode: 'vanish', theme: null, lockMinutes: DEFAULT_LOCK_MINUTES, nextSeq: 1 };
      this.chatMap.set(id, chat);
    }
    return chat;
  }

  private inChat(chat: DemoChat) {
    return [...this.messages.values()].filter((m) => m.chatId === chat.id).sort((p, q) => p.seq - q.seq);
  }

  private status(m: DemoMessage): OutgoingMessage['status'] {
    return m.readAt ? 'read' : m.deliveredAt ? 'delivered' : 'sent';
  }

  private summary(chat: DemoChat, me: string): ChatSummary {
    const peerId = chat.a === me ? chat.b : chat.a;
    const all = this.inChat(chat);
    const pendingMine = all.filter((m) => m.kind === 'vanish' && m.fromId === me);
    const latestPending = pendingMine[pendingMine.length - 1];
    const last = all[all.length - 1];
    return {
      id: chat.id,
      peer: pub(this.users.get(peerId)!),
      lastActivityAt: chat.lastActivityAt,
      unread: all.filter((m) => m.toId === me && (m.kind === 'vanish' || m.seenAt === null)).length,
      pendingOut: pendingMine.length,
      outStatus: latestPending ? (latestPending.deliveredAt ? 'delivered' : 'sent') : null,
      lastEvent: chat.lastEvent ? { type: chat.lastEvent.type, byMe: chat.lastEvent.by === me, at: chat.lastEvent.at } : null,
      mode: chat.mode,
      theme: chat.theme ?? DEFAULT_THEME,
      lockMinutes: chat.lockMinutes,
      last: last
        ? {
            id: last.id,
            seq: last.seq,
            kind: last.kind,
            reply: last.reply,
            fromMe: last.fromId === me,
            at: last.createdAt,
            status: this.status(last),
          }
        : null,
    };
  }

  private emitChat(chat: DemoChat) {
    if (this.self) this.events.emit('chat:update', this.summary(chat, this.self.id));
  }

  private incoming(m: DemoMessage): IncomingMessage {
    return {
      id: m.id,
      chatId: m.chatId,
      fromId: m.fromId,
      fromUsername: this.users.get(m.fromId)!.username,
      createdAt: m.createdAt,
      kind: m.kind,
      seq: m.seq,
      reply: m.reply,
    };
  }

  private outgoing(m: DemoMessage): OutgoingMessage {
    return {
      id: m.id,
      clientId: m.clientId,
      chatId: m.chatId,
      toId: m.toId,
      createdAt: m.createdAt,
      kind: m.kind,
      seq: m.seq,
      reply: m.reply,
      status: this.status(m),
      ...(m.kind === 'vanish' ? { body: m.body } : {}),
    };
  }

  /** Adds a message to a chat the way the server would (position, reply flag, kind from the chat mode). */
  private insert(chat: DemoChat, fromId: string, toId: string, body: string, clientId: string, createdAt = Date.now()) {
    const previous = this.inChat(chat).at(-1);
    const id = this.newId();
    const m: DemoMessage = {
      id,
      clientId: clientId || id,
      chatId: chat.id,
      fromId,
      toId,
      body,
      createdAt,
      kind: chat.mode,
      seq: chat.nextSeq++,
      reply: previous ? previous.fromId !== fromId : false,
      deliveredAt: null,
      seenAt: null,
      readAt: null,
    };
    this.messages.set(id, m);
    chat.lastActivityAt = createdAt;
    chat.lastEvent = { type: 'message', by: fromId, at: createdAt };
    return m;
  }

  private setOnline(user: DemoUser, online: boolean) {
    if (user.online === online) return;
    user.online = online;
    user.lastSeenAt = online ? null : Date.now();
    this.events.emit('presence', { userId: user.id, online, lastSeenAt: user.lastSeenAt });
  }

  private requireCode(code: string) {
    if (!this.code) throw new ApiError(409, 'Set your secret code first', 'no_code');
    if (codeProblem(code) || code !== this.code) throw new ApiError(403, 'Wrong code', 'wrong_code');
  }

  private mayChange(peerId: string, proof: ChatProof) {
    if (!this.code) return;
    if (proof.token && this.unlocks.get(proof.token) === peerId) return;
    if (proof.code) return this.requireCode(proof.code);
    throw new ApiError(403, 'Enter your code first', 'code_required');
  }

  // ---------- accounts ----------

  async checkUsername(username: string) {
    await wait(220);
    const u = normalizeUsername(username);
    const problem = usernameProblem(u);
    if (problem) return { available: false, reason: problem };
    const taken = this.findUserByName(u) !== null;
    return { available: !taken, reason: taken ? 'That username is taken' : null };
  }

  async register(username: string, password: string, confirmPassword: string) {
    await wait(380);
    const u = normalizeUsername(username);
    const problem = usernameProblem(u);
    if (problem) throw new ApiError(400, problem);
    if (password !== confirmPassword) throw new ApiError(400, "The two passwords don't match", 'mismatch');
    const pw = passwordProblem(password, u);
    if (pw) throw new ApiError(400, pw, 'weak_password');
    if (this.findUserByName(u)) throw new ApiError(409, 'That username is taken');
    const user: PublicUser = { id: 'me', username: u };
    this.users.set(user.id, { ...user, online: true, lastSeenAt: null, replyIndex: 0, replying: false });
    this.password = password;
    this.recoveryCode = fakeRecoveryCode();
    return { session: { token: 'demo', user }, recoveryCode: this.recoveryCode };
  }

  async login(): Promise<Session> {
    await wait(300);
    throw new ApiError(400, 'Signing in needs the real server. In this demo, create an account instead.');
  }

  async recover(): Promise<{ session: Session; recoveryCode: string }> {
    await wait(300);
    throw new ApiError(400, 'Resetting a password needs the real server. In this demo, create an account instead.');
  }

  setToken() {}

  start(session: Session) {
    this.self = session.user;
    this.later(60, () => this.events.emit('connection', 'online'));

    // A chat that is already in cover mode, so there's something to unlock right away.
    const now = Date.now();
    for (const user of this.users.values()) {
      const seed = user.bot?.coverSeed;
      if (!seed) continue;
      const chat = this.chatFor(user.id, session.user.id, true)!;
      chat.mode = 'cover';
      chat.theme = seed.theme;
      seed.lines.forEach((line, i) => {
        const m = this.insert(chat, user.id, session.user.id, line, '', now - (seed.lines.length - i) * 4 * 60_000);
        m.deliveredAt = now;
      });
    }

    // A couple of contacts say hello so there is something to open right away.
    let at = 1500;
    for (const user of this.users.values()) {
      const welcome = user.bot?.welcome;
      if (!welcome) continue;
      this.later(at, () => this.botSend(user, welcome));
      at += 2600;
    }
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  async me(): Promise<Me> {
    await wait(30);
    if (!this.self) throw new ApiError(401, 'Please sign in again');
    return { user: this.self, hasCode: this.code !== null, hasPassword: true, deviceId: 'demo-device', sessionId: 'demo-session' };
  }

  private requirePassword(password: string) {
    if (password !== this.password) throw new ApiError(403, 'That password is wrong', 'wrong_password');
  }

  async changePassword(proof: PasswordProof, newPassword: string, confirmPassword: string) {
    await wait(300);
    this.requirePassword(proof.currentPassword ?? '');
    if (newPassword !== confirmPassword) throw new ApiError(400, "The two passwords don't match", 'mismatch');
    const problem = passwordProblem(newPassword, this.self?.username ?? '');
    if (problem) throw new ApiError(400, problem, 'weak_password');
    this.password = newPassword;
    this.otherDevices = [];
    return {};
  }

  async newRecoveryCode(password: string) {
    await wait(300);
    this.requirePassword(password);
    this.recoveryCode = fakeRecoveryCode();
    return this.recoveryCode;
  }

  async resetCode(code: string, password: string, recoveryCode: string) {
    await wait(300);
    this.requirePassword(password);
    if (!sameCode(recoveryCode, this.recoveryCode)) throw new ApiError(403, 'That recovery code is wrong', 'wrong_recovery');
    const problem = codeProblem(code);
    if (problem) throw new ApiError(400, problem);
    this.code = code;
    this.unlocks.clear();
    this.recoveryCode = fakeRecoveryCode();
    return this.recoveryCode;
  }

  // The demo pretends to have a couple of other devices so the Devices screen has something to show.
  private demoDevices(): DeviceInfo[] {
    const now = Date.now();
    return [
      { id: 'demo-session', name: 'This browser', type: 'phone', app: 'web', browser: 'Browser', os: null, loginAt: now - 60_000, lastActiveAt: now, current: true, status: 'active' },
      ...this.otherDevices,
    ];
  }

  async devices() {
    await wait(150);
    return this.demoDevices();
  }

  async revokeDevice(id: string) {
    await wait(150);
    this.otherDevices = this.otherDevices.filter((d) => d.id !== id);
  }

  async revokeOthers() {
    await wait(150);
    const n = this.otherDevices.length;
    this.otherDevices = [];
    return n;
  }

  async revokeAll() {
    await wait(150);
    this.otherDevices = [];
  }

  async logout() {
    this.stop();
    this.messages.clear();
    this.chatMap.clear();
    this.users.clear();
    this.unlocks.clear();
    this.self = null;
    this.code = null;
    this.password = '';
    this.otherDevices = [];
    this.seedBots();
  }

  async setCode(code: string, proof: { currentCode?: string }) {
    await wait(250);
    const problem = codeProblem(code);
    if (problem) throw new ApiError(400, problem);
    if (this.code && (proof.currentCode === undefined || proof.currentCode !== this.code)) {
      throw new ApiError(403, 'Wrong code', 'wrong_code');
    }
    this.unlocks.clear();
    this.code = code;
  }

  async checkCode(code: string) {
    await wait(180);
    try {
      this.requireCode(code);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.reason === 'wrong_code') return false;
      throw err;
    }
  }

  async uploadDisguiseIcon() {
    await wait(400);
    return { id: 'demo-icon' };
  }

  // ---------- people & chats ----------

  async searchUsers(query: string) {
    await wait(140);
    const q = normalizeUsername(query);
    const me = this.self?.id;
    return [...this.users.values()]
      .filter((u) => u.id !== me && u.username.includes(q))
      .sort((a, b) => Number(b.username.startsWith(q)) - Number(a.username.startsWith(q)) || a.username.localeCompare(b.username))
      .slice(0, 20)
      .map(pub);
  }

  async userByName(username: string) {
    const u = this.findUserByName(username);
    return u ? pub(u) : null;
  }

  async chats() {
    await wait(120);
    const me = this.meId();
    return [...this.chatMap.values()].map((c) => this.summary(c, me)).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  async thread(peerId: string): Promise<Thread> {
    await wait(160);
    const me = this.meId();
    const peer = this.users.get(peerId);
    if (!peer) throw new ApiError(404, 'That user no longer exists');
    const chat = this.chatFor(me, peerId, false);
    if (!chat) return { peer: pub(peer), chat: null, incoming: [], outgoing: [], cover: [] };
    const all = this.inChat(chat);
    for (const m of all) if (m.kind === 'cover' && m.toId === me && m.seenAt === null) m.seenAt = Date.now();
    const cover: CoverMessage[] = all
      .filter((m) => m.kind === 'cover')
      .map((m) => ({
        id: m.id,
        clientId: m.fromId === me ? m.clientId : null,
        fromId: m.fromId,
        createdAt: m.createdAt,
        seq: m.seq,
        reply: m.reply,
        status: this.status(m),
      }));
    return {
      peer: pub(peer),
      chat: this.summary(chat, me),
      incoming: all.filter((m) => m.kind === 'vanish' && m.toId === me).map((m) => this.incoming(m)),
      outgoing: all.filter((m) => m.kind === 'vanish' && m.fromId === me).map((m) => this.outgoing(m)),
      cover,
    };
  }

  markSeen(peerId: string) {
    const me = this.self?.id;
    const chat = me ? this.chatFor(me, peerId, false) : null;
    if (!chat) return;
    for (const m of this.inChat(chat)) if (m.kind === 'cover' && m.toId === me && m.seenAt === null) m.seenAt = Date.now();
    this.emitChat(chat);
  }

  async unlockChat(peerId: string, code: string): Promise<Unlocked> {
    await wait(220);
    this.requireCode(code);
    const me = this.meId();
    const token = this.newId();
    this.unlocks.set(token, peerId);
    const chat = this.chatFor(me, peerId, false);
    if (!chat) return { token, messages: [] };
    const now = Date.now();
    const cover = this.inChat(chat).filter((m) => m.kind === 'cover');
    for (const m of cover) {
      if (m.toId === me) {
        m.readAt ??= now;
        m.seenAt ??= now;
      }
    }
    this.emitChat(chat);
    return { token, messages: cover.map((m) => ({ id: m.id, body: m.body })) };
  }

  async revealChat(peerId: string, token: string, ids: string[]): Promise<RevealedText[]> {
    await wait(100);
    if (this.unlocks.get(token) !== peerId) throw new ApiError(403, 'This chat is locked', 'locked');
    const out: RevealedText[] = [];
    for (const id of ids) {
      const m = this.messages.get(id);
      if (m?.kind === 'cover') {
        out.push({ id, body: m.body });
        if (m.toId === this.self?.id) m.readAt ??= Date.now();
      }
    }
    return out;
  }

  lockChat(_peerId: string, token: string) {
    this.unlocks.delete(token);
  }

  lockAll() {
    this.unlocks.clear();
  }

  async setChatSettings(peerId: string, patch: ChatSettingsPatch, proof: ChatProof) {
    await wait(200);
    const me = this.meId();
    if (patch.mode === 'cover' && !this.code) throw new ApiError(409, 'Set your private code first', 'no_code');
    this.mayChange(peerId, proof);
    const chat = this.chatFor(me, peerId, true)!;
    if (patch.mode) chat.mode = patch.mode;
    if (patch.theme) chat.theme = patch.theme;
    if (patch.lockMinutes) chat.lockMinutes = patch.lockMinutes;
    this.emitChat(chat);
    return this.summary(chat, me);
  }

  async clearKept(peerId: string, proof: ChatProof) {
    await wait(200);
    const me = this.meId();
    this.mayChange(peerId, proof);
    const chat = this.chatFor(me, peerId, false);
    if (!chat) return 0;
    let removed = 0;
    for (const m of this.inChat(chat)) {
      if (m.kind === 'cover') {
        this.messages.delete(m.id);
        removed++;
      }
    }
    this.emitChat(chat);
    return removed;
  }

  // ---------- messages ----------

  async send(toId: string, body: string, clientId: string) {
    await wait(rand(120, 260));
    const me = this.meId();
    const existing = [...this.messages.values()].find((m) => m.fromId === me && m.clientId === clientId);
    if (existing) return this.outgoing(existing);
    const text = body.replace(/\r\n?/g, '\n').trim();
    if (!text) throw new ApiError(400, 'Message is empty');
    if ([...text].length > MESSAGE_MAX) throw new ApiError(400, `Messages can be up to ${MESSAGE_MAX} characters`);
    const peer = this.users.get(toId);
    if (!peer) throw new ApiError(404, 'That user no longer exists');

    const chat = this.chatFor(me, toId, true)!;
    const m = this.insert(chat, me, toId, text, clientId);
    this.emitChat(chat);
    if (peer.bot) this.botReads(peer, m, chat);
    return this.outgoing(m);
  }

  /** The contact receives and reads (a vanishing message burns; a cover one gets blue ticks), then answers. */
  private botReads(peer: DemoUser, m: DemoMessage, chat: DemoChat) {
    const bot = peer.bot!;
    if (peer.online) {
      this.later(rand(450, 800), () => {
        if (!this.messages.has(m.id)) return;
        m.deliveredAt = Date.now();
        this.events.emit('message:delivered', { id: m.id, chatId: m.chatId, peerId: peer.id });
        this.emitChat(chat);
      });
    }
    this.later(rand(bot.readDelay[0], bot.readDelay[1]), () => {
      if (!this.messages.has(m.id)) return;
      this.setOnline(peer, true);
      window.clearTimeout(peer.offlineTimer);
      if (!bot.online) peer.offlineTimer = this.later(25_000, () => this.setOnline(peer, false));
      const at = Date.now();
      if (m.kind === 'cover') {
        m.deliveredAt ??= at;
        m.readAt = at;
        this.events.emit('message:read', { ids: [m.id], chatId: m.chatId, peerId: peer.id });
      } else {
        this.messages.delete(m.id);
        chat.lastEvent = { type: 'opened', by: peer.id, at };
        this.events.emit('message:opened', { id: m.id, chatId: m.chatId, peerId: peer.id, byMe: false, at });
      }
      this.emitChat(chat);
      this.botReplies(peer);
    });
  }

  private botReplies(peer: DemoUser) {
    if (peer.replying) return;
    peer.replying = true;
    const bot = peer.bot!;
    const line = bot.replies[peer.replyIndex++ % bot.replies.length]!;
    this.later(rand(700, 1200), () => {
      this.events.emit('typing', { from: peer.id, typing: true });
      this.later(Math.min(3500, 900 + line.length * 28), () => {
        this.events.emit('typing', { from: peer.id, typing: false });
        peer.replying = false;
        this.botSend(peer, line);
      });
    });
  }

  private botSend(peer: DemoUser, body: string) {
    if (!this.self) return;
    const chat = this.chatFor(peer.id, this.self.id, true)!;
    const m = this.insert(chat, peer.id, this.self.id, body, '');
    m.deliveredAt = Date.now();
    this.events.emit('message:new', this.incoming(m));
    this.emitChat(chat);
  }

  async open(messageId: string, _unlockToken?: string): Promise<OpenedMessage> {
    await wait(rand(160, 320));
    const me = this.meId();
    const m = this.messages.get(messageId);
    if (!m || m.toId !== me || m.kind !== 'vanish') throw new ApiError(410, 'This message is no longer available');
    this.messages.delete(messageId);
    const chat = this.chatMap.get(m.chatId)!;
    chat.lastEvent = { type: 'opened', by: me, at: Date.now() };
    this.emitChat(chat);
    return { id: m.id, chatId: m.chatId, fromId: m.fromId, body: m.body, createdAt: m.createdAt };
  }

  typing() {}

  delivered() {}

  async watchPresence(userId: string): Promise<Presence | null> {
    const u = this.users.get(userId);
    return u ? { userId, online: u.online, lastSeenAt: u.lastSeenAt } : null;
  }

  unwatchPresence() {}
}
