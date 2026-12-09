import { useSyncExternalStore } from 'react';
import {
  APP_NAME,
  DEFAULT_LOCK_MINUTES,
  type ChatPreference,
  type ChatSummary,
  type IncomingMessage,
  type Me,
  type OutgoingMessage,
  type Presence,
  type PublicUser,
  type RevealedText,
  type Session,
  type Thread,
} from '@shared/protocol';
import { ApiError, errorMessage, type Backend, type ConnState } from './lib/backend';
import { onAppBackground, setNativeAppIcon } from './lib/native';
import { applyDisguiseToHead, isFakeApp, loadDisguise, saveDisguise, type Disguise } from './lib/disguise';
import { copyText, randomId } from './lib/format';

// ---------- state shape ----------

/** A vanishing message sent to me. */
export interface InItem {
  kind: 'in';
  key: string;
  id: string;
  createdAt: number;
  /** sealed: not opened yet · open: on screen with its timer running · burning: vanishing */
  phase: 'sealed' | 'opening' | 'open' | 'burning';
  body?: string;
}

/** A vanishing message I sent. */
export interface OutItem {
  kind: 'out';
  key: string;
  id: string | null;
  clientId: string;
  createdAt: number;
  body: string;
  phase: 'sending' | 'sent' | 'delivered' | 'opened' | 'burning' | 'failed';
  error?: string;
}

/** A kept message in a cover chat, either direction. Shown as a decoy line unless `body` is known. */
export interface CoverItem {
  kind: 'cover';
  key: string;
  id: string | null;
  clientId: string | null;
  mine: boolean;
  createdAt: number;
  /** Position in the chat; 0 until the server has assigned it. */
  seq: number;
  reply: boolean;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  /** Real text: only while the chat is unlocked, or for something I just typed. */
  body?: string;
  error?: string;
}

export type Item = InItem | OutItem | CoverItem;
export const isMine = (i: Item) => i.kind === 'out' || (i.kind === 'cover' && i.mine);

export interface ThreadState {
  status: 'loading' | 'ready' | 'error';
  items: Item[];
}

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
  /** Set for "new message" toasts so they close when that chat opens. */
  peerId?: string;
}

export interface State {
  boot: 'loading' | 'ready';
  demo: boolean;
  session: Session | null;
  /** A private Blink code exists. */
  hasCode: boolean;
  /** False for an account from before passwords: it is asked to add one. */
  hasPassword: boolean;
  /** What /me said; false until it has answered, so nothing is asked of the person too early. */
  meLoaded: boolean;
  deviceId: string;
  sessionId: string;
  conn: ConnState;
  chats: ChatSummary[];
  chatsLoaded: boolean;
  threads: Record<string, ThreadState>;
  active: PublicUser | null;
  typing: Record<string, true>;
  presence: Record<string, Presence>;
  /** peerId -> unlock token, for cover chats whose real text is on screen. */
  unlocked: Record<string, string>;
  disguise: Disguise;
  /** The fake app (calculator, weather, calendar) is in front of the real one. */
  gate: boolean;
  toasts: Toast[];
}

const signedOut = {
  session: null,
  hasCode: false,
  hasPassword: true,
  meLoaded: false,
  deviceId: '',
  sessionId: '',
  conn: 'connecting' as ConnState,
  chats: [],
  chatsLoaded: false,
  threads: {},
  active: null,
  typing: {},
  presence: {},
  unlocked: {},
} satisfies Partial<State>;

const firstDisguise = loadDisguise();
let state: State = {
  boot: 'loading',
  demo: false,
  toasts: [],
  disguise: firstDisguise,
  gate: isFakeApp(firstDisguise.kind),
  ...signedOut,
};
const listeners = new Set<() => void>();

export const getState = () => state;

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  if (Object.keys(p).length === 0) return;
  state = { ...state, ...p };
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Select a slice of state. Return existing objects or primitives, not new ones. */
export function useApp<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

// ---------- helpers ----------

let backend: Backend | null = null;
export function api(): Backend {
  if (!backend) throw new Error('Backend not ready');
  return backend;
}

const IS_DEMO = import.meta.env.MODE === 'demo';
const SESSION_KEY = 'blink.session.v1';

