import { useId, type CSSProperties } from 'react';

interface Props {
  className?: string;
  animated?: boolean;
  withIntro?: boolean;
  blinking?: boolean;
  width?: number | string;
  height?: number | string;
  onBg?: string;
}

export default function CalleLogo({
  className = '',
  animated = false,
  withIntro = false,
  blinking = false,
  width,
  height,
  onBg = 'var(--cal-bg)',
}: Props) {
  const clipPrefix = `calle-${useId().replace(/:/g, '')}`;
  const logoStyle: CSSProperties & { '--logo-bg': string } = {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    '--logo-bg': onBg,
  };
  return (
    <svg
      className={`calle-logo logo ${animated || withIntro ? 'is-animated' : ''} ${withIntro ? 'with-intro' : ''} ${blinking ? 'is-blinking' : ''} ${className}`}
      style={logoStyle}
      viewBox="0 0 198 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="calle"
    >
      <defs>
        <clipPath id={`${clipPrefix}-left`}><rect x="0" y="0" width="102" height="80" /></clipPath>
        <clipPath id={`${clipPrefix}-right`}><rect x="133" y="0" width="70" height="80" /></clipPath>
      </defs>
      <g clipPath={withIntro ? `url(#${clipPrefix}-left)` : undefined}>
        <g className="letters-left">
          <path d="M44 40.5A13.25 13.25 0 1 0 44 57.5" className="ink" strokeWidth="7.5" strokeLinecap="round" />
          <circle className="ink" cx="70" cy="49" r="13.25" strokeWidth="7.5" />
          <path d="M83.25 35.75v26.5" className="ink" strokeWidth="7.5" strokeLinecap="round" />
        </g>
      </g>
      <g clipPath={withIntro ? `url(#${clipPrefix}-right)` : undefined}>
        <g className="letters-right">
          <path d="M149.5 49h25.75a13.25 13.25 0 1 0-3.25 9" className="ink" strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </g>
      <g className="cal-group">
        <rect className="cal-back" x="101.5" y="17.5" width="40" height="53" rx="8.5" strokeWidth="2" />
        <path className="cal-sheet" d="M105.5 13h23a8.5 8.5 0 0 1 8.5 8.5V58l-8 8h-23.5a8.5 8.5 0 0 1-8.5-8.5v-36a8.5 8.5 0 0 1 8.5-8.5Z" strokeWidth="2" />
        <path className="cal-fold" d="M129 66v-5.5a2.5 2.5 0 0 1 2.5-2.5h5.5Z" />
        <path className="cal-head" d="M97 21.5a8.5 8.5 0 0 1 8.5-8.5h23a8.5 8.5 0 0 1 8.5 8.5v3H97Z" strokeWidth="2" />
        <rect className="cal-peg" x="105.5" y="7" width="4.8" height="9.5" rx="2.4" strokeWidth="1.8" />
        <rect className="cal-peg" x="123.5" y="7" width="4.8" height="9.5" rx="2.4" strokeWidth="1.8" />
        <g className="bar-draw-1"><path className="l-left" d="M110.5 32.5V57" strokeWidth="6.6" strokeLinecap="round" /></g>
        <g className="bar-draw-2"><path className="l-right" d="M122.5 32.5V57" strokeWidth="6.6" strokeLinecap="round" /></g>
      </g>
    </svg>
  );
}
