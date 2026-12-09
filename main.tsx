import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { nativePlatform } from './lib/device';
import { registerServiceWorker } from './lib/pwa';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable app + background notifications. Not used by the single-file demo build, and not inside the
// Android app, which already carries its own copy of the interface.
if (import.meta.env.PROD && import.meta.env.MODE !== 'demo' && !nativePlatform()) registerServiceWorker();
