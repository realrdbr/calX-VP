import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import CalleIcon from './CalleIcon';
import CalleLogo from './CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { APP_VERSION } from '../lib/version';
import { clearStoredSession } from '../lib/auth';
import { normalizeCourseColors } from '../lib/courseColor';
import { COURSE_COLORS_CHANGE_EVENT } from '../lib/overviewRefresh';
import { applyUiPreferencesToDocument, clearUiPreferencesCookie, readUiPreferencesForUser, writeUiPreferencesCookie } from '../lib/uiPreferences';
import './account-shell.css';
import { clearCalendarDataCaches, exitAdminMode, fetchAdminMode, fetchCurrentSession, invalidateCurrentSessionCache, markOnboardingDone } from '../lib/api';
import { stopFeatureTour, useFeatureTourState } from '../lib/featureTour';
import FeatureTour from './FeatureTour';
import BottomDock from './BottomDock';
import DailyOverview from './DailyOverview';
import ExtrasMenu from './ExtrasMenu';
import LegalLinks from './LegalLinks';
import { LogOut, Shield } from 'lucide-react';
import type { UserFeatures } from '../types';
import {
  defaultClientFeatures,
  getAccountHomePath,
  isFeatureEnabled,
  normalizeUserFeatures,
  requiredFeatureForAccountPath,
} from '../lib/userFeatures';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AccountShellContext {
  username: string;
  className: string;
  vpOnly: boolean;
  themeMode: ThemeMode;
  setThemeMode: (theme: ThemeMode) => void;
  setAccentColor: (color: string) => void;
  accessLoaded: boolean;
  accentColor: string;
  csrfToken: string;
  vpBlockMode: boolean;
  vpShowTimes: boolean;
  courseColors: Record<string, string>;
  features: UserFeatures;
  setVPDisplayPreferences: (blockMode: boolean, showTimes: boolean) => void;
  refreshSession: () => Promise<boolean>;
  shellLogout: () => Promise<void>;
}

