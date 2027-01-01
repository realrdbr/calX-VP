import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { addDays, format } from 'date-fns';
import { de } from 'date-fns/locale';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fetchCategories, fetchEvents, getApiUrl, invalidateCalendarEventsCache } from '../lib/api';
import { courseColorInk } from '../lib/courseColor';
import { OVERVIEW_REFRESH_EVENT, VP_SUBJECT_COLORS_EVENT } from '../lib/overviewRefresh';
import { AppEvent, COURSES, EventCategory } from '../types';
import FreeRoomsPicker from './FreeRoomsPicker';

type VpDayLesson = {
  period: number;
  subject: string;
  colorCandidates: string[];
  teacher: string;
  room: string;
  info: string;
  cancelled: boolean;
  changed: boolean;
  fachänderung: boolean;
  lehreränderung: boolean;
  raumänderung: boolean;
  klassenänderung: boolean;
};

type VpDayState = {
  loading: boolean;
  error: string | null;
  unterrichtsfrei: boolean;
  planAvailable: boolean;
  lessons: VpDayLesson[];
};

const SWITCH_HOUR = 17;
const DAY_MS = 24 * 60 * 60 * 1000;

function initialTargetDate(): Date {
  const now = new Date();
  let target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() >= SWITCH_HOUR) target = addDays(target, 1);
  const day = target.getDay();
  if (day === 6) target = addDays(target, 2);
  else if (day === 0) target = addDays(target, 1);
  return target;
}

function dayLabel(date: Date, today: Date): string {
  const diff = Math.round((date.getTime() - today.getTime()) / DAY_MS);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Morgen';
  if (diff === -1) return 'Gestern';
  return format(date, 'EEEE', { locale: de });
}

function courseName(courseId: string, categories: EventCategory[]): string {
  if (courseId.startsWith('PRIVATE:')) return courseId.slice('PRIVATE:'.length) || 'Privat';
  if (courseId === 'ALLGEMEIN') return 'Allgemein';
  if (courseId === 'CHO' || courseId === 'Cho' || courseId === 'Chor') return 'Chor';
  return COURSES.find(course => course.id === courseId)?.name || courseId;
}

function textValue(value: unknown): string {
  return String(value ?? '').trim();
}

function meaningfulValue(value: unknown): string {
  const text = textValue(value);
  return text && !['-', '--', '---', '–', '—'].includes(text) ? text : '';
}

function normalizeSubjectColors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, color] of Object.entries(value as Record<string, unknown>)) {
    if (key.startsWith('subject:') && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
      result[key] = color.toLowerCase();
    }
  }
  return result;
}

function findSubjectColor(
  subjectColors: Record<string, string> | undefined,
  candidates: readonly (string | null | undefined)[],
): string | undefined {
  if (!subjectColors) return undefined;
  for (const raw of candidates) {
    const candidate = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!candidate) continue;
    const color = subjectColors[`subject:${candidate}`];
    if (color) return color;
  }
  return undefined;
}

