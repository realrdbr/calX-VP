import { useState, FormEvent, useEffect, useRef } from 'react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { checkUser, registerUser, loginUser, loginVpUser, fetchCurrentSession, fetchLoginLockSeconds } from '../lib/api';
import { saveStoredSession } from '../lib/auth';
import { getAccountDestination } from '../lib/accountNavigation';
import { ArrowRight, Eye, EyeOff, User, Lock } from 'lucide-react';
import LoginLockNotice from '../components/LoginLockNotice';
import CalleLogo from '../components/CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';

export default function Home() {
  const location = useLocation();
  const navigate = useNavigate();
  const initialQuery = new URLSearchParams(location.search);
  const requestedPath = initialQuery.get('next');
  const requestedUsername = initialQuery.get('username')?.trim().toLocaleLowerCase() ?? '';
  const [name, setName] = useState(initialQuery.get('username') ?? '');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [vpOnly, setVpOnly] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(false);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const pinSubmission = useRef(false);
  const vpOnlyRef = useRef(false);
  const [logoBlinking, setLogoBlinking] = useState(false);
  const logoBlinkTimer = useRef<number | null>(null);
  const lockSeconds = lockUntil === null ? 0 : Math.max(0, Math.ceil((lockUntil - clockNow) / 1000));
  const [shakePill, setShakePill] = useState(false);
  const [shakePin, setShakePin] = useState(false);

  const triggerLogoBlink = () => {
    setLogoBlinking(false);
    if (logoBlinkTimer.current !== null) window.clearTimeout(logoBlinkTimer.current);
    window.requestAnimationFrame(() => setLogoBlinking(true));
    logoBlinkTimer.current = window.setTimeout(() => {
      setLogoBlinking(false);
      logoBlinkTimer.current = null;
    }, 320);
  };

  useEffect(() => () => {
    if (logoBlinkTimer.current !== null) window.clearTimeout(logoBlinkTimer.current);
  }, []);

  const startLockCountdown = (seconds: number) => {
    setClockNow(Date.now());
    setLockUntil(Date.now() + seconds * 1000);
  };

  useEffect(() => {
    let disposed = false;
    const refreshLock = async () => {
      try {
        const remaining = await fetchLoginLockSeconds();
        if (!disposed) {
          if (remaining > 0) startLockCountdown(remaining);
          else setLockUntil(null);
        }
      } catch {}
    };
    void refreshLock();
    window.addEventListener('focus', refreshLock);
    return () => { disposed = true; window.removeEventListener('focus', refreshLock); };
  }, []);

  useEffect(() => {
    if (lockUntil === null) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClockNow(now);
      if (now >= lockUntil) setLockUntil(null);
    }, 250);
    return () => window.clearInterval(timer);
  }, [lockUntil]);

  useEffect(() => {
    let disposed = false;
    let checking = false;
    const detectLogin = async () => {
      if (checking || disposed) return;
      checking = true;
      try {
        const session = await fetchCurrentSession();
        if (!disposed && session?.user?.username
          && (!requestedUsername || session.user.username.toLocaleLowerCase() === requestedUsername)) {
          navigate(getAccountDestination(session.user.username, requestedPath, session.user.status === 'VP_ONLY', VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
          return;
        }
        if (requestedUsername) {
          const vpResponse = await fetch(`/${encodeURIComponent(requestedUsername)}/vp/api/react/session`, { credentials: 'same-origin', cache: 'no-store' });
          if (vpResponse.ok) {
            const value = await vpResponse.json() as { user?: { username?: string; vpOnly?: boolean } };
            if (!disposed && value.user?.username
              && value.user.username.toLocaleLowerCase() === requestedUsername) {
              navigate(getAccountDestination(value.user.username, requestedPath, Boolean(value.user.vpOnly), VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
            }
          }
        }
      } catch {} finally { checking = false; }
    };
    void detectLogin();
    const timer = window.setInterval(detectLogin, 3000);
    const onFocus = () => void detectLogin();
    const onVisibility = () => { if (document.visibilityState === 'visible') void detectLogin(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [navigate, requestedPath, requestedUsername]);

  const completeLogin = async (username: string, password?: string, accountIsVpOnly?: boolean) => {
    const isVp = accountIsVpOnly ?? vpOnlyRef.current;
    const destination = getAccountDestination(username, requestedPath, isVp, VERTRETUNGSPLAN_ENABLED, window.location.origin);
    const destinationIsVp = destination.startsWith(`/${encodeURIComponent(username)}/vp`);
    const result = destinationIsVp
      ? await loginVpUser(username, password)
      : await loginUser(username, password);
    saveStoredSession(result.user.username, result.sessionToken);
    navigate(getAccountDestination(result.user.username, requestedPath, isVp, VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
  };

  const handleNext = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setShakePill(true);
      setTimeout(() => setShakePill(false), 400);
      return;
    }
    setError('');
    setLoading(true);
    try {
      const check = await checkUser(name.trim());
      if (check.exists) {
        if (check.blocked || check.status === 'BLOCKED') {
          setError('Dieses Konto wurde gesperrt.');
          return;
        }
        const accountIsVpOnly = check.status === 'VP_ONLY';
        vpOnlyRef.current = accountIsVpOnly;
        if (accountIsVpOnly && !VERTRETUNGSPLAN_ENABLED) {
          setError('Der Vertretungsplan ist momentan nicht verfügbar.');
          return;
        }
        setVpOnly(accountIsVpOnly);
        if (check.requiresPin) {
          setStep(2);
          triggerLogoBlink();
        } else {
          triggerLogoBlink();
          await completeLogin(name.trim(), undefined, accountIsVpOnly);
        }
      } else {
        setStep(3);
      }
    } catch (err: any) {
      if (err.retryAfter) {
        startLockCountdown(err.retryAfter);
        setError('');
      } else {
        setError(err.message || 'Fehler bei der Verbindung zum Server');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await registerUser(name.trim(), pin);
      saveStoredSession(res.user.username, res.sessionToken);
      navigate(getAccountDestination(res.user.username, requestedPath, false, VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
    } catch (err: any) {
      setError(err.message || 'Registrierung fehlgeschlagen');
    } finally { setLoading(false); }
  };

  const submitPin = async () => {
    if (pinSubmission.current || pin.length !== 4 || loading || lockSeconds > 0) return;
    pinSubmission.current = true;
    triggerLogoBlink();
    setError('');
    setLoading(true);
    try {
      await completeLogin(name.trim(), pin);
    } catch (err: any) {
      if (err.retryAfter) {
        startLockCountdown(err.retryAfter);
        setError('');
      } else {
        setError(err.message || 'Falscher PIN-Code');
        setShakePin(true);
        setTimeout(() => setShakePin(false), 400);
      }
    } finally {
      setLoading(false);
      pinSubmission.current = false;
    }
  };

  const handleLoginWithPin = (e: FormEvent) => {
    e.preventDefault();
    void submitPin();
  };

  return (
    <div className="auth-page">
      <main className="login-wrapper">
        <div className="logo-wrap">
          <CalleLogo className="login-logo" withIntro blinking={logoBlinking} />
        </div>

        <h1>Jahrgangskalender</h1>

        <div className={`auth-area ${step === 2 ? 'is-validated' : ''}`}>
          <form className={`pill-form ${shakePill ? 'shake' : ''}`} onSubmit={handleNext} autoComplete="on">
            <div className="input-wrap">
              <User className="w-[18px] h-[18px] shrink-0" />
              <input
                type="text"
                name="username"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                  if (step !== 1) {
                    setStep(1);
                    setPin('');
                    setShowPin(false);
                    setVpOnly(false);
                    vpOnlyRef.current = false;
                  }
                }}
                placeholder="Benutzername"
                aria-label="Dein Benutzername"
                spellCheck={false}
                autoComplete="username"
                required
                autoFocus
                disabled={lockSeconds > 0}
              />
            </div>
            <button
              type="submit"
              className="btn-go"
              disabled={loading || lockSeconds > 0 || !name.trim()}
            >
              <span>{loading ? '…' : 'Weiter'}</span>
              <ArrowRight className="w-[16px] h-[16px]" />
            </button>
          </form>

          <LoginLockNotice seconds={lockSeconds} />

          {step === 3 && (
            <div className="password-drawer is-open">
              <p className="register-hint">Benutzer nicht gefunden. Mit PIN registrieren:</p>
              <form onSubmit={handleRegister} autoComplete="on">
                <input type="text" name="username" value={name} readOnly tabIndex={-1} aria-hidden="true" autoComplete="username" className="sr-only" />
                <div className={`pill-form ${shakePin ? 'shake' : ''}`}>
                  <div className="input-wrap">
                    <Lock className="w-[18px] h-[18px] shrink-0" />
                    <input
                      type="password"
                      name="password"
                      maxLength={4}
                      inputMode="numeric"
                      autoComplete="new-password"
                      value={pin}
                      onChange={(e) => {
                        setPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                        setError('');
                      }}
                      placeholder="4-stelliger PIN (optional)"
                      aria-label="4-stelliger PIN (optional)"
                      autoFocus
                    />
                  </div>
                </div>
                <button type="submit" disabled={loading} className="btn-login-submit">
                  <span>{loading ? 'Wird erstellt …' : 'Erstellen'}</span>
                  <ArrowRight className="w-[16px] h-[16px]" />
                </button>
                <button type="button" className="btn-back" onClick={() => { setStep(1); setPin(''); setError(''); }}>
                  ← Zurück
                </button>
              </form>
            </div>
          )}

          <div className={`password-drawer ${step === 2 ? 'is-open' : ''}`}>
            <form onSubmit={handleLoginWithPin} autoComplete="on">
              <input type="text" name="username" value={name} readOnly tabIndex={-1} aria-hidden="true" autoComplete="username" className="sr-only" />
              <div className={`pill-form ${shakePin ? 'shake' : ''}`}>
                <div className="input-wrap">
                  <Lock className="w-[18px] h-[18px] shrink-0" />
                  <input
                    type={showPin ? 'text' : 'password'}
                    name="password"
                    maxLength={4}
                    inputMode="numeric"
                    autoComplete="current-password"
                    value={pin}
                    onChange={(e) => {
                      setPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      setError('');
                    }}
                    placeholder={`PIN für ${name}`}
                    aria-label="Dein 4-stelliger PIN"
                    required
                    autoFocus
                    disabled={lockSeconds > 0}
                  />
                  <button
                    type="button"
                    className="toggle-eye"
                    aria-label={showPin ? 'PIN verbergen' : 'PIN anzeigen'}
                    onClick={() => setShowPin(v => !v)}
                  >
                    {showPin ? <EyeOff className="w-[17px] h-[17px]" /> : <Eye className="w-[17px] h-[17px]" />}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={loading || lockSeconds > 0 || pin.length < 4}
                className="btn-login-submit"
              >
                <span>{loading ? 'Wird geprüft …' : 'Anmelden'}</span>
                <ArrowRight className="w-[16px] h-[16px]" />
              </button>
            </form>
          </div>

          {error && lockSeconds <= 0 && (
            <div className="status-msg visible error" role="alert">{error}</div>
          )}
        </div>
      </main>

      <footer className="site-footer">
        <Link to="/info">Info</Link>
        <Link to="/datenschutz">Datenschutzerklärung</Link>
        <Link to="/impressum">Impressum</Link>
      </footer>
    </div>
  );
}
