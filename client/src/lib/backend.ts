import type {
  ChatPreference,
  ChatSummary,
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

export type ConnState = 'connecting' | 'online' | 'offline';

export interface BackendEvents extends ServerToClientEvents {
  connection: (state: ConnState) => void;
  /** The server replaced this device's token (they rotate now and then). The app must keep the new one. */
  token: (token: string) => void;
}

/** Proof for changing chat settings once a code exists: an unlocked chat's token, or the code. */
export interface ChatProof {
  token?: string;
  code?: string;
}

/** What proves who is changing the password: the current password, or (older accounts) the recovery code. */
export interface PasswordProof {
  currentPassword?: string;
  recoveryCode?: string;
}

/** What can be changed about one chat on THIS device. */
export type ChatSettingsPatch = Partial<ChatPreference>;

/**
 * Everything the UI needs from a server. The real app uses SocketBackend (REST + Socket.IO);
 * the demo build swaps in DemoBackend, which simulates contacts in the browser.
 */
export interface Backend {
  readonly demo: boolean;
  checkUsername(username: string): Promise<{ available: boolean; reason: string | null }>;
  register(username: string, password: string, confirmPassword: string): Promise<{ session: Session; recoveryCode: string }>;
  login(username: string, password: string): Promise<Session>;
  /** Forgot the password (or an account from before passwords): the recovery code sets a new one and is replaced. */
  recover(
    username: string,
    recoveryCode: string,
    newPassword: string,
    confirmPassword: string,
  ): Promise<{ session: Session; recoveryCode: string }>;
  /** Connects realtime events for this session. */
  start(session: Session): void;
  stop(): void;
  /** Use this token from now on (another tab of the same browser refreshed it). */
  setToken(token: string): void;
  me(): Promise<Me>;
  logout(): Promise<void>;

  // account security
  changePassword(proof: PasswordProof, newPassword: string, confirmPassword: string): Promise<{ recoveryCode?: string }>;
  /** A new recovery code (the old one stops working). Needs the account password. */
  newRecoveryCode(password: string): Promise<string>;
  /** Set the private code, or change it with the current one. */
  setCode(code: string, proof: { currentCode?: string }): Promise<void>;
  /** Forgot the private code: the account password and the recovery code choose a new one. Returns the new recovery code. */
  resetCode(code: string, password: string, recoveryCode: string): Promise<string>;
  /** True when the code is right. Throws for lockouts and other errors. */
  checkCode(code: string): Promise<boolean>;

  // devices
  devices(): Promise<DeviceInfo[]>;
  revokeDevice(id: string): Promise<void>;
  revokeOthers(): Promise<number>;
  revokeAll(): Promise<void>;

  searchUsers(query: string): Promise<PublicUser[]>;
  userByName(username: string): Promise<PublicUser | null>;
  chats(): Promise<ChatSummary[]>;
  thread(peerId: string): Promise<Thread>;
  send(toId: string, body: string, clientId: string): Promise<OutgoingMessage>;
  /** Reveals a vanishing message once. The server forgets it right after. A cover-mode chat also needs its unlock token. */
  open(messageId: string, unlockToken?: string): Promise<OpenedMessage>;
  typing(to: string, typing: boolean): void;
  delivered(ids: string[]): void;
  watchPresence(userId: string): Promise<Presence | null>;
  unwatchPresence(userId: string): void;

  unlockChat(peerId: string, code: string): Promise<Unlocked>;
  revealChat(peerId: string, token: string, ids: string[]): Promise<RevealedText[]>;
  lockChat(peerId: string, token: string): void;
  /** Tells the server every unlocked chat on this device is locked again. */
  lockAll(): void;
  markSeen(peerId: string): void;
  /** Mode, cover look and auto-lock time for one chat on this device only. Needs the code (or an unlocked chat) once a code exists. */
  setChatSettings(peerId: string, patch: ChatSettingsPatch, proof: ChatProof): Promise<ChatSummary>;
  /** Deletes my kept messages in a chat. The other person's copies are untouched. */
  clearKept(peerId: string, proof: ChatProof): Promise<number>;
  /** Base64 PNGs (512 and 192 px). Returns the icon id used in /m/<id>.webmanifest. */
  uploadDisguiseIcon(png512: string, png192: string, label: string): Promise<{ id: string }>;

  on<K extends keyof BackendEvents>(event: K, fn: BackendEvents[K]): () => void;
}

export class ApiError extends Error {
  readonly status: number;
  /** Server's machine-readable reason, e.g. wrong_code, wrong_password, too_many, no_code, locked, code_required, unavailable. */
  readonly reason: string | null;
  constructor(status: number, message: string, reason: string | null = null) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong';
}
