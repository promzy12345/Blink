import type { AppKind, DeviceHello } from '@shared/protocol';

// A random id this app makes for itself and keeps in its own storage. The server pairs it with a signed-in
// session; it is a label for the Devices screen and for per-device chat settings, never proof of anything.
const DEVICE_KEY = 'blink.device.v1';

function randomDeviceId() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

let cached: string | null = null;

export function deviceId(): string {
  if (cached) return cached;
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{16,64}$/.test(saved)) return (cached = saved);
    cached = randomDeviceId();
    localStorage.setItem(DEVICE_KEY, cached);
  } catch {
    cached ??= randomDeviceId();
  }
  return cached;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

/** True inside the Android/iOS app built with Capacitor. */
export function nativePlatform(): 'android' | 'ios' | null {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const p = cap.getPlatform?.();
  return p === 'android' || p === 'ios' ? p : null;
}

/** Opened from the home screen as an installed web app (no browser bars). */
export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function appKind(): AppKind {
  return nativePlatform() ?? (isStandalone() ? 'pwa' : 'web');
}

export function deviceHello(): DeviceHello {
  return { id: deviceId(), app: appKind() };
}
