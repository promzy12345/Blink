import { useState, type ReactNode } from 'react';
import { copyText } from '../lib/format';
import { IconCopy, IconEye, IconEyeOff, IconKey, IconLock } from './Icons';

/** A password box with a show/hide button. Never autofilled with anything but what the password manager knows. */
export function PasswordField({
  value,
  onChange,
  label,
  placeholder = 'Password',
  autoComplete,
  autoFocus,
  icon,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  autoComplete: 'current-password' | 'new-password';
  autoFocus?: boolean;
  icon?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <label className="field">
      {icon ?? <IconLock size={18} className="field-icon" />}
      <input
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={autoFocus}
        maxLength={129}
      />
      <button
        type="button"
        className="field-toggle"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
      >
        {shown ? <IconEyeOff size={19} /> : <IconEye size={19} />}
      </button>
    </label>
  );
}

/** A recovery-code box (XXXX-XXXX-XXXX), typed in upper case. */
export function RecoveryField({
  value,
  onChange,
  autoFocus,
  label = 'Recovery code',
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  label?: string;
}) {
  return (
    <label className="field">
      <IconKey size={18} className="field-icon" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        placeholder="XXXX-XXXX-XXXX"
        aria-label={label}
        autoCapitalize="characters"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        className="mono"
        autoFocus={autoFocus}
      />
    </label>
  );
}

/**
 * Shows a recovery code once. It is the only way back in if the password is forgotten, so the person has to say
 * they saved it before going on. The code is never kept on the device and is not shown again.
 */
export function RecoveryCodePanel({
  code,
  title = 'Save your recovery code',
  intro,
  doneLabel = "I've saved it",
  onDone,
}: {
  code: string;
  title?: string;
  intro?: ReactNode;
  doneLabel?: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <div className="recovery-head">
        <IconKey size={40} />
        <h2>{title}</h2>
      </div>
      <p className="muted">
        {intro ?? (
          <>
            If you forget your password, this code lets you set a new one. It is separate from your password and from
            your private Blink code. <b>It is shown only once</b>, so write it down or keep it in a password manager.
          </>
        )}
      </p>
      <div className="code-box" data-testid="recovery-code">
        {code}
      </div>
      <button type="button" className="btn secondary" onClick={async () => setCopied(await copyText(code))}>
        <IconCopy size={18} /> {copied ? 'Copied' : 'Copy code'}
      </button>
      <label className="check-row">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I have saved my recovery code somewhere safe</span>
      </label>
      <button type="button" className="btn primary" onClick={onDone} disabled={!saved}>
        {doneLabel}
      </button>
    </>
  );
}
