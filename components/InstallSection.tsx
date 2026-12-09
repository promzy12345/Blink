import { useState } from 'react';
import { APP_NAME } from '@shared/protocol';
import { isIosSafari, promptInstall, useInstall } from '../lib/install';
import { toast } from '../state';
import { IconDownload } from './Icons';

/** "Install Blink": the browser's own install dialog where there is one, the two Safari taps on iPhone and iPad. */
export function InstallSection() {
  const install = useInstall();
  const [steps, setSteps] = useState(false);
  if (install.installed) return null;

  const onInstall = async () => {
    if (install.canPrompt) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') toast(`${APP_NAME} is being installed`);
      return;
    }
    setSteps((s) => !s);
  };

  return (
    <section className="sheet-section">
      <h3>
        <IconDownload size={18} /> Install {APP_NAME}
      </h3>
      <p className="muted">
        Put {APP_NAME} on your home screen. It opens full screen like any other app and keeps you signed in.
      </p>
      <button type="button" className="btn secondary" onClick={() => void onInstall()}>
        Install {APP_NAME}
      </button>
      {steps && !install.canPrompt && (
        <div className="disguise-note">
          {install.ios ? (
            install.iosSafari || isIosSafari() ? (
              <ol className="steps">
                <li>
                  Tap the <b>Share</b> button in Safari's toolbar (the square with an arrow).
                </li>
                <li>
                  Scroll down and tap <b>Add to Home Screen</b>.
                </li>
                <li>
                  Tap <b>Add</b>. {APP_NAME} now opens from your home screen.
                </li>
              </ol>
            ) : (
              <p>
                On iPhone and iPad, only Safari can add apps to the home screen. Open this page in <b>Safari</b>, then
                tap Share and <b>Add to Home Screen</b>.
              </p>
            )
          ) : (
            <p>
              Open your browser's menu (⋮ or ⋯) and choose <b>Install app</b> or <b>Add to Home screen</b>. If you don't
              see it, this browser may not support installing.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
