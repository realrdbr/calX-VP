import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Shield } from 'lucide-react';
import CalleIcon from './CalleIcon';
import type { UserFeatures } from '../types';
import { isFeatureEnabled } from '../lib/userFeatures';
import { prefetchRouteForPath } from '../lib/routePrefetch';

export default function BottomDock({
  username,
  vpOnly,
  features,
  isAdmin = false,
  adminModeActive = false,
  adminCountdownLabel = null,
  onExitAdmin = () => undefined,
}: {
  username: string;
  vpOnly: boolean;
  features: UserFeatures;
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
  const hoverCloseTimer = useRef<number | null>(null);
  const base = `/${encodeURIComponent(username)}`;
  const canUseSettingsMenu = isAdmin && !vpOnly;
  const showAdminEntry = canUseSettingsMenu && expandedMenu === 'settings';
  const vpWeekValue = location.pathname.startsWith(`${base}/vp`) ? new URLSearchParams(location.search).get('woche') : null;
  const vpWeekQuery = vpWeekValue ? `?woche=${encodeURIComponent(vpWeekValue)}` : '';
  const planSubpages = [
    { path: `${base}/vp/`, to: `${base}/vp/${vpWeekQuery}`, label: 'Klassen' },
    { path: `${base}/vp/lehrer`, to: `${base}/vp/lehrer${vpWeekQuery}`, label: 'Lehrkräfte' },
    { path: `${base}/vp/raeume`, to: `${base}/vp/raeume${vpWeekQuery}`, label: 'Räume' },
  ];
  const activePlanSubpage = location.pathname.endsWith('/lehrer') ? 'Lehrkräfte'
    : location.pathname.endsWith('/raeume') ? 'Räume' : 'Klassen';

  const tabs = useMemo(() => [
    { key: 'calendar', path: `${base}/calendar`, label: 'Kalender', icon: 'calendar', match: (p: string) => p.startsWith(`${base}/calendar`), disabled: !isFeatureEnabled('calendar', features, vpOnly) },
    { key: 'vp', path: `${base}/vp/`, label: 'Plan', icon: 'plan', match: (p: string) => p.startsWith(`${base}/vp`) && !p.startsWith(`${base}/vp/abos`), disabled: !isFeatureEnabled('vp', features, vpOnly) },
    { key: 'notify', path: `${base}/vp/abos`, label: 'Mitteilungen', icon: 'notifications', match: (p: string) => p.startsWith(`${base}/vp/abos`), disabled: !isFeatureEnabled('notify', features, vpOnly) },
    { key: 'settings', path: `${base}/settings`, label: 'Optionen', icon: 'settings', match: (p: string) => p.startsWith(`${base}/settings`) || p.startsWith(`${base}/admin`), disabled: false },
  ].filter(tab => !tab.disabled), [base, features, vpOnly]);
  const activeTabIndex = tabs.findIndex(tab => tab.match(location.pathname));
  const planTabIndex = tabs.findIndex(tab => tab.key === 'vp');
  const showPlanSubnav = expandedMenu === 'plan' && planTabIndex >= 0;
  const planSubnavLeft = planTabIndex >= 0 ? `${((planTabIndex + 0.5) / Math.max(1, tabs.length)) * 100}%` : '25%';

  const clearHoldTimer = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };

  useEffect(() => {
    setExpandedMenu(null);
    setAimedSubpage(null);
  }, [location.pathname]);

  useEffect(() => () => {
    if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
    if (hoverCloseTimer.current !== null) window.clearTimeout(hoverCloseTimer.current);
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
    const target = item?.dataset.dockSubpage ?? aimedSubpage;
    if (target === 'admin' && showAdminEntry) {
      setExpandedMenu(null);
      navigate(`${base}/admin`);
    }
    else if (target) {
      const page = planSubpages.find(subpage => subpage.label === target);
      if (page) { setExpandedMenu(null); navigate(page.to); }
      else setExpandedMenu(null);
    } else if (heldMenu.current) {
      // Keep a long-press menu open after release so the user can reach and tap
      // its floating options without racing the pointer leaving the trigger.
      setExpandedMenu(heldMenu.current);
    }
    setAimedSubpage(null);
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    longPressHandled.current = false;
    heldMenu.current = null;
  };

  const cancelTouchHold = () => {
    clearHoldTimer();
    if (longPressHandled.current) setExpandedMenu(heldMenu.current);
    longPressHandled.current = false;
    heldMenu.current = null;
    setAimedSubpage(null);
  };

  const onDockLeave = (event: ReactPointerEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
    hoverOpenTimer.current = null;
    if (event.pointerType === 'mouse' && (!(next instanceof Node) || !event.currentTarget.contains(next))) {
      if (hoverCloseTimer.current !== null) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = window.setTimeout(() => setExpandedMenu(null), 420);
    }
  };

  return (
    <nav
      className={`dock${isAdmin && !vpOnly && showAdminEntry ? ' has-admin' : ''}${showPlanSubnav ? ' has-plan-subnav' : ''}${vpOnly ? ' vp-only' : ''}`}
      role="navigation"
      aria-label="Hauptnavigation"
      style={{ gridTemplateColumns: `repeat(${Math.max(1, tabs.length)}, minmax(0, 1fr))`, '--plan-left': planSubnavLeft } as CSSProperties}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse' && hoverCloseTimer.current !== null) {
          window.clearTimeout(hoverCloseTimer.current);
          hoverCloseTimer.current = null;
        }
      }}
      onPointerLeave={onDockLeave}
      onPointerUp={endTouchHold}
      onPointerCancel={event => {
        if (longPressHandled.current) {
          clearHoldTimer();
          return;
        }
        cancelTouchHold();
      }}
      onPointerMove={moveTouchSelection}
      onBlur={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setExpandedMenu(null); }}
    >
      <span
        className="dock-pill"
        aria-hidden="true"
        style={{
          '--i': Math.max(0, activeTabIndex),
          width: `calc((100% - 12px) / ${Math.max(1, tabs.length)})`,
          opacity: activeTabIndex < 0 ? 0 : 1,
        } as CSSProperties}
      />
      {tabs.map(tab => {
        const isActive = !tab.disabled && tab.match(location.pathname);
        return (
          <button
            key={tab.path}
            type="button"
            disabled={tab.disabled}
            aria-disabled={tab.disabled || undefined}
            className={`dock-btn ${isActive ? 'on' : ''}${tab.disabled ? ' is-disabled' : ''}`}
            style={{ viewTransitionName: isActive ? 'page-dock' : undefined }}
            onPointerUp={event => event.currentTarget.classList.remove('is-pressed')}
            onPointerCancel={event => event.currentTarget.classList.remove('is-pressed')}
            onPointerDown={event => {
              if (tab.disabled) return;
              if (event.pointerType === 'touch') event.currentTarget.classList.add('is-pressed');
              if (tab.label === 'Plan' || (tab.label === 'Optionen' && canUseSettingsMenu)) startTouchHold(tab.label === 'Plan' ? 'plan' : 'settings', event);
            }}
            data-dock-trigger={tab.label === 'Plan' ? 'plan' : tab.label === 'Optionen' ? 'settings' : undefined}
            data-dock-page={tab.label === 'Mitteilungen' ? 'subscriptions' : undefined}
            onPointerEnter={event => {
              if (tab.disabled) return;
              prefetchRouteForPath(tab.path);
              if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
              hoverOpenTimer.current = null;
              if (event.pointerType !== 'mouse') return;
              if (tab.label === 'Plan') {
                hoverOpenTimer.current = window.setTimeout(() => setExpandedMenu('plan'), 230);
              } else setExpandedMenu(tab.label === 'Optionen' && canUseSettingsMenu ? 'settings' : null);
            }}
            onFocus={() => { if (!tab.disabled) { prefetchRouteForPath(tab.path); setExpandedMenu(tab.label === 'Plan' ? 'plan' : tab.label === 'Optionen' && canUseSettingsMenu ? 'settings' : null); } }}
            onClick={event => {
              if (tab.disabled) { event.preventDefault(); return; }
              if (suppressClick.current) { event.preventDefault(); return; }
              if (tab.label === 'Plan' && isActive) {
                setExpandedMenu(current => current === 'plan' ? null : 'plan');
                return;
              }
              if (tab.label === 'Optionen' && isActive) {
                if (canUseSettingsMenu) setExpandedMenu(current => current === 'settings' ? null : 'settings');
                return;
              }
              setExpandedMenu(null);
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
      <div className="dock-plan-submenu" aria-label="Vertretungsplan-Unterseiten" onPointerEnter={() => {
        if (hoverOpenTimer.current !== null) window.clearTimeout(hoverOpenTimer.current);
        if (hoverCloseTimer.current !== null) window.clearTimeout(hoverCloseTimer.current);
        hoverOpenTimer.current = null;
        hoverCloseTimer.current = null;
      }}>
          {planSubpages.map(subpage => (
            <button
              key={subpage.label}
              type="button"
              data-dock-subpage={subpage.label}
              className={`dock-submenu-btn${aimedSubpage === subpage.label ? ' is-aimed' : ''}${location.pathname === subpage.path ? ' is-current' : ''}`}
              onClick={() => { setExpandedMenu(null); navigate(subpage.to); }}
            >{subpage.label}{activePlanSubpage === subpage.label && <span className="dock-subpage-check" aria-hidden="true">✓</span>}</button>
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
            <Shield aria-hidden="true" />
            <span>Admin-Menü</span>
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
