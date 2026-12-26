import fs from 'node:fs';
import {
  notesGetMember,
  notesListMissingSessions,
  notesSetMemberSession,
  type SharedNoteRecord,
} from './notesStore';

export class EtherpadError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = 'EtherpadError';
    this.code = code;
  }
}

function etherpadBaseUrl(): string {
  const configured = (process.env.ETHERPAD_INTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return fs.existsSync('/.dockerenv') ? 'http://etherpad:9001' : 'http://127.0.0.1:9001';
}

function etherpadApiKey(): string {
  return process.env.ETHERPAD_API_KEY || 'calle-etherpad-local-key';
}

async function etherpadRequest<T>(fn: string, params: Record<string, string | number> = {}): Promise<T> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) body.set(key, String(value));
  let response: Response;
  try {
    response = await fetch(`${etherpadBaseUrl()}/api/1/${fn}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        apikey: etherpadApiKey(),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new EtherpadError(`Notizen sind gerade nicht erreichbar. ${(error as Error).message}`.trim());
  }
  if (!response.ok) throw new EtherpadError(`Notizen sind gerade nicht erreichbar (${response.status}).`);
  const payload = await response.json().catch(() => null) as { code?: number; message?: string; data?: T } | null;
  if (!payload || payload.code !== 0) {
    throw new EtherpadError(payload?.message || 'Notizen sind gerade nicht erreichbar.', payload?.code);
  }
  return payload.data as T;
}

export async function createEtherpadNoteDocument(noteId: string, initialText = ''): Promise<{ groupID: string; padID: string }> {
  const group = await etherpadRequest<{ groupID: string }>('createGroupIfNotExistsFor', {
    groupMapper: `calle-note-${noteId}`,
  });
  const padName = 'note';
  try {
    const pad = await etherpadRequest<{ padID: string }>('createGroupPad', {
      groupID: group.groupID,
      padName,
      text: initialText,
    });
    return { groupID: group.groupID, padID: pad.padID || `${group.groupID}$${padName}` };
  } catch (error) {
    if ((error as Error).message?.toLowerCase().includes('already exist')) {
      return { groupID: group.groupID, padID: `${group.groupID}$${padName}` };
    }
    throw error;
  }
}

export async function deleteEtherpadNoteDocument(groupID: string): Promise<void> {
  try {
    await etherpadRequest('deleteGroup', { groupID });
  } catch (error) {
    if (!(error as Error).message?.toLowerCase().includes('does not exist')) {
      console.warn('[Etherpad] Gruppe konnte nicht gelöscht werden:', (error as Error).message);
    }
  }
}

const readOnlyPadIdCache = new Map<string, string>();

export async function getEtherpadReadOnlyPadId(padID: string): Promise<string> {
  const cached = readOnlyPadIdCache.get(padID);
  if (cached) return cached;
  const data = await etherpadRequest<{ readOnlyID?: string }>('getReadOnlyID', { padID });
  const readOnlyID = typeof data?.readOnlyID === 'string' ? data.readOnlyID.trim() : '';
  if (!readOnlyID) throw new EtherpadError('Lese-ID für Notiz konnte nicht ermittelt werden.');
  readOnlyPadIdCache.set(padID, readOnlyID);
  return readOnlyID;
}

export async function createEtherpadSession(username: string, groupID: string, displayName?: string): Promise<string> {
  const author = await etherpadRequest<{ authorID: string }>('createAuthorIfNotExistsFor', {
    authorMapper: username.toLowerCase(),
    name: displayName?.trim() || username,
  });
  const validUntil = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
  const session = await etherpadRequest<{ sessionID: string }>('createSession', {
    groupID,
    authorID: author.authorID,
    validUntil,
  });
  if (!session?.sessionID) throw new EtherpadError('Sitzung für Notizen konnte nicht erstellt werden.');
  return session.sessionID;
}

export async function deleteEtherpadSession(sessionID: string | null | undefined): Promise<void> {
  if (!sessionID) return;
  try {
    await etherpadRequest('deleteSession', { sessionID });
  } catch (error) {
    if (!(error as Error).message?.toLowerCase().includes('does not exist')) {
      console.warn('[Etherpad] Sitzung konnte nicht gelöscht werden:', (error as Error).message);
    }
  }
}

export async function ensureEtherpadSessionForNote(username: string, note: SharedNoteRecord): Promise<string> {
  const user = username.toLowerCase();
  const member = await notesGetMember(note.id, user);
  if (member?.etherpadSessionId) return member.etherpadSessionId;
  const sessionID = await createEtherpadSession(user, note.etherpadGroupId);
  await notesSetMemberSession(note.id, user, sessionID);
  return sessionID;
}

export async function ensureEtherpadSessionsForUser(username: string): Promise<void> {
  const user = username.toLowerCase();
  let missing: Array<{ noteId: string; etherpadGroupId: string }> = [];
  try {
    missing = await notesListMissingSessions(user);
  } catch (error) {
    console.warn('[Etherpad] Fehlende Sitzungen konnten nicht geladen werden:', (error as Error).message);
    return;
  }
  for (const entry of missing) {
    try {
      const sessionID = await createEtherpadSession(user, entry.etherpadGroupId);
      await notesSetMemberSession(entry.noteId, user, sessionID);
    } catch (error) {
      console.warn('[Etherpad] Sitzung konnte nicht erstellt werden:', (error as Error).message);
    }
  }
}

export function injectEtherpadSessionCookie(cookieHeader: string | undefined, sessionIDs: string[]): string {
  const kept: string[] = [];
  for (const rawPart of (cookieHeader || '').split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const name = part.split('=', 1)[0]?.trim();
    if (!name || name === 'sessionID') continue;
    kept.push(part);
  }
  if (sessionIDs.length) kept.unshift(`sessionID=${sessionIDs.join(',')}`);
  return kept.join('; ');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char] || char));
}

const GOOGLE_FONT_IMPORT = "@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap');";

interface NotesPalette {
  superDark: string;
  dark: string;
  light: string;
  superLight: string;
  middle: string;
  page: string;
  field: string;
  border: string;
  text: string;
}

function notesPalette(theme: 'light' | 'dark'): NotesPalette {
  return theme === 'dark'
    ? {
        superDark: '#2c2c35',
        dark: '#1d1d22',
        light: '#b4b4c2',
        superLight: '#f5f5f7',
        middle: '#3a3a44',
        page: '#1d1d22',
        field: '#131317',
        border: '#2c2c35',
        text: '#f5f5f7',
      }
    : {
        superDark: '#18181b',
        dark: '#6b6b78',
        light: '#f0f0f3',
        superLight: '#ffffff',
        middle: '#dcdce3',
        page: '#ffffff',
        field: '#f4f4f6',
        border: '#dcdce3',
        text: '#18181b',
      };
}

function notesFrameCss(theme: 'light' | 'dark', accent: string): string {
  const palette = notesPalette(theme);
  return `
${GOOGLE_FONT_IMPORT}
:root {
  --super-dark-color: ${palette.superDark} !important;
  --dark-color: ${palette.dark} !important;
  --light-color: ${palette.light} !important;
  --super-light-color: ${palette.superLight} !important;
  --middle-color: ${palette.middle} !important;
  --primary-color: ${accent} !important;
  --main-font-family: 'Space Grotesk', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important;
  --editor-horizontal-padding: 28px !important;
  --editor-vertical-padding: 22px !important;
  --scrollbar-track: ${palette.field} !important;
  --scrollbar-bg: ${palette.field} !important;
  --scrollbar-thumb: ${palette.middle} !important;
  color-scheme: ${theme};
}
html, body, #outerdocbody, #innerdocbody { background-color: ${palette.page} !important; }
body, #outerdocbody, #innerdocbody {
  color: ${palette.text} !important;
  font-family: 'Space Grotesk', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  -webkit-font-smoothing: antialiased;
}
#innerdocbody { caret-color: ${accent} !important; }
#sidediv .line-number { color: ${palette.dark} !important; }
#sidedivinner > div .line-number:hover { background-color: ${palette.field} !important; color: ${palette.text} !important; }
@media (max-width: 800px) {
  :root { --editor-horizontal-padding: 16px !important; --editor-vertical-padding: 14px !important; }
  #outerdocbody > #sidediv {
    display: block !important;
    visibility: visible !important;
    width: 30px !important;
    flex: 0 0 30px !important;
    padding-top: 15px !important;
    padding-bottom: 15px !important;
    padding-left: 0 !important;
    padding-right: 0 !important;
  }
  #sidediv .line-number { display: inline-block; padding: 0 4px 0 2px !important; font-size: 10px !important; }
  #outerdocbody.line-numbers-hidden > #sidediv {
    visibility: hidden !important;
    width: 0 !important;
    flex-basis: 0 !important;
    padding: 0 !important;
  }
  #outerdocbody.line-numbers-hidden #sidediv .line-number { display: none !important; }
}
`;
}

function notesFrameThemeScript(theme: 'light' | 'dark', accent: string): string {
  const frameCss = notesFrameCss(theme, accent);
  return `<script id="calle-notes-frame-theme-script">
