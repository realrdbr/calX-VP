import crypto from 'node:crypto';
import type express from 'express';
import { dbGetCourses, dbGetUser, dbGetUserCourseIds, dbGetUsersWithCourses } from './db';
import { resolveUserFeatures } from './userFeatures';
import {
  createEtherpadNoteDocument,
  createEtherpadSession,
  deleteEtherpadNoteDocument,
  deleteEtherpadSession,
  ensureEtherpadSessionForNote,
  ensureEtherpadSessionsForUser,
  EtherpadError,
  getEtherpadReadOnlyPadId,
} from './etherpad';
import { closeNotesPadNonOwnerSockets } from './notesPadConnections';
import {
  SHARED_NOTES_LIMIT,
  notesAcceptInvite,
  notesAddMember,
  notesAllowUser,
  notesCountOwned,
  notesCreate,
  notesCreateGuest,
  notesCreateInvite,
  notesDeclineInvite,
  notesDelete,
  notesDeleteInvite,
  notesFindByInviteToken,
  notesGetGuestById,
  notesGetGuestByTokenHash,
  notesGetInvite,
  notesGetMember,
  notesGetNote,
  notesIsUserKicked,
  notesKickUser,
  notesListBlockedGuests,
  notesListForUser,
  notesListGuests,
  notesListKickedUsers,
  notesListMembers,
  notesListOwnedBy,
  notesListPendingInvitesForNote,
  notesListPendingInvitesForUser,
  notesPurgeUser,
  notesRegenerateInviteToken,
  notesRemoveMember,
  notesSetGuestBlocked,
  notesSetGuestSession,
  notesTouchGuest,
  notesTouchMember,
  notesUpdateGuestName,
  notesUpdateSettings,
  notesUpdateTitle,
  type SharedNoteGuest,
  type SharedNoteRecord,
} from './notesStore';

const NOTE_ID_PATTERN = /^[a-f0-9]{32}$/;
const NOTE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,96}$/;
const GUEST_NAME_MIN = 2;
const GUEST_NAME_MAX = 32;
const GUEST_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export const NOTES_GUEST_COOKIE = 'calle_notes_guest';

export function notesGuestTokenFromCookieHeader(cookieHeader?: string | null): string {
  for (const part of (cookieHeader ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== NOTES_GUEST_COOKIE) continue;
    const raw = part.slice(index + 1).trim();
    let token: string;
    try {
      token = decodeURIComponent(raw);
    } catch {
      token = raw;
    }
    return token.length >= 16 && token.length <= 128 ? token : '';
  }
  return '';
}

