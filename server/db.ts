import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { Course, COURSES as DEFAULT_COURSES } from '../src/types';
import {
  allFeaturesEnabled,
  parseUserFeatureOverrides,
  resolveUserFeatures,
  type UserFeatureOptions,
  type UserFeatureOverrides,
  type UserFeatures,
} from './userFeatures';

dotenv.config();

let pool: mysql.Pool | null = null;
let isConnected = false;

type PrivateCalendarData = { categories: any[]; events: any[] };
const completionMemoryStore = new Map<string, Set<string>>();
const privateMemoryStore = new Map<string, PrivateCalendarData>();
const privateMutationQueues = new Map<string, Promise<void>>();

async function withPrivateMutation<T>(username: string, operation: () => Promise<T>): Promise<T> {
  const key = username.toLowerCase();
  const previous = privateMutationQueues.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const chain = previous.then(() => current);
  privateMutationQueues.set(key, chain);
  await previous;
  try { return await operation(); }
  finally {
    release();
    if (privateMutationQueues.get(key) === chain) privateMutationQueues.delete(key);
  }
}

function privateDataKey(): Buffer {
  const secret = process.env.CALENDAR_PRIVATE_DATA_KEY || process.env.APP_ENCRYPTION_KEY || '';
  if (!secret && process.env.NODE_ENV === 'production') {
    throw new Error('CALENDAR_PRIVATE_DATA_KEY oder APP_ENCRYPTION_KEY muss in Produktion gesetzt sein.');
  }
  return crypto.createHash('sha256').update(secret || 'development-only-private-calendar-key').digest();
}

function fernetEncrypt(plaintext: string): Buffer {
  const rawKey = process.env.APP_ENCRYPTION_KEY || '';
  if (!rawKey) throw new Error('APP_ENCRYPTION_KEY fehlt.');
  const key = Buffer.from(rawKey, 'base64url');
  if (key.length !== 32) throw new Error('APP_ENCRYPTION_KEY ist kein gültiger Fernet-Schlüssel.');
  const signingKey = key.subarray(0, 16);
  const encryptionKey = key.subarray(16);
  const version = Buffer.from([0x80]);
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const signed = Buffer.concat([version, timestamp, iv, ciphertext]);
  const signature = crypto.createHmac('sha256', signingKey).update(signed).digest();
  return Buffer.from(Buffer.concat([signed, signature]).toString('base64url'), 'utf8');
}

export function encryptPrivateData(username: string, data: PrivateCalendarData) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', privateDataKey(), nonce);
  cipher.setAAD(Buffer.from(username.toLowerCase(), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return { nonce, ciphertext, authTag: cipher.getAuthTag() };
}

export function decryptPrivateData(username: string, row: any): PrivateCalendarData {
  const decipher = crypto.createDecipheriv('aes-256-gcm', privateDataKey(), Buffer.from(row.nonce));
  decipher.setAAD(Buffer.from(username.toLowerCase(), 'utf8'));
  decipher.setAuthTag(Buffer.from(row.auth_tag));
  const parsed = JSON.parse(Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]).toString('utf8'));
  return { categories: Array.isArray(parsed.categories) ? parsed.categories : [], events: Array.isArray(parsed.events) ? parsed.events : [] };
}

function hashPinLegacy(pin: string): string {
  return crypto.createHash('sha256').update(`${pin}_calle_salt_2026`).digest('hex');
}

function generateInitialCredentials(): { username: string; pin: string } {
  const username = crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).padEnd(8, 'A');
  const pin = crypto.randomInt(0, 10000).toString().padStart(4, '0');
  return { username, pin };
}

function safeEqualText(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a, 'utf8');
  const bBuffer = Buffer.from(b, 'utf8');
  if (aBuffer.length !== bBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuffer, bBuffer);
}

