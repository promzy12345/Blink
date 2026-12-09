import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { SealedPayload } from './db/types.js';

const scryptAsync = promisify(crypto.scrypt) as (
  secret: crypto.BinaryLike,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

// ---------- scrypt hashing ----------
// Hashes look like  scrypt$N$r$p$salt$key  so the cost can be raised later and old hashes still verify.
// The older  scrypt$salt$key  form (fixed N=16384) is still understood: those hashes came from the SQLite version.

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/** Strong default for passwords: about 32 MB and ~100 ms per attempt. */
export const PASSWORD_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 1 };
const LEGACY_PARAMS: ScryptParams = { N: 16384, r: 8, p: 1 };
const KEY_BYTES = 32;

const derive = (secret: crypto.BinaryLike, salt: Buffer, { N, r, p }: ScryptParams, keylen = KEY_BYTES) =>
  scryptAsync(secret, salt, keylen, { N, r, p, maxmem: 256 * N * r });

async function hashWith(secret: string, params: ScryptParams): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await derive(secret, salt, params);
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function parseHash(stored: string | null): { params: ScryptParams; salt: Buffer; key: Buffer; legacy: boolean } | null {
  const parts = (stored ?? '').split('$');
  if (parts[0] !== 'scrypt') return null;
  if (parts.length === 3) {
    return { params: LEGACY_PARAMS, salt: Buffer.from(parts[1]!, 'base64url'), key: Buffer.from(parts[2]!, 'base64url'), legacy: true };
  }
  if (parts.length !== 6) return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  // Refuse absurd costs so a corrupted record cannot be used to exhaust memory.
  if (!Number.isInteger(N) || N < 2 ** 10 || N > 2 ** 20 || !Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) {
    return null;
  }
  return { params: { N, r, p }, salt: Buffer.from(parts[4]!, 'base64url'), key: Buffer.from(parts[5]!, 'base64url'), legacy: false };
}

async function checkWith(secret: string, stored: string | null): Promise<{ ok: boolean; params: ScryptParams | null }> {
  const h = parseHash(stored);
  if (!h || h.key.length === 0) return { ok: false, params: null };
  const actual = await derive(secret, h.salt, h.params, h.key.length);
  return { ok: actual.length === h.key.length && crypto.timingSafeEqual(actual, h.key), params: h.params };
}

// ---------- passwords ----------

export const normalizePassword = (password: string) => password.normalize('NFKC');

export const hashPassword = (password: string, params: ScryptParams = PASSWORD_PARAMS) =>
  hashWith(normalizePassword(password), params);

/** `rehash` is true when the stored hash is weaker than `params` and should be replaced after a successful sign-in. */
export async function verifyPassword(
  password: string,
  stored: string | null,
  params: ScryptParams = PASSWORD_PARAMS,
): Promise<{ ok: boolean; rehash: boolean }> {
  const r = await checkWith(normalizePassword(password), stored);
  return { ok: r.ok, rehash: r.ok && r.params !== null && (r.params.N < params.N || r.params.r < params.r) };
}

const dummyHashes = new Map<number, Promise<string>>();
/**
 * Spends the same time as a real check. Used when the username does not exist so that response time
 * does not reveal which usernames have accounts.
 */
export async function verifyPasswordAgainstNothing(password: string, params: ScryptParams = PASSWORD_PARAMS) {
  let hash = dummyHashes.get(params.N);
  if (!hash) dummyHashes.set(params.N, (hash = hashPassword(crypto.randomBytes(18).toString('base64'), params)));
  await verifyPassword(password, await hash, params);
}

// ---------- recovery codes ----------

// No 0/O or 1/I so codes are easy to copy by hand. 32 symbols -> 5 bits each, 60 bits per code.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRecoveryCode(): string {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % 32];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

const normalizeRecoveryCode = (input: string) => input.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const hashRecoveryCode = (code: string, params: ScryptParams = PASSWORD_PARAMS) =>
  hashWith(normalizeRecoveryCode(code), params);

