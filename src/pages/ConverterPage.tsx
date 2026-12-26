import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type ChangeEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Info,
  Music,
  Play,
  RefreshCw,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { fetchCurrentSession, invalidateCurrentSessionCache } from '../lib/api';
import {
  CATEGORY_LABELS,
  CATEGORY_LIMITS,
  MAX_FILES,
  QUALITY_ORDER,
  QUALITY_PRESETS,
  detectInput,
  formatBytes,
  getDefaultTarget,
  getFileExtension,
  getInputAccept,
  getOutputOptions,
  type FileCategory,
  type OutputOption,
  type QualityPreset,
} from '../lib/converter/formats';
import { convertFile } from '../lib/converter/convert';
import { resetMediaEngine } from '../lib/converter/ffmpegEngine';
import { fetchConverterRuntime, type ConverterRuntimeManifest } from '../lib/converter/runtime';
import { createZip } from '../lib/converter/zip';
import './converter.css';

type AuthState = 'checking' | 'ready' | 'error';
type ItemStatus = 'ready' | 'running' | 'done' | 'error' | 'blocked';

interface QueueResult {
  blob: Blob;
  filename: string;
  url: string;
  size: number;
}

interface QueueItem {
  id: string;
  file: File;
  category: FileCategory | null;
  format: string;
  outputOptions: OutputOption[];
  target: string;
  status: ItemStatus;
  progress: number;
  progressLabel: string;
  error?: string;
  result?: QueueResult;
}

