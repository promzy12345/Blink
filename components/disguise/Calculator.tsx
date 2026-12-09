import { useEffect, useState } from 'react';
import type { CodeResult } from '../../state';

type Op = '+' | '−' | '×' | '÷';

interface Calc {
  display: string;
  acc: number | null;
  op: Op | null;
  /** The next digit starts a new number. */
  fresh: boolean;
  /** Digits typed since the last operator or clear: how the secret code is recognised. */
  typed: string;
}

const START: Calc = { display: '0', acc: null, op: null, fresh: true, typed: '' };

function apply(a: number, op: Op, b: number): number {
  switch (op) {
    case '+':
      return a + b;
    case '−':
      return a - b;
    case '×':
      return a * b;
    case '÷':
      return b === 0 ? NaN : a / b;
  }
}

function show(n: number): string {
  if (!Number.isFinite(n)) return 'Error';
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e12 || abs < 1e-9)) return n.toExponential(6).replace(/\.?0+e/, 'e');
  return String(Number(n.toPrecision(12)));
}

/** Adds thousands separators to the whole-number part only. */
function pretty(s: string): string {
  if (s === 'Error' || s.includes('e')) return s;
  const [int = '', frac] = s.split('.');
  const sign = int.startsWith('-') ? '-' : '';
  const digits = sign ? int.slice(1) : int;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (frac !== undefined ? `.${frac}` : '');
}

const num = (s: string) => (s === 'Error' ? 0 : Number(s));

/**
 * A working calculator. Typing the secret code and pressing = opens the real app;
 * anything else behaves exactly like a calculator.
 */
export function Calculator({ onCode }: { onCode: (code: string) => Promise<CodeResult> }) {
  const [c, setC] = useState<Calc>(START);
  const [pressedOp, setPressedOp] = useState<Op | null>(null);

  const digit = (d: string) =>
    setC((s) => {
      if (s.fresh) return { ...s, display: d === '.' ? '0.' : d, fresh: false, typed: d === '.' ? '' : d };
      if (d === '.' && s.display.includes('.')) return s;
      if (s.display.replace(/[-.]/g, '').length >= 12) return s;
      const display = s.display === '0' && d !== '.' ? d : s.display + d;
      return { ...s, display, typed: d === '.' ? '' : s.typed + d };
    });

  const operator = (op: Op) => {
    setPressedOp(op);
    setC((s) => {
      if (s.acc !== null && s.op && !s.fresh) {
        const result = apply(s.acc, s.op, num(s.display));
        return { display: show(result), acc: result, op, fresh: true, typed: '' };
      }
      return { ...s, acc: num(s.display), op, fresh: true, typed: '' };
    });
  };

  const equals = () => {
    setPressedOp(null);
    if (c.op && c.acc !== null) {
      const result = apply(c.acc, c.op, num(c.display));
      setC({ display: show(result), acc: null, op: null, fresh: true, typed: '' });
      return;
    }
    // Just a number and "=": that's how the code is entered.
    const code = c.typed;
    setC((s) => ({ ...s, fresh: true, typed: '' }));
    if (/^\d{4,8}$/.test(code)) void onCode(code);
  };

  const clear = () => {
    setPressedOp(null);
    setC(START);
  };

  const negate = () =>
    setC((s) => (s.display === '0' || s.display === 'Error' ? s : { ...s, display: s.display.startsWith('-') ? s.display.slice(1) : `-${s.display}`, typed: '' }));

  const percent = () => setC((s) => ({ ...s, display: show(num(s.display) / 100), fresh: true, typed: '' }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[\d.]$/.test(e.key)) digit(e.key);
      else if (e.key === '+') operator('+');
      else if (e.key === '-') operator('−');
      else if (e.key === '*' || e.key === 'x') operator('×');
      else if (e.key === '/') {
        e.preventDefault();
        operator('÷');
      } else if (e.key === 'Enter' || e.key === '=') equals();
      else if (e.key === 'Escape') clear();
      else if (e.key === 'Backspace') setC((s) => (s.fresh ? s : { ...s, display: s.display.length > 1 ? s.display.slice(0, -1) : '0', typed: s.typed.slice(0, -1) }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const text = pretty(c.display);
  const size = text.length > 13 ? 34 : text.length > 10 ? 44 : text.length > 7 ? 58 : 76;
  const key = (label: string, cls: string, onClick: () => void, aria?: string) => (
    <button type="button" className={`ck ${cls}`} onClick={onClick} aria-label={aria ?? label}>
      {label}
    </button>
  );
  const opKey = (op: Op, aria: string) => key(op, `op${pressedOp === op && c.fresh ? ' active' : ''}`, () => operator(op), aria);

  return (
    <div className="fake calc">
      <div className="calc-display" aria-live="polite">
        <span style={{ fontSize: size }}>{text}</span>
      </div>
      <div className="calc-keys">
        {key('AC', 'fn', clear, 'All clear')}
        {key('±', 'fn', negate, 'Plus minus')}
        {key('%', 'fn', percent, 'Percent')}
        {opKey('÷', 'Divide')}
        {key('7', '', () => digit('7'))}
        {key('8', '', () => digit('8'))}
        {key('9', '', () => digit('9'))}
        {opKey('×', 'Multiply')}
        {key('4', '', () => digit('4'))}
        {key('5', '', () => digit('5'))}
        {key('6', '', () => digit('6'))}
        {opKey('−', 'Minus')}
        {key('1', '', () => digit('1'))}
        {key('2', '', () => digit('2'))}
        {key('3', '', () => digit('3'))}
        {opKey('+', 'Plus')}
        {key('0', 'zero', () => digit('0'))}
        {key('.', '', () => digit('.'), 'Decimal point')}
        {key('=', 'op', equals, 'Equals')}
      </div>
    </div>
  );
}
