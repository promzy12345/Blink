import { useEffect, useState } from 'react';
import {
  COVER_THEMES,
  DEFAULT_LOCK_MINUTES,
  DEFAULT_THEME,
  LOCK_MINUTE_OPTIONS,
  THEME_LABELS,
  type ChatMode,
  type ChatPreference,
  type ChatSummary,
  type CoverTheme,
  type PublicUser,
} from '@shared/protocol';
import { sampleLines } from '../lib/cover';
import { IconClose, IconTrash } from './Icons';

/**
 * How this chat behaves on THIS device: vanishing (default) or cover, what the cover conversation looks like and
 * how soon an unlocked chat locks itself. Nothing here changes what the other person or your other devices see.
 */
export function ChatModeSheet({
  peer,
  chat,
  onSave,
  onClearKept,
  onClose,
}: {
  peer: PublicUser;
  chat: ChatSummary | undefined;
  onSave: (patch: Partial<ChatPreference>) => Promise<string | null>;
  onClearKept: () => Promise<string | null>;
  onClose: () => void;
}) {
  const currentMode: ChatMode = chat?.mode ?? 'vanish';
  const currentTheme = chat?.theme ?? DEFAULT_THEME;
  const currentLock = chat?.lockMinutes ?? DEFAULT_LOCK_MINUTES;
  const [mode, setMode] = useState<ChatMode>(currentMode);
  const [theme, setTheme] = useState<CoverTheme>(currentTheme);
  const [lock, setLock] = useState<number>(currentLock);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const changed =
    mode !== currentMode || (mode === 'cover' && (theme !== currentTheme || lock !== currentLock));
  const preview = sampleLines(theme);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    const patch: Partial<ChatPreference> = {};
    if (mode !== currentMode) patch.mode = mode;
    if (mode === 'cover' && theme !== currentTheme) patch.theme = theme;
    if (mode === 'cover' && lock !== currentLock) patch.lockMinutes = lock;
    setBusy(true);
    setError('');
    const problem = await onSave(patch);
    setBusy(false);
    if (problem) setError(problem);
  };

  const clear = async () => {
    setBusy(true);
    setError('');
    const problem = await onClearKept();
    setBusy(false);
    if (problem) setError(problem);
    else setConfirmClear(false);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Chat mode" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Chat mode</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <p className="muted">
          How this chat with {peer.username} works <b>on this device only</b>. {peer.username} and your other devices
          choose for themselves, and nothing you pick here changes what they see.
        </p>

        <button type="button" className={`mode-option${mode === 'vanish' ? ' on' : ''}`} onClick={() => setMode('vanish')}>
          <span className="radio" aria-hidden="true" />
          <span className="mode-text">
            <b>Vanishing</b>
            <small>Each message disappears after it's read. This is the default.</small>
          </span>
        </button>

        <button type="button" className={`mode-option${mode === 'cover' ? ' on' : ''}`} onClick={() => setMode('cover')}>
          <span className="radio" aria-hidden="true" />
          <span className="mode-text">
            <b>Cover</b>
            <small>
              Messages sent to you are kept, but anyone who opens this chat on this device sees an ordinary conversation
              instead. To read the real one, tap {peer.username}'s photo and enter your private code.
            </small>
          </span>
        </button>

        {mode === 'cover' && (
          <div className="cover-setup">
            <div className="cover-setup-title">On this device, make it look like</div>
            <div className="theme-chips" role="radiogroup" aria-label="Cover theme">
              {COVER_THEMES.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={t === theme}
                  className={`chip${t === theme ? ' on' : ''}`}
                  onClick={() => setTheme(t)}
                >
                  {THEME_LABELS[t]}
                </button>
              ))}
            </div>
            <div className="cover-preview" aria-label="Preview">
              <div className="pv in">{preview[0]}</div>
              <div className="pv out">{preview[1]}</div>
              <div className="pv in">{preview[2]}</div>
            </div>

            <div className="cover-setup-title spaced-title">Lock again after</div>
            <div className="theme-chips" role="radiogroup" aria-label="Auto-lock">
              {LOCK_MINUTE_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={m === lock}
                  className={`chip${m === lock ? ' on' : ''}`}
                  onClick={() => setLock(m)}
                >
                  {m} min
                </button>
              ))}
            </div>
            <p className="muted small">
              It also locks the moment you leave the chat, switch apps or lock your phone.
            </p>
          </div>
        )}

        {error && <div className="form-error">{error}</div>}
        <button type="button" className="btn primary" disabled={!changed || busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save'}
        </button>

        {currentMode === 'cover' && (
          <div className="danger-zone">
            {confirmClear ? (
              <div className="confirm">
                <p>
                  Delete the messages kept on your account for this chat? {peer.username}'s own copies aren't touched.
                </p>
                <div className="btn-row">
                  <button type="button" className="btn secondary" onClick={() => setConfirmClear(false)}>
                    Cancel
                  </button>
                  <button type="button" className="btn danger" disabled={busy} onClick={() => void clear()}>
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn danger-outline" onClick={() => setConfirmClear(true)}>
                <IconTrash size={18} /> Delete my kept messages
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