export async function verifyRecoveryCode(code: string, stored: string | null): Promise<boolean> {
  return (await checkWith(normalizeRecoveryCode(code), stored)).ok;
}

// ---------- tokens ----------

/** A device token. Only its SHA-256 hash is stored. */
export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export const newId = () => crypto.randomBytes(16).toString('base64url');

// ---------- keys: sealing message text, and the private code's secret ingredient ----------

export interface Vault {
  /** Seals text so only this server's key can read it back. `aad` ties it to its message. */
  seal(text: string, aad: string): SealedPayload;
  open(payload: SealedPayload, aad: string): string;
  /** Hashes the private Blink code together with a key that never lives in the database. */
  hashPrivateCode(code: string, params?: ScryptParams): Promise<string>;
  /** `upgraded` is a fresh hash to store when the old one used a weaker form or an older key. */
  verifyPrivateCode(code: string, stored: string | null): Promise<{ ok: boolean; upgraded: string | null }>;
}

const hkdf = (key: Buffer, info: string) => Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), info, 32));
const keyId = (key: Buffer) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);

/** Reads a 32-byte key written as base64, base64url or hex. */
export function parseKey(text: string): Buffer {
  const t = text.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64');
  if (buf.length !== 32) throw new Error('must be 32 random bytes written as base64 (44 characters) or hex (64 characters)');
  return buf;
}

/**
 * `keys[0]` seals new data; the rest are old keys that can still read what they sealed, so a key can be
 * rotated without losing anything.
 */
export function createVault(keys: Buffer[], baseline: ScryptParams = PASSWORD_PARAMS): Vault {
  if (keys.length === 0) throw new Error('At least one data key is needed');
  const ring = keys.map((key) => ({
    kid: keyId(key),
    enc: hkdf(key, 'blink/message-encryption/v1'),
    pepper: hkdf(key, 'blink/private-code-pepper/v1'),
  }));
  const current = ring[0]!;

  const peppered = (pepper: Buffer, code: string) =>
    crypto.createHmac('sha256', pepper).update(`blink:private-code:v1:${code}`).digest('hex');

  return {
    seal(text, aad) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', current.enc, iv);
      cipher.setAAD(Buffer.from(aad));
      const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return { v: 1, kid: current.kid, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
    },

    open(payload, aad) {
      const k = ring.find((r) => r.kid === payload.kid);
      if (!k) throw new Error('This message was sealed with a key that is no longer configured');
      const decipher = crypto.createDecipheriv('aes-256-gcm', k.enc, Buffer.from(payload.iv, 'base64'));
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(payload.ct, 'base64')), decipher.final()]).toString('utf8');
    },

    hashPrivateCode: (code, params = baseline) => hashWith(peppered(current.pepper, code), params),

    async verifyPrivateCode(code, stored) {
      const h = parseHash(stored);
      if (!h) return { ok: false, upgraded: null };
      // Hashes from the SQLite version used the code on its own; newer ones mix in the server key.
      if (h.legacy) {
        const ok = (await checkWith(`code:${code}`, stored)).ok;
        return { ok, upgraded: ok ? await hashWith(peppered(current.pepper, code), baseline) : null };
      }
      for (const [i, k] of ring.entries()) {
        if ((await checkWith(peppered(k.pepper, code), stored)).ok) {
          const weak = h.params.N < baseline.N;
          return { ok: true, upgraded: i > 0 || weak ? await hashWith(peppered(current.pepper, code), baseline) : null };
        }
      }
      return { ok: false, upgraded: null };
    },
  };
}

/** The last piece of an address is dropped before it is stored: enough to spot a sign-in from somewhere new. */
export function maskIp(ip: string | undefined): string | null {
  if (!ip) return null;
  const v4 = /(?:^|:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0`;
  if (ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean).slice(0, 3);
    return groups.length ? `${groups.join(':')}::` : null;
  }
  return null;
}
