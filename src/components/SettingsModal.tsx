import { useState, FormEvent } from 'react';
import type { CSSProperties } from 'react';
import { UserPreferences, Course, EventCategory, COURSES as DEFAULT_COURSES } from '../types';
import { createPrivateCategory, deletePrivateCategory, submitFeedback } from '../lib/api';
import { X, Check, AlertCircle, Trash2, Plus } from 'lucide-react';
import LegalLinks from './LegalLinks';
import CalleIcon from './CalleIcon';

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
  defaultTab?: 'vp' | 'allgemein' | 'design' | 'kurse' | 'feedback';
  forcePinChange?: boolean;
  vpOnly?: boolean;
  onSave: (prefs: UserPreferences, newPin?: string, newCourses?: string[], oldPin?: string) => void | Promise<void>;
  username: string;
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
  defaultTab = 'allgemein',
  forcePinChange = false,
  vpOnly = false,
  onSave,
  username,
  onCategoriesChanged
}: Props) {
  const [activeTab, setActiveTab] = useState<'vp' | 'allgemein' | 'design' | 'kurse' | 'kategorien' | 'feedback'>(defaultTab);
  const [privateCategories, setPrivateCategories] = useState(() => categories.filter(category => category.isPrivate));
  const [categoryName, setCategoryName] = useState('');
  const [categoryColor, setCategoryColor] = useState('#64748b');
  const [categoryError, setCategoryError] = useState('');

  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackStatus, setFeedbackStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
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

  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [vpBlockMode, setVpBlockMode] = useState(preferences.vpBlockMode ?? true);
  const [vpShowTimes, setVpShowTimes] = useState(preferences.vpShowTimes ?? false);

  const normalizedInitial = (initialCourses || []).map(id => id === 'Chor' ? 'CHO' : id);
  const [selectedCourses, setSelectedCourses] = useState<Set<string>>(new Set(normalizedInitial));

  if (!isOpen) return null;

  const isDark = themeMode === 'system'
    ? (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    : themeMode === 'dark';

  const requestClose = () => {
    if (forcePinChange) {
      alert('Bitte ändere zuerst deine PIN.');
      setActiveTab('allgemein');
      return;
    }
    onClose();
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (forcePinChange && !/^\d{4}$/.test(newPin.trim())) {
      alert('Bitte lege zuerst eine neue vierstellige PIN fest.');
      setActiveTab('allgemein');
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await onSave(
        {
          darkMode,
          themeMode,
          accentColor,
          colorKlausur: categoryColors['KLAUSUR'] || colorKlausur,
          colorHausaufgabe: categoryColors['HAUSAUFGABE'] || colorHausaufgabe,
          colorSonstiges: categoryColors['SONSTIGES'] || colorSonstiges,
          colorFerien: categoryColors['FERIEN'] || colorFerien,
          categoryColors,
          vpBlockMode,
          vpShowTimes,
          forcePinChange: false
        },
        newPin.trim() !== '' ? newPin.trim() : undefined,
        Array.from(selectedCourses),
        oldPin.trim() !== '' ? oldPin.trim() : undefined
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

  const handleFeedbackSubmit = async () => {
    if (!feedbackText.trim()) return;
    setFeedbackStatus('sending');
    try {
      await submitFeedback(username, feedbackText.trim());
      setFeedbackStatus('success');
      setFeedbackText('');
      setTimeout(() => setFeedbackStatus('idle'), 3000);
    } catch {
      setFeedbackStatus('error');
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

  const lks = allCourses.filter(c => c.type === 'LK');
  const gks = allCourses.filter(c => c.type === 'GK');
  const ags = allCourses.filter(c => c.type === 'AG');

  const tabList: Array<{ id: typeof activeTab; label: string }> = [
    { id: 'vp', label: 'VP-Plan' },
    ...(!vpOnly ? [{ id: 'kurse' as const, label: 'Meine Kurse' }] : []),
    { id: 'allgemein', label: hasPin ? 'PIN ändern' : 'PIN vergeben' },
    { id: 'design', label: 'Aussehen' },
    ...(!vpOnly ? [{ id: 'kategorien' as const, label: 'Kategorien' }] : []),
    ...(!vpOnly ? [{ id: 'feedback' as const, label: 'Kritik' }] : [])
  ];

  const renderCourseSection = (title: string, courses: Course[]) => (
    <div className="calle-set-group">
      <h4>{title}</h4>
      <div className="calle-course-grid">
        {courses.map(course => {
          const isSelected = selectedCourses.has(course.id);
          return (
            <button
              key={course.id}
              type="button"
              onClick={() => toggleCourse(course.id)}
              className={`calle-course-chip ${isSelected ? 'is-on' : ''}`}
              style={isSelected ? { borderColor: accentColor, backgroundColor: `${accentColor}1c`, color: accentColor } : undefined}
            >
              <strong>{course.name}</strong>
              <span>{course.teacher}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      className={isPage ? 'calle-settings-page' : 'cal-modal fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4'}
      data-theme={isDark ? 'dark' : 'light'}
      style={{ '--cal-pink': accentColor } as CSSProperties}
    >
      <div className={isPage ? 'calle-settings-wrap' : 'cal-modal-panel calle-settings-modal'}>
        <header className="calle-set-head">
          <div>
            <h2>Einstellungen</h2>
            <span className="calle-set-user">{username}</span>
          </div>
          {!isPage && (
            <button type="button" onClick={requestClose} className="calle-set-close" aria-label="Schließen">
              <X className="w-5 h-5" />
            </button>
          )}
        </header>

        <div className="calle-set-tabs" role="tablist">
          {tabList.map(t => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className={`calle-set-tab ${activeTab === t.id ? 'is-on' : ''}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="calle-set-form">
          <div className="calle-set-scroll">
            {activeTab === 'vp' && (
              <div className="calle-set-card">
                <div className="calle-set-intro"><h3>Vertretungsplan</h3><p>Darstellung und Standardwerte für deinen Plan.</p></div>
                <button type="button" className={`calle-settings-switch-row${vpBlockMode ? ' is-on' : ''}`} aria-pressed={vpBlockMode} onClick={() => setVpBlockMode(value => !value)}>
                  <span><strong>Blöcke zusammenfassen</strong><small>Doppelstunden als Blöcke anzeigen</small></span><i aria-hidden="true"><b /></i>
                </button>
                <button type="button" className={`calle-settings-switch-row${vpShowTimes ? ' is-on' : ''}`} aria-pressed={vpShowTimes} onClick={() => setVpShowTimes(value => !value)}>
                  <span><strong>Uhrzeiten anzeigen</strong><small>Beginn und Ende jeder Stunde einblenden</small></span><i aria-hidden="true"><b /></i>
                </button>
              </div>
            )}
            {activeTab === 'kurse' && (
              <div className="calle-set-card">
                <div className="calle-set-intro">
                  <h3>Kurswahl</h3>
                  <p>Wähle deine LKs, GKs und AGs für Kalender und Vertretungsplan.</p>
                </div>
                {renderCourseSection('Leistungskurse (LK)', lks)}
                {renderCourseSection('Grundkurse (GK)', gks)}
                {renderCourseSection('Arbeitsgemeinschaften (AG)', ags)}
              </div>
            )}

            {activeTab === 'allgemein' && (
              <div className="calle-set-card">
                <div className="calle-set-intro">
                  <h3>Sicherheit</h3>
                  <p>Schütze deinen Account mit einem 4-stelligen PIN-Code.</p>
                </div>

                <div className="calle-pin-fields">
                  {hasPin && !forcePinChange && (
                    <label className="calle-field">
                      <span>Aktueller PIN-Code</span>
                      <input
                        type="password"
                        inputMode="numeric"
                        pattern="[0-9]{4}"
                        autoComplete="current-password"
                        maxLength={4}
                        value={oldPin}
                        onChange={e => setOldPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="••••"
                      />
                    </label>
                  )}

                  <label className="calle-field">
                    <span>{forcePinChange ? 'Neue persönliche PIN festlegen' : hasPin ? 'Neuer PIN-Code (optional)' : '4-stelliger PIN-Code'}</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      autoComplete="new-password"
                      maxLength={4}
                      value={newPin}
                      onChange={e => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                    />
                  </label>
                </div>
                {vpOnly && <a className="calle-primary-pill vp-only-notifications-link" href={`/${encodeURIComponent(username)}/vp/abos`}>Mitteilungen einstellen</a>}

              </div>
            )}

            {activeTab === 'design' && (
              <div className="calle-set-card">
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
                    />
                  </div>
                </div>

                {!vpOnly && <div className="calle-set-group">
                  <h4>Kategoriefarben</h4>
                  <div className="calle-cat-colors">
                    {categories.map(cat => {
                      const isOverridden = !!categoryColors[cat.id];
                      const currentColor = categoryColors[cat.id] || cat.color || '#3d60c7';
                      return (
                        <div key={cat.id} className="calle-set-row">
                          <span>{cat.name}</span>
                          <div className="flex items-center gap-2">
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
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>}
              </div>
            )}

            {activeTab === 'kategorien' && (
              <div className="calle-set-card">
                <div className="calle-set-intro">
                  <h3>Private Kategorien</h3>
                  <p>Nur für dich sichtbar. Maximal 5 private Kategorien.</p>
                </div>

                {categoryError && <div className="calle-err">{categoryError}</div>}

                <div className="calle-cat-add">
                  <input
                    maxLength={64}
                    placeholder="Neue Kategorie…"
                    value={categoryName}
                    onChange={e => setCategoryName(e.target.value)}
                  />
                  <input
                    type="color"
                    value={categoryColor}
                    onChange={e => setCategoryColor(e.target.value)}
                    className="calle-color-input"
                  />
                  <button
                    type="button"
                    className="calle-primary-pill"
                    disabled={!categoryName.trim() || privateCategories.length >= 5}
                    onClick={handleCreatePrivateCategory}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                <div className="calle-cat-list">
                  {privateCategories.map(cat => (
                    <div key={cat.id} className="calle-set-row">
                      <span className="flex items-center gap-2 font-semibold">
                        <i className="w-3 h-3 rounded-full inline-block" style={{ backgroundColor: cat.color }} />
                        {cat.name}
                      </span>
                      <button type="button" onClick={() => handleDeletePrivateCategory(cat)} className="text-rose-500 p-1" aria-label={`${cat.name} löschen`}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  {!privateCategories.length && <p className="calle-muted-note">Noch keine privaten Kategorien angelegt.</p>}
                </div>
              </div>
            )}

            {activeTab === 'feedback' && (
              <div className="calle-set-card">
                <div className="calle-set-intro">
                  <h3>Kritik & Ideen</h3>
                  <p>Nachricht wird als {username} gespeichert.</p>
                </div>
                <textarea
                  value={feedbackText}
                  onChange={e => setFeedbackText(e.target.value)}
                  placeholder="Was läuft noch nicht rund? Welche Features fehlen dir?"
                  rows={4}
                  className="calle-textarea"
                />
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleFeedbackSubmit}
                    disabled={feedbackStatus === 'sending' || !feedbackText.trim()}
                    className="calle-primary-pill"
                  >
                    {feedbackStatus === 'sending' ? 'Sendet…' : feedbackStatus === 'success' ? <><Check className="w-4 h-4" /> Gesendet</> : 'Absenden'}
                  </button>
                  {feedbackStatus === 'error' && (
                    <span className="text-xs text-rose-500 flex items-center gap-1"><AlertCircle className="w-4 h-4" /> Fehler beim Senden.</span>
                  )}
                </div>
              </div>
            )}

            {activeTab !== 'feedback' && (
              <div className="calle-set-actions">
                {saveError && <p className="calle-err">{saveError}</p>}
                <button type="submit" disabled={saving} className="calle-primary-pill">
                  {saving ? 'Speichert…' : 'Änderungen speichern'}
                </button>
              </div>
            )}

            {/* Mobil-Bereich für Abmelden & Rechtliches (da oberes Menü entfällt) */}
            {isPage && (
              <div className="calle-set-mobile-foot">
                {onLogout && (
                  <button type="button" className="calle-logout-pill" onClick={onLogout}>
                    <CalleIcon name="logout" />
                    Abmelden ({username})
                  </button>
                )}
                <LegalLinks themeMode={isDark ? 'dark' : 'light'} />
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
