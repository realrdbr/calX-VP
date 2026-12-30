import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  GraduationCap,
  Link2,
  Lock,
  LogOut,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Trash2,
  User,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { fetchCurrentSession, invalidateCurrentSessionCache } from '../lib/api';
import { NOTES_ENABLED } from '../lib/externalLinks';
import { useAccountShell, type ThemeMode } from '../components/AccountShell';
import CalleLogo from '../components/CalleLogo';
import LegalLinks from '../components/LegalLinks';
import './notes.css';

interface NoteSummary {
  id: string;
  title: string;
  owner: string;
  role: 'owner' | 'member';
  isOwner: boolean;
  memberCount: number;
  pendingInvites: number;
  createdAt: string;
  updatedAt: string;
}

interface CourseOption {
  id: string;
  name: string;
  teacher: string;
  type: string;
  memberCount: number;
}

interface NotesListResponse {
  notes: NoteSummary[];
  ownedCount: number;
  limit: number;
  courses: CourseOption[];
}

interface NoteMember {
  username: string;
  role: 'owner' | 'member' | 'guest';
  guestId?: string;
  addedAt: string;
}

interface PendingInvite {
  id: number;
  username: string;
  createdAt: string;
}

interface KickedUser {
  username: string;
  removedAt: string;
}

interface BlockedGuest {
  id: string;
  displayName: string;
  blockedAt: string | null;
}

interface NoteDetail {
  id: string;
  title: string;
  owner: string;
  isOwner: boolean;
  role: 'owner' | 'member' | 'guest';
  etherpadPadId: string;
  etherpadReadOnlyPadId?: string;
  editLocked: boolean;
  linkEnabled: boolean;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
  members: NoteMember[];
  pendingInvites: PendingInvite[];
  kickedUsers: KickedUser[];
  blockedGuests: BlockedGuest[];
  inviteToken?: string;
  invitePath?: string;
  guest?: { displayName: string };
}

function kickActionKey(member: NoteMember): string {
  return member.role === 'guest' ? `guest:${member.guestId || member.username}` : `user:${member.username}`;
}

interface PadSelectOption {
  value: string;
  label: string;
}

interface PadViewState {
  showLineNumbers: boolean;
  showAuthorColors: boolean;
  fadeInactiveAuthorColors: boolean;
  rtlIsTrue: boolean;
  showChat: boolean;
  alwaysShowChat: boolean;
  chatAndUsers: boolean;
  darkMode: boolean;
  padFontFamily: string;
  lang: string;
}

const DEFAULT_PAD_VIEW: PadViewState = {
  showLineNumbers: true,
  showAuthorColors: true,
  fadeInactiveAuthorColors: true,
  rtlIsTrue: false,
  showChat: false,
  alwaysShowChat: false,
  chatAndUsers: false,
  darkMode: false,
  padFontFamily: '',
  lang: 'de',
};

const DEFAULT_FONT_OPTIONS: PadSelectOption[] = [
  { value: '', label: 'Normal' },
  { value: 'Quicksand', label: 'Quicksand' },
  { value: 'Roboto', label: 'Roboto' },
  { value: 'Alegreya', label: 'Alegreya' },
  { value: 'PlayfairDisplay', label: 'PlayfairDisplay' },
  { value: 'Montserrat', label: 'Montserrat' },
  { value: 'OpenDyslexic', label: 'OpenDyslexic' },
  { value: 'RobotoMono', label: 'RobotoMono' },
];

const DEFAULT_LANGUAGE_OPTIONS: PadSelectOption[] = [
  { value: 'de', label: 'Deutsch' },
  { value: 'en', label: 'English' },
];

function parsePadSelectOptions(value: unknown): PadSelectOption[] | null {
  if (!Array.isArray(value)) return null;
  const options = value.filter((item): item is PadSelectOption => (
    Boolean(item) && typeof item === 'object'
    && typeof (item as PadSelectOption).value === 'string'
    && typeof (item as PadSelectOption).label === 'string'
  ));
  return options.length ? options : null;
}

function usePadViewSettings(frameRef: { current: HTMLIFrameElement | null }, initialDarkMode = false) {
  const [view, setView] = useState<PadViewState>(() => ({ ...DEFAULT_PAD_VIEW, darkMode: initialDarkMode }));
  const [selects, setSelects] = useState<{ fonts: PadSelectOption[]; languages: PadSelectOption[] }>({
    fonts: DEFAULT_FONT_OPTIONS,
    languages: DEFAULT_LANGUAGE_OPTIONS,
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string; state?: Record<string, unknown> } | null;
      if (!data || data.source !== 'calle-pad' || data.type !== 'view-state' || !data.state) return;
      const raw = data.state;
      setView(prev => ({
        showLineNumbers: raw.showLineNumbers !== false,
        showAuthorColors: raw.showAuthorColors !== false,
        fadeInactiveAuthorColors: raw.fadeInactiveAuthorColors !== false,
        rtlIsTrue: Boolean(raw.rtlIsTrue),
        showChat: raw.showChat !== false,
        alwaysShowChat: Boolean(raw.alwaysShowChat),
        chatAndUsers: Boolean(raw.chatAndUsers),
        darkMode: typeof raw.darkMode === 'boolean' ? raw.darkMode : prev.darkMode,
        padFontFamily: typeof raw.padFontFamily === 'string' ? raw.padFontFamily : '',
        lang: typeof raw.lang === 'string' && raw.lang ? raw.lang : 'de',
      }));
      const fonts = parsePadSelectOptions(raw.fonts);
      const languages = parsePadSelectOptions(raw.languages);
      if (fonts || languages) {
        setSelects(prev => ({
          fonts: fonts || prev.fonts,
          languages: languages || prev.languages,
        }));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const requestView = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      { source: 'calle-notes-parent', type: 'get-view' },
      window.location.origin,
    );
  }, [frameRef]);

  const setViewOption = useCallback((key: keyof PadViewState, value: boolean | string) => {
    if (key === 'darkMode') {
      const enabled = Boolean(value);
      try { window.localStorage.setItem('ep_darkMode', enabled ? 'true' : 'false'); } catch { /* nicht verfügbar */ }
      setView(prev => ({ ...prev, darkMode: enabled }));
      return;
    }
    setView(prev => {
      const next = { ...prev, [key]: value } as PadViewState;
      if (key === 'showChat' && !value) {
        next.showChat = false;
        next.alwaysShowChat = false;
        next.chatAndUsers = false;
      } else if ((key === 'alwaysShowChat' || key === 'chatAndUsers') && value) {
        next.showChat = true;
        if (key === 'chatAndUsers') next.alwaysShowChat = true;
      }
      return next;
    });
    frameRef.current?.contentWindow?.postMessage(
      { source: 'calle-notes-parent', type: 'set-view', key, value },
      window.location.origin,
    );
  }, [frameRef]);

  return {
    view,
    fontOptions: selects.fonts,
    languageOptions: selects.languages,
    setViewOption,
    requestView,
  };
}

interface NoteInvitation {
  id: number;
  noteId: string;
  title: string;
  from: string;
  createdAt: string;
}

interface NotesApiError extends Error {
  status?: number;
}

type BannerTone = 'success' | 'error' | 'info';

interface BannerState {
  tone: BannerTone;
  message: string;
}

