import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { getApiUrl } from '../lib/api';

type FreeRoomCategory = 'sss' | 'good' | 'medium' | 'bad' | 'unknown';

interface FreeRoomInfo {
  room: string;
  category: FreeRoomCategory;
  baseCategory: FreeRoomCategory;
  consecutive: number;
  nextLesson: boolean;
}

const roomCache = new Map<string, FreeRoomInfo[]>();
const combinedCache = new Map<string, FreeRoomInfo[]>();
const pendingRooms = new Map<string, Promise<FreeRoomInfo[]>>();
const MAX_CACHED_HOURS = 200;
const STORAGE_KEY = 'calle.vp.freeRooms.v4';
const STORED_TTL_MS = 30 * 60 * 1000;
const MAX_STORED_HOURS = 100;
const CATEGORY_LABELS: Record<FreeRoomCategory, string> = {
  sss: 'SSS',
  good: 'Gut',
  medium: 'Mittel gut',
  bad: 'Schlecht',
  unknown: 'Ohne Kategorie',
};

interface StoredHourRooms {
  at: number;
  details: FreeRoomInfo[];
}

function isoWeekValue(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return '';
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(value.getTime())) return '';
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7) + 3);
  const year = value.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
  const week = 1 + Math.round((value.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function normalizeCategory(value: unknown): FreeRoomCategory {
  return value === 'sss' || value === 'good' || value === 'medium' || value === 'bad' ? value : 'unknown';
}

function normalizeRoomNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item).trim()).filter(Boolean))];
}

function normalizeDetails(value: unknown, fallbackRooms?: unknown): FreeRoomInfo[] {
  if (Array.isArray(value)) {
    const result: FreeRoomInfo[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      const room = String(record.room ?? '').trim();
      if (!room || seen.has(room)) continue;
      seen.add(room);
      const category = normalizeCategory(record.category);
      const consecutive = Number(record.consecutive);
      result.push({
        room,
        category,
        baseCategory: normalizeCategory(record.baseCategory ?? category),
        consecutive: Number.isFinite(consecutive) && consecutive > 0 ? consecutive : 1,
        nextLesson: record.nextLesson === true,
      });
    }
    if (result.length) return result;
  }
  return normalizeRoomNames(fallbackRooms).map(room => ({
    room,
    category: 'unknown',
    baseCategory: 'unknown',
    consecutive: 1,
    nextLesson: false,
  }));
}

function readStoredHourRooms(): Record<string, StoredHourRooms> {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const result: Record<string, StoredHourRooms> = {};
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const item = entry as { at?: unknown; details?: unknown };
      if (typeof item.at !== 'number' || now - item.at > STORED_TTL_MS) continue;
      result[key] = { at: item.at, details: normalizeDetails(item.details) };
    }
    return result;
  } catch {
    return {};
  }
}

function loadStoredHourRooms(key: string): FreeRoomInfo[] | null {
  const entry = readStoredHourRooms()[key];
  if (!entry || !entry.details.length) return null;
  roomCache.set(key, entry.details);
  return entry.details;
}

function storeHourRooms(key: string, details: FreeRoomInfo[]): void {
  try {
    const entries = readStoredHourRooms();
    entries[key] = { at: Date.now(), details };
    const sorted = Object.entries(entries).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_STORED_HOURS);
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(sorted)));
  } catch {
    // Private mode or a full storage area must not break the page.
  }
}

async function fetchHourRooms(date: string, hour: number): Promise<FreeRoomInfo[]> {
  const key = `${date}|${hour}`;
  const cached = roomCache.get(key) ?? loadStoredHourRooms(key);
  if (cached) return cached;
  const pending = pendingRooms.get(key);
  if (pending) return pending;
  const request = (async () => {
    const response = await fetch(
      `${getApiUrl()}/api/vp-free-rooms?date=${encodeURIComponent(date)}&hour=${encodeURIComponent(String(hour))}`,
      { credentials: 'same-origin' },
    );
    if (!response.ok) throw new Error('Freie Räume konnten nicht geladen werden.');
    const payload = await response.json() as { rooms?: unknown; details?: unknown };
    return normalizeDetails(payload.details, payload.rooms);
  })();
  pendingRooms.set(key, request);
  try {
    const details = await request;
    if (roomCache.size >= MAX_CACHED_HOURS) {
      const oldest = roomCache.keys().next().value;
      if (oldest !== undefined) roomCache.delete(oldest);
    }
    roomCache.set(key, details);
    storeHourRooms(key, details);
    return details;
  } finally {
    pendingRooms.delete(key);
  }
}

