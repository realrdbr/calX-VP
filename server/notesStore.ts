import { getDbPool } from './db';

export const SHARED_NOTES_LIMIT = 5;

export interface SharedNoteRecord {
  id: string;
  title: string;
  owner: string;
  etherpadGroupId: string;
  etherpadPadId: string;
  inviteToken: string;
  editLocked: boolean;
  linkEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SharedNoteMember {
  noteId: string;
  username: string;
  role: 'owner' | 'member';
  addedBy: string | null;
  addedAt: string;
  etherpadSessionId: string | null;
  lastOpenedAt: string | null;
}

export interface NoteSummary {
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

export interface NoteInvitation {
  id: number;
  noteId: string;
  title: string;
  from: string;
  createdAt: string;
}

export interface NotePendingInvite {
  id: number;
  username: string;
  createdAt: string;
}

export interface NoteMemberView {
  username: string;
  role: 'owner' | 'member' | 'guest';
  guestId?: string;
  addedAt: string;
}

export interface NoteKickedUser {
  username: string;
  removedAt: string;
}

export interface NoteBlockedGuest {
  id: string;
  displayName: string;
  blockedAt: string | null;
}

export interface SharedNoteGuest {
  id: string;
  noteId: string;
  displayName: string;
  blocked: boolean;
  blockedAt: string | null;
  etherpadSessionId: string | null;
  createdAt: string;
  lastOpenedAt: string | null;
}

const memoryNotes = new Map<string, SharedNoteRecord>();
const memoryMembers = new Map<string, Map<string, SharedNoteMember>>();
const memoryInvites = new Map<number, { id: number; noteId: string; fromUser: string; toUser: string; createdAt: string }>();
const memoryGuests = new Map<string, SharedNoteGuest & { tokenHash: string }>();
const memoryKicked = new Map<string, Map<string, string>>();
let memoryInviteSequence = 1;

function nowIso(): string {
  return new Date().toISOString();
}

function parseRole(value: unknown): 'owner' | 'member' {
  return value === 'owner' ? 'owner' : 'member';
}

function mapNoteRow(row: any): SharedNoteRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    owner: String(row.owner).toLowerCase(),
    etherpadGroupId: String(row.etherpad_group_id),
    etherpadPadId: String(row.etherpad_pad_id),
    inviteToken: String(row.invite_token),
    editLocked: Boolean(Number(row.edit_locked)),
    linkEnabled: row.link_enabled === undefined || row.link_enabled === null ? true : Boolean(Number(row.link_enabled)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMemberRow(row: any): SharedNoteMember {
  return {
    noteId: String(row.note_id),
    username: String(row.username).toLowerCase(),
    role: parseRole(row.role),
    addedBy: row.added_by ? String(row.added_by).toLowerCase() : null,
    addedAt: String(row.added_at),
    etherpadSessionId: row.etherpad_session_id ? String(row.etherpad_session_id) : null,
    lastOpenedAt: row.last_opened_at ? String(row.last_opened_at) : null,
  };
}

function mapGuestRow(row: any): SharedNoteGuest & { tokenHash: string } {
  return {
    id: String(row.id),
    noteId: String(row.note_id),
    tokenHash: String(row.token_hash),
    displayName: String(row.display_name),
    blocked: Boolean(Number(row.blocked)),
    blockedAt: row.blocked_at ? String(row.blocked_at) : null,
    etherpadSessionId: row.etherpad_session_id ? String(row.etherpad_session_id) : null,
    createdAt: String(row.created_at),
    lastOpenedAt: row.last_opened_at ? String(row.last_opened_at) : null,
  };
}

async function dropLegacyUserForeignKeys(pool: NonNullable<ReturnType<typeof getDbPool>>, table: string): Promise<void> {
  try {
    const [rows]: any = await pool.query(
      `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME = 'users'`,
      [table],
    );
    for (const row of rows) {
      const name = String(row.name || '').replace(/`/g, '');
      if (!name) continue;
      await pool.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${name}\``);
    }
  } catch (error) {
    console.warn('[Notes] Legacy-Fremdschlüssel konnten nicht entfernt werden:', (error as Error).message);
  }
}

async function ensureColumn(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  try {
    const [rows]: any = await pool.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column],
    );
    if (rows.length) return;
    await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  } catch (error) {
    console.warn(`[Notes] Spalte ${table}.${column} konnte nicht ergänzt werden:`, (error as Error).message);
  }
}

export async function initNotesSchema(): Promise<void> {
  const pool = getDbPool();
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shared_notes (
      id CHAR(32) NOT NULL PRIMARY KEY,
      title VARCHAR(120) NOT NULL,
      owner VARCHAR(64) NOT NULL,
      etherpad_group_id VARCHAR(128) NOT NULL,
      etherpad_pad_id VARCHAR(255) NOT NULL,
      invite_token VARCHAR(96) NOT NULL,
      edit_locked TINYINT(1) NOT NULL DEFAULT 0,
      link_enabled TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uniq_shared_notes_invite_token (invite_token),
      INDEX idx_shared_notes_owner (owner)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await ensureColumn(pool, 'shared_notes', 'edit_locked', 'TINYINT(1) NOT NULL DEFAULT 0');
  await ensureColumn(pool, 'shared_notes', 'link_enabled', 'TINYINT(1) NOT NULL DEFAULT 1');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shared_note_members (
      note_id CHAR(32) NOT NULL,
      username VARCHAR(64) NOT NULL,
      role VARCHAR(16) NOT NULL DEFAULT 'member',
      added_by VARCHAR(64) DEFAULT NULL,
      added_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      etherpad_session_id VARCHAR(128) DEFAULT NULL,
      last_opened_at DATETIME(3) DEFAULT NULL,
      PRIMARY KEY (note_id, username),
      INDEX idx_shared_note_members_user (username),
      CONSTRAINT fk_shared_note_members_note FOREIGN KEY (note_id) REFERENCES shared_notes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shared_note_invites (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      note_id CHAR(32) NOT NULL,
      from_user VARCHAR(64) NOT NULL,
      to_user VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uniq_shared_note_invite (note_id, to_user),
      INDEX idx_shared_note_invites_to (to_user),
      CONSTRAINT fk_shared_note_invites_note FOREIGN KEY (note_id) REFERENCES shared_notes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shared_note_guests (
      id CHAR(32) NOT NULL PRIMARY KEY,
      note_id CHAR(32) NOT NULL,
      token_hash CHAR(64) NOT NULL,
      display_name VARCHAR(40) NOT NULL,
      blocked TINYINT(1) NOT NULL DEFAULT 0,
      blocked_at DATETIME(3) DEFAULT NULL,
      etherpad_session_id VARCHAR(128) DEFAULT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_opened_at DATETIME(3) DEFAULT NULL,
      UNIQUE KEY uniq_shared_note_guest_token (token_hash),
      INDEX idx_shared_note_guests_note (note_id),
      CONSTRAINT fk_shared_note_guests_note FOREIGN KEY (note_id) REFERENCES shared_notes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await ensureColumn(pool, 'shared_note_guests', 'blocked', 'TINYINT(1) NOT NULL DEFAULT 0');
  await ensureColumn(pool, 'shared_note_guests', 'blocked_at', 'DATETIME(3) DEFAULT NULL');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shared_note_kicked_users (
      note_id CHAR(32) NOT NULL,
      username VARCHAR(64) NOT NULL,
      removed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (note_id, username),
      CONSTRAINT fk_shared_note_kicked_note FOREIGN KEY (note_id) REFERENCES shared_notes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await dropLegacyUserForeignKeys(pool, 'shared_notes');
  await dropLegacyUserForeignKeys(pool, 'shared_note_members');
  await dropLegacyUserForeignKeys(pool, 'shared_note_invites');
}

export async function notesListForUser(username: string): Promise<NoteSummary[]> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT n.id, n.title, n.owner,
        DATE_FORMAT(n.created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(n.updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at,
        m.role,
        (SELECT COUNT(*) FROM shared_note_members mm WHERE mm.note_id = n.id) AS member_count,
        (SELECT COUNT(*) FROM shared_note_invites ii WHERE ii.note_id = n.id) AS pending_invites
       FROM shared_notes n
       JOIN shared_note_members m ON m.note_id = n.id AND m.username = ?
       ORDER BY (n.owner = ?) DESC, COALESCE(m.last_opened_at, m.added_at) DESC, n.created_at DESC`,
      [user, user]
    );
    return rows.map((row: any) => {
      const owner = String(row.owner).toLowerCase();
      const role = parseRole(row.role);
      return {
        id: String(row.id),
        title: String(row.title),
        owner,
        role,
        isOwner: owner === user,
        memberCount: Number(row.member_count) || 0,
        pendingInvites: Number(row.pending_invites) || 0,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    });
  }

  const result: NoteSummary[] = [];
  for (const note of memoryNotes.values()) {
    const member = memoryMembers.get(note.id)?.get(user);
    if (!member) continue;
    result.push({
      id: note.id,
      title: note.title,
      owner: note.owner,
      role: member.role,
      isOwner: note.owner === user,
      memberCount: (memoryMembers.get(note.id)?.size ?? 0) + Array.from(memoryGuests.values()).filter(guest => guest.noteId === note.id && !guest.blocked).length,
      pendingInvites: Array.from(memoryInvites.values()).filter(invite => invite.noteId === note.id).length,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    });
  }
  return result.sort((a, b) => {
    if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
    const aMember = memoryMembers.get(a.id)?.get(user);
    const bMember = memoryMembers.get(b.id)?.get(user);
    return String(bMember?.lastOpenedAt || bMember?.addedAt || b.createdAt)
      .localeCompare(String(aMember?.lastOpenedAt || aMember?.addedAt || a.createdAt));
  });
}

export async function notesGetNote(noteId: string): Promise<SharedNoteRecord | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, title, owner, etherpad_group_id, etherpad_pad_id, invite_token, edit_locked, link_enabled,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at
       FROM shared_notes WHERE id = ?`,
      [noteId]
    );
    return rows.length ? mapNoteRow(rows[0]) : null;
  }
  return memoryNotes.get(noteId) || null;
}

export async function notesGetByPadId(padId: string): Promise<SharedNoteRecord | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, title, owner, etherpad_group_id, etherpad_pad_id, invite_token, edit_locked, link_enabled,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at
       FROM shared_notes WHERE etherpad_pad_id = ?`,
      [padId]
    );
    return rows.length ? mapNoteRow(rows[0]) : null;
  }
  for (const note of memoryNotes.values()) if (note.etherpadPadId === padId) return note;
  return null;
}

export async function notesGetMember(noteId: string, username: string): Promise<SharedNoteMember | null> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT note_id, username, role, added_by, etherpad_session_id,
        DATE_FORMAT(added_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS added_at,
        DATE_FORMAT(last_opened_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS last_opened_at
       FROM shared_note_members WHERE note_id = ? AND username = ?`,
      [noteId, user]
    );
    return rows.length ? mapMemberRow(rows[0]) : null;
  }
  return memoryMembers.get(noteId)?.get(user) || null;
}

export async function notesCountOwned(owner: string): Promise<number> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query('SELECT COUNT(*) AS count FROM shared_notes WHERE owner = ?', [owner.toLowerCase()]);
    return Number(rows[0]?.count) || 0;
  }
  let count = 0;
  for (const note of memoryNotes.values()) if (note.owner === owner.toLowerCase()) count += 1;
  return count;
}

