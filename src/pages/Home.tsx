import { useState, FormEvent, useEffect, useRef } from 'react';
import { checkUser, registerUser, loginUser, loginVpUser, fetchCurrentSession, fetchLoginLockSeconds } from '../lib/api';
import { saveStoredSession } from '../lib/auth';
import { Lock, User, ArrowRight, ChevronLeft, AlertCircle, CalendarDays, ClipboardList } from 'lucide-react';
import AuthFooter from '../components/AuthFooter';
import LoginLockNotice from '../components/LoginLockNotice';
import CalleLogo from '../components/CalleLogo';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';

export default function Home() {
  const initialQuery = new URLSearchParams(window.location.search);
  const [target, setTarget] = useState<'calendar' | 'vp'>(
    initialQuery.get('target') === 'vp' && VERTRETUNGSPLAN_ENABLED ? 'vp' : 'calendar',
  );
  const [name, setName] = useState(initialQuery.get('username') ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(false);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const pinSubmission = useRef(false);
  const lockSeconds = lockUntil === null ? 0 : Math.max(0, Math.ceil((lockUntil - clockNow) / 1000));
  const settingsQuery = new URLSearchParams(window.location.search).get('settings') === '1' ? '?settings=1' : '';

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
          window.location.replace(`/${encodeURIComponent(session.user.username)}/${target}${settingsQuery}`);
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
  }, [target]);

  const completeLogin = async (username: string, password?: string) => {
    const result = target === 'vp'
      ? await loginVpUser(username, password)
      : await loginUser(username, password);
    saveStoredSession(result.user.username, result.sessionToken);
    window.location.assign(`/${encodeURIComponent(result.user.username)}/${target}${settingsQuery}`);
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
        if (target === 'calendar' && check.status === 'VP_ONLY') {
          setError('Dieses Konto ist nur für den Vertretungsplan freigeschaltet.');
          return;
        }
        if (check.requiresPin) {
          setStep(2);
        } else {
          await completeLogin(name.trim());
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
      window.location.assign(`/${encodeURIComponent(res.user.username)}/${target}${settingsQuery}`);
    } catch (err: any) {
      setError(err.message || 'Registrierung fehlgeschlagen');
    } finally {
      setLoading(false);
    }
  };

  const submitPin = async () => {
    if (pinSubmission.current || pin.length !== 4 || loading || lockSeconds > 0) return;
    pinSubmission.current = true;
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

  useEffect(() => {
    if (step === 2 && pin.length === 4 && !error && !loading && lockSeconds <= 0) {
      void submitPin();
    }
  }, [step, pin, error, loading, lockSeconds]);

  return (
    <div className="auth-page">
      <main className="auth-card">
        <header className="auth-heading">
          <CalleLogo className="auth-logo" animated />
          <h1>Jahrgangskalender</h1>
          <p>Dein Schulalltag auf einen Blick.</p>
        </header>

        <div className="auth-content">
          {error && lockSeconds <= 0 && (
            <div className="auth-error" role="alert">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {step === 1 && VERTRETUNGSPLAN_ENABLED && (
            <div className="mb-4 grid grid-cols-2 gap-2" role="group" aria-label="Bereich auswählen">
              <button
                type="button"
                aria-pressed={target === 'calendar'}
                onClick={() => setTarget('calendar')}
                className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors ${target === 'calendar' ? 'border-[#e91e63] bg-[#fce4ec] text-[#ad1457] dark:bg-[#3f1d2b] dark:text-[#ffc1d6]' : 'border-[#cbd5e1] bg-white text-slate-600 dark:border-[#444] dark:bg-[#1e1e1e] dark:text-slate-300'}`}
              >
                <CalendarDays className="h-4 w-4" />
                Kalender
              </button>
              <button
                type="button"
                aria-pressed={target === 'vp'}
                onClick={() => setTarget('vp')}
                className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors ${target === 'vp' ? 'border-[#e91e63] bg-[#fce4ec] text-[#ad1457] dark:bg-[#3f1d2b] dark:text-[#ffc1d6]' : 'border-[#cbd5e1] bg-white text-slate-600 dark:border-[#444] dark:bg-[#1e1e1e] dark:text-slate-300'}`}
              >
                <ClipboardList className="h-4 w-4" />
                Vertretungsplan
              </button>
            </div>
          )}

          {step !== 3 ? (
            <form onSubmit={step === 2 ? handleLoginWithPin : handleNext} className={`auth-form ${step === 2 ? 'is-validated' : ''}`}>
              <div className="auth-field">
                <User aria-hidden="true" />
                <input
                  type="text"
                  id="name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (step === 2) {
                      setStep(1);
                      setPin('');
                      setError('');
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
                    <Lock aria-hidden="true" />
                    <input
                      type="password"
                      id="pin"
                      maxLength={4}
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
                  </div>
                  <button
                    type="submit"
                    disabled={loading || lockSeconds > 0 || pin.length < 4}
                    className="auth-login-submit"
                  >
                    <span>{loading ? 'Wird geprüft …' : 'Anmelden'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <div className="auth-secondary">
                    <button type="button" onClick={() => { setStep(1); setPin(''); setError(''); }}>
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anderer Benutzer</span>
                    </button>
                  </div>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegister} className="auth-form">
              <div className="auth-field">
                <Lock aria-hidden="true" />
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
