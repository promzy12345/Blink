import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CodeResult } from '../../state';

type Sky = 'sun' | 'part' | 'cloud' | 'haze' | 'rain' | 'storm' | 'moon';

const LABEL: Record<Sky, string> = {
  sun: 'Sunny',
  part: 'Partly cloudy',
  cloud: 'Cloudy',
  haze: 'Hazy',
  rain: 'Rain showers',
  storm: 'Thunderstorms',
  moon: 'Clear',
};

function seeded(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

interface Day {
  date: Date;
  hi: number;
  lo: number;
  sky: Sky;
}

/** A believable tropical forecast that changes day to day (dry season Nov–Mar, rainy Apr–Oct). */
function forecast(city: string, now: Date) {
  const days: Day[] = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const r = seeded(`${city.toLowerCase()}:${date.toDateString()}`);
    const rainy = date.getMonth() >= 3 && date.getMonth() <= 9;
    const skies: Sky[] = rainy ? ['storm', 'rain', 'cloud', 'part'] : ['sun', 'part', 'haze', 'sun', 'part'];
    const hi = Math.round((rainy ? 28 : 31) + r() * 3);
    days.push({ date, hi, lo: Math.round(hi - 6 - r() * 3), sky: skies[Math.floor(r() * skies.length)]! });
  }
  const today = days[0]!;
  const tempAt = (hour: number) => {
    const t = Math.max(0, Math.sin(((hour - 8) / 14) * Math.PI));
    return Math.round(today.lo + (today.hi - today.lo) * t);
  };
  const skyAt = (hour: number): Sky => (hour >= 19 || hour < 6 ? (today.sky === 'storm' ? 'rain' : 'moon') : today.sky);
  const hours = Array.from({ length: 8 }, (_, i) => {
    const hour = (now.getHours() + i) % 24;
    return { label: i === 0 ? 'Now' : `${hour % 12 || 12}${hour < 12 ? 'AM' : 'PM'}`, temp: tempAt(hour), sky: skyAt(hour) };
  });
  const r = seeded(`${city}:${today.date.toDateString()}:extra`);
  return {
    days,
    hours,
    temp: tempAt(now.getHours()),
    sky: skyAt(now.getHours()),
    humidity: Math.round(62 + r() * 25),
    wind: Math.round(6 + r() * 14),
    uv: now.getHours() >= 10 && now.getHours() <= 15 ? Math.round(6 + r() * 5) : Math.round(r() * 3),
  };
}

export function SkyIcon({ sky, size = 28 }: { sky: Sky; size?: number }) {
  const sun = <circle cx="12" cy="10" r="4.6" fill="#ffd54a" />;
  const cloud = (fill: string, y = 0) => (
    <path d={`M7 ${19 + y}h10a3.6 3.6 0 0 0 .4-7.2A5 5 0 0 0 7.6 ${12.6 + y}A3.3 3.3 0 0 0 7 ${19 + y}Z`} fill={fill} />
  );
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {sky === 'sun' && (
        <>
          {sun}
          <g stroke="#ffd54a" strokeWidth="1.6" strokeLinecap="round">
            <path d="M12 2.2v1.6M12 16.2v1.6M4.2 10h1.6M18.2 10h1.6M6.5 4.5l1.1 1.1M16.4 14.4l1.1 1.1M6.5 15.5l1.1-1.1M16.4 5.6l1.1-1.1" />
          </g>
        </>
      )}
      {sky === 'part' && (
        <>
          <circle cx="15" cy="8" r="4" fill="#ffd54a" />
          {cloud('#fff', 1)}
        </>
      )}
      {sky === 'cloud' && (
        <>
          {cloud('#d7e3f0', -3)}
          {cloud('#fff', 1)}
        </>
      )}
      {sky === 'haze' && (
        <>
          <circle cx="12" cy="9" r="4.4" fill="#ffd54a" opacity=".85" />
          <g stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity=".9">
            <path d="M4 15.5h16M6 18.5h12M8 21.5h8" />
          </g>
        </>
      )}
      {(sky === 'rain' || sky === 'storm') && (
        <>
          {cloud('#fff', -3)}
          {sky === 'rain' ? (
            <g stroke="#8fd0ff" strokeWidth="1.6" strokeLinecap="round">
              <path d="M8.5 19.5l-1 2.5M12.5 19.5l-1 2.5M16.5 19.5l-1 2.5" />
            </g>
          ) : (
            <path d="M12.6 17.5 10 21.4h2.6l-1.4 2.6 4-4.6h-2.6l1.4-1.9Z" fill="#ffd54a" />
          )}
        </>
      )}
      {sky === 'moon' && <path d="M15.5 4.5a7.5 7.5 0 1 0 4 13.6A8.5 8.5 0 0 1 15.5 4.5Z" fill="#f4f1e3" />}
    </svg>
  );
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const titleCase = (s: string) => s.toLowerCase().replace(/\b\p{L}/gu, (ch) => ch.toUpperCase());

