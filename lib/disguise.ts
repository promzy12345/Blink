import { APP_NAME } from '@shared/protocol';

/**
 * App disguise: what the app looks like on the home screen and when it opens.
 * calculator / weather / calendar show a working fake app until the secret code is entered.
 * invisible uses an icon cut from the owner's wallpaper and a blank name; it opens normally.
 *
 * public/boot.js applies the same settings before the page paints. Keep the two in step.
 */

export type DisguiseKind = 'none' | 'calculator' | 'weather' | 'calendar' | 'invisible';
export type FakeAppKind = 'calculator' | 'weather' | 'calendar';

export interface Disguise {
  kind: DisguiseKind;
  /** For invisible: the uploaded wallpaper icon. */
  iconId?: string;
  /** For invisible: a local preview of that icon. */
  preview?: string;
}

export const FAKE_APPS: Record<FakeAppKind, { title: string; color: string }> = {
  calculator: { title: 'Calculator', color: '#202124' },
  weather: { title: 'Weather', color: '#1b63c6' },
  calendar: { title: 'Calendar', color: '#ffffff' },
};

/** Hangul filler: renders as an empty label under the home-screen icon. */
export const BLANK_NAME = 'ㅤ';

const KEY = 'blink.disguise.v1';
const IS_DEMO = import.meta.env.MODE === 'demo';
const BLINK_COLORS = { light: '#008069', dark: '#1f2c34' };

export const isFakeApp = (kind: DisguiseKind): kind is FakeAppKind => kind in FAKE_APPS;

export function loadDisguise(): Disguise {
  if (IS_DEMO) return { kind: 'none' };
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Disguise | null;
    if (d && (isFakeApp(d.kind) || (d.kind === 'invisible' && d.iconId))) return d;
  } catch {
    /* no storage */
  }
  return { kind: 'none' };
}

export function saveDisguise(d: Disguise) {
  if (IS_DEMO) return;
  try {
    if (d.kind === 'none') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ kind: d.kind, iconId: d.iconId }));
  } catch {
    /* no storage */
  }
}

export function disguiseTitle(d: Disguise): string | null {
  if (d.kind === 'invisible') return BLANK_NAME;
  if (isFakeApp(d.kind)) return FAKE_APPS[d.kind].title;
  return null;
}

function setLink(rel: string, href: string, type?: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    document.head.appendChild(el);
  }
  if (type) el.type = type;
  else el.removeAttribute('type');
  el.href = href;
}

function setMeta(name: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.name = name;
    document.head.appendChild(el);
  }
  el.content = content;
}

function setThemeColor(light: string, dark: string) {
  for (const el of document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    el.content = el.media.includes('dark') ? dark : light;
  }
}

/** Points the page's title, icons and web-app manifest at the chosen disguise. */
export function applyDisguiseToHead(d: Disguise) {
  document.title = disguiseTitle(d) ?? APP_NAME;
  if (IS_DEMO) return;
  if (d.kind === 'invisible' && d.iconId) {
    setLink('manifest', `/m/${d.iconId}.webmanifest`);
    setLink('icon', `/i/${d.iconId}-192.png`, 'image/png');
    setLink('apple-touch-icon', `/i/${d.iconId}-512.png`);
    setMeta('apple-mobile-web-app-title', BLANK_NAME);
    setThemeColor('#000000', '#000000');
  } else if (isFakeApp(d.kind)) {
    const app = FAKE_APPS[d.kind];
    setLink('manifest', `/manifests/${d.kind}.webmanifest`);
    setLink('icon', `/icons/disguise/${d.kind}-192.png`, 'image/png');
    setLink('apple-touch-icon', `/icons/disguise/${d.kind}-apple.png`);
    setMeta('apple-mobile-web-app-title', app.title);
    setThemeColor(app.color, app.color);
  } else {
    setLink('manifest', '/manifest.webmanifest');
    setLink('icon', '/icons/icon.svg', 'image/svg+xml');
    setLink('apple-touch-icon', '/icons/apple-touch-icon.png');
    setMeta('apple-mobile-web-app-title', APP_NAME);
    setThemeColor(BLINK_COLORS.light, BLINK_COLORS.dark);
  }
}
