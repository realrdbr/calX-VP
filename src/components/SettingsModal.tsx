import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { UserPreferences, Course, EventCategory, COURSES as DEFAULT_COURSES, type UserFeatures } from '../types';
import { createPrivateCategory, deletePrivateCategory } from '../lib/api';
import { X, Trash2, Plus, Search, RotateCcw, Sparkles } from 'lucide-react';
import { CALENDAR_ENABLED, VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import LegalLinks from './LegalLinks';
import CalleIcon from './CalleIcon';
import ExtrasMenu from './ExtrasMenu';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  display?: 'modal' | 'page';
  onLogout?: () => void;
  onStartTour?: () => void;
  onThemeModeChange?: (themeMode: 'system' | 'light' | 'dark') => void;
  onAccentColorChange?: (color: string) => void;
  preferences: UserPreferences;
  hasPin?: boolean;
  initialCourses?: string[];
  allCourses?: Course[];
  categories?: EventCategory[];
  defaultTab?: 'vp' | 'allgemein' | 'design' | 'kurse';
  forcePinChange?: boolean;
  vpOnly?: boolean;
  features?: UserFeatures;
  onSave: (prefs: UserPreferences, newPin?: string, newCourses?: string[], oldPin?: string) => void | Promise<void>;
  username: string;
  className?: string;
  onCategoriesChanged?: () => Promise<void> | void;
}

const ACCENT_PRESETS = ['#f42b6a', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];
const THEME_MODES = ['system', 'light', 'dark'] as const;
const THEME_LABELS: Record<typeof THEME_MODES[number], string> = { system: 'Auto', light: 'Hell', dark: 'Dunkel' };