/** A weather app. Searching for your code (instead of a city) opens the real app. */
export function Weather({ onCode }: { onCode: (code: string) => Promise<CodeResult> }) {
  const [city, setCity] = useState('Lagos');
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [now, setNow] = useState(() => new Date());
  const inputRef = useRef<HTMLInputElement>(null);
  const data = useMemo(() => forecast(city, now), [city, now]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 5 * 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (searching) inputRef.current?.focus();
  }, [searching]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    if (/^\d{4,8}$/.test(q)) {
      const result = await onCode(q);
      if (result === 'ok') return;
      setNote('No results');
      return;
    }
    setCity(titleCase(q).slice(0, 30));
    setQuery('');
    setNote('');
    setSearching(false);
  };

  const allLo = Math.min(...data.days.map((d) => d.lo));
  const allHi = Math.max(...data.days.map((d) => d.hi));
  const night = data.sky === 'moon';

  return (
    <div className={`fake wx${night ? ' night' : ''}`}>
      {searching ? (
        <form className="wx-search" onSubmit={submit}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setNote('');
            }}
            placeholder="Search for a city"
            aria-label="Search for a city"
            enterKeyHint="search"
            autoCorrect="off"
          />
          <button type="button" onClick={() => (setSearching(false), setQuery(''), setNote(''))}>
            Cancel
          </button>
          {note && <div className="wx-note">{note}</div>}
        </form>
      ) : (
        <div className="wx-top">
          <button type="button" className="wx-icon-btn" onClick={() => setSearching(true)} aria-label="Search for a city">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m20 20-4.6-4.6" />
            </svg>
          </button>
        </div>
      )}

      <div className="wx-now">
        <button type="button" className="wx-city" onClick={() => setSearching(true)}>
          {city}
        </button>
        <div className="wx-temp">{data.temp}°</div>
        <div className="wx-cond">{LABEL[data.sky]}</div>
        <div className="wx-hilo">
          H:{data.days[0]!.hi}° L:{data.days[0]!.lo}°
        </div>
      </div>

      <section className="wx-card">
        <div className="wx-card-title">Hourly forecast</div>
        <div className="wx-hours">
          {data.hours.map((h) => (
            <div key={h.label} className="wx-hour">
              <span>{h.label}</span>
              <SkyIcon sky={h.sky} size={26} />
              <b>{h.temp}°</b>
            </div>
          ))}
        </div>
      </section>

      <section className="wx-card">
        <div className="wx-card-title">7-day forecast</div>
        {data.days.map((d, i) => (
          <div key={i} className="wx-day">
            <span className="wx-day-name">{i === 0 ? 'Today' : weekday.format(d.date)}</span>
            <SkyIcon sky={d.sky} size={24} />
            <span className="wx-lo">{d.lo}°</span>
            <span className="wx-bar">
              <i
                style={{
                  left: `${((d.lo - allLo) / Math.max(1, allHi - allLo)) * 100}%`,
                  right: `${100 - ((d.hi - allLo) / Math.max(1, allHi - allLo)) * 100}%`,
                }}
              />
            </span>
            <span className="wx-hi">{d.hi}°</span>
          </div>
        ))}
      </section>

      <section className="wx-tiles">
        <div className="wx-tile">
          <span>Humidity</span>
          <b>{data.humidity}%</b>
        </div>
        <div className="wx-tile">
          <span>Wind</span>
          <b>{data.wind} km/h</b>
        </div>
        <div className="wx-tile">
          <span>UV index</span>
          <b>{data.uv}</b>
        </div>
        <div className="wx-tile">
          <span>Feels like</span>
          <b>{data.temp + (data.humidity > 75 ? 3 : 1)}°</b>
        </div>
      </section>
    </div>
  );
}