function loadSession(): Session | null {
  if (IS_DEMO) return null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

const KNOWN_KEY = 'blink.known.v1';

/** True once someone has signed in on this device: signed-out visitors then land on "Sign in", not "Create account". */
export function hasSignedInBefore(): boolean {
  if (IS_DEMO) return false;
  try {
    return localStorage.getItem(KNOWN_KEY) === '1';
  } catch {
    return false;
  }
}

function saveSession(session: Session | null) {
  if (IS_DEMO) return;
  try {
    if (session) {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      localStorage.setItem(KNOWN_KEY, '1');
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    /* storage unavailable: stay signed in for this visit only */
  }
}

const OUT_RANK: Record<OutItem['phase'], number> = { failed: -1, sending: 0, sent: 1, delivered: 2, opened: 3, burning: 4 };
const maxPhase = (a: OutItem['phase'], b: OutItem['phase']) => (OUT_RANK[b] > OUT_RANK[a] ? b : a);
const COVER_RANK: Record<CoverItem['status'], number> = { failed: -1, sending: 0, sent: 1, delivered: 2, read: 3 };
const maxStatus = (a: CoverItem['status'], b: CoverItem['status']) => (COVER_RANK[b] > COVER_RANK[a] ? b : a);

/** Status that arrived before we knew a message's server id (e.g. delivered before the send response). */
const earlyStatus = new Map<string, 'delivered' | 'opened' | 'read'>();

function rememberEarly(id: string, status: 'delivered' | 'opened' | 'read') {
  if (earlyStatus.size > 500) earlyStatus.clear();
  earlyStatus.set(id, status);
}

function sortChats(chats: ChatSummary[]) {
  return [...chats].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

function upsertChat(chat: ChatSummary) {
  set((s) => ({ chats: sortChats([chat, ...s.chats.filter((c) => c.id !== chat.id)]) }));
}

export const chatWith = (s: State, peerId: string) => s.chats.find((c) => c.peer.id === peerId);

function byTime(a: Item, b: Item) {
  return a.createdAt - b.createdAt;
}

function insertSorted(items: Item[], item: Item) {
  const next = [...items, item];
  return next.length > 1 && byTime(next[next.length - 2]!, item) > 0 ? next.sort(byTime) : next;
}

/** Maps items, returning the same array when nothing changed. */
function mapItems(items: Item[], fn: (i: Item) => Item) {
  let changed = false;
  const next = items.map((i) => {
    const n = fn(i);
    if (n !== i) changed = true;
    return n;
  });
  return changed ? next : items;
}

function updateThread(
  peerId: string,
  fn: (items: Item[]) => Item[],
  opts: { create?: boolean; status?: ThreadState['status'] } = {},
) {
  set((s) => {
    const prev = s.threads[peerId];
    if (!prev && !opts.create) return {};
    const base = prev ?? { status: 'ready' as const, items: [] };
    const items = fn(base.items);
    const status = opts.status ?? base.status;
    if (prev && items === prev.items && status === prev.status) return {};
    return { threads: { ...s.threads, [peerId]: { status, items } } };
  });
}

function findItem(peerId: string, key: string) {
  return state.threads[peerId]?.items.find((i) => i.key === key);
}

const myId = () => state.session?.user.id ?? '';

// ---------- boot & session ----------

let bootPromise: Promise<void> | null = null;

export function bootstrap() {
  return (bootPromise ??= (async () => {
    const b: Backend =
      import.meta.env.MODE === 'demo'
        ? new (await import('./lib/demoBackend')).DemoBackend()
        : new (await import('./lib/socketBackend')).SocketBackend();
    backend = b;
    wireEvents(b);
    initRouting();
    initPrivacyLocks();
    if (!IS_DEMO) window.addEventListener('storage', onStorage);
    const saved = loadSession();
    set({ boot: 'ready', demo: b.demo });
    if (saved) startSession(saved);
    else if (state.disguise.kind !== 'none') setDisguise({ kind: 'none' });
  })());
}

function startSession(session: Session) {
  saveSession(session);
  set({ ...signedOut, session });
  api().start(session);
  void loadChats();
  void refreshMe();
  void syncFromHash();
}

function applyMe(me: Me) {
  set({ hasCode: me.hasCode, hasPassword: me.hasPassword, deviceId: me.deviceId, sessionId: me.sessionId, meLoaded: true });
}

/** Re-reads the account state (after a password or code change). */
export async function refreshMe() {
  try {
    applyMe(await api().me());
  } catch {
    /* a 401 is handled by session:revoked; anything else is retried the next time */
  }
}

export function completeSignIn(session: Session) {
  startSession(session);
}

export async function logout() {
  try {
    await api().logout();
  } catch {
    /* signing out locally anyway */
  }
  localSignOut();
}

function localSignOut(message?: string) {
  api().stop();
  api().setToken('');
  saveSession(null);
  for (const t of typingTimers.values()) clearTimeout(t);
  typingTimers.clear();
  for (const t of seenTimers.values()) clearTimeout(t);
  seenTimers.clear();
  revealQueue.clear();
  outbox.clear();
  earlyStatus.clear();
  // Everything private goes with the session: unlock tokens, decrypted text, the open chat.
  set({ ...signedOut, gate: false });
  // A disguise needs an account behind it; without one it would just be a calculator.
  if (state.disguise.kind !== 'none') setDisguise({ kind: 'none' });
  if (!IS_DEMO && location.hash) history.replaceState(null, '', location.pathname + location.search);
  if (message) toast(message, { ms: 6000 });
}

/**
 * The server said this device's session is gone (it was revoked, the password changed, or the token expired).
 * Two tabs of one browser share storage, so before signing out we check once whether another tab already
 * holds a newer token.
 */
let verifying = false;
async function sessionMaybeRevoked() {
  if (!state.session || verifying) return;
  verifying = true;
  try {
    const stored = loadSession();
    if (stored && stored.user.id === state.session.user.id && stored.token !== state.session.token) {
      api().setToken(stored.token);
      set({ session: stored });
    }
    try {
      applyMe(await api().me());
      return; // still valid
    } catch (err) {
      // Offline or a database hiccup says nothing about the session: stay in and try again later.
      if (!(err instanceof ApiError && err.status === 401)) return;
    }
    localSignOut('You were signed out. Sign in again with your username and password.');
  } finally {
    verifying = false;
  }
}

/** Another tab signed in, out, or got a fresh token: follow it. */
function onStorage(e: StorageEvent) {
  if (e.key !== SESSION_KEY || !state.session) return;
  if (!e.newValue) {
    void sessionMaybeRevoked();
    return;
  }
  const stored = loadSession();
  if (stored && stored.user.id === state.session.user.id && stored.token !== state.session.token) {
    api().setToken(stored.token);
    set({ session: stored });
  }
}

export async function loadChats() {
  try {
    const chats = await api().chats();
    set({ chats: sortChats(chats), chatsLoaded: true });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    set({ chatsLoaded: true });
    if (err instanceof ApiError && err.reason === 'unavailable') toast(err.message, { ms: 6000 });
  }
}

// ---------- realtime events ----------

function wireEvents(b: Backend) {
  b.on('connection', (conn) => {
    const was = state.conn;
    set({ conn });
    if (conn === 'online' && was !== 'online' && state.session) {
      // Catch up on anything that happened while we were disconnected.
      void loadChats();
      const peer = state.active;
      if (peer) {
        void refreshThread(peer.id);
        void watchPresence(peer.id);
      }
    }
  });

  b.on('session:revoked', () => void sessionMaybeRevoked());

  b.on('token', (token) => {
    if (!state.session) return;
    const session = { ...state.session, token };
    saveSession(session);
    set({ session });
  });

  b.on('chat:update', (chat) => upsertChat(chat));

  b.on('message:new', (m) => {
    b.delivered([m.id]);
    setTyping(m.fromId, false);
    updateThread(m.fromId, (items) => (items.some((i) => i.id === m.id) ? items : insertSorted(items, incomingItem(m))));
    if (m.kind === 'cover' && state.active?.id === m.fromId) {
      scheduleSeen(m.fromId);
      if (state.unlocked[m.fromId]) queueReveal(m.fromId, m.id);
    }
    announce(m);
  });

  b.on('message:sent', (m) => reconcileOutgoing(m.toId, m));

  b.on('message:delivered', ({ id, peerId }) => setMyStatus(peerId, [id], 'delivered'));

  b.on('message:read', ({ ids, peerId }) => setMyStatus(peerId, ids, 'read'));

  b.on('message:opened', ({ id, peerId, byMe }) => {
    if (byMe) {
      // Opened on another of my devices: it's gone here too.
      updateThread(peerId, (items) => items.filter((i) => !(i.kind === 'in' && i.id === id && i.phase === 'sealed')));
    } else {
      setMyStatus(peerId, [id], 'opened');
    }
  });

  b.on('message:expired', ({ id, peerId }) => {
    updateThread(peerId, (items) => items.filter((i) => i.id !== id || (i.kind === 'in' && i.phase !== 'sealed')));
  });

  b.on('typing', ({ from, typing }) => setTyping(from, typing));

  b.on('presence', (p) => set((s) => ({ presence: { ...s.presence, [p.userId]: p } })));
}

function incomingItem(m: IncomingMessage): Item {
  if (m.kind === 'cover') {
    return {
      kind: 'cover',
      key: m.id,
      id: m.id,
      clientId: null,
      mine: false,
      createdAt: m.createdAt,
      seq: m.seq,
      reply: m.reply,
      status: 'delivered',
    };
  }
  return { kind: 'in', key: m.id, id: m.id, createdAt: m.createdAt, phase: 'sealed' };
}

/** Ticks on my own messages, for both kinds. */
function setMyStatus(peerId: string, ids: string[], status: 'delivered' | 'opened' | 'read') {
  const wanted = new Set(ids);
  const found = new Set<string>();
  updateThread(peerId, (items) =>
    mapItems(items, (i) => {
      if (!i.id || !wanted.has(i.id)) return i;
      if (i.kind === 'out') {
        found.add(i.id);
        const phase = status === 'read' ? i.phase : maxPhase(i.phase, status);
        return phase === i.phase ? i : { ...i, phase };
      }
      if (i.kind === 'cover' && i.mine) {
        found.add(i.id);
        const next = status === 'opened' ? i.status : maxStatus(i.status, status);
        return next === i.status ? i : { ...i, status: next };
      }
      return i;
    }),
  );
  for (const id of ids) if (!found.has(id)) rememberEarly(id, status);
}

function coverStatusOf(m: { status: OutgoingMessage['status'] }, early?: string): CoverItem['status'] {
  let s: CoverItem['status'] = m.status;
  if (early === 'delivered' || early === 'read') s = maxStatus(s, early);
  return s;
}

function reconcileOutgoing(peerId: string, m: OutgoingMessage, typed?: string) {
  const early = earlyStatus.get(m.id);
  earlyStatus.delete(m.id);
  updateThread(peerId, (items) => {
    const idx = items.findIndex((i) => (i.kind === 'out' || i.kind === 'cover') && (i.clientId === m.clientId || i.id === m.id));
    const cur = idx >= 0 ? items[idx]! : null;
    let next: Item;
    if (m.kind === 'cover') {
      const prev = cur?.kind === 'cover' ? cur : null;
      const status = coverStatusOf(m, early);
      next = {
        kind: 'cover',
        key: cur?.key ?? m.clientId,
        id: m.id,
        clientId: m.clientId,
        mine: true,
        createdAt: cur?.createdAt ?? m.createdAt,
        seq: m.seq,
        reply: m.reply,
        status: prev ? maxStatus(prev.status === 'failed' ? 'sending' : prev.status, status) : status,
        // Keep your own text only if the chat didn't lock while it was being sent.
        body: prev?.body ?? (state.unlocked[peerId] ? typed : undefined),
      };
      if (prev && prev.id === next.id && prev.seq === next.seq && prev.status === next.status && prev.body === next.body && !prev.error) {
        return items;
      }
    } else {
      const prev = cur?.kind === 'out' ? cur : null;
      let phase: OutItem['phase'] = early && early !== 'read' ? maxPhase(m.status === 'read' ? 'delivered' : m.status, early) : m.status === 'read' ? 'delivered' : m.status;
      if (prev) phase = maxPhase(prev.phase === 'failed' ? 'sending' : prev.phase, phase);
      next = {
        kind: 'out',
        key: cur?.key ?? m.clientId,
        id: m.id,
        clientId: m.clientId,
        createdAt: cur?.createdAt ?? m.createdAt,
        body: m.body ?? typed ?? (cur && 'body' in cur && cur.body ? cur.body : ''),
        phase,
      };
      if (prev && prev.id === next.id && prev.phase === next.phase && !prev.error) return items;
    }
    if (idx === -1) return insertSorted(items, next);
    const copy = items.slice();
    copy[idx] = next;
    return copy;
  });
}

// ---------- chats ----------

export async function openChat(peer: PublicUser) {
  const prev = state.active;
  if (prev?.id === peer.id) return;
  if (prev) leaveThread(prev.id);
  set((s) => ({
    active: peer,
    threads: s.threads[peer.id] ? s.threads : { ...s.threads, [peer.id]: { status: 'loading', items: [] } },
    toasts: s.toasts.some((t) => t.peerId === peer.id) ? s.toasts.filter((t) => t.peerId !== peer.id) : s.toasts,
  }));
  void watchPresence(peer.id);
  await refreshThread(peer.id);
}

export function closeChat() {
  const prev = state.active;
  if (!prev) return;
  leaveThread(prev.id);
  set({ active: null });
}

/** Leaving a chat: vanishing messages read in this visit are spent, and a cover chat locks again. */
function leaveThread(peerId: string) {
  api().unwatchPresence(peerId);
  lockChat(peerId);
  updateThread(peerId, (items) =>
    items.filter(
      (i) =>
        !(i.kind === 'in' && (i.phase === 'open' || i.phase === 'burning')) &&
        !(i.kind === 'out' && (i.phase === 'opened' || i.phase === 'burning')),
    ),
  );
}

async function refreshThread(peerId: string) {
  try {
    const t = await api().thread(peerId);
    mergeThread(peerId, t);
    if (t.chat) upsertChat(t.chat);
    if (state.unlocked[peerId]) {
      const missing = state.threads[peerId]?.items.filter((i) => i.kind === 'cover' && i.id && i.body === undefined) ?? [];
      for (const i of missing) queueReveal(peerId, i.id!);
    }
  } catch (err) {
    updateThread(peerId, (items) => items, { status: 'error' });
    toast(errorMessage(err));
  }
}

function mergeThread(peerId: string, t: Thread) {
  const me = myId();
  const serverIn = new Set(t.incoming.map((m) => m.id));
  const serverOut = new Map(t.outgoing.map((m) => [m.clientId, m]));
  const serverCover = new Map(t.cover.map((m) => [m.clientId ?? m.id, m]));
  updateThread(
    peerId,
    (items) => {
      const next: Item[] = [];
      const seenIn = new Set<string>();
      const seenOut = new Set<string>();
      const seenCover = new Set<string>();
      for (const it of items) {
        if (it.kind === 'in') {
          seenIn.add(it.id);
          // A sealed message the server no longer has was opened elsewhere or expired.
          if (it.phase === 'sealed' && !serverIn.has(it.id)) continue;
          next.push(it);
        } else if (it.kind === 'out') {
          const s = serverOut.get(it.clientId);
          if (s) {
            seenOut.add(it.clientId);
            const phase = maxPhase(it.phase, s.status === 'read' ? 'delivered' : s.status);
            next.push(phase === it.phase && it.id === s.id ? it : { ...it, id: s.id, phase });
          } else if (it.phase !== 'sent' && it.phase !== 'delivered') {
            next.push(it); // still sending, failed, or vanishing on screen
          }
          // sent/delivered but gone from the server: it was opened or expired while we were away.
        } else {
          const s = serverCover.get(it.key) ?? (it.id ? t.cover.find((m) => m.id === it.id) : undefined);
          if (s) {
            seenCover.add(s.clientId ?? s.id);
            const status = it.mine ? maxStatus(it.status, s.status) : it.status;
            next.push(
              it.id === s.id && it.seq === s.seq && status === it.status
                ? it
                : { ...it, id: s.id, seq: s.seq, reply: s.reply, status },
            );
          } else if (it.status === 'sending' || it.status === 'failed') {
            next.push(it);
          }
        }
      }
      for (const m of t.incoming) {
        if (!seenIn.has(m.id)) next.push({ kind: 'in', key: m.id, id: m.id, createdAt: m.createdAt, phase: 'sealed' });
      }
      for (const m of t.outgoing) {
        if (seenOut.has(m.clientId)) continue;
        const early = earlyStatus.get(m.id);
        const base: OutItem['phase'] = m.status === 'read' ? 'delivered' : m.status;
        next.push({
          kind: 'out',
          key: m.clientId,
          id: m.id,
          clientId: m.clientId,
          createdAt: m.createdAt,
          body: m.body ?? '',
          phase: early && early !== 'read' ? maxPhase(base, early) : base,
        });
      }
      for (const m of t.cover) {
        const key = m.clientId ?? m.id;
        if (seenCover.has(key)) continue;
        next.push({
          kind: 'cover',
          key,
          id: m.id,
          clientId: m.clientId,
          mine: m.fromId === me,
          createdAt: m.createdAt,
          seq: m.seq,
          reply: m.reply,
          status: m.fromId === me ? coverStatusOf(m, earlyStatus.get(m.id)) : 'delivered',
        });
      }
      return next.sort(byTime);
    },
    { create: true, status: 'ready' },
  );
}

async function watchPresence(peerId: string) {
  const p = await api().watchPresence(peerId);
  if (p) set((s) => ({ presence: { ...s.presence, [p.userId]: p } }));
}

const seenTimers = new Map<string, number>();
function scheduleSeen(peerId: string) {
  window.clearTimeout(seenTimers.get(peerId));
  seenTimers.set(
    peerId,
    window.setTimeout(() => {
      seenTimers.delete(peerId);
      if (state.active?.id === peerId) api().markSeen(peerId);
    }, 400),
  );
}

// ---------- cover chats: code & unlocking ----------

export type CodeResult = 'ok' | 'wrong' | { error: string };

function codeError(err: unknown): CodeResult {
  if (err instanceof ApiError && err.reason === 'wrong_code') return 'wrong';
  return { error: errorMessage(err) };
}

/** Enter the code on a chat: its real messages show until the chat is left or the app goes to the background. */
export async function unlockChat(peerId: string, code: string): Promise<CodeResult> {
  const locks = lockCount(peerId);
  try {
    const r = await api().unlockChat(peerId, code);
    if (lockCount(peerId) !== locks) {
      // The chat was left or the app hidden while the code was checked: it stays locked.
      api().lockChat(peerId, r.token);
      return { error: 'Locked again. Enter your code once more.' };
    }
    set((s) => ({ unlocked: { ...s.unlocked, [peerId]: r.token } }));
    applyRevealed(peerId, r.messages);
    return 'ok';
  } catch (err) {
    return codeError(err);
  }
}

function applyRevealed(peerId: string, texts: RevealedText[]) {
  if (!texts.length) return;
  const byId = new Map(texts.map((t) => [t.id, t.body]));
  updateThread(peerId, (items) =>
    mapItems(items, (i) => {
      if (i.kind !== 'cover' || !i.id) return i;
      const body = byId.get(i.id);
      return body === undefined || body === i.body ? i : { ...i, body };
    }),
  );
}

/** Each lock bumps its chat's count, so an unlock that was still on its way can tell it arrived too late. */
const lockCounts = new Map<string, number>();
const lockCount = (peerId: string) => lockCounts.get(peerId) ?? 0;

/** Text of cover messages not yet sent, so a retry still works after locking hid it from the screen. */
const outbox = new Map<string, string>();

/** Hides the real text again, also on messages still being sent. */
export function lockChat(peerId: string) {
  lockCounts.set(peerId, lockCount(peerId) + 1);
  const token = state.unlocked[peerId];
  if (token) {
    api().lockChat(peerId, token);
    set((s) => {
      const unlocked = { ...s.unlocked };
      delete unlocked[peerId];
      return { unlocked };
    });
  }
  updateThread(peerId, (items) =>
    mapItems(items, (i) => (i.kind === 'cover' && i.body !== undefined ? { ...i, body: undefined } : i)),
  );
}

export function lockAll() {
  for (const peerId of Object.keys(state.threads)) lockChat(peerId);
  // Belt and braces: the server forgets every unlock for this device, even ones this page lost track of.
  if (state.session) api().lockAll();
}

const revealQueue = new Map<string, Set<string>>();
const revealTimers = new Map<string, number>();

function queueReveal(peerId: string, id: string) {
  const ids = revealQueue.get(peerId) ?? new Set<string>();
  ids.add(id);
  revealQueue.set(peerId, ids);
  window.clearTimeout(revealTimers.get(peerId));
  revealTimers.set(
    peerId,
    window.setTimeout(async () => {
      const batch = [...(revealQueue.get(peerId) ?? [])];
      revealQueue.delete(peerId);
      const token = state.unlocked[peerId];
      if (!token || !batch.length) return;
      try {
        const texts = await api().revealChat(peerId, token, batch);
        // Locked while this was on its way: drop it.
        if (state.unlocked[peerId] === token) applyRevealed(peerId, texts);
      } catch (err) {
        // The unlock ran out (e.g. the server restarted): lock and let the owner re-enter the code.
        if (err instanceof ApiError && err.reason === 'locked' && state.unlocked[peerId] === token) lockChat(peerId);
      }
    }, 120),
  );
}

export type CodeSaved = { ok: true; recoveryCode?: string } | { ok: false; message: string };

function codeSaveFailure(err: unknown): CodeSaved {
  if (err instanceof ApiError) {
    if (err.reason === 'wrong_code') return { ok: false, message: 'Your current code was wrong' };
    if (err.reason === 'wrong_password') return { ok: false, message: 'That password is wrong' };
    if (err.reason === 'wrong_recovery') return { ok: false, message: 'That recovery code is wrong' };
  }
  return { ok: false, message: errorMessage(err) };
}

/** Set the private code the first time, or change it with the current one. */
export async function saveCode(code: string, proof: { currentCode?: string } = {}): Promise<CodeSaved> {
  try {
    await api().setCode(code, proof);
    set({ hasCode: true });
    // The server forgot every unlock when the code changed.
    for (const peerId of Object.keys(state.unlocked)) lockChat(peerId);
    return { ok: true };
  } catch (err) {
    return codeSaveFailure(err);
  }
}

/** Forgot the private code: password + recovery code choose a new one. Returns the replacement recovery code. */
export async function resetPrivateCode(code: string, password: string, recoveryCode: string): Promise<CodeSaved> {
  try {
    const next = await api().resetCode(code, password, recoveryCode);
    set({ hasCode: true });
    for (const peerId of Object.keys(state.unlocked)) lockChat(peerId);
    return { ok: true, recoveryCode: next };
  } catch (err) {
    return codeSaveFailure(err);
  }
}

/**
 * Changes how one chat behaves on THIS device (mode, cover look, auto-lock minutes). The server keeps these per
 * account + device + chat, so nothing here changes what the other person or your other devices see.
 */
export async function saveChatSettings(peerId: string, patch: Partial<ChatPreference>, code?: string) {
  const before = chatWith(state, peerId)?.mode ?? 'vanish';
  const chat = await api().setChatSettings(peerId, patch, { token: state.unlocked[peerId], code });
  upsertChat(chat);
  if (patch.mode && patch.mode !== before) {
    if (patch.mode === 'vanish') lockChat(peerId);
    await refreshThread(peerId);
  }
  return chat;
}

/** Deletes the messages kept on this account for a chat. The other person's copies stay where they are. */
export async function clearKeptMessages(peerId: string, code?: string) {
  const removed = await api().clearKept(peerId, { token: state.unlocked[peerId], code });
  updateThread(peerId, (items) => items.filter((i) => i.kind !== 'cover'));
  await refreshThread(peerId);
  return removed;
}

// ---------- disguise ----------

export function setDisguise(d: Disguise) {
  saveDisguise(d);
  applyDisguiseToHead(d);
  void setNativeAppIcon(d.kind); // the Android app's launcher icon; a no-op everywhere else
  set({ disguise: d, gate: false });
}

/** Show the fake app now, e.g. to try the disguise out. */
export function showGate() {
  if (isFakeApp(state.disguise.kind)) set({ gate: true });
}

/** The code typed into the fake app. Opens the real app when it's right. */
export async function openFromGate(code: string): Promise<CodeResult> {
  if (!state.session) return 'wrong';
  try {
    await bootstrap();
    const ok = await api().checkCode(code);
    if (!ok) return 'wrong';
    set({ gate: false });
    return 'ok';
  } catch (err) {
    return codeError(err);
  }
}

/** Checks the private code without opening anything (it guards privacy settings such as the disguise). */
export async function checkPrivateCode(code: string): Promise<CodeResult> {
  try {
    return (await api().checkCode(code)) ? 'ok' : 'wrong';
  } catch (err) {
    return codeError(err);
  }
}

let lockPausedUntil = 0;
/** Leaving the page on purpose for a moment (the photo picker) shouldn't put the disguise back up. */
export function pauseLocking(ms = 120_000) {
  lockPausedUntil = Date.now() + ms;
}
export function resumeLocking() {
  lockPausedUntil = Date.now() + 1500;
}

/** Last tap, key press or scroll. A chat that was unlocked locks itself when this gets old enough. */
let lastActivity = Date.now();
export function noteActivity() {
  lastActivity = Date.now();
}

function lockMinutesFor(peerId: string) {
  return chatWith(state, peerId)?.lockMinutes ?? DEFAULT_LOCK_MINUTES;
}

function relockWhenAway() {
  if (Date.now() < lockPausedUntil) return;
  // Leaving the app: hide real text and put the fake app back in front.
  lockAll();
  if (state.session && isFakeApp(state.disguise.kind)) set({ gate: true });
}

function initPrivacyLocks() {
  applyDisguiseToHead(state.disguise);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) relockWhenAway();
  });
  // iOS Safari and the installed app also fire this when the page is put away.
  window.addEventListener('pagehide', relockWhenAway);
  // The Android app tells us when it goes to the background or the phone locks.
  onAppBackground(relockWhenAway);

  for (const type of ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const) {
    window.addEventListener(type, noteActivity, { passive: true, capture: true });
  }
  window.setInterval(() => {
    if (!state.session) return;
    const idle = Date.now() - lastActivity;
    for (const peerId of Object.keys(state.unlocked)) {
      if (idle >= lockMinutesFor(peerId) * 60_000) lockChat(peerId);
    }
    // The disguised app (calculator, weather, calendar) comes back after the same quiet spell.
    if (!state.gate && isFakeApp(state.disguise.kind) && idle >= DEFAULT_LOCK_MINUTES * 60_000) set({ gate: true });
  }, 10_000);
}

