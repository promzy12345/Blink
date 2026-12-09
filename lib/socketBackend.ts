import { io, type Socket } from 'socket.io-client';
import type {
  ChatSummary,
  ClientToServerEvents,
  DeviceInfo,
  Me,
  OpenedMessage,
  OutgoingMessage,
  Presence,
  PublicUser,
  RevealedText,
  ServerToClientEvents,
  Session,
  Thread,
  Unlocked,
} from '@shared/protocol';
import { ApiError, type Backend, type BackendEvents, type ChatProof, type ChatSettingsPatch, type PasswordProof } from './backend';
import { deviceHello } from './device';
import { Emitter } from './emitter';

// Leave VITE_API_URL empty when the server also serves the app (the default).
// Set it (e.g. https://api.example.com) when the client is hosted somewhere else.
const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server hands out a fresh device token now and then in this header. */
const TOKEN_HEADER = 'X-Blink-Token';

export class SocketBackend implements Backend {
  readonly demo = false;
  private token: string | null = null;
  private socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;
  private events = new Emitter<BackendEvents>();

  on<K extends keyof BackendEvents>(event: K, fn: BackendEvents[K]) {
    return this.events.on(event, fn);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api${path}`, {
        method,
        cache: 'no-store',
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, "Can't reach the server. Check your connection.");
    }
    // Tokens rotate: keep the new one (and tell the app, which stores it) before anything else.
    const rotated = res.headers.get(TOKEN_HEADER);
    if (rotated && this.token && rotated !== this.token) {
      this.token = rotated;
      this.events.emit('token', rotated);
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string }) | null;
    if (!res.ok) {
      // 401 on a signed-in request only ever means the session is gone (wrong passwords and codes come back as 403,
      // wrong sign-in details as 401 `bad_credentials`, which never happens while signed in).
      if (res.status === 401 && this.token && data?.reason === 'signed_out') this.events.emit('session:revoked');
      throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.reason ?? null);
    }
    return data as T;
  }

  checkUsername(username: string) {
    return this.request<{ available: boolean; reason: string | null }>(
      'GET',
      `/username/${encodeURIComponent(username)}`,
    );
  }

  register(username: string, password: string, confirmPassword: string) {
    return this.request<{ session: Session; recoveryCode: string }>('POST', '/register', {
      username,
      password,
      confirmPassword,
      device: deviceHello(),
    });
  }

  async login(username: string, password: string) {
    return (await this.request<{ session: Session }>('POST', '/login', { username, password, device: deviceHello() })).session;
  }

  recover(username: string, recoveryCode: string, newPassword: string, confirmPassword: string) {
    return this.request<{ session: Session; recoveryCode: string }>('POST', '/recover', {
      username,
      recoveryCode,
      newPassword,
      confirmPassword,
      device: deviceHello(),
    });
  }

  start(session: Session) {
    this.stop();
    this.token = session.token;
    this.events.emit('connection', 'connecting');
    // A function, so a reconnect after a token rotation uses the newest token.
    const opts = { auth: (cb: (data: object) => void) => cb({ token: this.token ?? '' }) };
    const s: Socket<ServerToClientEvents, ClientToServerEvents> = API_BASE ? io(API_BASE, opts) : io(opts);

    s.on('connect', () => this.events.emit('connection', 'online'));
    s.on('disconnect', () => this.events.emit('connection', 'connecting'));
    s.on('connect_error', (err) => {
      if (err.message === 'unauthorized') this.events.emit('session:revoked');
      else this.events.emit('connection', 'offline');
    });

    s.on('message:new', (m) => this.events.emit('message:new', m));
    s.on('message:sent', (m) => this.events.emit('message:sent', m));
    s.on('message:delivered', (p) => this.events.emit('message:delivered', p));
    s.on('message:opened', (p) => this.events.emit('message:opened', p));
    s.on('message:read', (p) => this.events.emit('message:read', p));
    s.on('message:expired', (p) => this.events.emit('message:expired', p));
    s.on('chat:update', (c) => this.events.emit('chat:update', c));
    s.on('typing', (p) => this.events.emit('typing', p));
    s.on('presence', (p) => this.events.emit('presence', p));
    s.on('session:revoked', () => this.events.emit('session:revoked'));
    this.socket = s;
  }

  setToken(token: string) {
    this.token = token || null;
  }

  stop() {
    if (!this.socket) return;
    this.socket.removeAllListeners();
    this.socket.disconnect();
    this.socket = null;
  }

  me() {
    return this.request<Me>('GET', '/me');
  }

  async changePassword(proof: PasswordProof, newPassword: string, confirmPassword: string) {
    const r = await this.request<{ ok: true; recoveryCode?: string }>('POST', '/me/password', {
      ...proof,
      newPassword,
      confirmPassword,
    });
    return r.recoveryCode ? { recoveryCode: r.recoveryCode } : {};
  }

  async newRecoveryCode(password: string) {
    return (await this.request<{ recoveryCode: string }>('POST', '/me/recovery-code', { password })).recoveryCode;
  }

  async resetCode(code: string, password: string, recoveryCode: string) {
    return (await this.request<{ recoveryCode: string }>('POST', '/me/code/reset', { code, password, recoveryCode }))
      .recoveryCode;
  }

  async devices() {
    return (await this.request<{ devices: DeviceInfo[] }>('GET', '/me/devices')).devices;
  }

  async revokeDevice(id: string) {
    await this.request('POST', `/me/devices/${encodeURIComponent(id)}/revoke`);
  }

  async revokeOthers() {
    return (await this.request<{ revoked: number }>('POST', '/me/devices/revoke-others')).revoked;
  }

  async revokeAll() {
    await this.request('POST', '/me/devices/revoke-all');
  }

  async logout() {
    // Disconnect first, so the server's "session revoked" push doesn't come back to us as a surprise sign-out.
    this.stop();
    try {
      await this.request('POST', '/logout');
    } finally {
      this.token = null;
    }
  }

  async searchUsers(query: string) {
    return (await this.request<{ users: PublicUser[] }>('GET', `/users/search?q=${encodeURIComponent(query)}`)).users;
  }

  async userByName(username: string) {
    try {
      return (await this.request<{ user: PublicUser }>('GET', `/users/by-name/${encodeURIComponent(username)}`)).user;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  }

  async chats() {
    return (await this.request<{ chats: ChatSummary[] }>('GET', '/chats')).chats;
  }

  thread(peerId: string) {
    return this.request<Thread>('GET', `/chats/${encodeURIComponent(peerId)}`);
  }

  async send(toId: string, body: string, clientId: string) {
    // Sends are idempotent on clientId, so retrying after a dropped connection never duplicates.
    return (await this.request<{ message: OutgoingMessage }>('POST', '/messages', { toId, body, clientId })).message;
  }

  async open(messageId: string, unlockToken?: string): Promise<OpenedMessage> {
    const path = `/messages/${encodeURIComponent(messageId)}/open`;
    const body = unlockToken ? { token: unlockToken } : {};
    try {
      return (await this.request<{ message: OpenedMessage }>('POST', path, body)).message;
    } catch (err) {
      // The server keeps an opened message for a few seconds so a lost response can be retried once.
      if (!(err instanceof ApiError) || err.status !== 0) throw err;
      await sleep(900);
      return (await this.request<{ message: OpenedMessage }>('POST', path, body)).message;
    }
  }

  async setCode(code: string, proof: { currentCode?: string }) {
    await this.request('POST', '/me/code', { code, ...proof });
  }

  async checkCode(code: string) {
    try {
      await this.request('POST', '/me/check-code', { code });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.reason === 'wrong_code') return false;
      throw err;
    }
  }

  unlockChat(peerId: string, code: string) {
    return this.request<Unlocked>('POST', `/chats/${encodeURIComponent(peerId)}/unlock`, { code });
  }

  async revealChat(peerId: string, token: string, ids: string[]): Promise<RevealedText[]> {
    const r = await this.request<{ messages: RevealedText[] }>('POST', `/chats/${encodeURIComponent(peerId)}/reveal`, {
      token,
      ids,
    });
    return r.messages;
  }

  lockChat(peerId: string, token: string) {
    void this.request('POST', `/chats/${encodeURIComponent(peerId)}/lock`, { token }).catch(() => {});
  }

  markSeen(peerId: string) {
    void this.request('POST', `/chats/${encodeURIComponent(peerId)}/seen`, {}).catch(() => {});
  }

  lockAll() {
    void this.request('POST', '/me/lock', {}).catch(() => {});
  }

  async setChatSettings(peerId: string, patch: ChatSettingsPatch, proof: ChatProof) {
    const r = await this.request<{ chat: ChatSummary }>('POST', `/chats/${encodeURIComponent(peerId)}/settings`, {
      ...patch,
      ...proof,
    });
    return r.chat;
  }

  async clearKept(peerId: string, proof: ChatProof) {
    const r = await this.request<{ removed: number }>('POST', `/chats/${encodeURIComponent(peerId)}/clear-kept`, proof);
    return r.removed;
  }

  uploadDisguiseIcon(png512: string, png192: string, label: string) {
    return this.request<{ id: string }>('POST', '/me/disguise-icon', { png512, png192, label });
  }

  typing(to: string, typing: boolean) {
    // volatile: dropped instead of queued when offline, so stale "typing…" never arrives late.
    this.socket?.volatile.emit('typing', { to, typing });
  }

  delivered(ids: string[]) {
    if (ids.length) this.socket?.emit('delivered', { ids });
  }

  watchPresence(userId: string): Promise<Presence | null> {
    const s = this.socket;
    if (!s?.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      s.timeout(5000).emit('presence:watch', userId, (err: Error | null, p: Presence | null) =>
        resolve(err ? null : p),
      );
    });
  }

  unwatchPresence(userId: string) {
    this.socket?.emit('presence:unwatch', userId);
  }
}
