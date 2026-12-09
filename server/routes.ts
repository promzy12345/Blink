import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import {
  DEFAULT_LOCK_MINUTES,
  MAX_PENDING_PER_PAIR,
  MESSAGE_MAX,
  USERNAME_MAX,
  codeProblem,
  isLockMinutes,
  isTheme,
  normalizeUsername,
  passwordProblem,
  usernameProblem,
  type ChatPreference,
  type Me,
} from '../shared/protocol.js';
import type { Config } from './config.js';
import { DatabaseUnavailableError, DuplicateKeyError } from './db/port.js';
import type { SessionDoc, UserDoc } from './db/types.js';
import { describeDevice, parseHello } from './devices.js';
import { FailureLimiter, RateLimiter } from './rateLimit.js';
import type { Realtime } from './realtime.js';
import {
  hashPassword,
  hashRecoveryCode,
  maskIp,
  newId,
  newRecoveryCode,
  verifyPassword,
  verifyPasswordAgainstNothing,
  verifyRecoveryCode,
} from './security.js';
import { toPublic, type Store } from './store/index.js';
import { looksLikeReservedName } from './usernames.js';

interface Auth {
  user: UserDoc;
  session: SessionDoc;
}

const MINUTE = 60_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Anything longer than this is not a real password; refusing it early keeps the hash step cheap. */
const SECRET_INPUT_MAX = 1024;

export const TOKEN_HEADER = 'X-Blink-Token';

