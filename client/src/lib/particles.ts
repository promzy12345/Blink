import type { CSSProperties } from 'react';

/**
 * Splits a message into "particles" (letters, or whole words for long texts) so each one can drift
 * away on its own when the message vanishes. Words stay unbreakable so wrapping matches normal text.
 */

export interface Particle {
  ch: string;
  style: CSSProperties;
}

export type Token =
  | { kind: 'ws'; text: string }
  /** A word whose letters vanish one by one. */
  | { kind: 'letters'; long: boolean; parts: Particle[] }
  /** A word that vanishes as one piece (used for very long messages). */
  | { kind: 'word'; text: string; style: CSSProperties };

export interface ParticleModel {
  tokens: Token[];
  /** When the last particle has finished. */
  totalMs: number;
  jumbo: boolean;
}

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function graphemes(s: string): string[] {
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;
const HAS_PICTO = /\p{Extended_Pictographic}/u;

/** 1–3 emoji and nothing else are shown large, like most messengers do. */
export function isJumboEmoji(text: string) {
  if (!EMOJI_ONLY.test(text) || !HAS_PICTO.test(text)) return false;
  return graphemes(text.replace(/\s+/g, '')).length <= 3;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const MAX_DURATION = 950;
const JITTER = 140;
const LETTER_LIMIT = 350;
const LONG_WORD = 18;

export function buildParticles(text: string): ParticleModel {
  const pieces = text.split(/(\s+)/).filter((p) => p.length > 0);
  const words = pieces.map((p) => (/^\s+$/.test(p) ? { ws: true as const, text: p } : { ws: false as const, chars: graphemes(p) }));
  const letterCount = words.reduce((n, w) => n + (w.ws ? 0 : w.chars.length), 0);
  const byWord = letterCount > LETTER_LIMIT;
  const units = byWord ? words.filter((w) => !w.ws).length : letterCount;
  // The vanishing sweeps left to right; longer messages get a slightly longer sweep.
  const spread = clamp(units * (byWord ? 30 : 16), 220, 900);

  let i = 0;
  const nextStyle = (): CSSProperties => {
    const progress = units > 1 ? i++ / (units - 1) : 0;
    return {
      '--d': `${Math.round(progress * spread + rnd(0, JITTER))}ms`,
      '--t': `${Math.round(rnd(650, MAX_DURATION))}ms`,
      '--x': `${rnd(-16, 16).toFixed(1)}px`,
      '--y': `${rnd(-36, -12).toFixed(1)}px`,
      '--r': `${Math.round(rnd(-45, 45))}deg`,
    } as CSSProperties;
  };

  const tokens: Token[] = words.map((w) => {
    if (w.ws) return { kind: 'ws', text: w.text };
    if (byWord) return { kind: 'word', text: w.chars.join(''), style: nextStyle() };
    return { kind: 'letters', long: w.chars.length > LONG_WORD, parts: w.chars.map((ch) => ({ ch, style: nextStyle() })) };
  });

  return { tokens, totalMs: spread + JITTER + MAX_DURATION, jumbo: isJumboEmoji(text) };
}