// ---------- messages ----------

export async function sendMessage(peer: PublicUser, text: string) {
  const clientId = randomId();
  const cover = chatWith(state, peer.id)?.mode === 'cover';
  const now = Date.now();
  const item: Item = cover
    ? { kind: 'cover', key: clientId, id: null, clientId, mine: true, createdAt: now, seq: 0, reply: false, status: 'sending', body: text }
    : { kind: 'out', key: clientId, id: null, clientId, createdAt: now, body: text, phase: 'sending' };
  if (cover) outbox.set(clientId, text);
  updateThread(peer.id, (items) => [...items, item], { create: true });
  await deliver(peer.id, clientId, text);
}

export function retrySend(peerId: string, clientId: string) {
  const it = findItem(peerId, clientId);
  const text = it?.kind === 'cover' ? outbox.get(clientId) : it?.body;
  if (!it || !text) return;
  if (it.kind === 'out' && it.phase === 'failed') {
    updateThread(peerId, (items) => mapItems(items, (i) => (i.key === clientId ? ({ ...i, phase: 'sending', error: undefined } as OutItem) : i)));
  } else if (it.kind === 'cover' && it.status === 'failed') {
    updateThread(peerId, (items) => mapItems(items, (i) => (i.key === clientId ? ({ ...i, status: 'sending', error: undefined } as CoverItem) : i)));
  } else {
    return;
  }
  void deliver(peerId, clientId, text);
}

