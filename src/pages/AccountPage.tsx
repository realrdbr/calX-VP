import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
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
  const { setThemeMode } = useAccountShell();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [pageError, setPageError] = useState('');
  const requestedPath = useMemo(() => `${location.pathname}${location.search}`, [location.pathname, location.search]);

  useEffect(() => {
    let active = true;
    const verify = async () => {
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
  }, [navigate, requestedPath, username]);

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
