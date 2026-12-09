// Shapes of the documents stored in MongoDB. Account-level data lives in users, device-level data in
// sessions / devices / deviceChatPreferences, and message-level data in messages.

import type { ChatEventType, CoverTheme } from '../../shared/protocol.js';

export type AccountStatus = 'active' | 'locked' | 'disabled';

export interface UserDoc {
  _id: string;
  /** Shown to other people. Same as normalizedUsername today (usernames are lower-case only). */
  username: string;
  /** Lower-case form with a unique index: "Ada" and "ada" are the same account. */
  normalizedUsername: string;
  /** Look-alike fingerprint ("pr0mise" and "promise" match) used to refuse impersonation at sign-up. */
  skeleton: string;
  /** scrypt hash of the account password. Null only for accounts created before passwords existed. */
  passwordHash: string | null;
  /** Hash of the one-time recovery code. Replaced every time the code is used. */
  recoveryCodeHash: string;
  /** Hash of the private Blink code. Independent of the password and the recovery code. */
  privateCodeHash: string | null;
  /** Counts password resets and sign-out-everywhere. A session from an older count is no longer valid. */
  authVersion: number;
  accountStatus: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date | null;
  passwordChangedAt: Date | null;
}

export type DeviceType = 'phone' | 'tablet' | 'computer' | 'other';
export type AppKind = 'web' | 'pwa' | 'android' | 'ios';

export interface DeviceMetadata {
  /** "Android phone", "Windows computer", "iPhone"... */
  name: string;
  type: DeviceType;
  app: AppKind;
  browser: string | null;
  os: string | null;
  /** Coarse network prefix kept for account protection (last IPv4 octet / IPv6 interface bits removed). */
  ipMasked: string | null;
}

export interface SessionDoc {
  _id: string;
  userId: string;
  deviceId: string;
  /** SHA-256 of the current token. The token itself is never stored. */
  tokenHash: string;
  /** The token before the last rotation, accepted briefly in case the response carrying the new one was lost. */
  prevTokenHash: string | null;
  prevValidUntil: Date | null;
  authVersion: number;
  deviceMetadata: DeviceMetadata;
  createdAt: Date;
  lastActiveAt: Date;
  rotatedAt: Date;
  /** Idle expiry. Also the time the database removes the document. */
  expiresAt: Date;
  /** Hard limit however active the session is. */
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export interface DeviceDoc {
  _id: string;
  userId: string;
  /** Random id the app generated for itself and keeps in its own storage. Not trusted on its own. */
  deviceId: string;
  deviceName: string;
  platform: AppKind;
  browser: string | null;
  os: string | null;
  deviceType: DeviceType;
  firstSeenAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
}

export interface ChatDoc {
  _id: string;
  /** Both user ids, sorted. */
  participantIds: [string, string];
  /** `${participantIds[0]}:${participantIds[1]}`, unique: one chat per pair. */
  pairKey: string;
  createdAt: Date;
  updatedAt: Date;
  /** Next message position in this chat. Used to pick decoy lines and to page through history. */
  nextSeq: number;
  lastSenderId: string | null;
  lastEvent: { type: ChatEventType; userId: string; at: Date } | null;
}

export type Retention = 'vanish' | 'keep';

/** One person's copy of one message. */
export interface CopyState {
  /** vanish: read once, then deleted. keep: stays until its owner deletes it (shown through the cover). */
  retention: Retention;
  /** Recipient copy: a device of theirs has learned about the message. */
  deliveredAt: Date | null;
  /** Recipient copy, keep: the chat was on screen. */
  seenAt: Date | null;
  /** Recipient copy: opened (vanish) or revealed with the private code (keep). */
  readAt: Date | null;
  /** When this copy deletes itself. Null for kept copies. */
  expiresAt: Date | null;
  purgedAt: Date | null;
}

export interface SealedPayload {
  v: 1;
  /** Which server key sealed it, so keys can be rotated. */
  kid: string;
  iv: string;
  tag: string;
  ct: string;
}

export interface MessageDoc {
  _id: string;
  chatId: string;
  seq: number;
  /** Chosen by the sender's app. Sending the same one again returns the original (safe retries). */
  clientId: string;
  senderId: string;
  recipientId: string;
  /** True when it answers the other person. */
  reply: boolean;
  createdAt: Date;
  /** The text, sealed with AES-256-GCM. */
  payload: SealedPayload;
  /** Backstop for the database's own expiry job. Only set when neither copy is kept. */
  expiresAt: Date | null;
  recipientStates: { sender: CopyState; recipient: CopyState };
  deletionStatus: 'active' | 'partial';
}

export interface DeviceChatPreferenceDoc {
  _id: string;
  userId: string;
  deviceId: string;
  chatId: string;
  mode: 'vanish' | 'cover';
  theme: CoverTheme;
  lockPreferences: { inactivityMinutes: number };
  createdAt: Date;
  updatedAt: Date;
}

export interface IconDoc {
  _id: string;
  userId: string;
  label: string;
  /** Base64 PNGs. */
  png512: string;
  png192: string;
  createdAt: Date;
}