async function deliver(peerId: string, clientId: string, text: string) {
  try {
    reconcileOutgoing(peerId, await api().send(peerId, text, clientId), text);
    outbox.delete(clientId);
  } catch (err) {
    updateThread(peerId, (items) =>
      mapItems(items, (i) => {
        if (i.kind === 'out' && i.clientId === clientId && i.phase === 'sending') return { ...i, phase: 'failed', error: errorMessage(err) };
        if (i.kind === 'cover' && i.clientId === clientId && i.status === 'sending') return { ...i, status: 'failed', error: errorMessage(err) };
        return i;
      }),
    );
  }
}

export async function openMessage(peerId: string, id: string) {
  const it = findItem(peerId, id);
  if (!it || it.kind !== 'in' || it.phase !== 'sealed') return;
  const patch = (p: Partial<InItem>) =>
    updateThread(peerId, (items) => mapItems(items, (i) => (i.kind === 'in' && i.id === id ? { ...i, ...p } : i)));
  patch({ phase: 'opening' });
  try {
    const m = await api().open(id, state.unlocked[peerId]);
    patch({ phase: 'open', body: m.body });
    showHoldTipOnce();
  } catch (err) {
    if (err instanceof ApiError && err.reason === 'locked') {
      // This chat is kept behind its cover on this device, and the code has not been entered (or timed out).
      lockChat(peerId);
      patch({ phase: 'sealed' });
    } else if (err instanceof ApiError && (err.status === 410 || err.status === 404)) {
      removeItem(peerId, id);
      toast('That message is no longer available');
    } else {
      patch({ phase: 'sealed' });
      toast(errorMessage(err));
    }
  }
}

