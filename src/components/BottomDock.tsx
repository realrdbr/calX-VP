import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LogOut, ShieldCheck } from 'lucide-react';
import CalleIcon from './CalleIcon';

export default function BottomDock({
  username,
  vpOnly,
  isAdmin = false,
  adminModeActive = false,
  adminCountdownLabel = null,
  onExitAdmin = () => undefined,
}: {
  username: string;
  vpOnly: boolean;
  isAdmin?: boolean;
  adminModeActive?: boolean;
  adminCountdownLabel?: string | null;
  onExitAdmin?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [expandedMenu, setExpandedMenu] = useState<'plan' | 'settings' | null>(null);
  const [aimedSubpage, setAimedSubpage] = useState<string | null>(null);
  const holdTimer = useRef<number | null>(null);
  const longPressHandled = useRef(false);
  const suppressClick = useRef(false);
  const heldMenu = useRef<'plan' | 'settings' | null>(null);
  const hoverOpenTimer = useRef<number | null>(null);
  const base = `/${encodeURIComponent(username)}`;
  const showAdminEntry = expandedMenu === 'settings';
  const showPlanSubnav = expandedMenu === 'plan';
  const planSubpages = [
    { path: `${base}/vp/`, label: 'Klassen' },
    { path: `${base}/vp/lehrer`, label: 'Lehrkräfte' },
    { path: `${base}/vp/raeume`, label: 'Räume' },
  ];

  const tabs = useMemo(() => [
    { path: `${base}/calendar`, label: 'Kalender', icon: 'calendar', match: (p: string) => p.startsWith(`${base}/calendar`) },
    { path: `${base}/vp/`, label: 'Plan', icon: 'plan', match: (p: string) => p.startsWith(`${base}/vp`) && !p.startsWith(`${base}/vp/abos`) },
    { path: `${base}/vp/abos`, label: 'Mitteilungen', icon: 'notifications', match: (p: string) => p.startsWith(`${base}/vp/abos`) },
    { path: `${base}/settings`, label: 'Einstellungen', icon: 'settings', match: (p: string) => p.startsWith(`${base}/settings`) || p.startsWith(`${base}/admin`) },
  ].filter(t => !vpOnly || t.label !== 'Kalender'), [base, vpOnly]);

  const clearHoldTimer = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };

  useEffect(() => () => {
    if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
  }, []);

  const startTouchHold = (menu: 'plan' | 'settings', event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType !== 'touch') return;
    clearHoldTimer();
    longPressHandled.current = false;
    heldMenu.current = menu;
    holdTimer.current = window.setTimeout(() => {
      longPressHandled.current = true;
      setExpandedMenu(menu);
    }, 420);
  };

  const moveTouchSelection = (event: ReactPointerEvent<HTMLElement>) => {
    if (!longPressHandled.current) return;
    const item = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-dock-subpage]');
    setAimedSubpage(item?.dataset.dockSubpage ?? null);
  };

  const endTouchHold = (event: ReactPointerEvent<HTMLElement>) => {
    clearHoldTimer();
    if (!longPressHandled.current) return;
    const item = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-dock-subpage]');
    const target = item?.dataset.dockSubpage;
    const trigger = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-dock-trigger]')?.dataset.dockTrigger;
    if (target === 'admin' && showAdminEntry) {
      setExpandedMenu(null);
      navigate(`${base}/admin`);
    }
    else if (target) {
      const page = planSubpages.find(subpage => subpage.label === target);
      if (page) { setExpandedMenu(null); navigate(page.path); }
      else setExpandedMenu(null);
    } else if (trigger !== heldMenu.current) setExpandedMenu(null);
    setAimedSubpage(null);
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    longPressHandled.current = false;
    heldMenu.current = null;
  };

  const cancelTouchHold = () => {
    clearHoldTimer();
    if (longPressHandled.current) setExpandedMenu(null);
    longPressHandled.current = false;
    heldMenu.current = null;
    setAimedSubpage(null);
  };

  const onDockLeave = (event: ReactPointerEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
    hoverOpenTimer.current = null;
    if (event.pointerType === 'mouse' && (!(next instanceof Node) || !event.currentTarget.contains(next))) setExpandedMenu(null);
  };

  return (
    <nav
      className={`dock${isAdmin && !vpOnly && showAdminEntry ? ' has-admin' : ''}${showPlanSubnav ? ' has-plan-subnav' : ''}${vpOnly ? ' vp-only' : ''}`}
      role="navigation"
      aria-label="Hauptnavigation"
      onPointerLeave={onDockLeave}
      onPointerUp={endTouchHold}
      onPointerCancel={cancelTouchHold}
      onPointerMove={moveTouchSelection}
      onBlur={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setExpandedMenu(null); }}
    >
      {tabs.map(tab => {
        const isActive = tab.match(location.pathname);
        return (
          <button
            key={tab.path}
            type="button"
            className={`dock-btn ${isActive ? 'on' : ''}`}
            style={{ viewTransitionName: isActive ? 'page-dock' : undefined }}
            onPointerUp={event => event.currentTarget.classList.remove('is-pressed')}
            onPointerCancel={event => event.currentTarget.classList.remove('is-pressed')}
            onPointerDown={event => {
              if (event.pointerType === 'touch') event.currentTarget.classList.add('is-pressed');
              if (tab.label === 'Plan' || tab.label === 'Einstellungen') startTouchHold(tab.label === 'Plan' ? 'plan' : 'settings', event);
            }}
            data-dock-trigger={tab.label === 'Plan' ? 'plan' : tab.label === 'Einstellungen' ? 'settings' : undefined}
            onPointerEnter={event => {
              if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
              hoverOpenTimer.current = null;
              if (event.pointerType !== 'mouse') return;
              if (tab.label === 'Plan') {
                hoverOpenTimer.current = window.setTimeout(() => setExpandedMenu('plan'), 190);
              } else setExpandedMenu(tab.label === 'Einstellungen' ? 'settings' : null);
            }}
            onFocus={() => setExpandedMenu(tab.label === 'Plan' ? 'plan' : tab.label === 'Einstellungen' ? 'settings' : null)}
            onClick={event => {
              if (suppressClick.current) { event.preventDefault(); return; }
              setExpandedMenu(current => tab.label === 'Einstellungen' && current === 'settings' ? 'settings' : null);
              navigate(tab.path);
            }}
            aria-current={isActive ? 'page' : undefined}
          >
            <CalleIcon name={tab.icon as any} />
            <span>{tab.label}</span>
          </button>
        );
      })}
      {showPlanSubnav && (
        <div className="dock-plan-submenu" aria-label="Vertretungsplan-Unterseiten">
          {planSubpages.map(subpage => (
            <button
              key={subpage.label}
              type="button"
              data-dock-subpage={subpage.label}
              className={`dock-submenu-btn${aimedSubpage === subpage.label ? ' is-aimed' : ''}${location.pathname === subpage.path ? ' is-current' : ''}`}
              onClick={() => { setExpandedMenu(null); navigate(subpage.path); }}
            >{subpage.label}</button>
          ))}
        </div>
      )}
      {isAdmin && !vpOnly && showAdminEntry && (
        <div className="dock-admin-slot">
          <button
            type="button"
            className={`dock-btn dock-submenu-btn dock-admin-btn ${location.pathname.startsWith(`${base}/admin`) ? 'on is-current' : ''}`}
            data-dock-subpage="admin"
            onClick={() => { setExpandedMenu(null); navigate(`${base}/admin`); }}
            aria-label="Admin-Menü öffnen"
            title="Admin-Menü öffnen"
          >
            <ShieldCheck aria-hidden="true" />
            <span>Admin</span>
            {adminModeActive && adminCountdownLabel && <small>{adminCountdownLabel}</small>}
          </button>
          {adminModeActive && (
            <button type="button" className="dock-admin-exit" onClick={onExitAdmin} aria-label="Admin-Modus beenden" title="Admin-Modus beenden">
              <LogOut aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </nav>
  );
}
