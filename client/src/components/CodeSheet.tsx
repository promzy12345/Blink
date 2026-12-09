import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CODE_MAX, CODE_MIN } from '@shared/protocol';
import { resetPrivateCode, saveCode, type CodeResult } from '../state';
import { PasswordField, RecoveryField } from './Forms';
import { IconBack, IconKey, IconLock, Spinner } from './Icons';

/** A numeric keypad. Calls onSubmit with the digits; a returned message is shown and the dots shake. */
export function PinPad({
  title,
  hint,
  icon,
  onSubmit,
  footer,
  initialError,
}: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  onSubmit: (code: string) => Promise<string | null>;
  footer?: ReactNode;
  /** A message to show straight away, e.g. after coming back from a failed step. */
  initialError?: string;
}) {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState(initialError ?? '');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);

  const submit = useCallback(async () => {
    if (busy || digits.length < CODE_MIN) return;
    setBusy(true);
    const problem = await onSubmit(digits);
    setBusy(false);
    if (problem) {
      setError(problem);
      setDigits('');
      setShake((n) => n + 1);
    }
  }, [busy, digits, onSubmit]);

  const press = useCallback(
    (key: string) => {
      if (busy) return;
      if (key === 'back') setDigits((d) => d.slice(0, -1));
      else if (key === 'ok') void submit();
      else
        setDigits((d) => {
          if (d.length >= CODE_MAX) return d;
          setError('');
          return d + key;
        });
    },
    [busy, submit],
  );

  // Typing on a keyboard works too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Enter') press('ok');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  const shown = Math.max(CODE_MIN, digits.length + (digits.length < CODE_MAX ? 1 : 0));

  return (
    <div className="pin">
      <div className="pin-icon">{icon ?? <IconLock size={26} />}</div>
      <h2 className="pin-title">{title}</h2>
      {hint && <p className="pin-hint">{hint}</p>}
      <div key={shake} className={`pin-dots${shake ? ' shake' : ''}`} aria-label={`${digits.length} digits entered`}>
        {Array.from({ length: shown }, (_, i) => (
          <span key={i} className={i < digits.length ? 'dot on' : 'dot'} />
        ))}
      </div>
      <div className="pin-error" role="alert">
        {busy ? <Spinner size={16} /> : error || ' '}
      </div>
      <div className="pin-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} type="button" className="pin-key" onClick={() => press(k)}>
            {k}
          </button>
        ))}
        <button
          type="button"
          className="pin-key action ok"
          onClick={() => press('ok')}
          disabled={digits.length < CODE_MIN || busy}
          aria-label="Done"
        >
          OK
        </button>
        <button type="button" className="pin-key" onClick={() => press('0')}>
          0
        </button>
        <button type="button" className="pin-key action" onClick={() => press('back')} aria-label="Delete">
          ⌫
        </button>
      </div>
      {footer}
    </div>
  );
}

function Sheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet pin-sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

const describe = (r: CodeResult) =>
  r === 'ok' ? null : r === 'wrong' ? 'Wrong code' : r.error;

/** Ask for the code, e.g. to read a cover chat. */
export function EnterCodeSheet({
  title = 'Enter code',
  onSubmit,
  onDone,
  onClose,
}: {
  title?: string;
  onSubmit: (code: string) => Promise<CodeResult>;
  onDone: (code: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet onClose={onClose}>
      <PinPad
        title={title}
        onSubmit={async (code) => {
          const problem = describe(await onSubmit(code));
          if (!problem) onDone(code);
          return problem;
        }}
      />
    </Sheet>
  );
}

/**
 * Create the private Blink code, change it (with the current one), or reset it when it is forgotten (the account
 * password plus the recovery code choose a new one, and the recovery code is replaced).
 * `onDone` gets the new recovery code only after a reset: it must be shown to the person once.
 */
export function SetCodeSheet({
  changing,
  onDone,
  onClose,
}: {
  changing: boolean;
  onDone: (code: string, newRecoveryCode?: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<'current' | 'reset' | 'new' | 'confirm'>(changing ? 'current' : 'new');
  const [currentCode, setCurrentCode] = useState<string | undefined>();
  const [resetProof, setResetProof] = useState<{ password: string; recoveryCode: string } | null>(null);
  const [first, setFirst] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState('');
  const [notice, setNotice] = useState('');
  const go = (next: typeof step, message = '') => {
    setNotice(message);
    setStep(next);
  };

  if (step === 'reset') {
    return (
      <Sheet onClose={onClose}>
        <div className="pin">
          <div className="pin-icon">
            <IconKey size={26} />
          </div>
          <h2 className="pin-title">Reset your private code</h2>
          <p className="pin-hint">
            Enter your account password and your recovery code. Your old private code stops working and you get a new
            recovery code.
          </p>
          {notice && <div className="pin-error">{notice}</div>}
          <PasswordField value={password} onChange={setPassword} label="Account password" autoComplete="current-password" autoFocus />
          <RecoveryField value={recovery} onChange={setRecovery} />
          <button
            type="button"
            className="btn primary spaced"
            disabled={!password || recovery.replace(/[^A-Z0-9]/g, '').length < 12}
            onClick={() => {
              setResetProof({ password, recoveryCode: recovery });
              go('new');
            }}
          >
            Continue
          </button>
          <button type="button" className="btn link" onClick={() => go('current')}>
            <IconBack size={18} /> Back
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose}>
      {step === 'current' && (
        <PinPad
          key="current"
          title="Enter your current code"
          initialError={notice}
          onSubmit={async (code) => {
            setCurrentCode(code);
            setResetProof(null);
            go('new');
            return null;
          }}
          footer={
            <button type="button" className="btn link" onClick={() => go('reset')}>
              Forgot it? Reset it with your recovery code
            </button>
          }
        />
      )}
      {step === 'new' && (
        <PinPad
          key="new"
          title={changing ? 'Choose a new code' : 'Create your private code'}
          hint={
            changing
              ? `${CODE_MIN} to ${CODE_MAX} numbers.`
              : `${CODE_MIN} to ${CODE_MAX} numbers. It is separate from your password. It opens protected chats, and opens the app when it's disguised.`
          }
          icon={<IconKey size={26} />}
          initialError={notice}
          onSubmit={async (code) => {
            setFirst(code);
            go('confirm');
            return null;
          }}
        />
      )}
      {step === 'confirm' && (
        <PinPad
          key="confirm"
          title="Enter it again"
          icon={<IconKey size={26} />}
          onSubmit={async (code) => {
            if (code !== first) {
              go('new', "Those didn't match. Try again.");
              return null;
            }
            const result = resetProof
              ? await resetPrivateCode(code, resetProof.password, resetProof.recoveryCode)
              : await saveCode(code, { currentCode });
            if (result.ok) {
              onDone(code, result.recoveryCode);
              return null;
            }
            if (changing) go(resetProof ? 'reset' : 'current', result.message);
            else go('new', result.message);
            return null;
          }}
        />
      )}
    </Sheet>
  );
}