/** `reason` is a stable machine-readable code for errors the client handles specially. */
function fail(res: Response, status: number, error: string, reason?: string) {
  res.status(status).json(reason ? { error, reason } : { error });
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const bodyOf = (req: Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

/** A base64 PNG of exactly size×size pixels, or null. */
function decodePng(value: unknown, size: number, maxBytes: number): Buffer | null {
  if (typeof value !== 'string' || value.length > maxBytes * 1.4) return null;
  const buf = Buffer.from(value.replace(/^data:image\/png;base64,/, ''), 'base64');
  if (buf.length < 33 || buf.length > maxBytes || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width === size && height === size ? buf : null;
}

/** Groups several failure counters so one attempt is checked, counted up front and given back when it succeeds. */
function attempts(pairs: Array<[FailureLimiter, string]>) {
  return {
    blocked: () => pairs.some(([limiter, key]) => limiter.blocked(key)),
    start: () => pairs.forEach(([limiter, key]) => limiter.fail(key)),
    succeeded: () => pairs.forEach(([limiter, key]) => limiter.forgive(key)),
  };
}

export function createApi(store: Store, rt: Realtime, config: Config) {
  const { accounts, chats, vault } = store;
  const api = express.Router();
  // Icon uploads are the only big bodies; everything else stays tiny.
  api.use('/me/disguise-icon', express.json({ limit: '2mb' }));
  api.use(express.json({ limit: '16kb' }));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const limit = (count: number, windowMs: number) =>
    new RateLimiter(Math.max(1, Math.round(count * config.rateLimitScale)), windowMs);
  const limits = {
    register: limit(10, 60 * MINUTE),
    login: limit(60, 15 * MINUTE),
    recover: limit(20, 15 * MINUTE),
    check: limit(120, MINUTE),
    search: limit(90, MINUTE),
    send: limit(40, 10_000),
    open: limit(240, MINUTE),
    icon: limit(10, 60 * MINUTE),
    security: limit(30, 15 * MINUTE),
  };
  // These protect secrets from guessing, so the rate-limit scale does not loosen them.
  const failures = {
    loginIp: new FailureLimiter(30, 15 * MINUTE),
    loginPair: new FailureLimiter(5, 15 * MINUTE),
    loginName: new FailureLimiter(12, 15 * MINUTE),
    recoverIp: new FailureLimiter(15, 15 * MINUTE),
    recoverName: new FailureLimiter(5, 15 * MINUTE),
    privateCode: new FailureLimiter(8, 15 * MINUTE),
    accountSecret: new FailureLimiter(8, 15 * MINUTE),
  };
  const ip = (req: Request) => req.ip || req.socket.remoteAddress || 'unknown';
  /** Background work after a response: a failure here must never turn into an error for the person. */
  const fire = (work: Promise<unknown>) => void work.catch((err) => console.error('Background task failed:', (err as Error).name));

  // ---------- unlocked chats ----------
  // A token proves the private code was entered for one chat, on one signed-in device, a short while ago.

  interface Unlock {
    userId: string;
    sessionId: string;
    peerId: string;
    idleMs: number;
    expiresAt: number;
  }
  const unlocks = new Map<string, Unlock>();
  setInterval(() => {
    const now = Date.now();
    for (const [token, u] of unlocks) if (u.expiresAt <= now) unlocks.delete(token);
  }, MINUTE).unref();

  const grantUnlock = (a: Auth, peerId: string, lockMinutes: number) => {
    const token = crypto.randomBytes(24).toString('base64url');
    // A little longer than the app's own inactivity timer, so the app locks first and the server never surprises it.
    const idleMs = lockMinutes * MINUTE + 30_000;
    unlocks.set(token, { userId: a.user._id, sessionId: a.session._id, peerId, idleMs, expiresAt: Date.now() + idleMs });
    return token;
  };
  const isUnlocked = (token: string, a: Auth, peerId: string) => {
    const u = token ? unlocks.get(token) : undefined;
    const now = Date.now();
    if (!u || u.userId !== a.user._id || u.sessionId !== a.session._id || u.peerId !== peerId || u.expiresAt <= now) return false;
    u.expiresAt = now + u.idleMs;
    return true;
  };
  const dropUnlocks = (match: (u: Unlock) => boolean) => {
    for (const [token, u] of unlocks) if (match(u)) unlocks.delete(token);
  };

  // ---------- helpers ----------

  function deviceFor(req: Request, raw: unknown) {
    // A client that sends no device (a script, an old app) still gets a session of its own.
    const hello = parseHello(raw) ?? { id: newId(), app: 'web' as const };
    const meta = { ...describeDevice(req.get('user-agent') ?? '', hello.app), ipMasked: maskIp(req.ip) };
    return { deviceId: hello.id, meta };
  }

  async function signIn(req: Request, user: UserDoc, rawDevice: unknown) {
    const { deviceId, meta } = deviceFor(req, rawDevice);
    const { token, replaced } = await accounts.createSession({ user, deviceId, meta });
    if (replaced.length) await rt.revokeSessions(replaced);
    return { token, user: toPublic(user) };
  }

  /** The private Blink code. Sends the error response itself and returns false when it is not right. */
  async function codeIsRight(res: Response, user: UserDoc, code: string): Promise<boolean> {
    const gate = attempts([[failures.privateCode, user._id]]);
    if (gate.blocked()) {
      fail(res, 429, 'Too many wrong codes. Try again in 15 minutes.', 'too_many');
      return false;
    }
    if (!user.privateCodeHash) {
      fail(res, 409, 'Set your private code first', 'no_code');
      return false;
    }
    gate.start();
    const checked = codeProblem(code) ? { ok: false, upgraded: null } : await vault.verifyPrivateCode(code, user.privateCodeHash);
    if (!checked.ok) {
      fail(res, 403, 'Wrong code', 'wrong_code');
      return false;
    }
    gate.succeeded();
    if (checked.upgraded) fire(accounts.setPrivateCodeHash(user._id, checked.upgraded));
    return true;
  }

  /** The account password, asked again before sensitive changes. Sends the error itself and returns false when it is not right. */
  async function passwordIsRight(res: Response, user: UserDoc, password: string): Promise<boolean> {
    const gate = attempts([[failures.accountSecret, user._id]]);
    if (gate.blocked()) {
      fail(res, 429, 'Too many wrong attempts. Try again in 15 minutes.', 'too_many');
      return false;
    }
    if (!user.passwordHash) {
      fail(res, 409, 'Add a password to your account first', 'password_required');
      return false;
    }
    gate.start();
    const checked = password && password.length <= SECRET_INPUT_MAX ? await verifyPassword(password, user.passwordHash, config.passwordParams) : { ok: false };
    if (!checked.ok) {
      fail(res, 403, 'That password is wrong', 'wrong_password');
      return false;
    }
    gate.succeeded();
    return true;
  }

  async function recoveryCodeIsRight(res: Response, user: UserDoc, code: string): Promise<boolean> {
    const gate = attempts([[failures.accountSecret, user._id]]);
    if (gate.blocked()) {
      fail(res, 429, 'Too many wrong attempts. Try again in 15 minutes.', 'too_many');
      return false;
    }
    gate.start();
    if (!code || code.length > SECRET_INPUT_MAX || !(await verifyRecoveryCode(code, user.recoveryCodeHash))) {
      fail(res, 403, 'That recovery code is wrong', 'wrong_recovery');
      return false;
    }
    gate.succeeded();
    return true;
  }

  // ---------- public ----------

  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  api.get('/username/:name', async (req, res) => {
    if (!limits.check.take(ip(req))) return fail(res, 429, 'Slow down a little');
    const username = normalizeUsername(req.params.name ?? '');
    const problem = usernameProblem(username);
    if (problem) {
      res.json({ username, available: false, reason: problem });
      return;
    }
    const reason = await usernameConflict(username);
    res.json({ username, available: reason === null, reason });
  });

  async function usernameConflict(username: string): Promise<string | null> {
    if (looksLikeReservedName(username)) return 'That username is reserved';
    if (await accounts.userByName(username)) return 'That username is taken';
    if (await accounts.skeletonTaken(username)) return 'That is too close to a username someone already has';
    return null;
  }

  api.post('/register', async (req, res) => {
    if (!limits.register.take(ip(req))) return fail(res, 429, 'Too many sign-ups from this network. Try again later.');
    const b = bodyOf(req);
    const username = normalizeUsername(str(b.username));
    const password = str(b.password);
    const problem = usernameProblem(username);
    if (problem) return fail(res, 400, problem);
    if (password !== str(b.confirmPassword)) return fail(res, 400, "The two passwords don't match", 'mismatch');
    const pwProblem = passwordProblem(password, username);
    if (pwProblem) return fail(res, 400, pwProblem, 'weak_password');
    const conflict = await usernameConflict(username);
    if (conflict) return fail(res, 409, conflict);

    const recoveryCode = newRecoveryCode();
    const [passwordHash, recoveryHash] = await Promise.all([
      hashPassword(password, config.passwordParams),
      hashRecoveryCode(recoveryCode, config.passwordParams),
    ]);
    let user: UserDoc;
    try {
      user = await accounts.createUser({ username, passwordHash, recoveryHash });
    } catch (err) {
      if (err instanceof DuplicateKeyError) return fail(res, 409, 'That username is taken');
      throw err;
    }
    res.status(201).json({ session: await signIn(req, user, b.device), recoveryCode });
  });

  api.post('/login', async (req, res) => {
    const b = bodyOf(req);
    const username = normalizeUsername(str(b.username));
    const password = str(b.password);
    if (!limits.login.take(ip(req))) return fail(res, 429, 'Too many attempts. Wait a few minutes and try again.');
    if (!username || !password) return fail(res, 400, 'Enter your username and password');

    const gate = attempts([
      [failures.loginIp, ip(req)],
      [failures.loginPair, `${username}|${ip(req)}`],
      [failures.loginName, username],
    ]);
    if (gate.blocked()) return fail(res, 429, 'Too many attempts. Wait a few minutes and try again.', 'too_many');
    gate.start();

    const user = username.length <= 64 && password.length <= SECRET_INPUT_MAX ? await accounts.userByName(username) : null;
    let ok = false;
    if (user && user.passwordHash && user.accountStatus === 'active') {
      const checked = await verifyPassword(password, user.passwordHash, config.passwordParams);
      ok = checked.ok;
      if (ok && checked.rehash) {
        fire(hashPassword(password, config.passwordParams).then((h) => accounts.upgradePasswordHash(user._id, user.passwordHash!, h)));
      }
    } else {
      // No such account (or one without a password): spend the same time, and say the same thing.
      await verifyPasswordAgainstNothing(password.slice(0, SECRET_INPUT_MAX), config.passwordParams);
    }
    if (!ok || !user) return fail(res, 401, 'Wrong username or password', 'bad_credentials');

    gate.succeeded();
    res.json({ session: await signIn(req, user, b.device) });
  });

  /**
   * Forgot your password, or an account from before passwords existed: the recovery code proves who you are,
   * a new password replaces the old one, the recovery code is replaced, and every other device is signed out.
   */
  api.post('/recover', async (req, res) => {
    const b = bodyOf(req);
    const username = normalizeUsername(str(b.username));
    const code = str(b.recoveryCode);
    const password = str(b.newPassword);
    if (!limits.recover.take(ip(req))) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    if (!username || !code) return fail(res, 400, 'Enter your username and recovery code');
    if (password !== str(b.confirmPassword)) return fail(res, 400, "The two passwords don't match", 'mismatch');
    const pwProblem = passwordProblem(password, username);
    if (pwProblem) return fail(res, 400, pwProblem, 'weak_password');

    const gate = attempts([
      [failures.recoverIp, ip(req)],
      [failures.recoverName, username],
    ]);
    if (gate.blocked()) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.', 'too_many');
    gate.start();

    const user = username.length <= 64 && code.length <= SECRET_INPUT_MAX ? await accounts.userByName(username) : null;
    let ok = false;
    if (user && user.accountStatus === 'active') ok = await verifyRecoveryCode(code, user.recoveryCodeHash);
    else await verifyPasswordAgainstNothing(code.slice(0, SECRET_INPUT_MAX), config.passwordParams);
    if (!ok || !user) return fail(res, 401, "That username and recovery code don't match", 'bad_credentials');
    gate.succeeded();

    const newRecovery = newRecoveryCode();
    const [passwordHash, newRecoveryHash] = await Promise.all([
      hashPassword(password, config.passwordParams),
      hashRecoveryCode(newRecovery, config.passwordParams),
    ]);
    const updated = await accounts.completeRecovery(user._id, user.recoveryCodeHash, passwordHash, newRecoveryHash);
    // Someone used the same code a moment earlier: it no longer works.
    if (!updated) return fail(res, 401, "That username and recovery code don't match", 'bad_credentials');

    const stale = await accounts.markStaleSessionsRevoked(updated._id, updated.authVersion);
    if (stale.length) await rt.revokeSessions(stale);
    dropUnlocks((u) => u.userId === updated._id);
    res.json({ session: await signIn(req, updated, b.device), recoveryCode: newRecovery });
  });

  // ---------- signed in ----------

  api.use(async (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const result = token && token.length <= 200 ? await accounts.authenticate(token) : null;
    if (!result) return fail(res, 401, 'Please sign in again', 'signed_out');
    if (result.newToken) res.set(TOKEN_HEADER, result.newToken);
    res.locals.auth = { user: result.user, session: result.session } satisfies Auth;
    next();
  });
  const auth = (res: Response) => res.locals.auth as Auth;

  api.get('/me', (_req, res) => {
    const { user, session } = auth(res);
    const me: Me = {
      user: toPublic(user),
      hasCode: Boolean(user.privateCodeHash),
      hasPassword: Boolean(user.passwordHash),
      deviceId: session.deviceId,
      sessionId: session._id,
    };
    res.json(me);
  });

  api.post('/logout', async (_req, res) => {
    const { user, session } = auth(res);
    await accounts.revokeSession(user._id, session._id, 'signed out');
    dropUnlocks((u) => u.sessionId === session._id);
    await rt.revokeSessions([session._id]);
    res.json({ ok: true });
  });

  // ----- your devices -----

  api.get('/me/devices', async (_req, res) => {
    const { user, session } = auth(res);
    res.json({ devices: await accounts.listDevices(user._id, session._id) });
  });

  api.post('/me/devices/revoke-others', async (_req, res) => {
    const { user, session } = auth(res);
    const ids = await accounts.revokeOthers(user._id, session._id);
    dropUnlocks((u) => ids.includes(u.sessionId));
    await rt.revokeSessions(ids);
    res.json({ revoked: ids.length });
  });

  api.post('/me/devices/revoke-all', async (_req, res) => {
    const { user } = auth(res);
    const ids = await accounts.revokeAll(user._id);
    dropUnlocks((u) => u.userId === user._id);
    await rt.revokeSessions(ids);
    res.json({ revoked: ids.length });
  });

  api.post('/me/devices/:id/revoke', async (req, res) => {
    const { user } = auth(res);
    const id = req.params.id ?? '';
    if (!(await accounts.revokeSession(user._id, id, 'signed out from another device'))) {
      return fail(res, 404, 'That device is already signed out');
    }
    dropUnlocks((u) => u.sessionId === id);
    await rt.revokeSessions([id]);
    res.json({ ok: true });
  });

  // ----- password -----

  /**
   * Change the account password with the current one. An account from before passwords existed adds its first
   * password with its recovery code, which is then replaced. Every other device is signed out; this one stays in.
   */
  api.post('/me/password', async (req, res) => {
    const a = auth(res);
    const { user, session } = a;
    if (!limits.security.take(user._id)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
    const b = bodyOf(req);
    const password = str(b.newPassword);
    if (password !== str(b.confirmPassword)) return fail(res, 400, "The two passwords don't match", 'mismatch');
    const pwProblem = passwordProblem(password, user.username);
    if (pwProblem) return fail(res, 400, pwProblem, 'weak_password');

    let updated: UserDoc | null;
    let recoveryCode: string | undefined;
    if (user.passwordHash) {
      if (!(await passwordIsRight(res, user, str(b.currentPassword)))) return;
      updated = await accounts.setPassword(user._id, await hashPassword(password, config.passwordParams));
    } else {
      if (!(await recoveryCodeIsRight(res, user, str(b.recoveryCode)))) return;
      recoveryCode = newRecoveryCode();
      const [passwordHash, recoveryHash] = await Promise.all([
        hashPassword(password, config.passwordParams),
        hashRecoveryCode(recoveryCode, config.passwordParams),
      ]);
      updated = await accounts.completeRecovery(user._id, user.recoveryCodeHash, passwordHash, recoveryHash);
    }
    if (!updated) return fail(res, 409, 'Something changed on your account. Try again.');

    await accounts.adoptAuthVersion(session._id, updated.authVersion);
    const stale = await accounts.markStaleSessionsRevoked(updated._id, updated.authVersion);
    if (stale.length) await rt.revokeSessions(stale);
    dropUnlocks((u) => stale.includes(u.sessionId));
    res.json(recoveryCode ? { ok: true, recoveryCode } : { ok: true });
  });

  /** A new recovery code (the old one stops working). Needs the account password. */
  api.post('/me/recovery-code', async (req, res) => {
    const { user } = auth(res);
    if (!limits.security.take(user._id)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
    if (!(await passwordIsRight(res, user, str(bodyOf(req).password)))) return;
    const recoveryCode = newRecoveryCode();
    await accounts.setRecoveryHash(user._id, await hashRecoveryCode(recoveryCode, config.passwordParams));
    res.json({ recoveryCode });
  });

  // ----- private Blink code -----

  /** Set the private code the first time, or change it by entering the current one. */
  api.post('/me/code', async (req, res) => {
    const { user } = auth(res);
    if (!limits.security.take(user._id)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
    const b = bodyOf(req);
    const code = str(b.code);
    const problem = codeProblem(code);
    if (problem) return fail(res, 400, problem);
    if (user.privateCodeHash && !(await codeIsRight(res, user, str(b.currentCode)))) return;
    await accounts.setPrivateCodeHash(user._id, await vault.hashPrivateCode(code, config.passwordParams));
    dropUnlocks((u) => u.userId === user._id);
    res.json({ ok: true });
  });

  /**
   * Forgot the private code: the recovery code and the account password together are enough to choose a new one.
   * The recovery code is replaced, and what the person saved before no longer works.
   */
  api.post('/me/code/reset', async (req, res) => {
    const { user } = auth(res);
    if (!limits.security.take(user._id)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
    const b = bodyOf(req);
    const problem = codeProblem(str(b.code));
    if (problem) return fail(res, 400, problem);
    if (!(await passwordIsRight(res, user, str(b.password)))) return;
    if (!(await recoveryCodeIsRight(res, user, str(b.recoveryCode)))) return;

    const recoveryCode = newRecoveryCode();
    const [codeHash, recoveryHash] = await Promise.all([
      vault.hashPrivateCode(str(b.code), config.passwordParams),
      hashRecoveryCode(recoveryCode, config.passwordParams),
    ]);
    const updated = await accounts.resetPrivateCode(user._id, user.recoveryCodeHash, codeHash, recoveryHash);
    if (!updated) return fail(res, 409, 'Something changed on your account. Try again.');
    failures.privateCode.reset(user._id);
    dropUnlocks((u) => u.userId === user._id);
    res.json({ ok: true, recoveryCode });
  });

  /** Used by the disguise screens (calculator, weather, calendar) to open the real app. */
  api.post('/me/check-code', async (req, res) => {
    const { user } = auth(res);
    if (!(await codeIsRight(res, user, str(bodyOf(req).code)))) return;
    res.json({ ok: true });
  });

  /** The app locked itself (background, inactivity, phone lock): forget every unlocked chat on this device. */
  api.post('/me/lock', (_req, res) => {
    const { session } = auth(res);
    dropUnlocks((u) => u.sessionId === session._id);
    res.json({ ok: true });
  });

  api.post('/me/disguise-icon', async (req, res) => {
    const { user } = auth(res);
    if (!limits.icon.take(user._id)) return fail(res, 429, 'Too many icon uploads. Try again later.');
    const b = bodyOf(req);
    const png512 = decodePng(b.png512, 512, 1_300_000);
    const png192 = decodePng(b.png192, 192, 300_000);
    if (!png512 || !png192) return fail(res, 400, 'Send 512×512 and 192×192 PNG images');
    const label = str(b.label).trim().slice(0, 30);
    res.status(201).json({ id: await chats.saveIcon(user._id, label, png512, png192) });
  });

  // ---------- people ----------

  api.get('/users/search', async (req, res) => {
    const { user } = auth(res);
    if (!limits.search.take(user._id)) return fail(res, 429, 'Too many searches. Wait a moment.');
    const q = normalizeUsername(str(req.query.q)).slice(0, USERNAME_MAX);
    if (!q || !/^[a-z0-9._]+$/.test(q)) {
      res.json({ users: [] });
      return;
    }
    res.json({ users: await accounts.searchUsers(q, user._id) });
  });

  api.get('/users/by-name/:name', async (req, res) => {
    if (!limits.search.take(auth(res).user._id)) return fail(res, 429, 'Too many searches. Wait a moment.');
    const row = await accounts.userByName(normalizeUsername(req.params.name ?? ''));
    if (!row || row.accountStatus !== 'active') return fail(res, 404, 'No one has that username');
    res.json({ user: toPublic(row) });
  });

  // ---------- chats ----------

  api.get('/chats', async (_req, res) => {
    const { user, session } = auth(res);
    // This device now knows about every waiting message, so they count as delivered.
    const delivered = await chats.markAllDelivered(user._id, session.deviceId);
    if (delivered.length) fire(rt.notifyDelivered(delivered));
    res.json({ chats: await chats.listChats(user._id, session.deviceId) });
  });

  api.get('/chats/:peerId', async (req, res) => {
    const { user, session } = auth(res);
    const peerId = req.params.peerId ?? '';
    const delivered = await chats.markAllDelivered(user._id, session.deviceId);
    if (delivered.length) fire(rt.notifyDelivered(delivered));
    const chat = await chats.findChat(user._id, peerId);
    if (chat && (await chats.devicePreference(user._id, session.deviceId, chat._id)).mode === 'cover') {
      await chats.markCoverSeen(user._id, chat._id);
    }
    const thread = await chats.thread(user._id, peerId, session.deviceId);
    if (!thread) return fail(res, 404, 'That user no longer exists');
    res.json(thread);
  });

  /** The chat is on screen: new cover messages stop counting as unread. */
  api.post('/chats/:peerId/seen', async (req, res) => {
    const { user, session } = auth(res);
    const chat = await chats.findChat(user._id, req.params.peerId ?? '');
    if (chat && (await chats.devicePreference(user._id, session.deviceId, chat._id)).mode === 'cover') {
      if ((await chats.markCoverSeen(user._id, chat._id)) > 0) fire(rt.notifyChat(chat._id, [user._id]));
    }
    res.json({ ok: true });
  });

  /** Enter the code: get the real text of this chat's cover messages, and a token to keep reading. */
  api.post('/chats/:peerId/unlock', async (req, res) => {
    const a = auth(res);
    const { user, session } = a;
    const peerId = req.params.peerId ?? '';
    if (!(await codeIsRight(res, user, str(bodyOf(req).code)))) return;
    const chat = await chats.findChat(user._id, peerId);
    const pref = chat ? await chats.devicePreference(user._id, session.deviceId, chat._id) : null;
    const token = grantUnlock(a, peerId, pref?.lockMinutes ?? DEFAULT_LOCK_MINUTES);
    // Kept messages belong to devices that keep this chat behind a cover. Other devices never show them.
    if (!chat || pref?.mode !== 'cover') {
      res.json({ token, messages: [] });
      return;
    }
    const messages = await chats.coverTexts(chat._id, user._id);
    const read = await chats.markCoverRead(user._id, chat._id);
    if (read.length) fire(rt.notifyRead(read));
    fire(rt.notifyChat(chat._id, [user._id]));
    res.json({ token, messages });
  });

  /** While unlocked: real text for messages that arrived after unlocking. */
  api.post('/chats/:peerId/reveal', async (req, res) => {
    const a = auth(res);
    const { user, session } = a;
    const peerId = req.params.peerId ?? '';
    const b = bodyOf(req);
    if (!isUnlocked(str(b.token), a, peerId)) return fail(res, 403, 'This chat is locked', 'locked');
    const chat = await chats.findChat(user._id, peerId);
    const ids = Array.isArray(b.ids) ? (b.ids as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
    if (!chat || !ids.length || (await chats.devicePreference(user._id, session.deviceId, chat._id)).mode !== 'cover') {
      res.json({ messages: [] });
      return;
    }
    const messages = await chats.coverTextsById(chat._id, user._id, ids);
    const read = await chats.markCoverRead(user._id, chat._id);
    if (read.length) fire(rt.notifyRead(read));
    fire(rt.notifyChat(chat._id, [user._id]));
    res.json({ messages });
  });

  api.post('/chats/:peerId/lock', (req, res) => {
    const token = str(bodyOf(req).token);
    const u = unlocks.get(token);
    if (u && u.sessionId === auth(res).session._id) unlocks.delete(token);
    res.json({ ok: true });
  });

  /** Changing how a chat behaves on this device needs the private code (or an unlocked chat) once a code exists. */
  async function mayChangeChat(req: Request, res: Response, a: Auth, peerId: string) {
    const b = bodyOf(req);
    if (isUnlocked(str(b.token), a, peerId)) return true;
    if (str(b.code)) return codeIsRight(res, a.user, str(b.code));
    fail(res, 403, 'Enter your code first', 'code_required');
    return false;
  }

  /**
   * How this chat behaves on THIS device: mode, cover theme, auto-lock time. It changes nothing for the other
   * person, and nothing on your other devices.
   */
  api.post('/chats/:peerId/settings', async (req, res) => {
    const a = auth(res);
    const { user, session } = a;
    const peerId = req.params.peerId ?? '';
    const b = bodyOf(req);
    const patch: Partial<ChatPreference> = {};
    if (b.mode !== undefined) {
      if (b.mode !== 'vanish' && b.mode !== 'cover') return fail(res, 400, 'Mode must be vanish or cover');
      patch.mode = b.mode;
    }
    if (b.theme !== undefined) {
      if (!isTheme(b.theme)) return fail(res, 400, 'Unknown cover theme');
      patch.theme = b.theme;
    }
    if (b.lockMinutes !== undefined) {
      if (!isLockMinutes(b.lockMinutes)) return fail(res, 400, 'Choose 1, 2, 5, 10 or 30 minutes');
      patch.lockMinutes = b.lockMinutes;
    }
    if (!Object.keys(patch).length) return fail(res, 400, 'Nothing to change');
    if (peerId === user._id) return fail(res, 400, "That's you");
    const peer = await accounts.userById(peerId);
    if (!peer || peer.accountStatus !== 'active') return fail(res, 404, 'That user no longer exists');
    if (patch.mode === 'cover' && !user.privateCodeHash) return fail(res, 409, 'Set your private code first', 'no_code');
    if (user.privateCodeHash && !(await mayChangeChat(req, res, a, peerId))) return;

    const chat = await chats.ensureChat(user._id, peerId);
    await chats.setPreference(user._id, session.deviceId, chat._id, patch);
    if (patch.mode === 'vanish') dropUnlocks((u) => u.sessionId === session._id && u.peerId === peerId);
    fire(rt.notifyChat(chat._id, [user._id]));
    res.json({ chat: await chats.chatSummary(chat._id, user._id, session.deviceId) });
  });

  /** Delete my kept messages in this chat. The other person's copies are not touched. */
  api.post('/chats/:peerId/clear-kept', async (req, res) => {
    const a = auth(res);
    const { user } = a;
    const peerId = req.params.peerId ?? '';
    if (user.privateCodeHash && !(await mayChangeChat(req, res, a, peerId))) return;
    const chat = await chats.findChat(user._id, peerId);
    const removed = chat ? await chats.clearKept(user._id, chat._id) : 0;
    if (chat) fire(rt.notifyChat(chat._id, [user._id]));
    res.json({ removed });
  });

  // ---------- messages ----------

  api.post('/messages', async (req, res) => {
    const { user, session } = auth(res);
    if (!limits.send.take(user._id)) return fail(res, 429, "You're sending too fast. Slow down a little.");
    const b = bodyOf(req);
    const toId = str(b.toId);
    const clientId = str(b.clientId);
    const text = str(b.body).replace(/\r\n?/g, '\n').trim();
    if (!text) return fail(res, 400, 'Message is empty');
    if ([...text].length > MESSAGE_MAX) return fail(res, 400, `Messages can be up to ${MESSAGE_MAX} characters`);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) return fail(res, 400, 'Invalid clientId');
    if (toId === user._id) return fail(res, 400, "You can't message yourself");
    const recipient = toId ? await accounts.userById(toId) : null;
    if (!recipient || recipient.accountStatus !== 'active') return fail(res, 404, 'That user no longer exists');
    if ((await chats.pendingBetween(user._id, toId)) >= MAX_PENDING_PER_PAIR) {
      return fail(res, 429, `@${recipient.username} has too many unopened messages from you`);
    }
    const { message, created, senderKind } = await chats.sendMessage({
      senderId: user._id,
      recipientId: toId,
      deviceId: session.deviceId,
      body: text,
      clientId,
    });
    if (created) fire(rt.notifySent(message, toPublic(user)));
    res.status(created ? 201 : 200).json({ message: chats.toOutgoing(message, senderKind, senderKind === 'vanish') });
  });

  api.post('/messages/:id/open', async (req, res) => {
    const a = auth(res);
    const { user, session } = a;
    if (!limits.open.take(user._id)) return fail(res, 429, 'Too many requests. Wait a moment.');
    const id = req.params.id ?? '';
    // A device that keeps this chat behind a cover opens nothing until the private code was entered for it.
    const ref = await chats.incomingRef(user._id, id);
    if (ref) {
      const pref = await chats.devicePreference(user._id, session.deviceId, ref.chatId);
      if (pref.mode === 'cover' && !isUnlocked(str(bodyOf(req).token), a, ref.senderId)) {
        return fail(res, 403, 'This chat is locked', 'locked');
      }
    }
    const now = Date.now();
    const result = await chats.openMessage(user._id, id, now);
    if (!result.ok) return fail(res, 410, 'This message is no longer available');
    if (result.first) fire(rt.notifyOpened(result.message, result.ref, user._id, now));
    res.json({ message: result.message });
  });

  api.use((_req, res) => fail(res, 404, 'Not found'));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { type?: string; status?: number; name?: string };
    if (e?.type === 'entity.too.large') return fail(res, 413, 'That request is too large');
    if (e?.type === 'entity.parse.failed') return fail(res, 400, 'That request could not be read');
    if (err instanceof DatabaseUnavailableError) {
      // The data is untouched; the database is just unreachable for the moment. Nothing is written anywhere else.
      return fail(res, 503, 'Blink cannot reach its database right now. Your data is safe. Try again in a moment.', 'unavailable');
    }
    // Only the kind of error is logged: messages could contain what a person typed.
    // BLINK_DEBUG=1 (development only) also prints the stack, which is the quickest way to find a bug.
    console.error('Request failed:', e?.name ?? 'Error', e?.status ?? '');
    if (process.env.BLINK_DEBUG === '1') console.error((err as Error)?.stack);
    fail(res, 500, 'Something went wrong on our side');
  });

  return api;
}
