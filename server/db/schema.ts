// Collections, their validators and their indexes. Everything here is applied by Db.ensureSchema() on start.
//
// Validators use only the plain `bsonType` / `required` / `enum` keywords and never forbid extra fields, so a
// newer version of the app can add a field without a migration. Collections that already exist keep the
// validator they were created with (changing one needs collMod, which an ordinary Atlas user may not have).

import { COVER_THEMES } from '../../shared/protocol.js';
import type { CollectionName } from './port.js';

export interface IndexSpec {
  name: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
  /** Makes it a TTL index: the database deletes documents this many seconds after the indexed date. */
  ttlSeconds?: number;
}

export interface CollectionSpec {
  name: CollectionName;
  validator: Record<string, unknown>;
  indexes: IndexSpec[];
}

const string = { bsonType: 'string' };
const maybeString = { bsonType: ['string', 'null'] };
const date = { bsonType: 'date' };
const maybeDate = { bsonType: ['date', 'null'] };
const number = { bsonType: 'number' };
const bool = { bsonType: 'bool' };

const deviceType = { enum: ['phone', 'tablet', 'computer', 'other'] };
const appKind = { enum: ['web', 'pwa', 'android', 'ios'] };

const copyState = {
  bsonType: 'object',
  required: ['retention', 'deliveredAt', 'seenAt', 'readAt', 'expiresAt', 'purgedAt'],
  properties: {
    retention: { enum: ['vanish', 'keep'] },
    deliveredAt: maybeDate,
    seenAt: maybeDate,
    readAt: maybeDate,
    expiresAt: maybeDate,
    purgedAt: maybeDate,
  },
};

const schema = (required: string[], properties: Record<string, unknown>) => ({
  $jsonSchema: { bsonType: 'object', required, properties },
});