interface NoticeState {
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface CalendarSession {
  user?: {
    username?: unknown;
    status?: unknown;
  };
}

interface VpSession {
  user?: {
    username?: unknown;
  };
}

const ACCEPT = getInputAccept();
const QUALITY_STORAGE_KEY = 'calle-converter-quality';
let itemCounter = 0;

function newItemId(): string {
  itemCounter += 1;
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  return `conv-${Date.now().toString(36)}-${itemCounter}-${random}`;
}

function readStoredQuality(): QualityPreset {
  try {
    const stored = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (stored === 'compact' || stored === 'balanced' || stored === 'high') return stored;
  } catch { /* localStorage nicht verfügbar */ }
  return 'balanced';
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, '0')} Min.`;
}

function readVideoDuration(file: File): Promise<number | null> {
  return new Promise(resolvePromise => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolvePromise(value);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      finish(Number.isFinite(video.duration) ? video.duration : null);
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

function categoryIcon(category: FileCategory | null) {
  if (category === 'image') return <ImageIcon size={18} aria-hidden="true" />;
  if (category === 'document') return <FileText size={18} aria-hidden="true" />;
  if (category === 'audio') return <Music size={18} aria-hidden="true" />;
  if (category === 'video') return <Film size={18} aria-hidden="true" />;
  return <AlertCircle size={18} aria-hidden="true" />;
}

export default function ConverterPage() {
  const { username = '' } = useParams<{ username: string }>();
  const encodedUsername = encodeURIComponent(username);
  const navigate = useNavigate();

  const [authState, setAuthState] = useState<AuthState>('checking');
  const [authError, setAuthError] = useState('');
  const [authAttempt, setAuthAttempt] = useState(0);

  const [runtime, setRuntime] = useState<ConverterRuntimeManifest | null>(null);
  const runtimeRef = useRef<ConverterRuntimeManifest | null>(null);

  const [quality, setQuality] = useState<QualityPreset>(readStoredQuality);
  const [items, setItems] = useState<QueueItem[]>([]);
  const itemsRef = useRef<QueueItem[]>([]);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const dragDepthRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);

  const updateQueue = useCallback((updater: (previous: QueueItem[]) => QueueItem[]) => {
    const next = updater(itemsRef.current);
    if (next === itemsRef.current) return;
    itemsRef.current = next;
    setItems(next);
  }, []);

  const patchItem = useCallback((id: string, updater: (item: QueueItem) => Partial<QueueItem>) => {
    updateQueue(previous => {
      let changed = false;
      const next = previous.map(item => {
        if (item.id !== id) return item;
        const patch = updater(item);
        if (!Object.keys(patch).length) return item;
        changed = true;
        return { ...item, ...patch };
      });
      return changed ? next : previous;
    });
  }, [updateQueue]);

  const removeItem = useCallback((id: string) => {
    controllersRef.current.get(id)?.abort();
    controllersRef.current.delete(id);
    const existing = itemsRef.current.find(item => item.id === id);
    if (existing?.result) URL.revokeObjectURL(existing.result.url);
    updateQueue(previous => previous.some(item => item.id === id) ? previous.filter(item => item.id !== id) : previous);
  }, [updateQueue]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllersRef.current.forEach(controller => controller.abort());
      controllersRef.current.clear();
      itemsRef.current.forEach(item => {
        if (item.result) URL.revokeObjectURL(item.result.url);
      });
      void resetMediaEngine();
    };
  }, []);

  useEffect(() => {
    let active = true;
    setAuthState('checking');
    setAuthError('');
    void (async () => {
      try {
        let calendarSession: CalendarSession | null = null;
        try {
          calendarSession = await fetchCurrentSession() as CalendarSession | null;
        } catch {
          calendarSession = null;
        }
        if (!active) return;
        const calendarUser = calendarSession?.user?.username;
        if (typeof calendarUser === 'string' && calendarUser) {
          if (calendarSession?.user?.status === 'BLOCKED') {
            invalidateCurrentSessionCache();
            navigate('/login', { replace: true });
            return;
          }
          if (calendarUser.toLowerCase() !== username.toLowerCase()) {
            navigate(`/${encodeURIComponent(calendarUser)}/converter`, { replace: true });
            return;
          }
          setAuthState('ready');
          return;
        }

        let response: Response;
        try {
          response = await fetch(`/${encodedUsername}/vp/api/react/session`, {
            credentials: 'same-origin',
            cache: 'no-store',
          });
        } catch {
          if (active) {
            setAuthError('Der Sitzungsstatus konnte nicht geprüft werden.');
            setAuthState('error');
          }
          return;
        }
        if (!active) return;
        if (response.ok) {
          const value = await response.json() as VpSession;
          if (!active) return;
          const vpUser = value.user?.username;
          if (typeof vpUser === 'string' && vpUser && vpUser.toLowerCase() !== username.toLowerCase()) {
            navigate(`/${encodeURIComponent(vpUser)}/converter`, { replace: true });
            return;
          }
          setAuthState('ready');
          return;
        }
        if (response.status === 401 || response.status === 403 || response.status === 428) {
          invalidateCurrentSessionCache();
          const next = `/${encodedUsername}/converter`;
          navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
          return;
        }
        setAuthError('Der Sitzungsstatus konnte nicht geprüft werden.');
        setAuthState('error');
      } catch (reason) {
        if (!active) return;
        setAuthError(reason instanceof Error ? reason.message : 'Der Sitzungsstatus konnte nicht geprüft werden.');
        setAuthState('error');
      }
    })();
    return () => { active = false; };
  }, [authAttempt, encodedUsername, navigate, username]);

  useEffect(() => {
    if (authState !== 'ready') return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      let readyNow = false;
      try {
        const data = await fetchConverterRuntime();
        if (cancelled) return;
        if (data.ready) {
          readyNow = true;
          runtimeRef.current = data;
          setRuntime(data);
        } else {
          runtimeRef.current = null;
          setRuntime(null);
        }
      } catch {
        if (cancelled) return;
      }
      if (!cancelled) timer = window.setTimeout(() => { void poll(); }, readyNow ? 60000 : 2500);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [authState]);

  useEffect(() => {
    if (!notice || notice.tone !== 'success') return;
    const timer = window.setTimeout(() => setNotice(null), 5500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const running = items.some(item => item.status === 'running');
    if (!running) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [items]);

  const addFiles = useCallback(async (incoming: File[]) => {
    if (!incoming.length) return;
    setNotice(null);
    const slots = MAX_FILES - itemsRef.current.length;
    if (slots <= 0) {
      setNotice({ tone: 'error', message: `Es können höchstens ${MAX_FILES} Dateien gleichzeitig in der Liste sein.` });
      return;
    }
    const selected = incoming.slice(0, slots);
    const truncated = incoming.length > slots;
    const prepared: QueueItem[] = [];
    for (const file of selected) {
      const info = detectInput(file.name);
      const base = {
        id: newItemId(),
        file,
        category: info?.category ?? null,
        format: info?.format ?? '',
        outputOptions: [] as OutputOption[],
        target: '',
        status: 'ready' as ItemStatus,
        progress: 0,
        progressLabel: '',
      };
      if (!info) {
        const extension = getFileExtension(file.name);
        prepared.push({
          ...base,
          status: 'blocked',
          error: extension
            ? `Das Format .${extension.toUpperCase()} wird nicht unterstützt.`
            : 'Der Dateityp wird nicht unterstützt (keine Dateiendung erkennbar).',
        });
        continue;
      }
      const limit = CATEGORY_LIMITS[info.category];
      if (file.size === 0) {
        prepared.push({ ...base, status: 'blocked', error: 'Die Datei ist leer.' });
        continue;
      }
      if (file.size > limit.maxBytes) {
        prepared.push({
          ...base,
          status: 'blocked',
          error: `Zu groß: Für ${info.category === 'image' ? 'Bilder' : info.category === 'document' ? 'Dokumente' : info.category === 'audio' ? 'Audio' : 'Videos'} sind maximal ${limit.maxLabel} erlaubt.`,
        });
        continue;
      }
      if (info.category === 'video' && limit.maxDurationSeconds) {
        const duration = await readVideoDuration(file);
        if (!mountedRef.current) return;
        if (duration !== null && Number.isFinite(duration) && duration > limit.maxDurationSeconds) {
          prepared.push({
            ...base,
            status: 'blocked',
            error: `Video ist zu lang (${formatDuration(duration)}). Erlaubt sind maximal ${limit.durationLabel}`,
          });
          continue;
        }
      }
      const outputOptions = getOutputOptions(info.category, info.format);
      const target = getDefaultTarget(info.category, info.format);
      if (!outputOptions.length || !target) {
        prepared.push({ ...base, status: 'blocked', error: 'Für dieses Format steht keine Ausgabe zur Verfügung.' });
        continue;
      }
      prepared.push({ ...base, outputOptions, target });
    }
    if (!mountedRef.current) return;
    updateQueue(previous => [...previous, ...prepared]);
    if (truncated) {
      setNotice({ tone: 'info', message: `Es wurden die ersten ${slots} von ${incoming.length} Dateien übernommen (maximal ${MAX_FILES}).` });
    }
  }, [updateQueue]);

  const handleFileInput = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (selected.length) void addFiles(selected);
  }, [addFiles]);

  const handleDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };
  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };
  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length) void addFiles(dropped);
  };

  const changeQuality = (next: QualityPreset) => {
    setQuality(next);
    try { window.localStorage.setItem(QUALITY_STORAGE_KEY, next); } catch { /* nicht verfügbar */ }
  };

  const changeTarget = (id: string, target: string) => {
    updateQueue(previous => {
      let changed = false;
      const next = previous.map(item => {
        if (item.id !== id || item.status === 'blocked' || item.status === 'running') return item;
        if (!item.outputOptions.some(option => option.id === target)) return item;
        if (item.result) URL.revokeObjectURL(item.result.url);
        changed = true;
        return { ...item, target, status: 'ready' as ItemStatus, progress: 0, progressLabel: '', error: undefined, result: undefined };
      });
      return changed ? next : previous;
    });
  };

  const runItem = useCallback(async (id: string): Promise<boolean> => {
    const item = itemsRef.current.find(entry => entry.id === id);
    if (!item || !item.category || (item.status !== 'ready' && item.status !== 'error')) return false;
    const runtimeNow = runtimeRef.current;
    if (!runtimeNow) {
      setNotice({ tone: 'error', message: 'Die Konverter-Engine wird noch vorbereitet. Bitte warte einen Moment.' });
      return false;
    }
    if (controllersRef.current.has(id)) return false;
    const controller = new AbortController();
    controllersRef.current.set(id, controller);
    const targetFormat = item.target;
    patchItem(id, () => ({ status: 'running', progress: 2, progressLabel: 'Wird vorbereitet …', error: undefined, result: undefined }));
    try {
      const result = await convertFile({
        file: item.file,
        category: item.category,
        fromFormat: item.format,
        toFormat: targetFormat,
        runtime: runtimeNow,
        quality,
        signal: controller.signal,
        onProgress: (progress, label) => {
          if (controller.signal.aborted) return;
          patchItem(id, current => current.status === 'running'
            ? { progress: Math.max(current.progress, Math.min(100, Math.round(progress))), progressLabel: label }
            : {});
        },
      });
      if (controller.signal.aborted) return false;
      const url = URL.createObjectURL(result.blob);
      patchItem(id, current => {
        if (current.result) URL.revokeObjectURL(current.result.url);
        return {
          status: 'done',
          progress: 100,
          progressLabel: 'Fertig',
          error: undefined,
          result: { blob: result.blob, filename: result.filename, url, size: result.blob.size },
        };
      });
      return true;
    } catch (reason) {
      if (controller.signal.aborted || (reason instanceof DOMException && reason.name === 'AbortError')) {
        patchItem(id, current => current.status === 'running'
          ? { status: 'ready', progress: 0, progressLabel: '', error: undefined }
          : {});
        return false;
      }
      const message = reason instanceof Error && reason.message
        ? reason.message
        : 'Die Datei konnte nicht umgewandelt werden.';
      patchItem(id, () => ({ status: 'error', progress: 0, progressLabel: '', error: message }));
      return false;
    } finally {
      controllersRef.current.delete(id);
    }
  }, [patchItem, quality]);

  const convertAll = useCallback(async () => {
    if (bulkRunning) return;
    if (!runtimeRef.current) {
      setNotice({ tone: 'error', message: 'Die Konverter-Engine wird noch vorbereitet. Bitte warte einen Moment.' });
      return;
    }
    const ids = itemsRef.current
      .filter(item => (item.status === 'ready' || item.status === 'error') && item.category)
      .map(item => item.id);
    if (!ids.length) return;
    setNotice(null);
    setBulkRunning(true);
    try {
      for (const id of ids) {
        if (!mountedRef.current) break;
        const current = itemsRef.current.find(item => item.id === id);
        if (!current || (current.status !== 'ready' && current.status !== 'error')) continue;
        await runItem(id);
      }
      if (mountedRef.current) {
        const currentItems = itemsRef.current;
        const failed = currentItems.filter(item => item.status === 'error').length;
        const done = currentItems.filter(item => item.status === 'done').length;
        if (failed > 0) {
          setNotice({ tone: 'error', message: `${done} ${done === 1 ? 'Datei' : 'Dateien'} konvertiert, ${failed} fehlgeschlagen.` });
        } else if (done > 0) {
          setNotice({ tone: 'success', message: `${done} ${done === 1 ? 'Datei' : 'Dateien'} konvertiert.` });
        }
      }
    } finally {
      if (mountedRef.current) setBulkRunning(false);
    }
  }, [bulkRunning, runItem]);

  const clearAll = () => {
    if (bulkRunning) return;
    controllersRef.current.forEach(controller => controller.abort());
    controllersRef.current.clear();
    itemsRef.current.forEach(item => {
      if (item.result) URL.revokeObjectURL(item.result.url);
    });
    updateQueue(() => []);
    setNotice(null);
  };

  const triggerDownload = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const downloadItem = (item: QueueItem) => {
    if (!item.result) return;
    triggerDownload(item.result.url, item.result.filename);
  };

  const downloadAll = async () => {
    if (downloadBusy) return;
    const completed = itemsRef.current.filter(item => item.status === 'done' && item.result);
    if (!completed.length) return;
    if (completed.length === 1) {
      downloadItem(completed[0]!);
      return;
    }
    setDownloadBusy(true);
    setNotice(null);
    try {
      const usedNames = new Map<string, number>();
      const entries = completed.map(item => {
        const result = item.result!;
        let name = result.filename;
        const count = usedNames.get(name) ?? 0;
        if (count > 0) {
          const dot = name.lastIndexOf('.');
          name = dot > 0 ? `${name.slice(0, dot)} (${count + 1})${name.slice(dot)}` : `${name} (${count + 1})`;
        }
        usedNames.set(result.filename, count + 1);
        return { name, data: result.blob };
      });
      const zip = await createZip(entries);
      const blob = new Blob([zip], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      triggerDownload(url, 'calle-konvertiert.zip');
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      setNotice({ tone: 'success', message: `${entries.length} Dateien als ZIP heruntergeladen.` });
    } catch (reason) {
      setNotice({ tone: 'error', message: reason instanceof Error ? reason.message : 'ZIP-Download fehlgeschlagen.' });
    } finally {
      setDownloadBusy(false);
    }
  };

  if (authState === 'checking') {
    return (
      <div className="converter-page converter-page-center">
        <div className="converter-loading" role="status">
          <span className="converter-spinner" aria-hidden="true" />
          <span>Anmeldung wird geprüft …</span>
        </div>
      </div>
    );
  }

  if (authState === 'error') {
    return (
      <div className="converter-page converter-page-center">
        <div className="converter-state-card">
          <span className="converter-state-icon" aria-hidden="true"><AlertCircle size={24} /></span>
          <h2>Seite konnte nicht geladen werden</h2>
          <p>{authError || 'Der Sitzungsstatus konnte nicht geprüft werden.'}</p>
          <button type="button" className="converter-btn is-primary" onClick={() => setAuthAttempt(value => value + 1)}>
            <RefreshCw size={15} aria-hidden="true" />Erneut versuchen
          </button>
        </div>
      </div>
    );
  }

  const anyRunning = items.some(item => item.status === 'running');
  const busy = bulkRunning || anyRunning;
  const convertibleCount = items.filter(item => item.status === 'ready' || item.status === 'error').length;
  const doneCount = items.filter(item => item.status === 'done').length;
  const hasRunning = anyRunning;

  return (
    <div className="converter-page">
      <header className="page-header cal-page-header converter-page-header">
        <h1>Dateikonverter</h1>
      </header>

      <div className="converter-scroll">
        <div className="converter-container">
          {notice && (
            <div className={`converter-banner is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
              {notice.tone === 'success' ? <Check size={16} aria-hidden="true" />
                : notice.tone === 'error' ? <AlertCircle size={16} aria-hidden="true" />
                  : <Info size={16} aria-hidden="true" />}
              <span>{notice.message}</span>
              <button type="button" className="converter-banner-close" onClick={() => setNotice(null)} aria-label="Hinweis schließen">
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          )}

          <section
            className={`converter-drop${dragging ? ' is-dragging' : ''}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            aria-label="Dateien hinzufügen"
          >
            <input
              ref={fileInputRef}
              className="converter-file-input"
              type="file"
              multiple
              accept={ACCEPT}
              onChange={handleFileInput}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button type="button" className="converter-drop-btn" onClick={() => fileInputRef.current?.click()}>
              <span className="converter-drop-icon" aria-hidden="true"><Upload size={24} /></span>
              <span className="converter-drop-copy">
                <strong>Dateien hier ablegen oder auswählen</strong>
                <small>Bilder, Dokumente, Audio und Videos · maximal {MAX_FILES} Dateien</small>
              </span>
              <span className="converter-drop-action">Dateien wählen</span>
            </button>
          </section>

          {items.length > 0 && (
            <section className="converter-queue" aria-label="Konvertierungsliste">
              <header className="converter-queue-head">
                <div className="converter-queue-title">
                  <h2>Warteschlange</h2>
                  <span className="converter-queue-count">
                    {items.length} {items.length === 1 ? 'Datei' : 'Dateien'}{doneCount > 0 ? ` · ${doneCount} fertig` : ''}
                  </span>
                </div>
                <div className="converter-queue-tools">
                  <label className="converter-quality" title={QUALITY_PRESETS[quality].hint}>
                    <span>Qualität</span>
                    <span className="converter-select-wrap">
                      <select
                        value={quality}
                        onChange={event => changeQuality(event.target.value as QualityPreset)}
                        disabled={busy}
                        aria-label="Qualitätsstufe"
                      >
                        {QUALITY_ORDER.map(id => (
                          <option key={id} value={id}>{QUALITY_PRESETS[id].label}</option>
                        ))}
                      </select>
                      <ChevronDown size={15} aria-hidden="true" />
                    </span>
                  </label>
                  <button
                    type="button"
                    className="converter-btn is-ghost"
                    onClick={() => void convertAll()}
                    disabled={!runtime || busy || convertibleCount === 0}
                  >
                    {bulkRunning
                      ? <><span className="converter-spinner is-small" aria-hidden="true" />Wird konvertiert …</>
                      : <><Zap size={15} aria-hidden="true" />Alle konvertieren{convertibleCount > 0 ? ` (${convertibleCount})` : ''}</>}
                  </button>
                  <button
                    type="button"
                    className="converter-btn is-ghost"
                    onClick={() => void downloadAll()}
                    disabled={doneCount === 0 || bulkRunning || downloadBusy}
                  >
                    {downloadBusy
                      ? <><span className="converter-spinner is-small" aria-hidden="true" />ZIP wird erstellt …</>
                      : <><Download size={15} aria-hidden="true" />Alle herunterladen</>}
                  </button>
                  <button
                    type="button"
                    className="converter-icon-btn"
                    onClick={clearAll}
                    disabled={bulkRunning}
                    aria-label="Liste leeren"
                    title="Liste leeren"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </header>

              <ul className="converter-list">
                {items.map(item => {
                  const groupedVideo = item.outputOptions.some(option => option.group === 'video');
                  const videoOptions = item.outputOptions.filter(option => option.group === 'video');
                  const audioOptions = item.outputOptions.filter(option => option.group === 'audio');
                  const metaType = item.category
                    ? `${CATEGORY_LABELS[item.category]} · ${item.format.toUpperCase()} → ${item.target.toUpperCase()}`
                    : 'Format nicht unterstützt';
                  return (
                    <li key={item.id} className={`converter-row is-${item.status}`}>
                      <div className="converter-row-main">
                        <span className="converter-file-icon" aria-hidden="true">{categoryIcon(item.category)}</span>
                        <div className="converter-row-info">
                          <strong title={item.file.name}>{item.file.name}</strong>
                          <span className="converter-row-meta">
                            {metaType} · {formatBytes(item.file.size)}{item.status === 'done' && item.result ? ` → ${formatBytes(item.result.size)}` : ''}
                          </span>
                        </div>
                        {item.category && item.status !== 'blocked' && (
                          <label className="converter-target">
                            <span className="converter-sr">Zielformat für {item.file.name}</span>
                            <span className="converter-select-wrap">
                              <select
                                value={item.target}
                                onChange={event => changeTarget(item.id, event.target.value)}
                                disabled={item.status === 'running' || bulkRunning}
                              >
                                {groupedVideo ? (
                                  <>
                                    <optgroup label="Video">
                                      {videoOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                                    </optgroup>
                                    <optgroup label="Nur Audio extrahieren">
                                      {audioOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                                    </optgroup>
                                  </>
                                ) : (
                                  item.outputOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)
                                )}
                              </select>
                              <ChevronDown size={15} aria-hidden="true" />
                            </span>
                          </label>
                        )}
                        <div className="converter-row-actions">
                          {(item.status === 'ready' || item.status === 'error') && (
                            <button
                              type="button"
                              className="converter-btn is-primary is-small"
                              onClick={() => void runItem(item.id)}
                              disabled={!runtime || busy}
                            >
                              {item.status === 'error'
                                ? <><RefreshCw size={14} aria-hidden="true" />Erneut</>
                                : <><Play size={14} aria-hidden="true" />Konvertieren</>}
                            </button>
                          )}
                          {item.status === 'running' && (
                            <span className="converter-row-progress-label">
                              <span className="converter-spinner is-small" aria-hidden="true" />{Math.round(item.progress)} %
                            </span>
                          )}
                          {item.status === 'done' && item.result && (
                            <button type="button" className="converter-btn is-primary is-small" onClick={() => downloadItem(item)}>
                              <Download size={14} aria-hidden="true" />Download
                            </button>
                          )}
                          <button
                            type="button"
                            className="converter-icon-btn is-small"
                            onClick={() => removeItem(item.id)}
                            aria-label={`${item.file.name} entfernen`}
                            title={item.status === 'running' ? 'Konvertierung abbrechen und entfernen' : 'Entfernen'}
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      {item.status === 'running' && (
                        <div
                          className="converter-progress"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(item.progress)}
                          aria-label={`Fortschritt ${item.file.name}`}
                        >
                          <span style={{ width: `${Math.max(2, Math.min(100, item.progress))}%` }} />
                        </div>
                      )}
                      {item.status === 'running' && item.progressLabel && (
                        <p className="converter-row-status">{item.progressLabel}</p>
                      )}
                      {item.status === 'error' && item.error && (
                        <p className="converter-row-error" role="alert"><AlertCircle size={14} aria-hidden="true" /><span>{item.error}</span></p>
                      )}
                      {item.status === 'blocked' && item.error && (
                        <p className="converter-row-error"><AlertCircle size={14} aria-hidden="true" /><span>{item.error}</span></p>
                      )}
                      {item.status === 'done' && item.result && (
                        <p className="converter-row-success"><Check size={14} aria-hidden="true" /><span>Fertig · {item.result.filename} · {formatBytes(item.result.size)}</span></p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

        </div>
      </div>
    </div>
  );
}
