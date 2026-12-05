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

  const tabs = useMemo(() => [
    { path: `/${encodeURIComponent(username)}/calendar`, label: 'Kalender', icon: 'calendar' },
    { path: `/${encodeURIComponent(username)}/vp/`, label: 'Plan', icon: 'plan' },
    { path: `/${encodeURIComponent(username)}/vp/abos`, label: 'Mitteilungen', icon: 'notifications' },
    { path: `/${encodeURIComponent(username)}/settings`, label: 'Einstellungen', icon: 'settings' },
  ].filter(t => !vpOnly || t.label === 'Plan'), [username, vpOnly]);

  return (
    <nav className="dock" role="navigation" aria-label="Hauptnavigation">
      {tabs.map(tab => {
        const isActive = location.pathname.startsWith(tab.path);
        return (
          <button
            key={tab.path}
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