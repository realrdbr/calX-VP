import RequiredPin from '../components/RequiredPin';
import { useState, useEffect, FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { checkUser, loginUser, loginWithSessionToken, fetchCurrentSession, fetchLoginLockSeconds, hasActiveSession, logoutSession, saveUserSettings } from '../lib/api';
import { getStoredSession, saveStoredSession, clearStoredSession } from '../lib/auth';
import CalendarView from '../components/CalendarView';
import AuthFooter from '../components/AuthFooter';
import LoginLockNotice from '../components/LoginLockNotice';
import CalleLogo from '../components/CalleLogo';
import { User } from '../types';
import { Lock, ArrowLeft, ArrowRight, AlertCircle } from 'lucide-react';

export default function UserDashboard() {
  const { username } = useParams<{ username: string }>();
  const navigate = useNavigate();
  const openSettings = new URLSearchParams(window.location.search).get('settings') === '1';

  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  
  // PIN Verification State
  const [needsPin, setNeedsPin] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [submittingPin, setSubmittingPin] = useState(false);
  const [pinLockUntil, setPinLockUntil] = useState<number | null>(null);
  const [pinClockNow, setPinClockNow] = useState(Date.now());
  const pinLockSeconds = pinLockUntil === null ? 0 : Math.max(0, Math.ceil((pinLockUntil - pinClockNow) / 1000));

  const startPinLockCountdown = (seconds: number) => {
    setPinClockNow(Date.now());
    setPinLockUntil(Date.now() + seconds * 1000);
  };

  useEffect(() => {
    if (pinLockUntil === null) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setPinClockNow(now);
      if (now >= pinLockUntil) setPinLockUntil(null);
    }, 250);
    return () => window.clearInterval(timer);
  }, [pinLockUntil]);

  useEffect(() => {
    if (!username) {
      navigate('/');
      return;
    }
    verifyAndLoadUser();
  }, [username]);

  useEffect(() => {
    if (!user || !username) return;
    let disposed = false;
    let checking = false;
    const checkSession = async () => {
      if (checking || disposed) return;
      checking = true;
      try {
        const active = await hasActiveSession();
        if (!active && !disposed) {
          clearStoredSession(username);
          setUser(null);
          navigate('/', { replace: true });
        }
      } catch {
        // Temporäre Netzwerk-/Serverfehler sind kein Abmeldegrund.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(checkSession, 3000);
    const onFocus = () => void checkSession();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkSession();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, username, navigate]);

  useEffect(() => {
    if (user || !username || isBlocked) return;
    let disposed = false;
    let checking = false;
    const detectLogin = async () => {
      if (checking || disposed) return;
      checking = true;
      try {
        const session = await fetchCurrentSession();
        if (
          !disposed && session?.user?.username?.toLowerCase() === username.toLowerCase()
        ) {
          setUser(session.user);
          setNeedsPin(false);
          setPinError('');
        }
      } catch {
        // Der offene PIN-Dialog bleibt bei Netzwerkfehlern unverändert.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(detectLogin, 3000);
    const onFocus = () => void detectLogin();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void detectLogin();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, username, isBlocked]);

  const verifyAndLoadUser = async () => {
    if (!username) return;
    setLoading(true);
    setPinError('');
    setIsBlocked(false);

    try {
      const sharedSession = await fetchCurrentSession();
      if (sharedSession?.user?.username?.toLowerCase() === username.toLowerCase()) {
        setUser(sharedSession.user);
        setNeedsPin(false);
        setLoading(false);
        return;
      }
      const lockSeconds = await fetchLoginLockSeconds();
      if (lockSeconds > 0) {
        startPinLockCountdown(lockSeconds);
        setNeedsPin(true);
        return;
      }
      // 1. Check if user exists and whether PIN is required or if user is blocked
      const check = await checkUser(username);
      if (!check.exists) {
        navigate('/', { replace: true });
        return;
      }

      if (check.blocked || check.status === 'BLOCKED') {
        clearStoredSession(username);
        setIsBlocked(true);
        setLoading(false);
        return;
      }

      // 2. If no PIN is required, log in directly to receive authenticated session
      if (!check.requiresPin) {
        try {
          const res = await loginUser(username);
          if (res.user?.status === 'BLOCKED') {
            clearStoredSession(username);
            setIsBlocked(true);
            setLoading(false);
            return;
          }
          saveStoredSession(username, res.sessionToken);
          setUser(res.user);
          setNeedsPin(false);
          setLoading(false);
          return;
        } catch (loginErr: any) {
          if (loginErr.message?.includes('gesperrt')) {
            clearStoredSession(username);
            setIsBlocked(true);
            setLoading(false);
            return;
          }
          throw loginErr;
        }
      }

      // 3. User requires a PIN. Check if valid sessionToken stored in localStorage
      const session = getStoredSession(username);

      if (session?.sessionToken) {
        try {
          const res = await loginWithSessionToken(username, session.sessionToken);
          if (res.user?.status === 'BLOCKED') {
            clearStoredSession(username);
            setIsBlocked(true);
            setLoading(false);
            return;
          }
          saveStoredSession(username, res.sessionToken);
          setUser(res.user);
          setNeedsPin(false);
          setLoading(false);
          return;
        } catch (authErr: any) {
          if (authErr.message?.includes('gesperrt')) {
            clearStoredSession(username);
            setIsBlocked(true);
            setLoading(false);
            return;
          }
          // Stored session was invalid/expired
          clearStoredSession(username);
        }
      }

      // 4. If no valid session, show PIN entry screen
      setNeedsPin(true);
    } catch (err: any) {
      console.error('Error verifying user:', err);
      if (err.retryAfter) {
        startPinLockCountdown(err.retryAfter);
        setPinError('');
        setNeedsPin(true);
      } else if (err.message?.includes('gesperrt')) {
        setIsBlocked(true);
      } else {
        setPinError('Fehler bei der Verbindung zum Server.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username || pinInput.length < 4) return;

    setPinError('');
    setSubmittingPin(true);
    try {
      const res = await loginUser(username, pinInput);
      if (res.user?.status === 'BLOCKED') {
        clearStoredSession(username);
        setIsBlocked(true);
        return;
      }
      saveStoredSession(username, res.sessionToken);
      setUser(res.user);
      setNeedsPin(false);
    } catch (err: any) {
      if (err.retryAfter) {
        startPinLockCountdown(err.retryAfter);
        setPinError('');
      } else if (err.message?.includes('gesperrt')) {
        clearStoredSession(username);
        setIsBlocked(true);
      } else {
        setPinError(err.message || 'Falscher PIN-Code');
      }
    } finally {
      setSubmittingPin(false);
    }
  };

  const handleUpdatePreferences = async (preferences: any, newPin?: string, newCourses?: string[], oldPin?: string) => {
    if (!username) return;
    try {
      const updateData: any = { preferences };
      if (newPin !== undefined) {
        updateData.newPin = newPin;
        updateData.oldPin = oldPin;
        updateData.preferences = { ...preferences, forcePinChange: false };
      }
      if (newCourses !== undefined) {
        updateData.courses = newCourses;
      }
      const res = await saveUserSettings(username, updateData);
      if (res.sessionToken) {
        saveStoredSession(username, res.sessionToken);
      }
      setUser(res.user || res);
    } catch (error: any) {
      console.error('Failed to save settings:', error);
      alert(error.message || 'Fehler beim Speichern der Einstellungen');
    }
  };

  if (loading) {
    return (
      <div className="auth-page auth-loading">
        <CalleLogo className="loading-logo" />
        <div className="loading-spinner" role="status" aria-label="Kalender wird geladen" />
        <span>Kalender wird geladen …</span>
      </div>
    );
  }

  // Render blocked account screen
  if (isBlocked || user?.status === 'BLOCKED') {
    return (
      <div className="auth-page blocked-page">
        <div className="blocked-card">
          <div className="blocked-icon">
            <Lock className="w-8 h-8" />
          </div>
          <h2>Konto gesperrt</h2>
          <p>
            Dein Account <strong>{username}</strong> wurde gesperrt. Du hast keinen Zugriff mehr auf den Kalender.
          </p>
          <button type="button" onClick={() => {
            if (username) clearStoredSession(username);
            navigate('/');
          }}>Zurück zur Startseite</button>
        </div>
      </div>
    );
  }

  // Render PIN authentication screen if PIN is needed
  if (needsPin) {
    return (
      <div className="auth-page">
        <main className="auth-card">
          <header className="auth-heading">
            <CalleLogo className="auth-logo" />
            <h1>Jahrgangskalender</h1>
            <p>Willkommen zurück, {username}.</p>
          </header>

          <div className="auth-content">
            {pinError && pinLockSeconds <= 0 && (
              <div className="auth-error" role="alert">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{pinError}</span>
              </div>
            )}

            <form onSubmit={handlePinSubmit} className="auth-form">
              <div className="auth-field">
                <Lock aria-hidden="true" />
                <input
                  type="password"
                  id="pin"
                  maxLength={4}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder={`PIN für ${username}`}
                  aria-label="4-stelliger PIN"
                  required
                  autoFocus
                  disabled={pinLockSeconds > 0}
                />
                <button
                  type="submit"
                  disabled={submittingPin || pinLockSeconds > 0 || pinInput.length < 4}
                  className="auth-submit"
                >
                  <span>{submittingPin ? 'Wird geprüft …' : 'Anmelden'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
              <LoginLockNotice seconds={pinLockSeconds} />
              <div className="auth-secondary">
                <button type="button" onClick={() => navigate('/')}>
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Anderer Account / Startseite</span>
                </button>
              </div>
            </form>
          </div>
        </main>
        <AuthFooter />
      </div>
    );
  }

  const handleLogout = async () => {
    await logoutSession().catch(() => undefined);
    if (username) {
      clearStoredSession(username);
    }
    setUser(null);
    navigate('/', { replace: true });
  };

  if (!user) return null;

  if (!user.hasPin || user.preferences.forcePinChange) return <RequiredPin preferences={user.preferences} />;

  return (
    <CalendarView
      user={user}
      onUpdatePreferences={handleUpdatePreferences}
      isInitialSetup={user.courses.length === 0 || !!user.preferences.forcePinChange}
      forcePinChange={!!user.preferences.forcePinChange}
      openSettings={openSettings}
      onLogout={handleLogout}
    />
  );
}
