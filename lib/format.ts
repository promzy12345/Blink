const DAY = 86_400_000;

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const dateFmt = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' });

function startOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export const formatTime = (ts: number) => timeFmt.format(ts);

/** Chat-list style: time today, "Yesterday", weekday this week, otherwise a date. */
export function formatListTime(ts: number, now = Date.now()) {
  const today = startOfDay(now);
  if (ts >= today) return timeFmt.format(ts);
  if (ts >= today - DAY) return 'Yesterday';
  if (ts >= today - 6 * DAY) return weekdayFmt.format(ts);
  return dateFmt.format(ts);
}

export function formatLastSeen(ts: number | null, now = Date.now()) {
  if (!ts) return '';
  const today = startOfDay(now);
  if (ts >= today) return `last seen today at ${timeFmt.format(ts)}`;
  if (ts >= today - DAY) return `last seen yesterday at ${timeFmt.format(ts)}`;
  return `last seen ${dateFmt.format(ts)}`;
}

/** Works on plain http too (crypto.randomUUID needs a secure context). */
export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const AVATAR_COLORS = ['#1f8a70', '#5b5bd6', '#d9534f', '#0077b6', '#c2185b', '#7b5e2a', '#00897b', '#8e44ad', '#e67e22', '#3d5a80'];

export function avatarColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name: string) {
  const parts = name.split(/[._]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : name.slice(0, 1);
  return letters.toUpperCase();
}

/** How long an opened message stays on screen: roughly reading speed, at least 5 s, at most 30 s. */
export function readingTimeMs(text: string) {
  const chars = [...text].length;
  return Math.round(Math.min(30_000, Math.max(5_000, 2_500 + chars * 55)));
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for http pages and older browsers.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}