export async function notesCreate(
  note: Omit<SharedNoteRecord, 'createdAt' | 'updatedAt' | 'editLocked' | 'linkEnabled'>,
  ownerSessionId: string | null,
): Promise<SharedNoteRecord> {
  const createdAt = nowIso();
  const record: SharedNoteRecord = {
    ...note,
    owner: note.owner.toLowerCase(),
    editLocked: false,
    linkEnabled: true,
    createdAt,
    updatedAt: createdAt,
  };
  const pool = getDbPool();
  if (pool) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query(
        `INSERT INTO shared_notes (id, title, owner, etherpad_group_id, etherpad_pad_id, invite_token)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [record.id, record.title, record.owner, record.etherpadGroupId, record.etherpadPadId, record.inviteToken]
      );
      await connection.query(
        `INSERT INTO shared_note_members (note_id, username, role, added_by, etherpad_session_id)
         VALUES (?, ?, 'owner', NULL, ?)`,
        [record.id, record.owner, ownerSessionId]
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return record;
  }

  memoryNotes.set(record.id, record);
  memoryMembers.set(record.id, new Map([[
    record.owner,
    {
      noteId: record.id,
      username: record.owner,
      role: 'owner',
      addedBy: null,
      addedAt: createdAt,
      etherpadSessionId: ownerSessionId,
      lastOpenedAt: null,
    },
  ]]));
  return record;
}

export async function notesUpdateTitle(noteId: string, title: string): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('UPDATE shared_notes SET title = ? WHERE id = ?', [title, noteId]);
    return result.affectedRows === 1;
  }
  const note = memoryNotes.get(noteId);
  if (!note) return false;
  note.title = title;
  note.updatedAt = nowIso();
  return true;
}

export async function notesUpdateSettings(
  noteId: string,
  patch: { editLocked?: boolean; linkEnabled?: boolean },
): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const fields: string[] = [];
    const values: unknown[] = [];
    if (patch.editLocked !== undefined) { fields.push('edit_locked = ?'); values.push(patch.editLocked ? 1 : 0); }
    if (patch.linkEnabled !== undefined) { fields.push('link_enabled = ?'); values.push(patch.linkEnabled ? 1 : 0); }
    if (!fields.length) return false;
    values.push(noteId);
    const [result]: any = await pool.query(`UPDATE shared_notes SET ${fields.join(', ')} WHERE id = ?`, values);
    return result.affectedRows === 1;
  }
  const note = memoryNotes.get(noteId);
  if (!note) return false;
  if (patch.editLocked !== undefined) note.editLocked = patch.editLocked;
  if (patch.linkEnabled !== undefined) note.linkEnabled = patch.linkEnabled;
  note.updatedAt = nowIso();
  return true;
}

export async function notesDelete(noteId: string): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('DELETE FROM shared_notes WHERE id = ?', [noteId]);
    return result.affectedRows === 1;
  }
  const existed = memoryNotes.delete(noteId);
  memoryMembers.delete(noteId);
  memoryKicked.delete(noteId);
  for (const [id, invite] of memoryInvites) if (invite.noteId === noteId) memoryInvites.delete(id);
  for (const [id, guest] of memoryGuests) if (guest.noteId === noteId) memoryGuests.delete(id);
  return existed;
}

export async function notesListMembers(noteId: string): Promise<NoteMemberView[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT username, role, DATE_FORMAT(added_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS added_at
       FROM shared_note_members WHERE note_id = ?
       ORDER BY (role = 'owner') DESC, added_at ASC`,
      [noteId]
    );
    return rows.map((row: any) => ({
      username: String(row.username).toLowerCase(),
      role: parseRole(row.role),
      addedAt: String(row.added_at),
    }));
  }
  const members = memoryMembers.get(noteId);
  if (!members) return [];
  return Array.from(members.values())
    .sort((a, b) => {
      if (a.role !== b.role) return a.role === 'owner' ? -1 : 1;
      return a.addedAt.localeCompare(b.addedAt);
    })
    .map(member => ({ username: member.username, role: member.role, addedAt: member.addedAt }));
}

