import { useState, FormEvent, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { checkUser, registerUser, loginUser, loginVpUser, fetchCurrentSession, fetchLoginLockSeconds } from '../lib/api';
import { saveStoredSession } from '../lib/auth';
import { getAccountDestination } from '../lib/accountNavigation';
import { ArrowRight, ChevronLeft, AlertCircle, Eye, EyeOff } from 'lucide-react';
import AuthFooter from '../components/AuthFooter';
import LoginLockNotice from '../components/LoginLockNotice';
import CalleLogo from '../components/CalleLogo';
import CalleIcon from '../components/CalleIcon';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';

export default function Home() {
  const location = useLocation();
  const navigate = useNavigate();
  const initialQuery = new URLSearchParams(location.search);
  const requestedPath = initialQuery.get('next');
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
  const [logoBlinking, setLogoBlinking] = useState(false);
  const logoBlinkTimer = useRef<number | null>(null);
  const lockSeconds = lockUntil === null ? 0 : Math.max(0, Math.ceil((lockUntil - clockNow) / 1000));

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
      } catch {
        // The login route remains protected server-side if status lookup fails.
      }
    };
    void refreshLock();
    window.addEventListener('focus', refreshLock);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refreshLock);
    };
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
        if (!disposed && session?.user?.username) {
          navigate(getAccountDestination(session.user.username, requestedPath, false, VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
          return;
        }
        const vpResponse = await fetch('/vp/api/react/session', { credentials: 'same-origin', cache: 'no-store' });
        if (vpResponse.ok) {
          const value = await vpResponse.json() as { user?: { username?: string; vpOnly?: boolean } };
          if (!disposed && value.user?.username) {
            navigate(getAccountDestination(value.user.username, requestedPath, Boolean(value.user.vpOnly), VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
          }
        }
      } catch {
        // Ohne gültige Session bleibt die Anmeldeseite unverändert.
      } finally {
        checking = false;
      }
    };
    void detectLogin();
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
  }, [navigate, requestedPath]);

  const completeLogin = async (username: string, password?: string, accountIsVpOnly = vpOnly) => {
    const destination = getAccountDestination(username, requestedPath, accountIsVpOnly, VERTRETUNGSPLAN_ENABLED, window.location.origin);
    const destinationIsVp = destination.startsWith(`/${encodeURIComponent(username)}/vp`);
    const result = destinationIsVp
      ? await loginVpUser(username, password)
      : await loginUser(username, password);
    saveStoredSession(result.user.username, result.sessionToken);
    navigate(getAccountDestination(result.user.username, requestedPath, accountIsVpOnly, VERTRETUNGSPLAN_ENABLED, window.location.origin), { replace: true });
  };

  const handleNext = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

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
        setError('Benutzer nicht gefunden. Kontaktiere einen Admin.');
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
    } finally {
      setLoading(false);
    }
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
      <main className="auth-card">
        <header className="auth-heading">
          <CalleLogo className="auth-logo" withIntro blinking={logoBlinking} />
          <h1>Jahrgangskalender</h1>
        </header>

        <div className="auth-content">
          {error && lockSeconds <= 0 && (
            <div className="auth-error" role="alert">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {step !== 3 ? (
            <form onSubmit={step === 2 ? handleLoginWithPin : handleNext} className={`auth-form ${step === 2 ? 'is-validated' : ''} ${error && lockSeconds <= 0 ? 'has-error' : ''}`}>
              <div className="auth-field">
                <CalleIcon name="user" />
                <input
                  type="text"
                  id="name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError('');
                    if (step === 2) {
                      setStep(1);
                      setPin('');
                      setShowPin(false);
                      setError('');
                      setVpOnly(false);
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
                {step === 1 && (
                  <button
                    type="submit"
                    disabled={loading || lockSeconds > 0 || !name.trim()}
                    className="auth-submit"
                  >
                    <span>{loading ? 'Wird geprüft …' : 'Weiter'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>
              <LoginLockNotice seconds={lockSeconds} />
              {step === 2 && (
                <div className="pin-drawer">
                  <div className="auth-field">
                    <CalleIcon name="lock" />
                    <input
                      type={showPin ? 'text' : 'password'}
                      id="pin"
                      maxLength={4}
                      inputMode="numeric"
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
                      className="auth-visibility"
                      aria-label={showPin ? 'PIN verbergen' : 'PIN anzeigen'}
                      aria-pressed={showPin}
                      onClick={() => setShowPin(value => !value)}
                    >
                      {showPin ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={loading || lockSeconds > 0 || pin.length < 4}
                    className="auth-login-submit"
                  >
                    <span>{loading ? 'Wird geprüft …' : 'Anmelden'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegister} className="auth-form">
              <div className="auth-field">
                <CalleIcon name="lock" />
                <input
                  type="password"
                  id="pin"
                  maxLength={4}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4-stelliger PIN (optional)"
                  aria-label="4-stelliger PIN (optional)"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={loading || (pin.length > 0 && pin.length < 4)}
                  className="auth-submit"
                >
                  <span>{loading ? 'Wird erstellt …' : 'Erstellen'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
              <div className="auth-secondary">
                <button type="button" onClick={() => { setStep(1); setPin(''); setError(''); }}>
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Zurück</span>
                </button>
              </div>
            </form>
          )}

        </div>

      </main>
      <AuthFooter />
    </div>
  );
}
