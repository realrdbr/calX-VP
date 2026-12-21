import { useEffect, useState, FormEvent } from 'react';
import type { CSSProperties } from 'react';
import { UserPreferences, Course, EventCategory, COURSES as DEFAULT_COURSES } from '../types';
import { createPrivateCategory, deletePrivateCategory } from '../lib/api';
import { X, Trash2, Plus, Search, Check, RotateCcw } from 'lucide-react';
import LegalLinks from './LegalLinks';
import SettingsProfileCard from './SettingsProfileCard';
import SettingsAccordion from './SettingsAccordion';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  display?: 'modal' | 'page';
  onLogout?: () => void;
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
  onSave: (prefs: UserPreferences, newPin?: string, newCourses?: string[], oldPin?: string) => void | Promise<void>;
  username: string;
  className?: string;
  onCategoriesChanged?: () => Promise<void> | void;
}

const ACCENT_PRESETS = ['#f42b6a', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];

export default function SettingsModal({
  isOpen,
  onClose,
  display = 'modal',
  onLogout,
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
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({ kurse: true, stundenplan: false, aussehen: false });
  const toggleSection = (key: string) => setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const isPage = display === 'page';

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

  if (!isOpen) return null;

  const isDark = themeMode === 'system'
    ? (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    : themeMode === 'dark';

  const cleanCourseColors: Record<string, string> = {};
  for (const courseId of Object.keys(courseColors)) {
    const color: unknown = courseColors[courseId];
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) cleanCourseColors[courseId] = color;
  }

  const buildPreferences = (clearForcePin = false): UserPreferences => ({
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
    forcePinChange: clearForcePin ? false : forcePinChange,
  });

  const requestClose = () => {
    if (forcePinChange) {
      setPinModalOpen(true);
      return;
    }
    onClose();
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (forcePinChange) {
      setPinModalOpen(true);
      return;
    }
    if (!vpOnly && selectedCourses.size === 0) {
      setSaveError('Bitte wähle Kurse aus.');
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await onSave(
        buildPreferences(),
        undefined,
        Array.from(selectedCourses),
        undefined
      );
      onThemeModeChange?.(themeMode);
      onAccentColorChange?.(accentColor);
      if (!isPage) onClose();
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : 'Einstellungen konnten nicht gespeichert werden.');
    } finally {
      setSaving(false);
    }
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

  const renderCourseSection = (title: string, courses: Course[]) => {
    if (!courses.length) return null;
    return (
      <div className="calle-course-group">
        <div className="calle-course-group-head">
          <h5>{title}</h5>
          <span>{courses.length}</span>
        </div>
        <div className="calle-course-grid">
          {courses.map(course => {
            const isSelected = selectedCourses.has(course.id);
            const customColor = courseColors[course.id];
            const currentColor = customColor || accentColor;
            return (
              <div
                key={course.id}
                className={`calle-course-chip ${isSelected ? 'is-on' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => toggleCourse(course.id)}
                  className="calle-course-chip-select"
                  aria-pressed={isSelected}
                  aria-label={`${course.name} bei ${course.teacher}${isSelected ? ' abwählen' : ' auswählen'}`}
                >
                  <span className="calle-course-chip-title">
                    {isSelected && (
                      <span className="calle-course-chip-check" aria-hidden="true">
                        <Check />
                      </span>
                    )}
                    <strong>{course.name}</strong>
                  </span>
                  <span className="calle-course-chip-teacher">{course.teacher}</span>
                </button>
                {isSelected && (
                  <>
                    <input
                      type="color"
                      value={currentColor}
                      onChange={e => handleCourseColorChange(course.id, e.target.value)}
                      className="calle-course-color-input"
                      title={`Farbe für ${course.name} wählen`}
                      aria-label={`Farbe für ${course.name} wählen`}
                    />
                    {customColor && (
                      <button
                        type="button"
                        className="calle-course-chip-reset"
                        onClick={() => resetCourseColor(course.id)}
                        title="Standardfarbe"
                        aria-label={`Farbe für ${course.name} zurücksetzen`}
                      >
                        <RotateCcw aria-hidden="true" />
                      </button>
                    )}
                  </>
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
      className={isPage ? 'calle-settings-page' : 'cal-modal fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4'}
      data-theme={isDark ? 'dark' : 'light'}
      style={{ '--cal-pink': accentColor, '--cal-edge': accentColor } as CSSProperties}
    >
      <div className={isPage ? 'calle-settings-wrap' : 'cal-modal-panel calle-settings-modal'}>
        <header className="calle-set-head">
          <div>
            <h2>Einstellungen</h2>
            {isPage && !vpOnly && <p className="calle-set-subtitle">Kurse, Kategorien und Darstellung für deinen Kalender.</p>}
          </div>
          {!isPage && (
            <button type="button" onClick={requestClose} className="calle-set-close" aria-label="Schließen">
              <X className="w-5 h-5" />
            </button>
          )}
        </header>

        <SettingsProfileCard
          username={username}
          className={className}
          pinLabel={hasPin ? 'PIN ändern' : 'PIN festlegen'}
          onPinChange={openPinModal}
          onLogout={onLogout ? () => onLogout() : undefined}
          notice={profileNotice}
        />

        <form onSubmit={handleSubmit} className="calle-set-form">
          <div className="calle-set-scroll">
            <div className={`calle-set-layout${vpOnly ? ' is-simple' : ''}`}>
              {!vpOnly && (
                <SettingsAccordion
                  eyebrow="Kalender"
                  title="Kurse &amp; Kategorien"
                  open={openSections.kurse}
                  onToggle={() => toggleSection('kurse')}
                >
                    {selectedCourses.size === 0 && (
                      <p className="calle-course-required" role="status">Bitte wähle Kurse aus.</p>
                    )}
                    <div className="calle-set-group calle-courses-picker">
                      <div className="calle-set-group-head">
                        <div className="calle-course-tools">
                          <label className="calle-course-search">
                            <Search aria-hidden="true" />
                            <input
                              type="search"
                              value={courseQuery}
                              onChange={e => setCourseQuery(e.target.value)}
                              placeholder="Kurs oder Lehrkraft suchen"
                              aria-label="Kurse durchsuchen"
                            />
                          </label>
                          <span className="calle-set-count calle-set-count-pill" aria-live="polite">{selectedCourses.size} gewählt</span>
                          {customCourseColorCount > 0 && (
                            <button type="button" className="calle-course-colors-reset" onClick={resetAllCourseColors}>
                              Alle zurücksetzen
                            </button>
                          )}
                        </div>
                      </div>
                      {hasVisibleCourses ? (
                        <div className="calle-course-groups">
                          {renderCourseSection('Leistungskurse (LK)', visibleLks)}
                          {renderCourseSection('Grundkurse (GK)', visibleGks)}
                          {renderCourseSection('Arbeitsgemeinschaften (AG)', visibleAgs)}
                        </div>
                      ) : (
                        <p className="calle-empty-note">Keine Kurse für „{courseQuery.trim()}“ gefunden.</p>
                      )}
                    </div>

                    <div className="calle-cat-grid">
                      <div className="calle-set-group calle-private-cats">
                        <div className="calle-set-group-head">
                          <div>
                            <h4>Private Kategorien</h4>
                          </div>
                          <span className="calle-set-count calle-set-count-pill">{privateCategories.length}/5</span>
                        </div>
                        {categoryError && <div className="calle-err" role="alert">{categoryError}</div>}

                        <div className="calle-cat-add">
                          <input
                            maxLength={64}
                            placeholder="Neue Kategorie…"
                            value={categoryName}
                            onChange={e => setCategoryName(e.target.value)}
                            aria-label="Name der neuen Kategorie"
                          />
                          <input
                            type="color"
                            value={categoryColor}
                            onChange={e => setCategoryColor(e.target.value)}
                            className="calle-color-input"
                            title="Farbe wählen"
                            aria-label="Farbe der neuen Kategorie"
                          />
                          <button
                            type="button"
                            className="calle-primary-pill"
                            disabled={!categoryName.trim() || privateCategories.length >= 5}
                            onClick={handleCreatePrivateCategory}
                            aria-label="Kategorie hinzufügen"
                          >
                            <Plus aria-hidden="true" />
                            <span>Hinzufügen</span>
                          </button>
                        </div>

                        <div className="calle-cat-list">
                          {privateCategories.length === 0 ? (
                            <p className="calle-empty-note">Noch keine eigenen Kategorien.</p>
                          ) : privateCategories.map(cat => (
                            <div key={cat.id} className="calle-cat-item">
                              <i className="calle-cat-item-color" style={{ backgroundColor: cat.color }} aria-hidden="true" />
                              <span className="calle-cat-item-name">{cat.name}</span>
                              <button type="button" onClick={() => handleDeletePrivateCategory(cat)} aria-label={`${cat.name} löschen`} title={`${cat.name} löschen`}>
                                <Trash2 aria-hidden="true" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>

                      {categories.length > 0 && (
                        <div className="calle-set-group calle-category-colors">
                          <div className="calle-set-group-head">
                            <div>
                              <h4>Kategoriefarben</h4>
                            </div>
                          </div>
                          <div className="calle-cat-colors">
                            {categories.map(cat => {
                              const isOverridden = !!categoryColors[cat.id];
                              const currentColor = categoryColors[cat.id] || cat.color || '#3d60c7';
                              return (
                                <div key={cat.id} className={`calle-cat-color-item${isOverridden ? ' is-custom' : ''}`}>
                                  <span className="calle-cat-color-label">{cat.name}</span>
                                  <div className="calle-cat-color-control">
                                    {isOverridden && (
                                      <button
                                        type="button"
                                        className="calle-reset-link"
                                        onClick={() => {
                                          const next = { ...categoryColors };
                                          delete next[cat.id];
                                          setCategoryColors(next);
                                        }}
                                      >
                                        Standard
                                      </button>
                                    )}
                                    <input
                                      type="color"
                                      value={currentColor}
                                      onChange={e => handleCategoryColorChange(cat.id, e.target.value)}
                                      className="calle-color-input"
                                      title={`Farbe für ${cat.name}`}
                                      aria-label={`Farbe für ${cat.name}`}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                </SettingsAccordion>
              )}

              <div className="calle-set-side">
                <SettingsAccordion
                  eyebrow="Unterricht"
                  title="Stundenplan"
                  open={openSections.stundenplan}
                  onToggle={() => toggleSection('stundenplan')}
                >
                  <div className="calle-switch-list">
                    <button type="button" className={`calle-settings-switch-row${vpBlockMode ? ' is-on' : ''}`} aria-pressed={vpBlockMode} onClick={() => setVpBlockMode(value => !value)}>
                      <span><strong>Blöcke zusammenfassen</strong></span><i aria-hidden="true"><b /></i>
                    </button>
                    <button type="button" className={`calle-settings-switch-row${vpShowTimes ? ' is-on' : ''}`} aria-pressed={vpShowTimes} onClick={() => setVpShowTimes(value => !value)}>
                      <span><strong>Uhrzeiten anzeigen</strong></span><i aria-hidden="true"><b /></i>
                    </button>
                  </div>
                </SettingsAccordion>

                <SettingsAccordion
                  eyebrow="Darstellung"
                  title="Aussehen"
                  open={openSections.aussehen}
                  onToggle={() => toggleSection('aussehen')}
                >
                  <div className="calle-set-row">
                    <div>
                      <strong>Erscheinungsbild</strong>
                    </div>
                    <div className="calle-seg">
                      {(['system', 'light', 'dark'] as const).map(m => (
                        <button
                          key={m}
                          type="button"
                          className={themeMode === m ? 'is-on' : ''}
                          onClick={() => {
                            setThemeMode(m);
                            setDarkMode(m === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : m === 'dark');
                          }}
                        >
                          {m === 'system' ? 'Auto' : m === 'light' ? 'Hell' : 'Dunkel'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="calle-set-row">
                    <div>
                      <strong>Akzentfarbe</strong>
                    </div>
                    <div className="calle-swatches">
                      {ACCENT_PRESETS.map(hex => (
                        <button
                          key={hex}
                          type="button"
                          className={`calle-swatch ${accentColor.toLowerCase() === hex ? 'is-on' : ''}`}
                          style={{ backgroundColor: hex }}
                          onClick={() => setAccentColor(hex)}
                          aria-label={`Akzent ${hex}`}
                        />
                      ))}
                      <input
                        type="color"
                        value={accentColor}
                        onChange={e => setAccentColor(e.target.value)}
                        className="calle-color-input"
                        title="Eigene Farbe"
                        aria-label="Eigene Akzentfarbe"
                      />
                    </div>
                  </div>
                </SettingsAccordion>
              </div>
            </div>

            <div className="calle-set-actions">
              {saveError ? <p className="calle-err" role="alert">{saveError}</p> : <p className="calle-set-save-hint">Änderungen gelten nach dem Speichern für dein Konto.</p>}
              <button type="submit" disabled={saving} className="calle-primary-pill">
                {saving ? 'Speichert…' : 'Änderungen speichern'}
              </button>
            </div>

            <footer className="calle-set-foot">
              <LegalLinks themeMode={isDark ? 'dark' : 'light'} />
            </footer>
          </div>
        </form>
      </div>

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
