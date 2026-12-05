import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import CalleIcon from './CalleIcon';
import CalleLogo from './CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { clearStoredSession } from '../lib/auth';
import './account-shell.css';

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
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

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
        if (!vpResponse.ok) {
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
      <aside className="account-sidebar">
        <Link className="account-brand" to={homeUrl} aria-label={vpOnly ? 'calle – Vertretungsplan' : 'calle – Kalender'}>
          <CalleLogo className="account-logo" onBg="var(--shell-bg)" />
        </Link>
        <nav className="account-nav" aria-label="Hauptnavigation">
          {accessLoaded && !vpOnly && <Link className={`account-nav-link${!vpRoute ? ' is-active' : ''}`} to={calendarUrl}><CalleIcon name="calendar" />Kalender</Link>}
          {accessLoaded && VERTRETUNGSPLAN_ENABLED && <Link className={`account-nav-link${vpNavigationActive ? ' is-active' : ''}`} to={vpUrl}><CalleIcon name="plan" />Vertretungsplan</Link>}
          {accessLoaded && VERTRETUNGSPLAN_ENABLED && !vpOnly && <Link className={`account-nav-link${notificationRoute ? ' is-active' : ''}`} to={notificationsUrl}><CalleIcon name="notifications" />Benachrichtigungen</Link>}
          {accessLoaded && !vpOnly && <Link className={`account-nav-link${location.pathname === settingsUrl || location.pathname === `/${encodedUsername}/admin` ? ' is-active' : ''}`} to={settingsUrl}><CalleIcon name="settings" />Einstellungen</Link>}
        </nav>
        <div className="account-sidebar-bottom">
          <nav className="account-legal-links" aria-label="Rechtliches">
            <Link to="/impressum">Impressum</Link>
            <Link to="/datenschutz">Datenschutzerklärung</Link>
          </nav>
          <div className="account-user-bar">
            <span className="account-user-name"><CalleIcon name="user" /><span>{username}</span></span>
            <button type="button" className="account-logout" onClick={() => void logout()} disabled={logoutBusy} aria-label="Abmelden" title="Abmelden">
              <CalleIcon name="logout" />
            </button>
          </div>
          {accountStatusError && <p className="account-logout-error" role="status">{accountStatusError}</p>}
          {logoutError && <p className="account-logout-error" role="alert">{logoutError}</p>}
        </div>
      </aside>
      <main className="account-shell-content">
        <Outlet context={{ username, vpOnly, themeMode, setThemeMode } satisfies AccountShellContext} />
      </main>
    </div>
  );
}