export default function SettingsModal({
  isOpen,
  onClose,
  display = 'modal',
  onLogout,
  onStartTour,
  onThemeModeChange,
  onAccentColorChange,
  preferences,
  hasPin,
  initialCourses = [],
  allCourses = DEFAULT_COURSES,
  categories = [
    { id: 'KLAUSUR', name: 'Klausuren', color: '#e65176' },
    { id: 'HAUSAUFGABE', name: 'Hausaufgaben', color: '#59b3cb' },
    { id: 'SONSTIGES', name: 'Sonstiges', color: '#3d60c7' },
    { id: 'FERIEN', name: 'Freie Tage / Ferien', color: '#f1c40f' }
  ],
  forcePinChange = false,
  vpOnly = false,
  features,
  onSave,
  username,
  className,
  onCategoriesChanged
}: Props) {
  const [privateCategories, setPrivateCategories] = useState(() => categories.filter(category => category.isPrivate));
  const [categoryName, setCategoryName] = useState('');
  const [categoryColor, setCategoryColor] = useState('#64748b');
  const [categoryError, setCategoryError] = useState('');
  const [courseQuery, setCourseQuery] = useState('');
  const [sheet, setSheet] = useState<'courses' | 'colors' | null>(null);

  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'error'>('idle');
  const [saveError, setSaveError] = useState('');
  const saveTimer = useRef<number | null>(null);
  const lastSavedRef = useRef<string | null>(null);

  const isPage = display === 'page';
  const showCalendar = !vpOnly && (features?.calendar ?? true) && CALENDAR_ENABLED;
  const showSchedule = (features?.vp ?? true) && VERTRETUNGSPLAN_ENABLED;

  const [darkMode, setDarkMode] = useState(preferences.darkMode);
  const [themeMode, setThemeMode] = useState<'system' | 'light' | 'dark'>(preferences.themeMode || 'system');
  const [accentColor, setAccentColor] = useState(preferences.accentColor || '#f42b6a');
  const [colorKlausur, setColorKlausur] = useState(preferences.colorKlausur || '#e65176');
  const [colorHausaufgabe, setColorHausaufgabe] = useState(preferences.colorHausaufgabe || '#59b3cb');
  const [colorSonstiges, setColorSonstiges] = useState(preferences.colorSonstiges || '#3d60c7');
  const [colorFerien, setColorFerien] = useState(preferences.colorFerien || '#f1c40f');
  const [categoryColors, setCategoryColors] = useState<Record<string, string>>(() =>
    preferences.categoryColors ? { ...preferences.categoryColors } : {}
  );
  const [courseColors, setCourseColors] = useState<Record<string, string>>(() =>
    preferences.courseColors ? { ...preferences.courseColors } : {}
  );

  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinModalOpen, setPinModalOpen] = useState(forcePinChange);
  const [pinSaving, setPinSaving] = useState(false);
  const [pinError, setPinError] = useState('');
  const [profileNotice, setProfileNotice] = useState('');
  const [vpBlockMode, setVpBlockMode] = useState(preferences.vpBlockMode ?? true);
  const [vpShowTimes, setVpShowTimes] = useState(preferences.vpShowTimes ?? false);

  const normalizedInitial = (initialCourses || []).map(id => id === 'Chor' ? 'CHO' : id);
  const [selectedCourses, setSelectedCourses] = useState<Set<string>>(new Set(normalizedInitial));

  useEffect(() => {
    if (forcePinChange) setPinModalOpen(true);
  }, [forcePinChange]);

  useEffect(() => {
    if (!pinModalOpen || forcePinChange) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinModalOpen(false);
        setPinError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinModalOpen, forcePinChange]);

  useEffect(() => {
    if (!sheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheet]);

  useEffect(() => () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
  }, []);

  const isDark = themeMode === 'system'
    ? (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    : themeMode === 'dark';

  const cleanCourseColors: Record<string, string> = {};
  for (const courseId of Object.keys(courseColors)) {
    const color: unknown = courseColors[courseId];
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) cleanCourseColors[courseId] = color;
  }

  const buildPreferences = useCallback((): UserPreferences => ({
    darkMode,
    themeMode,
    accentColor,
    colorKlausur: categoryColors['KLAUSUR'] || colorKlausur,
    colorHausaufgabe: categoryColors['HAUSAUFGABE'] || colorHausaufgabe,
    colorSonstiges: categoryColors['SONSTIGES'] || colorSonstiges,
    colorFerien: categoryColors['FERIEN'] || colorFerien,
    categoryColors,
    courseColors: cleanCourseColors,
    vpBlockMode,
    vpShowTimes,
    forcePinChange: forcePinChange ? true : false,
  }), [darkMode, themeMode, accentColor, colorKlausur, colorHausaufgabe, colorSonstiges, colorFerien, categoryColors, courseColors, vpBlockMode, vpShowTimes, forcePinChange]);

  const prefsSnapshot = JSON.stringify(buildPreferences());
  const coursesSnapshot = Array.from(selectedCourses).sort().join(',');
  const snapshot = `${prefsSnapshot}|${coursesSnapshot}`;

  // Live preview of theme and accent color while editing.
  useEffect(() => { onThemeModeChange?.(themeMode); }, [themeMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onAccentColorChange?.(accentColor); }, [accentColor]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-save after every change (debounced), show a retry bar only on failure.
  useEffect(() => {
    if (lastSavedRef.current === null) {
      lastSavedRef.current = snapshot;
      return;
    }
    if (snapshot === lastSavedRef.current) return;
    if (forcePinChange) return;
    if (showCalendar && selectedCourses.size === 0) {
      setSaveState('error');
      setSaveError('Bitte wähle Kurse aus.');
      return;
    }
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    setSaveState('saving');
    setSaveError('');
    const target = snapshot;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void Promise.resolve(onSave(buildPreferences(), undefined, Array.from(selectedCourses), undefined))
        .then(() => {
          lastSavedRef.current = target;
          setSaveState('idle');
          setSaveError('');
        })
        .catch((reason: unknown) => {
          setSaveState('error');
          setSaveError(reason instanceof Error ? reason.message : 'Speichern fehlgeschlagen.');
        });
    }, 450);
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
    };
  }, [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps

  const retrySave = async () => {
    if (showCalendar && selectedCourses.size === 0) {
      setSaveError('Bitte wähle Kurse aus.');
      return;
    }
    setSaveState('saving');
    setSaveError('');
    try {
      await onSave(buildPreferences(), undefined, Array.from(selectedCourses), undefined);
      lastSavedRef.current = snapshot;
      setSaveState('idle');
    } catch (reason) {
      setSaveState('error');
      setSaveError(reason instanceof Error ? reason.message : 'Speichern fehlgeschlagen.');
    }
  };

  const openPinModal = () => {
    setPinError('');
    setProfileNotice('');
    if (!forcePinChange) {
      setOldPin('');
      setNewPin('');
    }
    setPinModalOpen(true);
  };

  const closePinModal = () => {
    if (forcePinChange) return;
    setPinModalOpen(false);
    setPinError('');
  };

  const toggleCourse = (id: string) => {
    const targetId = id === 'Chor' ? 'CHO' : id;
    const newSelected = new Set<string>();
    selectedCourses.forEach(item => newSelected.add(item === 'Chor' ? 'CHO' : item));
    if (newSelected.has(targetId)) {
      newSelected.delete(targetId);
      if (targetId === 'CHO') newSelected.delete('Chor');
    } else {
      newSelected.add(targetId);
    }
    setSelectedCourses(newSelected);
  };

  const handleCategoryColorChange = (catId: string, color: string) => {
    setCategoryColors(prev => ({ ...prev, [catId]: color }));
    if (catId === 'KLAUSUR') setColorKlausur(color);
    if (catId === 'HAUSAUFGABE') setColorHausaufgabe(color);
    if (catId === 'SONSTIGES') setColorSonstiges(color);
    if (catId === 'FERIEN') setColorFerien(color);
  };

  const handleCourseColorChange = (courseId: string, color: string) => {
    setCourseColors(prev => ({ ...prev, [courseId]: color }));
  };

  const resetCourseColor = (courseId: string) => {
    setCourseColors(prev => {
      const next = { ...prev };
      delete next[courseId];
      if (courseId === 'CHO') delete next.Chor;
      return next;
    });
  };

  const resetAllCourseColors = () => setCourseColors({});

  const resetCategoryColor = (catId: string) => {
    setCategoryColors(prev => {
      const next = { ...prev };
      delete next[catId];
      return next;
    });
    if (catId === 'KLAUSUR') setColorKlausur('#e65176');
    if (catId === 'HAUSAUFGABE') setColorHausaufgabe('#59b3cb');
    if (catId === 'SONSTIGES') setColorSonstiges('#3d60c7');
    if (catId === 'FERIEN') setColorFerien('#f1c40f');
  };

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const needsOldPin = !!hasPin && !forcePinChange;
    if (needsOldPin && !/^\d{4}$/.test(oldPin.trim())) {
      setPinError('Bitte gib deine aktuelle PIN ein.');
      return;
    }
    if (!/^\d{4}$/.test(newPin.trim())) {
      setPinError('Bitte gib eine vierstellige PIN ein.');
      return;
    }
    setPinSaving(true);
    setPinError('');
    try {
      await onSave(
        { ...preferences, forcePinChange: false },
        newPin.trim(),
        undefined,
        needsOldPin ? oldPin.trim() : undefined
      );
      setPinModalOpen(false);
      setOldPin('');
      setNewPin('');
      setProfileNotice(forcePinChange ? 'PIN festgelegt.' : 'PIN geändert.');
    } catch (reason) {
      setPinError(reason instanceof Error ? reason.message : 'PIN konnte nicht geändert werden.');
    } finally {
      setPinSaving(false);
    }
  };

  const handleCreatePrivateCategory = async () => {
    if (!categoryName.trim()) return;
    setCategoryError('');
    try {
      const created = await createPrivateCategory(categoryName.trim(), categoryColor);
      setPrivateCategories(current => [...current, created]);
      setCategoryName('');
      await onCategoriesChanged?.();
    } catch (error: any) {
      setCategoryError(error.message || 'Kategorie konnte nicht erstellt werden.');
    }
  };

  const handleDeletePrivateCategory = async (category: EventCategory) => {
    if (!window.confirm(`Kategorie „${category.name}“ und alle zugehörigen privaten Termine löschen?`)) return;
    setCategoryError('');
    try {
      await deletePrivateCategory(category.id);
      setPrivateCategories(current => current.filter(item => item.id !== category.id));
      await onCategoriesChanged?.();
    } catch (error: any) {
      setCategoryError(error.message || 'Kategorie konnte nicht gelöscht werden.');
    }
  };

  if (!isOpen) return null;

  const courseSearch = courseQuery.trim().toLowerCase();
  const matchesCourseQuery = (course: Course) => !courseSearch || `${course.name} ${course.teacher}`.toLowerCase().includes(courseSearch);
  const lks = allCourses.filter(c => c.type === 'LK');
  const gks = allCourses.filter(c => c.type === 'GK');
  const ags = allCourses.filter(c => c.type === 'AG');
  const visibleLks = lks.filter(matchesCourseQuery);
  const visibleGks = gks.filter(matchesCourseQuery);
  const visibleAgs = ags.filter(matchesCourseQuery);
  const hasVisibleCourses = visibleLks.length + visibleGks.length + visibleAgs.length > 0;
  const customCourseColorCount = Object.keys(cleanCourseColors).length;
  const classLabel = className?.trim() ? `Klasse ${className.trim()}` : 'Konto';
  const themeIndex = Math.max(0, THEME_MODES.indexOf(themeMode));

  const renderCourseSection = (title: string, courses: Course[]) => {
    if (!courses.length) return null;
    return (
      <div key={title}>
        <h2 className="opt-group-title">{title}</h2>
        <div className="opt-chips">
          {courses.map(course => {
            const isSelected = selectedCourses.has(course.id);
            const customColor = courseColors[course.id];
            const currentColor = customColor || accentColor;
            return (
              <div key={course.id} className="opt-chip-wrap">
                <button
                  type="button"
                  onClick={() => toggleCourse(course.id)}
                  className={`opt-chip${isSelected ? ' on' : ''}`}
                  aria-pressed={isSelected}
                  aria-label={`${course.name} bei ${course.teacher}${isSelected ? ' abwählen' : ' auswählen'}`}
                >
                  <b>{course.name}</b>
                  <small>{course.teacher}</small>
                </button>
                {isSelected && (
                  <input
                    type="color"
                    value={currentColor}
                    onChange={e => handleCourseColorChange(course.id, e.target.value)}
                    className="opt-chip-color"
                    title={`Farbe für ${course.name} wählen`}
                    aria-label={`Farbe für ${course.name} wählen`}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderDesktopCourseSection = (title: string, courses: Course[]) => {
    if (!courses.length) return null;
    return (
      <div className="opt-desk-course-group" key={title}>
        <h3>{title}</h3>
        <div className="opt-desk-tiles">
          {courses.map(course => {
            const isSelected = selectedCourses.has(course.id);
            const customColor = courseColors[course.id];
            const currentColor = customColor || accentColor;
            return (
              <div key={course.id} className={`opt-desk-tile${isSelected ? ' on' : ''}`}>
                <button
                  type="button"
                  onClick={() => toggleCourse(course.id)}
                  className="opt-desk-tile-btn"
                  aria-pressed={isSelected}
                  aria-label={`${course.name} bei ${course.teacher}${isSelected ? ' abwählen' : ' auswählen'}`}
                >
                  <b>{course.name}</b>
                  <small>{course.teacher}</small>
                </button>
                {isSelected && (
                  <input
                    type="color"
                    value={currentColor}
                    onChange={e => handleCourseColorChange(course.id, e.target.value)}
                    className="opt-desk-tile-color"
                    title={`Farbe für ${course.name} wählen`}
                    aria-label={`Farbe für ${course.name} wählen`}
                  />
                )}
                {isSelected && customColor && (
                  <button
                    type="button"
                    className="opt-desk-tile-reset"
                    onClick={() => resetCourseColor(course.id)}
                    title="Standardfarbe"
                    aria-label={`Farbe für ${course.name} zurücksetzen`}
                  >
                    <RotateCcw aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      className={`calle-settings-page opt-page${isPage ? '' : ' is-modal'}`}
      data-theme={isDark ? 'dark' : 'light'}
      style={{ '--cal-pink': accentColor, '--cal-edge': accentColor, '--cal-bg': 'var(--shell-bg)', '--cal-surface': 'var(--shell-surface)', '--cal-field': 'var(--shell-field)', '--cal-border': 'var(--shell-border)', '--cal-text': 'var(--shell-text)', '--cal-muted': 'var(--shell-muted)' } as CSSProperties}
    >
      <div className="opt-wrap opt-mobile">
        <section className="opt-me" aria-label="Profil">
          <span className="opt-av" aria-hidden="true"><CalleIcon name="user" /></span>
          <div className="opt-me-text">
            <b>{username}</b>
            <small>{classLabel}</small>
          </div>
          <ExtrasMenu username={username} variant="compact" features={features} />
          <div className="opt-acts">
            <button type="button" onClick={openPinModal}>{hasPin ? 'PIN ändern' : 'PIN festlegen'}</button>
            {onLogout && <button type="button" className="out" onClick={() => onLogout()}>Abmelden</button>}
          </div>
          {profileNotice && <p className="opt-notice" role="status">{profileNotice}</p>}
        </section>

        {showCalendar && (
          <>
            <h2 className="opt-heading">Kalender</h2>
            <div className="opt-group">
              <button type="button" className="opt-row opt-chev" onClick={() => setSheet('courses')}>
                Meine Kurse
                <small>{selectedCourses.size} gewählt</small>
              </button>
              <button type="button" className="opt-row opt-chev" onClick={() => setSheet('colors')}>
                Kategorien und Farben
              </button>
            </div>
          </>
        )}

        {showSchedule && (
          <>
            <h2 className="opt-heading">Stundenplan</h2>
            <div className="opt-group">
              <label className="opt-row">
                Blöcke zusammenfassen
                <input
                  type="checkbox"
                  className="opt-sw"
                  checked={vpBlockMode}
                  onChange={e => setVpBlockMode(e.target.checked)}
                />
              </label>
              <label className="opt-row">
                Uhrzeiten anzeigen
                <input
                  type="checkbox"
                  className="opt-sw"
                  checked={vpShowTimes}
                  onChange={e => setVpShowTimes(e.target.checked)}
                />
              </label>
            </div>
          </>
        )}

        <h2 className="opt-heading">Aussehen</h2>
        <div className="opt-group">
          <div className="opt-block">
            <div className="opt-seg" style={{ '--i': themeIndex } as CSSProperties}>
              {THEME_MODES.map(m => (
                <button
                  key={m}
                  type="button"
                  className={themeMode === m ? 'on' : ''}
                  onClick={() => {
                    setThemeMode(m);
                    setDarkMode(m === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : m === 'dark');
                  }}
                >
                  {THEME_LABELS[m]}
                </button>
              ))}
            </div>
          </div>
          <div className="opt-block">
            <div className="opt-dots" role="group" aria-label="Akzentfarbe">
              {ACCENT_PRESETS.map(hex => (
                <button
                  key={hex}
                  type="button"
                  className={accentColor.toLowerCase() === hex ? 'on' : ''}
                  style={{ backgroundColor: hex }}
                  onClick={() => setAccentColor(hex)}
                  aria-label={`Akzentfarbe ${hex}`}
                />
              ))}
              <label className="opt-color-custom" title="Eigene Farbe">
                <input
                  type="color"
                  value={accentColor}
                  onChange={e => setAccentColor(e.target.value)}
                  className="opt-color"
                  aria-label="Eigene Akzentfarbe"
                />
              </label>
            </div>
          </div>
        </div>

        {onStartTour && (
          <div className="opt-group">
            <button type="button" className="opt-row opt-chev" onClick={() => onStartTour()}>
              Einführung starten
            </button>
          </div>
        )}

        <footer className="calle-set-foot">
          <LegalLinks themeMode={isDark ? 'dark' : 'light'} />
        </footer>
      </div>

      <div className="opt-desktop">
        <div className="opt-desk-main">
          <header className="opt-desk-header page-header">
            <h1>Optionen</h1>
            <span className="opt-desk-avatar" aria-hidden="true"><CalleIcon name="user" /></span>
            <div className="opt-desk-who">
              <b>{username}</b>
              <small>{classLabel}</small>
            </div>
            <button type="button" className="opt-desk-btn" onClick={openPinModal}>
              {hasPin ? 'PIN ändern' : 'PIN festlegen'}
            </button>
            {onLogout && (
              <button type="button" className="opt-desk-btn is-acc" onClick={() => onLogout()}>
                Abmelden
              </button>
            )}
          </header>
          {profileNotice && <p className="opt-desk-notice" role="status">{profileNotice}</p>}

          <div className="opt-desk-layout">
            {showCalendar && (
              <section className="opt-desk-card opt-desk-courses">
                <header className="opt-desk-card-head">
                  <h2>Meine Kurse</h2>
                  <small aria-live="polite">{selectedCourses.size} gewählt</small>
                  {customCourseColorCount > 0 && (
                    <button type="button" className="opt-desk-link" onClick={resetAllCourseColors}>
                      Farben zurücksetzen
                    </button>
                  )}
                  <label className="opt-desk-search">
                    <Search aria-hidden="true" />
                    <input
                      type="search"
                      value={courseQuery}
                      onChange={e => setCourseQuery(e.target.value)}
                      placeholder="Kurs oder Lehrkraft suchen"
                      aria-label="Kurse durchsuchen"
                    />
                  </label>
                </header>
                {selectedCourses.size === 0 && (
                  <p className="opt-desk-hint" role="status">Bitte wähle Kurse aus.</p>
                )}
                {hasVisibleCourses ? (
                  <div className="opt-desk-course-groups">
                    {renderDesktopCourseSection('Leistungskurse', visibleLks)}
                    {renderDesktopCourseSection('Grundkurse', visibleGks)}
                    {renderDesktopCourseSection('Arbeitsgemeinschaften', visibleAgs)}
                  </div>
                ) : (
                  <p className="opt-desk-empty">Keine Kurse für „{courseQuery.trim()}“ gefunden.</p>
                )}
              </section>
            )}

            <div className="opt-desk-side">
              {showCalendar && (
                <section className="opt-desk-card">
                  <h2>Kategorien</h2>
                  <div className="opt-desk-cats">
                    {categories.filter(cat => !cat.isPrivate).map(cat => {
                      const isOverridden = !!categoryColors[cat.id];
                      const currentColor = categoryColors[cat.id] || cat.color || '#3d60c7';
                      return (
                        <div key={cat.id} className="opt-desk-cat">
                          <span className="opt-desk-cat-name">{cat.name}</span>
                          <div className="opt-desk-cat-ctl">
                            {isOverridden && (
                              <button
                                type="button"
                                className="opt-desk-reset"
                                onClick={() => resetCategoryColor(cat.id)}
                              >
                                Standard
                              </button>
                            )}
                            <input
                              type="color"
                              value={currentColor}
                              onChange={e => handleCategoryColorChange(cat.id, e.target.value)}
                              title={`Farbe für ${cat.name}`}
                              aria-label={`Farbe für ${cat.name}`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="opt-desk-cats-head">
                    <h3>Eigene Kategorien</h3>
                    <span className="opt-desk-count">{privateCategories.length}/5</span>
                  </div>
                  {categoryError && <p className="opt-desk-error" role="alert">{categoryError}</p>}
                  {privateCategories.length === 0 ? (
                    <p className="opt-desk-empty">Noch keine eigenen Kategorien.</p>
                  ) : (
                    <div className="opt-desk-cats">
                      {privateCategories.map(cat => (
                        <div key={cat.id} className="opt-desk-cat-item">
                          <i style={{ backgroundColor: cat.color }} aria-hidden="true" />
                          <span>{cat.name}</span>
                          <button
                            type="button"
                            onClick={() => void handleDeletePrivateCategory(cat)}
                            aria-label={`${cat.name} löschen`}
                            title={`${cat.name} löschen`}
                          >
                            <Trash2 aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="opt-desk-new">
                    <input
                      type="text"
                      maxLength={64}
                      placeholder={privateCategories.length >= 5 ? 'Maximal 5 eigene Kategorien' : 'Neue Kategorie'}
                      value={categoryName}
                      disabled={privateCategories.length >= 5}
                      onChange={e => setCategoryName(e.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void handleCreatePrivateCategory();
                        }
                      }}
                      aria-label="Name der neuen Kategorie"
                    />
                    <input
                      type="color"
                      value={categoryColor}
                      onChange={e => setCategoryColor(e.target.value)}
                      title="Farbe wählen"
                      aria-label="Farbe der neuen Kategorie"
                    />
                    <button
                      type="button"
                      className="opt-desk-btn is-acc"
                      disabled={!categoryName.trim() || privateCategories.length >= 5}
                      onClick={() => void handleCreatePrivateCategory()}
                      aria-label="Kategorie hinzufügen"
                    >
                      <Plus aria-hidden="true" />
                      <span>Hinzufügen</span>
                    </button>
                  </div>
                </section>
              )}

              {showSchedule && <section className="opt-desk-card">
                <h2>Stundenplan</h2>
                <label className="opt-desk-row">
                  Blöcke zusammenfassen
                  <input
                    type="checkbox"
                    className="opt-desk-sw"
                    checked={vpBlockMode}
                    onChange={e => setVpBlockMode(e.target.checked)}
                  />
                </label>
                <label className="opt-desk-row">
                  Uhrzeiten anzeigen
                  <input
                    type="checkbox"
                    className="opt-desk-sw"
                    checked={vpShowTimes}
                    onChange={e => setVpShowTimes(e.target.checked)}
                  />
                </label>
              </section>}

              <section className="opt-desk-card">
                <h2>Aussehen</h2>
                <div className="opt-desk-seg" role="group" aria-label="Erscheinungsbild">
                  {THEME_MODES.map(m => (
                    <button
                      key={m}
                      type="button"
                      className={themeMode === m ? 'on' : ''}
                      onClick={() => {
                        setThemeMode(m);
                        setDarkMode(m === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : m === 'dark');
                      }}
                    >
                      {THEME_LABELS[m]}
                    </button>
                  ))}
                </div>
                <div className="opt-desk-dots" role="group" aria-label="Akzentfarbe">
                  {ACCENT_PRESETS.map(hex => (
                    <button
                      key={hex}
                      type="button"
                      className={accentColor.toLowerCase() === hex ? 'on' : ''}
                      style={{ backgroundColor: hex }}
                      onClick={() => setAccentColor(hex)}
                      aria-label={`Akzentfarbe ${hex}`}
                    />
                  ))}
                  <label className="opt-color-custom" title="Eigene Farbe">
                    <input
                      type="color"
                      value={accentColor}
                      onChange={e => setAccentColor(e.target.value)}
                      className="opt-color"
                      aria-label="Eigene Akzentfarbe"
                    />
                  </label>
                </div>
              </section>

              {onStartTour && (
                <section className="opt-desk-card">
                  <button type="button" className="opt-desk-btn is-acc opt-desk-tour-btn" onClick={() => onStartTour()}>
                    <Sparkles aria-hidden="true" />
                    <span>Einführung starten</span>
                  </button>
                </section>
              )}
            </div>
          </div>

        </div>
      </div>

      {sheet && (
        <section className="opt-sheet" role="dialog" aria-modal="true" aria-label={sheet === 'courses' ? 'Meine Kurse' : 'Kategorien und Farben'}>
          <div className="opt-sheet-top">
            <h1>{sheet === 'courses' ? 'Meine Kurse' : 'Kategorien und Farben'}</h1>
            <button type="button" onClick={() => setSheet(null)}>Fertig</button>
          </div>

          {sheet === 'courses' && (
            <>
              <label className="opt-search">
                <input
                  type="search"
                  value={courseQuery}
                  onChange={e => setCourseQuery(e.target.value)}
                  placeholder="Kurs oder Lehrkraft suchen"
                  aria-label="Kurse durchsuchen"
                />
              </label>
              {selectedCourses.size === 0 && (
                <p className="opt-err" role="status">Bitte wähle Kurse aus.</p>
              )}
              {customCourseColorCount > 0 && (
                <button type="button" className="opt-reset-link" onClick={resetAllCourseColors}>
                  Alle Kursfarben zurücksetzen
                </button>
              )}
              {hasVisibleCourses ? (
                <div className="opt-course-groups">
                  {renderCourseSection('Leistungskurse', visibleLks)}
                  {renderCourseSection('Grundkurse', visibleGks)}
                  {renderCourseSection('Arbeitsgemeinschaften', visibleAgs)}
                </div>
              ) : (
                <p className="opt-empty">Kein Kurs gefunden.</p>
              )}
            </>
          )}

          {sheet === 'colors' && (
            <>
              <div className="opt-group">
                {categories.map(cat => {
                  const currentColor = categoryColors[cat.id] || cat.color || '#3d60c7';
                  return (
                    <label className="opt-color-row" key={cat.id}>
                      {cat.name}
                      <input
                        type="color"
                        value={currentColor}
                        onChange={e => handleCategoryColorChange(cat.id, e.target.value)}
                        title={`Farbe für ${cat.name}`}
                        aria-label={`Farbe für ${cat.name}`}
                      />
                    </label>
                  );
                })}
              </div>

              <div className="opt-group-head">
                <h2 className="opt-group-title">Eigene Kategorien</h2>
                <span className="opt-count-pill">{privateCategories.length}/5</span>
              </div>
              {categoryError && <p className="opt-err" role="alert">{categoryError}</p>}
              {privateCategories.length > 0 && (
                <div className="opt-group">
                  {privateCategories.map(cat => (
                    <div className="opt-row" key={cat.id}>
                      <span className="opt-cat-dot" style={{ backgroundColor: cat.color }} aria-hidden="true" />
                      <span className="opt-cat-name">{cat.name}</span>
                      <button
                        type="button"
                        className="opt-cat-del"
                        onClick={() => void handleDeletePrivateCategory(cat)}
                        aria-label={`${cat.name} löschen`}
                        title={`${cat.name} löschen`}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="opt-cat-add">
                <input
                  type="text"
                  maxLength={64}
                  placeholder="Eigene Kategorie hinzufügen (max. 5)"
                  value={categoryName}
                  onChange={e => setCategoryName(e.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void handleCreatePrivateCategory();
                    }
                  }}
                  aria-label="Name der neuen Kategorie"
                />
                <input
                  type="color"
                  value={categoryColor}
                  onChange={e => setCategoryColor(e.target.value)}
                  title="Farbe wählen"
                  aria-label="Farbe der neuen Kategorie"
                />
                <button
                  type="button"
                  onClick={() => void handleCreatePrivateCategory()}
                  disabled={!categoryName.trim() || privateCategories.length >= 5}
                  aria-label="Kategorie hinzufügen"
                  title="Kategorie hinzufügen"
                >
                  <Plus aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {saveState === 'error' && saveError && (
        <button type="button" className="opt-save-bar" onClick={() => void retrySave()} role="alert">
          {saveError === 'Bitte wähle Kurse aus.' ? saveError : 'Nicht gespeichert. Erneut versuchen'}
        </button>
      )}

      {pinModalOpen && (
        <div
          className="calle-pin-overlay"
          onClick={event => { if (event.target === event.currentTarget) closePinModal(); }}
        >
          <div className="calle-pin-modal" role="dialog" aria-modal="true" aria-labelledby="calle-pin-title">
            <header>
              <h3 id="calle-pin-title">{forcePinChange || !hasPin ? 'PIN festlegen' : 'PIN ändern'}</h3>
              {!forcePinChange && (
                <button type="button" className="calle-set-close" onClick={closePinModal} aria-label="Schließen">
                  <X className="w-5 h-5" />
                </button>
              )}
            </header>
            {forcePinChange && <p>Lege eine neue vierstellige PIN fest, um fortzufahren.</p>}
            <form className="calle-set-form" onSubmit={handlePinSubmit}>
              <div className="calle-pin-fields">
                {hasPin && !forcePinChange && (
                  <label className="calle-field">
                    <span>Aktuelle PIN</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      autoComplete="current-password"
                      maxLength={4}
                      value={oldPin}
                      onChange={e => setOldPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                      autoFocus
                    />
                  </label>
                )}
                <label className="calle-field">
                  <span>{hasPin ? 'Neue PIN' : 'Vierstellige PIN'}</span>
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{4}"
                    autoComplete="new-password"
                    maxLength={4}
                    value={newPin}
                    onChange={e => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    autoFocus={!hasPin || forcePinChange}
                  />
                </label>
              </div>
              {pinError && <p className="calle-err" role="alert">{pinError}</p>}
              <div className="calle-set-actions">
                {!forcePinChange && (
                  <button type="button" className="calle-soft-btn" onClick={closePinModal}>Abbrechen</button>
                )}
                {forcePinChange && onLogout && (
                  <button type="button" className="calle-soft-btn" onClick={() => onLogout()}>Abmelden</button>
                )}
                <button type="submit" disabled={pinSaving} className="calle-primary-pill">
                  {pinSaving ? 'Speichert…' : 'PIN speichern'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
