import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Clock, Palette, X } from 'lucide-react';
import RequiredPin from '../components/RequiredPin';
import CalendarView from '../components/CalendarView';
import LegalLinks from '../components/LegalLinks';
import PageLegalFooter from '../components/PageLegalFooter';
import SettingsProfileCard from '../components/SettingsProfileCard';
import { useAccountShell } from '../components/AccountShell';
import { checkUser, fetchCurrentSession, hasActiveSession, loginUser, saveUserSettings } from '../lib/api';
import { notifyOverviewRefresh } from '../lib/overviewRefresh';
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
  const {
    className: accountClassName,
    vpOnly,
    accessLoaded,
    themeMode,
    accentColor,
    setThemeMode,
    setAccentColor,
    csrfToken,
    vpBlockMode,
    vpShowTimes,
    setVPDisplayPreferences,
    refreshSession,
    shellLogout,
  } = useAccountShell();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [pageError, setPageError] = useState('');
  const [vpBlockSetting, setVpBlockSetting] = useState(vpBlockMode);
  const [vpTimesSetting, setVpTimesSetting] = useState(vpShowTimes);
  const [vpSettingsSaving, setVpSettingsSaving] = useState(false);
  const [vpSettingsMessage, setVpSettingsMessage] = useState('');
  const [vpPinOpen, setVpPinOpen] = useState(false);
  const [vpPin, setVpPin] = useState('');
  const [vpPinConfirm, setVpPinConfirm] = useState('');
  const [vpPinSaving, setVpPinSaving] = useState(false);
  const [vpPinError, setVpPinError] = useState('');
  const [vpProfileNotice, setVpProfileNotice] = useState('');
  const requestedPath = useMemo(() => `${location.pathname}${location.search}`, [location.pathname, location.search]);

  useEffect(() => { setVpBlockSetting(vpBlockMode); }, [vpBlockMode]);
  useEffect(() => { setVpTimesSetting(vpShowTimes); }, [vpShowTimes]);
  useEffect(() => {
    if (!vpPinOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setVpPinOpen(false);
        setVpPinError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [vpPinOpen]);

  useEffect(() => {
    let active = true;
    const verify = async () => {
      if (!accessLoaded) return;
      if (vpOnly) {
        setUser(null);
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
    setVPDisplayPreferences(preferences.vpBlockMode ?? true, preferences.vpShowTimes ?? false);
    setThemeMode(preferences.themeMode || 'system');
    notifyOverviewRefresh();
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
    return <div className="calle-loading" role="status">calle lädt …</div>;
  }

  if (vpOnly) {
    if (!location.pathname.endsWith('/settings')) return <Navigate to={`/${encodeURIComponent(username)}/vp/`} replace />;
    const saveAccent = (color: string) => {
      setAccentColor(color);
      localStorage.setItem(`calle-accent:${username}`, color);
    };
    const saveVpSettings = async () => {
      setVpSettingsSaving(true);
      setVpSettingsMessage('');
      try {
        const body = new URLSearchParams({ csrf_token: csrfToken, vp_block_mode: vpBlockSetting ? '1' : '0', vp_show_times: vpTimesSetting ? '1' : '0' });
        const response = await fetch(`/${encodeURIComponent(username)}/vp/api/react/display-preferences`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        const result = await response.json().catch(() => ({})) as { error?: string };
        if (!response.ok) throw new Error(result.error || 'VP-Einstellungen konnten nicht gespeichert werden.');
        setVPDisplayPreferences(vpBlockSetting, vpTimesSetting);
        setVpSettingsMessage('Einstellungen gespeichert.');
        notifyOverviewRefresh();
      } catch (reason) {
        setVpSettingsMessage(reason instanceof Error ? reason.message : 'VP-Einstellungen konnten nicht gespeichert werden.');
      } finally { setVpSettingsSaving(false); }
    };
    const openVpPinModal = () => {
      setVpPin('');
      setVpPinConfirm('');
      setVpPinError('');
      setVpProfileNotice('');
      setVpPinOpen(true);
    };
    const closeVpPinModal = () => {
      setVpPinOpen(false);
      setVpPinError('');
      setVpPin('');
      setVpPinConfirm('');
    };
    const saveVpPin = async (event: FormEvent) => {
      event.preventDefault();
      if (!/^\d{4}$/.test(vpPin)) {
        setVpPinError('Bitte gib eine vierstellige PIN ein.');
        return;
      }
      if (vpPin !== vpPinConfirm) {
        setVpPinError('Die PIN-Wiederholung stimmt nicht überein.');
        return;
      }
      setVpPinSaving(true);
      setVpPinError('');
      try {
        const body = new URLSearchParams({ csrf_token: csrfToken, pin: vpPin, pin_confirm: vpPinConfirm });
        const response = await fetch(`/${encodeURIComponent(username)}/vp/api/react/pin`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        const result = await response.json().catch(() => ({})) as { error?: string };
        if (!response.ok) throw new Error(result.error || 'PIN konnte nicht gespeichert werden.');
        const refreshed = await refreshSession();
        setVpPinOpen(false);
        setVpPin('');
        setVpPinConfirm('');
        setVpProfileNotice('PIN geändert.');
        if (!refreshed) window.location.reload();
      } catch (reason) {
        setVpPinError(reason instanceof Error ? reason.message : 'PIN konnte nicht gespeichert werden.');
      } finally {
        setVpPinSaving(false);
      }
    };
    return (
      <div className="calle-settings-page" data-theme={themeMode === 'dark' ? 'dark' : 'light'} style={{ '--cal-bg': 'var(--shell-bg)', '--cal-surface': 'var(--shell-surface)', '--cal-field': 'var(--shell-field)', '--cal-border': 'var(--shell-border)', '--cal-text': 'var(--shell-text)', '--cal-muted': 'var(--shell-muted)', '--cal-pink': accentColor, '--cal-edge': accentColor } as CSSProperties}>
        <div className="calle-settings-wrap">
          <header className="calle-set-head"><div><h2>Einstellungen</h2><p className="calle-set-subtitle">Einstellungen für den Vertretungsplan.</p></div></header>
          <SettingsProfileCard
            username={username}
            className={accountClassName}
            onPinChange={openVpPinModal}
            onLogout={() => void shellLogout()}
            notice={vpProfileNotice}
          />
          <div className="calle-set-scroll">
            <div className="calle-set-layout is-simple">
              <div className="calle-set-side">
                <section className="calle-set-card calle-set-section">
                  <header className="calle-set-section-head">
                    <span className="calle-set-section-icon" aria-hidden="true"><Clock /></span>
                    <div className="calle-set-heading">
                      <small>Unterricht</small>
                      <h3>Stundenplan</h3>
                    </div>
                  </header>
                  <div className="calle-set-section-body">
                    <div className="calle-switch-list">
                      <button type="button" className={`calle-settings-switch-row${vpBlockSetting ? ' is-on' : ''}`} aria-pressed={vpBlockSetting} onClick={() => setVpBlockSetting(value => !value)}>
                        <span><strong>Blöcke zusammenfassen</strong><small>Fasst aufeinanderfolgende Stunden kompakt zusammen.</small></span><i aria-hidden="true"><b /></i>
                      </button>
                      <button type="button" className={`calle-settings-switch-row${vpTimesSetting ? ' is-on' : ''}`} aria-pressed={vpTimesSetting} onClick={() => setVpTimesSetting(value => !value)}>
                        <span><strong>Uhrzeiten anzeigen</strong><small>Zeigt Beginn und Ende jeder Stunde an.</small></span><i aria-hidden="true"><b /></i>
                      </button>
                    </div>
                    <button type="button" className="calle-primary-pill vp-only-save" onClick={() => void saveVpSettings()} disabled={vpSettingsSaving}>{vpSettingsSaving ? 'Speichert …' : 'Änderungen speichern'}</button>
                    {vpSettingsMessage && <p className="vp-settings-feedback" role="status">{vpSettingsMessage}</p>}
                  </div>
                </section>
                <section className="calle-set-card calle-set-section calle-set-appearance-card">
                  <header className="calle-set-section-head">
                    <span className="calle-set-section-icon" aria-hidden="true"><Palette /></span>
                    <div className="calle-set-heading">
                      <small>Darstellung</small>
                      <h3>Aussehen</h3>
                    </div>
                  </header>
                  <div className="calle-set-section-body">
                    <div className="calle-set-row">
                      <strong>Design</strong>
                      <div className="calle-seg">
                        {(['light', 'dark'] as const).map(mode => (
                          <button key={mode} type="button" className={themeMode === mode ? 'is-on' : ''} onClick={() => setThemeMode(mode)}>
                            {mode === 'light' ? 'Hell' : 'Dunkel'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="calle-field">
                      <span>Akzentfarbe</span>
                      <div className="vp-only-accent-control">
                        <div className="calle-swatches">
                          {['#f42b6a', '#3b82f6', '#10b981', '#8b5cf6'].map(color => (
                            <button key={color} type="button" className={`calle-swatch${accentColor.toLowerCase() === color ? ' is-on' : ''}`} style={{ backgroundColor: color }} onClick={() => saveAccent(color)} aria-label={`Akzentfarbe ${color}`} />
                          ))}
                        </div>
                        <input type="color" className="calle-color-input" value={accentColor} onChange={event => saveAccent(event.target.value)} title="Eigene Farbe" aria-label="Eigene Akzentfarbe" />
                      </div>
                    </label>
                  </div>
                </section>
              </div>
            </div>
            <footer className="calle-set-foot">
              <LegalLinks themeMode={themeMode === 'dark' ? 'dark' : 'light'} />
            </footer>
          </div>
        </div>
        {vpPinOpen && (
          <div
            className="calle-pin-overlay"
            onClick={event => { if (event.target === event.currentTarget) closeVpPinModal(); }}
          >
            <div className="calle-pin-modal" role="dialog" aria-modal="true" aria-labelledby="vp-pin-title">
              <header>
                <h3 id="vp-pin-title">PIN ändern</h3>
                <button type="button" className="calle-set-close" onClick={closeVpPinModal} aria-label="Schließen">
                  <X className="w-5 h-5" />
                </button>
              </header>
              <form className="calle-set-form" onSubmit={saveVpPin}>
                <div className="calle-pin-fields">
                  <label className="calle-field">
                    <span>Neue PIN</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      autoComplete="new-password"
                      maxLength={4}
                      value={vpPin}
                      onChange={event => setVpPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                      autoFocus
                    />
                  </label>
                  <label className="calle-field">
                    <span>Neue PIN wiederholen</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      autoComplete="new-password"
                      maxLength={4}
                      value={vpPinConfirm}
                      onChange={event => setVpPinConfirm(event.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                    />
                  </label>
                </div>
                {vpPinError && <p className="calle-err" role="alert">{vpPinError}</p>}
                <div className="calle-set-actions">
                  <button type="button" className="calle-soft-btn" onClick={closeVpPinModal}>Abbrechen</button>
                  <button type="submit" disabled={vpPinSaving} className="calle-primary-pill">{vpPinSaving ? 'Speichert…' : 'PIN speichern'}</button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (isBlocked) {
    return (
      <>
        <section className="account-page-status account-blocked" role="alert">
          <h1>Konto gesperrt</h1>
          <p>Dein Account <strong>{username}</strong> wurde gesperrt. Du hast keinen Zugriff mehr auf den Kalender.</p>
          <button type="button" onClick={() => navigate('/login', { replace: true })}>Zur Anmeldung</button>
        </section>
        <PageLegalFooter themeMode={themeMode === 'dark' ? 'dark' : 'light'} className="mobile-only" />
      </>
    );
  }

  if (pageError) {
    return (
      <>
        <div className="account-page-status" role="alert">{pageError}</div>
        <PageLegalFooter themeMode={themeMode === 'dark' ? 'dark' : 'light'} className="mobile-only" />
      </>
    );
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
