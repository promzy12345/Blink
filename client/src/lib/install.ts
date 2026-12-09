import { useSyncExternalStore } from 'react';
import { isStandalone, nativePlatform } from './device';

// "Install Blink": Chrome and Edge on Android and desktop offer a real install prompt; iPhone and iPad Safari have
// none, so the app shows the two taps instead (Share, then Add to Home Screen).

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  for (const l of listeners) l();
};

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep it for our own button
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    notify();
  });
}

export function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ says "Macintosh" but has a touch screen.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** The Safari-only way in on iPhone and iPad: other iOS browsers cannot add to the home screen. */
export function isIosSafari(): boolean {
  const ua = navigator.userAgent;
  return isIos() && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(ua);
}

export interface InstallState {
  /** Already running as an installed app (or the native app): nothing to offer. */
  installed: boolean;
  /** The browser can show its own install dialog right now. */
  canPrompt: boolean;
  /** iPhone/iPad: show the manual steps. */
  ios: boolean;
  iosSafari: boolean;
}

function snapshot(): InstallState {
  return {
    installed: installed || isStandalone() || nativePlatform() !== null,
    canPrompt: deferred !== null,
    ios: isIos(),
    iosSafari: isIosSafari(),
  };
}

let last = snapshot();
let lastVersion = version;
function getSnapshot() {
  if (lastVersion !== version) {
    last = snapshot();
    lastVersion = version;
  }
  return last;
}

export function useInstall(): InstallState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot,
    getSnapshot,
  );
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferred) return 'unavailable';
  const event = deferred;
  deferred = null;
  notify();
  await event.prompt();
  const { outcome } = await event.userChoice;
  return outcome;
}
