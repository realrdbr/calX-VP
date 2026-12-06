import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import RequiredPin from '../components/RequiredPin';
import CalendarView from '../components/CalendarView';
import { useAccountShell } from '../components/AccountShell';
import { checkUser, fetchCurrentSession, hasActiveSession, loginUser, saveUserSettings } from '../lib/api';
import { clearStoredSession, saveStoredSession } from '../lib/auth';
import { User, UserPreferences } from '../types';

function loginUrl(username: string, next: string): string {
  const query = new URLSearchParams({ username, next });
  return `/login?${query.toString()}`;
}

export default function AccountPage() {
  const { username = '' } = useParams<{ username: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { setThemeMode, vpOnly, accessLoaded, themeMode, accentColor, setAccentColor, shellLogout } = useAccountShell();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [pageError, setPageError] = useState('');
  const requestedPath = useMemo(() => `${location.pathname}${location.search}`, [location.pathname, location.search]);

  useEffect(() => {
    let active = true;
    const verify = async () => {
      if (!accessLoaded) return;
      if (vpOnly) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setPageError('');
      try {
        const sharedSession = await fetchCurrentSession();
        const sessionUser = sharedSession?.user as User | undefined;
        const sessionUsername = sessionUser?.username;
        if (sessionUsername) {
          if (sessionUsername.toLowerCase() !== username.toLowerCase()) {
            const destination = sessionUser.status === 'VP_ONLY' ? 'vp/' : 'calendar';
            navigate(`/${encodeURIComponent(sessionUsername)}/${destination}`, { replace: true });
            return;
          }
          if (sessionUser.status === 'VP_ONLY') {
            navigate(`/${encodeURIComponent(sessionUsername)}/vp/`, { replace: true });
            return;
          }
          if (active) setUser(sessionUser);
          return;
        }

        const account = await checkUser(username);
        if (!account.exists) {
          navigate(loginUrl(username, requestedPath), { replace: true });
          return;
        }
        if (account.blocked || account.status === 'BLOCKED') {
          clearStoredSession(username);
          if (active) setIsBlocked(true);
          return;
        }
        if (account.status === 'VP_ONLY') {
          navigate(`/${encodeURIComponent(username)}/vp/`, { replace: true });
          return;
        }
        if (account.requiresPin) {
          navigate(loginUrl(username, requestedPath), { replace: true });
          return;
        }

        const result = await loginUser(username);
        if (result.user?.status === 'BLOCKED') {
          clearStoredSession(username);
          if (active) setIsBlocked(true);
          return;
        }
        saveStoredSession(username, result.sessionToken);
        if (active) setUser(result.user as User);
      } catch (reason) {
        if (active) setPageError(reason instanceof Error ? reason.message : 'Der Kalender konnte nicht geladen werden.');
      } finally {
        if (active) setLoading(false);
      }
    };
    if (!username) {
      navigate('/login', { replace: true });
      return () => { active = false; };
    }
    void verify();
    return () => { active = false; };
  }, [accessLoaded, navigate, requestedPath, username, vpOnly]);

  useEffect(() => {
    if (!user || !username) return;
    let active = true;
    let checking = false;
    const checkSession = async () => {
      if (checking || !active) return;
      checking = true;
      try {
        const sessionIsActive = await hasActiveSession();
        if (!sessionIsActive && active) {
          clearStoredSession(username);
          setUser(null);
          navigate(loginUrl(username, requestedPath), { replace: true });
        }
      } catch {
        // A temporary connection failure does not invalidate the current session.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void checkSession(), 5000);
    window.addEventListener('focus', checkSession);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', checkSession);
    };
  }, [navigate, requestedPath, user, username]);

  useEffect(() => {
    if (!user) return;
    setThemeMode(user.preferences.themeMode || 'system');
    if (
      user.courses.length === 0
      && !user.preferences.forcePinChange
      && location.pathname === `/${encodeURIComponent(username)}/calendar`
    ) {
      navigate(`/${encodeURIComponent(username)}/settings`, { replace: true });
    }
  }, [location.pathname, navigate, setThemeMode, user, username]);

  const updatePreferences = async (
    preferences: UserPreferences,
    newPin?: string,
    newCourses?: string[],
    oldPin?: string,
  ) => {
    if (!username) return;
    const updateData: Record<string, unknown> = { preferences };
    if (newPin !== undefined) {
      updateData.newPin = newPin;
      updateData.oldPin = oldPin;
      updateData.preferences = { ...preferences, forcePinChange: false };
    }
    if (newCourses !== undefined) updateData.courses = newCourses;
    const result = await saveUserSettings(username, updateData) as { sessionToken?: string; user?: User };
    if (result.sessionToken) saveStoredSession(username, result.sessionToken);
    if (result.user) setUser(result.user);
    setThemeMode(preferences.themeMode || 'system');
  };

  const logout = async () => {
    try {
      const response = await fetch(`/${encodeURIComponent(username)}/calendar/api/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('Abmelden fehlgeschlagen. Bitte erneut versuchen.');
      clearStoredSession(username);
      navigate('/login', { replace: true });
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.');
    }
  };

  if (loading) {
    return <div className="account-page-status" role="status">Konto wird geladen …</div>;
  }

  if (vpOnly) {
    if (!location.pathname.endsWith('/settings')) return <Navigate to={`/${encodeURIComponent(username)}/vp/`} replace />;
    return (
      <div className="calle-settings-page" data-theme={themeMode === 'dark' ? 'dark' : 'light'} style={{ '--cal-bg': 'var(--shell-bg)', '--cal-surface': 'var(--shell-surface)', '--cal-field': 'var(--shell-field)', '--cal-border': 'var(--shell-border)', '--cal-text': 'var(--shell-text)', '--cal-muted': 'var(--shell-muted)', '--cal-pink': accentColor } as CSSProperties}>
        <div className="calle-settings-wrap">
          <header className="calle-set-head"><div><h2>Einstellungen</h2><span className="calle-set-user">{username}</span></div></header>
          <section className="calle-set-card vp-only-settings-card">
            <div className="calle-set-intro"><h3>Erscheinungsbild</h3><p>Diese Einstellungen gelten für deinen Vertretungsplan.</p></div>
            <div className="calle-set-row"><strong>Farbmodus</strong><div className="calle-seg">
              {(['system', 'light', 'dark'] as const).map(mode => <button key={mode} type="button" className={themeMode === mode ? 'is-on' : ''} onClick={() => setThemeMode(mode)}>{mode === 'system' ? 'Auto' : mode === 'light' ? 'Hell' : 'Dunkel'}</button>)}
            </div></div>
            <label className="calle-field"><span>Akzentfarbe</span><input type="color" value={accentColor} onChange={event => setAccentColor(event.target.value)} /></label>
            <Link className="calle-primary-pill vp-only-pin-link" to={`/${encodeURIComponent(username)}/vp/pin-aendern`}>VP-PIN ändern</Link>
            <button type="button" className="calle-soft-btn vp-only-logout" onClick={() => void shellLogout()}>Abmelden</button>
          </section>
        </div>
      </div>
    );
  }

  if (isBlocked) {
    return (
      <section className="account-page-status account-blocked" role="alert">
        <h1>Konto gesperrt</h1>
        <p>Dein Account <strong>{username}</strong> wurde gesperrt. Du hast keinen Zugriff mehr auf den Kalender.</p>
        <button type="button" onClick={() => navigate('/login', { replace: true })}>Zur Anmeldung</button>
      </section>
    );
  }

  if (pageError) {
    return <div className="account-page-status" role="alert">{pageError}</div>;
  }
  if (!user) return null;
  if (!user.hasPin || user.preferences.forcePinChange) return <RequiredPin preferences={user.preferences} />;

  const page = location.pathname.endsWith('/settings') ? 'settings'
    : location.pathname.endsWith('/admin') ? 'admin' : 'calendar';
  return (
    <CalendarView
      user={user}
      page={page}
      onUpdatePreferences={updatePreferences}
      isInitialSetup={user.courses.length === 0}
      forcePinChange={!!user.preferences.forcePinChange}
      onLogout={() => void logout()}
    />
  );
}
