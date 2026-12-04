interface Props {
  className?: string;
}

export default function CalleLogo({ className = '' }: Props) {
  return (
    <svg
      className={`calle-logo ${className}`}
      viewBox="0 0 192 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="calle"
    >
      <path d="M44 40.5A13.25 13.25 0 1 0 44 57.5" className="ink" strokeWidth="7.5" strokeLinecap="round" />
      <circle className="ink" cx="70" cy="49" r="13.25" strokeWidth="7.5" />
      <path d="M83.25 35.75v26.5" className="ink" strokeWidth="7.5" strokeLinecap="round" />
      <path d="M145.5 49h25.75a13.25 13.25 0 1 0-3.25 9" className="ink" strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect className="cal-back" x="100.5" y="18.5" width="38" height="53" rx="8" strokeWidth="2" />
      <path className="cal-sheet" d="M104 14h22a8 8 0 0 1 8 8v36l-8 8h-22a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8Z" strokeWidth="2" />
      <path className="cal-fold" d="M126 66v-5.5a2.5 2.5 0 0 1 2.5-2.5h5.5Z" />
      <path className="cal-head" d="M96 22a8 8 0 0 1 8-8h22a8 8 0 0 1 8 8v3.5H96Z" strokeWidth="2" />
      <rect className="cal-peg" x="104.5" y="8" width="5" height="9.5" rx="2.5" strokeWidth="1.8" />
      <rect className="cal-peg" x="120.5" y="8" width="5" height="9.5" rx="2.5" strokeWidth="1.8" />
      <path className="l-left" d="M109 33v26.5M122 33v26.5" strokeWidth="6.6" strokeLinecap="round" />
    </svg>
  );
}
