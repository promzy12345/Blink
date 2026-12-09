import { useEffect, useState } from 'react';
import { APP_NAME } from '@shared/protocol';
import { ChatList } from './components/ChatList';
import { ChatView } from './components/ChatView';
import { IconLock, Logo } from './components/Icons';
import { Onboarding } from './components/Onboarding';
import { SecuritySheet } from './components/SecuritySheet';
import { Gate } from './components/disguise/Gate';
import { disguiseTitle } from './lib/disguise';
import { onNativeBack } from './lib/native';
import { bootstrap, dismissToast, getState, goBack, useApp } from './state';

/** Keeps the layout the size of the visible area, so the on-screen keyboard never hides the composer. */
function useViewport() {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const apply = () => {
      root.style.setProperty('--app-h', `${Math.round(vv ? vv.height : window.innerHeight)}px`);
      root.style.setProperty('--app-top', `${Math.round(vv ? vv.offsetTop : 0)}px`);
    };
    apply();
    vv?.addEventListener('resize', apply);
    vv?.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    return () => {
      vv?.removeEventListener('resize', apply);
      vv?.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
    };
  }, []);
}

/** "(2) Blink" when messages are waiting; a disguised app keeps its fake name and never shows counts. */
function useTitle() {
  const unread = useApp((s) => s.chats.reduce((n, c) => n + c.unread, 0));
  const disguise = useApp((s) => s.disguise);
  useEffect(() => {
    document.title = disguiseTitle(disguise) ?? (unread ? `(${unread}) ${APP_NAME}` : APP_NAME);
  }, [unread, disguise]);
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function WelcomePane() {
  return (
    <div className="welcome">
      <Logo size={88} />
      <h2>{APP_NAME} for web</h2>
      <p>Pick a chat, or search for someone by username. Every message disappears once it's been read.</p>
      <div className="welcome-foot">
        <IconLock size={14} /> Opened messages are deleted from the server
      </div>
    </div>
  );
}

/** An account from before passwords existed is asked, once per visit, to add one with its recovery code. */
function PasswordUpgrade() {
  const needed = useApp((s) => s.meLoaded && !s.hasPassword);
  const [dismissed, setDismissed] = useState(false);
  if (!needed || dismissed) return null;
  return <SecuritySheet start="password" onClose={() => setDismissed(true)} />;
}

function Main() {
  const active = useApp((s) => s.active);
  return (
    <div className={`layout${active ? ' has-chat' : ''}`}>
      <aside className="sidebar">
        <ChatList />
      </aside>
      <main className="pane">{active ? <ChatView key={active.id} peer={active} /> : <WelcomePane />}</main>
      <PasswordUpgrade />
    </div>
  );
}

export function App() {
  const boot = useApp((s) => s.boot);
  const signedIn = useApp((s) => s.session !== null);
  const gate = useApp((s) => s.gate);
  useEffect(() => {
    void bootstrap();
  }, []);
  useViewport();
  useTitle();

  // Android back button: close an open sheet first, then leave the chat; at the first screen the app goes to the background.
  useEffect(() => {
    onNativeBack(() => {
      if (document.querySelector('.sheet-backdrop')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return true;
      }
      if (getState().active) {
        goBack();
        return true;
      }
      return false;
    });
  }, []);

  // The fake app comes first, even before anything has loaded, so Blink never flashes on screen.
  if (gate) return <Gate />;
  if (boot === 'loading') {
    return (
      <div className="splash">
        <Logo size={84} />
      </div>
    );
  }
  return (
    <>
      {signedIn ? <Main /> : <Onboarding />}
      <Toasts />
    </>
  );
}
