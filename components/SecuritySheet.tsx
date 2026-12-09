import { useEffect, useState, type FormEvent } from 'react';
import { passwordProblem } from '@shared/protocol';
import { errorMessage } from '../lib/backend';
import { api, refreshMe, toast, useApp } from '../state';
import { SetCodeSheet } from './CodeSheet';
import { DevicesPanel } from './DevicesPanel';
import { PasswordField, RecoveryCodePanel, RecoveryField } from './Forms';
import { IconBack, IconClose, IconKey, IconLock, IconPhone, IconShield } from './Icons';

type View = 'main' | 'password' | 'recovery' | 'devices' | { shown: string; title: string; intro?: string };

/** Profile → Security: password, recovery code, private Blink code and devices. Three separate secrets. */
export function SecuritySheet({ onClose, start = 'main' }: { onClose: () => void; start?: 'main' | 'password' }) {
  const me = useApp((s) => s.session!.user);
  const hasCode = useApp((s) => s.hasCode);
  const hasPassword = useApp((s) => s.hasPassword);
  const [view, setView] = useState<View>(start);
  const [codeSheet, setCodeSheet] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || codeSheet) return;
      if (view === 'main') onClose();
      else if (typeof view === 'string') setView('main');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, view, codeSheet]);

  const back = () => setView('main');

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Security" onClick={(e) => e.stopPropagation()}>
        {view === 'main' && (
          <>
            <div className="sheet-head">
              <h2>Security</h2>
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
                <IconClose />
              </button>
            </div>

            {!hasPassword && (
              <div className="notice-card">
                <b>Add a password to your account</b>
                <p>
                  Your account was made before Blink had passwords. Use your recovery code to add one. You keep your
                  username and chats.
                </p>
                <button type="button" className="btn primary" onClick={() => setView('password')}>
                  Add a password
                </button>
              </div>
            )}

            <p className="muted">
              Blink keeps three separate secrets, so losing one never gives away the others.
            </p>

            <section className="sheet-section">
              <h3>
                <IconLock size={18} /> Account password
              </h3>
              <p className="muted">Signs you in to @{me.username} on a new device.</p>
              <button type="button" className="btn secondary" onClick={() => setView('password')}>
                {hasPassword ? 'Change password' : 'Add a password'}
              </button>
            </section>

            <section className="sheet-section">
              <h3>
                <IconKey size={18} /> Recovery code
              </h3>
              <p className="muted">
                For a forgotten password or private code. Shown once and replaced every time it's used. A new code makes
                the old one stop working.
              </p>
              <button type="button" className="btn secondary" disabled={!hasPassword} onClick={() => setView('recovery')}>
                Get a new recovery code
              </button>
            </section>

            <section className="sheet-section">
              <h3>
                <IconShield size={18} /> Private Blink code
              </h3>
              <p className="muted">
                {hasCode
                  ? 'Opens protected chats and the disguised app, and guards privacy settings. It is not your password.'
                  : 'A short number that opens protected chats and the disguised app. It is not your password.'}
              </p>
              <button type="button" className="btn secondary" onClick={() => setCodeSheet(true)}>
                {hasCode ? 'Change private code' : 'Set a private code'}
              </button>
            </section>

            <section className="sheet-section">
              <h3>
                <IconPhone size={18} /> Your devices
              </h3>
              <p className="muted">See where you're signed in and sign any device out.</p>
              <button type="button" className="btn secondary" onClick={() => setView('devices')}>
                Manage devices
              </button>
            </section>

            <p className="muted small fine-print">
              Your messages are encrypted on Blink's server and in transit, but Blink is <b>not end-to-end encrypted</b>.
              Anyone who can read a message can still screenshot or record it, and Blink can't stop that.
            </p>
          </>
        )}

        {view === 'password' && <PasswordForm legacy={!hasPassword} onBack={back} onSaved={(code) => (code ? setView({ shown: code, title: 'Save your new recovery code', intro: 'Your password is set. Your old recovery code no longer works; this one replaces it. It is shown only once.' }) : (toast('Password changed. Your other devices were signed out.'), back()))} />}
        {view === 'recovery' && (
          <NewRecoveryForm onBack={back} onCode={(code) => setView({ shown: code, title: 'Save your new recovery code' })} />
        )}
        {view === 'devices' && <DevicesPanel onBack={back} />}
        {typeof view === 'object' && (
          <RecoveryCodePanel code={view.shown} title={view.title} intro={view.intro} doneLabel="Done" onDone={back} />
        )}
      </div>

      {codeSheet && (
        <div onClick={(e) => e.stopPropagation()}>
          <SetCodeSheet
            changing={hasCode}
            onClose={() => setCodeSheet(false)}
            onDone={(_code, newRecovery) => {
              setCodeSheet(false);
              if (newRecovery) {
                setView({ shown: newRecovery, title: 'Save your new recovery code', intro: 'Your private code was reset. Your old recovery code no longer works; this one replaces it. It is shown only once.' });
              } else {
                toast(hasCode ? 'Private code changed' : 'Private code saved');
              }
            }}
          />
        </div>
      )}
    </div>
  );
}

function BackHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="sheet-head">
      <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
        <IconBack />
      </button>
      <h2>{title}</h2>
      <span className="head-spacer" />
    </div>
  );
}

function PasswordForm({
  legacy,
  onBack,
  onSaved,
}: {
  legacy: boolean;
  onBack: () => void;
  onSaved: (newRecoveryCode?: string) => void;
}) {
  const me = useApp((s) => s.session!.user);
  const [current, setCurrent] = useState('');
  const [recovery, setRecovery] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const problem = next ? passwordProblem(next, me.username) : null;
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready =
    next.length > 0 && !problem && confirm === next && (legacy ? recovery.replace(/[^A-Z0-9]/g, '').length >= 12 : current.length > 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api().changePassword(legacy ? { recoveryCode: recovery } : { currentPassword: current }, next, confirm);
      await refreshMe();
      onSaved(r.recoveryCode);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <BackHead title={legacy ? 'Add a password' : 'Change password'} onBack={onBack} />
      <p className="muted">
        {legacy
          ? 'Enter your recovery code and choose a password. Your recovery code is replaced afterwards.'
          : 'Other devices will be signed out. This one stays signed in.'}
      </p>
      {legacy ? (
        <RecoveryField value={recovery} onChange={setRecovery} autoFocus />
      ) : (
        <PasswordField value={current} onChange={setCurrent} label="Current password" placeholder="Current password" autoComplete="current-password" autoFocus />
      )}
      <PasswordField value={next} onChange={setNext} label="New password" placeholder="New password" autoComplete="new-password" />
      <PasswordField value={confirm} onChange={setConfirm} label="Confirm new password" placeholder="Confirm new password" autoComplete="new-password" />
      <div className={`field-status ${problem || mismatch ? 'bad' : ''}`} aria-live="polite">
        {problem ?? (mismatch ? "The two passwords don't match" : ' ')}
      </div>
      {error && <div className="form-error">{error}</div>}
      <button type="submit" className="btn primary" disabled={!ready || busy}>
        {busy ? 'Saving…' : legacy ? 'Add password' : 'Change password'}
      </button>
    </form>
  );
}

function NewRecoveryForm({ onBack, onCode }: { onBack: () => void; onCode: (code: string) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      onCode(await api().newRecoveryCode(password));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <BackHead title="New recovery code" onBack={onBack} />
      <p className="muted">Enter your password to get a new recovery code. The old one stops working straight away.</p>
      <PasswordField value={password} onChange={setPassword} label="Account password" autoComplete="current-password" autoFocus />
      <div className="field-status"> </div>
      {error && <div className="form-error">{error}</div>}
      <button type="submit" className="btn primary" disabled={!password || busy}>
        {busy ? 'Creating…' : 'Get new code'}
      </button>
    </form>
  );
}
