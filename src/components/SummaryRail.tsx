import { useState, useEffect, useCallback, type CSSProperties } from 'react';
import { format, addDays, getISOWeek, getISOWeekYear } from 'date-fns';
import { de } from 'date-fns/locale';
import { getApiUrl } from '../lib/api';

interface RailBlock {
  b: number; s?: string; t?: string; r?: string;
  chg?: boolean; out?: boolean; free?: boolean;
  freeRooms?: string[]; hint?: string;
}

interface CalEvent { id: string; title: string; courseId: string; type: string; date: string; }

export default function SummaryRail({ username }: { username: string; accentColor: string }) {
  const today = new Date();
  const [sumIdx, setSumIdx] = useState(0);
  const [blocks, setBlocks] = useState<RailBlock[][]>([[], []]);
  const [calEvents, setCalEvents] = useState<CalEvent[][]>([[], []]);
  const [notes, setNotes] = useState<string[]>(['', '']);
  const [dates, setDates] = useState<string[]>(['', '']);
  const [loading, setLoading] = useState(true);

  const fetchRailData = useCallback(async () => {
    setLoading(true);
    try {
      const base = getApiUrl();
      const evRes = await fetch(`${base}/api/events`, { credentials: 'same-origin', cache: 'no-store' });
      const allEvents: CalEvent[] = evRes.ok ? await evRes.json() : [];
      const todayKey = format(today, 'yyyy-MM-dd');
      const tomorrowKey = format(addDays(today, 1), 'yyyy-MM-dd');
      setDates([format(today, 'EEEE, d. MMMM yyyy', { locale: de }), format(addDays(today, 1), 'EEEE, d. MMMM yyyy', { locale: de })]);
      setCalEvents([
        allEvents.filter(e => e.date <= todayKey && e.date >= todayKey),
        allEvents.filter(e => e.date <= tomorrowKey && e.date >= tomorrowKey),
      ]);

      try {
        const vpEncoded = encodeURIComponent(username);
        const vpWeek = `${getISOWeekYear(today)}-W${String(getISOWeek(today)).padStart(2, '0')}`;
        const vpRes = await fetch(`/${vpEncoded}/vp/api/react/plan?woche=${vpWeek}`, { credentials: 'same-origin', cache: 'no-store' });
        if (vpRes.ok) {
          const vpData = await vpRes.json() as any;
          const weekPlans = vpData.weekPlans || {};
          const todayPlan = weekPlans[todayKey];
          const tomorrowPlan = weekPlans[tomorrowKey];

          const parsePlan = (plan: any): RailBlock[] => {
            if (!plan?.klassen) return [];
            const className = vpData.selectedClass || Object.keys(plan.klassen)[0];
            const item = plan.klassen[className];
            if (!item?.stunden) return [];
            const blockMode = vpData.blockMode !== false;
            const result: RailBlock[] = [];
            const stunden = item.stunden;
            const periodKeys = Object.keys(stunden).map(Number).sort((a, b) => a - b);

            for (let i = 0; i < periodKeys.length; i++) {
              const p = periodKeys[i];
              const lessons = stunden[String(p)] || [];
              if (blockMode && p % 2 === 1) {
                const nextP = periodKeys[i + 1];
                const nextLessons = nextP === p + 1 ? (stunden[String(nextP)] || []) : [];
                if (nextLessons.length > 0 && JSON.stringify(lessons.map((l: any) => l.fach)) === JSON.stringify(nextLessons.map((l: any) => l.fach))) i++;
              }
              const blk = blockMode ? Math.ceil(p / 2) : p;
              if (!lessons.length) { result.push({ b: blk, free: true }); }
              else {
                for (const lesson of lessons) {
                  const isAusfall = lesson.ausfall || (!lesson.fach && !lesson.lehrer?.length && lesson.info);
                  result.push({
                    b: blk, s: lesson.fach || lesson.fachmeta || '-',
                    t: (lesson.lehrer || []).join(', '),
                    r: lesson.ausfall ? 'Entfall' : (((lesson as any)['räume'] || []).join(', ') || '-'),
                    chg: (lesson as any)['änderung'] || isAusfall, out: isAusfall,
                    hint: lesson.info || undefined,
                  });
                }
              }
            }
            return result;
          };

          setBlocks([parsePlan(todayPlan), parsePlan(tomorrowPlan)]);
          setNotes([todayPlan?.zusatzinfo || '', tomorrowPlan?.zusatzinfo || '']);
        }
      } catch { /* VP not available */ }
    } catch (err) { console.error('Rail fetch failed:', err); }
    finally { setLoading(false); }
  }, [username, today]);

  useEffect(() => { void fetchRailData(); }, [fetchRailData]);

  const current = blocks[sumIdx] || [];
  const currentEvs = calEvents[sumIdx] || [];
  const currentNote = notes[sumIdx] || '';
  const dayLabel = sumIdx === 0 ? 'Heute' : 'Morgen';
  const dayDate = dates[sumIdx] || '';
  const todayKey = format(today, 'yyyy-MM-dd');
  const activeKey = sumIdx === 0 ? todayKey : format(addDays(today, 1), 'yyyy-MM-dd');

  const fetchFreeRooms = async (hour: number): Promise<string[]> => {
    try {
      const res = await fetch(`/api/vp-free-rooms?date=${activeKey}&hour=${hour}`, { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) { const data = await res.json() as { rooms: string[] }; return data.rooms || []; }
    } catch { }
    return [];
  };

  const toggleFreeRooms = async (blockIdx: number) => {
    const el = document.getElementById(`free-sub-${sumIdx}-${blockIdx}`);
    const btn = document.getElementById(`free-toggle-${sumIdx}-${blockIdx}`);
    if (!el || !btn) return;
    if (el.classList.contains('open')) { el.classList.remove('open'); btn.classList.remove('open'); }
    else {
      const block = current[blockIdx];
      if (block && !block.freeRooms) {
        const rooms = await fetchFreeRooms(block.b);
        setBlocks(prev => { const next = [...prev]; next[sumIdx] = next[sumIdx].map((b, i) => i === blockIdx ? { ...b, freeRooms: rooms } : b); return next; });
      }
      el.classList.add('open'); btn.classList.add('open');
    }
  };

  if (loading) return <div className="rail-body"><div className="r-note" style={{ color: 'var(--muted)' }}>Lädt …</div></div>;

  return <div className="rail-body">
    <div className="sum-day-head">
      <button type="button" className="sum-day-btn" onClick={() => setSumIdx(i => (i + 1) % 2)}>
        <strong>{dayLabel}<svg style={{ width: 15, height: 15, color: 'var(--muted)' }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg></strong>
        <small>{dayDate}</small>
      </button>
    </div>

    <div>
      <h4>Stundenplan</h4>
      {current.length === 0 && <div className="r-note" style={{ color: 'var(--muted)' }}>Keine Stunden geladen</div>}
      {current.map((item, idx) => {
        if (item.free) return <div key={idx} className="r-les-wrap is-free"><div className="r-les"><span className="r-blk">{item.b}</span><span style={{ color: 'var(--muted)', fontSize: '13.5px' }}>Frei</span><button type="button" className="free-toggle" id={`free-toggle-${sumIdx}-${idx}`} onClick={() => toggleFreeRooms(idx)}>Freie Räume<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button></div><div className="free-sub" id={`free-sub-${sumIdx}-${idx}`}>{(item.freeRooms || []).map(r => <span key={r} className="free-mini">{r}</span>)}</div></div>;
        if (item.out) return <div key={idx} className="r-les-wrap chg"><div className="r-les"><span className="r-blk">{item.b}</span><div><b style={{ textDecoration: 'line-through' }}>{item.s}</b><small>{item.t}</small></div><div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}><span className="r-room">Entfall</span><button type="button" className="free-toggle" id={`free-toggle-${sumIdx}-${idx}`} onClick={() => toggleFreeRooms(idx)}>Freie Räume<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button></div></div><div className="free-sub" id={`free-sub-${sumIdx}-${idx}`}>{(item.freeRooms || []).map(r => <span key={r} className="free-mini">{r}</span>)}</div>{item.hint && <div className="r-note" style={{ margin: '2px 10px 8px', fontSize: '11.5px' }}>{item.hint}</div>}</div>;
        return <div key={idx} className={`r-les-wrap${item.chg ? ' chg' : ''}`}><div className="r-les"><span className="r-blk">{item.b}</span><div><b>{item.s}</b><small>{item.t}</small></div><span className="r-room">{item.r}</span></div></div>;
      })}
    </div>

    <div>
      <h4>Ankündigungen</h4>
      {currentNote ? <div className="r-note">{currentNote}</div> : <div className="r-note" style={{ color: 'var(--muted)' }}>Keine Ankündigungen</div>}
    </div>

    <div>
      <h4>Kalender</h4>
      {currentEvs.length === 0 && <div className="r-note" style={{ color: 'var(--muted)' }}>Keine Einträge</div>}
      {currentEvs.map(ev => <div key={ev.id} className="r-ev" style={{ '--c': ev.type === 'KLAUSUR' ? '#e0436b' : ev.type === 'HAUSAUFGABE' ? '#4ec24e' : ev.type === 'FERIEN' ? '#eab308' : '#3b82f6' } as CSSProperties}><div className="r-ev-left"><b>{ev.title}</b><small>{ev.courseId === 'ALLGEMEIN' ? 'Allgemein' : ev.courseId}</small></div><span className="r-ev-cat"><i></i>{ev.type}</span></div>)}
    </div>
  </div>;
}