export async function notesAddMember(
  noteId: string,
  username: string,
  role: 'owner' | 'member',
  addedBy: string | null,
  sessionId: string | null,
): Promise<boolean> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query(
      `INSERT INTO shared_note_members (note_id, username, role, added_by, etherpad_session_id)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE etherpad_session_id = COALESCE(VALUES(etherpad_session_id), etherpad_session_id)`,
      [noteId, user, role, addedBy ? addedBy.toLowerCase() : null, sessionId]
    );
    return result.affectedRows === 1;
  }
  const members = memoryMembers.get(noteId) || new Map<string, SharedNoteMember>();
  const existing = members.get(user);
  if (existing) {
    if (!existing.etherpadSessionId && sessionId) existing.etherpadSessionId = sessionId;
    memoryMembers.set(noteId, members);
    return false;
  }
  members.set(user, {
    noteId,
    username: user,
    role,
    addedBy: addedBy ? addedBy.toLowerCase() : null,
    addedAt: nowIso(),
    etherpadSessionId: sessionId,
    lastOpenedAt: null,
  });
  memoryMembers.set(noteId, members);
  return true;
}

export async function notesSetMemberSession(noteId: string, username: string, sessionId: string): Promise<void> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    await pool.query('UPDATE shared_note_members SET etherpad_session_id = ? WHERE note_id = ? AND username = ?', [sessionId, noteId, user]);
    return;
  }
  const member = memoryMembers.get(noteId)?.get(user);
  if (member) member.etherpadSessionId = sessionId;
}

