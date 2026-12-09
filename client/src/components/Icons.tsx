import type { ReactNode, SVGProps } from 'react';

type IconProps = { size?: number; className?: string } & Omit<SVGProps<SVGSVGElement>, 'width' | 'height'>;

function stroke(children: ReactNode, { size = 24, className, ...rest }: IconProps, strokeWidth = 2) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconSearch = (p: IconProps) =>
  stroke(
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.6-4.6" />
    </>,
    p,
  );

export const IconBack = (p: IconProps) => stroke(<path d="M20 12H5m6-7-7 7 7 7" />, p);

export const IconClose = (p: IconProps) => stroke(<path d="M6 6l12 12M18 6 6 18" />, p);

export const IconMore = ({ size = 24, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <circle cx="12" cy="5" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="12" cy="19" r="2" />
  </svg>
);

export const IconSend = ({ size = 24, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M3.6 20.2 21.2 12 3.6 3.8l-.1 6.3L15.4 12 3.5 13.9z" />
  </svg>
);

export const IconNewChat = (p: IconProps) =>
  stroke(
    <>
      <path d="M20.5 11.6a8.4 8.4 0 0 1-12.4 7.3L3.5 20.5l1.6-4.5a8.4 8.4 0 1 1 15.4-4.4Z" />
      <path d="M12 8v7.2M8.4 11.6h7.2" />
    </>,
    p,
    1.9,
  );

/** The view-once mark: a broken ring around a 1. */
export const IconOnce = (p: IconProps) =>
  stroke(
    <>
      <path d="M12 3a9 9 0 0 1 9 9" />
      <path d="M21 12a9 9 0 0 1-9 9" strokeDasharray="2.6 2.6" />
      <path d="M12 21a9 9 0 0 1-9-9" strokeDasharray="2.6 2.6" />
      <path d="M3 12a9 9 0 0 1 9-9" />
      <path d="M10.4 9.3 12.6 7.9v8.3" />
    </>,
    p,
    1.8,
  );

export const IconLock = (p: IconProps) =>
  stroke(
    <>
      <rect x="5" y="11" width="14" height="9.5" rx="2" />
      <path d="M8 11V7.8a4 4 0 0 1 8 0V11" />
    </>,
    p,
  );

export const IconKey = (p: IconProps) =>
  stroke(
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="m10.8 12.2 8.7-8.7M16.5 6.5l2.5 2.5M14 9l2 2" />
    </>,
    p,
  );

export const IconCopy = (p: IconProps) =>
  stroke(
    <>
      <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
      <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" />
    </>,
    p,
  );

export const IconShare = (p: IconProps) =>
  stroke(
    <>
      <circle cx="18" cy="5.5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="18.5" r="2.5" />
      <path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1" />
    </>,
    p,
  );

export const IconUser = (p: IconProps) =>
  stroke(
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5c1.4-3.6 4.2-5.3 7.5-5.3s6.1 1.7 7.5 5.3" />
    </>,
    p,
  );

export const IconBell = (p: IconProps) =>
  stroke(
    <>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </>,
    p,
  );

export const IconLogout = (p: IconProps) =>
  stroke(
    <>
      <path d="M14.5 4.5H18a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-3.5" />
      <path d="M10 8l-4 4 4 4M6 12h10" />
    </>,
    p,
  );

export const IconCheck = ({ size = 16, className }: IconProps) => (
  <svg width={size} height={(size * 11) / 16} viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M2.5 5.8 5.6 8.9 12.5 2" />
  </svg>
);

export const IconDoubleCheck = ({ size = 16, className }: IconProps) => (
  <svg width={size} height={(size * 11) / 16} viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M.9 5.8 4 8.9 10.9 2" />
    <path d="M7.2 8.2 7.9 8.9 14.8 2" />
  </svg>
);

export const IconClock = ({ size = 16, className }: IconProps) => (
  <svg width={size} height={(size * 11) / 16} viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" className={className} aria-hidden="true">
    <circle cx="8" cy="5.5" r="4.4" />
    <path d="M8 3.2v2.5l1.6 1" />
  </svg>
);

export const IconAlert = ({ size = 16, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden="true">
    <circle cx="8" cy="8" r="7" fill="currentColor" />
    <path d="M8 4.2v4.6" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="8" cy="11.4" r="1" fill="#fff" />
  </svg>
);

/** App mark: a message bubble whose last line dissolves into dots. */
export function Logo({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" className={className} aria-hidden="true">
      <rect width="512" height="512" rx="116" fill="#00a884" />
      <path
        fill="#fff"
        d="M126 136h214a62 62 0 0 1 62 62v94a62 62 0 0 1-62 62H210l-56 52c-7 6.5-18 1.6-18-7.9V354h-10a62 62 0 0 1-62-62v-94a62 62 0 0 1 62-62z"
      />
      <rect x="124" y="196" width="212" height="30" rx="15" fill="#00a884" />
      <rect x="124" y="262" width="118" height="30" rx="15" fill="#00a884" />
      <circle cx="270" cy="277" r="13" fill="#00a884" />
      <circle cx="305" cy="268" r="9.5" fill="#00a884" opacity=".8" />
      <circle cx="334" cy="257" r="6.5" fill="#00a884" opacity=".6" />
      <circle cx="430" cy="168" r="17" fill="#fff" opacity=".9" />
      <circle cx="462" cy="122" r="10" fill="#fff" opacity=".7" />
      <circle cx="444" cy="226" r="8" fill="#fff" opacity=".55" />
    </svg>
  );
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

export const IconUnlock = (p: IconProps) =>
  stroke(
    <>
      <rect x="5" y="11" width="14" height="9.5" rx="2" />
      <path d="M8 11V7.8a4 4 0 0 1 7.7-1.5" />
    </>,
    p,
  );

/** Chat mode: two overlapping speech bubbles, one dashed. */
export const IconMasks = (p: IconProps) =>
  stroke(
    <>
      <path d="M4 5.5h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-3.5 3v-3H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Z" />
      <path d="M18.5 9.5H20a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-.5v2.5L16.5 18.5H12" strokeDasharray="2.2 2.2" />
    </>,
    p,
  );

export const IconEyeOff = (p: IconProps) =>
  stroke(
    <>
      <path d="M3 3l18 18" />
      <path d="M10.6 5.2A9.9 9.9 0 0 1 12 5c5 0 8.6 4.3 9.6 7-.4 1-1.2 2.4-2.4 3.7M6.6 6.7C4.4 8 3 10.2 2.4 12c1 2.7 4.6 7 9.6 7 1.7 0 3.2-.5 4.5-1.2" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>,
    p,
  );

export const IconImage = (p: IconProps) =>
  stroke(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="9" cy="10" r="2" />
      <path d="m21 16-5-5-8 9" />
    </>,
    p,
  );

/** Artwork for the disguised app icons. Same drawings as public/icons/disguise/*.png. */
export function DisguiseArt({ kind, size = 56 }: { kind: 'calculator' | 'weather' | 'calendar' | 'blink'; size?: number }) {
  if (kind === 'blink') return <Logo size={size} />;
  if (kind === 'calculator') {
    const keys = [];
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 4; c++) {
        const op = c === 3;
        keys.push(<rect key={`${r}${c}`} x={104 + c * 80} y={228 + r * 80} width="64" height="64" rx="18" fill={op ? '#f29d38' : '#5f6368'} />);
      }
    return (
      <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
        <rect width="512" height="512" rx="116" fill="#2b2d31" />
        <rect x="104" y="92" width="304" height="100" rx="24" fill="#a8dccd" />
        <rect x="292" y="128" width="88" height="30" rx="10" fill="#2b2d31" opacity=".5" />
        {keys}
        <g stroke="#fff" strokeWidth="9" strokeLinecap="round">
          <path d="M360 260h32" />
          <path d="M376 324v32M360 340h32" />
          <path d="M360 412h32M360 428h32" />
        </g>
      </svg>
    );
  }
  if (kind === 'weather') {
    return (
      <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
        <defs>
          <linearGradient id="wx-sky" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#5ab2ff" />
            <stop offset="1" stopColor="#1b63c6" />
          </linearGradient>
        </defs>
        <rect width="512" height="512" rx="116" fill="url(#wx-sky)" />
        <circle cx="318" cy="196" r="88" fill="#ffd54a" />
        <g fill="#fff">
          <circle cx="196" cy="318" r="72" />
          <circle cx="286" cy="286" r="92" />
          <circle cx="370" cy="336" r="58" />
          <rect x="130" y="320" width="300" height="76" rx="38" />
        </g>
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
      <rect width="512" height="512" rx="116" fill="#fff" />
      <path d="M0 116A116 116 0 0 1 116 0h280a116 116 0 0 1 116 116v40H0Z" fill="#e8453c" />
      <text x="256" y="118" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontSize="66" fill="#fff">
        WED
      </text>
      <text x="256" y="398" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="400" fontSize="214" fill="#3c4043">
        17
      </text>
    </svg>
  );
}

export const IconEye = (p: IconProps) =>
  stroke(
    <>
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>,
    p,
  );

export const IconShield = (p: IconProps) =>
  stroke(
    <>
      <path d="M12 3 4.5 6v5.6c0 4.4 3.1 8.2 7.5 9.4 4.4-1.2 7.5-5 7.5-9.4V6L12 3Z" />
      <path d="m8.8 12 2.4 2.4 4.2-4.6" />
    </>,
    p,
  );

export const IconPhone = (p: IconProps) =>
  stroke(
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2.4" />
      <path d="M11 18.5h2" />
    </>,
    p,
  );

export const IconTablet = (p: IconProps) =>
  stroke(
    <>
      <rect x="4" y="3" width="16" height="18" rx="2.4" />
      <path d="M11 18h2" />
    </>,
    p,
  );

export const IconComputer = (p: IconProps) =>
  stroke(
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16.5V20" />
    </>,
    p,
  );

export const IconDownload = (p: IconProps) =>
  stroke(
    <>
      <path d="M12 4v11m0 0-4-4m4 4 4-4" />
      <path d="M5 19.5h14" />
    </>,
    p,
  );

export const IconTrash = (p: IconProps) =>
  stroke(
    <>
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.4a1.6 1.6 0 0 0 1.6 1.5h6.2a1.6 1.6 0 0 0 1.6-1.5L17.5 7" />
      <path d="M10 11v6M14 11v6" />
    </>,
    p,
  );
