import { toast } from '../state';

/**
 * Registers the service worker and handles updates. A new version waits in the background until the person taps
 * "Refresh", so an open chat is never reloaded unexpectedly. The wording never mentions the app's name, so a
 * disguised app doesn't give itself away.
 */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  // The first install also fires "controllerchange" (the new worker takes over a page nothing controlled yet).
  // That is not an update, and reloading then would wipe whatever the person already typed.
  const hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return;
    reloading = true;
    location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        const offer = (worker: ServiceWorker) => {
          // Only when an older version is already running: the very first install is not an "update".
          if (!navigator.serviceWorker.controller) return;
          toast('An update is ready', {
            ms: 60_000,
            action: { label: 'Refresh', run: () => worker.postMessage({ type: 'skip-waiting' }) },
          });
        };
        if (reg.waiting) offer(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed') offer(worker);
          });
        });
        // Look for a new version when the app comes back to the front, and every hour while it stays open.
        const check = () => void reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) check();
        });
        window.setInterval(check, 60 * 60 * 1000);
      })
      .catch(() => {});
  });
}
