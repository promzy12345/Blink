import { Fragment, memo, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { CoverTheme } from '@shared/protocol';
import { coverLine } from '../lib/cover';
import { formatTime, readingTimeMs } from '../lib/format';
import { buildParticles, type ParticleModel } from '../lib/particles';
import { burn, openMessage, removeItem, retrySend, type CoverItem, type InItem, type OutItem } from '../state';
import { IconAlert, IconCheck, IconClock, IconDoubleCheck, IconOnce, Spinner } from './Icons';

/** How long the sender sees "Opened" before their copy vanishes too. */
const OPENED_LINGER_MS = 1600;
const COLLAPSE_MS = 320;

function Tail({ side }: { side: 'in' | 'out' }) {
  return (
    <svg className={`tail ${side}`} viewBox="0 0 8 13" width="8" height="13" aria-hidden="true">
      <path d={side === 'in' ? 'M8 0H2.6C.8 0 .1 1.5 1.2 2.9L8 12.2Z' : 'M0 0h5.4c1.8 0 2.5 1.5 1.4 2.9L0 12.2Z'} />
    </svg>
  );
}

function usePageHidden() {
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return hidden;
}

/** Once the letters have drifted away, fold the empty row shut, then drop the item. */
function useVanish(rowRef: RefObject<HTMLDivElement | null>, active: boolean, textMs: number, onGone: () => void) {
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (!active) return;
    const fold = window.setTimeout(() => {
      const el = rowRef.current;
      if (!el) return;
      el.style.height = `${el.offsetHeight}px`;
      el.style.overflow = 'hidden';
      void el.offsetHeight;
      el.style.transition = `height ${COLLAPSE_MS}ms ease, margin ${COLLAPSE_MS}ms ease`;
      el.style.height = '0px';
      el.style.marginTop = '0px';
    }, textMs);
    const done = window.setTimeout(() => gone.current(), textMs + COLLAPSE_MS + 20);
    return () => {
      window.clearTimeout(fold);
      window.clearTimeout(done);
    };
  }, [active, textMs, rowRef]);
}

const Particles = memo(function Particles({ model, burning }: { model: ParticleModel; burning: boolean }) {
  return (
    <span className={`text${burning ? ' vanishing' : ''}${model.jumbo ? ' jumbo' : ''}`}>
      {model.tokens.map((t, i) => {
        if (t.kind === 'ws') return <Fragment key={i}>{t.text}</Fragment>;
        if (t.kind === 'word')
          return (
            <span key={i} className="w p" style={t.style}>
              {t.text}
            </span>
          );
        return (
          <span key={i} className={t.long ? 'w long' : 'w'}>
            {t.parts.map((p, j) => (
              <span key={j} className="p" style={p.style}>
                {p.ch}
              </span>
            ))}
          </span>
        );
      })}
    </span>
  );
});

function TimerRing({ ms, paused, onDone }: { ms: number; paused: boolean; onDone: () => void }) {
  return (
    <svg className={`ring${paused ? ' paused' : ''}`} viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle className="ring-track" cx="8" cy="8" r="6" />
      <circle
        className="ring-prog"
        cx="8"
        cy="8"
        r="6"
        style={{ animationDuration: `${ms}ms` }}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) onDone();
        }}
      />
    </svg>
  );
}

// ---------- incoming ----------

export const InBubble = memo(function InBubble({ item, peerId, first }: { item: InItem; peerId: string; first: boolean }) {
  if (item.phase === 'sealed' || item.phase === 'opening') return <SealedBubble item={item} peerId={peerId} first={first} />;
  return <OpenBubble item={item} peerId={peerId} first={first} />;
});

function SealedBubble({ item, peerId, first }: { item: InItem; peerId: string; first: boolean }) {
  const opening = item.phase === 'opening';
  return (
    <div className={`row in${first ? ' first' : ''}`}>
      <button
        type="button"
        className="bubble in sealed"
        onClick={() => void openMessage(peerId, item.id)}
        disabled={opening}
        aria-label="New message. Tap to view it once."
      >
        {first && <Tail side="in" />}
        <span className="sheen" aria-hidden="true" />
        <span className="once">{opening ? <Spinner size={18} /> : <IconOnce size={24} />}</span>
        <span className="sealed-label">
          <b>Message</b>
          <small>{opening ? 'Opening…' : 'Tap to view'}</small>
        </span>
        <span className="meta">
          <time>{formatTime(item.createdAt)}</time>
        </span>
      </button>
    </div>
  );
}

