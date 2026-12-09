import type { AppKind, DeviceHello, DeviceType } from '../shared/protocol.js';

export interface DeviceDescription {
  name: string;
  type: DeviceType;
  app: AppKind;
  browser: string | null;
  os: string | null;
}

const APPS: readonly AppKind[] = ['web', 'pwa', 'android', 'ios'];

/** A device id from the app: random, URL-safe, and only ever used together with a signed-in session. */
export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v);

export function parseHello(raw: unknown): DeviceHello | null {
  const h = raw as { id?: unknown; app?: unknown } | null;
  if (!h || !isDeviceId(h.id)) return null;
  const app = APPS.includes(h.app as AppKind) ? (h.app as AppKind) : 'web';
  return { id: h.id, app };
}

/**
 * A friendly name for the Devices screen, worked out from the User-Agent. It is only a label for people:
 * which device a session belongs to is decided by the session itself, never by this text.
 */
export function describeDevice(userAgent: string, app: AppKind): DeviceDescription {
  const ua = userAgent.slice(0, 400);
  let name = 'Unknown device';
  let type: DeviceType = 'other';
  let os: string | null = null;

  if (/iPhone/.test(ua)) [name, type, os] = ['iPhone', 'phone', 'iOS'];
  else if (/iPad/.test(ua)) [name, type, os] = ['iPad', 'tablet', 'iPadOS'];
  else if (/Android/.test(ua)) {
    os = 'Android';
    [name, type] = /Mobile/.test(ua) ? ['Android phone', 'phone'] : ['Android tablet', 'tablet'];
  } else if (/Windows/.test(ua)) [name, type, os] = ['Windows computer', 'computer', 'Windows'];
  else if (/CrOS/.test(ua)) [name, type, os] = ['Chromebook', 'computer', 'ChromeOS'];
  else if (/Macintosh|Mac OS X/.test(ua)) [name, type, os] = ['Mac', 'computer', 'macOS'];
  else if (/Linux|X11/.test(ua)) [name, type, os] = ['Linux computer', 'computer', 'Linux'];

  let browser: string | null = null;
  if (app === 'android' || app === 'ios') browser = 'Blink app';
  else if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet';
  else if (/Firefox\/|FxiOS/.test(ua)) browser = 'Firefox';
  else if (/; wv\)/.test(ua)) browser = 'Android WebView';
  else if (/Chrome\/|CriOS/.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'Safari';

  return { name, type, app, browser, os };
}