(function () {
  var THEME = ${JSON.stringify(theme)};
  var FRAME_CSS = ${JSON.stringify(frameCss)};
  var PAD_PREFIX = window.location.pathname.split('/p/')[0];
  var FONT_CSS_HREF = PAD_PREFIX + '/static/css/pad/fonts.css';
  var LIGHT_TO_DARK = {
    'super-light-toolbar': 'dark-toolbar', 'light-toolbar': 'dark-toolbar',
    'super-light-editor': 'dark-editor', 'light-editor': 'dark-editor',
    'light-background': 'dark-background', 'super-light-background': 'dark-background'
  };
  var DARK_TO_LIGHT = {
    'dark-toolbar': 'super-light-toolbar',
    'dark-editor': 'super-light-editor',
    'dark-background': 'light-background'
  };
  function applyDoc(doc) {
    if (!doc || !doc.documentElement) return;
    try {
      if (!doc.querySelector('#editbar')) {
        var root = doc.documentElement;
        var original = (root.className || '').split(/\\s+/).filter(Boolean);
        var hasToolbar = false, hasEditor = false, hasBackground = false;
        for (var oi = 0; oi < original.length; oi++) {
          var c0 = original[oi];
          if (c0 === 'super-light-toolbar' || c0 === 'light-toolbar' || c0 === 'dark-toolbar') hasToolbar = true;
          if (c0 === 'super-light-editor' || c0 === 'light-editor' || c0 === 'dark-editor') hasEditor = true;
          if (c0 === 'light-background' || c0 === 'super-light-background' || c0 === 'dark-background') hasBackground = true;
        }
        var isEditorFrame = hasToolbar || hasEditor || hasBackground || original.indexOf('outer-editor') >= 0 || original.indexOf('inner-editor') >= 0 || original.indexOf('outerdoc') >= 0 || (doc.body && doc.body.id === 'innerdocbody');
        if (isEditorFrame) {
          var mapping = THEME === 'dark' ? LIGHT_TO_DARK : DARK_TO_LIGHT;
          var prefix = THEME === 'dark' ? 'dark' : 'super-light';
          var classes = [];
          for (var i = 0; i < original.length; i++) {
            var mapped = mapping[original[i]] || original[i];
            if (classes.indexOf(mapped) < 0) classes.push(mapped);
          }
          function ensure(kind, cls) {
            if (!kind) return;
            if (THEME === 'dark') {
              var variants = ['super-light-' + kind, 'light-' + kind, 'dark-' + kind];
              if (!classes.some(function (c) { return variants.indexOf(c) >= 0; })) classes.push('dark-' + kind);
            } else {
              var lightVariants = ['dark-' + kind, 'light-' + kind, 'super-light-' + kind];
              if (!classes.some(function (c) { return lightVariants.indexOf(c) >= 0; })) classes.push(kind === 'background' ? 'light-background' : 'super-light-' + kind);
            }
          }
          ensure('toolbar', hasToolbar);
          ensure('editor', hasEditor);
          ensure('background', hasBackground);
          var nextClass = classes.join(' ');
          if (root.className !== nextClass) root.className = nextClass;
          var style = doc.getElementById('calle-notes-frame-theme');
          if (!style) {
            style = doc.createElement('style');
            style.id = 'calle-notes-frame-theme';
            (doc.head || root).appendChild(style);
          }
          if (style.textContent !== FRAME_CSS) style.textContent = FRAME_CSS;
          if (!doc.querySelector('link[data-calle-pad-fonts]')) {
            var fontLink = doc.createElement('link');
            fontLink.rel = 'stylesheet';
            fontLink.href = FONT_CSS_HREF;
            fontLink.setAttribute('data-calle-pad-fonts', '');
            (doc.head || root).appendChild(fontLink);
          }
        }
      }
    } catch (err) {}
    var frames = doc.querySelectorAll ? doc.querySelectorAll('iframe') : [];
    for (var fi = 0; fi < frames.length; fi++) {
      try { applyDoc(frames[fi].contentDocument); } catch (err) {}
    }
  }
  function run() { try { applyDoc(document); } catch (err) {} }
  run();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  window.addEventListener('load', run);
  document.addEventListener('load', run, true);
  var timer = setInterval(run, 350);
  setTimeout(function () { clearInterval(timer); }, 20000);
})();
</script>`;
}

function notesReadOnlyScript(): string {
  return `<script id="calle-notes-readonly-script">