export async function notesTouchMember(noteId: string, username: string): Promise<void> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    await pool.query('UPDATE shared_note_members SET last_opened_at = NOW(3) WHERE note_id = ? AND username = ?', [noteId, user]);
    return;
  }
  const member = memoryMembers.get(noteId)?.get(user);
  if (member) member.lastOpenedAt = nowIso();
}

export async function notesRemoveMember(noteId: string, username: string): Promise<boolean> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('DELETE FROM shared_note_members WHERE note_id = ? AND username = ?', [noteId, user]);
    return result.affectedRows === 1;
  }
  return memoryMembers.get(noteId)?.delete(user) || false;
}

export async function notesIsUserKicked(noteId: string, username: string): Promise<boolean> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      'SELECT username FROM shared_note_kicked_users WHERE note_id = ? AND username = ?',
      [noteId, user],
    );
    return rows.length > 0;
  }
  return memoryKicked.get(noteId)?.has(user) || false;
}

export async function notesKickUser(noteId: string, username: string): Promise<void> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    await pool.query(
      'INSERT INTO shared_note_kicked_users (note_id, username) VALUES (?, ?) ON DUPLICATE KEY UPDATE removed_at = NOW(3)',
      [noteId, user],
    );
    return;
  }
  const kicked = memoryKicked.get(noteId) || new Map<string, string>();
  kicked.set(user, nowIso());
  memoryKicked.set(noteId, kicked);
}

