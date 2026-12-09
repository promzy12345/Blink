import { useCallback, useEffect, useState } from 'react';
import type { DeviceInfo, DeviceType } from '@shared/protocol';
import { errorMessage } from '../lib/backend';
import { api, logout, signOutEverywhere, toast } from '../state';
import { IconBack, IconComputer, IconPhone, IconTablet, Spinner } from './Icons';

const APP_LABEL: Record<DeviceInfo['app'], string> = {
  web: 'Browser',
  pwa: 'Installed app',
  android: 'Android app',
  ios: 'iPhone app',
};

function DeviceIcon({ type }: { type: DeviceType }) {
  if (type === 'computer') return <IconComputer size={22} />;
  if (type === 'tablet') return <IconTablet size={22} />;
  return <IconPhone size={22} />;
}

function activeText(ts: number, now = Date.now()) {
  const m = Math.max(0, Math.round((now - ts) / 60_000));
  if (m < 2) return 'Active now';
  if (m < 60) return `Active ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `Active ${h} h ago`;
  const d = Math.round(h / 24);
  return d < 14 ? `Active ${d} day${d === 1 ? '' : 's'} ago` : `Active ${new Date(ts).toLocaleDateString()}`;
}

type Confirm = null | { kind: 'one'; id: string } | { kind: 'others' } | { kind: 'all' } | { kind: 'this' };

/** Profile → Security → Your Devices. Every signed-in device, with a way to sign any of them out. */
export function DevicesPanel({ onBack }: { onBack: () => void }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const load = useCallback(async () => {
    try {
      setDevices(await api().devices());
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(t);
  }, [load]);

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      setConfirm(null);
      await load();
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const others = devices?.filter((d) => !d.current) ?? [];

  return (
    <>
      <div className="sheet-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h2>Your devices</h2>
        <span className="head-spacer" />
      </div>
      <p className="muted">
        Where you're signed in to Blink. If you don't recognise a device, sign it out and change your password.
      </p>

      {!devices && !error && (
        <div className="thread-loading">
          <Spinner />
        </div>
      )}
      {error && <div className="form-error">{error}</div>}

      <ul className="device-list">
        {devices?.map((d) => {
          const detail = [APP_LABEL[d.app], d.os, d.browser].filter(Boolean).join(' · ');
          return (
            <li key={d.id} className={`device${d.current ? ' current' : ''}`}>
              <span className="device-icon">
                <DeviceIcon type={d.type} />
              </span>
              <div className="device-body">
                <div className="device-name">
                  {d.name}
                  {d.current && <span className="badge">This device</span>}
                </div>
                <div className="device-meta">{detail}</div>
                <div className="device-meta">
                  {d.current ? 'Active now' : activeText(d.lastActiveAt)} · Signed in {new Date(d.loginAt).toLocaleDateString()}
                </div>
                {confirm?.kind === (d.current ? 'this' : 'one') && (confirm.kind === 'this' || confirm.id === d.id) ? (
                  <div className="device-confirm">
                    <span>{d.current ? 'Sign out of this device?' : 'Sign this device out?'}</span>
                    <button type="button" className="btn secondary inline small" onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn danger inline small"
                      disabled={busy}
                      onClick={() =>
                        d.current ? void logout() : void run(() => api().revokeDevice(d.id), 'Device signed out')
                      }
                    >
                      Sign out
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-btn danger-text"
                    onClick={() => setConfirm(d.current ? { kind: 'this' } : { kind: 'one', id: d.id })}
                  >
                    {d.current ? 'Sign out this device' : 'Sign out'}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {devices && (
        <div className="device-actions">
          {confirm?.kind === 'others' ? (
            <div className="confirm">
              <p>Sign out {others.length} other device{others.length === 1 ? '' : 's'}? They'll need your password to come back.</p>
              <div className="btn-row">
                <button type="button" className="btn secondary" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() => void run(async () => void (await api().revokeOthers()), 'Other devices signed out')}
                >
                  Sign them out
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn secondary" disabled={others.length === 0} onClick={() => setConfirm({ kind: 'others' })}>
              Sign out all other devices
            </button>
          )}

          {confirm?.kind === 'all' ? (
            <div className="confirm">
              <p>Sign out everywhere, including this device? You'll need your password to sign back in.</p>
              <div className="btn-row">
                <button type="button" className="btn secondary" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => void signOutEverywhere()}>
                  Sign out everywhere
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn danger-outline" onClick={() => setConfirm({ kind: 'all' })}>
              Sign out everywhere
            </button>
          )}
        </div>
      )}
    </>
  );
}