export default function DailyOverview({ vpOnly, vpEnabled = true, calendarEnabled = true, blockMode = true, courseColors = {} }: { vpOnly: boolean; vpEnabled?: boolean; calendarEnabled?: boolean; blockMode?: boolean; courseColors?: Record<string, string> }) {
  const showCalendar = !vpOnly && calendarEnabled;
  const showVp = vpEnabled;
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);
  const [selectedDate, setSelectedDate] = useState<Date>(initialTargetDate);
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [eventsLoading, setEventsLoading] = useState(showCalendar);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [vpDay, setVpDay] = useState<VpDayState>({
    loading: true,
    error: null,
    unterrichtsfrei: false,
    planAvailable: false,
    lessons: [],
  });
  const [refreshTick, setRefreshTick] = useState(0);
  const [vpSubjectColors, setVpSubjectColors] = useState<Record<string, string>>({});
  const eventsLoadedRef = useRef(false);
  const vpDayLoadedKeyRef = useRef<string | null>(null);

  const selectedKey = format(selectedDate, 'yyyy-MM-dd');
  const selectedDayTitle = dayLabel(selectedDate, today);
  const selectedWeekday = format(selectedDate, 'EEEE', { locale: de });
  const selectedDateLine = selectedDayTitle === selectedWeekday
    ? format(selectedDate, 'd. MMMM', { locale: de })
    : format(selectedDate, 'EEEE, d. MMMM', { locale: de });

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setRefreshTick(tick => tick + 1);
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const refreshNow = () => {
      invalidateCalendarEventsCache();
      setRefreshTick(tick => tick + 1);
    };
    window.addEventListener(OVERVIEW_REFRESH_EVENT, refreshNow);
    return () => window.removeEventListener(OVERVIEW_REFRESH_EVENT, refreshNow);
  }, []);

  useEffect(() => {
    const onSubjectColors = (event: Event) => {
      const detail = (event as CustomEvent<{ subjectColors?: unknown }>).detail;
      setVpSubjectColors(normalizeSubjectColors(detail?.subjectColors));
    };
    window.addEventListener(VP_SUBJECT_COLORS_EVENT, onSubjectColors);
    return () => window.removeEventListener(VP_SUBJECT_COLORS_EVENT, onSubjectColors);
  }, []);

  useEffect(() => {
    if (!showCalendar) {
      setEvents([]);
      setCategories([]);
      setEventsError(null);
      setEventsLoading(false);
      return;
    }
    let active = true;
    if (!eventsLoadedRef.current) setEventsLoading(true);
    const load = async () => {
      try {
        const [loadedEvents, loadedCategories] = await Promise.all([
          fetchEvents() as Promise<AppEvent[]>,
          fetchCategories() as Promise<EventCategory[]>,
        ]);
        if (!active) return;
        setEvents(Array.isArray(loadedEvents) ? loadedEvents : []);
        setCategories(Array.isArray(loadedCategories) ? loadedCategories : []);
        setEventsError(null);
      } catch {
        if (active && !eventsLoadedRef.current) setEventsError('Termine sind gerade nicht verfügbar.');
      } finally {
        if (active) {
          eventsLoadedRef.current = true;
          setEventsLoading(false);
        }
      }
    };
    void load();
    return () => { active = false; };
  }, [showCalendar, refreshTick]);

  useEffect(() => {
    if (!showVp) {
      setVpDay({ loading: false, error: null, unterrichtsfrei: false, planAvailable: false, lessons: [] });
      return;
    }
    let active = true;
    const keyChanged = vpDayLoadedKeyRef.current !== selectedKey;
    if (keyChanged) {
      setVpDay({ loading: true, error: null, unterrichtsfrei: false, planAvailable: false, lessons: [] });
    }
    const load = async () => {
      try {
        const res = await fetch(`${getApiUrl()}/api/vp-day?date=${encodeURIComponent(selectedKey)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!res.ok) throw new Error('Stundenplan konnte nicht geladen werden.');
        const data = await res.json() as {
          subjectColors?: unknown;
          plan?: {
            zeitplan?: Record<string, [string | null, string | null] | null> | null;
            unterrichtsfrei?: boolean;
            stunden?: Record<string, Array<Record<string, any>>>;
            kurse?: Record<string, { kürzel?: string | null; fach?: string | null; lehrer?: string | null }>;
          } | null;
        };
        if (!active) return;
        setVpSubjectColors(normalizeSubjectColors(data.subjectColors));
        const plan = data.plan ?? null;
        if (!plan) {
          setVpDay({ loading: false, error: null, unterrichtsfrei: false, planAvailable: false, lessons: [] });
          vpDayLoadedKeyRef.current = selectedKey;
          return;
        }
        const lessons: VpDayLesson[] = [];
        for (const [periodKey, entries] of Object.entries(plan.stunden ?? {})) {
          const period = Number(periodKey);
          for (const lesson of entries ?? []) {
            const course = plan.kurse?.[String(lesson.kursnummer ?? '')];
            const rawSubject = [
              lesson.fach,
              lesson.fachmeta,
              course?.kürzel,
              course?.fach,
            ].map(meaningfulValue).find(Boolean) || '';
            const teachers = (lesson.lehrer ?? []).map(textValue).filter(Boolean);
            const rooms = (lesson.räume ?? []).map(textValue).filter(Boolean);
            const info = textValue(lesson.info);
            const cancelled = Boolean(lesson.ausfall)
              || (!meaningfulValue(lesson.fach) && !teachers.length && !rooms.length && Boolean(info));
            const subject = rawSubject || (cancelled ? info || 'Entfällt' : 'Unbekannt');
            const colorCandidates = [course?.kürzel, lesson.fach, lesson.fachmeta, course?.fach]
              .map(meaningfulValue).filter(Boolean);
            lessons.push({
              period,
              subject,
              colorCandidates,
              teacher: teachers.join(', '),
              room: rooms.join(', '),
              info: info && info !== subject ? info : '',
              cancelled,
              changed: Boolean(lesson.änderung),
              fachänderung: Boolean(lesson.fachänderung),
              lehreränderung: Boolean(lesson.lehreränderung),
              raumänderung: Boolean(lesson.raumänderung),
              klassenänderung: Boolean(lesson.klassenänderung),
            });
          }
        }
        lessons.sort((a, b) => a.period - b.period);
        setVpDay({
          loading: false,
          error: null,
          unterrichtsfrei: Boolean(plan.unterrichtsfrei),
          planAvailable: true,
          lessons,
        });
        vpDayLoadedKeyRef.current = selectedKey;
      } catch {
        if (active && (keyChanged || vpDayLoadedKeyRef.current !== selectedKey)) {
          setVpDay({
            loading: false,
            error: 'Stundenplan ist gerade nicht verfügbar.',
            unterrichtsfrei: false,
            planAvailable: false,
            lessons: [],
          });
          vpDayLoadedKeyRef.current = selectedKey;
        }
      }
    };
    void load();
    return () => { active = false; };
  }, [selectedKey, refreshTick, showVp]);

  const dayEvents = useMemo(
    () => events
      .filter(event => event.date <= selectedKey && (event.endDate || event.date) >= selectedKey)
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || '')),
    [events, selectedKey],
  );

  const periods = useMemo(() => {
    const maxPeriod = Math.max(8, ...vpDay.lessons.map(lesson => lesson.period));
    return Array.from({ length: maxPeriod }, (_, index) => index + 1)
      .filter(period => !blockMode || period % 2 === 1);
  }, [vpDay.lessons, blockMode]);

  const periodHours = (period: number): number[] => blockMode ? [period, period + 1] : [period];

  const lessonsForPeriod = (period: number): VpDayLesson[] => {
    const items = vpDay.lessons.filter(lesson => lesson.period === period
      || (blockMode && lesson.period === period + 1));
    if (!blockMode) return items;
    const seen = new Set<string>();
    return items.filter(lesson => {
      const signature = [
        lesson.subject, lesson.teacher, lesson.room, lesson.cancelled,
        lesson.fachänderung, lesson.lehreränderung, lesson.raumänderung,
      ].join('|');
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    });
  };

  return (
    <aside className="calendar-today-panel rail-overview" aria-label="Tagesübersicht">
      <header className="calendar-today-heading">
        <div className="calendar-today-heading-text">
          <span className="calendar-today-daylabel">{selectedDayTitle}</span>
          <strong className="calendar-today-date">{selectedDateLine}</strong>
        </div>
        <div className="calendar-today-nav">
          <button
            type="button"
            onClick={() => setSelectedDate(date => addDays(date, -1))}
            aria-label="Vorheriger Tag"
            title="Vorheriger Tag"
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setSelectedDate(date => addDays(date, 1))}
            aria-label="Nächster Tag"
            title="Nächster Tag"
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </header>

      {showCalendar && (
        <section className="calendar-today-section">
          <h3 className="calendar-today-section-title">Kalender</h3>
          {eventsLoading ? (
            <p className="calendar-today-empty">calle lädt …</p>
          ) : eventsError ? (
            <p className="calendar-today-empty">{eventsError}</p>
          ) : dayEvents.length ? (
            <div className="calendar-today-list">
              {dayEvents.map(event => {
                const category = categories.find(item => item.id === event.type);
                const courseColor = event.courseId === 'CHO' || event.courseId === 'Chor'
                  ? courseColors.CHO || courseColors.Chor
                  : courseColors[event.courseId];
                const eventColor = courseColor || category?.color || '#3d60c7';
                return (
                  <article
                    key={event.id}
                    className="calendar-today-event"
                    style={{ '--event-color': eventColor } as CSSProperties}
                  >
                    <div className="calendar-today-event-head">
                      <span className="calendar-today-event-dot" aria-hidden="true" />
                      <span className="calendar-today-time">
                        {event.startTime
                          ? `${event.startTime}${event.endTime ? `–${event.endTime}` : ''}`
                          : 'Ganztägig'}
                      </span>
                      {event.completed && <span className="calendar-today-completed">Erledigt</span>}
                    </div>
                    <strong>{event.title}</strong>
                    <span className="calendar-today-course">
                      {courseName(event.courseId, categories)}
                      {category && !category.isPrivate ? ` · ${category.name}` : ''}
                    </span>
                  </article>
                );
              })}
            </div>
          ) : (
            <p className="calendar-today-empty">Keine Termine eingetragen.</p>
          )}
        </section>
      )}

      {showVp && <section className="calendar-today-section calendar-today-vp">
        <h3 className="calendar-today-section-title">Stundenplan</h3>
        {vpDay.loading ? (
          <p className="calendar-today-vp-hint">Stundenplan wird geladen …</p>
        ) : vpDay.error ? (
          <p className="calendar-today-vp-hint">{vpDay.error}</p>
        ) : vpDay.unterrichtsfrei ? (
          <p className="calendar-today-vp-hint">Unterrichtsfrei.</p>
        ) : vpDay.planAvailable ? (
          <div className="calendar-today-schedule">
            {periods.map(period => {
              const items = lessonsForPeriod(period);
              const freePeriod = items.every(lesson => lesson.cancelled);
              return (
                <div key={period} className={`calendar-today-period${freePeriod ? ' is-free' : ''}`}>
                  <span className="calendar-today-period-num">{blockMode ? (period + 1) / 2 : period}</span>
                  <div className="calendar-today-period-body">
                    {items.map((lesson, index) => {
                      const fallbackChange = lesson.changed
                        && !lesson.fachänderung && !lesson.lehreränderung
                        && !lesson.raumänderung && !lesson.klassenänderung;
                      const subjectChanged = !lesson.cancelled && (lesson.fachänderung || fallbackChange);
                      const teacherChanged = !lesson.cancelled && lesson.lehreränderung;
                      const roomChanged = !lesson.cancelled && lesson.raumänderung;
                      const courseColor = findSubjectColor(vpSubjectColors, lesson.colorCandidates);
                      const subjectClass = [lesson.cancelled ? 'is-cancelled' : subjectChanged ? 'is-changed' : '', courseColor ? 'course-color-mark' : ''].filter(Boolean).join(' ') || undefined;
                      return (
                        <div
                          key={`${period}-${index}-${lesson.subject}`}
                          className={`calendar-today-lesson${lesson.cancelled ? ' is-cancelled-lesson' : ''}`}
                        >
                          <div className="calendar-today-lesson-main">
                            <strong
                              className={subjectClass}
                              style={courseColor ? ({ '--course-color': courseColor, '--course-color-ink': courseColorInk(courseColor) } as CSSProperties) : undefined}
                            >
                              {lesson.subject}
                            </strong>
                            {lesson.teacher && (
                              <span className="calendar-today-lesson-meta">
                                <span className={teacherChanged ? 'is-changed' : undefined}>{lesson.teacher}</span>
                              </span>
                            )}
                            {lesson.info && <span className="calendar-today-lesson-info">{lesson.info}</span>}
                          </div>
                          {lesson.room && (
                            <span className={`calendar-today-lesson-room${roomChanged ? ' is-changed' : ''}`}>{lesson.room}</span>
                          )}
                        </div>
                      );
                    })}
                    {freePeriod && (
                      <FreeRoomsPicker
                        date={selectedKey}
                        hours={periodHours(period)}
                        lead={<span className="calendar-today-free">Frei</span>}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="calendar-today-vp-hint">Keine Stunden eingetragen.</p>
        )}
      </section>}
    </aside>
  );
}