export async function notesAllowUser(noteId: string, username: string): Promise<boolean> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query(
      'DELETE FROM shared_note_kicked_users WHERE note_id = ? AND username = ?',
      [noteId, user],
    );
    return result.affectedRows === 1;
  }
  return memoryKicked.get(noteId)?.delete(user) || false;
}

export async function notesListKickedUsers(noteId: string): Promise<NoteKickedUser[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT username, DATE_FORMAT(removed_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS removed_at
       FROM shared_note_kicked_users WHERE note_id = ? ORDER BY removed_at ASC`,
      [noteId],
    );
    return rows.map((row: any) => ({
      username: String(row.username).toLowerCase(),
      removedAt: String(row.removed_at),
    }));
  }
  return Array.from(memoryKicked.get(noteId)?.entries() || [])
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([username, removedAt]) => ({ username, removedAt }));
}

export async function notesGetSessionIdsForUser(username: string): Promise<string[]> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT etherpad_session_id FROM shared_note_members
       WHERE username = ? AND etherpad_session_id IS NOT NULL AND etherpad_session_id <> ''
       ORDER BY (role = 'owner') DESC, added_at DESC`,
      [user]
    );
    const seen = new Set<string>();
    const result: string[] = [];
    for (const row of rows) {
      const value = String(row.etherpad_session_id || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
      if (result.length >= 100) break;
    }
    return result;
  }
  const values: Array<{ session: string; owner: boolean; addedAt: string }> = [];
  for (const [noteId, members] of memoryMembers) {
    const member = members.get(user);
    if (member?.etherpadSessionId) {
      values.push({ session: member.etherpadSessionId, owner: member.role === 'owner', addedAt: member.addedAt });
    }
    void noteId;
  }
  values.sort((a, b) => Number(b.owner) - Number(a.owner) || b.addedAt.localeCompare(a.addedAt));
  return Array.from(new Set(values.map(value => value.session))).slice(0, 100);
}

