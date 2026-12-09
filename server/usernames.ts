import { RESERVED_USERNAMES } from '../shared/protocol.js';

/**
 * A look-alike fingerprint: "pr0mise", "promise" and "prom.ise" all give the same one. Sign-up refuses a
 * name whose fingerprint already belongs to someone else (or to a reserved name like "admin"), so nobody
 * can register a name that is easy to mistake for another person's.
 */
export function usernameSkeleton(username: string): string {
  return username
    .toLowerCase()
    .replace(/[._]/g, '')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/[01i5]/g, (c) => ({ '0': 'o', '1': 'l', i: 'l', '5': 's' })[c] ?? c);
}

const RESERVED_SKELETONS = new Set(RESERVED_USERNAMES.map(usernameSkeleton));

export const looksLikeReservedName = (username: string) => RESERVED_SKELETONS.has(usernameSkeleton(username));
