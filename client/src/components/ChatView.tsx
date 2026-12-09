import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DEFAULT_THEME, type ChatPreference, type PublicUser } from '@shared/protocol';
import { ApiError, errorMessage } from '../lib/backend';
import { pairKey } from '../lib/cover';
import { formatLastSeen } from '../lib/format';
import {
  chatWith,
  checkPrivateCode,
  clearKeptMessages,
  goBack,
  isMine,
  lockChat,
  saveChatSettings,
  unlockChat,
  useApp,
  type Item,
} from '../state';
import { Avatar } from './Avatar';
import { CoverBubble, InBubble, OutBubble } from './Bubbles';
import { ChatModeSheet } from './ChatModeSheet';
import { EnterCodeSheet, SetCodeSheet } from './CodeSheet';
import { Composer } from './Composer';
import { IconBack, IconLock, IconMasks, IconMore, IconUnlock, Spinner } from './Icons';

const NO_ITEMS: Item[] = [];

type Sheet =
  | null
  | { kind: 'unlock'; then?: 'mode' }
  | { kind: 'create'; then: 'unlock' | { patch: Partial<ChatPreference> } }
  | { kind: 'mode' }
  /** Asking for the code to delete kept messages. */
  | { kind: 'clear' };

export function ChatView({ peer }: { peer: PublicUser }) {
  const me = useApp((s) => s.session!.user);
  const thread = useApp((s) => s.threads[peer.id]);
  const chat = useApp((s) => chatWith(s, peer.id));
  const typing = useApp((s) => s.typing[peer.id] === true);
  const presence = useApp((s) => s.presence[peer.id]);
  const unlocked = useApp((s) => Boolean(s.unlocked[peer.id]));
  const hasCode = useApp((s) => s.hasCode);
  const items = thread?.items ?? NO_ITEMS;
  // A cover chat that is locked shows only the ordinary conversation: no sealed or vanishing bubbles that would give it away.
  const coverLocked = chat?.mode === 'cover' && !unlocked;
  const shown = coverLocked ? items.filter((i) => i.kind === 'cover') : items;

  const theme = chat?.theme ?? DEFAULT_THEME;
  const pair = pairKey(me.id, peer.id);

  const [sheet, setSheet] = useState<Sheet>(null);
  const [menu, setMenu] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Re-render once a minute so "last seen" stays accurate.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // Stay pinned to the newest message unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const inner = innerRef.current;
    if (!el || !inner) return;
    const toBottom = () => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    };
    toBottom();
    const ro = new ResizeObserver(toBottom);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown.length]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  /** Tapping the photo: locked -> ask for the code; unlocked -> lock straight away. */
  const onAvatar = () => {
    if (unlocked) lockChat(peer.id);
    else if (!hasCode) setSheet({ kind: 'create', then: 'unlock' });
    else setSheet({ kind: 'unlock' });
  };

  const openMode = () => {
    setMenu(false);
    // Once you have a code, nobody holding your phone can change a chat without it.
    if (hasCode && !unlocked) setSheet({ kind: 'unlock', then: 'mode' });
    else setSheet({ kind: 'mode' });
  };

  /** Changes the chat on this device. With a code in hand it is passed along; the server checks it. */
  const saveMode = async (patch: Partial<ChatPreference>): Promise<string | null> => {
    if (patch.mode === 'cover' && !hasCode) {
      // Cover chats need a private code to read them; make one first.
      setSheet({ kind: 'create', then: { patch } });
      return null;
    }
    try {
      await saveChatSettings(peer.id, patch);
      setSheet(null);
      return null;
    } catch (err) {
      if (err instanceof ApiError && err.reason === 'code_required') {
        setSheet({ kind: 'unlock', then: 'mode' });
        return null;
      }
      return errorMessage(err);
    }
  };

  const clearKept = async (): Promise<string | null> => {
    try {
      await clearKeptMessages(peer.id);
      setSheet(null);
      return null;
    } catch (err) {
      if (err instanceof ApiError && err.reason === 'code_required') {
        setSheet({ kind: 'clear' });
        return null;
      }
      return errorMessage(err);
    }
  };

  const status = typing ? 'typing…' : presence?.online ? 'online' : formatLastSeen(presence?.lastSeenAt ?? null);
  const loading = thread?.status === 'loading' && shown.length === 0;

  return (
    <section className="chat" aria-label={`Chat with ${peer.username}`}>
      <header className="chat-head">
        <button type="button" className="icon-btn back" onClick={goBack} aria-label="Back to chats">
          <IconBack />
        </button>
        <button type="button" className="head-avatar" onClick={onAvatar} aria-label={`${peer.username}'s photo`}>
          <Avatar name={peer.username} size={38} />
        </button>
        <div className="chat-head-text">
          <div className="chat-head-name">
            {peer.username}
            {unlocked && <IconUnlock size={14} className="unlocked-mark" aria-label="Unlocked" />}
          </div>
          <div className={`chat-head-sub${typing ? ' typing' : ''}`}>{status}</div>
        </div>
        <button type="button" className="icon-btn" onClick={() => setMenu((m) => !m)} aria-label="Chat menu" aria-expanded={menu}>
          <IconMore />
        </button>
      </header>

      {menu && (
        <>
          <div className="menu-scrim" onClick={() => setMenu(false)} />
          <div className="menu chat-menu" role="menu">
            <button type="button" role="menuitem" onClick={openMode}>
              <IconMasks size={20} /> Chat mode
            </button>
            {unlocked && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  lockChat(peer.id);
                }}
              >
                <IconLock size={20} /> Lock chat
              </button>
            )}
          </div>
        </>
      )}

      <div className="messages" ref={scrollRef} onScroll={onScroll}>
        <div className="messages-inner" ref={innerRef}>
          <div className="notice">
            <IconLock size={12} />
            Messages here are private to you and {peer.username}.
          </div>
          <div className="spacer" />
          {loading && (
            <div className="thread-loading">
              <Spinner />
            </div>
          )}
          {thread?.status === 'ready' && shown.length === 0 && !chat && (
            <div className="thread-empty">
              <div>
                Say hi to <b>{peer.username}</b> 👋
              </div>
              <small>Messages vanish once they're read. You can change that in the menu (⋮).</small>
            </div>
          )}
          {shown.map((it, i) => {
            const prev = shown[i - 1];
            const first = !prev || isMine(prev) !== isMine(it);
            if (it.kind === 'in') return <InBubble key={it.key} item={it} peerId={peer.id} first={first} />;
            if (it.kind === 'out') return <OutBubble key={it.key} item={it} peerId={peer.id} first={first} />;
            return <CoverBubble key={it.key} item={it} peerId={peer.id} first={first} theme={theme} pair={pair} />;
          })}
        </div>
      </div>

      <Composer peer={peer} onSend={() => (stick.current = true)} />

      {sheet?.kind === 'clear' && (
        <EnterCodeSheet
          title="Enter your private code"
          onSubmit={checkPrivateCode}
          onDone={async (code) => {
            try {
              await clearKeptMessages(peer.id, code);
              setSheet(null);
            } catch {
              setSheet({ kind: 'mode' });
            }
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'unlock' && (
        <EnterCodeSheet
          onSubmit={(code) => unlockChat(peer.id, code)}
          onDone={() => setSheet(sheet.then === 'mode' ? { kind: 'mode' } : null)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'create' && (
        <SetCodeSheet
          changing={false}
          onClose={() => setSheet(null)}
          onDone={async (code) => {
            const then = sheet.then;
            setSheet(null);
            if (then !== 'unlock') {
              try {
                await saveChatSettings(peer.id, then.patch, code);
              } catch {
                /* shown again below if it didn't apply */
              }
            }
            await unlockChat(peer.id, code);
          }}
        />
      )}
      {sheet?.kind === 'mode' && (
        <ChatModeSheet peer={peer} chat={chat} onSave={saveMode} onClearKept={clearKept} onClose={() => setSheet(null)} />
      )}
    </section>
  );
}
