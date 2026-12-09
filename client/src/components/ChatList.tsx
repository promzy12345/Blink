import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { APP_NAME, normalizeUsername, type ChatSummary, type PublicUser } from '@shared/protocol';
import { coverLine, pairKey } from '../lib/cover';
import { formatListTime } from '../lib/format';
import {
  api,
  enableNotifications,
  goToChat,
  notificationsAvailable,
  shareUsername,
  useApp,
} from '../state';
import { Avatar } from './Avatar';
import {
  IconBack,
  IconBell,
  IconClose,
  IconDoubleCheck,
  IconCheck,
  IconMore,
  IconNewChat,
  IconOnce,
  IconSearch,
  IconShare,
  IconUser,
  Logo,
  Spinner,
} from './Icons';
import { ProfileSheet } from './ProfileSheet';

const VALID_QUERY = /^[a-z0-9._]+$/;

function usePeopleSearch(q: string) {
  const [result, setResult] = useState<{ q: string; users: PublicUser[]; loading: boolean }>({ q: '', users: [], loading: false });
  useEffect(() => {
    if (!q || !VALID_QUERY.test(q)) {
      setResult({ q, users: [], loading: false });
      return;
    }
    setResult((r) => ({ ...r, q, loading: true }));
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const users = await api().searchUsers(q);
        if (!cancelled) setResult({ q, users, loading: false });
      } catch {
        if (!cancelled) setResult({ q, users: [], loading: false });
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [q]);
  return result;
}

function Subtitle({ chat, typing, me }: { chat: ChatSummary; typing: boolean; me: string }): ReactNode {
  if (typing) return <span className="cr-sub typing">typing…</span>;
  const last = chat.last;
  // Cover chats preview the decoy conversation, exactly like an ordinary chat app would.
  if (last?.kind === 'cover') {
    return (
      <span className={`cr-sub${chat.unread > 0 ? ' new' : ''}`}>
        {last.fromMe &&
          (last.status === 'sent' ? (
            <IconCheck className="cr-tick" />
          ) : (
            <IconDoubleCheck className={`cr-tick${last.status === 'read' ? ' read' : ''}`} />
          ))}
        <span className="cr-text">{coverLine(chat.theme, pairKey(me, chat.peer.id), last.seq, last.reply)}</span>
      </span>
    );
  }
  if (chat.unread > 0) {
    return (
      <span className="cr-sub new">
        <IconOnce size={16} className="cr-icon accent" />
        {chat.unread === 1 ? 'New message' : `${chat.unread} new messages`}
      </span>
    );
  }
  if (chat.pendingOut > 0) {
    return (
      <span className="cr-sub">
        {chat.outStatus === 'delivered' ? <IconDoubleCheck className="cr-tick" /> : <IconCheck className="cr-tick" />}
        {chat.outStatus === 'delivered' ? 'Delivered' : 'Sent'}
      </span>
    );
  }
  const ev = chat.lastEvent;
  if (ev?.type === 'opened' && !ev.byMe) {
    return (
      <span className="cr-sub">
        <IconDoubleCheck className="cr-tick read" />
        Opened
      </span>
    );
  }
  if (ev?.type === 'opened' && ev.byMe) return <span className="cr-sub">Viewed · tap to reply</span>;
  if (ev?.type === 'expired') return <span className="cr-sub">Message expired unopened</span>;
  return <span className="cr-sub">Tap to chat</span>;
}

const ChatRow = memo(function ChatRow({
  chat,
  active,
  typing,
  me,
}: {
  chat: ChatSummary;
  active: boolean;
  typing: boolean;
  me: string;
}) {
  const at = chat.last?.kind === 'cover' ? chat.last.at : (chat.lastEvent?.at ?? chat.lastActivityAt);
  return (
    <button type="button" className={`chat-row${active ? ' active' : ''}`} onClick={() => goToChat(chat.peer)}>
      <Avatar name={chat.peer.username} size={49} />
      <span className="cr-main">
        <span className="cr-top">
          <span className="cr-name">{chat.peer.username}</span>
          <span className={`cr-time${chat.unread > 0 ? ' unread' : ''}`}>{formatListTime(at)}</span>
        </span>
        <span className="cr-bottom">
          <Subtitle chat={chat} typing={typing} me={me} />
          {chat.unread > 0 && <span className="badge">{chat.unread}</span>}
        </span>
      </span>
    </button>
  );
});

function PersonRow({ user, onPick }: { user: PublicUser; onPick: (u: PublicUser) => void }) {
  return (
    <button type="button" className="chat-row" onClick={() => onPick(user)}>
      <Avatar name={user.username} size={49} />
      <span className="cr-main">
        <span className="cr-top">
          <span className="cr-name">{user.username}</span>
        </span>
        <span className="cr-bottom">
          <span className="cr-sub">@{user.username} · tap to message</span>
        </span>
      </span>
    </button>
  );
}

export function ChatList() {
  const me = useApp((s) => s.session!.user);
  const chats = useApp((s) => s.chats);
  const loaded = useApp((s) => s.chatsLoaded);
  const active = useApp((s) => s.active);
  const conn = useApp((s) => s.conn);
  const typing = useApp((s) => s.typing);
  const demo = useApp((s) => s.demo);

  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(false);
  const [profile, setProfile] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const q = normalizeUsername(query);
  const people = usePeopleSearch(q);
  const chatMatches = q ? chats.filter((c) => c.peer.username.includes(q)) : chats;
  const known = new Set(chats.map((c) => c.peer.id));
  const newPeople = people.q === q ? people.users.filter((u) => !known.has(u.id)) : [];

  const startSearch = () => {
    setSearching(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  const stopSearch = () => {
    setSearching(false);
    setQuery('');
    inputRef.current?.blur();
  };
  const pick = (u: PublicUser) => {
    stopSearch();
    goToChat(u);
  };

  return (
    <div className="chatlist">
      <div className={`list-head${searching ? ' searching' : ''}`}>
        <div className="appbar">
          <div className="appbar-title">
            {APP_NAME}
            {demo && <span className="demo-chip">DEMO</span>}
          </div>
          <button type="button" className="icon-btn only-mobile" onClick={startSearch} aria-label="Search">
            <IconSearch />
          </button>
          <button type="button" className="icon-btn only-desktop" onClick={startSearch} aria-label="New chat">
            <IconNewChat />
          </button>
          <button type="button" className="icon-btn" onClick={() => setMenu((m) => !m)} aria-label="Menu" aria-expanded={menu}>
            <IconMore />
          </button>
        </div>
        <div className="searchbar">
          <div className="searchbar-field">
            <button
              type="button"
              className="icon-btn sb-icon"
              onClick={searching || query ? stopSearch : startSearch}
              aria-label={searching || query ? 'Close search' : 'Search'}
            >
              {searching || query ? <IconBack size={22} /> : <IconSearch size={20} />}
            </button>
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearching(true)}
              onKeyDown={(e) => e.key === 'Escape' && stopSearch()}
              placeholder="Search a username…"
              aria-label="Search by username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
            />
            {query && (
              <button type="button" className="icon-btn" onClick={() => setQuery('')} aria-label="Clear search">
                <IconClose size={20} />
              </button>
            )}
          </div>
        </div>
      </div>

      {menu && (
        <>
          <div className="menu-scrim" onClick={() => setMenu(false)} />
          <div className="menu" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                setProfile(true);
              }}
            >
              <IconUser size={20} /> Profile
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                void shareUsername(me.username);
              }}
            >
              <IconShare size={20} /> Share my username
            </button>
            {notificationsAvailable() && Notification.permission !== 'granted' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  void enableNotifications();
                }}
              >
                <IconBell size={20} /> Turn on notifications
              </button>
            )}
          </div>
        </>
      )}

      {conn !== 'online' && !demo && (
        <div className="banner conn">
          <Spinner size={14} />
          {conn === 'offline' ? 'Waiting for network…' : 'Connecting…'}
        </div>
      )}
      {demo && !q && (
        <div className="banner demo">
          Demo mode: the contacts here are simulated. Run the server to chat with real people.
        </div>
      )}

      <div className="list">
        {q ? (
          <>
            {chatMatches.length > 0 && <div className="section-title">Chats</div>}
            {chatMatches.map((c) => (
              <ChatRow key={c.id} chat={c} active={active?.id === c.peer.id} typing={!!typing[c.peer.id]} me={me.id} />
            ))}
            {newPeople.length > 0 && <div className="section-title">People</div>}
            {newPeople.map((u) => (
              <PersonRow key={u.id} user={u} onPick={pick} />
            ))}
            {people.loading && newPeople.length === 0 && (
              <div className="list-note">
                <Spinner size={16} /> Searching…
              </div>
            )}
            {!people.loading && chatMatches.length === 0 && newPeople.length === 0 && (
              <div className="list-note">
                {VALID_QUERY.test(q) ? (
                  <>No one found for “{q}”. Check the spelling, usernames are exact.</>
                ) : (
                  <>Usernames only use letters, numbers, dots and underscores.</>
                )}
              </div>
            )}
          </>
        ) : !loaded ? (
          <div className="list-note">
            <Spinner size={16} /> Loading chats…
          </div>
        ) : chats.length === 0 ? (
          <div className="list-empty">
            <Logo size={64} />
            <h3>No chats yet</h3>
            <p>Find someone by their username and say hi. Every message disappears after it's read.</p>
            <button type="button" className="btn primary inline" onClick={startSearch}>
              <IconSearch size={18} /> Find people
            </button>
            <p className="my-handle">
              Your username is <b>@{me.username}</b>
              <button type="button" className="text-btn" onClick={() => void shareUsername(me.username)}>
                Share
              </button>
            </p>
          </div>
        ) : (
          chats.map((c) => <ChatRow key={c.id} chat={c} active={active?.id === c.peer.id} typing={!!typing[c.peer.id]} me={me.id} />)
        )}
      </div>

      {!searching && (
        <button type="button" className="fab only-mobile" onClick={startSearch} aria-label="New chat">
          <IconNewChat size={24} />
        </button>
      )}

      {profile && <ProfileSheet onClose={() => setProfile(false)} />}
    </div>
  );
}