export const SPECS: CollectionSpec[] = [
  {
    name: 'users',
    validator: schema(
      ['_id', 'username', 'normalizedUsername', 'skeleton', 'recoveryCodeHash', 'authVersion', 'accountStatus', 'createdAt', 'updatedAt'],
      {
        _id: string,
        username: { bsonType: 'string', minLength: 3, maxLength: 20 },
        normalizedUsername: { bsonType: 'string', minLength: 3, maxLength: 20 },
        skeleton: string,
        passwordHash: maybeString,
        recoveryCodeHash: string,
        privateCodeHash: maybeString,
        authVersion: number,
        accountStatus: { enum: ['active', 'locked', 'disabled'] },
        createdAt: date,
        updatedAt: date,
        lastSeenAt: maybeDate,
        passwordChangedAt: maybeDate,
      },
    ),
    indexes: [
      { name: 'normalizedUsername_unique', key: { normalizedUsername: 1 }, unique: true },
      { name: 'skeleton', key: { skeleton: 1 } },
    ],
  },
  {
    name: 'sessions',
    validator: schema(
      ['_id', 'userId', 'deviceId', 'tokenHash', 'authVersion', 'deviceMetadata', 'createdAt', 'lastActiveAt', 'rotatedAt', 'expiresAt', 'absoluteExpiresAt'],
      {
        _id: string,
        userId: string,
        deviceId: string,
        tokenHash: string,
        prevTokenHash: maybeString,
        prevValidUntil: maybeDate,
        authVersion: number,
        deviceMetadata: {
          bsonType: 'object',
          required: ['name', 'type', 'app'],
          properties: { name: string, type: deviceType, app: appKind, browser: maybeString, os: maybeString, ipMasked: maybeString },
        },
        createdAt: date,
        lastActiveAt: date,
        rotatedAt: date,
        expiresAt: date,
        absoluteExpiresAt: date,
        revokedAt: maybeDate,
        revokedReason: maybeString,
      },
    ),
    indexes: [
      { name: 'tokenHash_unique', key: { tokenHash: 1 }, unique: true },
      { name: 'prevTokenHash', key: { prevTokenHash: 1 } },
      { name: 'user_device', key: { userId: 1, deviceId: 1 } },
      { name: 'user_active', key: { userId: 1, revokedAt: 1, lastActiveAt: -1 } },
      // The database removes a session once it has expired (revoked sessions are given a day, then go too).
      { name: 'expiresAt_ttl', key: { expiresAt: 1 }, ttlSeconds: 0 },
    ],
  },
  {
    name: 'devices',
    validator: schema(['_id', 'userId', 'deviceId', 'deviceName', 'platform', 'deviceType', 'firstSeenAt', 'lastSeenAt'], {
      _id: string,
      userId: string,
      deviceId: string,
      deviceName: string,
      platform: appKind,
      browser: maybeString,
      os: maybeString,
      deviceType,
      firstSeenAt: date,
      lastSeenAt: date,
      revokedAt: maybeDate,
    }),
    indexes: [{ name: 'user_device_unique', key: { userId: 1, deviceId: 1 }, unique: true }],
  },
  {
    name: 'chats',
    validator: schema(['_id', 'participantIds', 'pairKey', 'createdAt', 'updatedAt', 'nextSeq'], {
      _id: string,
      participantIds: { bsonType: 'array', minItems: 2, maxItems: 2, items: string },
      pairKey: string,
      createdAt: date,
      updatedAt: date,
      nextSeq: number,
      lastSenderId: maybeString,
    }),
    indexes: [
      { name: 'pairKey_unique', key: { pairKey: 1 }, unique: true },
      { name: 'participant_recent', key: { participantIds: 1, updatedAt: -1 } },
    ],
  },
  {
    name: 'messages',
    validator: schema(
      ['_id', 'chatId', 'seq', 'clientId', 'senderId', 'recipientId', 'reply', 'createdAt', 'payload', 'recipientStates', 'deletionStatus'],
      {
        _id: string,
        chatId: string,
        seq: number,
        clientId: string,
        senderId: string,
        recipientId: string,
        reply: bool,
        createdAt: date,
        payload: {
          bsonType: 'object',
          required: ['v', 'kid', 'iv', 'tag', 'ct'],
          properties: { v: number, kid: string, iv: string, tag: string, ct: string },
        },
        expiresAt: maybeDate,
        recipientStates: { bsonType: 'object', required: ['sender', 'recipient'], properties: { sender: copyState, recipient: copyState } },
        deletionStatus: { enum: ['active', 'partial'] },
      },
    ),
    indexes: [
      { name: 'chat_seq_unique', key: { chatId: 1, seq: 1 }, unique: true },
      // Sending the same clientId twice must not create two messages.
      { name: 'sender_client_unique', key: { senderId: 1, clientId: 1 }, unique: true },
      { name: 'recipient_chat_seq', key: { recipientId: 1, chatId: 1, seq: -1 } },
      { name: 'sender_chat_seq', key: { senderId: 1, chatId: 1, seq: -1 } },
      // The sweeper looks for copies whose time is up.
      { name: 'sender_copy_expiry', key: { 'recipientStates.sender.expiresAt': 1 } },
      { name: 'recipient_copy_expiry', key: { 'recipientStates.recipient.expiresAt': 1 } },
      // Backstop only: the sweeper deletes on time, this removes anything it missed.
      { name: 'expiresAt_ttl', key: { expiresAt: 1 }, ttlSeconds: 0 },
    ],
  },
  {
    name: 'deviceChatPreferences',
    validator: schema(['_id', 'userId', 'deviceId', 'chatId', 'mode', 'theme', 'lockPreferences', 'createdAt', 'updatedAt'], {
      _id: string,
      userId: string,
      deviceId: string,
      chatId: string,
      mode: { enum: ['vanish', 'cover'] },
      theme: { enum: [...COVER_THEMES] },
      lockPreferences: { bsonType: 'object', required: ['inactivityMinutes'], properties: { inactivityMinutes: number } },
      createdAt: date,
      updatedAt: date,
    }),
    indexes: [
      { name: 'user_device_chat_unique', key: { userId: 1, deviceId: 1, chatId: 1 }, unique: true },
      { name: 'user_chat_mode', key: { userId: 1, chatId: 1, mode: 1 } },
    ],
  },
  {
    name: 'icons',
    validator: schema(['_id', 'userId', 'label', 'png512', 'png192', 'createdAt'], {
      _id: string,
      userId: string,
      label: string,
      png512: string,
      png192: string,
      createdAt: date,
    }),
    indexes: [{ name: 'user_recent', key: { userId: 1, createdAt: -1 } }],
  },
];
