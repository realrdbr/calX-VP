export type CalleIconName = 'calendar' | 'plan' | 'notifications' | 'settings' | 'logout' | 'user' | 'lock' | 'extras' | 'notes' | 'converter' | 'background';

interface Props {
  name: CalleIconName;
  className?: string;
  'aria-hidden'?: boolean;
}

export default function CalleIcon({ name, className = '', ...props }: Props) {
  return (
    <svg className={`calle-icon ico ${className}`} viewBox="0 0 24 24" aria-hidden="true" {...props}>
      {name === 'calendar' && <>
        <rect className="ink-f" x="3.5" y="4.5" width="17" height="16.5" rx="4" />
        <path className="ac-f" d="M3.5 8.5a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4V10h-17V8.5Z" />
        <path className="ink" d="M8.2 2.5v2.8M15.8 2.5v2.8" strokeWidth="2.2" />
        <path className="cut" d="M9.5 13v4M14.5 13v4" strokeWidth="2.4" />
      </>}
      {name === 'plan' && <>
        <rect className="ink-f" x="3" y="3" width="8" height="8" rx="2.2" />
        <rect className="ac-f" x="13" y="3" width="8" height="8" rx="2.2" />
        <rect className="ink-f" x="3" y="13" width="8" height="8" rx="2.2" />
        <rect className="ink-f" x="13" y="13" width="8" height="8" rx="2.2" opacity=".45" />
      </>}
      {name === 'notifications' && <>
        <path className="ink-f" d="M18 10a6 6 0 0 0-12 0c0 5.5-2.5 7.5-2.5 7.5h17S18 15.5 18 10Z" />
        <path className="ink" d="M10 20.2a2.2 2.2 0 0 0 4 0" strokeWidth="2.2" />
        <circle className="ac-f" cx="18.2" cy="5.8" r="3.4" />
      </>}
      {name === 'settings' && <>
        <rect className="ink-f" x="3" y="5" width="18" height="6" rx="3" />
        <circle className="cut-f" cx="8" cy="8" r="2" />
        <rect className="ac-f" x="3" y="13.5" width="18" height="6" rx="3" />
        <circle className="cut-f" cx="16" cy="16.5" r="2" />
      </>}
      {name === 'logout' && <>
        <rect className="ink-f" x="3.5" y="3.5" width="10" height="17" rx="3" />
        <path className="ac" d="m16.5 16 4-4-4-4M20 12h-9.5" strokeWidth="2.4" />
      </>}
      {name === 'user' && <>
        <path className="ink" d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
        <circle className="ink" cx="12" cy="7" r="4" />
      </>}
      {name === 'lock' && <>
        <rect className="ink" x="3" y="11" width="18" height="11" rx="2" />
        <path className="ink" d="M7 11V7a5 5 0 0 1 10 0v4" />
      </>}
      {name === 'extras' && <>
        <path className="ink-f" d="M10 2.8 11.8 7.4 16.4 9.2 11.8 11 10 15.6 8.2 11 3.6 9.2 8.2 7.4Z" />
        <path className="ac-f" d="M17.4 12.6 18.4 15 20.8 16 18.4 17 17.4 19.4 16.4 17 14 16 16.4 15Z" />
      </>}
      {name === 'notes' && <>
        <path className="ink-f" d="M6 3.5h8.2L19 8.3V18a2.5 2.5 0 0 1-2.5 2.5h-10A2.5 2.5 0 0 1 4 18V6a2.5 2.5 0 0 1 2-2.5Z" />
        <path className="ac-f" d="M14.2 3.5 19 8.3h-3.3a1.5 1.5 0 0 1-1.5-1.5V3.5Z" />
        <path className="cut" d="M7.5 12h8M7.5 15.5h5.5" strokeWidth="2" />
      </>}
      {name === 'converter' && <>
        <rect className="ink-f" x="3.2" y="4.2" width="17.6" height="15.6" rx="4.2" />
        <path className="ac-f" d="M7.4 8.7h6.9l-1.4-1.4 1.2-1.2 3.9 3.9-3.9 3.9-1.2-1.2 1.4-1.4H7.4Z" />
        <path className="cut" d="M16.6 15.3H9.7l1.4 1.4-1.2 1.2-3.9-3.9 3.9-3.9 1.2 1.2-1.4 1.4h6.9Z" strokeWidth="1.5" />
      </>}
      {name === 'background' && <>
        <rect className="ink-f" x="3.2" y="4.2" width="17.6" height="15.6" rx="4.2" />
        <circle className="ac-f" cx="12" cy="12" r="4.2" />
        <path className="cut" d="M12 7.2v9.6M7.2 12h9.6" strokeWidth="2" />
      </>}
    </svg>
  );
}
