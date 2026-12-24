import { weekEventSegment, weekEventIsAllDay, intervalLanes } from '../lib/weekEventSegment';
import { useState, useEffect, useMemo, useRef, MouseEvent, TouchEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, addDays, addMonths, subMonths, addWeeks, subWeeks, startOfWeek, endOfWeek, isSameMonth, isSameWeek, getISOWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { getApiUrl, fetchEvents, getCachedCalendarEvents, invalidateCalendarEventsCache, setEventCompleted, createEvent, updateEvent, deleteEvent, fetchCourses, fetchCategories, saveUserSettings, fetchAdminMode, exitAdminMode } from '../lib/api';
import { AppEvent, Course, COURSES, User, EventCategory } from '../types';
import EventModal from './EventModal';
import SettingsModal from './SettingsModal';
import AdminModal from './AdminModal';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useAccountShell } from './AccountShell';
import InfoModal from './InfoModal';
import PageLegalFooter from './PageLegalFooter';

interface Props {
  user: User;
  onUpdatePreferences: (prefs: any, newPin?: string, newCourses?: string[], oldPin?: string) => void | Promise<void>;
  page?: 'calendar' | 'settings' | 'admin';
  isInitialSetup?: boolean;
  forcePinChange?: boolean;
  openSettings?: boolean;
  onLogout?: () => void;
}

type EdgeSwipeDirection = 'left' | 'right';

type EdgeSwipeGesture = {
  edge: EdgeSwipeDirection | null;
  canPullFromLeft: boolean;
  canPullFromRight: boolean;
  startX: number;
  startY: number;
  maxScrollLeft: number;
  distance: number;
  horizontal: boolean;
  hapticSent: boolean;
};

function CompletionMark({ completed }: { completed?: boolean }) {
  if (!completed) return null;
  return <>
    <span className="sr-only">Erledigt</span>
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
      <line x1="100" y1="0" x2="0" y2="100" stroke="#dc2626" strokeWidth="3" vectorEffect="non-scaling-stroke" />
    </svg>
  </>;
}

const SCROLL_EDGE_EPSILON = 2;
const EDGE_SWIPE_THRESHOLD = 96;
const EDGE_SWIPE_MAX_PULL = 132;
const MAX_MONTH_EVENT_LANES = 3;