async function fetchFreeRooms(date: string, hours: readonly number[]): Promise<FreeRoomInfo[]> {
  const unique = [...new Set(hours)]
    .filter(hour => Number.isInteger(hour) && hour >= 1 && hour <= 12)
    .sort((a, b) => a - b);
  if (!unique.length) return [];
  const combinedKey = `${date}|${unique.join('-')}`;
  const combined = combinedCache.get(combinedKey);
  if (combined) return combined;
  const lists = await Promise.all(unique.map(hour => fetchHourRooms(date, hour)));
  let result = lists[0];
  if (lists.length > 1) {
    const otherRoomSets = lists.slice(1).map(list => new Set(list.map(item => item.room)));
    result = lists[0].filter(item => otherRoomSets.every(set => set.has(item.room)));
  }
  if (combinedCache.size >= MAX_CACHED_HOURS) {
    const oldest = combinedCache.keys().next().value;
    if (oldest !== undefined) combinedCache.delete(oldest);
  }
  combinedCache.set(combinedKey, result);
  return result;
}

export default function FreeRoomsPicker({
  date,
  hours,
  lead,
  className,
}: {
  date: string;
  hours: readonly number[];
  lead?: ReactNode;
  className?: string;
}) {
  const hoursKey = hours.join('-');
  const key = `${date}|${hoursKey}`;
  const { username } = useParams<{ username?: string }>();
  const weekValue = isoWeekValue(date);
  const roomPlanHref = (room: string) => {
    const base = username ? `/${encodeURIComponent(username)}/vp/raeume` : '/vp/raeume';
    const params = new URLSearchParams({ raum: room });
    if (weekValue) params.set('woche', weekValue);
    return `${base}?${params.toString()}`;
  };
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rooms, setRooms] = useState<FreeRoomInfo[] | null>(null);
  const [error, setError] = useState('');
  const requestId = useRef(0);
  const stableHours = useMemo(
    () => hoursKey.split('-').filter(Boolean).map(Number),
    [hoursKey],
  );

  useEffect(() => {
    requestId.current += 1;
    setOpen(false);
    setLoading(false);
    setRooms(null);
    setError('');
    return () => { requestId.current += 1; };
  }, [key]);

  const handleToggle = () => {
    const id = ++requestId.current;
    if (open) {
      setOpen(false);
      setLoading(false);
      return;
    }
    setOpen(true);
    setError('');
    const cached = combinedCache.get(key)
      ?? (stableHours.length === 1 ? roomCache.get(`${date}|${stableHours[0]}`) : undefined);
    if (cached) {
      setRooms(cached);
      setLoading(false);
      return;
    }
    setRooms(null);
    setLoading(true);
    void fetchFreeRooms(date, stableHours)
      .then(result => {
        if (requestId.current !== id) return;
        setRooms(result);
        setLoading(false);
      })
      .catch(() => {
        if (requestId.current !== id) return;
        setError('Freie Räume konnten nicht geladen werden.');
        setLoading(false);
      });
  };

  return (
    <div className={`free-rooms-picker${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}>
      <div className="free-rooms-head">
        {lead}
        <button
          type="button"
          className="free-rooms-toggle"
          aria-expanded={open}
          onClick={handleToggle}
        >
          <span>Freie Räume</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="free-rooms-panel" role="region" aria-label="Freie Räume">
          {loading ? (
            <span className="free-rooms-hint">Lädt …</span>
          ) : error ? (
            <span className="free-rooms-hint">{error}</span>
          ) : rooms?.length ? (
            <div className="free-rooms-chips">
              {rooms.map(room => (
                <Link
                  key={room.room}
                  to={roomPlanHref(room.room)}
                  className={`free-rooms-chip room-tone--${room.category}${room.nextLesson ? ' is-next-lesson' : ''}`}
                  title={`${CATEGORY_LABELS[room.category]}${room.nextLesson ? ' · In der Folgestunde Unterricht' : ''} · Raumplan öffnen`}
                  aria-label={`Raum ${room.room}, ${CATEGORY_LABELS[room.category]}${room.nextLesson ? ', in der Folgestunde Unterricht' : ''}. Raumplan öffnen`}
                >
                  {room.room}
                  {room.nextLesson && <i className="free-rooms-next-marker" aria-hidden="true" />}
                </Link>
              ))}
            </div>
          ) : (
            <span className="free-rooms-hint">Keine freien Räume.</span>
          )}
        </div>
      )}
    </div>
  );
}
