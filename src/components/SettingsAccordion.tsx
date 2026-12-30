import type { ReactNode } from 'react';

interface Props {
  eyebrow: string;
  title: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export default function SettingsAccordion({ eyebrow, title, summary, open, onToggle, children }: Props) {
  return (
    <section className={`calle-set-card calle-accordion${open ? ' is-open' : ''}`}>
      <button type="button" className="calle-acc-trigger" aria-expanded={open} onClick={onToggle}>
        <span className="calle-acc-heading">
          <small>{eyebrow}</small>
          <strong>{title}</strong>
          {summary && <em>{summary}</em>}
        </span>
        <svg className="calle-acc-chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && <div className="calle-acc-body">{children}</div>}
    </section>
  );
}
