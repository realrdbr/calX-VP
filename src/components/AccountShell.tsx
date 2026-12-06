import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import CalleIcon from './CalleIcon';
import CalleLogo from './CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { clearStoredSession } from '../lib/auth';
import { exitAdminMode, fetchAdminMode } from '../lib/api';
import SummaryRail from './SummaryRail';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AccountShellContext {
  username: string;
  vpOnly: boolean;
  themeMode: ThemeMode;
  setThemeMode: (theme: ThemeMode) => void;
  setAccentColor: (color: string) => void;
}

export function useAccountShell(): AccountShellContext {
  return useOutletContext<AccountShellContext>();
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

export default function AccountShell() {
  const { username = '' } = useParams<{ username: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const encodedUsername = encodeURIComponent(username);
  const [vpOnly, setVpOnly] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [planHoverOpen, setPlanHoverOpen] = useState(false);
  const [settingsHoverOpen, setSettingsHoverOpen] = useState(false);
  const planHoverTimer = useRef<number | null>(null);
  const setHoverTimer = useRef<number | null>(null);
  const [adminModeExpiresAt, setAdminModeExpiresAt] = useState<number | null>(null);
  const [adminClock, setAdminClock] = useState(Date.now());
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [accountStatusError, setAccountStatusError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [accentColor, setAccentColor] = useState('#f42b6a');
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(`calle-theme:${username}`);
    return isThemeMode(saved) ? saved : 'system';
  });
  const [railCollapsed, setRailCollapsed] = useState(false);

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);
  const calendarUrl = `/${encodedUsername}/calendar`;
  const vpUrl = `/${encodedUsername}/vp/`;
  const notificationsUrl = `/${encodedUsername}/vp/abos`;
  const settingsUrl = `/${encodedUsername}/settings`;
  const vpRoute = useMemo(() => location.pathname.startsWith(`/${encodedUsername}/vp`), [encodedUsername, location.pathname]);
  const notificationRoute = location.pathname.startsWith(notificationsUrl);

  const calActive = !vpRoute && !location.pathname.startsWith(settingsUrl) && !location.pathname.startsWith(`/${encodedUsername}/admin`);
  const vpActive = vpRoute && !notificationRoute;
  const ntfyActive = notificationRoute;
  const setActive = location.pathname.startsWith(settingsUrl) || location.pathname.startsWith(`/${encodedUsername}/admin`);

  useEffect(() => {
    let active = true;
    setAccessLoaded(false);
    setAccountStatusError('');
    const loadAccount = async () => {
      try {
        const calendarResponse = await fetch(`${calendarUrl}/api/session`, { credentials: 'same-origin', cache: 'no-store' });
        if (calendarResponse.ok) {
          const value = await calendarResponse.json() as {
            user?: { preferences?: { themeMode?: unknown; accentColor?: unknown }; status?: unknown; vpOnly?: unknown; isAdmin?: unknown };
          };
          if (!active) return;
          setVpOnly(value.user?.status === 'VP_ONLY' || value.user?.vpOnly === true);
          setIsAdmin(value.user?.status === 'ADMIN' || value.user?.isAdmin === true);
          setAccessLoaded(true);
          const savedTheme = value.user?.preferences?.themeMode;
          if (isThemeMode(savedTheme)) setThemeModeState(savedTheme);
          if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColor(value.user.preferences.accentColor);
          return;
        }
        const vpResponse = await fetch(`${vpUrl}api/react/session`, { credentials: 'same-origin', cache: 'no-store' });
        if (!vpResponse.ok) {
          if (active && vpResponse.status !== 401 && vpResponse.status !== 403) setAccountStatusError('Der Sitzungsstatus konnte nicht geprüft werden.');
          return;
        }
        if (!active) return;
        const value = await vpResponse.json() as {
          user?: { vpOnly?: boolean; preferences?: { accentColor?: unknown }; isAdmin?: boolean; status?: string };
          csrfToken?: string;
        };
        if (!active) return;
        setVpOnly(Boolean(value.user?.vpOnly));
        setIsAdmin(value.user?.isAdmin === true || value.user?.status === 'ADMIN');
        if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColor(value.user.preferences.accentColor);
        setAccessLoaded(true);
        if (typeof value.csrfToken === 'string') setCsrfToken(value.csrfToken);
      } catch (reason) {
        if (active) setAccountStatusError(reason instanceof Error ? reason.message : 'Der Sitzungsstatus konnte nicht geprüft werden.');
      }
    };
    void loadAccount();
    return () => { active = false; };
  }, [calendarUrl, encodedUsername, vpUrl]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    setPlanHoverOpen(false);
    setSettingsHoverOpen(false);
    if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
    if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current);
    planHoverTimer.current = null;
    setHoverTimer.current = null;
  }, [location.pathname]);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    localStorage.setItem(`calle-theme:${username}`, next);
  }, [username]);

  const refreshAdminMode = useCallback(async () => {
    if (!isAdmin) { setAdminModeExpiresAt(null); return; }
    try {
      const state = await fetchAdminMode();
      setAdminModeExpiresAt(state.active ? state.expiresAt : null);
    } catch { setAdminModeExpiresAt(null); }
  }, [isAdmin]);

  useEffect(() => {
    void refreshAdminMode();
    const onModeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; expiresAt?: number }>).detail;
      setAdminModeExpiresAt(detail?.active && typeof detail.expiresAt === 'number' ? detail.expiresAt : null);
    };
    window.addEventListener('calle-admin-mode-change', onModeChange);
    return () => window.removeEventListener('calle-admin-mode-change', onModeChange);
  }, [refreshAdminMode]);

  useEffect(() => {
    if (adminModeExpiresAt === null) return;
    const poll = window.setInterval(() => void refreshAdminMode(), 30_000);
    const tick = window.setInterval(() => setAdminClock(Date.now()), 1000);
    return () => { window.clearInterval(poll); window.clearInterval(tick); };
  }, [adminModeExpiresAt, refreshAdminMode]);

  const adminCountdown = adminModeExpiresAt === null ? null : Math.max(0, Math.ceil((adminModeExpiresAt - adminClock) / 1000));
  const adminCountdownLabel = adminCountdown === null ? null : `${Math.floor(adminCountdown / 60)}:${String(adminCountdown % 60).padStart(2, '0')}`;

  useEffect(() => {
    if (accessLoaded && vpOnly && !vpRoute) navigate(vpUrl, { replace: true });
  }, [accessLoaded, navigate, vpOnly, vpRoute, vpUrl]);

  const homeUrl = vpOnly ? vpUrl : calendarUrl;

  const logout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError('');
    try {
      if (csrfToken) {
        const response = await fetch(`${vpUrl}api/react/logout`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          credentials: 'same-origin', body: new URLSearchParams({ csrf_token: csrfToken }),
        });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen.');
      } else {
        const response = await fetch(`${calendarUrl}/api/logout`, { method: 'POST', credentials: 'same-origin' });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen.');
      }
      clearStoredSession(username);
      navigate('/login', { replace: true });
    } catch (reason) {
      setLogoutError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.');
    } finally { setLogoutBusy(false); }
  };

  return (
    <div className="app-shell" data-theme={isDark ? 'dark' : 'light'} style={{ '--accent': accentColor, '--accent-h': accentColor, '--edge': accentColor } as CSSProperties}>
      <aside className="side desktop-only">
        <div className="brand"><Link to={homeUrl} aria-label="calle Startseite"><CalleLogo className="calle-logo" /></Link></div>
        <nav className="side-nav">
          {!vpOnly && (
            <div className="nav-group">
              <Link to={calendarUrl} className={`nav-btn ${calActive ? 'on' : ''}`}><CalleIcon name="calendar" />Kalender</Link>
            </div>
          )}
          {VERTRETUNGSPLAN_ENABLED && (
            <div className="nav-group"
              onMouseEnter={() => { if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current); planHoverTimer.current = window.setTimeout(() => setPlanHoverOpen(true), 170); }}
              onMouseLeave={() => { if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current); planHoverTimer.current = null; setPlanHoverOpen(false); }}>
              <Link to={vpUrl} className={`nav-btn ${vpActive ? 'on' : ''}`}><CalleIcon name="plan" />Vertretungsplan</Link>
              <div className={`sub-nav ${vpActive || planHoverOpen ? 'open' : ''}`}>
                <Link to={vpUrl} className={location.pathname === vpUrl || location.pathname === `${vpUrl}plan` ? 'on' : ''}>Klassen</Link>
                <Link to={`${vpUrl}lehrer`} className={location.pathname.endsWith('/lehrer') ? 'on' : ''}>Lehrkräfte</Link>
                <Link to={`${vpUrl}raeume`} className={location.pathname.endsWith('/raeume') ? 'on' : ''}>Räume</Link>
                <Link to={`${vpUrl}raeume?frei=1`} className={location.search.includes('frei=1') ? 'on' : ''}>Freie Räume</Link>
              </div>
            </div>
          )}
          {VERTRETUNGSPLAN_ENABLED && (
            <div className="nav-group">
              <Link to={notificationsUrl} className={`nav-btn ${ntfyActive ? 'on' : ''}`}><CalleIcon name="notifications" />Mitteilungen</Link>
            </div>
          )}
          {!vpOnly && (
            <div className="nav-group"
              onMouseEnter={() => { if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current); setHoverTimer.current = window.setTimeout(() => setSettingsHoverOpen(true), 170); }}
              onMouseLeave={() => { if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current); setHoverTimer.current = null; setSettingsHoverOpen(false); }}>
              <Link to={settingsUrl} className={`nav-btn ${setActive ? 'on' : ''}`}><CalleIcon name="settings" />Einstellungen</Link>
              <div className={`sub-nav ${setActive || settingsHoverOpen ? 'open' : ''}`}>
                <Link to={settingsUrl} className={!location.pathname.startsWith(`/${encodedUsername}/admin`) ? 'on' : ''}>Allgemein</Link>
                {isAdmin && <Link to={`/${encodedUsername}/admin`} className={location.pathname.startsWith(`/${encodedUsername}/admin`) ? 'on' : ''}>Admin-Menü{adminCountdownLabel !== null ? <span style={{marginLeft: 6, fontSize: 10, opacity: .7}}>{adminCountdownLabel}</span> : null}</Link>}
              </div>
            </div>
          )}
        </nav>
        <div className="side-bottom">
          <div className="user-bar">
            <button className="user-btn">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              <span>{username}</span>
            </button>
            <button className="logout-btn" onClick={logout} disabled={logoutBusy} title="Abmelden" aria-label="Abmelden"><CalleIcon name="logout" /></button>
          </div>
          {logoutError && <p style={{color: '#9d174d', fontSize: 12, margin: 0}}>{logoutError}</p>}
          <div className="foot">
            <div className="foot-row"><Link to="/info">Info</Link><Link to="/impressum">Impressum</Link></div>
            <Link to="/datenschutz">Datenschutzerklärung</Link>
          </div>
        </div>
      </aside>

      <header className="mobile-top mobile-only">
        <Link to={homeUrl}><CalleLogo className="calle-logo" /></Link>
        <div className="user-pill">
          <span>{username}</span>
          <button className="logout-btn" onClick={logout} disabled={logoutBusy} title="Abmelden" aria-label="Abmelden"><CalleIcon name="logout" /></button>
        </div>
      </header>

      <main className="app-main">
        {accountStatusError && <div style={{padding: '8px 16px', color: '#9d174d', fontSize: 13, fontWeight: 600}}>{accountStatusError}</div>}
        <Outlet context={{ username, vpOnly, themeMode, setThemeMode, setAccentColor } satisfies AccountShellContext} />
      </main>

      <aside className={`rail desktop-only ${railCollapsed ? 'collapsed' : ''}`} onClick={() => { if (railCollapsed) setRailCollapsed(false); }}>
        <div className="rail-head">
          <span className="rail-title">Zusammenfassung</span>
          <button className="rail-toggle" aria-expanded={!railCollapsed} title="Ein-/ausblenden" onClick={(e) => { e.stopPropagation(); setRailCollapsed(c => !c); }}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        </div>
        <span className="rail-collapsed-label">Zusammenfassung</span>
        <SummaryRail username={username} accentColor={accentColor} />
      </aside>

      <div className="dock-wrap mobile-only">
        <nav className="dock" aria-label="Navigation">
          {!vpOnly && <button className={`dock-btn ${calActive ? 'on' : ''}`} onClick={() => navigate(calendarUrl)} aria-current={calActive ? 'page' : undefined}><CalleIcon name="calendar" />Kalender</button>}
          {VERTRETUNGSPLAN_ENABLED && <button className={`dock-btn ${vpActive ? 'on' : ''}`} onClick={() => navigate(vpUrl)} aria-current={vpActive ? 'page' : undefined}><CalleIcon name="plan" />Plan</button>}
          {VERTRETUNGSPLAN_ENABLED && <button className={`dock-btn ${ntfyActive ? 'on' : ''}`} onClick={() => navigate(notificationsUrl)} aria-current={ntfyActive ? 'page' : undefined}><CalleIcon name="notifications" />Mitteilungen</button>}
          {!vpOnly && <button className={`dock-btn ${setActive ? 'on' : ''}`} onClick={() => navigate(settingsUrl)} aria-current={setActive ? 'page' : undefined}><CalleIcon name="settings" />Einstellungen</button>}
        </nav>
      </div>
    </div>
  );
}
