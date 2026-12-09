import crypto from 'node:crypto';
import type { DeviceInfo, PublicUser } from '../../shared/protocol.js';
import type { Config } from '../config.js';
import { DuplicateKeyError, type Db } from '../db/port.js';
import type { DeviceDoc, DeviceMetadata, SessionDoc, UserDoc } from '../db/types.js';
import { hashToken, newId, newToken } from '../security.js';
import { usernameSkeleton } from '../usernames.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
/** How often a busy session writes "last active" to the database. */
const TOUCH_MS = MINUTE;
/** A revoked session stays listed in the database this long, then the database removes it. */
const REVOKED_KEEP_MS = DAY;

export const toPublic = (u: Pick<UserDoc, '_id' | 'username'>): PublicUser => ({ id: u._id, username: u.username });

export interface Authenticated {
  user: UserDoc;
  session: SessionDoc;
  /** Set when this request rotated the token: the app must store it and use it from now on. */
  newToken: string | null;
}

export type Accounts = ReturnType<typeof createAccounts>;

export function createAccounts(db: Db, config: Config) {
  const users = db.collection<UserDoc>('users');
  const sessions = db.collection<SessionDoc>('sessions');
  const devices = db.collection<DeviceDoc>('devices');

  const expiryFor = (createdAt: Date, now: number) =>
    new Date(Math.min(now + config.sessionIdleMs, createdAt.getTime() + config.sessionMaxMs));

  return {
    // ---------- users ----------

    /** Throws DuplicateKeyError when the username is taken. */
    async createUser(p: { username: string; passwordHash: string | null; recoveryHash: string }): Promise<UserDoc> {
      const now = new Date();
      const doc: UserDoc = {
        _id: crypto.randomUUID(),
        username: p.username,
        normalizedUsername: p.username,
        skeleton: usernameSkeleton(p.username),
        passwordHash: p.passwordHash,
        recoveryCodeHash: p.recoveryHash,
        privateCodeHash: null,
        authVersion: 0,
        accountStatus: 'active',
        createdAt: now,
        updatedAt: now,
        lastSeenAt: now,
        passwordChangedAt: p.passwordHash ? now : null,
      };
      await users.insertOne(doc);
      return doc;
    },

    userByName: (username: string) => users.findOne({ normalizedUsername: username }),
    userById: (id: string) => users.findOne({ _id: id }),

    /** True when another account already has a look-alike username. */
    async skeletonTaken(username: string): Promise<boolean> {
      return (await users.countDocuments({ skeleton: usernameSkeleton(username) })) > 0;
    },

    /** Prefix matches first (they use the index), then anywhere in the name. */
    async searchUsers(query: string, excludeId: string): Promise<PublicUser[]> {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const out = new Map<string, PublicUser>();
      const add = (list: UserDoc[]) => {
        for (const u of list) if (u._id !== excludeId && u.accountStatus === 'active') out.set(u._id, toPublic(u));
      };
      add(await users.find({ normalizedUsername: { $regex: `^${escaped}` } }, { limit: 21, sort: { normalizedUsername: 1 }, project: ['username', 'accountStatus'] }));
      if (out.size < 8 && query.length >= 3) {
        add(await users.find({ normalizedUsername: { $regex: escaped } }, { limit: 21, sort: { normalizedUsername: 1 }, project: ['username', 'accountStatus'] }));
      }
      return [...out.values()].slice(0, 20);
    },

    async touchLastSeen(userId: string, at: number) {
      await users.updateOne({ _id: userId }, { $set: { lastSeenAt: new Date(at) } });
    },

    /**
     * Sets a new password and a new recovery code in one step, and ends every session (authVersion +1).
     * `expectedRecoveryHash` makes it a compare-and-set, so one recovery code can't be used twice at once.
     * Returns the updated user, or null when the recovery code was already replaced.
     */
    async completeRecovery(userId: string, expectedRecoveryHash: string, passwordHash: string, newRecoveryHash: string) {
      const now = new Date();
      return users.findOneAndUpdate(
        { _id: userId, recoveryCodeHash: expectedRecoveryHash },
        {
          $set: { passwordHash, recoveryCodeHash: newRecoveryHash, passwordChangedAt: now, updatedAt: now },
          $inc: { authVersion: 1 },
        },
        { returnDocument: 'after' },
      );
    },

    /** Changes the password and ends every session. The caller signs the current device in again. */
    async setPassword(userId: string, passwordHash: string) {
      const now = new Date();
      return users.findOneAndUpdate(
        { _id: userId },
        { $set: { passwordHash, passwordChangedAt: now, updatedAt: now }, $inc: { authVersion: 1 } },
        { returnDocument: 'after' },
      );
    },

    /** A stronger hash for the same password, written after a successful sign-in. */
    async upgradePasswordHash(userId: string, oldHash: string, passwordHash: string) {
      await users.updateOne({ _id: userId, passwordHash: oldHash }, { $set: { passwordHash } });
    },

    async setRecoveryHash(userId: string, hash: string) {
      await users.updateOne({ _id: userId }, { $set: { recoveryCodeHash: hash, updatedAt: new Date() } });
    },

    async setPrivateCodeHash(userId: string, hash: string) {
      await users.updateOne({ _id: userId }, { $set: { privateCodeHash: hash, updatedAt: new Date() } });
    },

    /** Replaces the private code and the recovery code together, only if the recovery code is still the one that was checked. */
    async resetPrivateCode(userId: string, expectedRecoveryHash: string, codeHash: string, newRecoveryHash: string) {
      return users.findOneAndUpdate(
        { _id: userId, recoveryCodeHash: expectedRecoveryHash },
        { $set: { privateCodeHash: codeHash, recoveryCodeHash: newRecoveryHash, updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
    },

    // ---------- sessions and devices ----------

    /**
     * Signs a device in. A device has one session at a time: signing in again from it ends the old one.
     * `replaced` lists the sessions that ended so their sockets can be closed.
     */
    async createSession(p: { user: UserDoc; deviceId: string; meta: DeviceMetadata }) {
      const now = Date.now();
      const at = new Date(now);

      const device = await devices.findOne({ userId: p.user._id, deviceId: p.deviceId });
      const fields = {
        deviceName: p.meta.name,
        platform: p.meta.app,
        browser: p.meta.browser,
        os: p.meta.os,
        deviceType: p.meta.type,
        lastSeenAt: at,
        revokedAt: null,
      };
      if (device) {
        await devices.updateOne({ _id: device._id }, { $set: fields });
      } else {
        try {
          await devices.insertOne({ _id: crypto.randomUUID(), userId: p.user._id, deviceId: p.deviceId, firstSeenAt: at, ...fields });
        } catch (err) {
          if (!(err instanceof DuplicateKeyError)) throw err;
          await devices.updateOne({ userId: p.user._id, deviceId: p.deviceId }, { $set: fields });
        }
      }

      const old = await sessions.find({ userId: p.user._id, deviceId: p.deviceId, revokedAt: null }, { limit: 20, project: ['_id'] });
      if (old.length) {
        await sessions.updateMany(
          { _id: { $in: old.map((s) => s._id) }, revokedAt: null },
          { $set: { revokedAt: at, revokedReason: 'replaced', expiresAt: new Date(now + REVOKED_KEEP_MS) } },
        );
      }

      const token = newToken();
      const session: SessionDoc = {
        _id: newId(),
        userId: p.user._id,
        deviceId: p.deviceId,
        tokenHash: hashToken(token),
        prevTokenHash: null,
        prevValidUntil: null,
        authVersion: p.user.authVersion,
        deviceMetadata: p.meta,
        createdAt: at,
        lastActiveAt: at,
        rotatedAt: at,
        expiresAt: expiryFor(at, now),
        absoluteExpiresAt: new Date(now + config.sessionMaxMs),
        revokedAt: null,
        revokedReason: null,
      };
      await sessions.insertOne(session);
      return { session, token, replaced: old.map((s) => s._id) };
    },

    /**
     * Checks a bearer token against the database on every call, so a revoked device stops working at once.
     * Also keeps "last active" fresh, extends the idle expiry and rotates the token now and then.
     */
    async authenticate(token: string, opts: { rotate?: boolean } = {}): Promise<Authenticated | null> {
      if (!token) return null;
      const now = Date.now();
      const hash = hashToken(token);
      let session = await sessions.findOne({ tokenHash: hash });
      let viaPrevious = false;
      if (!session) {
        session = await sessions.findOne({ prevTokenHash: hash, prevValidUntil: { $gt: new Date(now) } });
        viaPrevious = session !== null;
      }
      if (!session || session.revokedAt || session.expiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) return null;

      const user = await users.findOne({ _id: session.userId });
      if (!user || user.accountStatus !== 'active' || user.authVersion !== session.authVersion) return null;

      let newTok: string | null = null;
      const set: Record<string, unknown> = {};
      if (now - session.lastActiveAt.getTime() >= TOUCH_MS) {
        set.lastActiveAt = new Date(now);
        set.expiresAt = expiryFor(session.createdAt, now);
        await devices.updateOne({ userId: user._id, deviceId: session.deviceId }, { $set: { lastSeenAt: new Date(now) } });
      }
      if (opts.rotate !== false && !viaPrevious && now - session.rotatedAt.getTime() >= config.tokenRotateMs) {
        const candidate = newToken();
        const matched = await sessions.updateOne(
          { _id: session._id, tokenHash: hash },
          {
            $set: {
              ...set,
              tokenHash: hashToken(candidate),
              prevTokenHash: hash,
              prevValidUntil: new Date(now + config.tokenGraceMs),
              rotatedAt: new Date(now),
            },
          },
        );
        if (matched) {
          newTok = candidate;
          Object.keys(set).forEach((k) => delete set[k]);
        }
      }
      if (Object.keys(set).length) await sessions.updateOne({ _id: session._id }, { $set: set });
      return { user, session, newToken: newTok };
    },

    /** After this device changed the password: its own session carries on under the new authVersion. */
    async adoptAuthVersion(sessionId: string, authVersion: number) {
      await sessions.updateOne({ _id: sessionId }, { $set: { authVersion } });
    },

    /** The session ids that are still allowed to be connected (used to drop stale sockets). */
    async liveSessionIds(ids: string[]): Promise<Set<string>> {
      if (!ids.length) return new Set();
      const now = new Date();
      const rows = await sessions.find({ _id: { $in: ids }, revokedAt: null, expiresAt: { $gt: now } }, { limit: ids.length, project: ['_id', 'userId', 'authVersion'] });
      const owners = await users.find({ _id: { $in: [...new Set(rows.map((r) => r.userId))] } }, { limit: rows.length || 1, project: ['_id', 'authVersion', 'accountStatus'] });
      const version = new Map(owners.filter((u) => u.accountStatus === 'active').map((u) => [u._id, u.authVersion]));
      return new Set(rows.filter((r) => version.get(r.userId) === r.authVersion).map((r) => r._id));
    },

    async listDevices(userId: string, currentSessionId: string): Promise<DeviceInfo[]> {
      const rows = await sessions.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } }, { limit: 50, sort: { lastActiveAt: -1 } });
      return rows.map((s) => ({
        id: s._id,
        name: s.deviceMetadata.name,
        type: s.deviceMetadata.type,
        app: s.deviceMetadata.app,
        browser: s.deviceMetadata.browser,
        os: s.deviceMetadata.os,
        loginAt: s.createdAt.getTime(),
        lastActiveAt: s.lastActiveAt.getTime(),
        current: s._id === currentSessionId,
        status: 'active' as const,
      }));
    },

    sessionById: (id: string) => sessions.findOne({ _id: id }),

    /** Signs out one device of this user. Returns false when there is no such active session. */
    async revokeSession(userId: string, sessionId: string, reason = 'revoked'): Promise<boolean> {
      const now = new Date();
      const s = await sessions.findOneAndUpdate(
        { _id: sessionId, userId, revokedAt: null },
        { $set: { revokedAt: now, revokedReason: reason, expiresAt: new Date(now.getTime() + REVOKED_KEEP_MS) } },
        { returnDocument: 'before' },
      );
      return s !== null;
    },

    /** Signs out every device except `keepSessionId`. Returns the sessions that were ended. */
    async revokeOthers(userId: string, keepSessionId: string): Promise<string[]> {
      const rows = await sessions.find({ userId, revokedAt: null, _id: { $ne: keepSessionId } }, { limit: 200, project: ['_id'] });
      if (!rows.length) return [];
      const now = new Date();
      await sessions.updateMany(
        { _id: { $in: rows.map((r) => r._id) }, revokedAt: null },
        { $set: { revokedAt: now, revokedReason: 'signed out from another device', expiresAt: new Date(now.getTime() + REVOKED_KEEP_MS) } },
      );
      return rows.map((r) => r._id);
    },

    /** Ends everything: the counter on the account makes every existing token useless immediately. */
    async revokeAll(userId: string): Promise<string[]> {
      await users.updateOne({ _id: userId }, { $inc: { authVersion: 1 } });
      const rows = await sessions.find({ userId, revokedAt: null }, { limit: 200, project: ['_id'] });
      const now = new Date();
      if (rows.length) {
        await sessions.updateMany(
          { _id: { $in: rows.map((r) => r._id) }, revokedAt: null },
          { $set: { revokedAt: now, revokedReason: 'signed out everywhere', expiresAt: new Date(now.getTime() + REVOKED_KEEP_MS) } },
        );
      }
      return rows.map((r) => r._id);
    },

    /** After a credential change: marks the sessions of the old authVersion as revoked (they were already invalid). */
    async markStaleSessionsRevoked(userId: string, authVersion: number): Promise<string[]> {
      const rows = await sessions.find({ userId, revokedAt: null, authVersion: { $ne: authVersion } }, { limit: 200, project: ['_id'] });
      if (!rows.length) return [];
      const now = new Date();
      await sessions.updateMany(
        { _id: { $in: rows.map((r) => r._id) }, revokedAt: null },
        { $set: { revokedAt: now, revokedReason: 'credentials changed', expiresAt: new Date(now.getTime() + REVOKED_KEEP_MS) } },
      );
      return rows.map((r) => r._id);
    },

    /** Removes expired sessions. The database's TTL index does this too; this is the explicit version. */
    async sweepSessions(now = Date.now()): Promise<number> {
      return sessions.deleteMany({ expiresAt: { $lte: new Date(now) } });
    },
  };
}