// Hash PINs with scrypt and random salt.
export function hashPin(pin: string): string {
  if (!pin) return '';
  if (pin.startsWith('scrypt$')) return pin;
  if (pin.length === 64 && /^[0-9a-f]{64}$/i.test(pin)) return pin; // Legacy SHA-256 hash in DB
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pin, salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPin(inputPin: string, storedPin: string | undefined | null): boolean {
  if (!storedPin) return true; // No PIN required

  if (storedPin.startsWith('scrypt$')) {
    const parts = storedPin.split('$');
    if (parts.length !== 3) return false;
    const saltHex = parts[1];
    const hashHex = parts[2];
    if (!saltHex || !hashHex) return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    try {
      const actual = crypto.scryptSync(inputPin, salt, expected.length);
      return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }

  if (storedPin.length === 64 && /^[0-9a-f]{64}$/i.test(storedPin)) {
    return safeEqualText(hashPinLegacy(inputPin), storedPin);
  }

  return safeEqualText(storedPin, inputPin); // Legacy plaintext PIN match
}

const activeSessions = new Map<string, { username: string; expiresAt: number }>();

export async function generateSessionToken(username: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000; // 30 Tage Gültigkeit
  if (isConnected && pool) {
    await pool.query(
      `INSERT INTO app_sessions (token_hash, username, csrf_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [crypto.createHash('sha256').update(token).digest('hex'), username.toLowerCase(), crypto.randomBytes(32).toString('hex'), new Date(expiresAt), new Date()]
    );
  }
  activeSessions.set(token, { username: username.toLowerCase(), expiresAt });
  return token;
}

export async function getVpOnlySessionUsername(sessionToken: string): Promise<string | null> {
  if (!sessionToken || !isConnected || !pool) return null;
  try {
    const hash = crypto.createHash('sha256').update(sessionToken).digest('hex');
    const [rows]: any = await pool.query(
      `SELECT o.username FROM vp_only_sessions s
       JOIN vp_only_users o ON o.username = s.username
       JOIN vp_users v ON v.id = o.user_id
       WHERE s.token_hash = ? AND s.expires_at > NOW() AND o.active = 1 AND v.active = 1`,
      [hash],
    );
    return rows.length ? String(rows[0].username).toLowerCase() : null;
  } catch {
    return null;
  }
}

export async function getSessionUsername(sessionToken: string): Promise<string | null> {
  if (!sessionToken) return null;
  if (isConnected && pool) {
    const hash = crypto.createHash('sha256').update(sessionToken).digest('hex');
    const [rows]: any = await pool.query(
      'SELECT username FROM app_sessions WHERE token_hash = ? AND expires_at > NOW()', [hash]
    );
    if (rows.length) return String(rows[0].username).toLowerCase();
  }
  if (isConnected && pool) return null;
  const session = activeSessions.get(sessionToken);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    activeSessions.delete(sessionToken);
    return null;
  }
  return session.username;
}

export async function verifySessionToken(username: string, sessionToken: string): Promise<boolean> {
  const sessionUser = await getSessionUsername(sessionToken);
  if (!sessionUser) return false;
  return sessionUser === username.toLowerCase();
}

export async function deleteSessionToken(sessionToken: string): Promise<void> {
  activeSessions.delete(sessionToken);
  if (isConnected && pool && sessionToken) {
    await pool.query('DELETE FROM app_sessions WHERE token_hash = ?', [crypto.createHash('sha256').update(sessionToken).digest('hex')]);
  }
}

export async function deleteUserSessions(username: string): Promise<void> {
  const normalized = username.toLowerCase();
  for (const [token, session] of activeSessions.entries()) {
    if (session.username === normalized) activeSessions.delete(token);
  }
  if (isConnected && pool) {
    await pool.query('DELETE FROM app_sessions WHERE LOWER(username) = LOWER(?)', [normalized]);
    const [vpOnlySessionTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_sessions'");
    if (vpOnlySessionTables.length) {
      await pool.query('DELETE FROM vp_only_sessions WHERE LOWER(username) = LOWER(?)', [normalized]);
    }
  }
}

export async function closeDatabase(): Promise<void> {
  const connectionPool = pool;
  pool = null;
  isConnected = false;
  if (connectionPool) await connectionPool.end();
}

export async function dbCleanupExpiredLoginAttempts(): Promise<void> {
  if (isConnected && pool) {
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
    await pool.query('DELETE FROM calendar_login_attempts WHERE attempted_at < ?', [cutoff]);
  }
}

export async function dbRecordCalendarLoginAttempt(username: string, ipAddress: string, successful: boolean): Promise<void> {
  if (isConnected && pool) {
    await pool.query(
      'INSERT INTO calendar_login_attempts(username, ip_address, attempted_at, successful) VALUES (?, ?, ?, ?)',
      [username, ipAddress, new Date().toISOString(), successful ? 1 : 0]
    );
  }
}

export async function dbGetCalendarLoginLockRemaining(username: string, ipAddress: string): Promise<number> {
  if (!isConnected || !pool) return 0;
  const now = Date.now();
  const escalationWindowAgo = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [rows]: any = await pool.query(
    `SELECT attempted_at, successful FROM calendar_login_attempts
     WHERE username = ? AND ip_address = ? AND attempted_at >= ?
     ORDER BY attempted_at DESC LIMIT 512`,
    [username.trim(), ipAddress, escalationWindowAgo]
  );
  const latestSuccess = Math.max(0, ...rows.filter((row: any) => !!row.successful).map((row: any) => new Date(row.attempted_at).getTime()));
  const failures = rows
    .filter((row: any) => !row.successful && new Date(row.attempted_at).getTime() > latestSuccess)
    .map((row: any) => new Date(row.attempted_at).getTime());
  const recentFailures = failures.filter((time: number) => now - time <= 15 * 60 * 1000);
  if (recentFailures.length < 8) return 0;
  const escalation = Math.max(1, Math.ceil(failures.length / 8));
  const lockMs = Math.min(5 * 60 * 1000 * (2 ** (escalation - 1)), 7 * 24 * 60 * 60 * 1000);
  const lockedUntil = Math.max(...recentFailures) + lockMs;
  return Math.max(0, Math.ceil((lockedUntil - now) / 1000));
}

export async function dbGetCalendarIpLoginLockRemaining(ipAddress: string): Promise<number> {
  if (!isConnected || !pool) return 0;
  const now = Date.now();
  const escalationWindowAgo = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
  let rows: any[];
  try {
    const [combined]: any = await pool.query(
      `SELECT attempted_at COLLATE utf8mb4_unicode_ci AS attempted_at, successful FROM calendar_login_attempts
       WHERE ip_address = ? AND attempted_at >= ?
       UNION ALL
       SELECT attempted_at COLLATE utf8mb4_unicode_ci AS attempted_at, successful FROM vp_login_attempts
       WHERE ip_address = ? AND attempted_at >= ?
       ORDER BY attempted_at DESC LIMIT 4096`,
      [ipAddress, escalationWindowAgo, ipAddress, escalationWindowAgo]
    );
    rows = combined;
  } catch (error: any) {
    if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
    const [calendarRows]: any = await pool.query(
      `SELECT attempted_at, successful FROM calendar_login_attempts
       WHERE ip_address = ? AND attempted_at >= ? ORDER BY attempted_at DESC LIMIT 4096`,
      [ipAddress, escalationWindowAgo]
    );
    rows = calendarRows;
  }
  const failures = rows.filter((row: any) => !row.successful)
    .map((row: any) => new Date(row.attempted_at).getTime());
  const recentFailures = failures.filter((time: number) => now - time <= 15 * 60 * 1000);
  if (recentFailures.length < 5) return 0;
  const escalation = Math.max(1, Math.ceil(failures.length / 5));
  const lockMs = Math.min(5 * 60 * 1000 * (2 ** (escalation - 1)), 7 * 24 * 60 * 60 * 1000);
  return Math.max(0, Math.ceil((Math.max(...recentFailures) + lockMs - now) / 1000));
}

export const DEFAULT_PREFERENCES = {
  darkMode: false,
  themeMode: 'system',
  accentColor: '#e91e63',
  colorKlausur: '#e65176',
  colorHausaufgabe: '#59b3cb',
  colorSonstiges: '#3d60c7',
  colorFerien: '#f1c40f'
};

// In-Memory Fallback Store
const memoryStore: {
  users: Record<string, any>;
  events: any[];
  courses: Course[];
  admins: string[];
  categories: any[];
  userFeatures: Record<string, UserFeatureOverrides>;
} = {
  users: {},
  userFeatures: {},
  events: [],
  courses: [...DEFAULT_COURSES],
  admins: [],
  categories: [
    { id: 'KLAUSUR', name: 'Klausur', color: '#e65176', sort_order: 0 },
    { id: 'HAUSAUFGABE', name: 'Hausaufgabe', color: '#59b3cb', sort_order: 1 },
    { id: 'SONSTIGES', name: 'Sonstiges', color: '#3d60c7', sort_order: 2 },
    { id: 'FERIEN', name: 'Ferien', color: '#f1c40f', sort_order: 3, locked: true }
  ]
};

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function initDatabase() {
  // Fail closed before accepting requests if encrypted private data cannot be protected.
  privateDataKey();
  const dbHost = process.env.DB_HOST;
  const dbUser = process.env.DB_USER;
  const dbPassword = process.env.DB_PASSWORD;
  const dbName = process.env.DB_NAME;
  const dbPort = parseInt(process.env.DB_PORT || '3306', 10);

  if (!dbHost || !dbUser) {
    console.log('[Database] Keine DB-Umgebungsvariablen gefunden. Nutze In-Memory Speicher.');
    if (Object.keys(memoryStore.users).length === 0) {
      const credentials = generateInitialCredentials();
      const hashedPin = hashPin(credentials.pin);
      memoryStore.users[credentials.username.toLowerCase()] = {
        courses: [], pin: hashedPin, preferences: { ...DEFAULT_PREFERENCES }, status: 'ADMIN'
      };
      memoryStore.admins.push(credentials.username.toLowerCase());
      console.warn(`[Database] Erster Admin angelegt: Benutzername=${credentials.username}, PIN=${credentials.pin}. PIN sofort sicher speichern.`);
    }
    return;
  }

  const maxRetries = 15;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[Database] Verbindungsversuch ${attempt}/${maxRetries} zu MariaDB (${dbHost}:${dbPort}/${dbName})...`);
      
      pool = mysql.createPool({
        host: dbHost,
        port: dbPort,
        user: dbUser,
        password: dbPassword,
        database: dbName,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        charset: 'utf8mb4'
      });

      const conn = await pool.getConnection();
      console.log(`[Database] ERFOLG! Verbunden mit MariaDB (${dbHost}:${dbPort}/${dbName})`);

      // Create users table with default JSON values
      await conn.query(`
        CREATE TABLE IF NOT EXISTS users (
          username VARCHAR(64) PRIMARY KEY,
          courses LONGTEXT NOT NULL,
          pin VARCHAR(255) DEFAULT NULL,
          preferences LONGTEXT NOT NULL,
          status VARCHAR(20) DEFAULT 'ACTIVE',
          class_name VARCHAR(64) NOT NULL DEFAULT '11',
          info_acknowledged TINYINT(1) NOT NULL DEFAULT 0,
          updated_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      await conn.query(`
        CREATE TABLE IF NOT EXISTS user_features (
          username VARCHAR(64) PRIMARY KEY,
          features LONGTEXT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      await conn.query(`
        CREATE TABLE IF NOT EXISTS app_sessions (
          token_hash CHAR(64) PRIMARY KEY,
          username VARCHAR(64) NOT NULL,
          csrf_token VARCHAR(255) NOT NULL,
          expires_at DATETIME(3) NOT NULL,
          created_at DATETIME(3) NOT NULL,
          INDEX idx_app_sessions_user (username),
          INDEX idx_app_sessions_expiry (expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);
      await conn.query('DELETE FROM app_sessions WHERE expires_at <= NOW()');

      await conn.query(`
        CREATE TABLE IF NOT EXISTS user_private_calendar_data (
          username VARCHAR(64) PRIMARY KEY,
          nonce BINARY(12) NOT NULL,
          ciphertext LONGBLOB NOT NULL,
          auth_tag BINARY(16) NOT NULL,
          crypto_version TINYINT UNSIGNED NOT NULL DEFAULT 1,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          CONSTRAINT fk_private_calendar_user FOREIGN KEY (username)
            REFERENCES users(username) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      await conn.query(`
        CREATE TABLE IF NOT EXISTS user_event_completions (
          username VARCHAR(64) NOT NULL,
          event_id VARCHAR(255) NOT NULL,
          PRIMARY KEY (username, event_id),
          CONSTRAINT fk_event_completion_user FOREIGN KEY (username)
            REFERENCES users(username) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      await conn.query(`
        CREATE TABLE IF NOT EXISTS calendar_login_attempts (
          id BIGINT AUTO_INCREMENT PRIMARY KEY,
          username VARCHAR(64) NOT NULL,
          ip_address VARCHAR(64) NOT NULL,
          attempted_at VARCHAR(40) NOT NULL,
          successful TINYINT(1) NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);
      await conn.query(`
        CREATE INDEX idx_calendar_login_attempts_lookup
        ON calendar_login_attempts(username, ip_address, attempted_at)
      `).catch((error: any) => {
        if (error?.code !== 'ER_DUP_KEYNAME') throw error;
      });

      // Additive migrations preserve rows from early calendar releases.
      const addLegacyColumn = async (table: string, column: string, definition: string) => {
        try {
          await conn.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        } catch (error: any) {
          if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
        }
      };
      await addLegacyColumn('users', 'courses', "LONGTEXT NOT NULL DEFAULT '[]'");
      await addLegacyColumn('users', 'preferences', "LONGTEXT NOT NULL DEFAULT '{}'");
      await addLegacyColumn('users', 'pin', 'VARCHAR(255) DEFAULT NULL');

      // Ensure pin column in existing tables is widened to VARCHAR(255)
      await conn.query('ALTER TABLE users MODIFY COLUMN pin VARCHAR(255) DEFAULT NULL;');

      // Ensure status column exists in existing tables
      await addLegacyColumn('users', 'status', "VARCHAR(20) DEFAULT 'ACTIVE'");

      // The initial VP class belongs to the shared calendar account as well.
      // Keeping it here lets the VP service bootstrap a matching account on a
      // fresh browser/device instead of falling back to VP_DEFAULT_CLASS.
      await addLegacyColumn('users', 'class_name', "VARCHAR(64) NOT NULL DEFAULT '11'");
      await addLegacyColumn('users', 'info_acknowledged', 'TINYINT(1) NOT NULL DEFAULT 0');

      // Migrate the former standalone admin list into the authoritative user
      // status before removing the redundant table.
      const [legacyAdminTables]: any = await conn.query("SHOW TABLES LIKE 'admins'");
      if (legacyAdminTables.length > 0) {
        await conn.query(`
          UPDATE users
          INNER JOIN admins ON LOWER(admins.username) = LOWER(users.username)
          SET users.status = 'ADMIN'
        `);
        await conn.query('DROP TABLE admins');
      }

      // Create categories table
      await conn.query(`
        CREATE TABLE IF NOT EXISTS event_categories (
          id VARCHAR(64) PRIMARY KEY,
          name VARCHAR(64) NOT NULL,
          color VARCHAR(16) NOT NULL,
          sort_order INT NOT NULL DEFAULT 0,
          locked TINYINT(1) NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);
      await addLegacyColumn('event_categories', 'sort_order', 'INT NOT NULL DEFAULT 0');
      // Bei alten Datenbanken wird die neue Sperrspalte einmalig ergänzt und
      // Ferien als sichere Voreinstellung gesperrt. Sobald die Spalte bereits
      // existiert, bleibt eine spätere Admin-Entscheidung (auch Entsperren)
      // unverändert erhalten.
      try {
        await conn.query('ALTER TABLE event_categories ADD COLUMN locked TINYINT(1) NOT NULL DEFAULT 0;');
        await conn.query("UPDATE event_categories SET locked = 1 WHERE LOWER(id) = 'ferien'");
      } catch (e) {}

      // Create events table
      await conn.query(`
        CREATE TABLE IF NOT EXISTS events (
          id VARCHAR(64) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          date VARCHAR(32) NOT NULL,
          end_date VARCHAR(32),
          start_time VARCHAR(16) DEFAULT NULL,
          end_time VARCHAR(16) DEFAULT NULL,
          course_id VARCHAR(64) NOT NULL,
          type VARCHAR(32) NOT NULL,
          description LONGTEXT,
          author VARCHAR(64),
          updated_by VARCHAR(64) DEFAULT NULL,
          attachments LONGTEXT,
          deleted_at DATETIME NULL,
          deleted_by VARCHAR(64) DEFAULT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      for (const [column, definition] of Object.entries({
        end_date: 'VARCHAR(32) DEFAULT NULL',
        description: 'LONGTEXT DEFAULT NULL',
        author: 'VARCHAR(64) DEFAULT NULL',
        attachments: 'LONGTEXT DEFAULT NULL',
        deleted_at: 'DATETIME DEFAULT NULL',
        created_at: 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
      })) await addLegacyColumn('events', column, definition);

      await addLegacyColumn('events', 'start_time', 'VARCHAR(16) DEFAULT NULL');
      await addLegacyColumn('events', 'end_time', 'VARCHAR(16) DEFAULT NULL');
      await addLegacyColumn('events', 'deleted_by', 'VARCHAR(64) DEFAULT NULL');
      try {
        await conn.query('ALTER TABLE events ADD COLUMN updated_by VARCHAR(64) DEFAULT NULL');
      } catch (error: any) {
        if (error.code !== 'ER_DUP_FIELDNAME') throw error;
      }
      await addLegacyColumn('events', 'updated_at', 'TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)');
      await conn.query('ALTER TABLE events MODIFY COLUMN updated_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)');

      await conn.query(`
        DELETE FROM events
        WHERE COALESCE(NULLIF(end_date, ''), date) < DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 18 MONTH), '%Y-%m-%d')
      `);

      // Create courses table for dynamic courses & custom ordering (utf8mb4_bin for case-sensitive DE1 vs de1)
      await conn.query(`
        CREATE TABLE IF NOT EXISTS courses (
          id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
          name VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
          teacher VARCHAR(64) NOT NULL,
          type VARCHAR(16) NOT NULL,
          sort_order INT NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      await addLegacyColumn('courses', 'teacher', "VARCHAR(255) NOT NULL DEFAULT ''");
      await addLegacyColumn('courses', 'type', "VARCHAR(16) NOT NULL DEFAULT 'GK'");
      await addLegacyColumn('courses', 'sort_order', 'INT NOT NULL DEFAULT 999');
      try {
        await conn.query('ALTER TABLE courses MODIFY COLUMN id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;');
        await conn.query('ALTER TABLE courses MODIFY COLUMN name VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;');
      } catch (e) {}

      // Seed one random administrator on a genuinely empty installation.
      const [rows]: any = await conn.query('SELECT COUNT(*) as count FROM users');
      if (rows[0].count === 0) {
        const credentials = generateInitialCredentials();
        await conn.query(
          'INSERT INTO users (username, courses, pin, preferences, status) VALUES (?, ?, ?, ?, ?)',
          [credentials.username, '[]', hashPin(credentials.pin), JSON.stringify(DEFAULT_PREFERENCES), 'ADMIN']
        );
        console.warn(`[Database] Erster Admin angelegt: Benutzername=${credentials.username}, PIN=${credentials.pin}. PIN sofort sicher speichern.`);
      }

      // Seed default courses if missing in the MariaDB
      for (let i = 0; i < DEFAULT_COURSES.length; i++) {
        const c = DEFAULT_COURSES[i];
        await conn.query(
          'INSERT IGNORE INTO courses (id, name, teacher, type, sort_order) VALUES (?, ?, ?, ?, ?)',
          [c.id, c.name, c.teacher, c.type, i]
        );
      }

      // Seed default categories
      const [catRows]: any = await conn.query('SELECT COUNT(*) as count FROM event_categories');
      if (catRows[0].count === 0) {
        console.log('[Database] Initialisiere Standard-Kategorien...');
        const defCats = [
          { id: 'KLAUSUR', name: 'Klausur', color: '#e65176' },
          { id: 'HAUSAUFGABE', name: 'Hausaufgabe', color: '#59b3cb' },
          { id: 'SONSTIGES', name: 'Sonstiges', color: '#3d60c7' },
          { id: 'FERIEN', name: 'Ferien', color: '#f1c40f', locked: 1 }
        ];
        for (let i = 0; i < defCats.length; i++) {
          const c = defCats[i];
          await conn.query(
            'INSERT INTO event_categories (id, name, color, sort_order, locked) VALUES (?, ?, ?, ?, ?)',
            [c.id, c.name, c.color, i, c.locked ? 1 : 0]
          );
        }
      }

      // Cleanup legacy course IDs in users table (e.g. 'Chor' -> 'CHO')
      try {
        await conn.query(`UPDATE users SET courses = REPLACE(courses, '"Chor"', '"CHO"') WHERE courses LIKE '%"Chor"%';`);
      } catch (e) {}

      conn.release();
      isConnected = true;
      return;
    } catch (err: any) {
      console.warn(`[Database] Versuch ${attempt} fehlgeschlagen (${err.message}). Warte 2 Sekunden...`);
      if (attempt < maxRetries) {
        await sleep(2000);
      }
    }
  }

  console.error('[Database] Konnte nach allen Versuchen keine Verbindung zu MariaDB herstellen.');
  isConnected = false;
}

export function isDbConnected(): boolean {
  return isConnected && pool !== null;
}

export function getDbPool(): mysql.Pool | null {
  return isConnected ? pool : null;
}

function userFeatureOptions(vpOnly: boolean): UserFeatureOptions {
  return {
    vpOnly,
    vpEnabled: process.env.VP_APP_ENABLED !== 'false',
    calendarEnabled: process.env.CALENDAR_APP_ENABLED !== 'false',
    notifyEnabled: process.env.NOTIFY_APP_ENABLED !== 'false',
    notesEnabled: process.env.NOTES_APP_ENABLED !== 'false',
    converterEnabled: process.env.CONVERTER_APP_ENABLED !== 'false',
  };
}

function resolveStoredUserFeatures(rawOverrides: unknown, status: string, vpOnly: boolean): UserFeatures {
  if (status === 'ADMIN') return allFeaturesEnabled();
  return resolveUserFeatures(rawOverrides, userFeatureOptions(vpOnly || status === 'VP_ONLY'));
}

async function readUserFeatureOverrides(uname: string): Promise<UserFeatureOverrides> {
  const key = uname.trim().toLowerCase();
  if (isConnected && pool) {
    try {
      const [rows]: any = await pool.query('SELECT features FROM user_features WHERE LOWER(username) = LOWER(?) LIMIT 1', [key]);
      return parseUserFeatureOverrides(rows[0]?.features);
    } catch (error: any) {
      if (error?.code === 'ER_NO_SUCH_TABLE') return {};
      throw error;
    }
  }
  return memoryStore.userFeatures[key] || {};
}

async function readAllUserFeatureOverrides(): Promise<Map<string, UserFeatureOverrides>> {
  const overrides = new Map<string, UserFeatureOverrides>();
  if (isConnected && pool) {
    try {
      const [rows]: any = await pool.query('SELECT username, features FROM user_features');
      for (const row of rows) {
        overrides.set(String(row.username || '').trim().toLowerCase(), parseUserFeatureOverrides(row.features));
      }
    } catch (error: any) {
      if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
    }
    return overrides;
  }
  for (const [username, value] of Object.entries(memoryStore.userFeatures || {})) {
    overrides.set(username.toLowerCase(), value);
  }
  return overrides;
}

export async function dbSetUserFeatureOverrides(username: string, overrides: UserFeatureOverrides): Promise<UserFeatureOverrides> {
  const key = username.trim().toLowerCase();
  if (!key) throw new Error('Ungültiger Benutzername.');
  const normalized = parseUserFeatureOverrides(overrides);
  const hasOverrides = Object.keys(normalized).length > 0;
  if (isConnected && pool) {
    if (!hasOverrides) {
      await pool.query('DELETE FROM user_features WHERE LOWER(username) = LOWER(?)', [key]);
    } else {
      await pool.query(
        'INSERT INTO user_features (username, features) VALUES (?, ?) ON DUPLICATE KEY UPDATE features = VALUES(features)',
        [key, JSON.stringify(normalized)],
      );
    }
    return normalized;
  }
  if (!hasOverrides) delete memoryStore.userFeatures[key];
  else memoryStore.userFeatures[key] = normalized;
  return normalized;
}

// User Operations
export async function dbGetUser(username: string) {
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT * FROM users WHERE username = ?', [uname]);
    if (rows.length === 0) {
      const [onlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
      const [vpTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
      if (!onlyTables.length || !vpTables.length) return null;
      const [vpRows]: any = await pool.query(`SELECT vp.username, vp.class_name, IF(vp.active = 1 AND only_users.active = 1, 'VP_ONLY', 'BLOCKED') AS status, only_users.pin_hash AS pin, only_users.info_acknowledged FROM vp_users vp JOIN vp_only_users only_users ON only_users.user_id = vp.id LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username) WHERE LOWER(vp.username) = LOWER(?) AND calendar_user.username IS NULL`, [uname]);
      if (!vpRows.length) return null;
      const legacyStatus = vpRows[0].status || 'VP_ONLY';
      return {
        username: vpRows[0].username,
        courses: [],
        pin: vpRows[0].pin || undefined,
        status: legacyStatus,
        vpOnly: true,
        className: String(vpRows[0].class_name || '11'),
        infoAcknowledged: !!vpRows[0].info_acknowledged,
        preferences: { ...DEFAULT_PREFERENCES },
        features: resolveStoredUserFeatures(await readUserFeatureOverrides(vpRows[0].username || uname), legacyStatus, true),
      };
    }
    const row = rows[0];
    const rawCourses = typeof row.courses === 'string' ? JSON.parse(row.courses || '[]') : (row.courses || []);
    const normalizedCourses = Array.from(new Set(rawCourses.map((c: string) => c === 'Chor' ? 'CHO' : c)));
    const parsedPreferences = typeof row.preferences === 'string' ? JSON.parse(row.preferences || '{}') : (row.preferences || {});
    const themeMode = parsedPreferences.themeMode || (
      Object.prototype.hasOwnProperty.call(parsedPreferences, 'darkMode')
        ? (parsedPreferences.darkMode ? 'dark' : 'light')
        : 'system'
    );
    const status = row.status || 'ACTIVE';
    return {
      username: row.username,
      courses: normalizedCourses,
      pin: row.pin || undefined,
      status,
      infoAcknowledged: !!row.info_acknowledged,
      className: String(row.class_name || '11'),
      preferences: { ...DEFAULT_PREFERENCES, ...parsedPreferences, themeMode },
      features: resolveStoredUserFeatures(await readUserFeatureOverrides(row.username || uname), status, false),
    };
  }
  const memoryUser = memoryStore.users[uname];
  if (!memoryUser) return null;
  const memoryStatus = memoryUser.status || 'ACTIVE';
  return {
    username: uname,
    courses: memoryUser.courses || [],
    pin: memoryUser.pin || undefined,
    status: memoryStatus,
    infoAcknowledged: !!memoryUser.infoAcknowledged,
    className: memoryUser.className || '11',
    preferences: { ...DEFAULT_PREFERENCES, ...(memoryUser.preferences || {}) },
    features: resolveStoredUserFeatures(memoryStore.userFeatures[uname], memoryStatus, false),
  };
}

// Read the active VP subject colors (preset or standard) for the daily overview.
export async function dbGetVpSubjectColors(username: string, className: string, presetName = ''): Promise<Record<string, string>> {
  const uname = username.trim().toLowerCase();
  const targetClass = className.trim();
  const preset = presetName.trim();
  if (!uname || !targetClass || !isConnected || !pool) return {};
  const parseColors = (raw: unknown): Record<string, string> => {
    let parsed: unknown = raw;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed || '{}'); } catch { return {}; }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, color] of Object.entries(parsed as Record<string, unknown>)) {
      if (key.startsWith('subject:') && typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) {
        result[key] = color.toLowerCase();
      }
    }
    return result;
  };
  try {
    const [users]: any = await pool.query('SELECT id FROM vp_users WHERE LOWER(username) = LOWER(?)', [uname]);
    const userId = Array.isArray(users) ? users[0]?.id : null;
    if (userId == null) return {};
    if (preset && preset !== '__all__' && preset !== '__admin_standard__') {
      const [rows]: any = await pool.query(
        `SELECT subject_colors_json FROM vp_user_named_plan_filters
         WHERE user_id = ? AND LOWER(name) = LOWER(?) AND LOWER(class_name) = LOWER(?)`,
        [userId, preset, targetClass],
      );
      const presetRow = Array.isArray(rows) ? rows[0] : null;
      if (presetRow) return parseColors(presetRow.subject_colors_json);
    }
    const [rows]: any = await pool.query(
      'SELECT colors_json FROM vp_user_standard_plan_colors WHERE user_id = ? AND LOWER(class_name) = LOWER(?)',
      [userId, targetClass],
    );
    const standardRow = Array.isArray(rows) ? rows[0] : null;
    return standardRow ? parseColors(standardRow.colors_json) : {};
  } catch {
    return {};
  }
}

// Read the subject selection saved in the VP app for a user and class.
export async function dbGetVpSubjectKeys(username: string, className: string): Promise<string[] | null> {
  const uname = username.trim().toLowerCase();
  const targetClass = className.trim();
  if (!uname || !targetClass || !isConnected || !pool) return null;
  try {
    const [rows]: any = await pool.query(
      `SELECT s.subject_key FROM vp_user_subject_selections s
       JOIN vp_users u ON u.id = s.user_id
       WHERE LOWER(u.username) = LOWER(?) AND LOWER(s.class_name) = LOWER(?)`,
      [uname, targetClass],
    );
    return (Array.isArray(rows) ? rows : []).map((row: any) => String(row.subject_key ?? '').trim()).filter(Boolean);
  } catch {
    return null;
  }
}

export async function dbGetUserCourseIds(username: string): Promise<string[]> {
  const uname = username.trim().toLowerCase();
  if (!uname) return [];
  const normalize = (raw: unknown): string[] => {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw || '[]'); } catch { parsed = []; }
    }
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value === 'Chor' ? 'CHO' : value.trim())));
  };
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT courses FROM users WHERE username = ?', [uname]);
    if (rows.length) return normalize(rows[0].courses);
    const [onlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
    const [vpTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    const [subjectTables]: any = await pool.query("SHOW TABLES LIKE 'vp_user_subject_selections'");
    if (!onlyTables.length || !vpTables.length || !subjectTables.length) return [];
    const [vpRows]: any = await pool.query(
      `SELECT DISTINCT s.subject_key FROM vp_only_users o
       JOIN vp_users vp ON vp.id = o.user_id
       LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username)
       JOIN vp_user_subject_selections s ON s.user_id = o.user_id
       WHERE LOWER(vp.username) = LOWER(?) AND calendar_user.username IS NULL`,
      [uname],
    );
    return normalize(vpRows
      .map((row: any) => String(row.subject_key || ''))
      .filter((key: string) => key.startsWith('subject:'))
      .map((key: string) => key.slice('subject:'.length).trim())
      .filter(Boolean));
  }
  const memoryUser = memoryStore.users[uname];
  return memoryUser ? normalize(memoryUser.courses) : [];
}

export async function dbSaveVpOnlyCourses(username: string, courses: string[]): Promise<string[]> {
  const uname = username.trim().toLowerCase();
  if (!isConnected || !pool) throw new Error('VP-only-Nutzer benötigen die gemeinsame Datenbank.');
  const catalog = await dbGetCourses();
  const allowed = new Set(catalog.map(course => course.id));
  const normalized = Array.from(new Set(courses
    .map(value => typeof value === 'string' ? value.trim() : '')
    .filter(Boolean)
    .map(value => value === 'Chor' ? 'CHO' : value)
    .filter(value => allowed.has(value))));
  if (!normalized.length) throw new Error('Bitte wähle Kurse aus.');
  const [rows]: any = await pool.query(
    `SELECT o.user_id, vp.class_name FROM vp_only_users o
     JOIN vp_users vp ON vp.id = o.user_id
     LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username)
     WHERE LOWER(vp.username) = LOWER(?) AND calendar_user.username IS NULL LIMIT 1`,
    [uname],
  );
  if (!rows.length) throw new Error('VP-only-Nutzer nicht gefunden.');
  const userId = rows[0].user_id;
  const className = String(rows[0].class_name || '');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM vp_user_selected_classes WHERE user_id = ?', [userId]);
    if (className) {
      await connection.query('INSERT INTO vp_user_selected_classes(user_id, class_name) VALUES (?, ?)', [userId, className]);
    }
    await connection.query('DELETE FROM vp_user_subject_selections WHERE user_id = ?', [userId]);
    for (const courseId of normalized) {
      await connection.query(
        'INSERT IGNORE INTO vp_user_subject_selections(user_id, class_name, subject_key) VALUES (?, ?, ?)',
        [userId, className, `subject:${courseId}`],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return normalized;
}

export async function dbGetUsersWithCourses(): Promise<Array<{ username: string; status: string; courses: string[] }>> {
  const normalizeCourses = (raw: unknown): string[] => {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw || '[]'); } catch { parsed = []; }
    }
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value === 'Chor' ? 'CHO' : value.trim())));
  };
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT username, status, courses FROM users');
    const users = rows.map((row: any) => ({
      username: String(row.username).toLowerCase(),
      status: String(row.status || 'ACTIVE'),
      courses: normalizeCourses(row.courses),
    }));
    try {
      const [onlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
      const [vpTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
      const [subjectTables]: any = await pool.query("SHOW TABLES LIKE 'vp_user_subject_selections'");
      if (onlyTables.length && vpTables.length) {
        const [vpRows]: any = await pool.query(`
          SELECT vp.username, IF(vp.active = 1 AND o.active = 1, 'VP_ONLY', 'BLOCKED') AS status,
            ${subjectTables.length ? 's.subject_key' : 'NULL AS subject_key'}
          FROM vp_only_users o
          JOIN vp_users vp ON vp.id = o.user_id
          LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username)
          ${subjectTables.length ? 'LEFT JOIN vp_user_subject_selections s ON s.user_id = o.user_id' : ''}
          WHERE calendar_user.username IS NULL
        `);
        const byUser = new Map<string, { username: string; status: string; courses: Set<string> }>();
        for (const row of vpRows) {
          const username = String(row.username).toLowerCase();
          let entry = byUser.get(username);
          if (!entry) {
            entry = { username, status: String(row.status || 'ACTIVE'), courses: new Set() };
            byUser.set(username, entry);
          }
          const key = String(row.subject_key || '');
          if (key.startsWith('subject:')) {
            const id = key.slice('subject:'.length).trim();
            if (id) entry.courses.add(id === 'Chor' ? 'CHO' : id);
          }
        }
        for (const entry of byUser.values()) {
          users.push({ username: entry.username, status: entry.status, courses: Array.from(entry.courses) });
        }
      }
    } catch (error) {
      console.warn('[Database] VP-only-Kurse konnten nicht geladen werden:', (error as Error).message);
    }
    return users;
  }
  return Object.entries(memoryStore.users).map(([username, value]: [string, any]) => ({
    username: username.toLowerCase(),
    status: String(value.status || 'ACTIVE'),
    courses: normalizeCourses(value.courses),
  }));
}

export async function dbGetUsers() {
  if (isConnected && pool) {
    const [vpOnlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
    if (vpOnlyTables.length) {
      const [rows]: any = await pool.query(`
        SELECT username, status, 0 AS vpOnly FROM users
        UNION
        SELECT vp.username, IF(vp.active = 1 AND only_users.active = 1, 'VP_ONLY', 'BLOCKED') AS status, 1 AS vpOnly
        FROM vp_only_users only_users
        JOIN vp_users vp ON vp.id = only_users.user_id
        LEFT JOIN users u ON LOWER(u.username) = LOWER(vp.username)
        WHERE u.username IS NULL
        ORDER BY username ASC
      `);
      const overrides = await readAllUserFeatureOverrides();
      return rows.map((r: any) => {
        const status = r.status || 'ACTIVE';
        return {
          username: r.username,
          status,
          vpOnly: !!r.vpOnly,
          features: resolveStoredUserFeatures(overrides.get(String(r.username || '').toLowerCase()), status, !!r.vpOnly),
        };
      });
    }
    const [rows]: any = await pool.query('SELECT username, status, 0 AS vpOnly FROM users ORDER BY username ASC');
    const overrides = await readAllUserFeatureOverrides();
    return rows.map((r: any) => {
      const status = r.status || 'ACTIVE';
      return {
        username: r.username,
        status,
        vpOnly: false,
        features: resolveStoredUserFeatures(overrides.get(String(r.username || '').toLowerCase()), status, false),
      };
    });
  }
  return Object.keys(memoryStore.users).sort().map(uname => {
    const status = memoryStore.users[uname].status || 'ACTIVE';
    return {
      username: uname,
      status,
      vpOnly: false,
      features: resolveStoredUserFeatures(memoryStore.userFeatures[uname], status, false),
    };
  });
}

export async function dbAcknowledgeInfo(username: string) {
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    await pool.query('UPDATE users SET info_acknowledged = 1 WHERE LOWER(username) = LOWER(?)', [uname]);
    return;
  }
  if (memoryStore.users[uname]) memoryStore.users[uname].infoAcknowledged = true;
}

export async function dbSetInfoAcknowledged(username: string, acknowledged: boolean) {
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    await pool.query('UPDATE users SET info_acknowledged = ? WHERE LOWER(username) = LOWER(?)', [acknowledged ? 1 : 0, uname]);
    const [onlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
    const [vpTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    if (onlyTables.length && vpTables.length) {
      const [rows]: any = await pool.query(`SELECT only_users.user_id FROM vp_only_users only_users JOIN vp_users vp ON vp.id = only_users.user_id LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username) WHERE LOWER(vp.username) = LOWER(?) AND calendar_user.username IS NULL`, [uname]);
      if (rows.length) await pool.query('UPDATE vp_only_users SET info_acknowledged = ? WHERE user_id = ?', [acknowledged ? 1 : 0, rows[0].user_id]);
    }
    return;
  }
  if (memoryStore.users[uname]) memoryStore.users[uname].infoAcknowledged = acknowledged;
}

export async function dbSetVpOnlyInfoAcknowledged(username: string, acknowledged: boolean) {
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    await pool.query(`UPDATE vp_only_users only_users JOIN vp_users vp ON vp.id = only_users.user_id LEFT JOIN users calendar_user ON LOWER(calendar_user.username) = LOWER(vp.username) SET only_users.info_acknowledged = ? WHERE LOWER(vp.username) = LOWER(?) AND calendar_user.username IS NULL`, [acknowledged ? 1 : 0, uname]);
    return;
  } else if (memoryStore.users[uname]) memoryStore.users[uname].infoAcknowledged = acknowledged;
}

export async function dbSaveUser(username: string, data: { courses?: string[]; pin?: string | null; preferences?: any; status?: string; className?: string }) {
  const uname = username.toLowerCase();
  if (data.courses !== undefined && (!Array.isArray(data.courses) || data.courses.length > 200 || data.courses.some(course => typeof course !== 'string' || !course.trim() || course.length > 64))) {
    throw new Error('Ungültige Kursauswahl.');
  }
  const existing = await dbGetUser(uname);

  const rawCourses = data.courses !== undefined ? data.courses : (existing ? existing.courses : []);
  const courses = Array.from(new Set(rawCourses.map((c: string) => c === 'Chor' ? 'CHO' : c)));
  
  let hashedPin: string | null = null;
  if (data.pin === null) {
    hashedPin = null;
  } else if (data.pin !== undefined) {
    hashedPin = data.pin ? hashPin(data.pin) : null;
  } else if (existing && existing.pin) {
    hashedPin = existing.pin;
  }

  const preferences = data.preferences !== undefined 
    ? { ...DEFAULT_PREFERENCES, ...data.preferences } 
    : (existing ? existing.preferences : { ...DEFAULT_PREFERENCES });

  const status = data.status !== undefined ? data.status : (existing ? existing.status : 'ACTIVE');
  const className = data.className !== undefined
    ? String(data.className).trim()
    : String(existing?.className || '11').trim();
  if (!className || className.length > 64) {
    throw new Error('Ungültige Klasse.');
  }

  if (isConnected && pool) {
    await pool.query(
      `INSERT INTO users (username, courses, pin, preferences, status, class_name, info_acknowledged)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE courses = VALUES(courses), pin = VALUES(pin), preferences = VALUES(preferences), status = VALUES(status), class_name = VALUES(class_name)`,
      [uname, JSON.stringify(courses), hashedPin, JSON.stringify(preferences), status, className, existing?.infoAcknowledged ? 1 : 0]
    );
    // Calendar `users.pin` is authoritative. Keep the legacy VP column only
    // for rolling compatibility and VP-only account migration.
    if (data.pin !== undefined) {
      try {
        await pool.query('UPDATE vp_users SET pin_hash = ? WHERE LOWER(username) = LOWER(?)', ['', uname]);
      } catch (error: any) {
        // During a rolling/fresh start, the VP service may not have created its
        // compatibility table yet. `users.pin` is already saved successfully.
        if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
      }
    }
    if (data.courses !== undefined) {
      const [vpRows]: any = await pool.query('SELECT id, class_name FROM vp_users WHERE LOWER(username) = LOWER(?)', [uname]);
      if (vpRows.length) {
        const vpUser = vpRows[0];
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          await connection.query('DELETE FROM vp_user_selected_classes WHERE user_id = ?', [vpUser.id]);
          await connection.query('INSERT INTO vp_user_selected_classes(user_id, class_name) VALUES (?, ?)', [vpUser.id, vpUser.class_name]);
          await connection.query('DELETE FROM vp_user_subject_selections WHERE user_id = ?', [vpUser.id]);
          for (const courseId of courses) {
            await connection.query(
              'INSERT IGNORE INTO vp_user_subject_selections(user_id, class_name, subject_key) VALUES (?, ?, ?)',
              [vpUser.id, vpUser.class_name, `subject:${courseId}`]
            );
          }
          await connection.commit();
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
      }
    }
    if (data.className !== undefined) {
      try {
        await pool.query('UPDATE vp_users SET class_name = ? WHERE LOWER(username) = LOWER(?)', [className, uname]);
      } catch (error: any) {
        if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
      }
    }
    return { username: uname, courses, pin: hashedPin || undefined, preferences, status, className, infoAcknowledged: !!existing?.infoAcknowledged };
  }

  memoryStore.users[uname] = {
    courses,
    pin: hashedPin || undefined,
    preferences,
    status,
    className,
    infoAcknowledged: existing?.infoAcknowledged || false,
  };
  return { username: uname, ...memoryStore.users[uname] };
}

// Compare-and-set prevents a stale setup session from overwriting a newly set PIN.
export async function dbSetRequiredPin(username: string, expectedPin: string | undefined, pin: string) {
  if (!/^\d{4}$/.test(pin)) throw new Error('Die PIN muss exakt vier Ziffern enthalten.');
  const user = await dbGetUser(username);
  if (!user || (user.pin && !user.preferences?.forcePinChange) || user.pin !== expectedPin) return false;
  const preferences = { ...user.preferences, forcePinChange: false };
  if (isConnected && pool) {
    const [result]: any = await pool.query(
      "UPDATE users SET pin = ?, preferences = ? WHERE LOWER(username) = LOWER(?) AND COALESCE(pin, '') = ?",
      [hashPin(pin), JSON.stringify(preferences), username, expectedPin || '']
    );
    return result.affectedRows === 1;
  }
  memoryStore.users[username.toLowerCase()] = { ...memoryStore.users[username.toLowerCase()], pin: hashPin(pin), preferences };
  return true;
}

export async function dbAdminSetUserPin(username: string, pin: string) {
  if (!/^\d{4}$/.test(pin)) {
    throw new Error('Die PIN muss exakt vier Ziffern enthalten.');
  }
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    const [vpOnlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
    const [vpUserTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    if (vpOnlyTables.length && vpUserTables.length) {
      const [vpOnlyRows]: any = await pool.query(
        `SELECT only_users.user_id
         FROM vp_only_users only_users
         JOIN vp_users vp ON vp.id = only_users.user_id
         LEFT JOIN users calendar_users ON LOWER(calendar_users.username) = LOWER(vp.username)
         WHERE LOWER(vp.username) = LOWER(?)
           AND calendar_users.username IS NULL
         LIMIT 1`,
        [uname]
      );
      if (vpOnlyRows.length) {
        await pool.query(
          'UPDATE vp_only_users SET pin_hash = ?, must_change_pin = 1 WHERE user_id = ?',
          [hashPin(pin), vpOnlyRows[0].user_id]
        );
        await pool.query('UPDATE vp_users SET pin_hash = ? WHERE LOWER(username) = LOWER(?)', ['', uname]);
        await deleteUserSessions(uname);
        return { success: true, vpOnly: true };
      }
    }
  }
  const existing = await dbGetUser(uname);
  if (!existing) {
    throw new Error('Kalendernutzer nicht gefunden.');
  }
  if (existing.status === 'ADMIN') {
    throw new Error('Admin-PINs können nur durch den Benutzer selbst geändert werden.');
  }
  const preferences = { ...(existing.preferences || DEFAULT_PREFERENCES), forcePinChange: true };
  return dbSaveUser(uname, { pin, preferences });
}

export async function dbPromoteVpOnlyUser(username: string) {
  if (isConnected && pool) {
    await pool.query('DELETE FROM vp_only_users WHERE LOWER(username) = LOWER(?)', [username.trim()]);
    await pool.query('DELETE FROM vp_only_sessions WHERE LOWER(username) = LOWER(?)', [username.trim()]);
  }
}

export async function dbSetVpOnlyAccountActive(username: string, active: boolean) {
  if (!isConnected || !pool) throw new Error('VP-only-Nutzer benötigen die gemeinsame Datenbank.');
  const value = active ? 1 : 0;
  const [result]: any = await pool.query(
    `UPDATE vp_only_users only_users JOIN vp_users vp ON vp.id = only_users.user_id
     SET only_users.active = ?, vp.active = ? WHERE LOWER(vp.username) = LOWER(?)`,
    [value, value, username.trim()]
  );
  if (!result.affectedRows) {
    const [rows]: any = await pool.query('SELECT 1 FROM vp_only_users WHERE LOWER(username) = LOWER(?) LIMIT 1', [username.trim()]);
    if (!rows.length) throw new Error('VP-only-Nutzer nicht gefunden.');
  }
}

export async function dbRequireVpOnlyPinChange(username: string) {
  if (!isConnected || !pool) throw new Error('VP-only-Nutzer benötigen die gemeinsame Datenbank.');
  const [result]: any = await pool.query(
    'UPDATE vp_only_users SET must_change_pin = 1 WHERE LOWER(username) = LOWER(?)',
    [username.trim()]
  );
  if (!result.affectedRows) {
    const [rows]: any = await pool.query('SELECT 1 FROM vp_only_users WHERE LOWER(username) = LOWER(?) LIMIT 1', [username.trim()]);
    if (!rows.length) throw new Error('VP-only-Nutzer nicht gefunden.');
  }
}

export async function dbResetVpOnlyPin(username: string) {
  if (!isConnected || !pool) throw new Error('VP-only-Nutzer benötigen die gemeinsame Datenbank.');
  const [result]: any = await pool.query(
    `UPDATE vp_only_users only_users JOIN vp_users vp ON vp.id = only_users.user_id
     SET only_users.pin_hash = '', only_users.must_change_pin = 1, vp.pin_hash = ''
     WHERE LOWER(vp.username) = LOWER(?)`,
    [username.trim()]
  );
  if (!result.affectedRows) {
    const [rows]: any = await pool.query('SELECT 1 FROM vp_only_users WHERE LOWER(username) = LOWER(?) LIMIT 1', [username.trim()]);
    if (!rows.length) throw new Error('VP-only-Nutzer nicht gefunden.');
  }
  await deleteUserSessions(username);
}

export async function dbResetUserPin(username: string) {
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    const [onlyTables]: any = await pool.query("SHOW TABLES LIKE 'vp_only_users'");
    const [vpTables]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    if (onlyTables.length && vpTables.length) {
      const [rows]: any = await pool.query(
        `SELECT only_users.user_id FROM vp_only_users only_users
         JOIN vp_users vp ON vp.id = only_users.user_id
         LEFT JOIN users calendar_users ON LOWER(calendar_users.username) = LOWER(vp.username)
         WHERE LOWER(vp.username) = LOWER(?) AND calendar_users.username IS NULL LIMIT 1`,
        [uname]
      );
      if (rows.length) {
        await dbResetVpOnlyPin(uname);
        return;
      }
    }
  }
  const existing = await dbGetUser(uname);
  if (!existing) throw new Error('Kalendernutzer nicht gefunden.');
  await dbSaveUser(uname, {
    pin: null,
    preferences: { ...(existing.preferences || DEFAULT_PREFERENCES), forcePinChange: true }
  });
  await deleteUserSessions(uname);
}

export async function dbCreateVpOnlyUser(data: {
  username: string;
  pin: string;
  className: string;
  createdBy: string;
  ntfyTopic: string;
  ntfyUsername: string;
  ntfyPassword: string;
}) {
  const uname = data.username.trim().toLowerCase();
  if (!/^[A-Za-z0-9._-]{3,64}$/.test(uname)) throw new Error('Ungültiger Benutzername.');
  if (!/^\d{4}$/.test(data.pin)) throw new Error('VP-only-Nutzer brauchen eine vierstellige Start-PIN.');
  const className = data.className.trim();
  if (!className || className.length > 64) throw new Error('Ungültige Klasse.');
  const encryptedPassword = fernetEncrypt(data.ntfyPassword);
  if (isConnected && pool) {
    const [existingCalendar]: any = await pool.query('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)', [uname]);
    if (existingCalendar.length) throw new Error('Name bereits vergeben.');
    const [existingVp]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    if (!existingVp.length) throw new Error('VP-Tabellen sind noch nicht migriert. Starte den VP-Dienst einmal neu.');
    const [existingVpUser]: any = await pool.query('SELECT 1 FROM vp_users WHERE LOWER(username) = LOWER(?)', [uname]);
    if (existingVpUser.length) throw new Error('Name bereits vergeben.');
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result]: any = await connection.query(
        `INSERT INTO vp_users(username, pin_hash, class_name, active, ntfy_topic, ntfy_username, ntfy_password_encrypted, created_at)
         VALUES (?, '', ?, 1, ?, ?, ?, ?)`,
        [uname, className, data.ntfyTopic, data.ntfyUsername, encryptedPassword, new Date().toISOString()]
      );
      await connection.query(
        `INSERT INTO vp_only_users(username, user_id, pin_hash, active, must_change_pin, created_by, created_at)
         VALUES (?, ?, ?, 1, 1, ?, ?)`,
        [uname, result.insertId, hashPin(data.pin), data.createdBy.toLowerCase(), new Date().toISOString()]
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return { username: uname, status: 'VP_ONLY', vpOnly: true };
  }
  throw new Error('VP-only-Nutzer benötigen die gemeinsame Datenbank.');
}

export async function dbDeleteUser(username: string) {
  completionMemoryStore.delete(username.trim().toLowerCase());
  const uname = username.toLowerCase();
  if (isConnected && pool) {
    try {
      await pool.query('DELETE FROM user_features WHERE LOWER(username) = LOWER(?)', [uname]);
    } catch (error: any) {
      if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
    }
    const [vpRows]: any = await pool.query("SHOW TABLES LIKE 'vp_users'");
    if (vpRows.length) {
      await pool.query('DELETE FROM vp_users WHERE LOWER(username) = LOWER(?)', [uname]);
    }
    await pool.query('DELETE FROM users WHERE username = ?', [uname]);
  } else {
    delete memoryStore.users[uname];
  }
  delete memoryStore.userFeatures[uname];
}

// Course Operations
export async function dbGetCourses(): Promise<Course[]> {
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT id, name, teacher, type FROM courses ORDER BY sort_order ASC, name ASC');
    return rows.map((r: any) => ({
      id: r.id,
      name: r.name,
      teacher: r.teacher,
      type: r.type
    }));
  }
  return memoryStore.courses;
}

export async function dbSaveCourse(course: Course) {
  if (isConnected && pool) {
    const [existing]: any = await pool.query('SELECT COUNT(*) as count FROM courses');
    const nextOrder = existing[0]?.count || 0;
    await pool.query(
      `INSERT INTO courses (id, name, teacher, type, sort_order)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), teacher = VALUES(teacher), type = VALUES(type)`,
      [course.id, course.name, course.teacher, course.type, nextOrder]
    );
    return course;
  }
  const idx = memoryStore.courses.findIndex(c => c.id === course.id);
  if (idx !== -1) {
    memoryStore.courses[idx] = course;
  } else {
    memoryStore.courses.push(course);
  }
  return course;
}

export async function dbDeleteCourse(id: string) {
  if (isConnected && pool) {
    await pool.query('DELETE FROM courses WHERE id = ?', [id]);
    return true;
  }
  memoryStore.courses = memoryStore.courses.filter(c => c.id !== id);
  return true;
}

export async function dbReorderCourses(courseIds: string[]) {
  if (isConnected && pool) {
    for (let index = 0; index < courseIds.length; index++) {
      await pool.query('UPDATE courses SET sort_order = ? WHERE id = ?', [index, courseIds[index]]);
    }
    return true;
  }
  const sorted: Course[] = [];
  courseIds.forEach(id => {
    const found = memoryStore.courses.find(c => c.id === id);
    if (found) sorted.push(found);
  });
  memoryStore.courses.filter(c => !courseIds.includes(c.id)).forEach(c => sorted.push(c));
  memoryStore.courses = sorted;
  return true;
}

export async function dbResetCoursesToDefaults(): Promise<Course[]> {
  if (isConnected && pool) {
    await pool.query('DELETE FROM courses');
    for (let i = 0; i < DEFAULT_COURSES.length; i++) {
      const c = DEFAULT_COURSES[i];
      await pool.query(
        'INSERT INTO courses (id, name, teacher, type, sort_order) VALUES (?, ?, ?, ?, ?)',
        [c.id, c.name, c.teacher, c.type, i]
      );
    }
    return dbGetCourses();
  }
  memoryStore.courses = [...DEFAULT_COURSES];
  return memoryStore.courses;
}

async function dbLoadPrivateCalendar(username: string): Promise<PrivateCalendarData> {
  const normalized = username.toLowerCase();
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT nonce, ciphertext, auth_tag FROM user_private_calendar_data WHERE username = ?', [normalized]);
    return rows.length ? decryptPrivateData(normalized, rows[0]) : { categories: [], events: [] };
  }
  return structuredClone(privateMemoryStore.get(normalized) || { categories: [], events: [] });
}

async function dbStorePrivateCalendar(username: string, data: PrivateCalendarData): Promise<void> {
  const normalized = username.toLowerCase();
  if (isConnected && pool) {
    const encrypted = encryptPrivateData(normalized, data);
    await pool.query(
      `INSERT INTO user_private_calendar_data(username, nonce, ciphertext, auth_tag, crypto_version)
       VALUES (?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE nonce=VALUES(nonce), ciphertext=VALUES(ciphertext), auth_tag=VALUES(auth_tag), crypto_version=1`,
      [normalized, encrypted.nonce, encrypted.ciphertext, encrypted.authTag]
    );
    return;
  }
  privateMemoryStore.set(normalized, structuredClone(data));
}

export async function dbGetPrivateCalendar(username: string): Promise<PrivateCalendarData> {
  return dbLoadPrivateCalendar(username);
}

export async function dbCreatePrivateCategory(username: string, category: any) {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    if (data.categories.length >= 5) throw new Error('CATEGORY_LIMIT');
    if (data.categories.some(c => c.name.toLocaleLowerCase('de-DE') === category.name.toLocaleLowerCase('de-DE'))) throw new Error('CATEGORY_DUPLICATE');
    data.categories.push({ ...category, isPrivate: true, sort_order: data.categories.length });
    await dbStorePrivateCalendar(username, data);
    return data.categories.at(-1);
  });
}

export async function dbUpdatePrivateCategoryColor(username: string, categoryId: string, color: string) {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    const category = data.categories.find(c => c.id === categoryId);
    if (!category) return null;
    category.color = color;
    await dbStorePrivateCalendar(username, data);
    return category;
  });
}

export async function dbDeletePrivateCategory(username: string, categoryId: string): Promise<boolean> {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    if (!data.categories.some(c => c.id === categoryId)) return false;
    data.categories = data.categories.filter(c => c.id !== categoryId);
    data.events = data.events.filter(e => e.type !== categoryId);
    await dbStorePrivateCalendar(username, data);
    return true;
  });
}

export async function dbCreatePrivateEvent(username: string, event: any) {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    const category = data.categories.find(c => c.id === event.type);
    if (!category) return null;
    data.events.push({ ...event, endDate: event.endDate || event.date, courseId: `PRIVATE:${category.name}`, author: username.toLowerCase(), updatedAt: new Date().toISOString() });
    await dbStorePrivateCalendar(username, data);
    return data.events.at(-1);
  });
}

export async function dbUpdatePrivateEvent(username: string, id: string, update: any) {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    const index = data.events.findIndex(e => e.id === id);
    if (index < 0) return null;
    const nextType = update.type ?? data.events[index].type;
    const category = data.categories.find(c => c.id === nextType);
    if (!category) throw new Error('PRIVATE_CATEGORY_FORBIDDEN');
    const nextEvent = { ...data.events[index], ...update, id, courseId: `PRIVATE:${category.name}`, author: username.toLowerCase(), updatedAt: new Date().toISOString() };
    if (!nextEvent.endDate || nextEvent.endDate < nextEvent.date) nextEvent.endDate = nextEvent.date;
    data.events[index] = nextEvent;
    await dbStorePrivateCalendar(username, data);
    return data.events[index];
  });
}

export async function dbDeletePrivateEvent(username: string, id: string): Promise<boolean> {
  return withPrivateMutation(username, async () => {
    const data = await dbLoadPrivateCalendar(username);
    const before = data.events.length;
    data.events = data.events.filter(e => e.id !== id);
    if (before === data.events.length) return false;
    await dbStorePrivateCalendar(username, data);
    return true;
  });
}

export async function dbCleanupExpiredEvents(): Promise<number> {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 18);
  const cutoffDate = cutoff.toISOString().slice(0, 10);
  let removed = 0;
  if (isConnected && pool) {
    const [result]: any = await pool.query(`DELETE FROM events WHERE COALESCE(NULLIF(end_date, ''), date) < ?`, [cutoffDate]);
    removed += result.affectedRows || 0;
    const [users]: any = await pool.query('SELECT username FROM user_private_calendar_data');
    for (const row of users) {
      const data = await dbLoadPrivateCalendar(row.username);
      const before = data.events.length;
      data.events = data.events.filter(e => (e.endDate || e.date) >= cutoffDate);
      if (data.events.length !== before) await dbStorePrivateCalendar(row.username, data);
      removed += before - data.events.length;
    }
    return removed;
  }
  const before = memoryStore.events.length;
  memoryStore.events = memoryStore.events.filter(e => (e.endDate || e.date) >= cutoffDate);
  removed += before - memoryStore.events.length;
  for (const [username, data] of privateMemoryStore) {
    const privateBefore = data.events.length;
    data.events = data.events.filter(e => (e.endDate || e.date) >= cutoffDate);
    privateMemoryStore.set(username, data);
    removed += privateBefore - data.events.length;
  }
  return removed;
}

// Event Operations (with Soft Delete)
export async function dbGetEvents(includeDeleted = false, visibleCourses?: string[]) {
  if (isConnected && pool) {
    const query = includeDeleted
      ? "SELECT events.*, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at_version FROM events ORDER BY date ASC, start_time ASC"
      : "SELECT events.*, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at_version FROM events WHERE deleted_at IS NULL ORDER BY date ASC, start_time ASC";
    const [rows]: any = await pool.query(query);
    const events = rows.map((r: any) => ({
      id: r.id,
      title: r.title,
      date: r.date,
      endDate: r.end_date || undefined,
      startTime: r.start_time || undefined,
      endTime: r.end_time || undefined,
      courseId: r.course_id,
      type: r.type,
      description: r.description || '',
      author: r.author || '',
      attachments: typeof r.attachments === 'string' ? JSON.parse(r.attachments || '[]') : (r.attachments || []),
      updatedAt: r.updated_at_version || (r.updated_at ? new Date(r.updated_at).toISOString() : undefined),
      deletedAt: r.deleted_at || undefined,
      deletedBy: r.deleted_by || undefined
    }));
    if (!visibleCourses) return events;
    const allowed = new Set(visibleCourses.map(String));
    return events.filter((event: any) => event.courseId === 'ALLGEMEIN' || allowed.has(String(event.courseId)));
  }
  const events = memoryStore.events
    .filter(e => includeDeleted || !e.deletedAt)
    .map(e => ({ ...e }));
  if (!visibleCourses) return events;
  const allowed = new Set(visibleCourses.map(String));
  return events.filter((event: any) => event.courseId === 'ALLGEMEIN' || allowed.has(String(event.courseId)));
}

export async function dbGetEventById(id: string) {
  if (isConnected && pool) {
    const [rows]: any = await pool.query("SELECT events.*, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at_version FROM events WHERE id = ?", [id]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      title: r.title,
      date: r.date,
      endDate: r.end_date || undefined,
      startTime: r.start_time || undefined,
      endTime: r.end_time || undefined,
      courseId: r.course_id,
      type: r.type,
      description: r.description || '',
      author: r.author || '',
      attachments: typeof r.attachments === 'string' ? JSON.parse(r.attachments || '[]') : (r.attachments || []),
      updatedAt: r.updated_at_version || (r.updated_at ? new Date(r.updated_at).toISOString() : undefined),
      deletedAt: r.deleted_at || undefined,
      deletedBy: r.deleted_by || undefined
    };
  }
  const found = memoryStore.events.find(e => e.id === id);
  return found ? { ...found } : null;
}

export async function dbCreateEvent(event: any) {
  event.updatedAt = new Date().toISOString();
  if (isConnected && pool) {
    await pool.query(
      `INSERT INTO events (id, title, date, end_date, start_time, end_time, course_id, type, description, author, attachments, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        event.id,
        event.title,
        event.date,
        event.endDate || event.date,
        event.startTime || null,
        event.endTime || null,
        event.courseId,
        event.type,
        event.description || '',
        event.author || '',
        JSON.stringify(event.attachments || [])
      ]
    );
    return event;
  }
  memoryStore.events.push(event);
  return event;
}

function mysqlTimestampFromIso(value: string): string | null {
  const preciseMatch = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{1,6})Z$/.exec(value);
  if (preciseMatch) return `${preciseMatch[1].replace('T', ' ')}.${preciseMatch[2].padEnd(6, '0')}`;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.toISOString().slice(0, 23).replace('T', ' ')}000`;
}

export async function dbUpdateEvent(id: string, data: any, expectedUpdatedAt?: string, editedBy?: string) {
  if (isConnected && pool) {
    const [existing]: any = await pool.query("SELECT events.*, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at_version FROM events WHERE id = ?", [id]);
    if (existing.length === 0) return null;
    const current = existing[0];

    const title = data.title !== undefined ? data.title : current.title;
    const date = data.date !== undefined ? data.date : current.date;
    let endDate = data.endDate !== undefined ? data.endDate : current.end_date;
    const startTime = data.startTime !== undefined ? data.startTime : current.start_time;
    const endTime = data.endTime !== undefined ? data.endTime : current.end_time;
    const courseId = data.courseId !== undefined ? data.courseId : current.course_id;
    const type = data.type !== undefined ? data.type : current.type;
    const description = data.description !== undefined ? data.description : current.description;
    const attachments = data.attachments !== undefined ? JSON.stringify(data.attachments) : current.attachments;

    if (!endDate || endDate < date) endDate = date;

    const expectedTimestamp = expectedUpdatedAt ? mysqlTimestampFromIso(expectedUpdatedAt) : null;
    if (expectedUpdatedAt && !expectedTimestamp) return null;
    const [result]: any = await pool.query(
      `UPDATE events 
       SET title = ?, date = ?, end_date = ?, start_time = ?, end_time = ?, course_id = ?, type = ?, description = ?, attachments = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?${expectedTimestamp ? ' AND updated_at = ?' : ''}`,
      expectedTimestamp
        ? [title, date, endDate, startTime, endTime, courseId, type, description, attachments, editedBy || current.updated_by || null, id, expectedTimestamp]
        : [title, date, endDate, startTime, endTime, courseId, type, description, attachments, editedBy || current.updated_by || null, id]
    );
    if (result.affectedRows !== 1) return null;

    return {
      id,
      title,
      date,
      endDate,
      startTime,
      endTime,
      courseId,
      type,
      description,
      author: current.author,
      attachments: typeof attachments === 'string' ? JSON.parse(attachments) : attachments,
      updatedAt: current.updated_at_version || (current.updated_at ? new Date(current.updated_at).toISOString() : new Date().toISOString())
    };
  }

  const idx = memoryStore.events.findIndex(e => e.id === id);
  if (idx !== -1) {
    const current = memoryStore.events[idx];
    if (expectedUpdatedAt && current.updatedAt && current.updatedAt !== expectedUpdatedAt) return null;
    const nextUpdateAt = new Date(Math.max(Date.now(), (current.updatedAt ? new Date(current.updatedAt).getTime() : 0) + 1)).toISOString();
    const nextEvent = { ...current, ...data, updatedBy: editedBy || current.updatedBy, updatedAt: nextUpdateAt };
    if (!nextEvent.endDate || nextEvent.endDate < nextEvent.date) nextEvent.endDate = nextEvent.date;
    memoryStore.events[idx] = nextEvent;
    return memoryStore.events[idx];
  }
  return null;
}

// Soft Delete
export async function dbDeleteEvent(id: string, deletedBy: string) {
  if (isConnected && pool) {
    await pool.query('UPDATE events SET deleted_at = NOW(), deleted_by = ? WHERE id = ?', [deletedBy, id]);
    return true;
  }
  const event = memoryStore.events.find(e => e.id === id);
  if (event) {
    event.deletedAt = new Date().toISOString();
    event.deletedBy = deletedBy;
  }
  return true;
}

// Restore
export async function dbRestoreEvent(id: string) {
  if (isConnected && pool) {
    await pool.query('UPDATE events SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', [id]);
    return true;
  }
  const event = memoryStore.events.find(e => e.id === id);
  if (event) {
    delete event.deletedAt;
    delete event.deletedBy;
  }
  return true;
}

// Admin Operations
export async function dbGetAdmins(): Promise<string[]> {
  const set = new Set<string>();
  if (isConnected && pool) {
    const [userAdmins]: any = await pool.query("SELECT username FROM users WHERE status = 'ADMIN'");
    userAdmins.forEach((r: any) => set.add(r.username.toLowerCase()));
    return Array.from(set);
  }
  memoryStore.admins.forEach(a => set.add(a.toLowerCase()));
  Object.keys(memoryStore.users).forEach(u => {
    if (memoryStore.users[u].status === 'ADMIN') set.add(u.toLowerCase());
  });
  return Array.from(set);
}

export async function dbIsAdmin(username: string): Promise<boolean> {
  if (!username) return false;
  const uname = username.toLowerCase().trim();
  if (isConnected && pool) {
    const [userRows]: any = await pool.query("SELECT status FROM users WHERE username = ?", [uname]);
    return userRows.length > 0 && userRows[0].status === 'ADMIN';
  }
  const memUser = memoryStore.users[uname];
  if (memUser && memUser.status === 'ADMIN') return true;
  return memoryStore.admins.map(a => a.toLowerCase()).includes(uname);
}

export async function dbAddAdmin(username: string): Promise<string[]> {
  if (!username) return dbGetAdmins();
  const uname = username.toLowerCase().trim();
  if (isConnected && pool) {
    await pool.query("UPDATE users SET status = 'ADMIN' WHERE username = ?", [uname]);
  } else {
    if (!memoryStore.admins.includes(uname)) {
      memoryStore.admins.push(uname);
    }
  }
  return dbGetAdmins();
}

export async function dbRemoveAdmin(username: string): Promise<string[]> {
  if (!username) return dbGetAdmins();
  const uname = username.toLowerCase().trim();
  if (isConnected && pool) {
    await pool.query("UPDATE users SET status = 'ACTIVE' WHERE username = ?", [uname]);
  } else {
    memoryStore.admins = memoryStore.admins.filter(a => a !== uname);
  }
  return dbGetAdmins();
}

// Category Operations
export async function dbGetCategories() {
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT * FROM event_categories ORDER BY sort_order ASC');
    return rows.map((r: any) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      // MariaDB-Treiber können TINYINT(1) je nach Konfiguration als Zahl oder
      // als String liefern. `!!'0'` wäre fälschlich wahr und würde jede
      // öffentliche Kategorie als gesperrt behandeln.
      locked: r.locked === true || r.locked === 1 || r.locked === '1',
      sort_order: r.sort_order
    }));
  }
  return [...memoryStore.categories].sort((a, b) => a.sort_order - b.sort_order);
}

export async function dbSaveCategory(category: { id: string; name: string; color: string; sort_order?: number; locked?: boolean }) {
  if (isConnected && pool) {
    const sortOrder = category.sort_order !== undefined ? category.sort_order : 999;
    await pool.query(
      `INSERT INTO event_categories (id, name, color, sort_order, locked)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), color = VALUES(color), sort_order = VALUES(sort_order), locked = VALUES(locked)`,
      [category.id, category.name, category.color, sortOrder, category.locked ? 1 : 0]
    );
    return category;
  }
  const idx = memoryStore.categories.findIndex(c => c.id === category.id);
  const sortOrder = category.sort_order !== undefined ? category.sort_order : (idx >= 0 ? memoryStore.categories[idx].sort_order : 999);
  const newCat = { ...category, sort_order: sortOrder };
  if (idx >= 0) {
    memoryStore.categories[idx] = newCat;
  } else {
    memoryStore.categories.push(newCat);
  }
  return newCat;
}

export async function dbDeleteCategory(id: string) {
  if (isConnected && pool) {
    await pool.query('DELETE FROM event_categories WHERE id = ?', [id]);
    return true;
  }
  memoryStore.categories = memoryStore.categories.filter(c => c.id !== id);
  return true;
}

export async function dbReorderCategories(categoryIds: string[]) {
  if (isConnected && pool) {
    for (let index = 0; index < categoryIds.length; index++) {
      await pool.query('UPDATE event_categories SET sort_order = ? WHERE id = ?', [index, categoryIds[index]]);
    }
    return true;
  }
  const sorted: any[] = [];
  categoryIds.forEach(id => {
    const found = memoryStore.categories.find(c => c.id === id);
    if (found) sorted.push(found);
  });
  memoryStore.categories.filter(c => !categoryIds.includes(c.id)).forEach(c => sorted.push(c));
  memoryStore.categories = sorted;
  return true;
}


export async function dbGetCompletedEventIds(username: string): Promise<Set<string>> {
  const owner = username.trim().toLowerCase();
  if (isConnected && pool) {
    const [rows]: any = await pool.query('SELECT event_id FROM user_event_completions WHERE username = ?', [owner]);
    return new Set(rows.map((row: any) => String(row.event_id)));
  }
  return new Set(completionMemoryStore.get(owner) || []);
}

export async function dbSetEventCompleted(username: string, eventId: string, completed: boolean): Promise<void> {
  const owner = username.trim().toLowerCase();
  if (isConnected && pool) {
    if (completed) {
      await pool.query('INSERT IGNORE INTO user_event_completions (username, event_id) VALUES (?, ?)', [owner, eventId]);
    } else {
      await pool.query('DELETE FROM user_event_completions WHERE username = ? AND event_id = ?', [owner, eventId]);
    }
    return;
  }
  const ids = completionMemoryStore.get(owner) || new Set<string>();
  if (completed) ids.add(eventId); else ids.delete(eventId);
  completionMemoryStore.set(owner, ids);
}
