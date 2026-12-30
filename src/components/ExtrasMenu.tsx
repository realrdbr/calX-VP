import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import CalleIcon, { type CalleIconName } from './CalleIcon';
import type { UserFeatures } from '../types';
import './extras-menu.css';

interface ExtrasItem {
  id: string;
  label: string;
  icon: CalleIconName;
  path: string;
}

// Weitere Extras hier ergänzen – sie erscheinen automatisch im Popup.
function buildExtrasItems(baseUrl: string, features?: UserFeatures): ExtrasItem[] {
  const items: ExtrasItem[] = [
    { id: 'notes', label: 'Notizen', icon: 'notes', path: `${baseUrl}/notes` },
    { id: 'converter', label: 'Dateikonverter', icon: 'converter', path: `${baseUrl}/converter` },
    { id: 'background', label: 'Hintergrundentferner', icon: 'background', path: `${baseUrl}/background` },
  ];
  if (!features) return [];
  return items.filter(item => features[item.id as 'notes' | 'converter' | 'background']);
}

export default function ExtrasMenu({
  username,
  variant = 'sidebar',
  features,
}: {
  username: string;
  variant?: 'sidebar' | 'compact';
  features?: UserFeatures;
}) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const baseUrl = `/${encodeURIComponent(username)}`;
  const items = buildExtrasItems(baseUrl, features);
  const isItemActive = (path: string) => location.pathname === path || location.pathname.startsWith(`${path}/`);
  const hasActiveItem = items.some(item => isItemActive(item.path));

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div ref={rootRef} className={`extras-menu extras-menu--${variant}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`extras-trigger${hasActiveItem ? ' is-active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <CalleIcon name="extras" />
        <span>Extras</span>
        <ChevronDown className="extras-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="extras-pop" id={popoverId} role="menu" aria-label="Extras">
          {items.map(item => {
            const active = isItemActive(item.path);
            return (
              <Link
                key={item.id}
                to={item.path}
                role="menuitem"
                className={`extras-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => setOpen(false)}
              >
                <CalleIcon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