let holdTipShown = false;
function showHoldTipOnce() {
  if (holdTipShown) return;
  holdTipShown = true;
  try {
    if (localStorage.getItem('blink.tip.hold')) return;
    localStorage.setItem('blink.tip.hold', '1');
  } catch {
    /* no storage: show it once per visit */
  }
  toast('Tip: press and hold a message to pause its timer', { ms: 5000 });
}

/** Starts the vanishing animation. */
export function burn(peerId: string, key: string) {
  updateThread(peerId, (items) =>
    mapItems(items, (i) => {
      if (i.key !== key) return i;
      if (i.kind === 'in' && i.phase !== 'burning') return { ...i, phase: 'burning' };
      if (i.kind === 'out' && i.phase !== 'burning') return { ...i, phase: 'burning' };
      return i;
    }),
  );
}

export function removeItem(peerId: string, key: string) {
  updateThread(peerId, (items) => items.filter((i) => i.key !== key));
}

// ---------- typing ----------

const typingTimers = new Map<string, number>();

function setTyping(peerId: string, on: boolean) {
  window.clearTimeout(typingTimers.get(peerId));
  typingTimers.delete(peerId);
  if (on) {
    typingTimers.set(peerId, window.setTimeout(() => setTyping(peerId, false), 6000));
    if (!state.typing[peerId]) set((s) => ({ typing: { ...s.typing, [peerId]: true } }));
  } else if (state.typing[peerId]) {
    set((s) => {
      const typing = { ...s.typing };
      delete typing[peerId];
      return { typing };
    });
  }
}

