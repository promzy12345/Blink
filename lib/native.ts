import { registerPlugin } from '@capacitor/core';
import { nativePlatform } from './device';

// Glue for the Android app (Capacitor). In a browser or installed web app none of this does anything.
// The plugins are imported lazily so the web build never pays for them.

type Handler = () => void;

/**
 * Calls `fn` when the native app leaves the foreground (home button, app switcher, phone lock) so unlocked chats
 * lock and a disguised app puts its fake screen back. A browser tab uses the page visibility events instead.
 */
export function onAppBackground(fn: Handler) {
  if (!nativePlatform()) return;
  void import('@capacitor/app').then(({ App }) => {
    void App.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) fn();
    });
  });
}

/**
 * The Android back button. `handler` returns true when it dealt with the press (closed a sheet, left a chat);
 * otherwise the app moves to the background, the way a phone app normally does at its first screen.
 */
export function onNativeBack(handler: () => boolean) {
  if (nativePlatform() !== 'android') return;
  void import('@capacitor/app').then(({ App }) => {
    void App.addListener('backButton', () => {
      if (handler()) return;
      void App.minimizeApp();
    });
  });
}

type NativeIconKind = 'blink' | 'calculator' | 'weather' | 'calendar';

interface AppIconPlugin {
  setIcon(options: { kind: NativeIconKind }): Promise<{ kind: NativeIconKind }>;
  getIcon(): Promise<{ kind: NativeIconKind }>;
}

// Implemented by android/app/src/main/java/app/blink/messenger/AppIconPlugin.java.
const AppIcon = registerPlugin<AppIconPlugin>('AppIcon');

/**
 * Switches the Android app's home-screen icon and name. Returns false when this isn't the Android app (a browser or
 * installed web app changes its icon through the web manifest instead). The invisible, wallpaper-cut icon only
 * exists for the web app: the Android app falls back to the normal Blink icon for it.
 */
export async function setNativeAppIcon(kind: 'none' | 'calculator' | 'weather' | 'calendar' | 'invisible'): Promise<boolean> {
  if (nativePlatform() !== 'android') return false;
  const wanted: NativeIconKind = kind === 'none' || kind === 'invisible' ? 'blink' : kind;
  try {
    await AppIcon.setIcon({ kind: wanted });
    return true;
  } catch {
    return false;
  }
}
