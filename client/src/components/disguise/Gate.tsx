import { openFromGate, useApp } from '../../state';
import { Calculator } from './Calculator';
import { CalendarApp } from './CalendarApp';
import { Weather } from './Weather';

/** The fake app shown in front of Blink while the disguise is on. The secret code gets you in. */
export function Gate() {
  const kind = useApp((s) => s.disguise.kind);
  if (kind === 'calculator') return <Calculator onCode={openFromGate} />;
  if (kind === 'weather') return <Weather onCode={openFromGate} />;
  if (kind === 'calendar') return <CalendarApp onCode={openFromGate} />;
  return null;
}
