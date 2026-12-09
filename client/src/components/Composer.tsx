import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MESSAGE_MAX, type PublicUser } from '@shared/protocol';
import { sendMessage, sendTyping } from '../state';
import { IconSend } from './Icons';

const TYPING_PING_MS = 2500;
const TYPING_IDLE_MS = 3000;

export function Composer({ peer, onSend }: { peer: PublicUser; onSend: () => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const typing = useRef({ active: false, lastPing: 0, idle: 0 });
  // On phones Enter adds a new line (like WhatsApp); on computers Enter sends.
  const touch = useMemo(() => window.matchMedia?.('(pointer: coarse)').matches ?? false, []);

  const stopTyping = () => {
    window.clearTimeout(typing.current.idle);
    if (typing.current.active) sendTyping(peer.id, false);
    typing.current.active = false;
  };

  useEffect(() => stopTyping, [peer.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const autosize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  };

  const pingTyping = () => {
    const now = Date.now();
    if (!typing.current.active || now - typing.current.lastPing > TYPING_PING_MS) {
      sendTyping(peer.id, true);
      typing.current.active = true;
      typing.current.lastPing = now;
    }
    window.clearTimeout(typing.current.idle);
    typing.current.idle = window.setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body) return;
    onSend();
    void sendMessage(peer, body);
    setText('');
    stopTyping();
    requestAnimationFrame(() => {
      autosize();
      ref.current?.focus();
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const left = MESSAGE_MAX - text.length;

  return (
    <form className="composer" onSubmit={submit}>
      <div className="composer-box">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder="Message"
          aria-label={`Message ${peer.username}`}
          maxLength={MESSAGE_MAX}
          onChange={(e) => {
            setText(e.target.value);
            autosize();
            if (e.target.value.trim()) pingTyping();
            else stopTyping();
          }}
          onKeyDown={onKeyDown}
          onBlur={stopTyping}
        />
        {left < 200 && <span className={`char-left${left < 20 ? ' low' : ''}`}>{left}</span>}
      </div>
      <button
        type="submit"
        className="send-btn"
        disabled={!text.trim()}
        aria-label="Send"
        onMouseDown={(e) => e.preventDefault()}
      >
        <IconSend size={22} />
      </button>
    </form>
  );
}