export function sendTyping(peerId: string, on: boolean) {
  backend?.typing(peerId, on);
}

// ---------- toasts & notifications ----------

let toastSeq = 0;

export function toast(text: string, opts: { action?: Toast['action']; ms?: number; peerId?: string } = {}) {
  const t: Toast = { id: ++toastSeq, text, action: opts.action, peerId: opts.peerId };
  set((s) => ({ toasts: [...s.toasts.filter((x) => !t.peerId || x.peerId !== t.peerId).slice(-2), t] }));
  window.setTimeout(() => dismissToast(t.id), opts.ms ?? 3500);
}

export function dismissToast(id: number) {
  set((s) => (s.toasts.some((t) => t.id === id) ? { toasts: s.toasts.filter((t) => t.id !== id) } : {}));
}

function announce(m: IncomingMessage) {
  const peer = { id: m.fromId, username: m.fromUsername };
  // A disguised app stays quiet: no banners or pings that give it away.
  if (state.disguise.kind !== 'none' || state.gate) return;
  if (document.hidden) {
    void systemNotification(peer);
    return;
  }
  // The chat list already shows new messages; only nudge when you're inside another chat on a phone.
  const listHidden = state.active !== null && !window.matchMedia?.('(min-width: 900px)').matches;
  if (listHidden && state.active?.id !== peer.id) {
    toast(`New message from ${peer.username}`, {
      action: { label: 'View', run: () => goToChat(peer) },
      ms: 4500,
      peerId: peer.id,
    });
  }
}