export async function notesListMissingSessions(username: string): Promise<Array<{ noteId: string; etherpadGroupId: string }>> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT n.id, n.etherpad_group_id
       FROM shared_note_members m
       JOIN shared_notes n ON n.id = m.note_id
       WHERE m.username = ? AND (m.etherpad_session_id IS NULL OR m.etherpad_session_id = '')`,
      [user]
    );
    return rows.map((row: any) => ({ noteId: String(row.id), etherpadGroupId: String(row.etherpad_group_id) }));
  }
  const missing: Array<{ noteId: string; etherpadGroupId: string }> = [];
  for (const [noteId, members] of memoryMembers) {
    const member = members.get(user);
    const note = memoryNotes.get(noteId);
    if (member && note && !member.etherpadSessionId) missing.push({ noteId, etherpadGroupId: note.etherpadGroupId });
  }
  return missing;
}

export async function notesCreateInvite(noteId: string, fromUser: string, toUser: string): Promise<'created' | 'exists' | 'member'> {
  const target = toUser.toLowerCase();
  const inviter = fromUser.toLowerCase();
  if (await notesGetMember(noteId, target)) return 'member';
  const pool = getDbPool();
  if (pool) {
    const [existing]: any = await pool.query('SELECT id FROM shared_note_invites WHERE note_id = ? AND to_user = ?', [noteId, target]);
    if (existing.length) return 'exists';
    try {
      await pool.query('INSERT INTO shared_note_invites (note_id, from_user, to_user) VALUES (?, ?, ?)', [noteId, inviter, target]);
      return 'created';
    } catch (error: any) {
      if (error?.code === 'ER_DUP_ENTRY') return 'exists';
      throw error;
    }
  }
  for (const invite of memoryInvites.values()) {
    if (invite.noteId === noteId && invite.toUser === target) return 'exists';
  }
  const id = memoryInviteSequence++;
  memoryInvites.set(id, { id, noteId, fromUser: inviter, toUser: target, createdAt: nowIso() });
  return 'created';
}

export async function notesListPendingInvitesForUser(username: string): Promise<NoteInvitation[]> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT i.id, i.note_id, i.from_user, DATE_FORMAT(i.created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at, n.title
       FROM shared_note_invites i
       JOIN shared_notes n ON n.id = i.note_id
       WHERE i.to_user = ?
       ORDER BY i.created_at DESC`,
      [user]
    );
    return rows.map((row: any) => ({
      id: Number(row.id),
      noteId: String(row.note_id),
      title: String(row.title),
      from: String(row.from_user).toLowerCase(),
      createdAt: String(row.created_at),
    }));
  }
  return Array.from(memoryInvites.values())
    .filter(invite => invite.toUser === user && memoryNotes.has(invite.noteId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(invite => ({
      id: invite.id,
      noteId: invite.noteId,
      title: memoryNotes.get(invite.noteId)!.title,
      from: invite.fromUser,
      createdAt: invite.createdAt,
    }));
}

export async function notesGetInvite(inviteId: number): Promise<{ id: number; noteId: string; fromUser: string; toUser: string } | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query('SELECT id, note_id, from_user, to_user FROM shared_note_invites WHERE id = ?', [inviteId]);
    if (!rows.length) return null;
    return {
      id: Number(rows[0].id),
      noteId: String(rows[0].note_id),
      fromUser: String(rows[0].from_user).toLowerCase(),
      toUser: String(rows[0].to_user).toLowerCase(),
    };
  }
  const invite = memoryInvites.get(inviteId);
  return invite ? { id: invite.id, noteId: invite.noteId, fromUser: invite.fromUser, toUser: invite.toUser } : null;
}

export async function notesAcceptInvite(
  inviteId: number,
  username: string,
  sessionId: string | null,
  addedBy: string | null,
): Promise<string | null> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows]: any = await connection.query(
        'SELECT note_id, from_user FROM shared_note_invites WHERE id = ? AND to_user = ? FOR UPDATE',
        [inviteId, user]
      );
      if (!rows.length) {
        await connection.rollback();
        return null;
      }
      const noteId = String(rows[0].note_id);
      await connection.query(
        `INSERT INTO shared_note_members (note_id, username, role, added_by, etherpad_session_id)
         VALUES (?, ?, 'member', ?, ?)
         ON DUPLICATE KEY UPDATE etherpad_session_id = COALESCE(VALUES(etherpad_session_id), etherpad_session_id)`,
        [noteId, user, (addedBy || rows[0].from_user || '').toLowerCase() || null, sessionId]
      );
      await connection.query('DELETE FROM shared_note_invites WHERE id = ?', [inviteId]);
      await connection.commit();
      return noteId;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
  const invite = memoryInvites.get(inviteId);
  if (!invite || invite.toUser !== user) return null;
  await notesAddMember(invite.noteId, user, 'member', addedBy || invite.fromUser, sessionId);
  memoryInvites.delete(inviteId);
  return invite.noteId;
}

export async function notesDeclineInvite(inviteId: number, username: string): Promise<boolean> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('DELETE FROM shared_note_invites WHERE id = ? AND to_user = ?', [inviteId, user]);
    return result.affectedRows === 1;
  }
  const invite = memoryInvites.get(inviteId);
  if (!invite || invite.toUser !== user) return false;
  memoryInvites.delete(inviteId);
  return true;
}

