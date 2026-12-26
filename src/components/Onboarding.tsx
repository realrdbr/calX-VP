import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import info from '../../public/info.json';
import { COURSES, Course } from '../types';
import { fetchCourses, getApiUrl } from '../lib/api';
import './onboarding.css';

type StepKey = 'info' | 'pin' | 'courses' | 'vpSubjects' | 'intro';

export interface OnboardingSubjectData {
  className: string;
  options: Array<{ key: string; label: string }>;
  selectedKeys: string[];
}

interface Props {
  variant: 'calendar' | 'vp';
  username: string;
  infoAcknowledged: boolean;
  hasPin: boolean;
  forcePinChange: boolean;
  initialCourses?: string[];
  onAcknowledgeInfo: () => Promise<void>;
  onSavePin: (pin: string, oldPin?: string) => Promise<void>;
  onSaveCourses?: (courses: string[]) => Promise<void>;
  onLoadSubjects?: () => Promise<OnboardingSubjectData | null>;
  onSaveSubjects?: (className: string, keys: string[]) => Promise<void>;
  onFinish: (action: 'tour' | 'done') => void;
}

const COURSE_GROUPS: Array<{ type: Course['type']; label: string }> = [
  { type: 'LK', label: 'Leistungskurse' },
  { type: 'GK', label: 'Grundkurse' },
  { type: 'AG', label: 'Arbeitsgemeinschaften' },
];

function subjectLabelParts(label: string): [string, string] {
  const match = /^(.+?)\s*\((.+)\)\s*$/.exec(label.trim());
  if (match) return [match[1]!.trim(), match[2]!.trim()];
  return [label.trim(), ''];
}

