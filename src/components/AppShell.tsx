import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import CalleIcon from './CalleIcon';
import CalleLogo from './CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { clearStoredSession } from '../lib/auth';
import { defaultClientFeatures } from '../lib/userFeatures';
import BottomDock from './BottomDock';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AccountShellContext {
  username: string;
  vpOnly: boolean;
  themeMode: ThemeMode;
  setThemeMode: (theme: ThemeMode) => void;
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
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [accountStatusError, setAccountStatusError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [logoutBusy, setLogoutBusy] = useState(false);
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
            user?: { preferences?: { themeMode?: unknown }; status?: unknown; vpOnly?: unknown };
          };
          if (!active) return;
          const accountIsVpOnly = value.user?.status === 'VP_ONLY' || value.user?.vpOnly === true;
          setVpOnly(accountIsVpOnly);
          setAccessLoaded(true);
          const savedTheme = value.user?.preferences?.themeMode;
          if (isThemeMode(savedTheme)) setThemeModeState(savedTheme);
          return;
        }

        const vpResponse = await fetch(`${vpUrl}api/react/session`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        // The forced PIN-change state returns 428 together with the valid VP
        // session, so it must still unlock the account shell.
        if (!vpResponse.ok && vpResponse.status !== 428) {
          if (active && vpResponse.status !== 401 && vpResponse.status !== 403) {
            setAccountStatusError('Der Sitzungsstatus konnte nicht geprüft werden.');
          }
          return;
        }
        if (!active) return;
        const value = await vpResponse.json() as {
          user?: { vpOnly?: boolean };
          csrfToken?: string;
        };
        if (!active) return;
        setVpOnly(Boolean(value.user?.vpOnly));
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

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    localStorage.setItem(`calle-theme:${username}`, next);
  }, [username]);

  const homeUrl = vpOnly ? vpUrl : calendarUrl;
  const vpNavigationActive = vpRoute && (!notificationRoute || vpOnly);

  useEffect(() => {
    if (accessLoaded && vpOnly && !vpRoute) {
      navigate(vpUrl, { replace: true });
    }
  }, [accessLoaded, navigate, vpOnly, vpRoute, vpUrl]);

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
    <div className="account-shell" data-theme={isDark ? 'dark' : 'light'}>
      {/* Desktop-Sidebar (wird auf Mobile automatisch per CSS ausgeblendet) */}
      <aside className="account-sidebar" aria-label="Hauptnavigation">
        <div className="account-brand">
          <Link to={homeUrl} aria-label="calle Startseite">
            <CalleLogo className="account-logo" />
          </Link>
        </div>

        <nav className="account-nav">
          {!vpOnly && (
            <Link to={calendarUrl} className={`account-nav-link ${!vpRoute && !location.pathname.startsWith(settingsUrl) ? 'is-active' : ''}`}>
              <CalleIcon name="calendar" />
              <span>Kalender</span>
            </Link>
          )}
          {VERTRETUNGSPLAN_ENABLED && (
            <>
              <Link to={vpUrl} className={`account-nav-link ${vpNavigationActive ? 'is-active' : ''}`}>
                <CalleIcon name="plan" />
                <span>Vertretungsplan</span>
              </Link>
              <Link to={notificationsUrl} className={`account-nav-link ${notificationRoute ? 'is-active' : ''}`}>
                <CalleIcon name="notifications" />
                <span>Mitteilungen</span>
              </Link>
            </>
          )}
          {!vpOnly && (
            <Link to={settingsUrl} className={`account-nav-link ${location.pathname.startsWith(settingsUrl) ? 'is-active' : ''}`}>
              <CalleIcon name="settings" />
              <span>Einstellungen</span>
            </Link>
          )}
        </nav>

        <div className="account-sidebar-bottom">
          <div className="account-user-bar">
            <div className="account-user-name">
              <CalleIcon name="user" />
              <span>{username}</span>
            </div>
            <button type="button" className="account-logout" onClick={logout} disabled={logoutBusy} title="Abmelden" aria-label="Abmelden">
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
        <Outlet context={{ username, vpOnly, themeMode, setThemeMode } satisfies AccountShellContext} />
      </main>

      <BottomDock username={username} vpOnly={vpOnly} features={defaultClientFeatures({ vpOnly })} />
    </div>
  );
}