export function useAccountShell(): AccountShellContext {
  return useOutletContext<AccountShellContext>();
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

const RAIL_AUTO_COLLAPSE_QUERY = '(max-width: 1399px)';

export default function AccountShell() {
  const { username = '' } = useParams<{ username: string }>();
  const location = useLocation();
  const activeTour = useFeatureTourState();
  const navigate = useNavigate();
  const encodedUsername = encodeURIComponent(username);
  const cookieUiPrefs = useMemo(() => readUiPreferencesForUser(username), [username]);
  const [vpOnly, setVpOnly] = useState(false);
  const [features, setFeatures] = useState<UserFeatures>(() => defaultClientFeatures());
  const [className, setClassName] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminModeActive, setAdminModeActive] = useState(false);
  const [adminModeExpiresAt, setAdminModeExpiresAt] = useState<number | null>(null);
  const [adminClock, setAdminClock] = useState(Date.now());
  const [planHoverOpen, setPlanHoverOpen] = useState(false);
  const [settingsHoverOpen, setSettingsHoverOpen] = useState(false);
  const planHoverTimer = useRef<number | null>(null);
  const setHoverTimer = useRef<number | null>(null);
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [accountVerified, setAccountVerified] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [vpBlockMode, setVpBlockMode] = useState(() => cookieUiPrefs?.vpBlockMode ?? true);
  const [vpShowTimes, setVpShowTimes] = useState(() => cookieUiPrefs?.vpShowTimes ?? false);
  const [courseColors, setCourseColors] = useState<Record<string, string>>({});
  const [accountStatusError, setAccountStatusError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [accentColor, setAccentColor] = useState(() => {
    if (cookieUiPrefs?.accentColor) return cookieUiPrefs.accentColor;
    const saved = localStorage.getItem(`calle-accent:${username}`);
    return saved && /^#[0-9a-f]{6}$/i.test(saved) ? saved : '#f42b6a';
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => {
    if (cookieUiPrefs?.themeMode) return cookieUiPrefs.themeMode;
    const saved = localStorage.getItem(`calle-theme:${username}`);
    return isThemeMode(saved) ? saved : 'system';
  });
  const [railCollapsed, setRailCollapsed] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia(RAIL_AUTO_COLLAPSE_QUERY).matches
  );
  const [desktopRail, setDesktopRail] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(min-width: 901px)').matches
  );

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);

  const calendarUrl = `/${encodedUsername}/calendar`;
  const vpUrl = `/${encodedUsername}/vp/`;
  const notificationsUrl = `/${encodedUsername}/vp/abos`;
  const settingsUrl = `/${encodedUsername}/settings`;
  const accountSettingsRoute = location.pathname.startsWith(settingsUrl);
  const notesRoute = location.pathname === `/${encodedUsername}/notes` || location.pathname.startsWith(`/${encodedUsername}/notes/`);
  const converterRoute = location.pathname === `/${encodedUsername}/converter` || location.pathname.startsWith(`/${encodedUsername}/converter/`);
  const backgroundRoute = ['background', 'background-remover', 'hintergrund'].some(route =>
    location.pathname === `/${encodedUsername}/${route}` || location.pathname.startsWith(`/${encodedUsername}/${route}/`));
  const vpRoute = useMemo(() => location.pathname.startsWith(`/${encodedUsername}/vp`), [encodedUsername, location.pathname]);
  const notificationRoute = location.pathname.startsWith(notificationsUrl);
  const calActive = !vpRoute && !notesRoute && !converterRoute && !backgroundRoute && !location.pathname.startsWith(settingsUrl) && !location.pathname.startsWith(`/${encodedUsername}/admin`);
  const vpActive = vpRoute && !notificationRoute;
  const ntfyActive = notificationRoute;
  const setActive = location.pathname.startsWith(settingsUrl) || location.pathname.startsWith(`/${encodedUsername}/admin`);
  const vpWeekValue = vpRoute ? new URLSearchParams(location.search).get('woche') : null;
  const vpWeekQuery = vpWeekValue ? `?woche=${encodeURIComponent(vpWeekValue)}` : '';
  const vpClassesActive = location.pathname === `${vpUrl}plan`
    || location.pathname.replace(/\/+$/, '') === vpUrl.replace(/\/+$/, '');

  useEffect(() => {
    let active = true;
    setAccessLoaded(false);
    setAccountVerified(false);
    setAccountStatusError('');
    const loadAccount = async () => {
      try {
        const calendarSession = await fetchCurrentSession() as { user?: { className?: unknown; preferences?: { themeMode?: unknown; accentColor?: unknown; vpBlockMode?: unknown; vpShowTimes?: unknown; courseColors?: unknown }; status?: unknown; vpOnly?: unknown; isAdmin?: unknown; features?: unknown } } | null;
        if (calendarSession?.user) {
          const value = calendarSession;
          if (!active) return;
          const calendarVpOnly = value.user?.status === 'VP_ONLY' || value.user?.vpOnly === true;
          setVpOnly(calendarVpOnly);
          setFeatures(normalizeUserFeatures(value.user?.features, defaultClientFeatures({ vpOnly: calendarVpOnly })));
          setClassName(typeof value.user?.className === 'string' ? value.user.className : '');
          setIsAdmin(value.user?.status === 'ADMIN' || value.user?.isAdmin === true);
          setAccountVerified(true);
          setAccessLoaded(true);
          const savedTheme = value.user?.preferences?.themeMode;
          if (isThemeMode(savedTheme)) setThemeModeState(savedTheme);
          if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColor(value.user.preferences.accentColor);
          if (typeof value.user?.preferences?.vpBlockMode === 'boolean') setVpBlockMode(value.user.preferences.vpBlockMode);
          if (typeof value.user?.preferences?.vpShowTimes === 'boolean') setVpShowTimes(value.user.preferences.vpShowTimes);
          setCourseColors(normalizeCourseColors(value.user?.preferences?.courseColors));
          return;
        }
        const vpResponse = await fetch(`${vpUrl}api/react/session`, { credentials: 'same-origin', cache: 'no-store' });
        if (!vpResponse.ok && vpResponse.status !== 428) {
          if (active) {
            if (vpResponse.status !== 401 && vpResponse.status !== 403) setAccountStatusError('Der Sitzungsstatus konnte nicht geprüft werden.');
            // No session/features known: keep every menu empty instead of
            // flashing default entries before the redirect to login.
            setFeatures({ vp: false, calendar: false, notify: false, notes: false, converter: false, background: false });
            setAccessLoaded(true);
          }
          return;
        }
        if (!active) return;
        const value = await vpResponse.json() as { user?: { className?: unknown; vpOnly?: boolean; preferences?: { accentColor?: unknown }; displayPreferences?: { vpBlockMode?: unknown; vpShowTimes?: unknown }; courseColors?: unknown; isAdmin?: boolean; status?: string; features?: unknown }; csrfToken?: string };
        if (!active) return;
        const vpSessionVpOnly = Boolean(value.user?.vpOnly);
        setVpOnly(vpSessionVpOnly);
        setFeatures(normalizeUserFeatures(value.user?.features, defaultClientFeatures({ vpOnly: vpSessionVpOnly })));
        setClassName(typeof value.user?.className === 'string' ? value.user.className : '');
        setIsAdmin(value.user?.isAdmin === true || value.user?.status === 'ADMIN');
        if (typeof value.user?.preferences?.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.user.preferences.accentColor)) setAccentColor(value.user.preferences.accentColor);
        if (typeof value.user?.displayPreferences?.vpBlockMode === 'boolean') setVpBlockMode(value.user.displayPreferences.vpBlockMode);
        if (typeof value.user?.displayPreferences?.vpShowTimes === 'boolean') setVpShowTimes(value.user.displayPreferences.vpShowTimes);
        setCourseColors(normalizeCourseColors(value.user?.courseColors));
        setAccountVerified(true);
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
    const media = window.matchMedia(RAIL_AUTO_COLLAPSE_QUERY);
    const update = () => setRailCollapsed(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 901px)');
    const update = () => setDesktopRail(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const onCourseColors = (event: Event) => {
      const detail = (event as CustomEvent<{ courseColors?: unknown }>).detail;
      setCourseColors(normalizeCourseColors(detail?.courseColors));
    };
    window.addEventListener(COURSE_COLORS_CHANGE_EVENT, onCourseColors);
    return () => window.removeEventListener(COURSE_COLORS_CHANGE_EVENT, onCourseColors);
  }, []);

  useEffect(() => {
    if (!isAdmin || vpOnly) {
      setAdminModeActive(false);
      setAdminModeExpiresAt(null);
      return;
    }
    let active = true;
    void fetchAdminMode().then(status => {
      if (!active) return;
      setAdminModeActive(status.active);
      setAdminModeExpiresAt(status.active ? status.expiresAt : null);
      window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: status.active, expiresAt: status.expiresAt } }));
    }).catch(() => {
      if (active) {
        setAdminModeActive(false);
        setAdminModeExpiresAt(null);
      }
    });
    return () => { active = false; };
  }, [isAdmin, vpOnly]);

  useEffect(() => {
    const onAdminModeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; expiresAt?: number }>).detail;
      setAdminModeActive(detail?.active === true);
      setAdminModeExpiresAt(detail?.active && typeof detail.expiresAt === 'number' ? detail.expiresAt : null);
    };
    window.addEventListener('calle-admin-mode-change', onAdminModeChange);
    return () => window.removeEventListener('calle-admin-mode-change', onAdminModeChange);
  }, []);

  useEffect(() => {
    if (!adminModeActive) return;
    const timer = window.setInterval(() => setAdminClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [adminModeActive]);

  useEffect(() => {
    if (!adminModeActive || adminModeExpiresAt === null || adminClock < adminModeExpiresAt) return;
    setAdminModeActive(false);
    setAdminModeExpiresAt(null);
    window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
  }, [adminClock, adminModeActive, adminModeExpiresAt]);

  useEffect(() => {
    if (!adminModeActive) return;
    const endWhenHidden = () => {
      if (document.visibilityState !== 'hidden') return;
      void exitAdminMode().then(() => {
        setAdminModeActive(false);
        setAdminModeExpiresAt(null);
        window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
      }).catch(() => undefined);
    };
    document.addEventListener('visibilitychange', endWhenHidden);
    return () => document.removeEventListener('visibilitychange', endWhenHidden);
  }, [adminModeActive]);

  const leaveAdminMode = useCallback(async () => {
    try {
      await exitAdminMode();
      setAdminModeActive(false);
      setAdminModeExpiresAt(null);
      setAccountStatusError('');
      window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
    } catch (reason) {
      setAccountStatusError(reason instanceof Error ? reason.message : 'Admin-Modus konnte nicht beendet werden.');
    }
  }, []);

  const adminCountdownLabel = adminModeActive && adminModeExpiresAt !== null
    ? `${Math.floor(Math.max(0, adminModeExpiresAt - adminClock) / 60_000)}:${String(Math.floor(Math.max(0, adminModeExpiresAt - adminClock) / 1000) % 60).padStart(2, '0')}`
    : null;

  useEffect(() => {
    setPlanHoverOpen(false); setSettingsHoverOpen(false);
    if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
    if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current);
    planHoverTimer.current = null; setHoverTimer.current = null;
  }, [location.pathname]);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    localStorage.setItem(`calle-theme:${username}`, next);
    localStorage.setItem('calle-theme', next);
  }, [username]);

  useEffect(() => {
    try {
      localStorage.setItem(`calle-theme:${username}`, themeMode);
      localStorage.setItem('calle-theme', themeMode);
      localStorage.setItem(`calle-accent:${username}`, accentColor);
      localStorage.setItem('calle-accent', accentColor);
    } catch { /* localStorage nicht verfügbar */ }
  }, [accentColor, themeMode, username]);

  useEffect(() => {
    const snapshot = {
      username: username.toLocaleLowerCase(),
      themeMode,
      accentColor,
      vpBlockMode,
      vpShowTimes,
    };
    applyUiPreferencesToDocument(snapshot);
    if (accessLoaded && accountVerified) writeUiPreferencesCookie(snapshot);
  }, [accessLoaded, accountVerified, accentColor, themeMode, username, vpBlockMode, vpShowTimes]);

  const setVPDisplayPreferences = useCallback((blockMode: boolean, showTimes: boolean) => {
    setVpBlockMode(blockMode);
    setVpShowTimes(showTimes);
  }, []);

  // Menus and routes stay empty until the session/feature state is known,
  // so nothing is shown briefly that later has to disappear again.
  const vpFeatureEnabled = accessLoaded && isFeatureEnabled('vp', features, vpOnly);
  const notifyFeatureEnabled = accessLoaded && isFeatureEnabled('notify', features, vpOnly);
  const calendarFeatureEnabled = accessLoaded && isFeatureEnabled('calendar', features, vpOnly);
  const homeUrl = getAccountHomePath(username, features, VERTRETUNGSPLAN_ENABLED, vpOnly);
  const requiredRouteFeature = requiredFeatureForAccountPath(username, location.pathname);
  const routeBlocked = accessLoaded && requiredRouteFeature !== null
    && !isFeatureEnabled(requiredRouteFeature, features, vpOnly);

  const handleTourClose = useCallback(() => {
    const finishedVariant = activeTour?.variant ?? (vpOnly ? 'vp' : 'calendar');
    stopFeatureTour();
    navigate(finishedVariant === 'vp' && vpFeatureEnabled ? vpUrl : calendarFeatureEnabled ? calendarUrl : homeUrl);
    if (finishedVariant === 'vp') {
      const body = new URLSearchParams();
      if (csrfToken) body.set('csrf_token', csrfToken);
      void fetch(`${vpUrl}api/react/onboarding-done`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      }).catch(() => undefined);
    } else {
      void markOnboardingDone().catch(() => undefined);
    }
  }, [activeTour, calendarFeatureEnabled, calendarUrl, csrfToken, homeUrl, navigate, vpFeatureEnabled, vpOnly, vpUrl]);

  const refreshSession = useCallback(async () => {
    try {
      const response = await fetch(`${vpUrl}api/react/session`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return false;
      const value = await response.json() as { csrfToken?: unknown };
      if (typeof value.csrfToken !== 'string') return false;
      setCsrfToken(value.csrfToken);
      return true;
    } catch {
      return false;
    }
  }, [vpUrl]);

  const logout = useCallback(async () => {
    if (logoutBusy) return;
    setLogoutBusy(true); setLogoutError('');
    try {
      if (csrfToken) {
        const response = await fetch(`${vpUrl}api/react/logout`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, credentials: 'same-origin', body: new URLSearchParams({ csrf_token: csrfToken }) });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen.');
      } else {
        const response = await fetch(`${calendarUrl}/api/logout`, { method: 'POST', credentials: 'same-origin' });
        if (!response.ok) throw new Error('Abmelden fehlgeschlagen.');
      }
      invalidateCurrentSessionCache();
      clearCalendarDataCaches();
      clearStoredSession(username);
      clearUiPreferencesCookie();
      applyUiPreferencesToDocument(null);
      navigate('/login', { replace: true });
    } catch (reason) { setLogoutError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.'); }
    finally { setLogoutBusy(false); }
  }, [calendarUrl, csrfToken, logoutBusy, navigate, username, vpUrl]);

  const accountShellContext = useMemo<AccountShellContext>(() => ({
    username, className, vpOnly, themeMode, setThemeMode, setAccentColor, accessLoaded, accentColor,
    csrfToken, vpBlockMode, vpShowTimes, courseColors, features, setVPDisplayPreferences, refreshSession,
    shellLogout: logout,
  }), [accessLoaded, accentColor, className, courseColors, csrfToken, features, logout, refreshSession, setThemeMode, setVPDisplayPreferences, themeMode, username, vpBlockMode, vpShowTimes, vpOnly]);

  if (routeBlocked) return <Navigate to={homeUrl} replace />;

  const mobilePageTitle = accountSettingsRoute
    ? 'Optionen'
    : converterRoute ? 'Dateikonverter'
    : backgroundRoute ? 'Hintergrundentferner'
    : notesRoute ? 'Notizen'
    : location.pathname.startsWith(`/${encodedUsername}/admin`) ? 'Admin'
      : location.pathname.startsWith(`${vpUrl}abos`) ? 'Mitteilungen'
        : location.pathname.startsWith(`${vpUrl}pin-aendern`) ? 'PIN ändern'
          : vpRoute
            ? (location.pathname.endsWith('/lehrer') ? 'Lehrerplan'
              : location.pathname.endsWith('/raeume') ? 'Räume' : 'Stundenplan')
            : 'Kalender';

  return (
    <div className="app-shell" data-theme={isDark ? 'dark' : 'light'} style={{ '--accent': accentColor, '--accent-h': accentColor, '--edge': accentColor, '--cal-pink': accentColor } as CSSProperties}>
      {/* DESKTOP SIDEBAR */}
      <aside className="side desktop-only">
        <div className="brand">
          <Link to={homeUrl} aria-label="calle Startseite">
            <CalleLogo className="logo" />
          </Link>
        </div>
        <nav className="side-nav" onMouseLeave={() => {
          if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
          planHoverTimer.current = null;
          setPlanHoverOpen(false);
        }}>
          {accessLoaded && (<>
          {calendarFeatureEnabled && (
            <div className="nav-group">
              <Link to={calendarUrl} className={`nav-btn ${calActive ? 'on' : ''}`}>
                <CalleIcon name="calendar" />Kalender
              </Link>
            </div>
          )}
          {vpFeatureEnabled && (
            <div className="nav-group"
              onMouseEnter={() => {
                if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
                planHoverTimer.current = window.setTimeout(() => setPlanHoverOpen(true), 260);
              }}
              onMouseLeave={() => {
                if (planHoverTimer.current !== null) window.clearTimeout(planHoverTimer.current);
                planHoverTimer.current = null;
              }}>
              <Link to={vpUrl} className={`nav-btn ${vpActive ? 'on' : ''}`}>
                <CalleIcon name="plan" />Vertretungsplan
              </Link>
              <div className={`sub-nav ${vpActive || planHoverOpen ? 'open' : ''}`}>
                <Link to={`${vpUrl}${vpWeekQuery}`} className={vpClassesActive ? 'on' : ''}>Klassen</Link>
                <Link to={`${vpUrl}lehrer${vpWeekQuery}`} className={location.pathname.endsWith('/lehrer') ? 'on' : ''}>Lehrkräfte</Link>
                <Link to={`${vpUrl}raeume${vpWeekQuery}`} className={location.pathname.endsWith('/raeume') ? 'on' : ''}>Räume</Link>
              </div>
            </div>
          )}
          {notifyFeatureEnabled && (
            <div className="nav-group">
              <Link to={notificationsUrl} className={`nav-btn ${ntfyActive ? 'on' : ''}`}>
                <CalleIcon name="notifications" />Mitteilungen
              </Link>
            </div>
          )}
          {isAdmin && !vpOnly ? (
            <div className="nav-group"
              onMouseEnter={() => { if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current); setHoverTimer.current = window.setTimeout(() => setSettingsHoverOpen(true), 170); }}
              onMouseLeave={() => { if (setHoverTimer.current !== null) window.clearTimeout(setHoverTimer.current); setHoverTimer.current = null; setSettingsHoverOpen(false); }}>
              <Link to={settingsUrl} className={`nav-btn ${setActive ? 'on' : ''}`}>
                <CalleIcon name="settings" />Optionen
              </Link>
              <div className={`sub-nav ${setActive || settingsHoverOpen || adminModeActive ? 'open' : ''}`}>
                <Link to={settingsUrl} className={!location.pathname.startsWith(`/${encodedUsername}/admin`) ? 'on' : ''}>Allgemein</Link>
                <div className="admin-subnav-row">
                  <Link to={`/${encodedUsername}/admin`} className={`admin-subnav-link${location.pathname.startsWith(`/${encodedUsername}/admin`) ? ' on' : ''}`} title="Admin-Menü">
                    <Shield aria-hidden="true" />
                    <span>Admin-Menü</span>
                    {adminModeActive && adminCountdownLabel && <small>{adminCountdownLabel}</small>}
                  </Link>
                  {adminModeActive && <button type="button" className="admin-subnav-exit" onClick={() => void leaveAdminMode()} aria-label="Admin-Modus beenden" title="Admin-Modus beenden"><LogOut aria-hidden="true" /></button>}
                </div>
              </div>
            </div>
          ) : (
            <div className="nav-group">
              <Link to={settingsUrl} className={`nav-btn ${setActive ? 'on' : ''}`}>
                <CalleIcon name="settings" />Optionen
              </Link>
            </div>
          )}
          </>)}
        </nav>
        <div className="side-bottom">
          {accessLoaded && <ExtrasMenu username={username} features={features} />}
          <div className="user-bar">
            <button className="user-btn">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              <span>{username}</span>
            </button>
            <button className="logout-btn" onClick={logout} disabled={logoutBusy} title="Abmelden" aria-label="Abmelden">
              <CalleIcon name="logout" />
            </button>
          </div>
          {logoutError && <p style={{color:'#9d174d',fontSize:12,margin:0}}>{logoutError}</p>}
          <div className="foot">
            <LegalLinks themeMode={isDark ? 'dark' : 'light'} />
          </div>
        </div>
      </aside>

      {/* MOBILE HEADER */}
      <header className="mobile-top mobile-only">
        <Link to={homeUrl} aria-label="calle Startseite"><CalleLogo className="logo" /></Link>
        <div className="mobile-page-heading">
          <span className="mobile-page-title">{accessLoaded ? mobilePageTitle : ''}</span>
          {accessLoaded && accountSettingsRoute && <small className="mobile-page-version">{APP_VERSION}</small>}
        </div>
      </header>

      {/* MAIN CONTENT */}
      <main className="app-main">
        {accountStatusError && <div style={{padding:'8px 16px',color:'#9d174d',fontSize:13,fontWeight:600}}>{accountStatusError}</div>}
        {accessLoaded ? (
          <Outlet context={accountShellContext} />
        ) : (
          <div className="calle-loading" role="status">calle lädt …</div>
        )}
      </main>

      {/* RIGHT RAIL (Desktop) */}
      {accessLoaded && !notesRoute && desktopRail && (calendarFeatureEnabled || vpFeatureEnabled) && (
        <aside className={`rail desktop-only ${railCollapsed ? 'collapsed' : ''}`} onClick={() => { if (railCollapsed) setRailCollapsed(false); }}>
          <div className="rail-head">
            <span className="rail-title">Zusammenfassung</span>
            <button className="rail-toggle" aria-expanded={!railCollapsed} title="Ein-/ausblenden" onClick={(e) => { e.stopPropagation(); setRailCollapsed(c => !c); }}>
              <svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>
            </button>
          </div>
          <span className="rail-collapsed-label">Zusammenfassung</span>
          <div className="rail-body" id="railBody">
            {accessLoaded && <DailyOverview vpOnly={vpOnly} vpEnabled={vpFeatureEnabled} calendarEnabled={calendarFeatureEnabled} blockMode={vpBlockMode} courseColors={courseColors} />}
          </div>
        </aside>
      )}

      {/* MOBILE BOTTOM DOCK */}
      {accessLoaded && <div className="dock-wrap mobile-only">
        <BottomDock
          username={username}
          vpOnly={vpOnly}
          features={features}
          isAdmin={isAdmin}
          adminModeActive={adminModeActive}
          adminCountdownLabel={adminCountdownLabel}
          onExitAdmin={() => void leaveAdminMode()}
        />
      </div>}
      {activeTour && accessLoaded
        && activeTour.username === username.toLocaleLowerCase()
        && ((activeTour.variant === 'calendar' && calendarFeatureEnabled) || (activeTour.variant === 'vp' && vpFeatureEnabled)) && (
        <FeatureTour
          variant={activeTour.variant}
          username={username}
          mode="tour"
          onClose={handleTourClose}
        />
      )}
    </div>
  );
}