export function notificationsAvailable() {
  return !IS_DEMO && typeof Notification !== 'undefined';
}

export async function enableNotifications() {
  if (!notificationsAvailable()) return;
  const result = await Notification.requestPermission();
  toast(
    result === 'granted'
      ? "Notifications are on. You'll get a ping when the app is in the background."
      : 'Notifications are blocked. You can allow them in your browser settings.',
  );
}

async function systemNotification(peer: PublicUser) {
  if (!notificationsAvailable() || Notification.permission !== 'granted') return;
  // Never put message text in a notification: it would outlive the message.
  const options: NotificationOptions = {
    body: 'New message · tap to view',
    tag: `chat-${peer.id}`,
    icon: '/icons/icon-192.png',
    data: { username: peer.username },
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(peer.username, options);
    else new Notification(peer.username, options);
  } catch {
    /* ignore */
  }
}

export async function shareUsername(username: string) {
  const text = `Message me on ${APP_NAME}: @${username}`;
  const url = IS_DEMO ? '' : `${location.origin}${location.pathname}#/chat/${encodeURIComponent(username)}`;
  if (navigator.share && url) {
    try {
      await navigator.share({ title: APP_NAME, text, url });
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }
  toast((await copyText(url ? `${text} ${url}` : text)) ? 'Copied. Paste it anywhere to share.' : "Couldn't copy. Your username is @" + username);
}

// ---------- navigation ----------
// The open chat lives in the URL hash (#/chat/username) so the phone's back button works
// and a shared link opens a chat. The demo build keeps it in memory.

const peerCache = new Map<string, PublicUser>();
let pushedChat = false;

export function goToChat(peer: PublicUser) {
  if (IS_DEMO) {
    void openChat(peer);
    return;
  }
  peerCache.set(peer.username, peer);
  const target = `#/chat/${encodeURIComponent(peer.username)}`;
  if (location.hash === target) return;
  if (location.hash.startsWith('#/chat/')) {
    history.replaceState(null, '', target);
  } else {
    history.pushState(null, '', target);
    pushedChat = true;
  }
  void syncFromHash();
}

export function goBack() {
  if (IS_DEMO || !location.hash.startsWith('#/chat/')) {
    closeChat();
    return;
  }
  if (pushedChat) {
    pushedChat = false;
    history.back();
  } else {
    history.replaceState(null, '', location.pathname + location.search);
    void syncFromHash();
  }
}

function initRouting() {
  if (IS_DEMO) return;
  window.addEventListener('popstate', () => void syncFromHash());
  window.addEventListener('hashchange', () => void syncFromHash());
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
    const username = (e.data as { type?: string; username?: string } | null)?.username;
    if ((e.data as { type?: string })?.type === 'open-chat' && username) {
      location.hash = `#/chat/${encodeURIComponent(username)}`;
    }
  });
}

async function syncFromHash() {
  if (IS_DEMO || !state.session) return;
  const match = location.hash.match(/^#\/chat\/([^/?#]+)/);
  if (!match) {
    pushedChat = false;
    closeChat();
    return;
  }
  const username = decodeURIComponent(match[1]!).toLowerCase();
  if (state.active?.username === username) return;
  if (username === state.session.user.username) {
    history.replaceState(null, '', location.pathname + location.search);
    toast("That's your own username. Share it so people can message you.");
    return;
  }
  const known = peerCache.get(username) ?? state.chats.find((c) => c.peer.username === username)?.peer;
  const peer = known ?? (await api().userByName(username).catch(() => null));
  if (!peer) {
    history.replaceState(null, '', location.pathname + location.search);
    closeChat();
    toast(`No one has the username @${username}`);
    return;
  }
  void openChat(peer);
}

// ---------- devices ----------

/** Signs this device and every other one out, then returns to the sign-in screen. */
export async function signOutEverywhere() {
  try {
    await api().revokeAll();
  } catch (err) {
    toast(errorMessage(err));
    return;
  }
  localSignOut();
}