(function () {
  function lockDoc(doc) {
    if (!doc || !doc.documentElement) return;
    try {
      doc.documentElement.classList.add('calle-readonly');
      if (doc.body) doc.body.classList.add('calle-readonly');
      var editable = doc.querySelectorAll('[contenteditable]');
      for (var i = 0; i < editable.length; i++) {
        if (editable[i].getAttribute('contenteditable') !== 'false') editable[i].setAttribute('contenteditable', 'false');
      }
      var inner = doc.getElementById('innerdocbody');
      if (inner && inner.getAttribute('contenteditable') !== 'false') inner.setAttribute('contenteditable', 'false');
      if (doc === window.document && window === window.top && doc.body && !doc.getElementById('calle-readonly-badge')) {
        var badge = doc.createElement('div');
        badge.id = 'calle-readonly-badge';
        badge.textContent = 'Nur Lesen';
        doc.body.appendChild(badge);
      }
    } catch (err) {}
    var frames = doc.querySelectorAll ? doc.querySelectorAll('iframe') : [];
    for (var f = 0; f < frames.length; f++) {
      try { lockDoc(frames[f].contentDocument); } catch (err) {}
    }
  }
  function blockEvent(event) {
    if (!event) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
    return false;
  }
  var EVENTS = ['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'dragstart', 'dragenter', 'dragover'];
  function bind(doc) {
    if (!doc || doc.__calleReadonlyBound) return;
    doc.__calleReadonlyBound = true;
    for (var i = 0; i < EVENTS.length; i++) doc.addEventListener(EVENTS[i], blockEvent, true);
    if (doc.defaultView) {
      for (var j = 0; j < EVENTS.length; j++) {
        try { doc.defaultView.addEventListener(EVENTS[j], blockEvent, true); } catch (err) {}
      }
    }
  }
  function run() {
    try { lockDoc(document); bind(document); } catch (err) {}
    try {
      var frames = document.querySelectorAll('iframe');
      for (var i = 0; i < frames.length; i++) {
        try { lockDoc(frames[i].contentDocument); bind(frames[i].contentDocument); } catch (err) {}
      }
    } catch (err) {}
  }
  run();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  window.addEventListener('load', run);
  setInterval(run, 400);
})();
</script>`;
}

function notesPadCss(theme: 'light' | 'dark', accent: string, readOnly = false): string {
  const palette = notesPalette(theme);
  const readOnlyCss = readOnly ? `
  html.calle-readonly #editbar, body.calle-readonly #editbar, #editbar { display: none !important; }
  html.calle-readonly #innerdocbody, body.calle-readonly #innerdocbody { caret-color: transparent !important; }
  #calle-readonly-badge {
    position: fixed; top: 12px; right: 14px; z-index: 9999;
    display: inline-flex; align-items: center; min-height: 28px; padding: 0 11px;
    border: 1px solid ${palette.border}; border-radius: 999px;
    background: ${palette.field}; color: ${palette.dark};
    font: 700 11px/1 'Space Grotesk', system-ui, sans-serif; letter-spacing: .03em;
    pointer-events: none;
  }
  ` : '';
  return `