export default function CalendarView({ user, onUpdatePreferences, page = 'calendar', isInitialSetup = false, forcePinChange = false, openSettings = false, onLogout }: Props) {
  const navigate = useNavigate();
  const { setThemeMode, setAccentColor } = useAccountShell();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [view, setView] = useState<'month' | 'week'>('month');
  const eventLoadVersion = useRef(0);
  const cachedEventsOnMount = useRef<AppEvent[] | null>((getCachedCalendarEvents() as AppEvent[] | null) ?? null);
  const [rawEvents, setRawEvents] = useState<AppEvent[]>(() => cachedEventsOnMount.current ?? []);
  const [hiddenCategories, setHiddenCategories] = useState<Set<string>>(() => new Set());
  const [allCourses, setAllCourses] = useState<Course[]>(COURSES);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [categoriesResolved, setCategoriesResolved] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(page === 'settings' || isInitialSetup || openSettings);
  const [isAdminOpen, setIsAdminOpen] = useState(page === 'admin');
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState<string | undefined>(undefined);
  const [editingEvent, setEditingEvent] = useState<AppEvent | undefined>(undefined);
  const [editConflict, setEditConflict] = useState(false);
  const [loading, setLoading] = useState(() => !cachedEventsOnMount.current);
  const [requiredInfoOpen, setRequiredInfoOpen] = useState(!user.infoAcknowledged);
  const [infoAcknowledged, setInfoAcknowledged] = useState(!!user.infoAcknowledged);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isMobileMonthOpen, setIsMobileMonthOpen] = useState(false);
  const [adminMode, setAdminMode] = useState(false);
  const [adminModeExpiresAt, setAdminModeExpiresAt] = useState<number | null>(null);
  const [edgeSwipePreview, setEdgeSwipePreview] = useState<{ edge: EdgeSwipeDirection; distance: number; armed: boolean } | null>(null);
  const calendarRootRef = useRef<HTMLDivElement>(null);
  const [compactDisplay, setCompactDisplay] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 942px)').matches);
  const edgeSwipeGesture = useRef<EdgeSwipeGesture | null>(null);

  useEffect(() => {
    const element = calendarRootRef.current;
    if (!element) return;
    const update = () => setCompactDisplay(element.clientWidth <= 942);
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const { preferences } = user;
  const accountBaseUrl = `/${encodeURIComponent(user.username)}`;
  useEffect(() => setIsSettingsOpen(page === 'settings'), [page]);
  useEffect(() => setIsAdminOpen(page === 'admin'), [page]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('admin') === '1' && isAdmin) {
      setIsAdminOpen(true);
      navigate(`${accountBaseUrl}/admin`, { replace: true });
    }
  }, [accountBaseUrl, isAdmin, navigate]);

  useEffect(() => {
    setInfoAcknowledged(!!user.infoAcknowledged);
    setRequiredInfoOpen(!user.infoAcknowledged);
  }, [user.infoAcknowledged]);

  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const isDark = preferences.themeMode === 'system' || !preferences.themeMode
    ? systemPrefersDark
    : preferences.themeMode === 'dark';

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const events = useMemo(() => {
    const userCourses = user.courses || [];
    const hasCho = userCourses.includes('CHO') || userCourses.includes('Chor');

    return rawEvents.filter(e => {
      if (e.courseId.startsWith('PRIVATE:')) return true;
      if (categories.some(category => category.id === e.type && category.isPrivate)) {
        return true;
      }
      if (adminMode) return true;
      if (!e.courseId || e.courseId === 'ALLGEMEIN') {
        return true;
      }
      if (e.courseId === 'CHO' || e.courseId === 'Chor') {
        return hasCho;
      }
      return userCourses.includes(e.courseId);
    });
  }, [rawEvents, user.courses, categories, adminMode]);

  const calendarEvents = useMemo(
    () => events.filter(event => !hiddenCategories.has(event.type)),
    [events, hiddenCategories],
  );

  const toggleCategory = (categoryId: string) => {
    setHiddenCategories(previous => {
      const next = new Set(previous);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  };

  const theme = {
    bgApp: isDark ? 'bg-[#131317]' : 'bg-[#f4f4f6]',
    bgSidebar: isDark ? 'bg-[#1d1d22]' : 'bg-[#ffffff]',
    bgToolbar: isDark ? 'bg-[#1d1d22]' : 'bg-[#ffffff]',
    bgGridHeader: isDark ? 'bg-[#131317]' : 'bg-[#f0f0f3]',
    bgCell: isDark ? 'bg-[#1d1d22]' : 'bg-white',
    bgCellAlt: isDark ? 'bg-[#131317]' : 'bg-[#f0f0f3]',
    bgCellWeekend: isDark ? 'bg-[#18181d]' : 'bg-[#fafafa]',
    bgCellToday: isDark ? 'bg-[#2a1a22]' : 'bg-[#fff0f4]',
    textMain: isDark ? 'text-[#fafafa]' : 'text-[#18181b]',
    textMuted: isDark ? 'text-[#8a8a96]' : 'text-[#6b6b78]',
    textFaint: isDark ? 'text-[#71717a]' : 'text-[#71717a]',
    border: isDark ? 'border-[#2c2c35]' : 'border-[#dcdce3]',
    accent: preferences.accentColor
  };

  useEffect(() => {
    loadEvents();
    loadCourses();
    checkAdmin();
    loadCategories();
  }, []);

  const loadCategories = async () => {
    try {
      const list = await fetchCategories();
      setCategories(list);
    } catch (e) {
      console.error(e);
    } finally {
      setCategoriesResolved(true);
    }
  };

  const checkAdmin = () => {
    setIsAdmin(user.status === 'ADMIN' || user.isAdmin === true);
  };

  const loadAdminMode = async () => {
    try {
      const status = await fetchAdminMode();
      setAdminMode(status.active);
      setAdminModeExpiresAt(status.active ? status.expiresAt : null);
    } catch (error) {
      console.error('Failed to load admin mode:', error);
    }
  };

  useEffect(() => {
    if (!isAdmin) {
      setAdminMode(false);
      setAdminModeExpiresAt(null);
      return;
    }
    void loadAdminMode();
    const timer = window.setInterval(() => void loadAdminMode(), 15_000);
    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') void loadAdminMode();
    };
    document.addEventListener('visibilitychange', refreshOnFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  }, [isAdmin]);

  useEffect(() => {
    const onAdminModeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; expiresAt?: number }>).detail;
      setAdminMode(detail?.active === true);
      setAdminModeExpiresAt(detail?.active && typeof detail.expiresAt === 'number' ? detail.expiresAt : null);
    };
    window.addEventListener('calle-admin-mode-change', onAdminModeChange);
    return () => window.removeEventListener('calle-admin-mode-change', onAdminModeChange);
  }, []);

  useEffect(() => {
    if (!adminMode) return;
    const endWhenHidden = () => {
      if (document.visibilityState !== 'hidden') return;
      void exitAdminMode().then(() => {
        setAdminMode(false);
        setAdminModeExpiresAt(null);
        window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
      }).catch(error => console.error('Adminmodus konnte nach dem Ausblenden nicht beendet werden:', error));
    };
    document.addEventListener('visibilitychange', endWhenHidden);
    return () => document.removeEventListener('visibilitychange', endWhenHidden);
  }, [adminMode]);

  useEffect(() => {
    if (!adminMode) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (adminModeExpiresAt !== null && now >= adminModeExpiresAt) {
        setAdminMode(false);
        setAdminModeExpiresAt(null);
        window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [adminMode, adminModeExpiresAt]);

  useEffect(() => {
    if (!adminMode) return;
    const endOnExternalNavigation = (event: globalThis.MouseEvent) => {
      const clicked = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
      const link = clicked?.closest<HTMLAnchorElement>('a[href]');
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
      const target = new URL(link.href, window.location.href);
      if (!['http:', 'https:'].includes(target.protocol) || target.origin === window.location.origin) return;
      event.preventDefault();
      void exitAdminMode()
        .then(() => window.location.assign(target.href))
        .catch(error => {
          console.error('Failed to exit admin mode before leaving:', error);
          window.alert('Adminmodus konnte nicht beendet werden. Bitte erneut versuchen.');
        });
    };
    document.addEventListener('click', endOnExternalNavigation);
    return () => document.removeEventListener('click', endOnExternalNavigation);
  }, [adminMode]);

  const loadCourses = async () => {
    try {
      const list = await fetchCourses();
      if (Array.isArray(list) && list.length > 0) {
        setAllCourses(list);
      }
    } catch (e) {
      console.error('Failed to load courses:', e);
    }
  };

  const loadEvents = async () => {
    const version = ++eventLoadVersion.current;
    try {
      setLoading(true);
      const allEvents: AppEvent[] = await fetchEvents();
      if (version === eventLoadVersion.current) setRawEvents(allEvents);
    } catch (e) {
      console.error('Failed to load events:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let disposed = false;
    let refreshing = false;
    const refreshCalendarData = async () => {
      if (disposed || refreshing) return;
      refreshing = true;
      try {
        invalidateCalendarEventsCache();
        await Promise.all([loadEvents(), loadCategories()]);
      } finally {
        refreshing = false;
      }
    };
    const stream = new EventSource(`${getApiUrl()}/api/events/stream`);
    stream.addEventListener('calendar-change', () => void refreshCalendarData());
    const handleOnline = () => void refreshCalendarData();
    window.addEventListener('online', handleOnline);
    return () => {
      disposed = true;
      stream.close();
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const handleSaveEvent = async (eventData: Partial<AppEvent>) => {
    try {
      const savedEvent = editingEvent
        ? await updateEvent(editingEvent.id, { ...eventData, expectedUpdatedAt: editingEvent.updatedAt })
        : await createEvent({ ...eventData, author: user.username });
      if (savedEvent?.date || eventData.date) {
        setCurrentDate(new Date(`${savedEvent?.date || eventData.date}T12:00:00`));
      }
      await loadEvents();
      setIsModalOpen(false);
      setEditingEvent(undefined);
      setEditConflict(false);
    } catch (e) {
      console.error('Failed to save event:', e);
      if (editingEvent && (e as Error & { status?: number }).status === 409) {
        setEditConflict(true);
        return;
      }
      alert(e instanceof Error ? e.message : 'Fehler beim Speichern des Termins.');
    }
  };

  const handleSaveEventAsNew = async (eventData: Partial<AppEvent>) => {
    try {
      const savedEvent = await createEvent({ ...eventData, author: user.username });
      if (savedEvent?.date || eventData.date) {
        setCurrentDate(new Date(`${savedEvent?.date || eventData.date}T12:00:00`));
      }
      await loadEvents();
      setIsModalOpen(false);
      setEditingEvent(undefined);
      setEditConflict(false);
    } catch (e) {
      console.error('Failed to save event as new:', e);
      alert(e instanceof Error ? e.message : 'Der neue Termin konnte nicht gespeichert werden.');
    }
  };

  const handleCompletionChange = async (id: string, completed: boolean) => {
    const result = await setEventCompleted(id, completed);
    ++eventLoadVersion.current;
    setRawEvents(previous => previous.map(item => item.id === id ? { ...item, completed: result.completed } : item));
  };

  const handleDeleteEvent = async (id: string) => {
    try {
      await deleteEvent(id);
      await loadEvents();
      setIsModalOpen(false);
      setEditingEvent(undefined);
      setEditConflict(false);
    } catch (e) {
      console.error('Failed to delete event:', e);
      const message = e instanceof Error ? e.message : 'Du darfst diesen Termin nicht löschen.';
      alert(message);
    }
  };

  const isReadOnly = user.status === 'READ_ONLY';

  const openNewEventModal = (date?: Date, time?: string) => {
    if (isReadOnly || !categoriesResolved) return;
    setSelectedDate(date || new Date());
    setSelectedTime(time);
    setEditingEvent(undefined);
    setEditConflict(false);
    setIsModalOpen(true);
  };

  const openEditEventModal = (event: AppEvent, e?: MouseEvent) => {
    e?.stopPropagation();
    setEditingEvent(event);
    setSelectedDate(new Date(event.date));
    setEditConflict(false);
    setIsModalOpen(true);
  };

  useEffect(() => {
    if (!editingEvent) return;
    const latest = rawEvents.find(event => event.id === editingEvent.id);
    if (latest?.updatedAt && editingEvent.updatedAt && latest.updatedAt !== editingEvent.updatedAt) {
      setEditConflict(true);
    }
  }, [rawEvents, editingEvent]);

  const navigatePrev = () => {
    if (view === 'month') setCurrentDate(subMonths(currentDate, 1));
    else setCurrentDate(subWeeks(currentDate, 1));
  };
  const navigateNext = () => {
    if (view === 'month') setCurrentDate(addMonths(currentDate, 1));
    else setCurrentDate(addWeeks(currentDate, 1));
  };
  const navigateToday = () => {
    setCurrentDate(new Date());
  };

  const isTouchCalendarNavigationAvailable = () => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    return (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
  };

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    edgeSwipeGesture.current = null;
    setEdgeSwipePreview(null);
    if (!isTouchCalendarNavigationAvailable() || event.touches.length !== 1 || isModalOpen || isSettingsOpen || isAdminOpen) return;

    const target = event.currentTarget;
    const maxScrollLeft = Math.max(0, target.scrollWidth - target.clientWidth);
    const canPullFromLeft = target.scrollLeft <= SCROLL_EDGE_EPSILON;
    const canPullFromRight = target.scrollLeft >= maxScrollLeft - SCROLL_EDGE_EPSILON;
    if (!canPullFromLeft && !canPullFromRight) return;

    edgeSwipeGesture.current = {
      edge: null,
      canPullFromLeft,
      canPullFromRight,
      startX: event.touches[0].clientX,
      startY: event.touches[0].clientY,
      maxScrollLeft,
      distance: 0,
      horizontal: false,
      hapticSent: false,
    };
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const gesture = edgeSwipeGesture.current;
    if (!gesture || event.touches.length !== 1 || !isTouchCalendarNavigationAvailable()) return;

    const touch = event.touches[0];
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;

    let edge = gesture.edge;
    if (!edge) {
      if (dx > 0 && gesture.canPullFromLeft) edge = 'left';
      else if (dx < 0 && gesture.canPullFromRight) edge = 'right';
      else {
        if (Math.abs(dy) > 16 && Math.abs(dx) <= Math.abs(dy)) edgeSwipeGesture.current = null;
        return;
      }
      gesture.edge = edge;
    }

    const inwardDistance = edge === 'left' ? Math.max(0, dx) : Math.max(0, -dx);
    const horizontalIntent = inwardDistance > 8 && inwardDistance > Math.abs(dy) * 1.15;
    const currentTarget = event.currentTarget;
    const currentMaxScrollLeft = Math.max(0, currentTarget.scrollWidth - currentTarget.clientWidth);
    const stillAtRequiredScrollEdge = edge === 'left'
      ? currentTarget.scrollLeft <= SCROLL_EDGE_EPSILON
      : currentTarget.scrollLeft >= Math.min(gesture.maxScrollLeft, currentMaxScrollLeft) - SCROLL_EDGE_EPSILON;

    if (!stillAtRequiredScrollEdge && !gesture.horizontal) {
      edgeSwipeGesture.current = null;
      setEdgeSwipePreview(null);
      return;
    }

    if (!gesture.horizontal && Math.abs(dy) > 16 && inwardDistance <= Math.abs(dy)) {
      edgeSwipeGesture.current = null;
      setEdgeSwipePreview(null);
      return;
    }
    if (!horizontalIntent && !gesture.horizontal) return;

    if (event.cancelable) event.preventDefault();
    const distance = Math.min(EDGE_SWIPE_MAX_PULL, inwardDistance);
    const armed = distance >= EDGE_SWIPE_THRESHOLD;
    if (armed && !gesture.hapticSent && 'vibrate' in navigator) {
      navigator.vibrate(14);
      gesture.hapticSent = true;
    }
    gesture.horizontal = true;
    gesture.distance = distance;
    setEdgeSwipePreview({ edge, distance, armed });
  };

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const gesture = edgeSwipeGesture.current;
    edgeSwipeGesture.current = null;
    setEdgeSwipePreview(null);
    if (!gesture || !gesture.edge || event.changedTouches.length !== 1 || !gesture.horizontal) return;

    const touch = event.changedTouches[0];
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    const finalDistance = gesture.edge === 'left' ? Math.max(0, dx) : Math.max(0, -dx);
    if (finalDistance < EDGE_SWIPE_THRESHOLD || finalDistance <= Math.abs(dy) * 1.15) return;

    if (compactDisplay) {
      setCurrentDate(date => gesture.edge === 'left' ? subWeeks(date, 1) : addWeeks(date, 1));
    } else if (gesture.edge === 'left') {
      navigatePrev();
    } else {
      navigateNext();
    }
  };

  const handleTouchCancel = () => {
    edgeSwipeGesture.current = null;
    setEdgeSwipePreview(null);
  };

  const getCalendarDays = () => {
    if (view === 'month') {
      const monthStart = startOfMonth(currentDate);
      const monthEnd = endOfMonth(monthStart);
      const startDate = startOfWeek(monthStart, { weekStartsOn: 1 });
      const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
      return eachDayOfInterval({ start: startDate, end: endDate });
    } else {
      const startDate = startOfWeek(currentDate, { weekStartsOn: 1 });
      const endDate = endOfWeek(currentDate, { weekStartsOn: 1 });
      return eachDayOfInterval({ start: startDate, end: endDate });
    }
  };

  const calendarDays = getCalendarDays();
  const mobileWeekDays = eachDayOfInterval({
    start: startOfWeek(currentDate, { weekStartsOn: 1 }),
    end: endOfWeek(currentDate, { weekStartsOn: 1 })
  });
  const miniMonthStart = startOfWeek(startOfMonth(currentDate), { weekStartsOn: 1 });
  const miniMonthDays = eachDayOfInterval({ start: miniMonthStart, end: addDays(miniMonthStart, 41) });

  const getCourseName = (courseId: string) => {
    if (courseId.startsWith('PRIVATE:')) return courseId.slice('PRIVATE:'.length) || 'Privat';
    if (courseId === 'ALLGEMEIN') return 'Allgemein';
    if (courseId === 'CHO' || courseId === 'Cho' || courseId === 'Chor') return 'Chor';
    const c = allCourses.find(c => c.id === courseId);
    return c ? c.name : courseId;
  };

  const getEventCourseName = (event: AppEvent) => {
    const privateCategory = categories.find(category => category.id === event.type && category.isPrivate);
    return privateCategory?.name || getCourseName(event.courseId);
  };

  const getEventTypeStyle = (type: string, courseId?: string) => {
    let color: string | undefined = undefined;
    const courseColors = preferences.courseColors;
    if (courseId && courseColors) {
      color = courseId === 'CHO' || courseId === 'Chor'
        ? courseColors.CHO || courseColors.Chor
        : courseColors[courseId];
    }
    if (!color && preferences.categoryColors && preferences.categoryColors[type]) {
      color = preferences.categoryColors[type];
    }
    if (!color) {
      const cat = categories.find(c => c.id === type);
      if (cat && cat.color) {
        color = cat.color;
      }
    }
    if (!color) {
      if (type === 'KLAUSUR' && preferences.colorKlausur) color = preferences.colorKlausur;
      else if (type === 'HAUSAUFGABE' && preferences.colorHausaufgabe) color = preferences.colorHausaufgabe;
      else if (type === 'SONSTIGES' && preferences.colorSonstiges) color = preferences.colorSonstiges;
      else if (type === 'FERIEN' && preferences.colorFerien) color = preferences.colorFerien;
    }
    if (!color) color = '#3d60c7';

    const hex = color.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16) || 0;
    const g = parseInt(hex.substring(2, 4), 16) || 0;
    const b = parseInt(hex.substring(4, 6), 16) || 0;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return { backgroundColor: color, color: luminance > 0.5 ? '#000' : '#fff' };
  };

  const isEventPast = (event: AppEvent) => {
    const now = new Date();
    const eventEnd = new Date(`${event.endDate || event.date}T${event.endTime || event.startTime || '23:59'}:59`);
    return eventEnd.getTime() < now.getTime();
  };

  const getEventCardStyle = (event: AppEvent) => {
    const baseStyle = getEventTypeStyle(event.type, event.courseId);
    if (!isEventPast(event)) return baseStyle;
    return {
      ...baseStyle,
      opacity: isDark ? 0.62 : 0.58
    };
  };

  const selectedCategory = editingEvent
    ? categories.find(category => category.id === editingEvent.type)
    : undefined;
  const canEditSelectedEvent = !editingEvent || (
    categoriesResolved
    && (isAdmin || (!!selectedCategory && !selectedCategory.locked))
  );

  const abWeek = getISOWeek(currentDate) % 2 === 0 ? 'A-Woche' : 'B-Woche';
  const todayDate = new Date();
  const todayKey = format(todayDate, 'yyyy-MM-dd');
  const todayEvents = calendarEvents
    .filter(event => event.date <= todayKey && (event.endDate || event.date) >= todayKey)
    .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
  const displayCategories = categories.length ? categories : [
    { id: 'KLAUSUR', name: 'Klausuren', color: preferences.colorKlausur || '#e74c3c' },
    { id: 'HAUSAUFGABE', name: 'Hausaufgaben', color: preferences.colorHausaufgabe || '#3498db' },
    { id: 'SONSTIGES', name: 'Allgemein / Sonstiges', color: preferences.colorSonstiges || '#2ecc71' },
    { id: 'FERIEN', name: 'Freie Tage / Ferien', color: preferences.colorFerien || '#f1c40f' },
  ];
  const WEEK_HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
  const weekDays = calendarDays.slice(0, 7);
  const allDayBars = intervalLanes<{ event: AppEvent; start: number; end: number }>(calendarEvents.flatMap(event => {
    const days = weekDays.flatMap((day, index) => weekEventIsAllDay(event, format(day, 'yyyy-MM-dd')) ? [index] : []);
    return days.length ? [{ event, start: days[0], end: days[days.length - 1] + 1 }] : [];
  }));
  const allDayHeight = Math.max(48, ...allDayBars.map(bar => (bar.lane + 1) * 44 + 8));

  const monthWeekLayouts = view === 'month'
    ? Array.from({ length: Math.ceil(calendarDays.length / 7) }, (_, weekIndex) => {
        const week = calendarDays.slice(weekIndex * 7, weekIndex * 7 + 7);
        const weekStartKey = format(week[0]!, 'yyyy-MM-dd');
        const weekEndKey = format(week[6]!, 'yyyy-MM-dd');
        const segments = calendarEvents.flatMap(event => {
          const eventEnd = event.endDate || event.date;
          if (event.date > weekEndKey || eventEnd < weekStartKey) return [];
          let startIndex = -1;
          let endIndex = -1;
          week.forEach((day, index) => {
            const dayKey = format(day, 'yyyy-MM-dd');
            if (dayKey >= event.date && dayKey <= eventEnd) {
              if (startIndex < 0) startIndex = index;
              endIndex = index;
            }
          });
          if (startIndex < 0 || endIndex < startIndex) return [];
          return [{
            event,
            start: startIndex,
            end: endIndex + 1,
            continuesBefore: event.date < weekStartKey,
            continuesAfter: eventEnd > weekEndKey,
          }];
        }).sort((a, b) => {
          const timeA = a.event.startTime || '';
          const timeB = b.event.startTime || '';
          return timeA.localeCompare(timeB) || (b.end - b.start) - (a.end - a.start) || a.event.title.localeCompare(b.event.title);
        });
        const allBars = intervalLanes(segments);
        const bars = allBars.filter(bar => bar.lane < MAX_MONTH_EVENT_LANES);
        const hiddenByDay = Array<number>(7).fill(0);
        for (const bar of allBars) {
          if (bar.lane < MAX_MONTH_EVENT_LANES) continue;
          for (let index = bar.start; index < bar.end; index += 1) hiddenByDay[index] += 1;
        }
        return { week, bars, hiddenByDay };
      })
    : [];

  return (
    <div ref={calendarRootRef} className={`cal-app relative flex h-full min-h-0 max-h-full overflow-hidden ${theme.bgApp} ${theme.textMain}`} data-theme={isDark ? 'dark' : 'light'}>
      {/* Main Content */}
      <div className={`${page === 'calendar' ? 'flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden' : 'hidden'}`}>
        <header className="page-header cal-page-header">
          <h1>Kalender</h1>
        </header>
        {/* Header toolbar (Desktop) */}
        <header className={`cal-toolbar flex items-center px-3 py-2 border-b ${theme.border} ${theme.bgToolbar} gap-2 md:gap-3 flex-wrap`}>
          <div className="calendar-nav cal-month-nav flex items-center">
            <button type="button" onClick={navigatePrev} aria-label="Zurück" className="cal-month-arrow"><ChevronLeft /></button>
            <button type="button" onClick={navigateToday} className="cal-month-label" title="Heute anzeigen" aria-label="Heute anzeigen">
              {view === 'month'
                ? format(currentDate, 'MMMM yyyy', { locale: de })
                : <span>KW {getISOWeek(currentDate)} &bull; {abWeek}</span>}
            </button>
            <button type="button" onClick={navigateNext} aria-label="Weiter" className="cal-month-arrow"><ChevronRight /></button>
          </div>
          {(view === 'month' ? !isSameMonth(currentDate, new Date()) : !isSameWeek(currentDate, new Date(), { weekStartsOn: 1 })) && (
            <button type="button" className="cal-today-button" onClick={navigateToday}>Heute</button>
          )}

          <div className="cal-view-switch hidden md:flex" role="group" aria-label="Kalenderansicht">
            <button type="button" className={view === 'week' ? 'is-active' : ''} aria-pressed={view === 'week'} onClick={() => setView('week')}>Woche</button>
            <button type="button" className={view === 'month' ? 'is-active' : ''} aria-pressed={view === 'month'} onClick={() => setView('month')}>Monat</button>
          </div>

          <div className="ml-auto flex items-center gap-2">
            {!isReadOnly && (
              <button
                onClick={() => openNewEventModal()}
                className="text-white px-3 py-1.5 text-sm font-semibold rounded-md border border-black/10"
                style={{ backgroundColor: theme.accent }}
              >
                + Neu
              </button>
            )}
          </div>
        </header>

        {/* Calendar Grid */}
        <div className={`calendar-content relative flex-1 min-h-0 overflow-auto ${theme.bgApp} flex flex-col`} onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd} onTouchCancel={handleTouchCancel}>
          <section className="mobile-calendar md:hidden" aria-label="Wochenübersicht">
            <div className="mcal-card">
              <div className="mcal-step">
                <button type="button" onClick={navigatePrev} aria-label="Zurück">
                  <ChevronLeft aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`mcal-month-btn${isMobileMonthOpen ? ' is-open' : ''}`}
                  aria-expanded={isMobileMonthOpen}
                  onClick={() => setIsMobileMonthOpen(open => !open)}
                >
                  {format(currentDate, 'MMMM yyyy', { locale: de })}
                </button>
                <button type="button" onClick={navigateNext} aria-label="Weiter">
                  <ChevronRight aria-hidden="true" />
                </button>
              </div>
              {!isSameWeek(currentDate, new Date(), { weekStartsOn: 1 }) && (
                <button type="button" className="mcal-today" onClick={navigateToday}>Zurück zu heute</button>
              )}
              {isMobileMonthOpen && (
                <div className="mcal-month">
                  <div className="mcal-wk mcal-wk-head">
                    {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(day => <span key={day}>{day}</span>)}
                  </div>
                  {Array.from({ length: 6 }, (_, weekIndex) => {
                    const week = miniMonthDays.slice(weekIndex * 7, weekIndex * 7 + 7);
                    const selectedWeek = week.some(day => isSameWeek(day, currentDate, { weekStartsOn: 1 }));
                    return (
                      <div key={weekIndex} className={`mcal-wk${selectedWeek ? ' is-sel' : ''}`}>
                        {week.map(day => {
                          const dayKey = format(day, 'yyyy-MM-dd');
                          const dayEvents = calendarEvents
                            .filter(event => event.date <= dayKey && (event.endDate || event.date) >= dayKey)
                            .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
                          const isToday = isSameDay(day, new Date());
                          const longEvent = dayEvents.find(event => event.endDate && event.endDate > event.date);
                          const singleEvents = dayEvents.filter(event => !(event.endDate && event.endDate > event.date));
                          return (
                            <button
                              key={dayKey}
                              type="button"
                              className={[
                                !isSameMonth(day, currentDate) ? 'is-dim' : '',
                                isToday ? 'is-today' : '',
                              ].filter(Boolean).join(' ')}
                              onClick={() => setCurrentDate(day)}
                              aria-label={format(day, 'EEEE, d. MMMM', { locale: de })}
                            >
                              <b>{format(day, 'd')}</b>
                              <span className="mcal-dots">
                                {singleEvents.slice(0, 3).map(event => (
                                  <i key={event.id} style={{ backgroundColor: getEventTypeStyle(event.type, event.courseId).backgroundColor }} />
                                ))}
                              </span>
                              {longEvent && (
                                <u
                                  className={`${dayKey === longEvent.date ? 'is-first' : ''}${dayKey === (longEvent.endDate || longEvent.date) ? ' is-last' : ''}`}
                                  style={{ backgroundColor: getEventTypeStyle(longEvent.type, longEvent.courseId).backgroundColor }}
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mcal-toolbar">
              <div className="mcal-filters" aria-label="Kategorien einblenden oder ausblenden">
                {displayCategories.map(category => (
                  <button
                    type="button"
                    key={category.id}
                    className={hiddenCategories.has(category.id) ? 'is-off' : ''}
                    aria-pressed={!hiddenCategories.has(category.id)}
                    onClick={() => toggleCategory(category.id)}
                  >
                    <i style={{ backgroundColor: getEventTypeStyle(category.id).backgroundColor }} />
                    {category.name}
                  </button>
                ))}
              </div>
              {!isReadOnly && (
                <button type="button" className="mcal-new" onClick={() => openNewEventModal(currentDate)}>
                  <Plus aria-hidden="true" /> Neu
                </button>
              )}
            </div>

            <div className="mcal-agenda">
              {mobileWeekDays.map(day => {
                const dayKey = format(day, 'yyyy-MM-dd');
                const dayEvents = calendarEvents
                  .filter(event => event.date <= dayKey && (event.endDate || event.date) >= dayKey)
                  .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
                const isToday = isSameDay(day, new Date());
                return (
                  <div
                    key={dayKey}
                    className={`mcal-ag${isToday ? ' is-today' : ''}`}
                    onClick={() => { if (!isReadOnly) openNewEventModal(day); }}
                  >
                    <button
                      type="button"
                      className="mcal-date"
                      disabled={isReadOnly}
                      onClick={e => { e.stopPropagation(); openNewEventModal(day); }}
                      aria-label={`Neuer Termin am ${format(day, 'EEEE, d. MMMM', { locale: de })}`}
                    >
                      <small>{format(day, 'EE', { locale: de }).replace('.', '')}</small>
                      <span>{format(day, 'd')}</span>
                    </button>
                    <div className="mcal-entries">
                      {dayEvents.length === 0 && <small className="mcal-empty">Keine Einträge</small>}
                      {dayEvents.map(event => {
                        const typeStyle = getEventCardStyle(event);
                        const isMulti = Boolean(event.endDate && event.endDate > event.date);
                        let info = event.startTime
                          ? `${event.startTime}${event.endTime ? ` – ${event.endTime}` : ''}`
                          : 'Ganztägig';
                        if (isMulti) {
                          const from = new Date(`${event.date}T12:00:00`).getTime();
                          const to = new Date(`${event.endDate}T12:00:00`).getTime();
                          const total = Math.round((to - from) / 864e5) + 1;
                          const current = Math.round((new Date(`${dayKey}T12:00:00`).getTime() - from) / 864e5) + 1;
                          info = `Tag ${current}/${total}`;
                        }
                        return (
                          <button
                            key={event.id}
                            type="button"
                            className={`mcal-evt${event.completed ? ' is-completed' : ''}`}
                            style={{ backgroundColor: typeStyle.backgroundColor, color: typeStyle.color }}
                            onClick={e => openEditEventModal(event, e)}
                          >
                            <b>{event.title}</b>
                            <small>{info}</small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="desktop-calendar">
            {edgeSwipePreview && (
              <div
                className={`pointer-events-none fixed top-1/2 z-[70] grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full text-white shadow-xl ring-1 ring-white/30 transition-[opacity,transform] duration-75 ${
                  edgeSwipePreview.armed ? 'scale-105' : ''
                } ${edgeSwipePreview.edge === 'left' ? 'left-0' : 'right-0'}`}
                style={{
                  backgroundColor: theme.accent,
                  opacity: Math.min(1, 0.32 + edgeSwipePreview.distance / EDGE_SWIPE_THRESHOLD),
                  transform: `translate(${edgeSwipePreview.edge === 'left' ? Math.min(56, edgeSwipePreview.distance * 0.52) : -Math.min(56, edgeSwipePreview.distance * 0.52)}px, -50%) scale(${edgeSwipePreview.armed ? 1.08 : 0.88 + Math.min(0.16, edgeSwipePreview.distance / 600)})`,
                  borderTopLeftRadius: edgeSwipePreview.edge === 'left' ? 0 : undefined,
                  borderBottomLeftRadius: edgeSwipePreview.edge === 'left' ? 0 : undefined,
                  borderTopRightRadius: edgeSwipePreview.edge === 'right' ? 0 : undefined,
                  borderBottomRightRadius: edgeSwipePreview.edge === 'right' ? 0 : undefined,
                }}
                aria-hidden="true"
              >
                {edgeSwipePreview.edge === 'left' ? <ChevronLeft className="h-7 w-7 stroke-[2.8]" /> : <ChevronRight className="h-7 w-7 stroke-[2.8]" />}
              </div>
            )}
            {view === 'week' ? (
              <div className="calendar-week w-full shrink-0">
                <div className={`calendar-week-row grid border-b ${theme.border} ${theme.bgGridHeader} sticky top-0 z-20`}>
                  <div className={`p-2 border-r ${theme.border} text-center font-bold text-xs ${theme.textFaint} flex items-center justify-center`}>
                    Uhrzeit
                  </div>
                  {calendarDays.slice(0, 7).map((day, idx) => {
                    const isToday = isSameDay(day, new Date());
                    const isWeekend = idx >= 5;
                    return (
                      <div
                        key={day.toISOString()}
                        onClick={() => openNewEventModal(day)}
                        className={`p-2 border-r ${theme.border} text-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 transition-colors`}
                      >
                        <div className={`text-xs font-semibold ${isWeekend ? theme.textFaint : theme.textMuted}`}>
                          {['Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.', 'So.'][idx]}
                        </div>
                        <div className={`inline-flex items-center justify-center text-sm font-bold mt-0.5 ${isToday ? 'text-white w-7 h-7 rounded-full' : theme.textMain}`} style={{ backgroundColor: isToday ? theme.accent : 'transparent' }}>
                          {format(day, 'd')}
                        </div>
                        {day.getDate() === 1 && (
                          <div className={`text-[10px] font-bold ${theme.textMuted} mt-0.5`}>
                            {format(day, 'MMM', { locale: de })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className={`calendar-week-row grid border-b ${theme.border} ${theme.bgSidebar}`} style={{ minHeight: allDayHeight }}>
                  <div style={{ gridColumn: 1, gridRow: 1 }} className={`p-2 border-r ${theme.border} text-[10px] font-bold ${theme.textFaint} flex items-center justify-center uppercase`}>
                    Ganztägig
                  </div>
                  {weekDays.map((day, index) => (
                    <div key={day.toISOString()} style={{ gridColumn: index + 2, gridRow: 1 }}
                      onClick={() => openNewEventModal(day)}
                      className={`border-r ${theme.border} cursor-pointer hover:bg-black/5 dark:hover:bg-white/5`} />
                  ))}
                  {allDayBars.map(({ event, start, end, lane }) => (
                    <div key={event.id} onClick={ev => openEditEventModal(event, ev)}
                      className="relative z-[1] min-w-0 overflow-hidden rounded-sm border border-black/10 px-1.5 py-1 text-xs cursor-pointer flex flex-col justify-center leading-tight mx-1"
                      style={{ ...getEventCardStyle(event), gridColumn: `${start + 2} / ${end + 2}`, gridRow: 1,
                        alignSelf: 'start', marginTop: lane * 44 + 4, height: 40 }}
                      title={`${event.title} (${getEventCourseName(event)})`}>
                      <CompletionMark completed={event.completed} />
                      <span className="font-bold truncate">{event.title}</span>
                      <span className="opacity-90 text-[10px] truncate">{getEventCourseName(event)}</span>
                    </div>
                  ))}
                </div>

                <div className="relative">
                  {WEEK_HOURS.map(hour => (
                    <div key={hour} className={`calendar-week-row grid border-b ${theme.border}`} style={{ height: 60 }}>
                      <div className={`p-1.5 border-r ${theme.border} ${theme.bgSidebar} text-xs font-mono font-bold ${theme.textFaint} text-center`}>{hour}</div>
                      {weekDays.map(day => (
                        <div key={day.toISOString()} onClick={() => openNewEventModal(day, hour)}
                          className={`border-r ${theme.border} cursor-pointer hover:bg-black/5 dark:hover:bg-white/5`} />
                      ))}
                    </div>
                  ))}
                  <div className="calendar-week-row grid absolute inset-0 pointer-events-none">
                    <div />
                    {weekDays.map(day => {
                      const segments = intervalLanes<{ event: AppEvent; segment: NonNullable<ReturnType<typeof weekEventSegment>>; start: number; end: number }>(calendarEvents.flatMap(event => {
                        const segment = weekEventSegment(event, format(day, 'yyyy-MM-dd'));
                        return segment ? [{ event, segment, start: segment.startMinute, end: segment.endMinute }] : [];
                      }));
                      return <div key={day.toISOString()} className="relative min-w-0">
                        {segments.map(({ event, segment, start, end, lane, laneCount }) => (
                          <div key={event.id} onClick={ev => openEditEventModal(event, ev)}
                            className="absolute pointer-events-auto min-w-0 overflow-hidden rounded-sm px-1.5 text-xs cursor-pointer flex flex-col leading-tight border border-black/10"
                            style={{ ...getEventCardStyle(event), top: start, height: end - start,
                              left: `calc(${lane * 100 / laneCount}% + 2px)`, width: `calc(${100 / laneCount}% - 4px)` }}
                            title={`${event.title} (${getEventCourseName(event)}) - ${segment.label}`}>
                            <CompletionMark completed={event.completed} />
                            <span className="text-xs font-semibold opacity-95">{segment.label}</span>
                            <span className="font-bold truncate text-[13px]">{event.title}</span>
                            <span className="opacity-90 text-[11px] truncate">{getEventCourseName(event)}</span>
                          </div>
                        ))}
                      </div>;
                    })}
                  </div>
                </div>
                <div className={`calendar-week-row grid ${theme.bgSidebar}`}>
                  <div className={`text-center text-xs font-mono ${theme.textFaint}`}>24:00</div>
                </div>
              </div>
            ) : (
              <div className="calendar-month-grid">
                <div className="calendar-legend-strip calendar-legend-in-grid" aria-label="Kalenderlegende">
                  {displayCategories.map(category => (
                    <button
                      type="button"
                      className={`calendar-legend-item ${hiddenCategories.has(category.id) ? 'is-off' : ''}`}
                      key={category.id}
                      aria-pressed={!hiddenCategories.has(category.id)}
                      onClick={() => toggleCategory(category.id)}
                    >
                      <i style={{ backgroundColor: getEventTypeStyle(category.id).backgroundColor }} />
                      {category.name}
                    </button>
                  ))}
                </div>
                <div className={`calendar-month-header ${theme.bgGridHeader}`}>
                  <span className="calendar-month-weeknumber" aria-hidden="true" />
                  {['Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.', 'So.'].map((day, index) => (
                    <span key={day} className={index >= 5 ? theme.textFaint : theme.textMain}>{day}</span>
                  ))}
                </div>
                {monthWeekLayouts.map(({ week, bars, hiddenByDay }) => (
                  <div className="calendar-month-week" key={week[0]?.toISOString()}>
                    <span className={`calendar-month-weeknumber ${theme.bgSidebar} ${theme.textFaint}`}>
                      {getISOWeek(week[0]!)}
                    </span>
                    <div className="calendar-month-week-days">
                      {week.map((day, dayIndex) => {
                        const dayKey = format(day, 'yyyy-MM-dd');
                        const isToday = isSameDay(day, todayDate);
                        const dayClass = [
                          'calendar-month-day',
                          !isSameMonth(day, currentDate) ? 'is-outside' : '',
                          dayIndex >= 5 ? 'is-weekend' : '',
                          isToday ? 'is-today' : '',
                        ].filter(Boolean).join(' ');
                        return (
                          <div
                            key={dayKey}
                            className={`${dayClass} ${theme.textMain}`}
                            onClick={() => openNewEventModal(day)}
                          >
                            <span className={`calendar-month-day-number ${isToday ? 'is-today' : ''}`}>
                              {format(day, 'd')}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="calendar-month-week-events">
                      {bars.map(bar => (
                        <button
                          type="button"
                          key={bar.event.id}
                          className={[
                            'calendar-month-event',
                            bar.end - bar.start > 1 ? 'is-multiday' : '',
                            bar.continuesBefore ? 'is-continued-before' : '',
                            bar.continuesAfter ? 'is-continued-after' : '',
                          ].filter(Boolean).join(' ')}
                          style={{
                            ...getEventCardStyle(bar.event),
                            gridColumn: `${bar.start + 1} / ${bar.end + 1}`,
                            gridRow: bar.lane + 1,
                          }}
                          onClick={eventClick => openEditEventModal(bar.event, eventClick)}
                          title={`${bar.event.title} · ${getEventCourseName(bar.event)}`}
                        >
                          <strong>{bar.event.title}</strong>
                          <small>
                            {bar.event.startTime ? `${bar.event.startTime} · ` : ''}
                            {getEventCourseName(bar.event)}
                          </small>
                        </button>
                      ))}
                      {hiddenByDay.map((count, dayIndex) => count > 0 ? (
                        <span
                          key={`more-${dayIndex}`}
                          className="calendar-month-more calendar-month-more-cell"
                          style={{ gridColumn: dayIndex + 1, gridRow: MAX_MONTH_EVENT_LANES + 1 }}
                        >
                          +{count} weitere
                        </span>
                      ) : null)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <PageLegalFooter themeMode={isDark ? 'dark' : 'light'} className="mobile-only" />
        </div>
      </div>

      <InfoModal isOpen={requiredInfoOpen} required onClose={() => { if (infoAcknowledged) setRequiredInfoOpen(false); }} themeMode={preferences.themeMode || 'system'} onAcknowledge={async () => {
        await saveUserSettings(user.username, { infoAcknowledged: true });
        user.infoAcknowledged = true;
        setInfoAcknowledged(true);
        setRequiredInfoOpen(false);
      }} />

      {isModalOpen && (
        <EventModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setEditConflict(false);
          }}
          onSave={handleSaveEvent}
          onDelete={editingEvent ? () => handleDeleteEvent(editingEvent.id) : undefined}
          initialDate={selectedDate}
          initialTime={selectedTime}
          event={editingEvent}
          completed={rawEvents.find(item => item.id === editingEvent?.id)?.completed || false}
          onCompletionChange={editingEvent ? completed => handleCompletionChange(editingEvent.id, completed) : undefined}
          userCourses={adminMode ? allCourses.map(course => course.id) : user.courses}
          allCourses={allCourses}
          categories={categories}
          username={user.username}
          preferences={{ ...preferences, darkMode: isDark }}
          isReadOnly={isReadOnly}
          canEdit={canEditSelectedEvent && !isReadOnly}
          isAdmin={isAdmin}
          conflict={editConflict}
          onDismissConflict={() => setEditConflict(false)}
          onSaveAsNew={editingEvent ? handleSaveEventAsNew : undefined}
        />
      )}

      {isSettingsOpen && (
        <SettingsModal
          isOpen={isSettingsOpen}
          display="page"
          onClose={() => navigate(`${accountBaseUrl}/calendar`)}
          onLogout={onLogout}
          preferences={{ ...preferences, darkMode: isDark }}
          hasPin={user.hasPin}
          initialCourses={user.courses}
          allCourses={allCourses}
          categories={categories}
          defaultTab={forcePinChange ? 'allgemein' : isInitialSetup ? 'kurse' : 'vp'}
          forcePinChange={forcePinChange}
          onSave={onUpdatePreferences}
          onThemeModeChange={setThemeMode}
          onAccentColorChange={setAccentColor}
          username={user.username}
          className={user.className}
          onCategoriesChanged={async () => { await Promise.all([loadCategories(), loadEvents()]); }}
        />
      )}

      {page === 'admin' && !isAdmin && (
        <section className="account-page-status" role="alert">
          <h1>Kein Zugriff</h1>
          <p>Für die Administration ist ein Administratorkonto erforderlich.</p>
          <button type="button" onClick={() => navigate(`${accountBaseUrl}/settings`)}>Zurück zu den Einstellungen</button>
        </section>
      )}
      {isAdminOpen && isAdmin && (
        <AdminModal
          isOpen={isAdminOpen}
          display="page"
          isAdminMode={adminMode}
          onClose={() => {
            navigate(`${accountBaseUrl}/settings`);
            loadCourses();
            loadCategories();
            void loadAdminMode();
          }}
          username={user.username}
          preferences={{ ...preferences, darkMode: isDark }}
          onAdminModeEnabled={(expiresAt) => {
            setAdminMode(true);
            setAdminModeExpiresAt(expiresAt);
          }}
          onAdminModeExit={async () => {
            await exitAdminMode();
            setAdminMode(false);
            setAdminModeExpiresAt(null);
            window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: false } }));
            navigate(`${accountBaseUrl}/settings`);
          }}
        />
      )}
    </div>
  );
}
