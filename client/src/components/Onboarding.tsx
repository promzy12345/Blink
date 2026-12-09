import { useEffect, useState, type FormEvent } from 'react';
import {
  APP_NAME,
  USERNAME_MAX,
  normalizeUsername,
  passwordProblem,
  usernameProblem,
  type Session,
} from '@shared/protocol';
import { errorMessage } from '../lib/backend';
import { api, completeSignIn, hasSignedInBefore, useApp } from '../state';
import { PasswordField, RecoveryCodePanel, RecoveryField } from './Forms';
import { Logo } from './Icons';

type Check = { username: string; available: boolean; reason: string | null } | 'checking' | null;
type View = 'register' | 'login' | 'recover';

interface Created {
  session: Session;
  recoveryCode: string;
  /** Recovering an account: the recovery code is a replacement for the one that was just used. */
  recovered: boolean;
}

export function Onboarding() {
  const [view, setView] = useState<View>(() => (hasSignedInBefore() ? 'login' : 'register'));
  const [created, setCreated] = useState<Created | null>(null);

  if (created) {
    return (
      <div className="onboard">
        <div className="onboard-card first">
          <RecoveryCodePanel
            code={created.recoveryCode}
            title={created.recovered ? 'Save your new recovery code' : 'Save your recovery code'}
            intro={
              created.recovered ? (
                <>
                  The old recovery code no longer works. This new one lets you reset your password again if you ever
                  forget it. <b>It is shown only once.</b>
                </>
              ) : undefined
            }
            onDone={() => completeSignIn(created.session)}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="onboard">
      <div className="onboard-hero">
        <Logo size={76} />
        <h1>{APP_NAME}</h1>
        <p>Messages that vanish after they're read.</p>
      </div>
      <div className="onboard-card">
        {view === 'register' && <RegisterForm onCreated={setCreated} onSwitch={setView} />}
        {view === 'login' && <LoginForm onSwitch={setView} />}
        {view === 'recover' && <RecoverForm onRecovered={setCreated} onSwitch={setView} />}
      </div>
      <p className="onboard-foot">No phone number. No email. Just a username and a password.</p>
    </div>
  );
}

function UsernameField({
  value,
  onChange,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="field">
      <span className="field-at">@</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="username"
        aria-label="Username"
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="username"
        spellCheck={false}
        maxLength={USERNAME_MAX + 1}
        enterKeyHint="next"
        autoFocus={autoFocus}
      />
    </label>
  );
}

function RegisterForm({ onCreated, onSwitch }: { onCreated: (c: Created) => void; onSwitch: (v: View) => void }) {
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [check, setCheck] = useState<Check>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const username = normalizeUsername(value);
  const localProblem = username ? usernameProblem(username) : null;
  const pwProblem = password ? passwordProblem(password, username) : null;
  const mismatch = confirm.length > 0 && confirm !== password;

  useEffect(() => {
    if (!username || localProblem) {
      setCheck(null);
      return;
    }
    setCheck('checking');
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const r = await api().checkUsername(username);
        if (!cancelled) setCheck({ username, ...r });
      } catch {
        if (!cancelled) setCheck(null);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [username, localProblem]);

  const fresh = check && check !== 'checking' && check.username === username ? check : null;
  const status = !username
    ? null
    : localProblem
      ? { tone: 'bad', text: localProblem }
      : check === 'checking'
        ? { tone: '', text: 'Checking…' }
        : fresh
          ? fresh.available
            ? { tone: 'good', text: `@${username} is available` }
            : { tone: 'bad', text: fresh.reason ?? 'Not available' }
          : null;
  const pwStatus = pwProblem
    ? { tone: 'bad', text: pwProblem }
    : mismatch
      ? { tone: 'bad', text: "The two passwords don't match" }
      : { tone: '', text: password ? ' ' : 'At least 8 characters. A short phrase works well.' };
  const canSubmit = !!fresh?.available && !pwProblem && password.length > 0 && confirm === password && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const r = await api().register(username, password, confirm);
      onCreated({ ...r, recovered: false });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <h2>Create your account</h2>
      <p className="muted">Pick a username so people can find you, and a password to keep the account yours.</p>
      <UsernameField
        value={value}
        onChange={(v) => {
          setValue(v);
          setError('');
        }}
        autoFocus
      />
      <div className={`field-status ${status?.tone ?? ''}`} aria-live="polite">
        {status?.text ?? ' '}
      </div>
      <PasswordField
        value={password}
        onChange={(v) => {
          setPassword(v);
          setError('');
        }}
        label="Password"
        autoComplete="new-password"
      />
      <PasswordField
        value={confirm}
        onChange={(v) => {
          setConfirm(v);
          setError('');
        }}
        label="Confirm password"
        placeholder="Confirm password"
        autoComplete="new-password"
      />
      <div className={`field-status ${pwStatus.tone}`} aria-live="polite">
        {pwStatus.text}
      </div>
      {error && <div className="form-error">{error}</div>}
      <button type="submit" className="btn primary" disabled={!canSubmit}>
        {busy ? 'Creating…' : 'Create account'}
      </button>
      <button type="button" className="btn link" onClick={() => onSwitch('login')}>
        I already have an account
      </button>
    </form>
  );
}

function LoginForm({ onSwitch }: { onSwitch: (v: View) => void }) {
  const demo = useApp((s) => s.demo);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true);
    setError('');
    try {
      completeSignIn(await api().login(normalizeUsername(username), password));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <h2>Welcome back</h2>
      <p className="muted">Sign in with your username and password.</p>
      <UsernameField
        value={username}
        onChange={(v) => {
          setUsername(v);
          setError('');
        }}
        autoFocus
      />
      <PasswordField
        value={password}
        onChange={(v) => {
          setPassword(v);
          setError('');
        }}
        label="Password"
        autoComplete="current-password"
      />
      <div className="field-status">{demo ? 'In the demo, create an account instead.' : ' '}</div>
      {error && <div className="form-error">{error}</div>}
      <button type="submit" className="btn primary" disabled={busy || !username.trim() || !password}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <button type="button" className="btn link" onClick={() => onSwitch('recover')}>
        Forgot your password?
      </button>
      <button type="button" className="btn link" onClick={() => onSwitch('register')}>
        Create a new account
      </button>
    </form>
  );
}

