import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { LogOut, ShieldCheck } from 'lucide-react';
import CalleIcon from './CalleIcon';
import CalleLogo from './CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { clearStoredSession } from '../lib/auth';
import BottomDock from './BottomDock';
import { exitAdminMode, fetchAdminMode } from '../lib/api';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AccountShellContext {
  username: string;
  vpOnly: boolean;
  accessLoaded: boolean;
  themeMode: ThemeMode;
  accentColor: string;
  setThemeMode: (theme: ThemeMode) => void;
  setAccentColor: (color: string) => void;
  shellLogout: () => Promise<void>;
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
  const planHoverTimer = useRef<number | null>(null);
  const [adminModeExpiresAt, setAdminModeExpiresAt] = useState<number | null>(null);
  const [adminClock, setAdminClock] = useState(Date.now());
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [accountStatusError, setAccountStatusError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [accentColor, setAccentColorState] = useState(() => {
    const saved = localStorage.getItem(`calle-accent:${username}`);
    return saved && /^#[0-9a-f]{6}$/i.test(saved) ? saved : '#f42b6a';
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(`calle-theme:${username}`);
    return isThemeMode(saved) ? saved : 'system';
  });

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);
  const calendarUrl = `/${encodedUsername}/calendar`;
  const vpUrl = `/${encodedUsername}/vp/`;
  const notificationsUrl = `/${encodedUsername}/vp/abos`;
  const settingsUrl = `/${encodedUsername}/settings`;
  const vpRoute = useMemo(() => location.pathname.startsWith(`/${encodedUsername}/vp`), [encodedUsername, location.pathname]);
  const notificationRoute = location.pathname.startsWith(notificationsUrl);

  useEffect(() => {
    let active = true;
    setAccessLoaded(false);
    setAccountStatusError('');
    const loadAccount = async () => {
      try {
        const calendarResponse = await fetch(`${calendarUrl}/api/session`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (calendarResponse.ok) {
          const value = await calendarResponse.json() as {
            user?: { preferences?: { themeMode?: unknown; accentColor?: unknown }; status?: unknown; vpOnly?: unknown; isAdmin?: unknown };
          };
          if (!active) return;
          const accountIsVpOnly = value.user?.status === 'VP_ONLY' || value.user?.vpOnly === true;
          setVpOnly(accountIsVpOnly);
          setIsAdmin(value.user?.status === 'ADMIN' || value.user?.isAdmin === true);
          setAccessLoaded(true);
          const savedTheme = value.user?.preferences?.themeMode;
          if (isThemeMode(savedTheme)) setThemeModeState(savedTheme);
          if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColorState(value.user.preferences.accentColor);
          return;
        }

        const vpResponse = await fetch(`${vpUrl}api/react/session`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        // A VP-only account that must replace its temporary PIN gets 428 with
        // its authenticated session payload. Treat that as a valid session so
        // the shell (and its VP settings) can finish loading.
        if (!vpResponse.ok && vpResponse.status !== 428) {
          if (active && (vpResponse.status === 401 || vpResponse.status === 403)) setAccessLoaded(true);
          if (active && vpResponse.status !== 401 && vpResponse.status !== 403) {
            setAccountStatusError('Der Sitzungsstatus konnte nicht geprüft werden.');
          }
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
        if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColorState(value.user.preferences.accentColor);
        setAccessLoaded(true);
        if (typeof value.csrfToken === 'string') setCsrfToken(value.csrfToken);
      } catch (reason) {
        if (active) {
          setAccountStatusError(reason instanceof Error ? reason.message : 'Der Sitzungsstatus konnte nicht geprüft werden.');
        }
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
    if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
    planHoverTimer.current = null;
  }, [location.pathname]);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    localStorage.setItem(`calle-theme:${username}`, next);
  }, [username]);

  const setAccentColor = useCallback((next: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(next)) return;
    setAccentColorState(next);
    localStorage.setItem(`calle-accent:${username}`, next);
  }, [username]);

  const refreshAdminMode = useCallback(async () => {
    if (!isAdmin) {
      setAdminModeExpiresAt(null);
      return;
    }
    try {
      const state = await fetchAdminMode();
      setAdminModeExpiresAt(state.active ? state.expiresAt : null);
    } catch {
      setAdminModeExpiresAt(null);
    }
  }, [isAdmin]);

  useEffect(() => {
    void refreshAdminMode();
    const onModeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; expiresAt?: number }>).detail;
      setAdminModeExpiresAt(detail?.active && typeof detail.expiresAt === 'number' ? detail.expiresAt : null);
    };
    window.addEventListener('calle-admin-mode-change', onModeChange);
    return () => {
      window.removeEventListener('calle-admin-mode-change', onModeChange);
    };
  }, [refreshAdminMode]);

  useEffect(() => {
    if (adminModeExpiresAt === null) return;
    const poll = window.setInterval(() => void refreshAdminMode(), 30_000);
    const tick = window.setInterval(() => setAdminClock(Date.now()), 1000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [adminModeExpiresAt, refreshAdminMode]);

  const openAdminMenu = () => navigate(`/${encodedUsername}/admin`);
  const endAdminMode = async () => {
    try {
      await exitAdminMode();
      setAdminModeExpiresAt(null);
      window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
      navigate(settingsUrl);
    } catch (reason) {
      setLogoutError(reason instanceof Error ? reason.message : 'Admin-Modus konnte nicht beendet werden.');
    }
  };

  const adminCountdown = adminModeExpiresAt === null
    ? null
    : Math.max(0, Math.ceil((adminModeExpiresAt - adminClock) / 1000));
  const adminCountdownLabel = adminCountdown === null
    ? null
    : `${Math.floor(adminCountdown / 60)}:${String(adminCountdown % 60).padStart(2, '0')}`;

  const homeUrl = vpOnly ? vpUrl : calendarUrl;
  const settingsRoute = location.pathname.startsWith(settingsUrl);
  const vpNavigationActive = vpRoute && !notificationRoute;
  const vpSubpagesActive = vpRoute && !notificationRoute;

  useEffect(() => {
    if (accessLoaded && vpOnly && !vpRoute && !settingsRoute) {
      navigate(vpUrl, { replace: true });
    }
  }, [accessLoaded, navigate, settingsRoute, vpOnly, vpRoute, vpUrl]);

  const logout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError('');
    try {
      if (csrfToken) {
        const response = await fetch(`${vpUrl}api/react/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          credentials: 'same-origin',
          body: new URLSearchParams({ csrf_token: csrfToken }),
        });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen. Bitte erneut versuchen.');
      } else {
        const response = await fetch(`${calendarUrl}/api/logout`, {
          method: 'POST',
          credentials: 'same-origin',
        });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen. Bitte erneut versuchen.');
      }
      clearStoredSession(username);
      navigate('/login', { replace: true });
    } catch (reason) {
      setLogoutError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.');
    } finally {
      setLogoutBusy(false);
    }
  };

  return (
    <div className={`account-shell${vpRoute ? ' is-vp-route' : ''}`} data-theme={isDark ? 'dark' : 'light'} style={{ '--cal-pink': accentColor, '--cal-pink-hover': accentColor, '--cal-edge': accentColor, '--legal-accent': accentColor } as CSSProperties}>
      <aside className="account-sidebar" aria-label="Hauptnavigation">
        <div className="account-brand">
          <Link to={homeUrl} aria-label="calle Startseite">
            <CalleLogo className="account-logo" />
          </Link>
        </div>

        <nav className="account-nav" onMouseLeave={() => {
          if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
          planHoverTimer.current = null;
          setPlanHoverOpen(false);
        }}>
          {accessLoaded && !vpOnly && (
            <Link
              to={calendarUrl}
              className={`account-nav-link ${!vpRoute && !location.pathname.startsWith(settingsUrl) ? 'is-active' : ''}`}
            >
              <CalleIcon name="calendar" />
              <span>Kalender</span>
            </Link>
          )}
          {VERTRETUNGSPLAN_ENABLED && (
            <>
              <div
                className={`account-plan-nav${vpSubpagesActive ? ' is-open' : ''}${planHoverOpen ? ' is-hovered' : ''}`}
                onMouseEnter={() => {
                  if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
                  planHoverTimer.current = window.setTimeout(() => setPlanHoverOpen(true), 170);
                }}
              >
                <Link
                  to={vpUrl}
                  className={`account-nav-link ${vpNavigationActive ? 'is-active' : ''}`}
                >
                  <CalleIcon name="plan" />
                  <span>Vertretungsplan</span>
                </Link>
                <div className="account-plan-subnav" aria-label="Vertretungsplan-Unterseiten">
                  <Link to={vpUrl} aria-current={location.pathname === vpUrl || location.pathname === `${vpUrl}plan` ? 'page' : undefined}>Klassen</Link>
                  <Link to={`${vpUrl}lehrer`} aria-current={location.pathname.endsWith('/lehrer') ? 'page' : undefined}>Lehrkräfte</Link>
                  <Link to={`${vpUrl}raeume`} aria-current={location.pathname.endsWith('/raeume') ? 'page' : undefined}>Räume</Link>
                </div>
              </div>
              <Link
                to={notificationsUrl}
                className={`account-nav-link ${notificationRoute ? 'is-active' : ''}`}
              >
                <CalleIcon name="notifications" />
                <span>Mitteilungen</span>
              </Link>
            </>
          )}
          <div className={`account-settings-nav${settingsRoute || location.pathname.startsWith(`/${encodedUsername}/admin`) || adminModeExpiresAt !== null ? ' is-open' : ''}`}>
              <Link
                to={settingsUrl}
                className={`account-nav-link ${settingsRoute || location.pathname.startsWith(`/${encodedUsername}/admin`) ? 'is-active' : ''}`}
              >
                <CalleIcon name="settings" />
                <span>Einstellungen</span>
              </Link>
              {isAdmin && !vpOnly && (
                <div className="admin-nav-reveal">
                  <button type="button" className="admin-nav-open" onClick={openAdminMenu}>
                    <ShieldCheck aria-hidden="true" />
                    <span>{adminModeExpiresAt === null ? 'Admin-Menü' : 'Admin-Einstellungen'}</span>
                    {adminCountdownLabel !== null && <small aria-label={`Noch ${adminCountdownLabel} Minuten`}>{adminCountdownLabel}</small>}
                  </button>
                  {adminModeExpiresAt !== null && (
                    <button type="button" className="admin-nav-exit" onClick={() => void endAdminMode()} aria-label="Admin-Modus abmelden" title="Admin-Modus beenden">
                      <LogOut aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
          </div>
        </nav>

        <div className="account-sidebar-bottom">
          <div className="account-user-bar">
            <div className="account-user-name">
              <CalleIcon name="user" />
              <span>{username}</span>
            </div>
            <button
              type="button"
              className="account-logout"
              onClick={logout}
              disabled={logoutBusy}
              title="Abmelden"
              aria-label="Abmelden"
            >
              <CalleIcon name="logout" />
            </button>
          </div>
          {logoutError && <p className="account-logout-error">{logoutError}</p>}
          <div className="account-legal-links">
            <Link to="/info">Info</Link>
            <Link to="/impressum">Impressum</Link>
            <Link to="/datenschutz">Datenschutzerklärung</Link>
          </div>
        </div>
      </aside>

      <main className="account-shell-content">
        {accountStatusError && <p className="account-logout-error">{accountStatusError}</p>}
        <Outlet context={{ username, vpOnly, accessLoaded, themeMode, accentColor, setThemeMode, setAccentColor, shellLogout: logout } satisfies AccountShellContext} />
      </main>

      <BottomDock
        username={username}
        vpOnly={vpOnly || !accessLoaded}
        isAdmin={isAdmin}
        adminModeActive={adminModeExpiresAt !== null}
        adminCountdownLabel={adminCountdownLabel}
        onExitAdmin={() => void endAdminMode()}
      />
    </div>
  );
}
