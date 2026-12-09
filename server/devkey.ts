import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * Local development convenience. Messages are encrypted at rest with DATA_ENCRYPTION_KEY, so a key must exist
 * before the server starts. When running on a developer's machine (not production) and none is set, one is
 * created and saved in `.env.local`, which is git-ignored, so the same key is used on every later start.
 *
 * Returns true when a new key was created. The key itself is never printed.
 * In production this is never used: the host must provide the key (see README), because a key that is lost
 * with the server's disk would make every stored message unreadable.
 */
export function ensureDevKey(opts: { production: boolean; file?: string; env?: NodeJS.ProcessEnv }): boolean {
  const env = opts.env ?? process.env;
  const file = opts.file ?? '.env.local';
  if (opts.production || env.DATA_ENCRYPTION_KEY?.trim()) return false;
  const key = crypto.randomBytes(32).toString('base64');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(file, `${prefix}# Created automatically for local development. Keep this file private and do not commit it.\nDATA_ENCRYPTION_KEY=${key}\n`, { mode: 0o600 });
  env.DATA_ENCRYPTION_KEY = key;
  return true;
}