function OpenBubble({ item, peerId, first }: { item: InItem; peerId: string; first: boolean }) {
  const body = item.body ?? '';
  const burning = item.phase === 'burning';
  const [held, setHeld] = useState(false);
  const hidden = usePageHidden();
  const ms = useMemo(() => readingTimeMs(body), [body]);
  const model = useMemo(() => buildParticles(body), [body]);
  const rowRef = useRef<HTMLDivElement>(null);
  useVanish(rowRef, burning, model.totalMs, () => removeItem(peerId, item.key));
  const release = () => setHeld(false);

  return (
    <div ref={rowRef} className={`row in${first ? ' first' : ''}`}>
      <div
        className={`bubble in open${burning ? ' burning' : ''}${held ? ' held' : ''}`}
        style={{ '--bg-delay': `${Math.round(model.totalMs * 0.45)}ms` } as CSSProperties}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' || e.button === 0) setHeld(true);
        }}
        onPointerUp={release}
        onPointerLeave={release}
        onPointerCancel={release}
        onContextMenu={(e) => e.preventDefault()}
        title="Press and hold to pause"
      >
        {first && <Tail side="in" />}
        <Particles model={model} burning={burning} />
        <span className="meta-space in" aria-hidden="true" />
        <span className="meta">
          {!burning && <TimerRing ms={ms} paused={held || hidden} onDone={() => burn(peerId, item.key)} />}
          <time>{held ? 'paused' : formatTime(item.createdAt)}</time>
        </span>
      </div>
    </div>
  );
}

// ---------- outgoing ----------

function Ticks({ phase }: { phase: OutItem['phase'] }) {
  switch (phase) {
    case 'sending':
      return <IconClock className="tick" />;
    case 'sent':
      return <IconCheck className="tick" />;
    case 'delivered':
      return <IconDoubleCheck className="tick" />;
    case 'opened':
    case 'burning':
      return <IconDoubleCheck className="tick read" />;
    case 'failed':
      return <IconAlert size={15} className="tick failed" />;
  }
}

export const OutBubble = memo(function OutBubble({ item, peerId, first }: { item: OutItem; peerId: string; first: boolean }) {
  const burning = item.phase === 'burning';
  const failed = item.phase === 'failed';
  const opened = item.phase === 'opened' || burning;
  const model = useMemo(() => buildParticles(item.body), [item.body]);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (item.phase !== 'opened') return;
    const t = window.setTimeout(() => burn(peerId, item.key), OPENED_LINGER_MS);
    return () => window.clearTimeout(t);
  }, [item.phase, peerId, item.key]);
  useVanish(rowRef, burning, model.totalMs, () => removeItem(peerId, item.key));

  return (
    <div ref={rowRef} className={`row out${first ? ' first' : ''}`}>
      <div
        className={`bubble out${burning ? ' burning' : ''}${failed ? ' failed' : ''}`}
        style={{ '--bg-delay': `${Math.round(model.totalMs * 0.45)}ms` } as CSSProperties}
        onClick={failed ? () => retrySend(peerId, item.clientId) : undefined}
        role={failed ? 'button' : undefined}
      >
        {first && <Tail side="out" />}
        <Particles model={model} burning={burning} />
        <span className={`meta-space out${opened ? ' wide' : ''}`} aria-hidden="true" />
        <span className="meta">
          {opened && <span className="opened-tag">Opened</span>}
          <time>{formatTime(item.createdAt)}</time>
          <Ticks phase={item.phase} />
        </span>
      </div>
      {failed && <div className="row-note">{item.error ?? 'Not sent'} · Tap to retry</div>}
    </div>
  );
});

// ---------- cover chats ----------

function CoverTicks({ status }: { status: CoverItem['status'] }) {
  switch (status) {
    case 'sending':
      return <IconClock className="tick" />;
    case 'sent':
      return <IconCheck className="tick" />;
    case 'delivered':
      return <IconDoubleCheck className="tick" />;
    case 'read':
      return <IconDoubleCheck className="tick read" />;
    case 'failed':
      return <IconAlert size={15} className="tick failed" />;
  }
}

/**
 * A kept message in a cover chat. Without the code it shows a decoy line that fits the chosen theme;
 * once the chat is unlocked the real text fades in.
 */
export const CoverBubble = memo(function CoverBubble({
  item,
  peerId,
  first,
  theme,
  pair,
}: {
  item: CoverItem;
  peerId: string;
  first: boolean;
  theme: CoverTheme;
  pair: string;
}) {
  const real = item.body !== undefined;
  const text = real ? item.body! : coverLine(theme, pair, item.seq, item.reply);
  const failed = item.status === 'failed';
  const side = item.mine ? 'out' : 'in';
  // Fade the real text in only when it replaces the decoy, never for something you just typed.
  const [wasCovered, setWasCovered] = useState(!real);
  if (!real && !wasCovered) setWasCovered(true);
  const reveal = real && wasCovered;
  return (
    <div className={`row ${side}${first ? ' first' : ''}`}>
      <div
        className={`bubble ${side} kept${failed ? ' failed' : ''}`}
        onClick={failed ? () => retrySend(peerId, item.key) : undefined}
        role={failed ? 'button' : undefined}
      >
        {first && <Tail side={side} />}
        <span key={real ? 'real' : 'cover'} className={`text${real ? ' real' : ''}${reveal ? ' revealing' : ''}`}>
          {text}
        </span>
        <span className={`meta-space ${item.mine ? 'out' : 'plain'}`} aria-hidden="true" />
        <span className="meta">
          <time>{formatTime(item.createdAt)}</time>
          {item.mine && <CoverTicks status={item.status} />}
        </span>
      </div>
      {failed && <div className="row-note">{item.error ?? 'Not sent'} · Tap to retry</div>}
    </div>
  );
});