<style id="calle-notes-theme">
  ${GOOGLE_FONT_IMPORT}
  :root {
    color-scheme: ${theme};
    --super-dark-color: ${palette.superDark} !important;
    --dark-color: ${palette.dark} !important;
    --light-color: ${palette.light} !important;
    --super-light-color: ${palette.superLight} !important;
    --middle-color: ${palette.middle} !important;
    --primary-color: ${accent} !important;
    --main-font-family: 'Space Grotesk', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important;
    --editor-horizontal-padding: 28px !important;
    --editor-vertical-padding: 22px !important;
    --scrollbar-track: ${palette.field} !important;
    --scrollbar-bg: ${palette.field} !important;
    --scrollbar-thumb: ${palette.middle} !important;
  }
  html, body { background-color: ${palette.page} !important; }
  body { font-family: 'Space Grotesk', system-ui, sans-serif !important; -webkit-font-smoothing: antialiased; }
  ::-webkit-scrollbar { width: 9px !important; height: 9px !important; }
  ::-webkit-scrollbar-track { background: ${palette.field} !important; border: 0 !important; }
  ::-webkit-scrollbar-thumb { background: ${palette.middle} !important; border: 2px solid ${palette.field} !important; border-radius: 999px !important; }
  #editbar { padding-inline: 8px; }
  #editbar .toolbar, #editbar { border-bottom: 1px solid ${palette.border} !important; }
  #editbar li[data-key="embed"], #editbar li[data-key="home"], #editbar li[data-key="settings"] { display: none !important; }
  #settings { display: none !important; }
  .etherpadBrand { display: none !important; }
  #editorloadingbox { background: ${palette.page} !important; color: ${palette.dark} !important; }
  #editorloadingbox .editorloadingbox-message { font-family: 'Space Grotesk', system-ui, sans-serif !important; font-size: 13px !important; font-weight: 600 !important; }
  #editorcontainerbox, #outerdocbody, #outerdocbody iframe, #outerdocbody > #innerdocbody, #innerdocbody { background-color: ${palette.page} !important; }
  #innerdocbody { color: ${palette.superLight === '#ffffff' ? palette.superDark : palette.superLight} !important; }
  #editbar .toolbar ul li a:hover, #editbar .toolbar ul li select:hover { background-color: ${palette.light} !important; }
  .popup-content { border-radius: 16px !important; border: 1px solid ${palette.border} !important; box-shadow: 0 18px 50px #0004 !important; }
  .popup:focus, .popup:focus-visible { outline: none !important; }
  .history-banner {
    gap: 4px 10px !important;
    padding: 10px 14px !important;
    background: ${palette.field} !important;
    border-bottom: 1px solid ${palette.border} !important;
    color: ${palette.text} !important;
    font-family: 'Space Grotesk', system-ui, sans-serif !important;
    font-size: 12.5px !important;
    line-height: 1.4 !important;
  }
  .history-banner-label { color: ${accent} !important; font-weight: 700 !important; opacity: 1 !important; }
  .history-banner-rev { color: ${palette.text} !important; font-weight: 700 !important; opacity: 1 !important; }
  .history-banner-date, .history-banner-authors { color: ${palette.dark} !important; opacity: 1 !important; }
  .history-banner #history-banner-return {
    min-height: 34px !important;
    margin-left: auto;
    padding: 0 14px !important;
    border: 2px solid color-mix(in srgb, ${accent} 72%, #111) !important;
    border-radius: 999px !important;
    background: ${accent} !important;
    color: #ffffff !important;
    font-family: 'Space Grotesk', system-ui, sans-serif !important;
    font-size: 12px !important;
    font-weight: 700 !important;
    line-height: 1 !important;
    box-shadow: none !important;
    cursor: pointer;
  }
  .history-banner #history-banner-return:hover { filter: brightness(.94); }
  .history-controls { gap: 6px !important; padding: 0 10px !important; }
  .history-controls button.buttonicon { border-radius: 999px !important; color: ${palette.dark} !important; }
  .history-controls button.buttonicon:hover { background: ${palette.field} !important; color: ${palette.text} !important; }
  #history-playpause { color: ${accent} !important; }
  .history-slider-input { accent-color: ${accent} !important; }
  .history-timer { color: ${palette.dark} !important; font-size: 11.5px !important; font-weight: 600 !important; }
  .history-speed {
    width: auto !important;
    max-width: 190px !important;
    padding: 3px 8px !important;
    border: 1px solid ${palette.border} !important;
    border-radius: 999px !important;
    background: ${palette.field} !important;
    color: ${palette.text} !important;
    font-size: 11.5px !important;
    font-weight: 600 !important;
  }
  .history-follow-toggle { color: ${palette.dark} !important; }
  .history-follow-toggle:hover { background: ${palette.field} !important; }
  .history-frame-mount, .history-frame-mount > iframe { background: ${palette.page} !important; }
  .timeslider #editbar { display: none !important; }
  .timeslider #editorcontainerbox,
  .timeslider #outerdocbody,
  .timeslider #outerdocbody > #innerdocbody,
  .timeslider #innerdocbody { background-color: ${palette.page} !important; color: ${palette.text} !important; }
  .timeslider #outerdocbody { padding-top: 0 !important; }
  .timeslider #outerdocbody > #innerdocbody,
  .timeslider #outerdocbody iframe {
    max-width: none !important;
    border-radius: 0 !important;
    padding-left: 28px !important;
    padding-right: 28px !important;
    padding-top: 22px !important;
    padding-bottom: 22px !important;
  }
  .timeslider #sidediv { padding-top: 22px !important; padding-bottom: 22px !important; }
  @media (max-width: 800px) {
    :root { --editor-horizontal-padding: 16px !important; --editor-vertical-padding: 14px !important; }
    #outerdocbody > #sidediv {
      display: block !important;
      visibility: visible !important;
      width: 30px !important;
      flex: 0 0 30px !important;
      padding-top: 15px !important;
      padding-bottom: 15px !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
    }
    #sidediv .line-number { display: inline-block; padding: 0 4px 0 2px !important; font-size: 10px !important; }
    #outerdocbody.line-numbers-hidden > #sidediv,
    .line-numbers-hidden #outerdocbody > #sidediv {
      visibility: hidden !important;
      width: 0 !important;
      flex-basis: 0 !important;
      padding: 0 !important;
    }
    .line-numbers-hidden #sidediv .line-number { display: none !important; }
    .history-banner { padding: 9px 11px !important; gap: 3px 8px !important; font-size: 11.5px !important; }
    .history-banner-authors { flex: 1 1 100%; }
    .history-banner #history-banner-return { min-height: 32px !important; padding: 0 12px !important; font-size: 11.5px !important; }
    .timeslider #outerdocbody > #innerdocbody,
    .timeslider #outerdocbody iframe { padding-left: 16px !important; padding-right: 16px !important; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; }
  }
  ${readOnlyCss}