async function notesApi<T>(path: string, options: { method?: string; body?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api/notes${path}`, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: options.body,
  });
  const payload = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) {
    const error = new Error(payload?.error || 'Die Anfrage konnte nicht abgeschlossen werden.') as NotesApiError;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function parseDate(value: string | undefined | null): Date | null {
  if (!value) return null;
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatNoteDate(value: string | undefined | null): string {
  const date = parseDate(value);
  if (!date) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (dayDiff === 0) return 'Heute';
  if (dayDiff === 1) return 'Gestern';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return date.getFullYear() === now.getFullYear() ? `${day}.${month}.` : `${day}.${month}.${date.getFullYear()}`;
}

function useResolvedTheme(themeMode: ThemeMode): 'light' | 'dark' {
  const [prefersDark, setPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return themeMode === 'dark' || (themeMode === 'system' && prefersDark) ? 'dark' : 'light';
}

function NotesBanner({ banner, onClose }: { banner: BannerState; onClose: () => void }) {
  return (
    <div className={`notes-banner is-${banner.tone}`} role={banner.tone === 'error' ? 'alert' : 'status'}>
      {banner.tone === 'success' ? <Check size={16} aria-hidden="true" />
        : banner.tone === 'error' ? <AlertCircle size={16} aria-hidden="true" />
          : <span className="notes-spinner is-small" aria-hidden="true" />}
      <span>{banner.message}</span>
      <button type="button" className="notes-banner-close" onClick={onClose} aria-label="Hinweis schließen">
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}

function InvitationToast({
  invitation,
  busy,
  onAccept,
  onDecline,
  onDismiss,
}: {
  invitation: NoteInvitation;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onDismiss: () => void;
}) {
  return (
    <aside className="notes-invite-toast" role="region" aria-live="polite" aria-label="Neue Einladung">
      <span className="notes-invite-icon" aria-hidden="true"><Bell size={18} /></span>
      <div className="notes-invite-body">
        <span className="notes-invite-eyebrow">Neue Einladung</span>
        <p><b>{invitation.from}</b> hat dich zur Notiz <b>„{invitation.title}“</b> eingeladen.</p>
        <div className="notes-invite-actions">
          <button type="button" className="notes-btn is-primary is-small" disabled={busy} onClick={onAccept}>
            {busy ? 'Öffnet …' : 'Annehmen'}
          </button>
          <button type="button" className="notes-btn is-ghost is-small" disabled={busy} onClick={onDecline}>
            Ablehnen
          </button>
        </div>
      </div>
      <button type="button" className="notes-icon-btn is-small notes-invite-close" onClick={onDismiss} aria-label="Einladung später bearbeiten" title="Später">
        <X size={16} aria-hidden="true" />
      </button>
    </aside>
  );
}

function useModalDismiss(onClose: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, onClose]);
}

function useNotesFullscreen<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [native, setNative] = useState(false);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const onChange = () => setNative(Boolean(ref.current && document.fullscreenElement === ref.current));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (!fallback) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFallback(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fallback]);

  const toggle = useCallback(async () => {
    const element = ref.current;
    if (!element) return;
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch { /* ignorieren */ }
      return;
    }
    if (fallback) {
      setFallback(false);
      return;
    }
    if (document.fullscreenEnabled && typeof element.requestFullscreen === 'function') {
      try {
        await element.requestFullscreen();
        return;
      } catch { /* CSS-Vollbild verwenden */ }
    }
    setFallback(true);
  }, [fallback]);

  return { ref, active: native || fallback, fallback, toggle };
}

function CreateNoteModal({
  onClose,
  onCreated,
  onUnauthorized,
}: {
  onClose: () => void;
  onCreated: (note: NoteDetail) => void;
  onUnauthorized: () => void;
}) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useModalDismiss(onClose, !busy);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      setError('Bitte gib einen Titel ein.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await notesApi<NoteDetail>('', { method: 'POST', body: JSON.stringify({ title: trimmed }) });
      onCreated(created);
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setError(apiError.message || 'Notiz konnte nicht erstellt werden.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="notes-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section className="notes-modal notes-small-modal" role="dialog" aria-modal="true" aria-labelledby="notes-create-title">
        <header className="notes-modal-head">
          <div>
            <span className="notes-modal-eyebrow">Neu</span>
            <h2 id="notes-create-title">Neue Notiz</h2>
          </div>
          <button type="button" className="notes-icon-btn" onClick={onClose} disabled={busy} aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="notes-modal-lead">Gib deiner Notiz einen Namen. Danach kannst du sie direkt teilen und gemeinsam in Echtzeit schreiben.</p>
        <form className="notes-create-form" onSubmit={handleSubmit}>
          <label className="notes-field">
            <span>Titel</span>
            <input
              autoFocus
              type="text"
              maxLength={80}
              value={title}
              onChange={event => setTitle(event.target.value)}
              placeholder="z. B. Projektplanung"
              disabled={busy}
            />
          </label>
          {error && <p className="notes-form-msg is-error" role="alert">{error}</p>}
          <footer className="notes-modal-foot">
            <button type="button" className="notes-btn is-ghost" onClick={onClose} disabled={busy}>Abbrechen</button>
            <button type="submit" className="notes-btn is-primary" disabled={busy || !title.trim()}>
              {busy ? 'Wird erstellt …' : 'Notiz erstellen'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

function ShareNoteModal({
  detail,
  courses,
  onClose,
  onReload,
  onUpdateDetail,
  onUnauthorized,
}: {
  detail: NoteDetail;
  courses: CourseOption[];
  onClose: () => void;
  onReload: () => Promise<void>;
  onUpdateDetail: (patch: Partial<NoteDetail>) => void;
  onUnauthorized: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [linkMessage, setLinkMessage] = useState<BannerState | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [regenerateBusy, setRegenerateBusy] = useState(false);
  const [usernameInput, setUsernameInput] = useState('');
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [usernameMessage, setUsernameMessage] = useState<BannerState | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [courseBusy, setCourseBusy] = useState(false);
  const [courseMessage, setCourseMessage] = useState<BannerState | null>(null);
  const [memberBusy, setMemberBusy] = useState<string | null>(null);
  const [membersError, setMembersError] = useState('');
  const [pendingBusy, setPendingBusy] = useState<string | null>(null);
  const [pendingError, setPendingError] = useState('');
  const linkInputRef = useRef<HTMLInputElement | null>(null);

  const anyBusy = regenerateBusy || usernameBusy || courseBusy || memberBusy !== null || pendingBusy !== null;
  useModalDismiss(onClose, !anyBusy);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (selectedCourseId || !courses.length) return;
    const preferred = courses.find(course => course.memberCount > 0) || courses[0];
    setSelectedCourseId(preferred.id);
  }, [courses, selectedCourseId]);

  const inviteLink = useMemo(() => {
    const path = detail.invitePath || (detail.inviteToken ? `/notes?join=${encodeURIComponent(detail.inviteToken)}` : '');
    if (!path) return '';
    return `${window.location.origin}${path}`;
  }, [detail.invitePath, detail.inviteToken]);

  const handleCopy = async () => {
    if (!inviteLink) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteLink);
      } else {
        linkInputRef.current?.select();
        document.execCommand('copy');
      }
      setCopied(true);
    } catch {
      linkInputRef.current?.select();
      try {
        document.execCommand('copy');
        setCopied(true);
      } catch {
        setLinkMessage({ tone: 'error', message: 'Link konnte nicht kopiert werden. Markiere ihn und kopiere ihn manuell.' });
      }
    }
  };

  const handleRegenerate = async () => {
    if (regenerateBusy) return;
    setRegenerateBusy(true);
    setLinkMessage(null);
    try {
      const result = await notesApi<{ inviteToken: string; invitePath: string }>(`/${detail.id}/invite-link/regenerate`, { method: 'POST' });
      onUpdateDetail({ inviteToken: result.inviteToken, invitePath: result.invitePath });
      setConfirmRegenerate(false);
      setCopied(false);
      setLinkMessage({ tone: 'success', message: 'Neuer Link erstellt. Der alte Link ist nicht mehr gültig.' });
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setLinkMessage({ tone: 'error', message: apiError.message || 'Link konnte nicht erneuert werden.' });
    } finally {
      setRegenerateBusy(false);
    }
  };

  const handleUsernameInvite = async (event: FormEvent) => {
    event.preventDefault();
    const username = usernameInput.trim().toLowerCase();
    if (!username || usernameBusy) return;
    setUsernameBusy(true);
    setUsernameMessage(null);
    try {
      const result = await notesApi<{ message?: string }>(`/${detail.id}/invite`, {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      setUsernameInput('');
      setUsernameMessage({ tone: 'success', message: result.message || `Einladung an ${username} gesendet.` });
      await onReload();
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setUsernameMessage({ tone: 'error', message: apiError.message || 'Einladung konnte nicht gesendet werden.' });
    } finally {
      setUsernameBusy(false);
    }
  };

  const handleCourseInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedCourseId || courseBusy) return;
    setCourseBusy(true);
    setCourseMessage(null);
    try {
      const result = await notesApi<{ message?: string }>(`/${detail.id}/invite`, {
        method: 'POST',
        body: JSON.stringify({ courseId: selectedCourseId }),
      });
      setCourseMessage({ tone: 'success', message: result.message || 'Einladungen versendet.' });
      await onReload();
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setCourseMessage({ tone: 'error', message: apiError.message || 'Kurs-Einladung konnte nicht gesendet werden.' });
    } finally {
      setCourseBusy(false);
    }
  };

  const handleRemoveMember = async (member: NoteMember) => {
    const key = kickActionKey(member);
    if (memberBusy) return;
    setMemberBusy(key);
    setMembersError('');
    try {
      if (member.role === 'guest') {
        if (!member.guestId) return;
        await notesApi(`/${detail.id}/guests/${encodeURIComponent(member.guestId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ blocked: true }),
        });
      } else {
        await notesApi(`/${detail.id}/members/${encodeURIComponent(member.username)}`, { method: 'DELETE' });
      }
      await onReload();
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setMembersError(apiError.message || 'Person konnte nicht entfernt werden.');
    } finally {
      setMemberBusy(null);
    }
  };

  const handleRetractInvite = async (username: string) => {
    if (pendingBusy) return;
    setPendingBusy(username);
    setPendingError('');
    try {
      await notesApi(`/${detail.id}/invites/${encodeURIComponent(username)}`, { method: 'DELETE' });
      await onReload();
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setPendingError(apiError.message || 'Einladung konnte nicht zurückgezogen werden.');
    } finally {
      setPendingBusy(null);
    }
  };

  const closeModal = () => {
    if (!anyBusy) onClose();
  };

  return (
    <div
      className="notes-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) closeModal();
      }}
    >
      <section className="notes-modal notes-share-modal" role="dialog" aria-modal="true" aria-labelledby="notes-share-title">
        <header className="notes-modal-head">
          <div>
            <span className="notes-modal-eyebrow">Teilen</span>
            <h2 id="notes-share-title">Notiz teilen</h2>
          </div>
          <button type="button" className="notes-icon-btn" onClick={closeModal} disabled={anyBusy} aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="notes-modal-lead">Lade Personen ein, gemeinsam an „<b>{detail.title}</b>“ zu schreiben.</p>

        <div className="notes-share-body">
          <section className="notes-share-section">
            <h3><Link2 size={15} aria-hidden="true" />Einladungslink</h3>
            <div className="notes-link-row">
              <div className="notes-link-field">
                <Link2 size={14} aria-hidden="true" />
                <input
                  ref={linkInputRef}
                  type="text"
                  readOnly
                  value={inviteLink}
                  onFocus={event => event.currentTarget.select()}
                  aria-label="Einladungslink"
                />
              </div>
              <button type="button" className="notes-btn is-primary" onClick={() => void handleCopy()} disabled={!detail.linkEnabled}>
                {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                {copied ? 'Kopiert' : 'Kopieren'}
              </button>
            </div>
            {linkMessage && (
              <p className={`notes-form-msg is-${linkMessage.tone}`} role={linkMessage.tone === 'error' ? 'alert' : undefined}>
                {linkMessage.message}
              </p>
            )}
            <div className="notes-link-footer">
              <span>{detail.linkEnabled ? 'Jede Person mit diesem Link kann beitreten.' : 'Der Beitritt per Link ist derzeit deaktiviert.'}</span>
              {confirmRegenerate ? (
                <span className="notes-regen-confirm">
                  <span>Alter Link wird ungültig.</span>
                  <button type="button" className="notes-text-btn is-danger" disabled={regenerateBusy} onClick={() => void handleRegenerate()}>
                    {regenerateBusy ? 'Erneuert …' : 'Erneuern'}
                  </button>
                  <button type="button" className="notes-text-btn" disabled={regenerateBusy} onClick={() => setConfirmRegenerate(false)}>
                    Abbrechen
                  </button>
                </span>
              ) : (
                <button type="button" className="notes-text-btn" onClick={() => { setConfirmRegenerate(true); setLinkMessage(null); }}>
                  <RefreshCw size={13} aria-hidden="true" />Link erneuern
                </button>
              )}
            </div>
          </section>

          <section className="notes-share-section">
            <h3><UserPlus size={15} aria-hidden="true" />Per Benutzername einladen</h3>
            <form className="notes-inline-form" onSubmit={handleUsernameInvite}>
              <input
                type="text"
                value={usernameInput}
                onChange={event => setUsernameInput(event.target.value)}
                placeholder="Benutzername"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label="Benutzername"
                disabled={usernameBusy}
              />
              <button type="submit" className="notes-btn is-primary" disabled={usernameBusy || !usernameInput.trim()}>
                {usernameBusy ? 'Sendet …' : 'Einladen'}
              </button>
            </form>
            {usernameMessage && (
              <p className={`notes-form-msg is-${usernameMessage.tone}`} role={usernameMessage.tone === 'error' ? 'alert' : undefined}>
                {usernameMessage.message}
              </p>
            )}
          </section>

          <section className="notes-share-section">
            <h3><GraduationCap size={15} aria-hidden="true" />Aus deinem Kurs einladen</h3>
            {courses.length === 0 ? (
              <p className="notes-muted-line">Du bist noch keinem Kurs zugeordnet.</p>
            ) : (
              <>
                <form className="notes-inline-form" onSubmit={handleCourseInvite}>
                  <select
                    value={selectedCourseId}
                    onChange={event => setSelectedCourseId(event.target.value)}
                    aria-label="Kurs auswählen"
                    disabled={courseBusy}
                  >
                    {courses.map(course => (
                      <option key={course.id} value={course.id}>
                        {course.name}{course.teacher ? ` · ${course.teacher}` : ''} ({course.memberCount} {course.memberCount === 1 ? 'Person' : 'Personen'})
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="notes-btn is-primary" disabled={courseBusy || !selectedCourseId}>
                    {courseBusy ? 'Sendet …' : 'Alle einladen'}
                  </button>
                </form>
                <p className="notes-muted-line">Lädt alle Mitglieder deines Kurses ein, die Notizen nutzen können.</p>
              </>
            )}
            {courseMessage && (
              <p className={`notes-form-msg is-${courseMessage.tone}`} role={courseMessage.tone === 'error' ? 'alert' : undefined}>
                {courseMessage.message}
              </p>
            )}
          </section>

          <section className="notes-share-section">
            <h3><Users size={15} aria-hidden="true" />Mitglieder <span className="notes-count-badge">{detail.members.length}</span></h3>
            {membersError && <p className="notes-form-msg is-error" role="alert">{membersError}</p>}
            <ul className="notes-member-list">
              {detail.members.map(member => {
                const key = kickActionKey(member);
                return (
                  <li key={`${member.role}:${member.guestId || member.username}`}>
                    <span className="notes-avatar" aria-hidden="true">{member.username.slice(0, 1).toUpperCase()}</span>
                    <span className="notes-member-name">
                      <b>{member.username}</b>
                      {member.role === 'owner' && <small>Ersteller:in</small>}
                      {member.role === 'guest' && <small>Gast</small>}
                    </span>
                    {member.role !== 'owner' && (
                      <button
                        type="button"
                        className="notes-icon-btn is-small is-danger"
                        onClick={() => void handleRemoveMember(member)}
                        disabled={memberBusy === key}
                        aria-label={`${member.username} entfernen`}
                        title="Aus Notiz entfernen"
                      >
                        {memberBusy === key ? <span className="notes-spinner is-small" aria-hidden="true" /> : <UserMinus size={15} aria-hidden="true" />}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {detail.pendingInvites.length > 0 && (
            <section className="notes-share-section">
              <h3><Clock size={15} aria-hidden="true" />Offene Einladungen <span className="notes-count-badge">{detail.pendingInvites.length}</span></h3>
              {pendingError && <p className="notes-form-msg is-error" role="alert">{pendingError}</p>}
              <ul className="notes-member-list notes-pending-list">
                {detail.pendingInvites.map(invite => (
                  <li key={invite.id}>
                    <span className="notes-avatar is-pending" aria-hidden="true"><Clock size={14} /></span>
                    <span className="notes-member-name">
                      <b>{invite.username}</b>
                      <small>Wartet auf Antwort</small>
                    </span>
                    <button
                      type="button"
                      className="notes-text-btn is-danger"
                      onClick={() => void handleRetractInvite(invite.username)}
                      disabled={pendingBusy === invite.username}
                    >
                      {pendingBusy === invite.username ? '…' : 'Zurückziehen'}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <footer className="notes-modal-foot">
          <button type="button" className="notes-btn is-ghost" onClick={closeModal} disabled={anyBusy}>Schließen</button>
        </footer>
      </section>
    </div>
  );
}

function PadViewSettingsCard({
  view,
  fontOptions,
  languageOptions,
  onChange,
}: {
  view: PadViewState;
  fontOptions: PadSelectOption[];
  languageOptions: PadSelectOption[];
  onChange: (key: keyof PadViewState, value: boolean | string) => void;
}) {
  const rows: Array<{ key: keyof PadViewState; label: string; hint: string; active: boolean; nextValue: boolean; disabled?: boolean }> = [
    { key: 'showChat', label: 'Chat deaktivieren', hint: 'Blendet den Chat im Pad aus.', active: !view.showChat, nextValue: !view.showChat },
    { key: 'alwaysShowChat', label: 'Chat immer anzeigen', hint: 'Hält den Chat dauerhaft geöffnet.', active: view.alwaysShowChat, nextValue: !view.alwaysShowChat, disabled: !view.showChat },
    { key: 'chatAndUsers', label: 'Chat und Benutzer anzeigen', hint: 'Zeigt Chat und Nutzerliste gemeinsam an.', active: view.chatAndUsers, nextValue: !view.chatAndUsers, disabled: !view.showChat },
    { key: 'showAuthorColors', label: 'Autorenfarben', hint: 'Hebt Beiträge verschiedener Personen farbig hervor.', active: view.showAuthorColors, nextValue: !view.showAuthorColors },
    { key: 'fadeInactiveAuthorColors', label: 'Inaktive Farben ausblenden', hint: 'Blendet Farben von Personen aus, die gerade nicht schreiben.', active: view.fadeInactiveAuthorColors, nextValue: !view.fadeInactiveAuthorColors },
    { key: 'showLineNumbers', label: 'Zeilennummern', hint: 'Nummeriert die Zeilen am linken Rand.', active: view.showLineNumbers, nextValue: !view.showLineNumbers },
    { key: 'rtlIsTrue', label: 'Rechts nach links', hint: 'Stellt den Text in rechtsläufiger Richtung dar.', active: view.rtlIsTrue, nextValue: !view.rtlIsTrue },
    { key: 'darkMode', label: 'Dunkler Modus', hint: 'Zeigt die Notiz in dunkler Darstellung.', active: view.darkMode, nextValue: !view.darkMode },
  ];
  return (
    <section className="notes-admin-card">
      <h3 className="notes-admin-card-title"><SlidersHorizontal size={15} aria-hidden="true" />Darstellung</h3>
      <div className="notes-switch-list">
        {rows.map(row => (
          <button
            key={row.key}
            type="button"
            className={`notes-switch-row${row.active ? ' is-on' : ''}`}
            aria-pressed={row.active}
            disabled={row.disabled}
            onClick={() => onChange(row.key, row.nextValue)}
          >
            <span>
              <strong>{row.label}</strong>
              <small>{row.hint}</small>
            </span>
            <i aria-hidden="true"><b /></i>
          </button>
        ))}
      </div>
      <div className="notes-select-list">
        <div className="notes-select-row">
          <span>
            <strong>Schriftart</strong>
            <small>Legt die Schrift im Notiztext fest.</small>
          </span>
          <select value={view.padFontFamily} onChange={event => onChange('padFontFamily', event.target.value)} aria-label="Schriftart">
            {fontOptions.map(option => <option key={option.value || 'normal'} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="notes-select-row">
          <span>
            <strong>Sprache</strong>
            <small>Stellt die Sprache der Pad-Oberfläche ein.</small>
          </span>
          <select value={view.lang} onChange={event => onChange('lang', event.target.value)} aria-label="Sprache">
            {languageOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </div>
    </section>
  );
}

function ViewSettingsModal({
  title,
  view,
  fontOptions,
  languageOptions,
  onChange,
  onRequest,
  onClose,
}: {
  title: string;
  view: PadViewState;
  fontOptions: PadSelectOption[];
  languageOptions: PadSelectOption[];
  onChange: (key: keyof PadViewState, value: boolean | string) => void;
  onRequest: () => void;
  onClose: () => void;
}) {
  useModalDismiss(onClose, true);
  useEffect(() => { onRequest(); }, [onRequest]);
  return (
    <div
      className="notes-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="notes-modal notes-admin-modal" role="dialog" aria-modal="true" aria-labelledby="notes-view-title">
        <header className="notes-modal-head">
          <div>
            <span className="notes-modal-eyebrow">Notiz</span>
            <h2 id="notes-view-title">Einstellungen</h2>
          </div>
          <button type="button" className="notes-icon-btn" onClick={onClose} aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="notes-admin-body">
          <p className="notes-modal-lead">Passe die Anzeige für „<b>{title}</b>“ an.</p>
          <PadViewSettingsCard view={view} fontOptions={fontOptions} languageOptions={languageOptions} onChange={onChange} />
        </div>
        <footer className="notes-modal-foot">
          <button type="button" className="notes-btn is-ghost" onClick={onClose}>Schließen</button>
        </footer>
      </section>
    </div>
  );
}

function ManageNoteModal({
  detail,
  padView,
  fontOptions,
  languageOptions,
  onPadViewChange,
  onRequestPadView,
  onClose,
  onReload,
  onUnauthorized,
}: {
  detail: NoteDetail;
  padView: PadViewState;
  fontOptions: PadSelectOption[];
  languageOptions: PadSelectOption[];
  onPadViewChange: (key: keyof PadViewState, value: boolean | string) => void;
  onRequestPadView: () => void;
  onClose: () => void;
  onReload: () => Promise<void>;
  onUnauthorized: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const closeModal = () => {
    if (!busyKey) onClose();
  };
  useModalDismiss(closeModal, busyKey === null);
  useEffect(() => { onRequestPadView(); }, [onRequestPadView]);

  const runAction = async (key: string, action: () => Promise<unknown>) => {
    if (busyKey) return;
    setBusyKey(key);
    setError('');
    try {
      await action();
      await onReload();
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        onUnauthorized();
        return;
      }
      setError(apiError.message || 'Änderung konnte nicht gespeichert werden.');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleSetting = (key: 'editLocked' | 'linkEnabled', value: boolean) => {
    void runAction(key, () => notesApi(`/${detail.id}/settings`, {
      method: 'PATCH',
      body: JSON.stringify({ [key]: value }),
    }));
  };

  const removedCount = detail.kickedUsers.length + detail.blockedGuests.length;

  return (
    <div
      className="notes-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) closeModal();
      }}
    >
      <section className="notes-modal notes-admin-modal" role="dialog" aria-modal="true" aria-labelledby="notes-admin-title">
        <header className="notes-modal-head">
          <div>
            <span className="notes-modal-eyebrow">Notiz</span>
            <h2 id="notes-admin-title">Einstellungen</h2>
          </div>
          <button type="button" className="notes-icon-btn" onClick={closeModal} disabled={busyKey !== null} aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="notes-admin-body">
          <p className="notes-modal-lead">Lege fest, wer „<b>{detail.title}</b>“ bearbeiten darf, und passe deine Anzeige an.</p>
          {error && <p className="notes-form-msg is-error" role="alert">{error}</p>}

          <section className="notes-admin-card">
            <h3 className="notes-admin-card-title"><Settings size={15} aria-hidden="true" />Zugriff</h3>
            <div className="notes-switch-list">
              <button
                type="button"
                className={`notes-switch-row${detail.editLocked ? ' is-on' : ''}`}
                aria-pressed={detail.editLocked}
                disabled={busyKey !== null}
                onClick={() => toggleSetting('editLocked', !detail.editLocked)}
              >
                <span>
                  <strong>Bearbeiten sperren</strong>
                  <small>Nur du kannst schreiben. Alle anderen können die Notiz nur lesen.</small>
                </span>
                <i aria-hidden="true"><b /></i>
              </button>
              <button
                type="button"
                className={`notes-switch-row${detail.linkEnabled ? ' is-on' : ''}`}
                aria-pressed={detail.linkEnabled}
                disabled={busyKey !== null}
                onClick={() => toggleSetting('linkEnabled', !detail.linkEnabled)}
              >
                <span>
                  <strong>Beitritt per Link</strong>
                  <small>Wenn aus, führt der Einladungslink zu keiner Notiz mehr.</small>
                </span>
                <i aria-hidden="true"><b /></i>
              </button>
            </div>
          </section>

          <PadViewSettingsCard view={padView} fontOptions={fontOptions} languageOptions={languageOptions} onChange={onPadViewChange} />

          <section className="notes-admin-card">
            <h3 className="notes-admin-card-title">
              <Users size={15} aria-hidden="true" />Mitglieder
              <span className="notes-count-badge">{detail.members.length}</span>
            </h3>
            <ul className="notes-member-list">
              {detail.members.map(member => {
                const key = kickActionKey(member);
                const busy = busyKey === key;
                const canRemove = member.role !== 'owner' && (member.role !== 'guest' || Boolean(member.guestId));
                return (
                  <li key={`${member.role}:${member.guestId || member.username}`}>
                    <span className="notes-avatar" aria-hidden="true">{member.username.slice(0, 1).toUpperCase()}</span>
                    <span className="notes-member-name">
                      <b>{member.username}</b>
                      {member.role === 'owner' && <small>Ersteller:in</small>}
                      {member.role === 'guest' && <small>Gast</small>}
                    </span>
                    {canRemove && (
                      <button
                        type="button"
                        className="notes-btn is-ghost is-small notes-kick-btn"
                        disabled={busyKey !== null}
                        onClick={() => {
                          if (member.role === 'guest') {
                            if (!member.guestId) return;
                            void runAction(key, () => notesApi(`/${detail.id}/guests/${encodeURIComponent(member.guestId!)}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ blocked: true }),
                            }));
                          } else {
                            void runAction(key, () => notesApi(`/${detail.id}/members/${encodeURIComponent(member.username)}`, { method: 'DELETE' }));
                          }
                        }}
                        aria-label={`${member.username} entfernen`}
                      >
                        {busy ? <span className="notes-spinner is-small" aria-hidden="true" /> : <UserX size={14} aria-hidden="true" />}
                        <span>Entfernen</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {removedCount > 0 && (
            <section className="notes-admin-card">
              <h3 className="notes-admin-card-title">
                <UserX size={15} aria-hidden="true" />Entfernte Personen
                <span className="notes-count-badge">{removedCount}</span>
              </h3>
              <ul className="notes-member-list">
                {detail.kickedUsers.map(user => {
                  const key = `allow:user:${user.username}`;
                  return (
                    <li key={`kicked:${user.username}`}>
                      <span className="notes-avatar is-pending" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
                      <span className="notes-member-name">
                        <b>{user.username}</b>
                        <small>Mitglied</small>
                      </span>
                      <button
                        type="button"
                        className="notes-text-btn notes-allow-btn"
                        disabled={busyKey !== null}
                        onClick={() => void runAction(key, () => notesApi(`/${detail.id}/kicked/${encodeURIComponent(user.username)}`, { method: 'DELETE' }))}
                      >
                        {busyKey === key ? '…' : <><UserCheck size={14} aria-hidden="true" />Wieder zulassen</>}
                      </button>
                    </li>
                  );
                })}
                {detail.blockedGuests.map(guest => {
                  const key = `allow:guest:${guest.id}`;
                  return (
                    <li key={`blocked-guest:${guest.id}`}>
                      <span className="notes-avatar is-pending" aria-hidden="true"><UserX size={14} aria-hidden="true" /></span>
                      <span className="notes-member-name">
                        <b>{guest.displayName}</b>
                        <small>Gast</small>
                      </span>
                      <button
                        type="button"
                        className="notes-text-btn notes-allow-btn"
                        disabled={busyKey !== null}
                        onClick={() => void runAction(key, () => notesApi(`/${detail.id}/guests/${encodeURIComponent(guest.id)}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ blocked: false }),
                        }))}
                      >
                        {busyKey === key ? '…' : <><UserCheck size={14} aria-hidden="true" />Wieder zulassen</>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
        <footer className="notes-modal-foot">
          <button type="button" className="notes-btn is-ghost" onClick={closeModal} disabled={busyKey !== null}>Schließen</button>
        </footer>
      </section>
    </div>
  );
}

function ConfirmRemoveModal({
  isOwner,
  title,
  busy,
  onClose,
  onConfirm,
}: {
  isOwner: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  useModalDismiss(onClose, !busy);
  return (
    <div
      className="notes-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section className="notes-modal notes-small-modal" role="alertdialog" aria-modal="true" aria-labelledby="notes-confirm-title">
        <header className="notes-modal-head">
          <div>
            <span className="notes-modal-eyebrow">{isOwner ? 'Löschen' : 'Verlassen'}</span>
            <h2 id="notes-confirm-title">{isOwner ? 'Notiz löschen?' : 'Notiz verlassen?'}</h2>
          </div>
          <button type="button" className="notes-icon-btn" onClick={onClose} disabled={busy} aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="notes-modal-lead">
          {isOwner
            ? <>Die Notiz „<b>{title}</b>“ und ihr gesamter Inhalt werden für alle Mitglieder gelöscht. Das lässt sich nicht rückgängig machen.</>
            : <>Du verlierst den Zugriff auf „<b>{title}</b>“. Die Person, die die Notiz erstellt hat, behält sie.</>}
        </p>
        <footer className="notes-modal-foot">
          <button type="button" className="notes-btn is-ghost" onClick={onClose} disabled={busy}>Abbrechen</button>
          <button type="button" className="notes-btn is-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Bitte warten …' : isOwner ? 'Endgültig löschen' : 'Notiz verlassen'}
          </button>
        </footer>
      </section>
    </div>
  );
}

export function NotesEntry() {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!NOTES_ENABLED) return;
    let active = true;
    void (async () => {
      const query = location.search || '';
      let actor: { actor?: string; username?: string } | null = null;
      try {
        const response = await fetch('/api/notes/session', { credentials: 'same-origin', cache: 'no-store' });
        if (response.ok) actor = await response.json() as { actor?: string; username?: string };
      } catch { /* ohne Sitzung weitermachen */ }
      if (!active) return;
      if (actor && actor.actor !== 'guest' && actor.username) {
        navigate(`/${encodeURIComponent(actor.username)}/notes${query}`, { replace: true });
        return;
      }
      const token = new URLSearchParams(query).get('join') || '';
      if (/^[A-Za-z0-9_-]{16,96}$/.test(token)) {
        navigate(`/notes/join/${encodeURIComponent(token)}`, { replace: true });
        return;
      }
      navigate(`/login?next=${encodeURIComponent(`/notes${query}`)}`, { replace: true });
    })();
    return () => { active = false; };
  }, [location.search, navigate]);

  if (!NOTES_ENABLED) {
    return (
      <div className="notes-entry-loading">
        <div className="calle-loading is-page" role="status">Notizen sind nicht verfügbar.</div>
      </div>
    );
  }
  return (
    <div className="notes-entry-loading">
      <div className="calle-loading is-page" role="status">Notizen werden geladen …</div>
    </div>
  );
}

export default function NotesPage() {
  const { username = '' } = useParams<{ username: string }>();
  const encodedUsername = encodeURIComponent(username);
  const account = useAccountShell();
  const theme = useResolvedTheme(account.themeMode);
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ noteId?: string }>();
  const noteId = params.noteId || '';
  const calendarUrl = `/${encodedUsername}/calendar`;
  const fullscreen = useNotesFullscreen<HTMLDivElement>();

  const [authState, setAuthState] = useState<'checking' | 'ready' | 'denied'>('checking');
  const [accessError, setAccessError] = useState('');
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [ownedCount, setOwnedCount] = useState(0);
  const [limit, setLimit] = useState(5);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [loadedFor, setLoadedFor] = useState('');
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [titleSaving, setTitleSaving] = useState(false);
  const [titleSavedAt, setTitleSavedAt] = useState(0);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [invitations, setInvitations] = useState<NoteInvitation[]>([]);
  const [dismissedInvites, setDismissedInvites] = useState<Set<number>>(() => new Set());
  const [inviteBusyId, setInviteBusyId] = useState<number | null>(null);
  const handledInvitesRef = useRef<Set<number>>(new Set());
  const joinTokenRef = useRef<string>('');
  const padFrameRef = useRef<HTMLIFrameElement | null>(null);
  const padView = usePadViewSettings(padFrameRef, theme === 'dark');
  const skipTitleSaveRef = useRef(false);

  const redirectToLogin = useCallback(() => {
    invalidateCurrentSessionCache();
    const next = `/notes${window.location.search}`;
    navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
  }, [navigate]);

  useEffect(() => {
    let active = true;
    setAuthState('checking');
    setAccessError('');
    void (async () => {
      let session: { actor?: string; username?: string; vpOnly?: boolean; status?: string } | null = null;
      try {
        const response = await fetch('/api/notes/session', { credentials: 'same-origin', cache: 'no-store' });
        if (response.ok) session = await response.json() as { actor?: string; username?: string; vpOnly?: boolean; status?: string };
      } catch { session = null; }
      if (!active) return;
      if (!session || session.actor === 'guest' || !session.username) {
        const joinToken = new URLSearchParams(location.search || '').get('join') || '';
        if (/^[A-Za-z0-9_-]{16,96}$/.test(joinToken)) {
          navigate(`/notes/join/${encodeURIComponent(joinToken)}`, { replace: true });
          return;
        }
        const next = `/notes${location.search || ''}`;
        navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
        return;
      }
      const sessionUsername = String(session.username);
      if (sessionUsername.toLowerCase() !== username.toLowerCase()) {
        navigate(`/${encodeURIComponent(sessionUsername)}/notes${location.search || ''}`, { replace: true });
        return;
      }
      if (session.status === 'BLOCKED') {
        invalidateCurrentSessionCache();
        navigate('/login', { replace: true });
        return;
      }
      if (session.status === 'READ_ONLY') {
        setAccessError('Dein Konto hat nur Leserechte. Geteilte Notizen sind daher nicht verfügbar.');
        setAuthState('denied');
        return;
      }
      if (session.actor !== 'vp' && !session.vpOnly) {
        const fullSession = await fetchCurrentSession().catch(() => null) as {
          user?: {
            username?: string;
            infoAcknowledged?: boolean;
            hasPin?: boolean;
            courses?: unknown;
            preferences?: { forcePinChange?: boolean };
          };
        } | null;
        if (!active) return;
        const sessionUser = fullSession?.user;
        if (sessionUser) {
          const needsOnboarding = !sessionUser.infoAcknowledged
            || !sessionUser.hasPin
            || !!sessionUser.preferences?.forcePinChange
            || !Array.isArray(sessionUser.courses)
            || sessionUser.courses.length === 0;
          if (needsOnboarding) {
            navigate(calendarUrl, { replace: true });
            return;
          }
        }
      }
      setAuthState('ready');
    })();
    return () => { active = false; };
  }, [calendarUrl, location.search, navigate, username]);

  const loadList = useCallback(async (options: { silent?: boolean } = {}) => {
    if (!options.silent) {
      setListLoading(true);
      setListError('');
    }
    try {
      const data = await notesApi<NotesListResponse>('');
      setNotes(data.notes);
      setOwnedCount(data.ownedCount);
      setLimit(data.limit);
      setCourses(data.courses);
      setListError('');
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        redirectToLogin();
        return;
      }
      if (apiError.status === 403) {
        setAccessError(apiError.message || 'Kein Zugriff auf Notizen.');
        setAuthState('denied');
        return;
      }
      if (options.silent) setBanner({ tone: 'error', message: apiError.message || 'Notizen konnten nicht aktualisiert werden.' });
      else setListError(apiError.message || 'Notizen konnten nicht geladen werden.');
    } finally {
      if (!options.silent) setListLoading(false);
    }
  }, [redirectToLogin]);

  useEffect(() => {
    if (authState !== 'ready' || loadedFor === username) return;
    setLoadedFor(username);
    void loadList();
  }, [authState, loadList, loadedFor, username]);

  useEffect(() => {
    if (authState !== 'ready') return;
    setShareOpen(false);
    setManageOpen(false);
    setViewOpen(false);
    setRemoveConfirmOpen(false);
    setCreateOpen(false);
    setTitleSavedAt(0);
    setDetailLoading(Boolean(noteId));
    setDetailError('');
    if (!noteId) {
      setDetail(null);
      return;
    }
    skipTitleSaveRef.current = false;
    let active = true;
    setDetail(null);
    void (async () => {
      try {
        const data = await notesApi<NoteDetail>(`/${noteId}`);
        if (!active) return;
        setDetail(data);
        setTitleDraft(data.title);
        setDetailLoading(false);
      } catch (reason) {
        if (!active) return;
        const apiError = reason as NotesApiError;
        setDetailLoading(false);
        if (apiError.status === 401) {
          redirectToLogin();
          return;
        }
        if (apiError.status === 403) {
          setAccessError(apiError.message || 'Kein Zugriff auf Notizen.');
          setAuthState('denied');
          return;
        }
        setDetail(null);
        setDetailError(apiError.message || 'Notiz konnte nicht geöffnet werden.');
      }
    })();
    return () => { active = false; };
  }, [authState, noteId, redirectToLogin]);

  useEffect(() => {
    if (authState !== 'ready') return;
    const params = new URLSearchParams(location.search);
    const token = params.get('join');
    if (!token) return;
    const joinKey = `${username.toLowerCase()}:${token}`;
    if (joinTokenRef.current === joinKey) return;
    joinTokenRef.current = joinKey;
    let active = true;
    void (async () => {
      try {
        const result = await notesApi<{ noteId: string; title: string; joined: boolean }>('/join', {
          method: 'POST',
          body: JSON.stringify({ token }),
        });
        if (!active) return;
        navigate(`/${encodedUsername}/notes/${result.noteId}`, { replace: true });
        void loadList({ silent: true });
      } catch (reason) {
        if (!active) return;
        const apiError = reason as NotesApiError;
        if (apiError.status === 401) {
          redirectToLogin();
          return;
        }
        setBanner({ tone: 'error', message: apiError.message || 'Einladungslink konnte nicht geöffnet werden.' });
        navigate(`/${encodedUsername}/notes${noteId ? `/${noteId}` : ''}`, { replace: true });
        void loadList({ silent: true });
      }
    })();
    return () => { active = false; };
  }, [authState, encodedUsername, loadList, location.search, navigate, noteId, redirectToLogin, username]);

  const canPollDetail = Boolean(detail && !detail.isOwner && noteId);
  useEffect(() => {
    if (authState !== 'ready' || !canPollDetail || !noteId) return;
    let active = true;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const data = await notesApi<NoteDetail>(`/${noteId}`);
        if (active) setDetail(prev => (prev && prev.id === noteId ? data : prev));
      } catch (reason) {
        if (!active) return;
        const apiError = reason as NotesApiError;
        if (apiError.status === 401) {
          redirectToLogin();
          return;
        }
        if (apiError.status === 403 || apiError.status === 404) {
          setDetail(null);
          setDetailError(apiError.message || 'Du hast keinen Zugriff mehr auf diese Notiz.');
        }
      }
    };
    const timer = window.setInterval(() => void refresh(), 15_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authState, canPollDetail, noteId, redirectToLogin]);

  useEffect(() => {
    if (!banner || banner.tone === 'error') return;
    const timer = window.setTimeout(() => setBanner(null), 5000);
    return () => window.clearTimeout(timer);
  }, [banner]);

  useEffect(() => {
    if (!titleSavedAt) return;
    const timer = window.setTimeout(() => setTitleSavedAt(0), 2400);
    return () => window.clearTimeout(timer);
  }, [titleSavedAt]);

  const refreshInvitations = useCallback(async () => {
    try {
      const data = await notesApi<{ invitations: NoteInvitation[] }>('/invitations');
      setInvitations(data.invitations.filter(invite => !handledInvitesRef.current.has(invite.id)));
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) redirectToLogin();
    }
  }, [redirectToLogin]);

  useEffect(() => {
    if (authState !== 'ready') return;
    void refreshInvitations();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshInvitations();
    }, 15_000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') void refreshInvitations();
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [authState, refreshInvitations]);

  const reloadDetail = useCallback(async () => {
    if (!noteId) return;
    try {
      const data = await notesApi<NoteDetail>(`/${noteId}`);
      setDetail(data);
      void loadList({ silent: true });
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        redirectToLogin();
        return;
      }
      if (apiError.status === 404) {
        setDetail(null);
        setDetailError(apiError.message || 'Diese Notiz existiert nicht mehr.');
        return;
      }
      setBanner({ tone: 'error', message: apiError.message || 'Notiz konnte nicht aktualisiert werden.' });
    }
  }, [loadList, noteId, redirectToLogin]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string } | null;
      if (data?.source === 'calle-pad' && data.type === 'pad-disconnected') void reloadDetail();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [reloadDetail]);

  const openNote = (id: string) => {
    navigate(`/${encodedUsername}/notes/${id}`);
  };

  const goBack = () => {
    if (fullscreen.active) void fullscreen.toggle();
    skipTitleSaveRef.current = false;
    setDetail(null);
    setDetailError('');
    setDetailLoading(false);
    navigate(`/${encodedUsername}/notes`);
    void loadList({ silent: true });
  };

  const openCreateFromList = () => {
    if (ownedCount >= limit) return;
    setCreateOpen(true);
  };

  const saveTitle = async () => {
    if (!detail || !detail.isOwner || titleSaving) return;
    if (skipTitleSaveRef.current) {
      skipTitleSaveRef.current = false;
      return;
    }
    const trimmed = titleDraft.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      setTitleDraft(detail.title);
      return;
    }
    if (trimmed === detail.title) {
      setTitleDraft(trimmed);
      return;
    }
    setTitleSaving(true);
    try {
      const result = await notesApi<{ success: boolean; title: string }>(`/${detail.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: trimmed }),
      });
      const savedTitle = result.title || trimmed;
      setDetail(prev => prev && prev.id === detail.id ? { ...prev, title: savedTitle } : prev);
      setTitleDraft(savedTitle);
      setNotes(prev => prev.map(note => note.id === detail.id ? { ...note, title: savedTitle } : note));
      setTitleSavedAt(Date.now());
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        redirectToLogin();
        return;
      }
      setTitleDraft(detail.title);
      setBanner({ tone: 'error', message: apiError.message || 'Titel konnte nicht gespeichert werden.' });
    } finally {
      setTitleSaving(false);
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      skipTitleSaveRef.current = true;
      setTitleDraft(detail?.title || '');
      event.currentTarget.blur();
    }
  };

  const handleRemoveOrLeave = async () => {
    if (!detail || removeBusy) return;
    setRemoveBusy(true);
    try {
      if (detail.isOwner) {
        await notesApi(`/${detail.id}`, { method: 'DELETE' });
        setBanner({ tone: 'success', message: `Notiz „${detail.title}“ wurde gelöscht.` });
      } else {
        await notesApi(`/${detail.id}/members/${encodeURIComponent(username.toLowerCase())}`, { method: 'DELETE' });
        setBanner({ tone: 'success', message: `Du hast die Notiz „${detail.title}“ verlassen.` });
      }
      setRemoveConfirmOpen(false);
      setDetail(null);
      setDetailError('');
      navigate(`/${encodedUsername}/notes`, { replace: true });
      void loadList({ silent: true });
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        redirectToLogin();
        return;
      }
      if (apiError.status === 404) {
        setRemoveConfirmOpen(false);
        setDetail(null);
        navigate(`/${encodedUsername}/notes`, { replace: true });
        void loadList({ silent: true });
        return;
      }
      setRemoveConfirmOpen(false);
      setBanner({ tone: 'error', message: apiError.message || (detail.isOwner ? 'Notiz konnte nicht gelöscht werden.' : 'Notiz konnte nicht verlassen werden.') });
    } finally {
      setRemoveBusy(false);
    }
  };

  const activeInvite = useMemo(
    () => invitations.find(invite => !dismissedInvites.has(invite.id)) || null,
    [dismissedInvites, invitations],
  );

  const handleInvitation = async (invite: NoteInvitation, action: 'accept' | 'decline') => {
    if (inviteBusyId !== null) return;
    setInviteBusyId(invite.id);
    try {
      if (action === 'accept') {
        const result = await notesApi<{ noteId: string; title: string }>(`/invitations/${invite.id}/accept`, { method: 'POST' });
        handledInvitesRef.current.add(invite.id);
        setInvitations(prev => prev.filter(item => item.id !== invite.id));
        setShareOpen(false);
        setManageOpen(false);
        setRemoveConfirmOpen(false);
        navigate(`/${encodedUsername}/notes/${result.noteId}`);
        void loadList({ silent: true });
      } else {
        await notesApi(`/invitations/${invite.id}/decline`, { method: 'POST' });
        handledInvitesRef.current.add(invite.id);
        setInvitations(prev => prev.filter(item => item.id !== invite.id));
      }
    } catch (reason) {
      const apiError = reason as NotesApiError;
      if (apiError.status === 401) {
        redirectToLogin();
        return;
      }
      if (apiError.status === 404) {
        handledInvitesRef.current.add(invite.id);
        setInvitations(prev => prev.filter(item => item.id !== invite.id));
      } else {
        setBanner({ tone: 'error', message: apiError.message || 'Einladung konnte nicht bearbeitet werden.' });
      }
    } finally {
      setInviteBusyId(null);
    }
  };

  const ownedNotes = useMemo(() => notes.filter(note => note.isOwner), [notes]);
  const sharedNotes = useMemo(() => notes.filter(note => !note.isOwner), [notes]);

  if (authState === 'checking') {
    return (
      <div className="notes-page notes-page-center">
        <div className="notes-loading"><span className="notes-spinner" aria-hidden="true" /><span>Notizen werden geladen …</span></div>
      </div>
    );
  }

  if (authState === 'denied') {
    return (
      <div className="notes-page notes-page-center">
        <div className="notes-state-card">
          <span className="notes-state-icon is-error" aria-hidden="true"><AlertCircle size={24} /></span>
          <h2>Kein Zugriff auf Notizen</h2>
          <p>{accessError || 'Dein Konto kann geteilte Notizen derzeit nicht nutzen.'}</p>
          <button type="button" className="notes-btn is-primary" onClick={() => navigate(calendarUrl)}>Zum Kalender</button>
        </div>
      </div>
    );
  }

  const renderNoteCard = (note: NoteSummary) => (
    <button key={note.id} type="button" className="notes-card" onClick={() => openNote(note.id)}>
      <span className="notes-card-icon" aria-hidden="true"><FileText size={19} /></span>
      <span className="notes-card-body">
        <b>{note.title}</b>
        <span className="notes-card-meta">
          <span>{note.isOwner ? 'Von dir' : `Geteilt von ${note.owner}`}</span>
          <i aria-hidden="true" />
          <span><Users size={12} aria-hidden="true" />{note.memberCount}</span>
          {formatNoteDate(note.updatedAt) && <><i aria-hidden="true" /><span>{formatNoteDate(note.updatedAt)}</span></>}
        </span>
        {note.isOwner && note.pendingInvites > 0 && (
          <small className="notes-card-pending">{note.pendingInvites} offene {note.pendingInvites === 1 ? 'Einladung' : 'Einladungen'}</small>
        )}
      </span>
      <ChevronRight size={17} className="notes-card-chev" aria-hidden="true" />
    </button>
  );

  const inviteToast = activeInvite ? (
    <InvitationToast
      invitation={activeInvite}
      busy={inviteBusyId === activeInvite.id}
      onAccept={() => void handleInvitation(activeInvite, 'accept')}
      onDecline={() => void handleInvitation(activeInvite, 'decline')}
      onDismiss={() => setDismissedInvites(prev => new Set(prev).add(activeInvite.id))}
    />
  ) : null;

  if (noteId) {
    const showLoading = detailLoading || (!detail && !detailError);
    const padId = detail
      ? (detail.editLocked && !detail.isOwner && detail.etherpadReadOnlyPadId ? detail.etherpadReadOnlyPadId : detail.etherpadPadId)
      : '';
    const padReadOnly = Boolean(detail && detail.editLocked && !detail.isOwner);
    const padTheme: 'light' | 'dark' = padView.view.darkMode ? 'dark' : 'light';
    return (
      <>
        <div
          ref={fullscreen.ref}
          className={`notes-page notes-editor-page${fullscreen.active ? ' is-fullscreen' : ''}${fullscreen.fallback ? ' is-pseudo-fullscreen' : ''}`}
        >
          <div className="notes-editor-top">
            <div className="notes-editor-bar">
              <button type="button" className="notes-icon-btn" onClick={goBack} aria-label="Zurück zu den Notizen" title="Zurück zu den Notizen">
                <ArrowLeft size={19} aria-hidden="true" />
              </button>
              <div className="notes-editor-title-wrap">
                {detail && detail.isOwner ? (
                  <input
                    className="notes-title-input"
                    type="text"
                    value={titleDraft}
                    onChange={event => setTitleDraft(event.target.value)}
                    onBlur={() => void saveTitle()}
                    onKeyDown={handleTitleKeyDown}
                    maxLength={80}
                    readOnly={titleSaving}
                    aria-label="Titel der Notiz"
                    spellCheck={false}
                  />
                ) : (
                  <h1 className="notes-editor-title">{detail?.title || (showLoading ? 'Notiz wird geöffnet …' : 'Notiz')}</h1>
                )}
              </div>
              {detail && (
                <div className="notes-editor-actions">
                  <button
                    type="button"
                    className="notes-icon-btn"
                    onClick={() => void fullscreen.toggle()}
                    aria-label={fullscreen.active ? 'Vollbild beenden' : 'Vollbild'}
                    title={fullscreen.active ? 'Vollbild beenden' : 'Vollbild'}
                    aria-pressed={fullscreen.active}
                  >
                    {fullscreen.active ? <Minimize2 size={17} aria-hidden="true" /> : <Maximize2 size={17} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="notes-icon-btn"
                    onClick={() => { if (detail.isOwner) setManageOpen(true); else setViewOpen(true); }}
                    aria-label="Einstellungen"
                    title="Einstellungen"
                  >
                    <Settings size={17} aria-hidden="true" />
                  </button>
                  {detail.isOwner && (
                    <button type="button" className="notes-btn is-primary notes-share-trigger" onClick={() => setShareOpen(true)}>
                      <UserPlus size={16} aria-hidden="true" />
                      <span className="notes-btn-label">Teilen</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="notes-icon-btn is-danger"
                    onClick={() => setRemoveConfirmOpen(true)}
                    aria-label={detail.isOwner ? 'Notiz löschen' : 'Notiz verlassen'}
                    title={detail.isOwner ? 'Notiz löschen' : 'Notiz verlassen'}
                  >
                    {detail.isOwner ? <Trash2 size={17} aria-hidden="true" /> : <LogOut size={17} aria-hidden="true" />}
                  </button>
                </div>
              )}
            </div>
            {detail && (
              <div className="notes-editor-meta">
                <span className="notes-meta-left">
                  <span>Erstellt von <b>@{detail.owner}</b></span>
                  <i aria-hidden="true" />
                  <span>{detail.memberCount} {detail.memberCount === 1 ? 'Mitglied' : 'Mitglieder'}</span>
                  {detail.editLocked && (
                    <span className="notes-meta-chip"><Lock size={12} aria-hidden="true" />{detail.isOwner ? 'Gesperrt' : 'Nur Lesen'}</span>
                  )}
                </span>
                {detail.isOwner && (
                  <span className={`notes-title-status${titleSaving ? ' is-saving' : titleSavedAt ? ' is-saved' : ''}`} aria-live="polite">
                    {titleSaving ? (<><span className="notes-spinner is-tiny" aria-hidden="true" />Speichert …</>)
                      : titleSavedAt ? (<><Check size={13} aria-hidden="true" />Gespeichert</>) : null}
                  </span>
                )}
              </div>
            )}
            {detail && !detail.isOwner && detail.editLocked && (
              <div className="notes-readonly-bar" role="status">
                <Lock size={14} aria-hidden="true" />
                <span>Die Bearbeitung ist gesperrt. Du kannst die Notiz nur lesen.</span>
              </div>
            )}
          </div>
          {banner && (
            <div className="notes-editor-banner">
              <NotesBanner banner={banner} onClose={() => setBanner(null)} />
            </div>
          )}
          {showLoading ? (
            <div className="notes-editor-state">
              <div className="notes-loading"><span className="notes-spinner" aria-hidden="true" /><span>Notiz wird geöffnet …</span></div>
            </div>
          ) : detailError ? (
            <div className="notes-editor-state">
              <div className="notes-state-card">
                <span className="notes-state-icon is-error" aria-hidden="true"><AlertCircle size={24} /></span>
                <h2>Notiz nicht verfügbar</h2>
                <p>{detailError}</p>
                <button type="button" className="notes-btn is-primary" onClick={goBack}><ArrowLeft size={16} aria-hidden="true" />Zurück zu den Notizen</button>
              </div>
            </div>
          ) : detail ? (
            <div className="notes-editor-card">
              <iframe
                ref={padFrameRef}
                key={`${detail.id}:${padTheme}:${account.accentColor}:${padReadOnly ? 'ro' : 'rw'}:${padId}`}
                className="notes-pad-frame"
                title={`Notiz „${detail.title}“`}
                src={`/${encodedUsername}/notes/pad/p/${encodeURIComponent(padId)}?calleTheme=${padTheme}&calleAccent=${encodeURIComponent(account.accentColor)}`}
                allow="clipboard-read; clipboard-write"
                onLoad={() => padView.requestView()}
              />
            </div>
          ) : null}
        </div>
        {shareOpen && detail?.isOwner && (
          <ShareNoteModal
            detail={detail}
            courses={courses}
            onClose={() => setShareOpen(false)}
            onReload={reloadDetail}
            onUpdateDetail={patch => setDetail(prev => prev ? { ...prev, ...patch } : prev)}
            onUnauthorized={redirectToLogin}
          />
        )}
        {manageOpen && detail?.isOwner && (
          <ManageNoteModal
            detail={detail}
            padView={padView.view}
            fontOptions={padView.fontOptions}
            languageOptions={padView.languageOptions}
            onPadViewChange={padView.setViewOption}
            onRequestPadView={padView.requestView}
            onClose={() => setManageOpen(false)}
            onReload={reloadDetail}
            onUnauthorized={redirectToLogin}
          />
        )}
        {viewOpen && detail && !detail.isOwner && (
          <ViewSettingsModal
            title={detail.title}
            view={padView.view}
            fontOptions={padView.fontOptions}
            languageOptions={padView.languageOptions}
            onChange={padView.setViewOption}
            onRequest={padView.requestView}
            onClose={() => setViewOpen(false)}
          />
        )}
        {removeConfirmOpen && detail && (
          <ConfirmRemoveModal
            isOwner={detail.isOwner}
            title={detail.title}
            busy={removeBusy}
            onClose={() => { if (!removeBusy) setRemoveConfirmOpen(false); }}
            onConfirm={() => void handleRemoveOrLeave()}
          />
        )}
        {inviteToast}
      </>
    );
  }

  const headActions = (
    <div className="notes-head-actions">
      <span className={`notes-counter${ownedCount >= limit ? ' is-full' : ''}`} title="Eigene geteilte Notizen">
        <FileText size={14} aria-hidden="true" />
        <span><b>{ownedCount}</b> / {limit}<span className="notes-counter-label"> eigene Notizen</span></span>
      </span>
      <button
        type="button"
        className="notes-btn is-primary notes-new-btn"
        onClick={openCreateFromList}
        disabled={ownedCount >= limit}
        title={ownedCount >= limit ? `Limit von ${limit} eigenen Notizen erreicht` : undefined}
      >
        <Plus size={17} aria-hidden="true" />Neue Notiz
      </button>
    </div>
  );

  return (
    <>
      <div className="notes-page notes-list-page">
        <header className="page-header cal-page-header notes-page-header">
          <h1>Notizen</h1>
          {headActions}
        </header>
        <div className="notes-scroll">
          <div className="notes-container">
            <div className="notes-mobile-bar">{headActions}</div>
            <p className="notes-intro">Schreibt gemeinsam in Echtzeit. Teile Dokumente per Link, Benutzername oder mit deinem Kurs.</p>

            {banner && <NotesBanner banner={banner} onClose={() => setBanner(null)} />}

            {ownedCount >= limit && !listLoading && (
              <p className="notes-limit-hint"><AlertCircle size={15} aria-hidden="true" />Du hast das Limit von {limit} eigenen Notizen erreicht. Lösche eine Notiz, um eine neue zu erstellen.</p>
            )}

            {listLoading && notes.length === 0 ? (
              <div className="notes-loading"><span className="notes-spinner" aria-hidden="true" /><span>Notizen werden geladen …</span></div>
            ) : listError && notes.length === 0 ? (
              <div className="notes-state-card">
                <span className="notes-state-icon is-error" aria-hidden="true"><AlertCircle size={24} /></span>
                <h2>Notizen konnten nicht geladen werden</h2>
                <p>{listError}</p>
                <button type="button" className="notes-btn is-primary" onClick={() => void loadList()}><RefreshCw size={15} aria-hidden="true" />Erneut versuchen</button>
              </div>
            ) : notes.length === 0 ? (
              <div className="notes-empty">
                <span className="notes-empty-icon" aria-hidden="true"><FileText size={26} /></span>
                <h2>Noch keine Notizen</h2>
                <p>Erstelle deine erste geteilte Notiz und lade Mitschüler:innen per Link, Benutzername oder Kurs ein.</p>
                <button type="button" className="notes-btn is-primary" onClick={openCreateFromList} disabled={ownedCount >= limit}>
                  <Plus size={17} aria-hidden="true" />Erste Notiz erstellen
                </button>
              </div>
            ) : (
              <>
                {ownedNotes.length > 0 && (
                  <section className="notes-section" aria-labelledby="notes-owned-title">
                    <div className="notes-section-head">
                      <h2 id="notes-owned-title">Meine Notizen</h2>
                      <span className="notes-count-badge">{ownedNotes.length}</span>
                    </div>
                    <div className="notes-grid">{ownedNotes.map(renderNoteCard)}</div>
                  </section>
                )}
                {sharedNotes.length > 0 && (
                  <section className="notes-section" aria-labelledby="notes-shared-title">
                    <div className="notes-section-head">
                      <h2 id="notes-shared-title">Mit mir geteilt</h2>
                      <span className="notes-count-badge">{sharedNotes.length}</span>
                    </div>
                    <div className="notes-grid">{sharedNotes.map(renderNoteCard)}</div>
                  </section>
                )}
                {ownedNotes.length === 0 && sharedNotes.length > 0 && (
                  <p className="notes-quiet-hint">Du hast noch keine eigene Notiz erstellt. Mit „Neue Notiz“ startest du ein neues Dokument.</p>
                )}
              </>
            )}
          </div>
        </div>
        {createOpen && (
          <CreateNoteModal
            onClose={() => setCreateOpen(false)}
            onUnauthorized={redirectToLogin}
            onCreated={created => {
              setCreateOpen(false);
              setBanner({ tone: 'success', message: `Notiz „${created.title}“ wurde erstellt.` });
              void loadList({ silent: true });
              navigate(`/${encodedUsername}/notes/${created.id}`);
            }}
          />
        )}
        {inviteToast}
      </div>
    </>
  );
}

export function NotesGuestPage() {
  if (!NOTES_ENABLED) {
    return (
      <div className="notes-entry-loading">
        <div className="calle-loading is-page" role="status">Notizen sind nicht verfügbar.</div>
      </div>
    );
  }
  return <NotesGuestPageInner />;
}

function NotesGuestPageInner() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const theme = useResolvedTheme('system');
  const fullscreen = useNotesFullscreen<HTMLDivElement>();
  const padFrameRef = useRef<HTMLIFrameElement | null>(null);
  const padView = usePadViewSettings(padFrameRef, theme === 'dark');
  const [viewOpen, setViewOpen] = useState(false);
  const padTheme: 'light' | 'dark' = padView.view.darkMode ? 'dark' : 'light';
  const accent = '#f42b6a';
  const shellStyle = {
    '--accent': accent,
    '--accent-h': accent,
    '--edge': '#b3224f',
    '--cal-pink': accent,
  } as CSSProperties;

  const [phase, setPhase] = useState<'loading' | 'form' | 'joining' | 'editor' | 'error'>('loading');
  const [invite, setInvite] = useState<{ title: string; owner: string } | null>(null);
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [name, setName] = useState(() => {
    try { return window.localStorage.getItem('calle.notes.guestName') || ''; } catch { return ''; }
  });
  const [error, setError] = useState('');

  const loadDetail = useCallback(async (noteId: string) => {
    const response = await fetch(`/api/notes/guest/notes/${encodeURIComponent(noteId)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({})) as NoteDetail & { error?: string };
    if (!response.ok) throw new Error(payload.error || 'Notiz konnte nicht geöffnet werden.');
    setDetail(payload);
    setPhase('editor');
  }, []);

  useEffect(() => {
    let active = true;
    setPhase('loading');
    setError('');
    setDetail(null);
    void (async () => {
      try {
        const sessionResponse = await fetch('/api/notes/session', { credentials: 'same-origin', cache: 'no-store' });
        if (sessionResponse.ok) {
          const session = await sessionResponse.json() as { actor?: string; username?: string };
          if (!active) return;
          if (session.actor !== 'guest' && session.username) {
            navigate(`/notes?join=${encodeURIComponent(token)}`, { replace: true });
            return;
          }
        }
        const response = await fetch(`/api/notes/guest/invite/${encodeURIComponent(token)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const payload = await response.json().catch(() => ({})) as {
          noteId?: string;
          title?: string;
          owner?: string;
          joined?: boolean;
          displayName?: string;
          error?: string;
        };
        if (!active) return;
        if (!response.ok) {
          setError(payload.error || 'Dieser Einladungslink ist ungültig oder wurde erneuert.');
          setPhase('error');
          return;
        }
        setInvite({ title: String(payload.title || 'Notiz'), owner: String(payload.owner || '') });
        if (payload.joined && payload.noteId) {
          if (payload.displayName) setName(payload.displayName);
          await loadDetail(payload.noteId);
          return;
        }
        setPhase('form');
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : 'Der Einladungslink konnte nicht geöffnet werden.');
        setPhase('error');
      }
    })();
    return () => { active = false; };
  }, [loadDetail, navigate, token]);

  const handleJoin = async (event: FormEvent) => {
    event.preventDefault();
    const displayName = name.replace(/\s+/g, ' ').trim();
    if (displayName.length < 2 || displayName.length > 32) {
      setError('Bitte gib einen Namen mit 2 bis 32 Zeichen ein.');
      return;
    }
    setPhase('joining');
    setError('');
    try {
      const response = await fetch('/api/notes/guest/join', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, displayName }),
      });
      const payload = await response.json().catch(() => ({})) as { noteId?: string; displayName?: string; error?: string };
      if (!response.ok || !payload.noteId) throw new Error(payload.error || 'Beitritt fehlgeschlagen. Bitte versuche es erneut.');
      try { window.localStorage.setItem('calle.notes.guestName', payload.displayName || displayName); } catch { /* nicht verfügbar */ }
      await loadDetail(payload.noteId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Beitritt fehlgeschlagen. Bitte versuche es erneut.');
      setPhase('form');
    }
  };

  useEffect(() => {
    if (phase !== 'editor' || !detail) return;
    const noteId = detail.id;
    let active = true;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const response = await fetch(`/api/notes/guest/notes/${encodeURIComponent(noteId)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const payload = await response.json().catch(() => ({})) as NoteDetail & { error?: string };
        if (!active) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            setError(payload.error || 'Du hast keinen Zugriff mehr auf diese Notiz.');
            setDetail(null);
            setPhase('error');
          }
          return;
        }
        setDetail(payload);
      } catch { /* ignorieren */ }
    };
    const timer = window.setInterval(() => void refresh(), 15_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [phase, detail?.id]);

  useEffect(() => {
    if (phase !== 'editor' || !detail) return;
    const noteId = detail.id;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string } | null;
      if (data?.source === 'calle-pad' && data.type === 'pad-disconnected') {
        void loadDetail(noteId).catch(() => {});
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [phase, detail?.id, loadDetail]);

  if (phase === 'loading' || phase === 'joining') {
    return (
      <div className="app-shell notes-guest-shell" data-theme={theme} style={shellStyle}>
        <div className="auth-page notes-guest-auth">
          <main className="login-wrapper">
            <div className="logo-wrap"><CalleLogo className="login-logo" withIntro /></div>
            <div className="calle-loading" role="status">
              {phase === 'joining' ? 'Notiz wird geöffnet …' : 'Einladung wird geprüft …'}
            </div>
          </main>
        </div>
      </div>
    );
  }

  if (phase === 'error' || !invite) {
    const heading = error && /entfernt/i.test(error) ? 'Kein Zugriff' : 'Link nicht verfügbar';
    return (
      <div className="app-shell notes-guest-shell" data-theme={theme} style={shellStyle}>
        <div className="auth-page notes-guest-auth">
          <main className="login-wrapper">
            <div className="logo-wrap"><CalleLogo className="login-logo" withIntro /></div>
            <span className="notes-guest-eyebrow">Geteilte Notiz</span>
            <h1>{heading}</h1>
            <p className="notes-guest-lead">{error || 'Dieser Einladungslink ist ungültig oder wurde erneuert.'}</p>
            <button type="button" className="btn-login-submit" onClick={() => navigate('/login')}>
              <span>Zur calle-Anmeldung</span>
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </main>
          <footer className="site-footer"><LegalLinks /></footer>
        </div>
      </div>
    );
  }

  if (phase === 'form') {
    return (
      <div className="app-shell notes-guest-shell" data-theme={theme} style={shellStyle}>
        <div className="auth-page notes-guest-auth">
          <main className="login-wrapper">
            <div className="logo-wrap"><CalleLogo className="login-logo" withIntro /></div>
            <span className="notes-guest-eyebrow">Geteilte Notiz</span>
            <h1>{invite.title}</h1>
            <p className="notes-guest-lead">
              <b>@{invite.owner}</b> hat dich eingeladen, gemeinsam an dieser Notiz zu schreiben.
            </p>
            <div className="auth-area">
              <form className="notes-guest-form" onSubmit={handleJoin}>
                <div className="pill-form">
                  <div className="input-wrap">
                    <User size={18} className="shrink-0" aria-hidden="true" />
                    <input
                      autoFocus
                      type="text"
                      name="name"
                      maxLength={32}
                      value={name}
                      onChange={event => {
                        setName(event.target.value);
                        if (error) setError('');
                      }}
                      placeholder="Dein Name"
                      aria-label="Dein Name"
                      autoComplete="name"
                    />
                  </div>
                </div>
                {error && <div className="status-msg visible error" role="alert">{error}</div>}
                <button type="submit" className="btn-login-submit notes-guest-submit" disabled={name.replace(/\s+/g, ' ').trim().length < 2}>
                  <span>Notiz beitreten</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </form>
            </div>
          </main>
          <footer className="site-footer"><LegalLinks /></footer>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="app-shell notes-guest-shell" data-theme={theme} style={shellStyle}>
        <div className="auth-page notes-guest-auth">
          <main className="login-wrapper">
            <div className="logo-wrap"><CalleLogo className="login-logo" withIntro /></div>
            <div className="calle-loading" role="status">Notiz wird geöffnet …</div>
          </main>
        </div>
      </div>
    );
  }

  const guestName = detail.guest?.displayName || name.trim() || 'Gast';
  return (
    <div className="app-shell notes-guest-shell" data-theme={theme} style={shellStyle}>
      <div
        ref={fullscreen.ref}
        className={`notes-page notes-editor-page notes-guest-editor${fullscreen.active ? ' is-fullscreen' : ''}${fullscreen.fallback ? ' is-pseudo-fullscreen' : ''}`}
      >
        <div className="notes-editor-top">
          <div className="notes-editor-bar">
            <span className="notes-guest-logo notes-guest-editor-logo" aria-label="calle"><CalleLogo height={26} onBg="var(--cal-bg)" /></span>
            <div className="notes-editor-title-wrap">
              <h1 className="notes-editor-title">{detail.title}</h1>
            </div>
            <div className="notes-editor-actions">
              <button
                type="button"
                className="notes-icon-btn"
                onClick={() => setViewOpen(true)}
                aria-label="Einstellungen"
                title="Einstellungen"
              >
                <Settings size={17} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="notes-icon-btn"
                onClick={() => void fullscreen.toggle()}
                aria-label={fullscreen.active ? 'Vollbild beenden' : 'Vollbild'}
                title={fullscreen.active ? 'Vollbild beenden' : 'Vollbild'}
                aria-pressed={fullscreen.active}
              >
                {fullscreen.active ? <Minimize2 size={17} aria-hidden="true" /> : <Maximize2 size={17} aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div className="notes-editor-meta">
            <span className="notes-meta-left">
              <span>Erstellt von <b>@{detail.owner}</b></span>
              <i aria-hidden="true" />
              <span>{detail.memberCount} {detail.memberCount === 1 ? 'Mitglied' : 'Mitglieder'}</span>
              <i aria-hidden="true" />
              <span><b>{guestName}</b> (Gast)</span>
              {detail.editLocked && (
                <span className="notes-meta-chip"><Lock size={12} aria-hidden="true" />Nur Lesen</span>
              )}
            </span>
          </div>
          {detail.editLocked && (
            <div className="notes-readonly-bar" role="status">
              <Lock size={14} aria-hidden="true" />
              <span>Die Bearbeitung ist gesperrt. Du kannst die Notiz nur lesen.</span>
            </div>
          )}
        </div>
        <div className="notes-editor-card">
          <iframe
            ref={padFrameRef}
            key={`${detail.id}:${padTheme}:${accent}:${detail.editLocked ? 'ro' : 'rw'}:${detail.editLocked && detail.etherpadReadOnlyPadId ? detail.etherpadReadOnlyPadId : detail.etherpadPadId}`}
            className="notes-pad-frame"
            title={`Notiz „${detail.title}“`}
            src={`/${encodeURIComponent(detail.owner)}/notes/pad/p/${encodeURIComponent(detail.editLocked && detail.etherpadReadOnlyPadId ? detail.etherpadReadOnlyPadId : detail.etherpadPadId)}?calleTheme=${padTheme}&calleAccent=${encodeURIComponent(accent)}`}
            allow="clipboard-read; clipboard-write"
            onLoad={() => padView.requestView()}
          />
        </div>
      </div>
      {viewOpen && (
        <ViewSettingsModal
          title={detail.title}
          view={padView.view}
          fontOptions={padView.fontOptions}
          languageOptions={padView.languageOptions}
          onChange={padView.setViewOption}
          onRequest={padView.requestView}
          onClose={() => setViewOpen(false)}
        />
      )}
    </div>
  );
}