function RecoverForm({ onRecovered, onSwitch }: { onRecovered: (c: Created) => void; onSwitch: (v: View) => void }) {
  const demo = useApp((s) => s.demo);
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = normalizeUsername(username);
  const pwProblem = password ? passwordProblem(password, name) : null;
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = !!name && code.replace(/[^A-Za-z0-9]/g, '').length >= 12 && password.length > 0 && !pwProblem && confirm === password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api().recover(name, code, password, confirm);
      onRecovered({ ...r, recovered: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <h2>Reset your password</h2>
      <p className="muted">
        Enter your username and the recovery code you saved when you joined, then choose a new password. Made your
        account before passwords existed? Do the same to add one. You keep your username and chats.
      </p>
      <UsernameField
        value={username}
        onChange={(v) => {
          setUsername(v);
          setError('');
        }}
        autoFocus
      />
      <RecoveryField
        value={code}
        onChange={(v) => {
          setCode(v);
          setError('');
        }}
      />
      <PasswordField value={password} onChange={setPassword} label="New password" placeholder="New password" autoComplete="new-password" />
      <PasswordField
        value={confirm}
        onChange={setConfirm}
        label="Confirm new password"
        placeholder="Confirm new password"
        autoComplete="new-password"
      />
      <div className={`field-status ${pwProblem || mismatch ? 'bad' : ''}`} aria-live="polite">
        {pwProblem ?? (mismatch ? "The two passwords don't match" : demo ? 'In the demo, create an account instead.' : ' ')}
      </div>
      {error && <div className="form-error">{error}</div>}
      <button type="submit" className="btn primary" disabled={busy || !ready}>
        {busy ? 'Resetting…' : 'Reset password and sign in'}
      </button>
      <button type="button" className="btn link" onClick={() => onSwitch('login')}>
        Back to sign in
      </button>
    </form>
  );
}
