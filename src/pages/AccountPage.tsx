import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import RequiredPin from '../components/RequiredPin';
import CalendarView from '../components/CalendarView';
import Onboarding, { type OnboardingSubjectData } from '../components/Onboarding';
import FeatureTour from '../components/FeatureTour';
import LegalLinks from '../components/LegalLinks';
import PageLegalFooter from '../components/PageLegalFooter';
import SettingsProfileCard from '../components/SettingsProfileCard';
import SettingsAccordion from '../components/SettingsAccordion';
import ColorPicker from '../components/ColorPicker';
import { useAccountShell } from '../components/AccountShell';
import { acknowledgeInfo, checkUser, clearCalendarDataCaches, fetchCurrentSession, getApiUrl, hasActiveSession, invalidateCurrentSessionCache, loginUser, markOnboardingDone, saveUserSettings } from '../lib/api';
import { startFeatureTour, useFeatureTourState } from '../lib/featureTour';
import { notifyCourseColorsChange, notifyOverviewRefresh } from '../lib/overviewRefresh';
import { clearStoredSession, saveStoredSession } from '../lib/auth';
import { applyUiPreferencesToDocument, clearUiPreferencesCookie } from '../lib/uiPreferences';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import { APP_VERSION } from '../lib/version';
import { getAccountHomePath, isFeatureEnabled } from '../lib/userFeatures';
import { Course, User, UserPreferences } from '../types';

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
    features,
    setVPDisplayPreferences,
    refreshSession,
    shellLogout,
  } = useAccountShell();
  const calendarFeatureEnabled = isFeatureEnabled('calendar', features, vpOnly);
  const vpFeatureEnabled = isFeatureEnabled('vp', features, vpOnly);
  const notesFeatureEnabled = isFeatureEnabled('notes', features, vpOnly);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [pageError, setPageError] = useState('');
  const [vpBlockSetting, setVpBlockSetting] = useState(vpBlockMode);
  const [vpTimesSetting, setVpTimesSetting] = useState(vpShowTimes);
  const [vpSettingsSaving, setVpSettingsSaving] = useState(false);
  const [vpSettingsMessage, setVpSettingsMessage] = useState('');
  const [vpPinOpen, setVpPinOpen] = useState(false);
  const [vpOldPin, setVpOldPin] = useState('');
  const [vpPin, setVpPin] = useState('');
  const [vpPinConfirm, setVpPinConfirm] = useState('');
  const [vpPinSaving, setVpPinSaving] = useState(false);
  const [vpPinError, setVpPinError] = useState('');
  const [vpProfileNotice, setVpProfileNotice] = useState('');
  const [openSettingsSections, setOpenSettingsSections] = useState<Record<string, boolean>>({ kurse: false, stundenplan: true, aussehen: false, einfuehrung: false });
  const [vpCourseCatalog, setVpCourseCatalog] = useState<Course[]>([]);
  const [vpSelectedCourses, setVpSelectedCourses] = useState<Set<string>>(() => new Set());
  const [vpCoursesLoading, setVpCoursesLoading] = useState(false);
  const [vpCoursesSaving, setVpCoursesSaving] = useState(false);
  const [vpCoursesError, setVpCoursesError] = useState('');
  const [vpCoursesMessage, setVpCoursesMessage] = useState('');
  const [vpCourseQuery, setVpCourseQuery] = useState('');
  const [vpCoursesReloadKey, setVpCoursesReloadKey] = useState(0);
  const [keepOnboardingOpen, setKeepOnboardingOpen] = useState(false);
  const [localOnboardingDone, setLocalOnboardingDone] = useState(false);
  const [calendarTourReset, setCalendarTourReset] = useState(0);
  const activeTour = useFeatureTourState();
  const needsOnboarding = Boolean(user) && (!user!.infoAcknowledged || !user!.hasPin || !!user!.preferences.forcePinChange || user!.courses.length === 0);
  useEffect(() => {
    if (needsOnboarding) setKeepOnboardingOpen(true);
  }, [needsOnboarding]);
  const requestedPath = useMemo(() => `${location.pathname}${location.search}`, [location.pathname, location.search]);

  useEffect(() => { setVpBlockSetting(vpBlockMode); }, [vpBlockMode]);
  useEffect(() => { setVpTimesSetting(vpShowTimes); }, [vpShowTimes]);
  useEffect(() => {
    const onTourFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ variant?: string; username?: string }>).detail;
      if (detail?.variant === 'calendar' && detail.username === username.toLocaleLowerCase()) {
        setLocalOnboardingDone(true);
      }
    };
    window.addEventListener('calle-tour-finished', onTourFinished);
    return () => window.removeEventListener('calle-tour-finished', onTourFinished);
  }, [username]);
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
    if (!vpOnly || !notesFeatureEnabled || !accessLoaded || !location.pathname.endsWith('/settings')) return;
    let active = true;
    setVpCoursesLoading(true);
    setVpCoursesError('');
    void (async () => {
      try {
        const response = await fetch('/api/vp-only/courses', { credentials: 'same-origin', cache: 'no-store' });
        const data = await response.json().catch(() => ({})) as { courses?: Course[]; selected?: string[]; error?: string };
        if (!response.ok) throw new Error(data.error || 'Kurse konnten nicht geladen werden.');
        if (!active) return;
        setVpCourseCatalog(Array.isArray(data.courses) ? data.courses : []);
        setVpSelectedCourses(new Set((Array.isArray(data.selected) ? data.selected : []).map(id => id === 'Chor' ? 'CHO' : id)));
      } catch (reason) {
        if (active) setVpCoursesError(reason instanceof Error ? reason.message : 'Kurse konnten nicht geladen werden.');
      } finally {
        if (active) setVpCoursesLoading(false);
      }
    })();
    return () => { active = false; };
  }, [accessLoaded, location.pathname, notesFeatureEnabled, vpCoursesReloadKey, vpOnly]);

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
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void checkSession();
    }, 60_000);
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
  }, [setThemeMode, user]);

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
    invalidateCurrentSessionCache();
    if (result.sessionToken) saveStoredSession(username, result.sessionToken);
    if (result.user) setUser(result.user);
    setVPDisplayPreferences(preferences.vpBlockMode ?? true, preferences.vpShowTimes ?? false);
    setThemeMode(preferences.themeMode || 'system');
    notifyCourseColorsChange(preferences.courseColors ?? {});
    if (newCourses !== undefined) {
      try {
        window.sessionStorage.removeItem('calle.vp.payloads.v1');
      } catch {
        // Storage unavailable.
      }
    }
    notifyOverviewRefresh();
  };

  const logout = async () => {
    try {
      const response = await fetch(`/${encodeURIComponent(username)}/calendar/api/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('Abmelden fehlgeschlagen. Bitte erneut versuchen.');
      invalidateCurrentSessionCache();
      clearCalendarDataCaches();
      clearStoredSession(username);
      clearUiPreferencesCookie();
      applyUiPreferencesToDocument(null);
      navigate('/login', { replace: true });
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.');
    }
  };

  const loadVpSubjects = async (): Promise<OnboardingSubjectData | null> => {
    const vpBase = `/${encodeURIComponent(username)}/vp`;
    const response = await fetch(`${vpBase}/api/react/plan`, { credentials: 'same-origin', cache: 'no-store' });
    const plan = await response.json().catch(() => ({})) as {
      error?: string;
      selectedClass?: unknown;
      subjectOptions?: unknown;
      subjectOptionsByClass?: Record<string, unknown>;
      selectedSubjectKeys?: unknown;
    };
    if (!response.ok) throw new Error(plan.error || 'Fächer konnten nicht geladen werden.');
    const className = typeof plan.selectedClass === 'string' && plan.selectedClass ? plan.selectedClass : accountClassName;
    let options = Array.isArray(plan.subjectOptions)
      ? plan.subjectOptions as Array<{ key: string; label: string }>
      : [];
    if (!options.length && plan.subjectOptionsByClass && typeof plan.subjectOptionsByClass === 'object') {
      const byClass = plan.subjectOptionsByClass[className];
      if (Array.isArray(byClass)) options = byClass as Array<{ key: string; label: string }>;
    }
    if (!options.length) return null;
    const validKeys = new Set(options.map(option => option.key));
    let selectedKeys = Array.isArray(plan.selectedSubjectKeys)
      ? plan.selectedSubjectKeys.filter((key): key is string => typeof key === 'string')
      : [];
    if (!selectedKeys.length) {
      selectedKeys = (user?.courses ?? [])
        .map(id => `subject:${id === 'Chor' ? 'CHO' : id}`)
        .filter(key => validKeys.has(key));
    }
    return { className, options, selectedKeys };
  };

  const saveVpSubjects = async (className: string, keys: string[]) => {
    const vpBase = `/${encodeURIComponent(username)}/vp`;
    const sessionResponse = await fetch(`${vpBase}/api/react/session`, { credentials: 'same-origin', cache: 'no-store' });
    const sessionData = await sessionResponse.json().catch(() => ({})) as { csrfToken?: string; error?: string };
    if (!sessionResponse.ok || typeof sessionData.csrfToken !== 'string') {
      throw new Error(sessionData.error || 'Anmeldung für den Vertretungsplan konnte nicht geprüft werden.');
    }
    const body = new URLSearchParams({
      csrf_token: sessionData.csrfToken,
      class_name: className,
      keep_preset: '1',
      preserve_courses: '1',
    });
    keys.forEach(key => body.append('subject_key', key));
    const saveResponse = await fetch(`${vpBase}/api/react/plan-filters`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const saveData = await saveResponse.json().catch(() => ({})) as { error?: string };
    if (!saveResponse.ok) throw new Error(saveData.error || 'Fächer konnten nicht gespeichert werden.');
    invalidateCurrentSessionCache();
    notifyOverviewRefresh();
  };

  const dismissCalendarTourPrompt = () => {
    setLocalOnboardingDone(true);
    void markOnboardingDone().catch(() => undefined);
  };

  if (loading) {
    return <div className="calle-loading" role="status">calle lädt …</div>;
  }

  if (!calendarFeatureEnabled) {
    if (!location.pathname.endsWith('/settings')) {
      return <Navigate to={getAccountHomePath(username, features, VERTRETUNGSPLAN_ENABLED, vpOnly)} replace />;
    }
    const saveAccent = (color: string) => {
      setAccentColor(color);
      localStorage.setItem(`calle-accent:${username}`, color);
      localStorage.setItem('calle-accent', color);
    };
    const toggleVpCourse = (id: string) => {
      const targetId = id === 'Chor' ? 'CHO' : id;
      setVpSelectedCourses(prev => {
        const next = new Set(prev);
        if (next.has(targetId)) next.delete(targetId);
        else next.add(targetId);
        return next;
      });
      setVpCoursesMessage('');
      if (vpCoursesError) setVpCoursesError('');
    };
    const saveVpCourses = async () => {
      if (vpCoursesSaving) return;
      if (!vpSelectedCourses.size) {
        setVpCoursesError('Bitte wähle Kurse aus.');
        return;
      }
      setVpCoursesSaving(true);
      setVpCoursesError('');
      setVpCoursesMessage('');
      try {
        const response = await fetch('/api/vp-only/courses', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ courses: Array.from(vpSelectedCourses) }),
        });
        const data = await response.json().catch(() => ({})) as { selected?: string[]; error?: string };
        if (!response.ok) throw new Error(data.error || 'Kurse konnten nicht gespeichert werden.');
        setVpSelectedCourses(new Set((Array.isArray(data.selected) ? data.selected : Array.from(vpSelectedCourses)).map(id => id === 'Chor' ? 'CHO' : id)));
        setVpCoursesMessage('Kurse gespeichert.');
        try { window.sessionStorage.removeItem('calle.vp.payloads.v1'); } catch { /* Storage nicht verfügbar. */ }
        notifyOverviewRefresh();
      } catch (reason) {
        setVpCoursesError(reason instanceof Error ? reason.message : 'Kurse konnten nicht gespeichert werden.');
      } finally {
        setVpCoursesSaving(false);
      }
    };
    const vpCourseSearch = vpCourseQuery.trim().toLowerCase();
    const filteredVpCourses = vpCourseCatalog.filter(course =>
      !vpCourseSearch || `${course.id} ${course.name} ${course.teacher}`.toLowerCase().includes(vpCourseSearch));
    const vpCourseGroups = [
      { key: 'LK', title: 'Leistungskurse', courses: filteredVpCourses.filter(course => course.type === 'LK') },
      { key: 'GK', title: 'Grundkurse', courses: filteredVpCourses.filter(course => course.type === 'GK') },
      { key: 'AG', title: 'Arbeitsgemeinschaften', courses: filteredVpCourses.filter(course => course.type === 'AG') },
    ].filter(group => group.courses.length > 0);
    const saveVpSettings = async () => {
      setVpSettingsSaving(true);
      setVpSettingsMessage('');
      try {
        if (vpOnly) {
          const body = new URLSearchParams({ csrf_token: csrfToken, vp_block_mode: vpBlockSetting ? '1' : '0', vp_show_times: vpTimesSetting ? '1' : '0' });
          const response = await fetch(`/${encodeURIComponent(username)}/vp/api/react/display-preferences`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
          const result = await response.json().catch(() => ({})) as { error?: string };
          if (!response.ok) throw new Error(result.error || 'VP-Einstellungen konnten nicht gespeichert werden.');
          setVPDisplayPreferences(vpBlockSetting, vpTimesSetting);
          setVpSettingsMessage('Einstellungen gespeichert.');
          notifyOverviewRefresh();
        } else {
          if (!user) throw new Error('Anmeldung erforderlich.');
          await updatePreferences({ ...user.preferences, vpBlockMode: vpBlockSetting, vpShowTimes: vpTimesSetting });
          setVpSettingsMessage('Einstellungen gespeichert.');
        }
      } catch (reason) {
        setVpSettingsMessage(reason instanceof Error ? reason.message : 'VP-Einstellungen konnten nicht gespeichert werden.');
      } finally { setVpSettingsSaving(false); }
    };
    const openVpPinModal = () => {
      setVpOldPin('');
      setVpPin('');
      setVpPinConfirm('');
      setVpPinError('');
      setVpProfileNotice('');
      setVpPinOpen(true);
    };
    const closeVpPinModal = () => {
      setVpPinOpen(false);
      setVpPinError('');
      setVpOldPin('');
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
      const requiresOldPin = !vpOnly && Boolean(user?.hasPin) && !user?.preferences.forcePinChange;
      if (requiresOldPin && !/^\d{4}$/.test(vpOldPin)) {
        setVpPinError('Bitte gib deine aktuelle PIN ein.');
        return;
      }
      setVpPinSaving(true);
      setVpPinError('');
      try {
        if (vpOnly) {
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
          setVpProfileNotice('PIN geändert.');
          if (!refreshed) window.location.reload();
        } else {
          if (!user) throw new Error('Anmeldung erforderlich.');
          if (!user.hasPin || user.preferences.forcePinChange) {
            const response = await fetch(`${getApiUrl()}/api/pin`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ pin: vpPin, pinConfirm: vpPinConfirm }),
            });
            const result = await response.json().catch(() => ({})) as { user?: User; error?: string };
            if (!response.ok) throw new Error(result.error || 'PIN konnte nicht gespeichert werden.');
            invalidateCurrentSessionCache();
            if (result.user) setUser(result.user);
            else setUser(prev => prev ? { ...prev, hasPin: true, preferences: { ...prev.preferences, forcePinChange: false } } : prev);
          } else {
            await updatePreferences({ ...user.preferences, forcePinChange: false }, vpPin, undefined, vpOldPin);
          }
          setVpProfileNotice('PIN geändert.');
        }
        setVpPinOpen(false);
        setVpOldPin('');
        setVpPin('');
        setVpPinConfirm('');
      } catch (reason) {
        setVpPinError(reason instanceof Error ? reason.message : 'PIN konnte nicht gespeichert werden.');
      } finally {
        setVpPinSaving(false);
      }
    };
    return (
      <>
      <div className="calle-settings-page" data-theme={themeMode === 'dark' ? 'dark' : 'light'} style={{ '--cal-bg': 'var(--shell-bg)', '--cal-surface': 'var(--shell-surface)', '--cal-field': 'var(--shell-field)', '--cal-border': 'var(--shell-border)', '--cal-text': 'var(--shell-text)', '--cal-muted': 'var(--shell-muted)', '--cal-pink': accentColor, '--cal-edge': accentColor } as CSSProperties}>
        <div className="calle-settings-wrap">
          <header className="page-header cal-page-header">
            <div className="settings-options-heading">
              <h1>Optionen</h1>
              <small className="settings-options-version">{APP_VERSION}</small>
            </div>
          </header>
          <SettingsProfileCard
            username={username}
            className={accountClassName}
            features={features}
            pinLabel={vpOnly || user?.hasPin ? 'PIN ändern' : 'PIN festlegen'}
            onPinChange={openVpPinModal}
            onLogout={() => void shellLogout()}
            notice={vpProfileNotice}
          />
          <div className="calle-set-scroll">
            <div className="calle-set-layout is-simple">
              <div className="calle-set-side">
                {vpOnly && notesFeatureEnabled && (<SettingsAccordion
                  eyebrow="Unterricht"
                  title="Meine Kurse"
                  summary={vpCoursesLoading ? 'Lädt …' : `${vpSelectedCourses.size} gewählt`}
                  open={openSettingsSections.kurse}
                  onToggle={() => setOpenSettingsSections(prev => ({ ...prev, kurse: !prev.kurse }))}
                >
                  {vpCoursesLoading ? (
                    <p className="vp-settings-feedback" role="status">Kurse werden geladen …</p>
                  ) : vpCoursesError && vpCourseCatalog.length === 0 ? (
                    <div className="vp-courses-error" role="alert">
                      <p>{vpCoursesError}</p>
                      <button type="button" className="calle-soft-btn" onClick={() => setVpCoursesReloadKey(value => value + 1)}>Erneut versuchen</button>
                    </div>
                  ) : (
                    <>
                      <label className="vp-courses-search">
                        <Search size={16} aria-hidden="true" />
                        <input
                          type="search"
                          value={vpCourseQuery}
                          onChange={event => setVpCourseQuery(event.target.value)}
                          placeholder="Kurs oder Lehrkraft suchen"
                          aria-label="Kurse durchsuchen"
                        />
                      </label>
                      {vpSelectedCourses.size === 0 && (
                        <p className="vp-courses-hint" role="status">Wähle mindestens einen Kurs aus.</p>
                      )}
                      {vpCourseGroups.length > 0 ? (
                        <div className="vp-courses-groups">
                          {vpCourseGroups.map(group => (
                            <div className="vp-courses-group" key={group.key}>
                              <h3>{group.title}</h3>
                              <div className="vp-course-chips">
                                {group.courses.map(course => {
                                  const targetId = course.id === 'Chor' ? 'CHO' : course.id;
                                  const isSelected = vpSelectedCourses.has(targetId);
                                  return (
                                    <button
                                      key={course.id}
                                      type="button"
                                      className={`vp-course-chip${isSelected ? ' on' : ''}`}
                                      aria-pressed={isSelected}
                                      aria-label={`${course.name} bei ${course.teacher}${isSelected ? ' abwählen' : ' auswählen'}`}
                                      onClick={() => toggleVpCourse(course.id)}
                                    >
                                      <b>{course.name}</b>
                                      <small>{course.teacher}</small>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="vp-courses-empty">Keine Kurse für „{vpCourseQuery.trim()}“ gefunden.</p>
                      )}
                      {vpCoursesError && <p className="vp-courses-error-text" role="alert">{vpCoursesError}</p>}
                      <button
                        type="button"
                        className="calle-primary-pill vp-only-save"
                        onClick={() => void saveVpCourses()}
                        disabled={vpCoursesSaving || vpSelectedCourses.size === 0}
                      >
                        {vpCoursesSaving ? 'Speichert …' : 'Kurse speichern'}
                      </button>
                      {vpCoursesMessage && <p className="vp-settings-feedback" role="status">{vpCoursesMessage}</p>}
                    </>
                  )}
                </SettingsAccordion>)}
                {vpFeatureEnabled && (<SettingsAccordion
                  eyebrow="Unterricht"
                  title="Stundenplan"
                  open={openSettingsSections.stundenplan}
                  onToggle={() => setOpenSettingsSections(prev => ({ ...prev, stundenplan: !prev.stundenplan }))}
                >
                  <div className="calle-switch-list">
                    <button type="button" className={`calle-settings-switch-row${vpBlockSetting ? ' is-on' : ''}`} aria-pressed={vpBlockSetting} onClick={() => setVpBlockSetting(value => !value)}>
                      <span><strong>Blöcke zusammenfassen</strong></span><i aria-hidden="true"><b /></i>
                    </button>
                    <button type="button" className={`calle-settings-switch-row${vpTimesSetting ? ' is-on' : ''}`} aria-pressed={vpTimesSetting} onClick={() => setVpTimesSetting(value => !value)}>
                      <span><strong>Uhrzeiten anzeigen</strong></span><i aria-hidden="true"><b /></i>
                    </button>
                  </div>
                  <button type="button" className="calle-primary-pill vp-only-save" onClick={() => void saveVpSettings()} disabled={vpSettingsSaving}>{vpSettingsSaving ? 'Speichert …' : 'Änderungen speichern'}</button>
                  {vpSettingsMessage && <p className="vp-settings-feedback" role="status">{vpSettingsMessage}</p>}
                </SettingsAccordion>)}
                <SettingsAccordion
                  eyebrow="Darstellung"
                  title="Aussehen"
                  open={openSettingsSections.aussehen}
                  onToggle={() => setOpenSettingsSections(prev => ({ ...prev, aussehen: !prev.aussehen }))}
                >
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
                      <ColorPicker className="calle-color-input" value={accentColor} onChange={saveAccent} title="Eigene Farbe" label="Eigene Akzentfarbe" />
                    </div>
                  </label>
                </SettingsAccordion>
                {vpFeatureEnabled && (<SettingsAccordion
                  eyebrow="Hilfe"
                  title="Einführung"
                  open={openSettingsSections.einfuehrung}
                  onToggle={() => setOpenSettingsSections(prev => ({ ...prev, einfuehrung: !prev.einfuehrung }))}
                >
                  <button type="button" className="calle-primary-pill vp-only-save" onClick={() => {
                    navigate(`/${encodeURIComponent(username)}/vp/`);
                    startFeatureTour('vp', username);
                  }}>Einführung starten</button>
                </SettingsAccordion>)}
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
                  {!vpOnly && user?.hasPin && !user.preferences.forcePinChange && (
                    <label className="calle-field">
                      <span>Aktuelle PIN</span>
                      <input
                        type="password"
                        inputMode="numeric"
                        pattern="[0-9]{4}"
                        autoComplete="current-password"
                        maxLength={4}
                        value={vpOldPin}
                        onChange={event => setVpOldPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="••••"
                      />
                    </label>
                  )}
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
      </>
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
  const onboardingDone = Boolean(user.preferences.onboardingDone) || localOnboardingDone;
  if (needsOnboarding || keepOnboardingOpen) {
    return (
      <Onboarding
        variant="calendar"
        username={username}
        infoAcknowledged={!!user.infoAcknowledged}
        hasPin={!!user.hasPin}
        forcePinChange={!!user.preferences.forcePinChange}
        initialCourses={user.courses}
        onAcknowledgeInfo={async () => {
          await acknowledgeInfo();
          invalidateCurrentSessionCache();
          setUser(prev => prev ? { ...prev, infoAcknowledged: true } : prev);
        }}
        onSavePin={async (newPin, oldPin) => {
          if (!user.hasPin || user.preferences.forcePinChange) {
            const response = await fetch(`${getApiUrl()}/api/pin`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ pin: newPin, pinConfirm: newPin }),
            });
            const data = await response.json().catch(() => ({})) as { user?: User; error?: string };
            if (!response.ok) throw new Error(data.error || 'PIN konnte nicht gespeichert werden.');
            invalidateCurrentSessionCache();
            if (data.user) setUser(data.user);
            else setUser(prev => prev ? { ...prev, hasPin: true, preferences: { ...prev.preferences, forcePinChange: false } } : prev);
            return;
          }
          await updatePreferences(user.preferences, newPin, undefined, oldPin);
        }}
        onSaveCourses={async courses => {
          await updatePreferences(user.preferences, undefined, courses);
        }}
        onLoadSubjects={loadVpSubjects}
        onSaveSubjects={saveVpSubjects}
        onFinish={action => {
          setKeepOnboardingOpen(false);
          if (action === 'tour') {
            setCalendarTourReset(value => value + 1);
            navigate(`/${encodeURIComponent(username)}/calendar`);
            startFeatureTour('calendar', username);
          } else {
            setLocalOnboardingDone(true);
            void markOnboardingDone().catch(() => undefined);
          }
        }}
      />
    );
  }
  if (!user.hasPin || user.preferences.forcePinChange) return <RequiredPin preferences={user.preferences} />;

  const normalizedPath = location.pathname.replace(/\/+$/, '');
  const page = normalizedPath.endsWith('/settings') ? 'settings'
    : normalizedPath.endsWith('/admin') ? 'admin' : 'calendar';
  const showTourPrompt = !onboardingDone && !activeTour && (normalizedPath.endsWith('/calendar') || normalizedPath === '');
  return (
    <>
      <CalendarView
        user={user}
        page={page}
        onUpdatePreferences={updatePreferences}
        isInitialSetup={user.courses.length === 0}
        forcePinChange={!!user.preferences.forcePinChange}
        tourResetSignal={calendarTourReset}
        onLogout={() => void logout()}
        onStartTour={() => {
          setCalendarTourReset(value => value + 1);
          navigate(`/${encodeURIComponent(username)}/calendar`);
          startFeatureTour('calendar', username);
        }}
      />
      {showTourPrompt && (
        <FeatureTour
          variant="calendar"
          username={username}
          mode="ask"
          onStart={() => startFeatureTour('calendar', username)}
          onDismiss={dismissCalendarTourPrompt}
        />
      )}
    </>
  );
}
