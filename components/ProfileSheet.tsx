import { useEffect, useState } from 'react';
import { nativePlatform } from '../lib/device';
import { FAKE_APPS, isFakeApp, type DisguiseKind, type FakeAppKind } from '../lib/disguise';
import { checkPrivateCode, logout, setDisguise, shareUsername, showGate, toast, useApp } from '../state';
import { Avatar } from './Avatar';
import { EnterCodeSheet, SetCodeSheet } from './CodeSheet';
import { InstallSection } from './InstallSection';
import { SecuritySheet } from './SecuritySheet';
import { DisguiseArt, IconClose, IconEyeOff, IconLogout, IconShare, IconShield } from './Icons';
import { WallpaperIconSetup } from './disguise/WallpaperIcon';

const HOW_TO_OPEN: Record<FakeAppKind, string> = {
  calculator: 'type your code, then press =',
  weather: 'tap the search icon or the city name, type your code and press search',
  calendar: 'tap the search icon, type your code and press search',
};

export function ProfileSheet({ onClose }: { onClose: () => void }) {
  const me = useApp((s) => s.session!.user);
  const demo = useApp((s) => s.demo);
  const hasCode = useApp((s) => s.hasCode);
  const disguise = useApp((s) => s.disguise);
  const hasPassword = useApp((s) => s.hasPassword);
  const meLoaded = useApp((s) => s.meLoaded);
  const [security, setSecurity] = useState(false);
  // Once a private code exists, changing the disguise needs it, so a borrowed phone can't undo the cover.
  const [askCode, setAskCode] = useState<null | (() => void)>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [codeSheet, setCodeSheet] = useState<null | { then?: FakeAppKind }>(null);
  const [wallpaper, setWallpaper] = useState(false);
  const [justSet, setJustSet] = useState<DisguiseKind | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !codeSheet && !wallpaper && !security && !askCode && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, codeSheet, wallpaper, security, askCode]);

  const apply = (kind: DisguiseKind) => {
    if (kind === 'invisible') {
      setWallpaper(true);
      return;
    }
    if (isFakeApp(kind) && !hasCode) {
      // The fake app only opens with the code, so make sure there is one.
      setCodeSheet({ then: kind });
      return;
    }
    setDisguise({ kind });
    setJustSet(kind);
  };

  const pick = (kind: DisguiseKind) => {
    if (kind === disguise.kind && kind !== 'invisible') return;
    if (hasCode) setAskCode(() => () => apply(kind));
    else apply(kind);
  };

  const options: { kind: DisguiseKind; label: string }[] = [
    { kind: 'none', label: 'Blink' },
    { kind: 'calculator', label: 'Calculator' },
    { kind: 'weather', label: 'Weather' },
    { kind: 'calendar', label: 'Calendar' },
    // The wallpaper-cut icon is a web-app feature; the Android app only has the built-in icons.
    ...(nativePlatform() === 'android' ? [] : [{ kind: 'invisible' as const, label: 'Invisible' }]),
  ];

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Profile" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Profile</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        <div className="profile-top">
          <Avatar name={me.username} size={92} />
          <div className="profile-name">@{me.username}</div>
          <p className="muted center">People find you by this username.</p>
          <button type="button" className="btn secondary" onClick={() => void shareUsername(me.username)}>
            <IconShare size={18} /> Share my username
          </button>
        </div>

        <section className="sheet-section">
          <h3>
            <IconShield size={18} /> Security
          </h3>
          <p className="muted">
            Password, recovery code, private Blink code and the devices signed in to your account.
          </p>
          {meLoaded && !hasPassword && (
            <p className="muted warn">Your account has no password yet. Add one to keep it safe.</p>
          )}
          <button type="button" className="btn secondary" onClick={() => setSecurity(true)}>
            Security &amp; devices
          </button>
        </section>

        <section className="sheet-section">
          <h3>
            <IconEyeOff size={18} /> Disguise the app
          </h3>
          <p className="muted">Change the home-screen icon and what opens first, so nobody can tell this app is here.</p>
          <div className="disguise-grid" role="radiogroup">
            {options.map((o) => (
              <button
                key={o.kind}
                type="button"
                role="radio"
                aria-checked={disguise.kind === o.kind}
                className={`disguise-option${disguise.kind === o.kind ? ' on' : ''}`}
                onClick={() => pick(o.kind)}
              >
                {o.kind === 'invisible' ? (
                  disguise.kind === 'invisible' && disguise.preview ? (
                    <img className="disguise-art" src={disguise.preview} alt="" />
                  ) : (
                    <span className="disguise-art invisible-art" />
                  )
                ) : (
                  <span className="disguise-art">
                    <DisguiseArt kind={o.kind === 'none' ? 'blink' : (o.kind as FakeAppKind)} size={52} />
                  </span>
                )}
                <span>{o.label}</span>
              </button>
            ))}
          </div>

          {isFakeApp(disguise.kind) && (
            <div className="disguise-note">
              <p>
                Blink now opens as <b>{FAKE_APPS[disguise.kind].title}</b>. It works like a real one. To get in,{' '}
                {HOW_TO_OPEN[disguise.kind]}. It locks again whenever you leave the app.
              </p>
              {justSet === disguise.kind && !demo && nativePlatform() === 'android' && (
                <p>
                  The home-screen icon and name change within a few seconds (some launchers need a moment). The name in
                  Android's Settings and recent-apps list stays “Blink”.
                </p>
              )}
              {justSet === disguise.kind && !demo && nativePlatform() === null && (
                <p>
                  To change the icon on your home screen too, remove Blink from the home screen, then add it again from your
                  browser menu (“Install app” or “Add to Home Screen”).
                </p>
              )}
              {demo && <p>In this demo it changes what opens. On your own server it also changes the home-screen icon.</p>}
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  onClose();
                  showGate();
                }}
              >
                Try it now
              </button>
            </div>
          )}
          {disguise.kind === 'invisible' && (
            <div className="disguise-note">
              <p>The icon is cut from your wallpaper and has no name. Tapping it opens Blink straight away.</p>
              <button type="button" className="btn secondary" onClick={() => pick('invisible')}>
                Make a new icon
              </button>
            </div>
          )}
          {disguise.kind === 'none' && justSet === 'none' && !demo && nativePlatform() === null && (
            <div className="disguise-note">
              <p>To get the Blink icon back on your home screen, remove the app and add it again from your browser.</p>
            </div>
          )}
        </section>

        {!demo && <InstallSection />}

        <section className="sheet-section">
          {confirmLogout ? (
            <div className="confirm">
              <p>
                {demo
                  ? 'Log out of the demo? Your demo chats will be cleared.'
                  : "Log out of this device? You'll need your username and password to sign back in."}
              </p>
              <div className="btn-row">
                <button type="button" className="btn secondary" onClick={() => setConfirmLogout(false)}>
                  Cancel
                </button>
                <button type="button" className="btn danger" onClick={() => void logout()}>
                  Log out
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn danger-outline" onClick={() => setConfirmLogout(true)}>
              <IconLogout size={18} /> Log out
            </button>
          )}
        </section>
      </div>

      {codeSheet && (
        <div onClick={(e) => e.stopPropagation()}>
          <SetCodeSheet
            changing={hasCode}
            onClose={() => setCodeSheet(null)}
            onDone={() => {
              const then = codeSheet.then;
              setCodeSheet(null);
              toast(hasCode ? 'Private code changed' : 'Private code saved');
              if (then) {
                setDisguise({ kind: then });
                setJustSet(then);
              }
            }}
          />
        </div>
      )}
      {askCode && (
        <div onClick={(e) => e.stopPropagation()}>
          <EnterCodeSheet
            title="Enter your private code"
            onSubmit={checkPrivateCode}
            onDone={() => {
              const run = askCode;
              setAskCode(null);
              run();
            }}
            onClose={() => setAskCode(null)}
          />
        </div>
      )}
      {security && (
        <div onClick={(e) => e.stopPropagation()}>
          <SecuritySheet onClose={() => setSecurity(false)} />
        </div>
      )}
      {wallpaper && (
        <div onClick={(e) => e.stopPropagation()}>
          <WallpaperIconSetup onClose={() => setWallpaper(false)} />
        </div>
      )}
    </div>
  );
}