export async function notesListPendingInvitesForNote(noteId: string): Promise<NotePendingInvite[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, to_user, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at
       FROM shared_note_invites WHERE note_id = ? ORDER BY created_at ASC`,
      [noteId]
    );
    return rows.map((row: any) => ({
      id: Number(row.id),
      username: String(row.to_user).toLowerCase(),
      createdAt: String(row.created_at),
    }));
  }
  return Array.from(memoryInvites.values())
    .filter(invite => invite.noteId === noteId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(invite => ({ id: invite.id, username: invite.toUser, createdAt: invite.createdAt }));
}

export async function notesDeleteInvite(noteId: string, toUser: string): Promise<boolean> {
  const target = toUser.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('DELETE FROM shared_note_invites WHERE note_id = ? AND to_user = ?', [noteId, target]);
    return result.affectedRows === 1;
  }
  for (const [id, invite] of memoryInvites) {
    if (invite.noteId === noteId && invite.toUser === target) {
      memoryInvites.delete(id);
      return true;
    }
  }
  return false;
}

export async function notesFindByInviteToken(token: string): Promise<SharedNoteRecord | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, title, owner, etherpad_group_id, etherpad_pad_id, invite_token, edit_locked, link_enabled,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at
       FROM shared_notes WHERE invite_token = ?`,
      [token]
    );
    return rows.length ? mapNoteRow(rows[0]) : null;
  }
  for (const note of memoryNotes.values()) if (note.inviteToken === token) return note;
  return null;
}

export async function notesRegenerateInviteToken(noteId: string, token: string): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const [result]: any = await pool.query('UPDATE shared_notes SET invite_token = ?, updated_at = updated_at WHERE id = ?', [token, noteId]);
    return result.affectedRows === 1;
  }
  const note = memoryNotes.get(noteId);
  if (!note) return false;
  note.inviteToken = token;
  return true;
}

export async function notesListGuests(noteId: string): Promise<NoteMemberView[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, display_name, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at
       FROM shared_note_guests WHERE note_id = ? AND blocked = 0 ORDER BY created_at ASC`,
      [noteId],
    );
    return rows.map((row: any) => ({
      username: String(row.display_name),
      role: 'guest' as const,
      guestId: String(row.id),
      addedAt: String(row.created_at),
    }));
  }
  return Array.from(memoryGuests.values())
    .filter(guest => guest.noteId === noteId && !guest.blocked)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(guest => ({ username: guest.displayName, role: 'guest' as const, guestId: guest.id, addedAt: guest.createdAt }));
}

export async function notesListBlockedGuests(noteId: string): Promise<NoteBlockedGuest[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, display_name, DATE_FORMAT(COALESCE(blocked_at, created_at), '%Y-%m-%dT%H:%i:%s.%fZ') AS blocked_at
       FROM shared_note_guests WHERE note_id = ? AND blocked = 1 ORDER BY COALESCE(blocked_at, created_at) ASC`,
      [noteId],
    );
    return rows.map((row: any) => ({
      id: String(row.id),
      displayName: String(row.display_name),
      blockedAt: row.blocked_at ? String(row.blocked_at) : null,
    }));
  }
  return Array.from(memoryGuests.values())
    .filter(guest => guest.noteId === noteId && guest.blocked)
    .sort((a, b) => String(a.blockedAt || a.createdAt).localeCompare(String(b.blockedAt || b.createdAt)))
    .map(guest => ({ id: guest.id, displayName: guest.displayName, blockedAt: guest.blockedAt }));
}

export async function notesCreateGuest(data: {
  id: string;
  noteId: string;
  displayName: string;
  tokenHash: string;
  etherpadSessionId: string | null;
}): Promise<SharedNoteGuest> {
  const createdAt = nowIso();
  const pool = getDbPool();
  if (pool) {
    await pool.query(
      `INSERT INTO shared_note_guests (id, note_id, token_hash, display_name, etherpad_session_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [data.id, data.noteId, data.tokenHash, data.displayName, data.etherpadSessionId, new Date(createdAt)],
    );
    return {
      id: data.id,
      noteId: data.noteId,
      displayName: data.displayName,
      blocked: false,
      blockedAt: null,
      etherpadSessionId: data.etherpadSessionId,
      createdAt,
      lastOpenedAt: null,
    };
  }
  const guest = {
    id: data.id,
    noteId: data.noteId,
    tokenHash: data.tokenHash,
    displayName: data.displayName,
    blocked: false,
    blockedAt: null,
    etherpadSessionId: data.etherpadSessionId,
    createdAt,
    lastOpenedAt: null,
  };
  memoryGuests.set(guest.id, guest);
  return { ...guest };
}

export async function notesGetGuestByTokenHash(tokenHash: string): Promise<SharedNoteGuest | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, note_id, token_hash, display_name, blocked, blocked_at, etherpad_session_id,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(last_opened_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS last_opened_at
       FROM shared_note_guests WHERE token_hash = ?`,
      [tokenHash],
    );
    return rows.length ? mapGuestRow(rows[0]) : null;
  }
  for (const guest of memoryGuests.values()) if (guest.tokenHash === tokenHash) return { ...guest };
  return null;
}