export function notesGuestTokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function notesGuestCookie(token: string, maxAgeSeconds = GUEST_COOKIE_MAX_AGE_SECONDS): string {
  const secure = (process.env.COOKIE_SECURE || 'true').toLowerCase() === 'true'
    || process.env.CALENDAR_PUBLIC_URL?.startsWith('https://');
  return `${NOTES_GUEST_COOKIE}=${encodeURIComponent(token)}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function authenticatedUsername(req: express.Request): string {
  return String((req as any).authenticatedUser || '').toLowerCase();
}

function cleanTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title || title.length > 80) return null;
  return title;
}

function cleanGuestName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.replace(/\s+/g, ' ').trim();
  if (name.length < GUEST_NAME_MIN || name.length > GUEST_NAME_MAX) return null;
  if (/[\u0000-\u001f\u007f<>]/.test(name)) return null;
  return name;
}

function isInvitableStatus(status: string): boolean {
  return status !== 'BLOCKED' && status !== 'READ_ONLY';
}

function errorResponse(res: express.Response, error: unknown, fallback: string): void {
  console.error('[Notes]', error);
  if (res.headersSent) return;
  if (error instanceof EtherpadError) {
    res.status(503).json({ error: 'Notizen sind gerade nicht erreichbar. Bitte versuche es gleich noch einmal.' });
    return;
  }
  res.status(500).json({ error: fallback });
}

async function noteDetail(
  note: SharedNoteRecord,
  username: string,
  isOwner: boolean,
  viewerRole: 'owner' | 'member' | 'guest' = isOwner ? 'owner' : 'member',
) {
  const [members, guests, pendingInvites, kickedUsers, blockedGuests] = await Promise.all([
    notesListMembers(note.id),
    notesListGuests(note.id),
    isOwner ? notesListPendingInvitesForNote(note.id) : Promise.resolve([]),
    isOwner ? notesListKickedUsers(note.id) : Promise.resolve([]),
    isOwner ? notesListBlockedGuests(note.id) : Promise.resolve([]),
  ]);
  const allMembers = [...members, ...guests].sort((a, b) => {
    if (a.role === 'owner' && b.role !== 'owner') return -1;
    if (b.role === 'owner' && a.role !== 'owner') return 1;
    return a.addedAt.localeCompare(b.addedAt);
  });
  let etherpadReadOnlyPadId: string | undefined;
  if (note.editLocked && !isOwner) {
    try {
      etherpadReadOnlyPadId = await getEtherpadReadOnlyPadId(note.etherpadPadId);
    } catch (error) {
      console.warn('[Notes] Lese-ID konnte nicht ermittelt werden:', (error as Error).message);
    }
  }
  return {
    id: note.id,
    title: note.title,
    owner: note.owner,
    isOwner,
    role: viewerRole,
    etherpadPadId: note.etherpadPadId,
    etherpadReadOnlyPadId,
    editLocked: note.editLocked,
    linkEnabled: note.linkEnabled,
    memberCount: allMembers.length,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    members: allMembers,
    pendingInvites,
    kickedUsers,
    blockedGuests,
    inviteToken: isOwner ? note.inviteToken : undefined,
    invitePath: isOwner ? `/notes?join=${encodeURIComponent(note.inviteToken)}` : undefined,
  };
}

export function registerNotesRoutes(app: express.Express, requireWriteAuth: express.RequestHandler): void {
  const wrap = (handler: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
    (req, res) => {
      void handler(req, res).catch(error => errorResponse(res, error, 'Notizen konnten nicht geladen werden.'));
    };

  const requireOwnedNote = async (req: express.Request, res: express.Response) => {
    const noteId = String(req.params.id || '');
    if (!NOTE_ID_PATTERN.test(noteId)) {
      res.status(404).json({ error: 'Notiz nicht gefunden.' });
      return null;
    }
    const user = authenticatedUsername(req);
    const note = await notesGetNote(noteId);
    if (!note) {
      res.status(404).json({ error: 'Notiz nicht gefunden.' });
      return null;
    }
    const member = await notesGetMember(noteId, user);
    if (!member) {
      res.status(404).json({ error: 'Notiz nicht gefunden oder kein Zugriff.' });
      return null;
    }
    if (note.owner !== user) {
      res.status(403).json({ error: 'Nur die Person, die die Notiz erstellt hat, kann das machen.' });
      return null;
    }
    return { note, user };
  };

  app.get('/api/notes', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    await ensureEtherpadSessionsForUser(user);
    const [notes, ownedCount, requesterCourses, catalog, allUsers] = await Promise.all([
      notesListForUser(user),
      notesCountOwned(user),
      dbGetUserCourseIds(user),
      dbGetCourses(),
      dbGetUsersWithCourses(),
    ]);
    const invitable = allUsers.filter(entry => entry.username !== user && isInvitableStatus(entry.status));
    const catalogById = new Map(catalog.map(course => [course.id, course]));
    const catalogOrder = new Map(catalog.map((course, index) => [course.id, index]));
    const courseIds = Array.from(new Set((requesterCourses || []).map((id: string) => id === 'Chor' ? 'CHO' : id)));
    const courses = courseIds
      .map((id: string) => {
        const info = catalogById.get(id);
        return {
          id,
          name: info?.name || id,
          teacher: info?.teacher || '',
          type: info?.type || '',
          memberCount: invitable.filter(entry => entry.courses.includes(id)).length,
        };
      })
      .sort((a, b) => (catalogOrder.get(a.id) ?? 999) - (catalogOrder.get(b.id) ?? 999));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ notes, ownedCount, limit: SHARED_NOTES_LIMIT, courses });
  }));

  app.get('/api/notes/invitations', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    const invitations = await notesListPendingInvitesForUser(user);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ invitations });
  }));

  app.post('/api/notes/invitations/:id/accept', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    const inviteId = Number.parseInt(String(req.params.id || ''), 10);
    if (!Number.isSafeInteger(inviteId) || inviteId <= 0) return res.status(404).json({ error: 'Einladung nicht mehr verfügbar.' });
    const invite = await notesGetInvite(inviteId);
    if (!invite || invite.toUser !== user) return res.status(404).json({ error: 'Einladung nicht mehr verfügbar.' });
    const note = await notesGetNote(invite.noteId);
    if (!note) return res.status(404).json({ error: 'Diese Notiz existiert nicht mehr.' });
    const existing = await notesGetMember(note.id, user);
    let sessionId = existing?.etherpadSessionId || null;
    if (!sessionId) sessionId = await createEtherpadSession(user, note.etherpadGroupId);
    const noteId = await notesAcceptInvite(inviteId, user, sessionId, invite.fromUser);
    if (!noteId) return res.status(404).json({ error: 'Einladung nicht mehr verfügbar.' });
    await notesTouchMember(noteId, user);
    res.json({ success: true, noteId, title: note.title });
  }));

  app.post('/api/notes/invitations/:id/decline', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    const inviteId = Number.parseInt(String(req.params.id || ''), 10);
    if (!Number.isSafeInteger(inviteId) || inviteId <= 0) return res.status(404).json({ error: 'Einladung nicht mehr verfügbar.' });
    await notesDeclineInvite(inviteId, user);
    res.json({ success: true });
  }));

  app.post('/api/notes/join', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!NOTE_TOKEN_PATTERN.test(token)) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    const note = await notesFindByInviteToken(token);
    if (!note) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    const existing = await notesGetMember(note.id, user);
    if (existing) {
      await notesTouchMember(note.id, user);
      return res.json({ success: true, noteId: note.id, title: note.title, joined: false });
    }
    if (await notesIsUserKicked(note.id, user)) {
      return res.status(403).json({ error: 'Du wurdest aus dieser Notiz entfernt.' });
    }
    if (!note.linkEnabled) {
      return res.status(403).json({ error: 'Der Einladungslink ist derzeit deaktiviert.' });
    }
    const sessionId = await createEtherpadSession(user, note.etherpadGroupId);
    await notesAddMember(note.id, user, 'member', note.owner, sessionId);
    await notesDeleteInvite(note.id, user);
    await notesTouchMember(note.id, user);
    res.json({ success: true, noteId: note.id, title: note.title, joined: true });
  }));

  const guestFromRequest = async (req: express.Request): Promise<SharedNoteGuest | null> => {
    const token = notesGuestTokenFromCookieHeader(req.headers.cookie);
    if (!token) return null;
    return notesGetGuestByTokenHash(notesGuestTokenHash(token));
  };

  const ownerCanUseNotes = async (ownerUsername: string): Promise<boolean> => {
    const owner = await dbGetUser(ownerUsername);
    if (!owner || owner.status === 'BLOCKED') return false;
    const features = owner.features ?? resolveUserFeatures(null, { vpOnly: owner.vpOnly === true || owner.status === 'VP_ONLY' });
    return features.notes;
  };

  const ensureGuestSession = async (guest: SharedNoteGuest, note: SharedNoteRecord): Promise<string> => {
    if (guest.etherpadSessionId) return guest.etherpadSessionId;
    const sessionId = await createEtherpadSession(`guest-${guest.id}`, note.etherpadGroupId, guest.displayName);
    await notesSetGuestSession(guest.id, sessionId);
    guest.etherpadSessionId = sessionId;
    return sessionId;
  };

  app.get('/api/notes/guest/invite/:token', wrap(async (req, res) => {
    const token = String(req.params.token || '');
    res.setHeader('Cache-Control', 'no-store');
    if (!NOTE_TOKEN_PATTERN.test(token)) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    const note = await notesFindByInviteToken(token);
    if (!note) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    if (!(await ownerCanUseNotes(note.owner))) return res.status(404).json({ error: 'Diese Notiz ist derzeit nicht verfügbar.' });
    const guest = await guestFromRequest(req);
    if (guest && guest.noteId === note.id) {
      if (guest.blocked) return res.status(403).json({ error: 'Du wurdest aus dieser Notiz entfernt.' });
      return res.json({ noteId: note.id, title: note.title, owner: note.owner, joined: true, displayName: guest.displayName });
    }
    if (!note.linkEnabled) return res.status(403).json({ error: 'Der Einladungslink ist derzeit deaktiviert.' });
    res.json({ title: note.title, owner: note.owner, joined: false });
  }));

  app.post('/api/notes/guest/join', wrap(async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!NOTE_TOKEN_PATTERN.test(token)) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    const note = await notesFindByInviteToken(token);
    if (!note) return res.status(404).json({ error: 'Dieser Einladungslink ist ungültig oder wurde erneuert.' });
    if (!(await ownerCanUseNotes(note.owner))) return res.status(404).json({ error: 'Diese Notiz ist derzeit nicht verfügbar.' });
    const displayName = cleanGuestName(req.body?.displayName);
    if (!displayName) return res.status(400).json({ error: `Bitte gib einen Namen mit ${GUEST_NAME_MIN} bis ${GUEST_NAME_MAX} Zeichen ein.` });
    let guest = await guestFromRequest(req);
    let cookieToken = '';
    if (guest && guest.noteId === note.id) {
      if (guest.blocked) return res.status(403).json({ error: 'Du wurdest aus dieser Notiz entfernt.' });
      await notesUpdateGuestName(guest.id, displayName);
      guest.displayName = displayName;
    } else {
      if (!note.linkEnabled) return res.status(403).json({ error: 'Der Einladungslink ist derzeit deaktiviert.' });
      const id = crypto.randomBytes(16).toString('hex');
      cookieToken = crypto.randomBytes(32).toString('base64url');
      const sessionId = await createEtherpadSession(`guest-${id}`, note.etherpadGroupId, displayName);
      guest = await notesCreateGuest({
        id,
        noteId: note.id,
        displayName,
        tokenHash: notesGuestTokenHash(cookieToken),
        etherpadSessionId: sessionId,
      });
    }
    await ensureGuestSession(guest, note);
    await notesTouchGuest(guest.id);
    if (cookieToken) res.setHeader('Set-Cookie', notesGuestCookie(cookieToken));
    res.json({ success: true, noteId: note.id, title: note.title, owner: note.owner, displayName, joined: true });
  }));

  app.get('/api/notes/guest/notes/:noteId', wrap(async (req, res) => {
    const noteId = String(req.params.noteId || '');
    if (!NOTE_ID_PATTERN.test(noteId)) return res.status(404).json({ error: 'Notiz nicht gefunden.' });
    const guest = await guestFromRequest(req);
    if (!guest) return res.status(401).json({ error: 'Bitte tritt über den Einladungslink bei.' });
    if (guest.noteId !== noteId) return res.status(404).json({ error: 'Notiz nicht gefunden oder kein Zugriff.' });
    if (guest.blocked) {
      return res.status(403).json({ error: 'Du wurdest aus dieser Notiz entfernt.' });
    }
    const note = await notesGetNote(noteId);
    if (!note) return res.status(404).json({ error: 'Diese Notiz existiert nicht mehr.' });
    if (!(await ownerCanUseNotes(note.owner))) return res.status(404).json({ error: 'Diese Notiz ist derzeit nicht verfügbar.' });
    await ensureGuestSession(guest, note);
    await notesTouchGuest(guest.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...await noteDetail(note, guest.displayName, false, 'guest'), guest: { displayName: guest.displayName } });
  }));

  app.post('/api/notes', requireWriteAuth, wrap(async (req, res) => {
    const user = authenticatedUsername(req);
    const title = cleanTitle(req.body?.title);
    if (!title) return res.status(400).json({ error: 'Bitte gib einen Titel mit höchstens 80 Zeichen ein.' });
    const ownedCount = await notesCountOwned(user);
    if (ownedCount >= SHARED_NOTES_LIMIT) {
      return res.status(409).json({
        error: `Du hast bereits ${SHARED_NOTES_LIMIT} geteilte Notizen. Lösche zuerst eine Notiz, um eine neue zu erstellen.`,
      });
    }
    const noteId = crypto.randomBytes(16).toString('hex');
    const inviteToken = crypto.randomBytes(24).toString('base64url');
    const document = await createEtherpadNoteDocument(noteId, '');
    let sessionId: string;
    try {
      sessionId = await createEtherpadSession(user, document.groupID);
    } catch (error) {
      await deleteEtherpadNoteDocument(document.groupID);
      throw error;
    }
    let note: SharedNoteRecord;
    try {
      note = await notesCreate({
        id: noteId,
        title,
        owner: user,
        etherpadGroupId: document.groupID,
        etherpadPadId: document.padID,
        inviteToken,
      }, sessionId);
    } catch (error) {
      await deleteEtherpadNoteDocument(document.groupID);
      throw error;
    }
    res.status(201).json(await noteDetail(note, user, true));
  }));

  app.get('/api/notes/:id', requireWriteAuth, wrap(async (req, res) => {
    const noteId = String(req.params.id || '');
    if (!NOTE_ID_PATTERN.test(noteId)) return res.status(404).json({ error: 'Notiz nicht gefunden.' });
    const user = authenticatedUsername(req);
    const note = await notesGetNote(noteId);
    if (!note) return res.status(404).json({ error: 'Notiz nicht gefunden.' });
    const member = await notesGetMember(noteId, user);
    if (!member) return res.status(404).json({ error: 'Notiz nicht gefunden oder kein Zugriff.' });
    await ensureEtherpadSessionForNote(user, note);
    await notesTouchMember(noteId, user);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await noteDetail(note, user, note.owner === user));
  }));

  app.patch('/api/notes/:id', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const title = cleanTitle(req.body?.title);
    if (!title) return res.status(400).json({ error: 'Bitte gib einen Titel mit höchstens 80 Zeichen ein.' });
    await notesUpdateTitle(owned.note.id, title);
    res.json({ success: true, title });
  }));

  app.patch('/api/notes/:id/settings', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const patch: { editLocked?: boolean; linkEnabled?: boolean } = {};
    if (typeof req.body?.editLocked === 'boolean') patch.editLocked = req.body.editLocked;
    if (typeof req.body?.linkEnabled === 'boolean') patch.linkEnabled = req.body.linkEnabled;
    if (!Object.keys(patch).length) {
      return res.status(400).json({ error: 'Keine Einstellung zum Speichern angegeben.' });
    }
    await notesUpdateSettings(owned.note.id, patch);
    if (patch.editLocked === true) closeNotesPadNonOwnerSockets(owned.note.etherpadPadId);
    const updated = await notesGetNote(owned.note.id) || owned.note;
    res.json(await noteDetail(updated, owned.user, true));
  }));

  app.delete('/api/notes/:id', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    await deleteEtherpadNoteDocument(owned.note.etherpadGroupId);
    await notesDelete(owned.note.id);
    res.json({ success: true });
  }));

  app.post('/api/notes/:id/invite', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const { note, user } = owned;

    if (typeof req.body?.courseId === 'string' && req.body.courseId.trim()) {
      const courseId = req.body.courseId.trim();
      const ownCourses = (await dbGetUserCourseIds(user)).map((id: string) => id === 'Chor' ? 'CHO' : id);
      if (!ownCourses.includes(courseId)) return res.status(403).json({ error: 'Du bist nicht in diesem Kurs.' });
      const allUsers = await dbGetUsersWithCourses();
      const recipients = allUsers.filter(entry =>
        entry.username !== user
        && isInvitableStatus(entry.status)
        && entry.courses.includes(courseId));
      let invitedCount = 0;
      let alreadyMemberCount = 0;
      let alreadyInvitedCount = 0;
      for (const recipient of recipients) {
        const result = await notesCreateInvite(note.id, user, recipient.username);
        if (result === 'created') invitedCount += 1;
        else if (result === 'member') alreadyMemberCount += 1;
        else alreadyInvitedCount += 1;
      }
      const course = (await dbGetCourses()).find(entry => entry.id === courseId);
      const courseLabel = course?.name || courseId;
      let message: string;
      if (!recipients.length) message = `Im Kurs ${courseLabel} sind keine weiteren Personen, die eingeladen werden können.`;
      else if (!invitedCount) message = alreadyMemberCount && !alreadyInvitedCount
        ? `Alle Personen aus ${courseLabel} sind bereits Mitglied.`
        : `Alle Personen aus ${courseLabel} wurden bereits eingeladen.`;
      else message = `Einladung an ${invitedCount} ${invitedCount === 1 ? 'Person' : 'Personen'} aus ${courseLabel} gesendet.`;
      return res.json({ success: true, invitedCount, alreadyMemberCount, alreadyInvitedCount, message });
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    if (!username || !/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)) {
      return res.status(400).json({ error: 'Bitte gib einen gültigen Benutzernamen ein.' });
    }
    if (username === user) return res.status(400).json({ error: 'Du kannst dich nicht selbst einladen.' });
    const target = await dbGetUser(username);
    if (!target) {
      return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    }
    if (target.status === 'BLOCKED') return res.status(400).json({ error: 'Dieser Account ist gesperrt.' });
    if (target.status === 'READ_ONLY') return res.status(400).json({ error: 'Dieser Account hat nur Leserechte.' });
    const result = await notesCreateInvite(note.id, user, username);
    if (result === 'member') return res.status(409).json({ error: 'Diese Person ist bereits Mitglied.' });
    if (result === 'exists') return res.status(409).json({ error: 'Diese Person wurde bereits eingeladen.' });
    if (result === 'created') await notesAllowUser(note.id, username);
    res.json({ success: true, invited: username, message: `Einladung an ${username} gesendet.` });
  }));

  app.post('/api/notes/:id/invite-link/regenerate', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const inviteToken = crypto.randomBytes(24).toString('base64url');
    await notesRegenerateInviteToken(owned.note.id, inviteToken);
    res.json({ success: true, inviteToken, invitePath: `/notes?join=${encodeURIComponent(inviteToken)}` });
  }));

  app.delete('/api/notes/:id/members/:username', requireWriteAuth, wrap(async (req, res) => {
    const noteId = String(req.params.id || '');
    if (!NOTE_ID_PATTERN.test(noteId)) return res.status(404).json({ error: 'Notiz nicht gefunden.' });
    const user = authenticatedUsername(req);
    const target = String(req.params.username || '').trim().toLowerCase();
    const note = await notesGetNote(noteId);
    if (!note) return res.status(404).json({ error: 'Notiz nicht gefunden.' });
    const actor = await notesGetMember(noteId, user);
    if (!actor) return res.status(404).json({ error: 'Notiz nicht gefunden oder kein Zugriff.' });
    if (note.owner !== user && user !== target) {
      return res.status(403).json({ error: 'Du kannst nur die Notiz verlassen.' });
    }
    if (user === note.owner && target === note.owner) {
      return res.status(400).json({ error: 'Die Person, die die Notiz erstellt hat, kann nicht entfernt werden.' });
    }
    if (note.owner === target && user !== target) {
      return res.status(400).json({ error: 'Die Person, die die Notiz erstellt hat, kann nicht entfernt werden.' });
    }
    const targetMember = await notesGetMember(noteId, target);
    if (!targetMember) return res.status(404).json({ error: 'Mitglied nicht gefunden.' });
    if (user === note.owner && target !== user) await notesKickUser(noteId, target);
    await notesRemoveMember(noteId, target);
    await deleteEtherpadSession(targetMember.etherpadSessionId);
    res.json({ success: true });
  }));

  app.patch('/api/notes/:id/guests/:guestId', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const guestId = String(req.params.guestId || '');
    if (!NOTE_ID_PATTERN.test(guestId)) return res.status(404).json({ error: 'Gast nicht gefunden.' });
    const guest = await notesGetGuestById(guestId);
    if (!guest || guest.noteId !== owned.note.id) return res.status(404).json({ error: 'Gast nicht gefunden.' });
    if (typeof req.body?.blocked !== 'boolean') return res.status(400).json({ error: 'Ungültige Einstellung.' });
    if (req.body.blocked && guest.etherpadSessionId) await deleteEtherpadSession(guest.etherpadSessionId);
    await notesSetGuestBlocked(owned.note.id, guestId, req.body.blocked);
    const updated = await notesGetNote(owned.note.id) || owned.note;
    res.json(await noteDetail(updated, owned.user, true));
  }));

  app.delete('/api/notes/:id/kicked/:username', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const target = String(req.params.username || '').trim().toLowerCase();
    const removed = await notesAllowUser(owned.note.id, target);
    if (!removed) return res.status(404).json({ error: 'Person war nicht entfernt.' });
    const updated = await notesGetNote(owned.note.id) || owned.note;
    res.json(await noteDetail(updated, owned.user, true));
  }));

  app.delete('/api/notes/:id/invites/:username', requireWriteAuth, wrap(async (req, res) => {
    const owned = await requireOwnedNote(req, res);
    if (!owned) return;
    const target = String(req.params.username || '').trim().toLowerCase();
    const removed = await notesDeleteInvite(owned.note.id, target);
    if (!removed) return res.status(404).json({ error: 'Einladung nicht gefunden.' });
    res.json({ success: true });
  }));
}

export async function cleanupNotesForDeletedUser(username: string): Promise<void> {
  try {
    const owned = await notesListOwnedBy(username);
    for (const note of owned) {
      await deleteEtherpadNoteDocument(note.etherpadGroupId);
      await notesDelete(note.id);
    }
    await notesPurgeUser(username);
  } catch (error) {
    console.warn('[Notes] Aufräumen für gelöschtes Konto fehlgeschlagen:', (error as Error).message);
  }
}
