import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CodeResult } from '../../state';

const KEY = 'blink.cal.v1';
const IS_DEMO = import.meta.env.MODE === 'demo';

/** Fixed-date public holidays in Nigeria, so the calendar never looks empty. */
const HOLIDAYS: Record<string, string> = {
  '01-01': "New Year's Day",
  '05-01': "Workers' Day",
  '06-12': 'Democracy Day',
  '10-01': 'Independence Day',
  '12-25': 'Christmas Day',
  '12-26': 'Boxing Day',
};

const pad = (n: number) => String(n).padStart(2, '0');
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

let memoryEvents: Record<string, string[]> = {};

function loadEvents(): Record<string, string[]> {
  if (IS_DEMO) return memoryEvents;
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string[]>;
  } catch {
    return {};
  }
}

function saveEvents(events: Record<string, string[]>) {
  memoryEvents = events;
  if (IS_DEMO) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(events));
  } catch {
    /* no storage */
  }
}

const isCode = (s: string) => /^\d{4,8}$/.test(s.trim());

/**
 * A calendar with events. Searching for your code, or saving it as an event title, opens the real app.
 */
export function CalendarApp({ onCode }: { onCode: (code: string) => Promise<CodeResult> }) {
  const today = new Date();
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState(() => keyOf(today));
  const [events, setEvents] = useState<Record<string, string[]>>(loadEvents);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[] | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) addRef.current?.focus();
  }, [adding]);
  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [month]);

  const holidayOn = (key: string) => HOLIDAYS[key.slice(5)];
  const listFor = (key: string) => [...(holidayOn(key) ? [holidayOn(key)!] : []), ...(events[key] ?? [])];

  const addEvent = async (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    if (isCode(t) && (await onCode(t)) === 'ok') return;
    const next = { ...events, [selected]: [...(events[selected] ?? []), t.slice(0, 80)] };
    setEvents(next);
    saveEvents(next);
    setTitle('');
    setAdding(false);
  };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    if (isCode(q) && (await onCode(q)) === 'ok') return;
    const lower = q.toLowerCase();
    const found: string[] = [];
    for (const [key, list] of Object.entries(events)) for (const t of list) if (t.toLowerCase().includes(lower)) found.push(`${key} · ${t}`);
    for (const [md, name] of Object.entries(HOLIDAYS)) if (name.toLowerCase().includes(lower)) found.push(`${today.getFullYear()}-${md} · ${name}`);
    setResults(found);
  };

  const selDate = new Date(`${selected}T12:00:00`);
  const dayList = listFor(selected);

  return (
    <div className="fake cal">
      <header className="cal-head">
        {searching ? (
          <form className="cal-search" onSubmit={search}>
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setResults(null);
              }}
              placeholder="Search events"
              aria-label="Search events"
              enterKeyHint="search"
            />
            <button type="button" onClick={() => (setSearching(false), setQuery(''), setResults(null))}>
              Cancel
            </button>
          </form>
        ) : (
          <>
            <button type="button" className="cal-nav" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
              ‹
            </button>
            <h1>{monthFmt.format(month)}</h1>
            <button type="button" className="cal-nav" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
              ›
            </button>
            <button type="button" className="cal-icon" onClick={() => setSearching(true)} aria-label="Search">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="m20 20-4.6-4.6" />
              </svg>
            </button>
            <button
              type="button"
              className="cal-today"
              onClick={() => {
                setMonth(new Date(today.getFullYear(), today.getMonth(), 1));
                setSelected(keyOf(today));
              }}
            >
              Today
            </button>
          </>
        )}
      </header>

      {results ? (
        <div className="cal-results">
          {results.length ? results.map((r) => <div key={r} className="cal-event">{r}</div>) : <p className="cal-empty">No results</p>}
        </div>
      ) : (
        <>
          <div className="cal-grid">
            {WEEKDAYS.map((w, i) => (
              <div key={i} className="cal-wd">
                {w}
              </div>
            ))}
            {cells.map((d) => {
              const key = keyOf(d);
              const cls = [
                'cal-day',
                d.getMonth() !== month.getMonth() ? 'other' : '',
                key === keyOf(today) ? 'today' : '',
                key === selected ? 'selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button key={key} type="button" className={cls} onClick={() => setSelected(key)}>
                  <span>{d.getDate()}</span>
                  {listFor(key).length > 0 && <i className="cal-dot" />}
                </button>
              );
            })}
          </div>

          <section className="cal-agenda">
            <div className="cal-agenda-title">{dayFmt.format(selDate)}</div>
            {dayList.length ? (
              dayList.map((t, i) => (
                <div key={i} className={`cal-event${i === 0 && holidayOn(selected) ? ' holiday' : ''}`}>
                  {t}
                </div>
              ))
            ) : (
              <p className="cal-empty">No events</p>
            )}
            {adding && (
              <form className="cal-add" onSubmit={addEvent}>
                <input ref={addRef} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Event title" aria-label="Event title" />
                <button type="submit">Save</button>
                <button type="button" onClick={() => (setAdding(false), setTitle(''))}>
                  Cancel
                </button>
              </form>
            )}
          </section>

          {!adding && (
            <button type="button" className="cal-fab" onClick={() => setAdding(true)} aria-label="New event">
              +
            </button>
          )}
        </>
      )}
    </div>
  );
}