export async function notesGetGuestById(guestId: string): Promise<SharedNoteGuest | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, note_id, token_hash, display_name, blocked, blocked_at, etherpad_session_id,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(last_opened_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS last_opened_at
       FROM shared_note_guests WHERE id = ?`,
      [guestId],
    );
    return rows.length ? mapGuestRow(rows[0]) : null;
  }
  const guest = memoryGuests.get(guestId);
  return guest ? { ...guest } : null;
}

export async function notesSetGuestBlocked(noteId: string, guestId: string, blocked: boolean): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const [result]: any = blocked
      ? await pool.query(
        'UPDATE shared_note_guests SET blocked = 1, blocked_at = NOW(3), etherpad_session_id = NULL WHERE note_id = ? AND id = ?',
        [noteId, guestId],
      )
      : await pool.query(
        'UPDATE shared_note_guests SET blocked = 0, blocked_at = NULL WHERE note_id = ? AND id = ?',
        [noteId, guestId],
      );
    return result.affectedRows === 1;
  }
  const guest = memoryGuests.get(guestId);
  if (!guest || guest.noteId !== noteId) return false;
  guest.blocked = blocked;
  guest.blockedAt = blocked ? nowIso() : null;
  if (blocked) guest.etherpadSessionId = null;
  return true;
}

export async function notesGetGuestSessionContext(tokenHash: string): Promise<{ guest: SharedNoteGuest; note: SharedNoteRecord } | null> {
  const guest = await notesGetGuestByTokenHash(tokenHash);
  if (!guest || guest.blocked) return null;
  const note = await notesGetNote(guest.noteId);
  return note ? { guest, note } : null;
}

export async function notesSetGuestSession(guestId: string, sessionId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('UPDATE shared_note_guests SET etherpad_session_id = ? WHERE id = ?', [sessionId, guestId]);
    return;
  }
  const guest = memoryGuests.get(guestId);
  if (guest) guest.etherpadSessionId = sessionId;
}

export async function notesUpdateGuestName(guestId: string, displayName: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('UPDATE shared_note_guests SET display_name = ? WHERE id = ?', [displayName, guestId]);
    return;
  }
  const guest = memoryGuests.get(guestId);
  if (guest) guest.displayName = displayName;
}

export async function notesTouchGuest(guestId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('UPDATE shared_note_guests SET last_opened_at = NOW(3) WHERE id = ?', [guestId]);
    return;
  }
  const guest = memoryGuests.get(guestId);
  if (guest) guest.lastOpenedAt = nowIso();
}

export async function notesPurgeUser(username: string): Promise<void> {
  const user = username.toLowerCase();
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM shared_note_members WHERE username = ?', [user]);
    await pool.query('DELETE FROM shared_note_invites WHERE to_user = ? OR from_user = ?', [user, user]);
    await pool.query('DELETE FROM shared_note_kicked_users WHERE username = ?', [user]);
    return;
  }
  for (const members of memoryMembers.values()) members.delete(user);
  for (const kicked of memoryKicked.values()) kicked.delete(user);
  for (const [id, invite] of memoryInvites) {
    if (invite.toUser === user || invite.fromUser === user) memoryInvites.delete(id);
  }
}

export async function notesListOwnedBy(owner: string): Promise<SharedNoteRecord[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows]: any = await pool.query(
      `SELECT id, title, owner, etherpad_group_id, etherpad_pad_id, invite_token, edit_locked, link_enabled,
        DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
        DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at
       FROM shared_notes WHERE owner = ?`,
      [owner.toLowerCase()]
    );
    return rows.map(mapNoteRow);
  }
  return Array.from(memoryNotes.values()).filter(note => note.owner === owner.toLowerCase());
}
