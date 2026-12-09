// Types and rules shared by the server and the client.
// Keep this file free of runtime imports so both sides can use it as-is.

export const APP_NAME = 'Blink';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const MESSAGE_MAX = 2000;
/** How many unopened vanishing messages one person may have waiting for another. */
export const MAX_PENDING_PER_PAIR = 200;
/** How many cover messages a thread loads at once (newest kept). */
export const COVER_PAGE = 300;

export const RESERVED_USERNAMES = [
  'admin', 'administrator', 'root', 'support', 'help', 'system', 'blink', 'official',
  'moderator', 'mod', 'staff', 'team', 'security', 'api', 'null', 'undefined', 'me', 'you',
  'owner', 'ceo', 'noreply', 'no_reply', 'abuse', 'privacy', 'legal', 'billing', 'service',
  'blinkapp', 'blinkofficial', 'blinksupport', 'blink_team', 'blink_support', 'blink.team',
];
const RESERVED = new Set(RESERVED_USERNAMES);

/** Lower-case, trim and drop a leading "@". */
export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

/** A human-readable problem with a normalized username, or null when it is fine. */
export function usernameProblem(u: string): string | null {
  if (u.length < USERNAME_MIN) return `Use at least ${USERNAME_MIN} characters`;
  if (u.length > USERNAME_MAX) return `Use at most ${USERNAME_MAX} characters`;
  if (!/^[a-z0-9._]+$/.test(u)) return 'Only letters, numbers, dots and underscores';
  if (u.startsWith('.') || u.endsWith('.')) return "Can't start or end with a dot";
  if (u.includes('..')) return "Can't have two dots in a row";
  if (!/[a-z]/.test(u)) return 'Include at least one letter';
  if (RESERVED.has(u)) return 'That username is reserved';
  return null;
}

// ---------- password ----------
// The account password signs you in. It is not the private Blink code and not the recovery code.

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'qwertyui',
  'qwertyuiop', 'qwerty123', 'qwerty12345', '12345678', '123456789', '1234567890', '987654321', '11111111',
  '00000000', '1q2w3e4r', '1q2w3e4r5t', 'zaq12wsx', 'qazwsxedc', 'asdfghjk', 'asdfghjkl', 'asdf1234',
  'iloveyou', 'iloveyou1', 'admin123', 'welcome1', 'welcome123', 'letmein1', 'letmein123', 'abc12345',
  'abcd1234', 'football', 'baseball', 'monkey123', 'dragon123', 'master123', 'sunshine', 'princess',
  'whatever', 'trustno1', 'changeme', 'changeme123', 'blink123', 'blinkblink', 'nigeria123', 'lagos123',
]);

/** A human-readable problem with a password, or null when it is fine. Long passphrases are welcome. */
export function passwordProblem(password: string, username = ''): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(password)) return 'That password is too easy to guess';
  const name = username.toLowerCase();
  if (name.length >= 3 && lower.includes(name) && lower.replace(name, '').replace(/[^a-z]/g, '').length < 3) {
    return "Don't build your password from your username";
  }
  return null;
}

// ---------- private Blink code ----------
// One short code per account, separate from the password. It reveals cover chats, opens the app from a
// disguise and guards the privacy settings.

export const CODE_MIN = 4;
export const CODE_MAX = 8;

export function codeProblem(code: string): string | null {
  if (!/^\d*$/.test(code)) return 'Use numbers only';
  if (code.length < CODE_MIN || code.length > CODE_MAX) return `Use ${CODE_MIN} to ${CODE_MAX} numbers`;
  return null;
}

// ---------- chat modes ----------

/**
 * vanish: read once, then deleted (the default). cover: kept, but shown as a decoy conversation until unlocked.
 * Each person (and each of their devices) chooses this for themselves; it never changes what the other person sees.
 */
export type ChatMode = 'vanish' | 'cover';
export type MessageKind = ChatMode;

export const COVER_THEMES = ['school', 'business', 'work', 'family'] as const;
export type CoverTheme = (typeof COVER_THEMES)[number];
export const DEFAULT_THEME: CoverTheme = 'school';

/** How long an unlocked chat stays readable without any activity. */
export const LOCK_MINUTE_OPTIONS = [1, 2, 5, 10, 30] as const;
export const DEFAULT_LOCK_MINUTES = 5;
export function isLockMinutes(value: unknown): value is number {
  return typeof value === 'number' && (LOCK_MINUTE_OPTIONS as readonly number[]).includes(value);
}

export const THEME_LABELS: Record<CoverTheme, string> = {
  school: 'School',
  business: 'Business',
  work: 'Work',
  family: 'Family',
};

export function isTheme(value: unknown): value is CoverTheme {
  return typeof value === 'string' && (COVER_THEMES as readonly string[]).includes(value);
}

// ---------- users & sessions ----------

export interface PublicUser {
  id: string;
  username: string;
}

export interface Session {
  token: string;
  user: PublicUser;
}

/** What the app is running as, so the Devices screen can say "Android app" or "Installed app". */
export type AppKind = 'web' | 'pwa' | 'android' | 'ios';
export type DeviceType = 'phone' | 'tablet' | 'computer' | 'other';