</style>`;
}

function notesPadSettingsScript(theme: 'light' | 'dark'): string {
  return `<script id="calle-notes-settings-bridge">
(function () {
  if (window.parent === window) return;
  var ORIGIN = window.location.origin;
  var CALLE_THEME = ${JSON.stringify(theme)};
  var pending = {};
  var CHECKBOX_IDS = {
    showLineNumbers: 'options-linenoscheck',
    showAuthorColors: 'options-colorscheck',
    fadeInactiveAuthorColors: 'options-fadeauthorcheck',
    rtlIsTrue: 'options-rtlcheck',
    showChat: 'options-disablechat',
    alwaysShowChat: 'options-stickychat',
    chatAndUsers: 'options-chatandusers'
  };
  var STRING_KEYS = { padFontFamily: 1, lang: 1, darkMode: 1 };
  function post(payload) {
    try { window.parent.postMessage(payload, ORIGIN); } catch (err) {}
  }
  function readDarkMode() {
    try {
      var saved = window.localStorage.getItem('ep_darkMode');
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch (err) {}
    return CALLE_THEME === 'dark';
  }
  function selectOptions(id) {
    var select = document.getElementById(id);
    if (!select || !select.options) return [];
    var result = [];
    for (var i = 0; i < select.options.length; i++) {
      result.push({ value: select.options[i].value, label: String(select.options[i].textContent || select.options[i].value).trim() });
    }
    return result;
  }
  function readState() {
    try {
      if (!window.pad || typeof window.pad.getEffectivePadOptions !== 'function') return null;
      var effective = window.pad.getEffectivePadOptions() || {};
      var view = effective.view || {};
      var langSelect = document.getElementById('languagemenu');
      return {
        showLineNumbers: view.showLineNumbers !== false,
        showAuthorColors: view.showAuthorColors !== false,
        fadeInactiveAuthorColors: view.fadeInactiveAuthorColors !== false,
        rtlIsTrue: !!view.rtlIsTrue,
        showChat: effective.showChat !== false,
        alwaysShowChat: !!effective.alwaysShowChat,
        chatAndUsers: !!effective.chatAndUsers,
        darkMode: readDarkMode(),
        padFontFamily: typeof view.padFontFamily === 'string' ? view.padFontFamily : '',
        lang: String(effective.lang || (langSelect && langSelect.value) || 'de'),
        fonts: selectOptions('viewfontmenu'),
        languages: selectOptions('languagemenu')
      };
    } catch (err) { return null; }
  }
  function triggerChange(el) {
    if (window.jQuery) window.jQuery(el).trigger('change');
    else el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function applyValue(key, value) {
    try {
      if (key === 'darkMode') {
        var wantDark = !!value;
        try { window.localStorage.setItem('ep_darkMode', wantDark ? 'true' : 'false'); } catch (err) {}
        var darkBox = document.getElementById('options-darkmode');
        if (darkBox) { darkBox.checked = wantDark; triggerChange(darkBox); }
        return true;
      }
      if (key === 'lang') {
        if (!window.pad || typeof window.pad.setMyViewLanguage !== 'function') return false;
        var lang = String(value || '');
        window.pad.setMyViewLanguage(lang);
        if (typeof window.pad.applyLanguage === 'function') window.pad.applyLanguage(lang);
        var langSelect = document.getElementById('languagemenu');
        if (langSelect) langSelect.value = lang;
        return true;
      }
      if (!window.pad || typeof window.pad.setMyViewOption !== 'function') return false;
      if (key === 'padFontFamily') {
        var font = String(value || '');
        window.pad.setMyViewOption('padFontFamily', font);
        var fontSelect = document.getElementById('viewfontmenu');
        if (fontSelect) fontSelect.value = font;
        return true;
      }
      if (!Object.prototype.hasOwnProperty.call(CHECKBOX_IDS, key)) return false;
      var enabled = !!value;
      window.pad.setMyViewOption(key, enabled);
      var checkbox = document.getElementById(CHECKBOX_IDS[key]);
      if (checkbox) checkbox.checked = key === 'showChat' ? !enabled : enabled;
      return true;
    } catch (err) { return false; }
  }
  var socketWatched = false;
  function watchSocket() {
    if (!window.pad) return false;
    var sock = window.pad.socket;
    if (!socketWatched && sock && typeof sock.on === 'function') {
      socketWatched = true;
      sock.on('disconnect', function (reason) {
        post({ source: 'calle-pad', type: 'pad-disconnected', reason: String(reason || '') });
      });
    }
    return socketWatched;
  }
  function announce() {
    var view = window.pad && typeof window.pad.getEffectivePadOptions === 'function';
    if (!view) return false;
    for (var key in pending) {
      if (Object.prototype.hasOwnProperty.call(pending, key) && applyValue(key, pending[key])) delete pending[key];
    }
    var state = readState();
    if (!state) return false;
    post({ source: 'calle-pad', type: 'view-state', state: state });
    return true;
  }
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== ORIGIN) return;
    var data = event.data;
    if (!data || data.source !== 'calle-notes-parent') return;
    if (data.type === 'get-view') { announce(); return; }
    if (data.type === 'set-view' && data.key) {
      var key = String(data.key);
      if (!Object.prototype.hasOwnProperty.call(CHECKBOX_IDS, key) && !Object.prototype.hasOwnProperty.call(STRING_KEYS, key)) return;
      var value = key === 'padFontFamily' || key === 'lang' ? String(data.value || '') : !!data.value;
      if (applyValue(key, value)) announce();
      else pending[key] = value;
    }
  });
  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    var watched = watchSocket();
    if ((announce() && watched) || tries >= 120) clearInterval(timer);
  }, 250);
  window.addEventListener('load', function () { setTimeout(function () { watchSocket(); announce(); }, 150); });
})();
</script>`;
}

export function transformEtherpadPadHtml(
  html: string,
  options: { theme: 'light' | 'dark'; accent: string; title?: string; readOnly?: boolean },
): string {
  let result = html;
  const htmlTag = /<html\b[^>]*>/i.exec(result);
  if (htmlTag) {
    const original = htmlTag[0];
    let classes = /\bclass="([^"]*)"/i.exec(original)?.[1] || 'pad';
    if (options.theme === 'dark') {
      classes = classes.replace(/\b(super-light|light)-(toolbar|editor|background)\b/g, 'dark-$2');
      for (const variant of ['dark-toolbar', 'dark-editor', 'dark-background']) {
        if (!classes.split(/\s+/).includes(variant)) classes += ` ${variant}`;
      }
    }
    if (!classes.split(/\s+/).includes('full-width-editor')) classes += ' full-width-editor';
    const updatedTag = /\bclass="[^"]*"/i.test(original)
      ? original.replace(/\bclass="[^"]*"/i, `class="${classes.trim()}"`)
      : original.replace(/>$/, ` class="${classes.trim()}">`);
    result = result.replace(original, updatedTag);
  }
  result = result.replace(/<link\s+rel=["']manifest["'][^>]*>\s*/gi, '');
  const title = options.title?.trim() ? `${options.title.trim()} – calle` : 'Notiz – calle';
  result = result.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  const accent = /^#[0-9a-f]{6}$/i.test(options.accent) ? options.accent : '#f42b6a';
  const readOnly = Boolean(options.readOnly);
  const style = notesPadCss(options.theme, accent, readOnly);
  const headInjection = `${style}${readOnly ? notesReadOnlyScript() : ''}`;
  if (/<\/head>/i.test(result)) result = result.replace(/<\/head>/i, `${headInjection}</head>`);
  else result = `${headInjection}${result}`;
  const frameScript = `${notesFrameThemeScript(options.theme, accent)}${notesPadSettingsScript(options.theme)}`;
  if (/<\/body>/i.test(result)) result = result.replace(/<\/body>/i, `${frameScript}</body>`);
  else result = `${result}${frameScript}`;
  return result;
}
