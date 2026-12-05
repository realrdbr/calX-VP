import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import CalleIcon from './CalleIcon';

export default function BottomDock({
  username,
  vpOnly,
}: {
  username: string;
  vpOnly: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const base = `/${encodeURIComponent(username)}`;

  const tabs = useMemo(() => [
    { path: `${base}/calendar`, label: 'Kalender', icon: 'calendar', match: (p: string) => p.startsWith(`${base}/calendar`) },
    { path: `${base}/vp/`, label: 'Plan', icon: 'plan', match: (p: string) => p.startsWith(`${base}/vp`) && !p.startsWith(`${base}/vp/abos`) },
    { path: `${base}/vp/abos`, label: 'Mitteilungen', icon: 'notifications', match: (p: string) => p.startsWith(`${base}/vp/abos`) },
    { path: `${base}/settings`, label: 'Einstellungen', icon: 'settings', match: (p: string) => p.startsWith(`${base}/settings`) || p.startsWith(`${base}/admin`) },
  ].filter(t => !vpOnly || t.label === 'Plan'), [base, vpOnly]);

  return (
    <nav className="dock" role="navigation" aria-label="Hauptnavigation">
      {tabs.map(tab => {
        const isActive = tab.match(location.pathname);
        return (
          <button
            key={tab.path}
            type="button"
            className={`dock-btn ${isActive ? 'on' : ''}`}
            onClick={() => navigate(tab.path)}
            aria-current={isActive ? 'page' : undefined}
          >
            <CalleIcon name={tab.icon as any} />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}