/** Sent by the app when it signs in. The server also reads the User-Agent and does not trust this alone. */
export interface DeviceHello {
  /** Random id the app made for itself and keeps in its own storage. */
  id: string;
  app: AppKind;
}

export interface Me {
  user: PublicUser;
  hasCode: boolean;
  /** False for accounts made before passwords existed. They are asked to upgrade. */
  hasPassword: boolean;
  deviceId: string;
  sessionId: string;
}

/** One signed-in device, as shown under Profile → Security → Your Devices. */
export interface DeviceInfo {
  /** The session's id. Revoking it signs that device out. */
  id: string;
  name: string;
  type: DeviceType;
  app: AppKind;
  browser: string | null;
  os: string | null;
  loginAt: number;
  lastActiveAt: number;
  current: boolean;
  status: 'active';
}

/** read: the other person unlocked the chat and saw the real text (cover messages only). */
export type OutgoingStatus = 'sent' | 'delivered' | 'read';

// ---------- messages ----------

/**
 * How a new incoming message first arrives. Never includes the text: vanishing messages reveal it
 * once when opened, cover messages only after the owner enters their code.
 */
export interface IncomingMessage {
  id: string;
  chatId: string;
  fromId: string;
  fromUsername: string;
  createdAt: number;
  kind: MessageKind;
  /** Position in the chat (used to pick the decoy line for cover messages). */
  seq: number;
  /** True when it answers the other person (the previous message was theirs). */
  reply: boolean;
}

/** A message I sent. The text is included only for vanishing messages still waiting to be opened. */
export interface OutgoingMessage {
  id: string;
  clientId: string;
  chatId: string;
  toId: string;
  createdAt: number;
  kind: MessageKind;
  seq: number;
  reply: boolean;
  status: OutgoingStatus;
  body?: string;
}

/** A kept cover message in a thread, either direction, without its text. */
export interface CoverMessage {
  id: string;
  clientId: string | null;
  fromId: string;
  createdAt: number;
  seq: number;
  reply: boolean;
  status: OutgoingStatus;
}

/** What the recipient gets back, once, when they open a vanishing message. */
export interface OpenedMessage {
  id: string;
  chatId: string;
  fromId: string;
  body: string;
  createdAt: number;
}

/** Real text of cover messages, handed out only after the code is checked. */
export interface RevealedText {
  id: string;
  body: string;
}

export interface Unlocked {
  /** Lets this device fetch new cover texts in this chat for a while without re-entering the code. */
  token: string;
  messages: RevealedText[];
}

// ---------- chats ----------

export type ChatEventType = 'message' | 'opened' | 'expired';

export interface LastMessage {
  id: string;
  seq: number;
  kind: MessageKind;
  reply: boolean;
  fromMe: boolean;
  at: number;
  status: OutgoingStatus;
}

export interface ChatSummary {
  id: string;
  peer: PublicUser;
  lastActivityAt: number;
  /** Waiting for me: sealed vanishing messages plus cover messages I haven't seen. */
  unread: number;
  /** My vanishing messages the other person has not opened yet. */
  pendingOut: number;
  outStatus: OutgoingStatus | null;
  lastEvent: { type: ChatEventType; byMe: boolean; at: number } | null;
  /** How this chat behaves on THIS device. The other person's choice is never visible here. */
  mode: ChatMode;
  /** How this chat is disguised on this device. */
  theme: CoverTheme;
  /** Minutes without activity before an unlocked chat locks itself again. */
  lockMinutes: number;
  last: LastMessage | null;
}

export interface ChatPreference {
  mode: ChatMode;
  theme: CoverTheme;
  lockMinutes: number;
}

export interface Thread {
  peer: PublicUser;
  chat: ChatSummary | null;
  /** Vanishing messages waiting for me (sealed). */
  incoming: IncomingMessage[];
  /** My vanishing messages not opened yet. */
  outgoing: OutgoingMessage[];
  /** Kept cover messages, oldest first, without text. */
  cover: CoverMessage[];
}

export interface Presence {
  userId: string;
  online: boolean;
  lastSeenAt: number | null;
}

// ---------- realtime ----------

export interface ServerToClientEvents {
  'message:new': (m: IncomingMessage) => void;
  'message:sent': (m: OutgoingMessage) => void;
  'message:delivered': (p: { id: string; chatId: string; peerId: string }) => void;
  'message:opened': (p: { id: string; chatId: string; peerId: string; byMe: boolean; at: number }) => void;
  'message:read': (p: { ids: string[]; chatId: string; peerId: string }) => void;
  'message:expired': (p: { id: string; chatId: string; peerId: string }) => void;
  'chat:update': (c: ChatSummary) => void;
  typing: (p: { from: string; typing: boolean }) => void;
  presence: (p: Presence) => void;
  'session:revoked': () => void;
}

export interface ClientToServerEvents {
  typing: (p: { to: string; typing: boolean }) => void;
  delivered: (p: { ids: string[] }) => void;
  'presence:watch': (userId: string, ack: (p: Presence | null) => void) => void;
  'presence:unwatch': (userId: string) => void;
}
