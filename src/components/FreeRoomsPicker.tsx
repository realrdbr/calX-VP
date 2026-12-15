import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { getApiUrl } from '../lib/api';

const roomCache = new Map<string, string[]>();
const pendingRooms = new Map<string, Promise<string[]>>();
const MAX_CACHED_HOURS = 200;

function normalizeRooms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item).trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
}

async function fetchHourRooms(date: string, hour: number): Promise<string[]> {
  const key = `${date}|${hour}`;
  const cached = roomCache.get(key);
  if (cached) return cached;
  const pending = pendingRooms.get(key);
  if (pending) return pending;
  const request = (async () => {
    const response = await fetch(
      `${getApiUrl()}/api/vp-free-rooms?date=${encodeURIComponent(date)}&hour=${encodeURIComponent(String(hour))}`,
      { credentials: 'same-origin', cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Freie Räume konnten nicht geladen werden.');
    const payload = await response.json() as { rooms?: unknown };
    return normalizeRooms(payload.rooms);
  })();
  pendingRooms.set(key, request);
  try {
    const rooms = await request;
    if (roomCache.size >= MAX_CACHED_HOURS) {
      const oldest = roomCache.keys().next().value;
      if (oldest !== undefined) roomCache.delete(oldest);
    }
    roomCache.set(key, rooms);
    return rooms;
  } finally {
    pendingRooms.delete(key);
  }
}

async function fetchFreeRooms(date: string, hours: readonly number[]): Promise<string[]> {
  const unique = [...new Set(hours)]
    .filter(hour => Number.isInteger(hour) && hour >= 1 && hour <= 12)
    .sort((a, b) => a - b);
  if (!unique.length) return [];
  const lists = await Promise.all(unique.map(hour => fetchHourRooms(date, hour)));
  if (lists.length === 1) return lists[0];
  const [first, ...rest] = lists;
  return first.filter(room => rest.every(list => list.includes(room)));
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
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rooms, setRooms] = useState<string[] | null>(null);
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
    const cached = roomCache.get(key);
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
              {rooms.map(room => <span key={room}>{room}</span>)}
            </div>
          ) : (
            <span className="free-rooms-hint">Keine freien Räume.</span>
          )}
        </div>
      )}
    </div>
  );
}
