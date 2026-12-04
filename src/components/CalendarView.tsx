import LegalLinks from './LegalLinks';
import { weekEventSegment, weekEventIsAllDay, intervalLanes } from '../lib/weekEventSegment';
import { useState, useEffect, useMemo, useRef, MouseEvent, TouchEvent } from 'react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, addDays, addMonths, subMonths, addWeeks, subWeeks, startOfWeek, endOfWeek, isSameMonth, isSameWeek, getISOWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { API_URL, fetchEvents, setEventCompleted, createEvent, updateEvent, deleteEvent, fetchCourses, fetchAdmins, fetchCategories, saveUserSettings, fetchAdminMode, exitAdminMode } from '../lib/api';
import { AppEvent, Course, COURSES, User, EventCategory } from '../types';
import EventModal from './EventModal';
import SettingsModal from './SettingsModal';
import AdminModal from './AdminModal';
import { Menu, X, Settings, Shield, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import InfoModal from './InfoModal';
import CalleLogo from './CalleLogo';
import CalleIcon from './CalleIcon';

interface Props {
  user: User;
  onUpdatePreferences: (prefs: any, newPin?: string, newCourses?: string[], oldPin?: string) => void;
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

function formatAdminModeTime(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return '--:--';
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const SCROLL_EDGE_EPSILON = 2;
const EDGE_SWIPE_THRESHOLD = 96;
const EDGE_SWIPE_MAX_PULL = 132;

export default function CalendarView({ user, onUpdatePreferences, isInitialSetup = false, forcePinChange = false, openSettings = false, onLogout }: Props) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [view, setView] = useState<'month' | 'week'>('month');
  const eventLoadVersion = useRef(0);
  const [rawEvents, setRawEvents] = useState<AppEvent[]>([]);
  const [allCourses, setAllCourses] = useState<Course[]>(COURSES);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [categoriesResolved, setCategoriesResolved] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(isInitialSetup || openSettings);
  const [isAdminOpen, setIsAdminOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState<string | undefined>(undefined);
  const [editingEvent, setEditingEvent] = useState<AppEvent | undefined>(undefined);
  const [editConflict, setEditConflict] = useState(false);
  const [loading, setLoading] = useState(true);
  const [requiredInfoOpen, setRequiredInfoOpen] = useState(!user.infoAcknowledged);
  const [infoAcknowledged, setInfoAcknowledged] = useState(!!user.infoAcknowledged);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileMonthOpen, setIsMobileMonthOpen] = useState(false);
  const [adminMode, setAdminMode] = useState(false);
  const [adminModeExpiresAt, setAdminModeExpiresAt] = useState<number | null>(null);
  const [adminClockNow, setAdminClockNow] = useState(Date.now());
  const [edgeSwipePreview, setEdgeSwipePreview] = useState<{ edge: EdgeSwipeDirection; distance: number; armed: boolean } | null>(null);
  const edgeSwipeGesture = useRef<EdgeSwipeGesture | null>(null);

  const { preferences } = user;
  const vpBaseUrl = `/${encodeURIComponent(user.username)}/vp`;
  useEffect(() => {
    if (openSettings) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [openSettings]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('admin') === '1' && isAdmin) {
      setIsAdminOpen(true);
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, [isAdmin]);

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

  // Reactively filter events based on current user's enrolled courses
  const events = useMemo(() => {
    const userCourses = user.courses || [];
    const hasCho = userCourses.includes('CHO') || userCourses.includes('Chor');

    return rawEvents.filter(e => {
      if (e.courseId.startsWith('PRIVATE:')) return true;
      if (categories.some(category => category.id === e.type && category.isPrivate)) {
        return true;
      }
      if (adminMode) return true;
      // 1. Allgemein events are visible to every student
      if (!e.courseId || e.courseId === 'ALLGEMEIN') {
        return true;
      }
      // 2. Chor AG compatibility check (handles 'CHO' and 'Chor')
      if (e.courseId === 'CHO' || e.courseId === 'Chor') {
        return hasCho;
      }
      // 3. Exact course match (preserves LK uppercase vs GK lowercase, e.g. DE1 vs de1)
      return userCourses.includes(e.courseId);
    });
  }, [rawEvents, user.courses, categories, adminMode]);
  
  // Theming variables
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

  const checkAdmin = async () => {
    try {
      if (user.status === 'ADMIN' || user.isAdmin) {
        setIsAdmin(true);
        return;
      }
      const admins = await fetchAdmins();
      setIsAdmin(admins.map((a: string) => a.toLowerCase()).includes(user.username.toLowerCase()));
    } catch (e) {}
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

  const handleExitAdminMode = async () => {
    try {
      await exitAdminMode();
      setAdminMode(false);
      setAdminModeExpiresAt(null);
    } catch (error) {
      console.error('Failed to exit admin mode:', error);
      window.alert(error instanceof Error ? error.message : 'Adminmodus konnte nicht beendet werden. Bitte erneut versuchen.');
    }
  };

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    if (!adminMode) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setAdminClockNow(now);
      if (adminModeExpiresAt !== null && now >= adminModeExpiresAt) {
        setAdminMode(false);
        setAdminModeExpiresAt(null);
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
        await Promise.all([loadEvents(), loadCategories()]);
      } finally {
        refreshing = false;
      }
    };
    const stream = new EventSource(`${API_URL}/api/events/stream`);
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

    if (window.innerWidth < 768) {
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

  const getEventTypeStyle = (type: string) => {
    let color: string | undefined = undefined;
    
    // 1. Explicit user custom override for this category
    if (preferences.categoryColors && preferences.categoryColors[type]) {
      color = preferences.categoryColors[type];
    }
    
    // 2. Admin's global category color
    if (!color) {
      const cat = categories.find(c => c.id === type);
      if (cat && cat.color) {
        color = cat.color;
      }
    }
    
    // 3. Fallback to legacy preference fields if no category match
    if (!color) {
      if (type === 'KLAUSUR' && preferences.colorKlausur) {
        color = preferences.colorKlausur;
      } else if (type === 'HAUSAUFGABE' && preferences.colorHausaufgabe) {
        color = preferences.colorHausaufgabe;
      } else if (type === 'SONSTIGES' && preferences.colorSonstiges) {
        color = preferences.colorSonstiges;
      } else if (type === 'FERIEN' && preferences.colorFerien) {
        color = preferences.colorFerien;
      }
    }
    
    if (!color) {
      color = '#3d60c7';
    }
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
    const baseStyle = getEventTypeStyle(event.type);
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

  // Group days by week
  const weeks: Date[][] = [];
  let currentWeek: Date[] = [];
  calendarDays.forEach(day => {
    currentWeek.push(day);
    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
  });

  const abWeek = getISOWeek(currentDate) % 2 === 0 ? 'A-Woche' : 'B-Woche';
  const WEEK_HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
  const weekDays = calendarDays.slice(0, 7);
  const allDayBars = intervalLanes<{ event: AppEvent; start: number; end: number }>(events.flatMap(event => {
    const days = weekDays.flatMap((day, index) => weekEventIsAllDay(event, format(day, 'yyyy-MM-dd')) ? [index] : []);
    return days.length ? [{ event, start: days[0], end: days[days.length - 1] + 1 }] : [];
  }));
  const allDayHeight = Math.max(48, ...allDayBars.map(bar => (bar.lane + 1) * 44 + 8));
  
  return (
    <div className={`cal-app fixed inset-0 flex h-[100dvh] max-h-[100dvh] overflow-hidden ${theme.bgApp} ${theme.textMain}`} data-theme={isDark ? 'dark' : 'light'}>
      {isMobileMenuOpen && (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
          aria-label="Legende schließen"
        />
      )}
      {/* Left Sidebar */}
      <aside className={`cal-sidebar fixed inset-y-0 left-0 z-50 transform ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'} md:relative md:translate-x-0 transition-transform duration-200 w-64 md:w-60 border-r ${theme.border} flex min-h-0 flex-col shrink-0 ${theme.bgSidebar}`}>
        <div className={`sidebar-brand px-4 py-3 border-b ${theme.border} ${theme.bgApp} flex justify-between items-center`}>
          <div>
            <CalleLogo className="sidebar-logo" />
          </div>
          <button
            type="button"
            className="md:hidden p-1 rounded-lg hover:opacity-75"
            onClick={() => setIsMobileMenuOpen(false)}
            aria-label="Legende schließen"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <nav className="side-nav" aria-label="Hauptnavigation">
          <button type="button" className="side-nav-item is-active" aria-current="page">
            <CalleIcon name="calendar" />
            Kalender
          </button>
          {VERTRETUNGSPLAN_ENABLED && (
            <>
              <a className="side-nav-item" href={vpBaseUrl} onClick={() => setIsMobileMenuOpen(false)}>
                <CalleIcon name="plan" />
                Vertretungsplan
              </a>
              <a className="side-nav-item" href={`${vpBaseUrl}/abos`} onClick={() => setIsMobileMenuOpen(false)}>
                <CalleIcon name="notifications" />
                Benachrichtigungen
              </a>
            </>
          )}
          <button
            type="button"
            className="side-nav-item"
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsSettingsOpen(true);
            }}
          >
            <CalleIcon name="settings" />
            Einstellungen
          </button>
        </nav>
        
        <div className="calendar-sidebar-scroll p-3 flex-1 min-h-0 overflow-y-auto flex flex-col">
          <div className={`font-bold text-xs uppercase ${theme.textMuted} mb-2 flex justify-between`}>
            <span>Legende</span>
          </div>
          <div className="space-y-0.5">
            {categories.length > 0 ? (
              categories.map(cat => (
                <div key={cat.id} className="flex items-center text-sm">
                  <span 
                    className="w-3 h-3 mr-2 inline-block rounded-sm shadow-sm" 
                    style={{ backgroundColor: getEventTypeStyle(cat.id).backgroundColor }}
                  ></span>
                  {cat.name}
                </div>
              ))
            ) : (
              // Fallback during loading
              <>
                <div className="flex items-center text-sm">
                  <span className="w-3 h-3 mr-2 inline-block rounded-sm shadow-sm" style={{ backgroundColor: preferences.colorKlausur || '#e74c3c' }}></span>
                  Klausuren
                </div>
                <div className="flex items-center text-sm">
                  <span className="w-3 h-3 mr-2 inline-block rounded-sm shadow-sm" style={{ backgroundColor: preferences.colorHausaufgabe || '#3498db' }}></span>
                  Hausaufgaben
                </div>
                <div className="flex items-center text-sm">
                  <span className="w-3 h-3 mr-2 inline-block rounded-sm shadow-sm" style={{ backgroundColor: preferences.colorSonstiges || '#2ecc71' }}></span>
                  Allgemein / Sonstiges
                </div>
                <div className="flex items-center text-sm">
                  <span className="w-3 h-3 mr-2 inline-block rounded-sm shadow-sm" style={{ backgroundColor: preferences.colorFerien || '#f1c40f' }}></span>
                  Freie Tage / Ferien
                </div>
              </>
            )}
          </div>
          <div className={`calendar-sidebar-legal mt-4 border-t pt-3 ${theme.border}`}>
            <LegalLinks themeMode={isDark ? 'dark' : 'light'} className="!flex-col !items-stretch !gap-1" />
            </div>
        </div>
        <div className="sidebar-account">
            {isAdmin && (
              <div className="flex items-center justify-between gap-2 pb-2">
                <button
                  type="button"
                  onClick={() => adminMode ? void handleExitAdminMode() : setIsAdminOpen(true)}
                  className="text-sm font-semibold flex items-center gap-2 hover:opacity-80 transition-opacity"
                  style={{ color: theme.accent }}
                >
                  <Shield className="w-4 h-4" aria-hidden="true" />
                  <span>{adminMode ? `Admin: ${formatAdminModeTime(adminModeExpiresAt, adminClockNow)}` : 'Admin'}</span>
                </button>
                {adminMode && (
                  <button
                    type="button"
                    className="account-icon-btn"
                    title="Admin-Einstellungen"
                    aria-label="Admin-Einstellungen"
                    onClick={() => {
                      setIsMobileMenuOpen(false);
                      setIsAdminOpen(true);
                    }}
                  >
                    <Settings aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            <div className="user-bar">
              <button
                type="button"
                className="user-btn"
                title="Kontoeinstellungen"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  setIsSettingsOpen(true);
                }}
              >
                <CalleIcon name="user" />
                <span>{user.username}</span>
                {isReadOnly && <span className="read-only-label">Nur Lesen</span>}
              </button>
              {isAdmin && (
                <button
                  type="button"
                  className="account-icon-btn"
                  title="Admin-Einstellungen"
                  aria-label="Admin-Einstellungen"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    setIsAdminOpen(true);
                  }}
                >
                  <Shield aria-hidden="true" />
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  className="logout-btn"
                  title="Abmelden"
                  aria-label="Abmelden"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    onLogout();
                  }}
                >
                  <CalleIcon name="logout" />
                </button>
              )}
            </div>
          </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {/* Header toolbar */}
        <header className={`cal-toolbar flex items-center px-3 py-2 border-b ${theme.border} ${theme.bgToolbar} gap-2 md:gap-3 flex-wrap`}>
          <button 
            type="button"
            className="md:hidden p-1 mr-1 rounded-lg hover:opacity-75"
            onClick={() => setIsMobileMenuOpen(true)}
            aria-label="Menü öffnen"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className={`calendar-nav flex items-center border ${theme.border} rounded ${theme.bgApp} overflow-hidden text-sm`}>
            <button onClick={navigatePrev} aria-label="Zurück" className={`px-2 md:px-3 py-1 hover:opacity-80 border-r ${theme.border}`}><ChevronLeft /></button>
            <button onClick={navigateToday} className={`px-3 md:px-4 py-1 hover:opacity-80 border-r ${theme.border}`}>Heute</button>
            <button onClick={navigateNext} aria-label="Weiter" className={`px-2 md:px-3 py-1 hover:opacity-80`}><ChevronRight /></button>
          </div>
          
          <div className={`hidden md:flex items-center border ${theme.border} rounded ${theme.bgApp} overflow-hidden text-sm`}>
            <button onClick={() => setView('month')} className={`px-3 py-1 hover:opacity-80 ${view === 'month' ? 'font-bold' : ''}`} style={{ backgroundColor: view === 'month' ? theme.border : 'transparent' }}>Monat</button>
            <button onClick={() => setView('week')} className={`px-3 py-1 hover:opacity-80 border-l ${theme.border} ${view === 'week' ? 'font-bold' : ''}`} style={{ backgroundColor: view === 'week' ? theme.border : 'transparent' }}>Woche</button>
          </div>

          <div className="font-bold text-sm md:text-lg flex items-center gap-1 md:gap-2">
            {view === 'month' ? (
              format(currentDate, 'MMMM yyyy', { locale: de })
            ) : (
              <span>KW {getISOWeek(currentDate)} &bull; {abWeek}</span>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <div className={`md:hidden flex items-center border ${theme.border} rounded ${theme.bgApp} overflow-hidden text-xs`}>
              <button onClick={() => setView('month')} className={`px-2 py-1 ${view === 'month' ? 'font-bold' : ''}`} style={{ backgroundColor: view === 'month' ? theme.border : 'transparent' }}>M</button>
              <button onClick={() => setView('week')} className={`px-2 py-1 border-l ${theme.border} ${view === 'week' ? 'font-bold' : ''}`} style={{ backgroundColor: view === 'week' ? theme.border : 'transparent' }}>W</button>
            </div>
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
            <div className="mobile-calendar-title">
              <div>
                <span>Kalender</span>
                <h1>{format(currentDate, 'MMMM yyyy', { locale: de })}</h1>
              </div>
              <div className="mobile-top-actions">
                <button type="button" className="mobile-menu-button" onClick={() => setIsMobileMenuOpen(true)} aria-label="Menü öffnen">
                  <Menu aria-hidden="true" />
                </button>
                {!isReadOnly && (
                  <button type="button" className="mobile-new-event" onClick={() => openNewEventModal(currentDate)}>
                    <Plus aria-hidden="true" />
                    Neu
                  </button>
                )}
              </div>
            </div>

            <div className="mobile-week-nav">
              <div className="mobile-week-pills">
                <button type="button" onClick={() => setCurrentDate(subWeeks(currentDate, 1))} aria-label="Vorherige Woche"><ChevronLeft /></button>
                <button type="button" className="mobile-week-current" onClick={navigateToday}>
                  KW {getISOWeek(currentDate)} <span>·</span> {isSameWeek(currentDate, new Date(), { weekStartsOn: 1 }) ? 'Heute' : format(mobileWeekDays[0], 'd. MMM', { locale: de })}
                </button>
                <button type="button" onClick={() => setCurrentDate(addWeeks(currentDate, 1))} aria-label="Nächste Woche"><ChevronRight /></button>
              </div>
              <button
                type="button"
                className={`mobile-month-toggle ${isMobileMonthOpen ? 'is-open' : ''}`}
                onClick={() => setIsMobileMonthOpen(open => !open)}
                aria-expanded={isMobileMonthOpen}
              >
                {isMobileMonthOpen ? 'Woche' : 'Monat'}
              </button>
            </div>

            {isMobileMonthOpen && (
              <div className="mini-month">
                <div className="mini-month-grid">
                  {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(day => <span className="mini-weekday" key={day}>{day}</span>)}
                  {miniMonthDays.map(day => {
                    const dayKey = format(day, 'yyyy-MM-dd');
                    const dayEvents = events.filter(event => event.date <= dayKey && (event.endDate || event.date) >= dayKey);
                    return (
                      <button
                        key={dayKey}
                        type="button"
                        className={[
                          'mini-day',
                          !isSameMonth(day, currentDate) ? 'is-outside' : '',
                          isSameWeek(day, currentDate, { weekStartsOn: 1 }) ? 'is-selected-week' : '',
                          isSameDay(day, new Date()) ? 'is-today' : ''
                        ].filter(Boolean).join(' ')}
                        onClick={() => setCurrentDate(day)}
                        aria-label={format(day, 'EEEE, d. MMMM', { locale: de })}
                      >
                        <span>{format(day, 'd')}</span>
                        <span className="mini-event-dots">
                          {dayEvents.slice(0, 3).map(event => (
                            <i key={event.id} style={{ backgroundColor: getEventTypeStyle(event.type).backgroundColor }} />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mobile-week-feed">
              {mobileWeekDays.map(day => {
                const dayKey = format(day, 'yyyy-MM-dd');
                const dayEvents = events
                  .filter(event => event.date <= dayKey && (event.endDate || event.date) >= dayKey)
                  .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
                const isToday = isSameDay(day, new Date());
                return (
                  <article key={dayKey} className={`mobile-day-card ${isToday ? 'is-today' : ''} ${dayEvents.length ? '' : 'is-empty'}`}>
                    <button type="button" className="mobile-day-heading" disabled={isReadOnly} onClick={() => openNewEventModal(day)}>
                      <div className="mobile-day-label">
                        <strong>{format(day, 'EEEE', { locale: de })}</strong>
                        <span>{format(day, 'd. MMM', { locale: de })}</span>
                      </div>
                      {isToday ? <span className="today-badge">Heute</span> : null}
                      {!dayEvents.length && <span className="empty-day-label">Keine Einträge</span>}
                    </button>
                    {dayEvents.length > 0 && (
                      <div className="mobile-event-list">
                        {dayEvents.map(event => {
                          const typeStyle = getEventCardStyle(event);
                          return (
                            <button
                              key={event.id}
                              type="button"
                              className={`mobile-event ${event.completed ? 'is-completed' : ''}`}
                              style={{ backgroundColor: typeStyle.backgroundColor, color: typeStyle.color }}
                              onClick={e => openEditEventModal(event, e)}
                            >
                              <span className="mobile-event-details">
                                <strong>{event.title}</strong>
                                <small>
                                  {event.startTime ? `${event.startTime}${event.endTime ? `–${event.endTime}` : ''} · ` : ''}
                                  {getEventCourseName(event)}
                                </small>
                              </span>
                              <span className="mobile-event-type">{categories.find(category => category.id === event.type)?.name || event.type}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>

          <div className="desktop-calendar">
          {edgeSwipePreview && (
            <div
              className={`pointer-events-none fixed top-1/2 z-[70] grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-blue-600 text-white shadow-xl ring-1 ring-white/30 transition-[opacity,transform] duration-75 ${
                edgeSwipePreview.armed ? 'bg-blue-500 scale-105' : ''
              } ${edgeSwipePreview.edge === 'left' ? 'left-0' : 'right-0'}`}
              style={{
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
            /* --- HOURLY WEEK VIEW --- */
            <div className="calendar-week w-full shrink-0">
              {/* Week View Header */}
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
                          {format(day, 'MMM', {locale: de})}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* One continuous bar per event across its visible all-day dates. */}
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

              {/* Fixed-height rows provide a minute-accurate 00:00–24:00 timeline. */}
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
                    const segments = intervalLanes<{ event: AppEvent; segment: NonNullable<ReturnType<typeof weekEventSegment>>; start: number; end: number }>(events.flatMap(event => {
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
            /* --- MONTH VIEW --- */
            <div className="min-w-[700px] flex-1 min-h-0 flex flex-col">
              {/* Day Headers */}
              <div className={`grid grid-cols-[40px_1fr_1fr_1fr_1fr_1fr_1fr_1fr] border-b ${theme.border} ${theme.bgGridHeader} sticky top-0 z-20`}>
                <div className={`p-2 border-r ${theme.border}`}></div>
                {['Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.', 'So.'].map((day, idx) => (
                  <div key={day} className={`p-2 text-sm font-bold border-r ${theme.border} text-center ${idx >= 5 ? theme.textFaint : theme.textMain}`}>
                    {day}
                  </div>
                ))}
              </div>

              {/* Weeks */}
              <div className="flex-1 flex flex-col">
                {weeks.map((week, weekIdx) => {
                  const weekStart = new Date(week[0]);
                  weekStart.setHours(0,0,0,0);
                  const weekEnd = new Date(week[6]);
                  weekEnd.setHours(23,59,59,999);
                  
                  const weekEvents = events.filter(e => {
                    const start = new Date(e.date);
                    start.setHours(0,0,0,0);
                    const end = e.endDate ? new Date(e.endDate) : new Date(start);
                    end.setHours(23,59,59,999);
                    return start <= weekEnd && end >= weekStart;
                  });

                  weekEvents.sort((a, b) => {
                    const aStart = new Date(a.date).getTime();
                    const bStart = new Date(b.date).getTime();
                    if (aStart !== bStart) return aStart - bStart;
                    const aEnd = a.endDate ? new Date(a.endDate).getTime() : aStart;
                    const bEnd = b.endDate ? new Date(b.endDate).getTime() : bStart;
                    return (bEnd - bStart) - (aEnd - aStart);
                  });

                  const slots: { colStart: number, colEnd: number }[][] = [];
                  const slotted: { event: AppEvent, colStart: number, colSpan: number, rowStart: number }[] = [];

                  weekEvents.forEach(event => {
                    const start = new Date(event.date);
                    start.setHours(0,0,0,0);
                    const end = event.endDate ? new Date(event.endDate) : new Date(start);
                    end.setHours(23,59,59,999);

                    const effectiveStart = start < weekStart ? weekStart : start;
                    const effectiveEnd = end > weekEnd ? weekEnd : end;

                    const startIdx = week.findIndex(d => isSameDay(d, effectiveStart));
                    const endIdx = week.findIndex(d => isSameDay(d, effectiveEnd));

                    const colStart = (startIdx >= 0 ? startIdx : 0) + 2;
                    const colSpan = (endIdx >= 0 ? endIdx : 6) - (startIdx >= 0 ? startIdx : 0) + 1;
                    const colEnd = colStart + colSpan - 1;

                    let assignedSlot = -1;
                    for (let i = 0; i < slots.length; i++) {
                      const overlap = slots[i].some(se => !(colEnd < se.colStart || colStart > se.colEnd));
                      if (!overlap) {
                        assignedSlot = i;
                        break;
                      }
                    }

                    if (assignedSlot === -1) {
                      assignedSlot = slots.length;
                      slots.push([]);
                    }

                    slots[assignedSlot].push({ colStart, colEnd });
                    slotted.push({ event, colStart, colSpan, rowStart: assignedSlot + 2 });
                  });

                  const maxRowInWeek = slotted.length > 0 ? Math.max(...slotted.map(s => s.rowStart)) : 2;
                  const calculatedMinHeight = `${Math.max(130, (maxRowInWeek + 1) * 42 + 20)}px`;

                  return (
                    <div 
                      key={weekIdx} 
                      className={`relative border-b ${theme.border} flex-1`}
                      style={{ minHeight: calculatedMinHeight }}
                    >
                      {/* Background Layer */}
                      <div className="absolute inset-0 grid grid-cols-[40px_1fr_1fr_1fr_1fr_1fr_1fr_1fr]">
                        <div className={`border-r ${theme.border} flex justify-center pt-2 ${theme.bgSidebar} text-xs font-bold ${theme.textFaint}`}>
                          {getISOWeek(week[0])}
                        </div>
                        {week.map((day, dayIdx) => {
                          const isCurrentMonth = isSameMonth(day, currentDate);
                          const isToday = isSameDay(day, new Date());
                          const isWeekend = dayIdx >= 5;
                          let bgClass = theme.bgCell;
                          if (!isCurrentMonth) bgClass = theme.bgCellAlt;
                          else if (isToday) bgClass = theme.bgCellToday;
                          else if (isWeekend) bgClass = theme.bgCellWeekend;

                          return (
                            <div
                              key={day.toISOString()}
                              onClick={() => openNewEventModal(day)}
                              className={`border-r ${theme.border} cursor-pointer ${bgClass}`}
                            />
                          );
                        })}
                      </div>

                      {/* Foreground Layer */}
                      <div className="relative grid grid-cols-[40px_1fr_1fr_1fr_1fr_1fr_1fr_1fr] auto-rows-min gap-y-1 pb-2 pointer-events-none z-10" style={{ gridAutoRows: 'minmax(36px, auto)' }}>
                        <div className="col-start-1 row-start-1 h-8"></div>
                        {week.map((day, dayIdx) => {
                          const isCurrentMonth = isSameMonth(day, currentDate);
                          const isToday = isSameDay(day, new Date());
                          const isWeekend = dayIdx >= 5;

                          return (
                            <div key={`date-${day.toISOString()}`} className="col-start-auto row-start-1 h-8 p-1 flex justify-between items-start pointer-events-auto" onClick={() => openNewEventModal(day)}>
                              <div className="flex items-center">
                                <span className={`text-sm flex items-center justify-center font-bold ${isToday ? 'text-white w-7 h-7 rounded-full' : (isWeekend ? theme.textFaint : theme.textMain)}`} style={{ backgroundColor: isToday ? theme.accent : 'transparent' }}>
                                  {format(day, 'd')}
                                </span>
                                {day.getDate() === 1 && <span className={`text-xs ml-1 font-bold ${theme.textMuted}`}>{format(day, 'MMM', {locale: de})}</span>}
                              </div>
                            </div>
                          );
                        })}

                        {slotted.map(se => (
                          <div
                            key={se.event.id}
                            className="relative pointer-events-auto mx-1 rounded-sm border border-black/10 px-1.5 py-1 text-xs cursor-pointer flex flex-col justify-center leading-tight overflow-hidden"
                            style={{
                              ...getEventCardStyle(se.event),
                              gridColumnStart: se.colStart,
                              gridColumnEnd: `span ${se.colSpan}`,
                              gridRowStart: se.rowStart
                            }}
                            onClick={(e) => openEditEventModal(se.event, e)}
                            title={`${se.event.title} (${getEventCourseName(se.event)})${se.event.startTime ? ` [${se.event.startTime}${se.event.endTime ? `-${se.event.endTime}` : ''}]` : ''}`}
                          >
                            <CompletionMark completed={se.event.completed} />
                            <div className="flex items-baseline justify-between gap-1.5 w-full overflow-hidden">
                              <span className="font-bold truncate text-[13px]">{se.event.title}</span>
                              {se.event.startTime && (
                                <span className="text-[11px] font-semibold shrink-0 opacity-95">
                                  {se.event.startTime}{se.event.endTime ? `–${se.event.endTime}` : ''}
                                </span>
                              )}
                            </div>
                            <span className="opacity-90 text-[10px] truncate w-full">
                              {getEventCourseName(se.event)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          </div>
        </div>
      </div>

      <nav className="mobile-dock md:hidden" aria-label="Schnellnavigation">
        <button type="button" onClick={navigateToday} aria-current="page">
          <CalleIcon name="calendar" />
          <span>Kalender</span>
        </button>
        {VERTRETUNGSPLAN_ENABLED && (
          <>
            <a href={vpBaseUrl}>
              <CalleIcon name="plan" />
              <span>Plan</span>
            </a>
            <a href={`${vpBaseUrl}/abos`}>
              <CalleIcon name="notifications" />
              <span>Mitteilungen</span>
            </a>
          </>
        )}
        <button type="button" onClick={() => setIsSettingsOpen(true)}>
          <CalleIcon name="settings" />
          <span>Einstellungen</span>
        </button>
      </nav>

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
          userCourses={user.courses}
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
          onClose={() => setIsSettingsOpen(false)}
          preferences={{ ...preferences, darkMode: isDark }}
          hasPin={user.hasPin}
          initialCourses={user.courses}
          allCourses={allCourses}
          categories={categories}
          defaultTab={forcePinChange ? 'allgemein' : isInitialSetup ? 'kurse' : 'allgemein'}
          forcePinChange={forcePinChange}
          onSave={onUpdatePreferences}
          username={user.username}
          onCategoriesChanged={async () => { await Promise.all([loadCategories(), loadEvents()]); }}
        />
      )}

      {isAdminOpen && (
        <AdminModal
          isOpen={isAdminOpen}
          isAdminMode={adminMode}
          onClose={() => {
            setIsAdminOpen(false);
            loadCourses();
            loadCategories();
            void loadAdminMode();
          }}
          username={user.username}
          preferences={{ ...preferences, darkMode: isDark }}
          onAdminModeEnabled={(expiresAt) => {
            setAdminMode(true);
            setAdminModeExpiresAt(expiresAt);
            setAdminClockNow(Date.now());
          }}
        />
      )}
    </div>
  );
}