export default function Onboarding({
  variant,
  username,
  infoAcknowledged,
  hasPin,
  forcePinChange,
  initialCourses = [],
  onAcknowledgeInfo,
  onSavePin,
  onSaveCourses,
  onLoadSubjects,
  onSaveSubjects,
  onFinish,
}: Props) {
  const [steps] = useState<StepKey[]>(() => {
    const list: StepKey[] = [];
    if (!infoAcknowledged) list.push('info');
    if (!hasPin || forcePinChange || !infoAcknowledged) list.push('pin');
    if (variant === 'calendar' && onSaveCourses) list.push('courses');
    if (onLoadSubjects && onSaveSubjects) list.push('vpSubjects');
    list.push('intro');
    return list;
  });
  const [stepIndex, setStepIndex] = useState(0);
  const step = steps[Math.min(stepIndex, steps.length - 1)]!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [supportMail, setSupportMail] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [oldPin, setOldPin] = useState('');
  const [courseList, setCourseList] = useState<Course[]>(COURSES);
  const [selectedCourses, setSelectedCourses] = useState<string[]>(initialCourses);
  const [subjectData, setSubjectData] = useState<OnboardingSubjectData | null>(null);
  const [subjectKeys, setSubjectKeys] = useState<string[]>([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsRetryKey, setSubjectsRetryKey] = useState(0);
  const subjectsRequested = useRef(false);
  const loadSubjectsRef = useRef(onLoadSubjects);
  loadSubjectsRef.current = onLoadSubjects;

  const pinOptional = hasPin && !forcePinChange;
  const needsOldPin = variant === 'calendar' && hasPin && !forcePinChange;

  const goNext = () => {
    setError('');
    setStepIndex(index => Math.min(index + 1, steps.length - 1));
  };

  useEffect(() => {
    let active = true;
    fetch(`${getApiUrl()}/api/legal`)
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (active && data && typeof data.supportMail === 'string') setSupportMail(data.supportMail);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (variant !== 'calendar') return;
    let active = true;
    fetchCourses()
      .then(list => {
        if (active && Array.isArray(list) && list.length > 0) setCourseList(list as Course[]);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [variant]);

  useEffect(() => {
    if (step !== 'vpSubjects' || !loadSubjectsRef.current || subjectData || subjectsRequested.current) return;
    subjectsRequested.current = true;
    let active = true;
    setSubjectsLoading(true);
    setError('');
    void loadSubjectsRef.current()
      .then(data => {
        if (!active) return;
        if (!data || data.options.length === 0) {
          setSubjectsLoading(false);
          setStepIndex(index => Math.min(index + 1, steps.length - 1));
          return;
        }
        setSubjectData(data);
        setSubjectKeys(data.selectedKeys ?? []);
      })
      .catch(reason => {
        if (!active) return;
        subjectsRequested.current = false;
        setError(reason instanceof Error ? reason.message : 'Fächer konnten nicht geladen werden.');
      })
      .finally(() => {
        if (active) setSubjectsLoading(false);
      });
    return () => { active = false; };
  }, [step, subjectData, subjectsRetryKey, steps.length]);

  const handleInfo = async () => {
    setBusy(true);
    setError('');
    try {
      await onAcknowledgeInfo();
      goNext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Bestätigung konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const handlePin = async (skip = false) => {
    if (skip) {
      goNext();
      return;
    }
    if (pin.length !== 4) {
      setError('Die PIN muss aus vier Ziffern bestehen.');
      return;
    }
    if (pin !== pinConfirm) {
      setError('Die PIN-Wiederholung stimmt nicht überein.');
      return;
    }
    if (needsOldPin && oldPin.length !== 4) {
      setError('Bitte gib deine aktuelle PIN ein.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSavePin(pin, needsOldPin ? oldPin : undefined);
      setPin('');
      setPinConfirm('');
      setOldPin('');
      goNext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'PIN konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const handleCourses = async () => {
    if (!onSaveCourses) {
      goNext();
      return;
    }
    if (selectedCourses.length === 0 && courseList.length > 0) {
      setError('Bitte wähle mindestens ein Fach aus.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSaveCourses(selectedCourses);
      goNext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Fächer konnten nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubjects = async () => {
    if (!onSaveSubjects || !subjectData) {
      goNext();
      return;
    }
    if (subjectKeys.length === 0) {
      setError('Bitte wähle mindestens ein Fach aus.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSaveSubjects(subjectData.className, subjectKeys);
      goNext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Fächer konnten nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const retrySubjects = () => {
    setError('');
    subjectsRequested.current = false;
    setSubjectsRetryKey(key => key + 1);
  };

  const support = supportMail || 'calle lädt …';
  const progress = steps.length > 1 ? (stepIndex / (steps.length - 1)) * 100 : 100;

  return (
    <div className="onboarding-overlay" role="dialog" aria-modal="true" aria-label="Einrichtung">
      <section className="onboarding-card">
        <div className="onboarding-progress">
          <div className="onboarding-progress-head">
            <span>Einrichtung</span>
            <span>Schritt {Math.min(stepIndex + 1, steps.length)} von {steps.length}</span>
          </div>
          <div className="onboarding-progress-track" aria-hidden="true">
            <i style={{ width: `${progress}%` }} />
          </div>
        </div>

        {step === 'info' && (
          <>
            <h1>Willkommen bei calle{username ? `, ${username}` : ''}!</h1>
            <p className="onboarding-lead">Bitte lies kurz die wichtigsten Infos durch und markiere sie als gelesen.</p>
            <div className="onboarding-info">
              {info.paragraphs.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
              <p>{info.supportPrefix} {support}.</p>
              <p><a href={info.repository} target="_blank" rel="noopener noreferrer">Quellcode auf GitHub</a></p>
              <p>{info.license}</p>
            </div>
            <div className="onboarding-actions">
              <button type="button" className="onboarding-primary" disabled={busy} onClick={() => void handleInfo()}>
                {busy ? 'Wird gespeichert …' : 'Als gelesen markieren & weiter'}
              </button>
            </div>
          </>
        )}

        {step === 'pin' && (
          <>
            <h1>{pinOptional ? 'PIN ändern' : 'PIN festlegen'}</h1>
            <p className="onboarding-lead">
              {pinOptional
                ? 'Du kannst deine PIN jetzt ändern – oder direkt weitergehen.'
                : 'Lege eine vierstellige PIN für dein Konto fest. Mit dieser PIN meldest du dich auf allen Geräten an.'}
            </p>
            <div className="onboarding-form">
              {needsOldPin && (
                <label>
                  Aktuelle PIN
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="current-password"
                    maxLength={4}
                    value={oldPin}
                    onChange={event => setOldPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                  />
                </label>
              )}
              <label>
                Neue PIN
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={pin}
                  onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                />
              </label>
              <label>
                Neue PIN wiederholen
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={pinConfirm}
                  onChange={event => setPinConfirm(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                />
              </label>
            </div>
            <div className="onboarding-actions">
              {pinOptional && (
                <button type="button" className="onboarding-secondary" disabled={busy} onClick={() => handlePin(true)}>
                  Weiter ohne Änderung
                </button>
              )}
              <button type="button" className="onboarding-primary" disabled={busy} onClick={() => void handlePin(false)}>
                {busy ? 'Wird gespeichert …' : pinOptional ? 'PIN ändern' : 'PIN speichern'}
              </button>
            </div>
          </>
        )}

        {step === 'courses' && (
          <>
            <h1>Deine Kurse</h1>
            <p className="onboarding-lead">Wähle alle Kurse und Fächer aus, die du im Kalender sehen möchtest.</p>
            <div className="onboarding-subjects">
              {courseList.length === 0 && <p className="onboarding-note">Für diese Schule sind keine Fächer hinterlegt.</p>}
              {COURSE_GROUPS.map(group => {
                const items = courseList.filter(course => course.type === group.type);
                if (items.length === 0) return null;
                return (
                  <div key={group.type} className="onboarding-subject-group">
                    <h2>{group.label}</h2>
                    <div className="onboarding-chips">
                      {items.map(course => {
                        const active = selectedCourses.includes(course.id);
                        return (
                          <button
                            key={course.id}
                            type="button"
                            className={`onboarding-chip${active ? ' is-active' : ''}`}
                            aria-pressed={active}
                            onClick={() => setSelectedCourses(current =>
                              current.includes(course.id)
                                ? current.filter(id => id !== course.id)
                                : [...current, course.id])}
                          >
                            <b>{course.name}</b>
                            {course.teacher && <small>{course.teacher}</small>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="onboarding-note">Nur Termine deiner ausgewählten Kurse werden dir angezeigt. Du kannst die Auswahl später in den Optionen ändern.</p>
            <div className="onboarding-actions">
              <button type="button" className="onboarding-primary" disabled={busy || (courseList.length > 0 && selectedCourses.length === 0)} onClick={() => void handleCourses()}>
                {busy ? 'Wird gespeichert …' : 'Kurse übernehmen & weiter'}
              </button>
            </div>
          </>
        )}

        {step === 'vpSubjects' && (
          <>
            <h1>Deine Fächer im Vertretungsplan</h1>
            <p className="onboarding-lead">
              {variant === 'vp'
                ? 'Wähle alle Fächer aus, die du im Vertretungsplan sehen möchtest.'
                : 'Lege fest, welche Fächer du im Vertretungsplan und in den Mitteilungen sehen möchtest.'}
            </p>
            {subjectsLoading && (
              <div className="onboarding-loading" role="status">
                <span className="onboarding-spinner" aria-hidden="true" />
                <span>Fächer werden geladen …</span>
              </div>
            )}
            {!subjectsLoading && !subjectData && !error && (
              <p className="onboarding-note">Fächer werden vorbereitet …</p>
            )}
            {subjectData && (
              <>
                <div className="onboarding-select-tools">
                  <span>{subjectKeys.length} von {subjectData.options.length} Fächern ausgewählt</span>
                  <div>
                    <button type="button" className="onboarding-link-button" onClick={() => setSubjectKeys(subjectData.options.map(option => option.key))}>Alle auswählen</button>
                    <button type="button" className="onboarding-link-button" onClick={() => setSubjectKeys([])}>Auswahl leeren</button>
                  </div>
                </div>
                <div className="onboarding-subjects">
                  <div className="onboarding-subject-group">
                    <h2>{subjectData.className ? `Klasse ${subjectData.className}` : 'Fächer'}</h2>
                    <div className="onboarding-chips">
                      {subjectData.options.map(option => {
                        const active = subjectKeys.includes(option.key);
                        const [name, teacher] = subjectLabelParts(option.label);
                        return (
                          <button
                            key={option.key}
                            type="button"
                            className={`onboarding-chip${active ? ' is-active' : ''}`}
                            aria-pressed={active}
                            onClick={() => setSubjectKeys(current =>
                              current.includes(option.key)
                                ? current.filter(key => key !== option.key)
                                : [...current, option.key])}
                          >
                            <b>{name}</b>
                            {teacher && <small>{teacher}</small>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <p className="onboarding-note">Diese Auswahl filtert deinen Vertretungsplan und deine Mitteilungen. Presets im Vertretungsplan kannst du später ergänzen.</p>
              </>
            )}
            <div className="onboarding-actions">
              {error && !subjectData && !subjectsLoading && (
                <button type="button" className="onboarding-secondary" onClick={retrySubjects}>
                  Erneut versuchen
                </button>
              )}
              <button
                type="button"
                className="onboarding-primary"
                disabled={busy || subjectsLoading || !subjectData || subjectKeys.length === 0}
                onClick={() => void handleSubjects()}
              >
                {busy ? 'Wird gespeichert …' : 'Fächer übernehmen & weiter'}
              </button>
            </div>
          </>
        )}

        {step === 'intro' && (
          <>
            <div className="onboarding-intro-head">
              <span className="onboarding-intro-icon" aria-hidden="true"><Check size={22} /></span>
              <div>
                <h1>Alles eingerichtet{username ? `, ${username}` : ''}!</h1>
                <p className="onboarding-lead">Soll ich dir kurz zeigen, wo alles ist?</p>
              </div>
            </div>
            <div className="onboarding-actions onboarding-intro-actions">
              <button type="button" className="onboarding-secondary" onClick={() => onFinish('done')}>
                Ohne Einführung
              </button>
              <button type="button" className="onboarding-primary onboarding-start-tour" onClick={() => onFinish('tour')}>
                Einführung starten
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        {error && <p className="onboarding-error" role="alert">{error}</p>}
      </section>
    </div>
  );
}
