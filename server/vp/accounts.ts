import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import mysql from 'mysql2/promise';
import argon2 from 'argon2';
import { notificationAppliesAtFromEventKey } from './notifications.ts';
import type { SavedPlanFilter } from './types.ts';
import { generateNtfyPassword } from '../ntfyPassword.ts';
import { parseUserFeatureOverrides, resolveUserFeatures } from '../userFeatures.ts';
import type { UserFeatureOverrides, UserFeatures } from '../userFeatures.ts';

export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_LOCK_BASE_MS = 5 * 60_000;
export const LOGIN_LOCK_MAX_MS = 7 * 86_400_000;
export const LOGIN_ESCALATION_WINDOW_MS = 30 * 86_400_000;
export const LOGIN_MAX_FAILURES = 5;
export const SESSION_LIFETIME_MS = 14 * 86_400_000;
export const DEFAULT_LESSON_NOTIFICATION_TIMES = ['07:00', '09:10', '11:00', '13:15'] as const;
export const DEFAULT_CALENDAR_NOTIFICATION_TIME = '16:00';
export const DEFAULT_CALENDAR_NOTIFICATION_DAYS_BEFORE = 1;
export const MAX_CALENDAR_NOTIFICATION_DAYS_BEFORE = 30;

export class LoginLockedError extends Error {
  readonly remainingSeconds: number;
  constructor(remainingSeconds: number) {
    super('Zu viele Fehlversuche');
    this.name = 'LoginLockedError';
    this.remainingSeconds = Math.max(1, Math.trunc(remainingSeconds));
  }
}

export class IpLoginLockedError extends LoginLockedError {
  constructor(remainingSeconds: number) {
    super(remainingSeconds);
    this.name = 'IpLoginLockedError';
  }
}

export interface User {
  id: number;
  username: string;
  class_name: string;
  active: boolean;
  ntfy_topic: string;
  ntfy_username: string;
  ntfy_password: string;
  vp_only: boolean;
  must_change_pin: boolean;
  info_acknowledged: boolean;
  vp_block_mode?: boolean;
  vp_show_times?: boolean;
  onboarding_done?: boolean;
  features?: UserFeatures;
}

export interface Session {
  user: User;
  csrf_token: string;
}

export interface NotifySettings {
  lesson_notifications_enabled: boolean;
  lesson_notification_times: readonly string[];
  daily_summary_day_before: boolean;
  calendar_notifications_enabled: boolean;
  calendar_notification_time: string;
  calendar_notification_times: Record<string, string>;
  calendar_notification_days_before: number;
  calendar_notification_days_before_by_type: Record<string, number>;
  calendar_notification_types: readonly string[];
}

export interface CalendarEventTypeOption {
  id: string;
  label: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  course_id: string;
  event_type: string;
  description: string;
  author: string;
}

export interface NotificationRecipient {
  user: User;
  selected_classes: readonly string[];
  subject_selections: Record<string, Set<string>>;
  notify_settings: NotifySettings;
  calendar_courses: Set<string>;
  selected_teachers: readonly string[];
}

export interface CreateUserOptions {
  ntfy_topic: string;
  ntfy_username: string;
  ntfy_password: string;
}

export interface PrivateCalendarData {
  categories: unknown[];
  events: unknown[];
}

type Row = Record<string, unknown>;
type DbResult = { rows: Row[]; affectedRows: number; insertId: number };
interface DbConnection {
  query(sql: string, params?: readonly unknown[]): Promise<DbResult>;
  exec(sql: string): Promise<void>;
}
type Backend =
  | { kind: 'sqlite'; path: string }
  | { kind: 'mysql'; config: mysql.PoolOptions };

const EMPTY_SETTINGS: NotifySettings = {
  lesson_notifications_enabled: true,
  lesson_notification_times: DEFAULT_LESSON_NOTIFICATION_TIMES,
  daily_summary_day_before: false,
  calendar_notifications_enabled: false,
  calendar_notification_time: DEFAULT_CALENDAR_NOTIFICATION_TIME,
  calendar_notification_times: {},
  calendar_notification_days_before: DEFAULT_CALENDAR_NOTIFICATION_DAYS_BEFORE,
  calendar_notification_days_before_by_type: {},
  calendar_notification_types: [],
};

function dbTime(date = new Date()): string {
  return date.toISOString();
}

function parseTime(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value !== 'string') return null;
  const parsed = new Date(value.endsWith('Z') || /[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === 1n || value === '1';
}

function asNumber(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : Number(value ?? 0);
}

function asBytes(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePlanSubjectColors(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new ValueError('Die Farben des Presets sind ungültig.');
  const entries = Object.entries(value);
  if (entries.length > 128) throw new ValueError('Zu viele Farben im Preset.');
  const colors: Record<string, string> = {};
  for (const [key, color] of entries) {
    if (!key.startsWith('subject:') || key.length > 160 || typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
      throw new ValueError('Die Farben des Presets sind ungültig.');
    }
    colors[key] = color.toLowerCase();
  }
  return colors;
}

function readPlanSubjectColors(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    return validatePlanSubjectColors(JSON.parse(raw));
  } catch {
    return {};
  }
}

function safeCompare(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function validateUsername(username: string): string {
  const value = username.trim();
  if (value.length < 3 || value.length > 64) throw new ValueError('Der Benutzername muss 3 bis 64 Zeichen lang sein.');
  if (!/^[\p{L}\p{N}._-]+$/u.test(value)) {
    throw new ValueError('Der Benutzername darf nur Buchstaben, Zahlen, Punkt, Unterstrich und Bindestrich enthalten.');
  }
  return value;
}

export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

export function validatePin(pin: string): void {
  if (!/^[0-9]{4}$/.test(pin)) throw new ValueError('Die PIN muss genau vier Ziffern enthalten.');
}

export function legacyPinHash(pin: string): string {
  return createHash('sha256').update(`${pin}_calle_salt_2026`, 'utf8').digest('hex');
}

export function hashSharedPin(pin: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pin, salt, 64, { N: 2 ** 14, r: 8, p: 1 }).toString('hex')}`;
}

export function verifySharedPin(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3 || !/^(?:[0-9a-f]{2})+$/i.test(parts[1] ?? '') || !/^(?:[0-9a-f]{2})+$/i.test(parts[2] ?? '')) return false;
    const salt = Buffer.from(parts[1]!, 'hex');
    const expected = Buffer.from(parts[2]!, 'hex');
    try {
      return safeCompare(scryptSync(pin, salt, expected.length, { N: 2 ** 14, r: 8, p: 1 }), expected);
    } catch {
      return false;
    }
  }
  if (/^[0-9a-f]{64}$/i.test(stored)) return safeCompare(Buffer.from(legacyPinHash(pin), 'hex'), Buffer.from(stored, 'hex'));
  return safeCompare(Buffer.from(pin), Buffer.from(stored));
}

function privateDataSecret(secret?: string): string {
  const resolved = secret || process.env.CALENDAR_PRIVATE_DATA_KEY || process.env.APP_ENCRYPTION_KEY || '';
  if (resolved) return resolved;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('CALENDAR_PRIVATE_DATA_KEY oder APP_ENCRYPTION_KEY muss in Produktion gesetzt sein.');
  }
  return 'development-only-private-calendar-key';
}

function privateDataKey(secret?: string): Buffer {
  return createHash('sha256').update(privateDataSecret(secret), 'utf8').digest();
}

function applySqlitePermissions(path: string, mode: number, target: 'directory' | 'database'): void {
  if (process.platform === 'win32') {
    throw new Error('SQLite account storage requires POSIX file permissions on this platform.');
  }
  try {
    chmodSync(path, mode);
  } catch (error) {
    throw new Error(`Cannot secure SQLite ${target} permissions at ${path}.`, { cause: error });
  }
}

function hasMysqlErrorCode(error: unknown, code: string, errno: number): boolean {
  if (error === null || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; errno?: unknown };
  return candidate.code === code || candidate.errno === errno;
}

async function ignoreMysqlDuplicateColumn(operation: Promise<DbResult>): Promise<void> {
  try {
    await operation;
  } catch (error) {
    if (!hasMysqlErrorCode(error, 'ER_DUP_FIELDNAME', 1060)) throw error;
  }
}

async function ignoreMissingOrDuplicateMysqlCalendarColumn(operation: Promise<DbResult>): Promise<void> {
  try {
    await operation;
  } catch (error) {
    if (!hasMysqlErrorCode(error, 'ER_DUP_FIELDNAME', 1060) && !hasMysqlErrorCode(error, 'ER_NO_SUCH_TABLE', 1146)) throw error;
  }
}

async function ignoreMissingMysqlCalendarTables(operation: Promise<DbResult>): Promise<void> {
  try {
    await operation;
  } catch (error) {
    if (!hasMysqlErrorCode(error, 'ER_NO_SUCH_TABLE', 1146)) throw error;
  }
}

const ACCOUNT_PIN_HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 2,
  hashLength: 32,
} as const;

const ACCOUNT_PIN_REHASH_OPTIONS = {
  memoryCost: ACCOUNT_PIN_HASH_OPTIONS.memoryCost,
  timeCost: ACCOUNT_PIN_HASH_OPTIONS.timeCost,
  parallelism: ACCOUNT_PIN_HASH_OPTIONS.parallelism,
} as const;

export async function hashAccountPin(pin: string): Promise<string> {
  return argon2.hash(pin, ACCOUNT_PIN_HASH_OPTIONS);
}

export async function verifyAccountPin(stored: string | null | undefined, pin: string): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!stored) return { valid: false, needsRehash: false };
  if (!stored.startsWith('$argon2')) {
    const valid = verifySharedPin(pin, stored);
    return { valid, needsRehash: valid };
  }
  try {
    const valid = await argon2.verify(stored, pin);
    const encoded = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$([^$]+)\$([^$]+)$/.exec(stored);
    const hasExpectedLengths = encoded !== null
      && Buffer.from(encoded[1]!, 'base64').length === 16
      && Buffer.from(encoded[2]!, 'base64').length === ACCOUNT_PIN_HASH_OPTIONS.hashLength;
    const needsRehash = valid && (
      !hasExpectedLengths || argon2.needsRehash(stored, ACCOUNT_PIN_REHASH_OPTIONS)
    );
    return { valid, needsRehash };
  } catch {
    const valid = verifySharedPin(pin, stored);
    return { valid, needsRehash: valid };
  }
}

function fernetKey(key: string): Buffer {
  const decoded = Buffer.from(key, 'base64url');
  if (decoded.length !== 32) throw new Error('APP_ENCRYPTION_KEY fehlt oder ist ungültig.');
  return decoded;
}

export function encryptFernet(plaintext: string, key: string, now = Date.now()): Buffer {
  const rawKey = fernetKey(key);
  const version = Buffer.from([0x80]);
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigUInt64BE(BigInt(Math.floor(now / 1000)), 0);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-cbc', rawKey.subarray(16), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const signed = Buffer.concat([version, timestamp, iv, encrypted]);
  const signature = createHmac('sha256', rawKey.subarray(0, 16)).update(signed).digest();
  return Buffer.from(Buffer.concat([signed, signature]).toString('base64url'), 'utf8');
}

export function decryptFernet(token: Uint8Array, key: string): string {
  const rawKey = fernetKey(key);
  const decoded = Buffer.from(Buffer.from(token).toString('utf8'), 'base64url');
  if (decoded.length < 73 || decoded[0] !== 0x80 || (decoded.length - 57) % 16 !== 0) {
    throw new Error('Die gespeicherten ntfy-Zugangsdaten können nicht entschlüsselt werden.');
  }
  const signed = decoded.subarray(0, -32);
  const expected = decoded.subarray(-32);
  const actual = createHmac('sha256', rawKey.subarray(0, 16)).update(signed).digest();
  if (!safeCompare(actual, expected)) throw new Error('Die gespeicherten ntfy-Zugangsdaten können nicht entschlüsselt werden.');
  try {
    const decipher = createDecipheriv('aes-128-cbc', rawKey.subarray(16), decoded.subarray(9, 25));
    return Buffer.concat([decipher.update(decoded.subarray(25, -32)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Die gespeicherten ntfy-Zugangsdaten können nicht entschlüsselt werden.');
  }
}

export function encryptPrivateData(username: string, data: PrivateCalendarData, secret?: string): { nonce: Buffer; ciphertext: Buffer; auth_tag: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', privateDataKey(secret), nonce);
  cipher.setAAD(Buffer.from(username.toLowerCase(), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return { nonce, ciphertext, auth_tag: cipher.getAuthTag() };
}

export function decryptPrivateData(username: string, row: { nonce: Uint8Array; ciphertext: Uint8Array; auth_tag: Uint8Array }, secret?: string): PrivateCalendarData {
  const decipher = createDecipheriv('aes-256-gcm', privateDataKey(secret), Buffer.from(row.nonce));
  decipher.setAAD(Buffer.from(username.toLowerCase(), 'utf8'));
  decipher.setAuthTag(Buffer.from(row.auth_tag));
  const data: unknown = JSON.parse(Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]).toString('utf8'));
  if (!isRecord(data)) return { categories: [], events: [] };
  return {
    categories: Array.isArray(data.categories) ? data.categories : [],
    events: Array.isArray(data.events) ? data.events : [],
  };
}

function normalizeTime(value: string): string {
  const normalized = value.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(normalized)) throw new ValueError(`Ungültige Uhrzeit: ${normalized}`);
  return normalized;
}

function normalizeSettings(settings: Partial<NotifySettings>): { settings: NotifySettings; json: string } {
  const times = [...new Set((settings.lesson_notification_times ?? EMPTY_SETTINGS.lesson_notification_times).map(normalizeTime))];
  const categoryTimes = Object.fromEntries(Object.entries(settings.calendar_notification_times ?? {}).filter(([key]) => key.trim()).map(([key, value]) => [key.trim(), normalizeTime(value)]));
  const categoryDays = Object.fromEntries(Object.entries(settings.calendar_notification_days_before_by_type ?? {}).filter(([key]) => key.trim()).map(([key, value]) => [key.trim(), Math.max(0, Math.min(MAX_CALENDAR_NOTIFICATION_DAYS_BEFORE, Math.trunc(value)))]));
  const result: NotifySettings = {
    lesson_notifications_enabled: settings.lesson_notifications_enabled ?? true,
    lesson_notification_times: times.length ? times : DEFAULT_LESSON_NOTIFICATION_TIMES,
    daily_summary_day_before: settings.daily_summary_day_before ?? false,
    calendar_notifications_enabled: settings.calendar_notifications_enabled ?? false,
    calendar_notification_time: normalizeTime(settings.calendar_notification_time ?? DEFAULT_CALENDAR_NOTIFICATION_TIME),
    calendar_notification_times: categoryTimes,
    calendar_notification_days_before: Math.max(0, Math.min(MAX_CALENDAR_NOTIFICATION_DAYS_BEFORE, Math.trunc(settings.calendar_notification_days_before ?? DEFAULT_CALENDAR_NOTIFICATION_DAYS_BEFORE))),
    calendar_notification_days_before_by_type: categoryDays,
    calendar_notification_types: [...new Set((settings.calendar_notification_types ?? []).map(type => type.trim()).filter(Boolean))],
  };
  return { settings: result, json: JSON.stringify(result) };
}

function decodeSettings(row: Row | undefined): NotifySettings {
  if (!row) return { ...EMPTY_SETTINGS };
  const json = row.settings_json;
  const data = typeof json === 'string' ? JSON.parse(json) as Partial<NotifySettings> : {};
  const { settings } = normalizeSettings(data);
  return settings;
}

function toSqliteValue(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'boolean') return Number(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toMysqlValue(value: unknown): string | number | bigint | boolean | Date | Buffer | Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

function toRow(value: object): Row {
  return Object.fromEntries(Object.entries(value));
}

function makeMysqlConnection(connection: mysql.PoolConnection): DbConnection {
  return {
    async query(sql, params = []) {
      const values: mysql.QueryValues[] = params.map(toMysqlValue);
      const [result] = await connection.query(sql, values);
      if (Array.isArray(result)) {
        return { rows: result.map(toRow), affectedRows: 0, insertId: 0 };
      }
      return { rows: [], affectedRows: Number(result.affectedRows), insertId: Number(result.insertId) };
    },
    async exec(sql) { await connection.query(sql); },
  };
}

export class AccountStore {
  private readonly backend: Backend;
  private readonly encryptionKey: string;
  private pool: mysql.Pool | undefined;
  private readonly ready: Promise<void>;

  constructor(database: string, encryptionKey: string) {
    this.encryptionKey = encryptionKey;
    fernetKey(encryptionKey);
    if (database.startsWith('mysql://') || database.startsWith('mariadb://')) {
      const parsed = new URL(database);
      if (!parsed.hostname || !parsed.username || !parsed.pathname.slice(1)) throw new Error('APP_DATABASE_URL enthält keinen gültigen Host, Benutzer oder Datenbanknamen.');
      this.backend = {
        kind: 'mysql',
        config: {
          host: parsed.hostname,
          port: Number(parsed.port || 3306),
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
          database: decodeURIComponent(parsed.pathname.slice(1)),
          charset: 'utf8mb4',
          waitForConnections: true,
          connectionLimit: 10,
        },
      };
    } else {
      this.backend = { kind: 'sqlite', path: database };
    }
    this.ready = this.initialize();
  }

  static async create(database: string, encryptionKey: string): Promise<AccountStore> {
    const store = new AccountStore(database, encryptionKey);
    await store.ready;
    return store;
  }

  private async withConnection<T>(operation: (connection: DbConnection) => Promise<T>): Promise<T> {
    await this.ready;
    if (this.backend.kind === 'sqlite') {
      const db = new DatabaseSync(this.backend.path);
      db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;');
      try {
        const result = await operation({
          async query(sql, params = []) {
            const statement = db.prepare(sql);
            const normalized = params.map(toSqliteValue);
            if (/^\s*(SELECT|PRAGMA|SHOW|WITH)\b/i.test(sql)) return { rows: statement.all(...normalized).map(row => ({ ...row })), affectedRows: 0, insertId: 0 };
            const run = statement.run(...normalized);
            return { rows: [], affectedRows: Number(run.changes), insertId: Number(run.lastInsertRowid) };
          },
          async exec(sql) { db.exec(sql); },
        });
        db.exec('COMMIT;');
        return result;
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      } finally {
        db.close();
      }
    }
    const pool = this.pool;
    if (!pool) throw new Error('Database pool is not initialized.');
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await operation(makeMysqlConnection(connection));
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private table(kind: 'users' | 'classes' | 'subjects' | 'teachers' | 'settings' | 'calendarUsers' | 'events' | 'categories' | 'attempts' | 'deliveries'): string {
    const sqlite = this.backend.kind === 'sqlite';
    const names = {
      users: sqlite ? 'users' : 'vp_users',
      classes: sqlite ? 'user_selected_classes' : 'vp_user_selected_classes',
      subjects: sqlite ? 'user_subject_selections' : 'vp_user_subject_selections',
      teachers: sqlite ? 'user_selected_teachers' : 'vp_user_teacher_selections',
      settings: sqlite ? 'user_notification_settings' : 'vp_user_notification_settings',
      calendarUsers: sqlite ? 'calendar_users' : 'users',
      events: sqlite ? 'calendar_events' : 'events',
      categories: sqlite ? 'calendar_event_categories' : 'event_categories',
      attempts: sqlite ? 'login_attempts' : 'vp_login_attempts',
      deliveries: sqlite ? 'notification_deliveries' : 'vp_notification_deliveries',
    };
    return names[kind];
  }

  private async initialize(): Promise<void> {
    privateDataKey();
    if (this.backend.kind === 'mysql') {
      this.pool = mysql.createPool(this.backend.config);
      const connection = await this.pool.getConnection();
      try {
        await this.initializeMysql(makeMysqlConnection(connection));
      } finally {
        connection.release();
      }
      return;
    }
    mkdirSync(dirname(this.backend.path), { recursive: true, mode: 0o700 });
    applySqlitePermissions(dirname(this.backend.path), 0o700, 'directory');
    const db = new DatabaseSync(this.backend.path);
    try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, pin_hash TEXT NOT NULL DEFAULT '',
        class_name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        ntfy_topic TEXT NOT NULL UNIQUE, ntfy_username TEXT NOT NULL UNIQUE, ntfy_password_encrypted BLOB NOT NULL,
        info_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(info_acknowledged IN (0,1)), created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_selected_classes(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,class_name TEXT NOT NULL,PRIMARY KEY(user_id,class_name));
      CREATE TABLE IF NOT EXISTS user_subject_selections(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,class_name TEXT NOT NULL,subject_key TEXT NOT NULL,PRIMARY KEY(user_id,class_name,subject_key));
      CREATE TABLE IF NOT EXISTS user_named_plan_filters(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 32),class_name TEXT NOT NULL,subject_keys_json TEXT NOT NULL,subject_colors_json TEXT NOT NULL DEFAULT '{}',PRIMARY KEY(user_id,name));
      CREATE TABLE IF NOT EXISTS user_standard_plan_colors(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,class_name TEXT NOT NULL,colors_json TEXT NOT NULL,PRIMARY KEY(user_id,class_name));
      CREATE TABLE IF NOT EXISTS user_selected_teachers(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,teacher_name TEXT NOT NULL,PRIMARY KEY(user_id,teacher_name));
      CREATE TABLE IF NOT EXISTS user_notification_settings(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,settings_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,csrf_token TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vp_only_users(username TEXT PRIMARY KEY COLLATE NOCASE,user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,pin_hash TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,must_change_pin INTEGER NOT NULL DEFAULT 1,info_acknowledged INTEGER NOT NULL DEFAULT 0,display_preferences TEXT NOT NULL DEFAULT '{}',created_by TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vp_only_sessions(token_hash TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE REFERENCES vp_only_users(username) ON DELETE CASCADE,csrf_token TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS login_attempts(id INTEGER PRIMARY KEY,username TEXT NOT NULL,ip_address TEXT NOT NULL,attempted_at TEXT NOT NULL,successful INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_login_attempts_lookup ON login_attempts(username,ip_address,attempted_at);
      CREATE TABLE IF NOT EXISTS notification_deliveries(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,event_key TEXT NOT NULL,delivered_at TEXT NOT NULL,applies_at TEXT DEFAULT NULL,deleted_at TEXT DEFAULT NULL,PRIMARY KEY(user_id,event_key));
      CREATE TABLE IF NOT EXISTS user_event_completions(username TEXT NOT NULL COLLATE NOCASE,event_id TEXT NOT NULL,PRIMARY KEY(username,event_id));
      CREATE TABLE IF NOT EXISTS user_features(username TEXT PRIMARY KEY COLLATE NOCASE,features TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE IF NOT EXISTS calendar_users(username TEXT PRIMARY KEY COLLATE NOCASE,courses TEXT NOT NULL DEFAULT '[]',pin TEXT DEFAULT NULL,preferences TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL DEFAULT 'ACTIVE',info_acknowledged INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS calendar_events(id TEXT PRIMARY KEY,title TEXT NOT NULL,date TEXT NOT NULL,end_date TEXT DEFAULT NULL,start_time TEXT DEFAULT NULL,end_time TEXT DEFAULT NULL,course_id TEXT NOT NULL,type TEXT NOT NULL,description TEXT DEFAULT '',author TEXT DEFAULT '',deleted_at TEXT DEFAULT NULL);
      CREATE TABLE IF NOT EXISTS calendar_event_categories(id TEXT PRIMARY KEY,name TEXT NOT NULL,color TEXT NOT NULL,sort_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY,name TEXT NOT NULL,teacher TEXT NOT NULL DEFAULT '',type TEXT NOT NULL DEFAULT 'GK',sort_order INTEGER NOT NULL DEFAULT 999);
    `);
    db.exec(`CREATE TABLE IF NOT EXISTS user_private_calendar_data(username TEXT PRIMARY KEY,nonce BLOB NOT NULL,ciphertext BLOB NOT NULL,auth_tag BLOB NOT NULL);`);
      this.addSqliteColumn(db, 'users', 'pin_hash', "TEXT NOT NULL DEFAULT ''");
      this.addSqliteColumn(db, 'users', 'active', 'INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))');
      this.addSqliteColumn(db, 'users', 'info_acknowledged', 'INTEGER NOT NULL DEFAULT 0');
      this.addSqliteColumn(db, 'calendar_users', 'pin', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'calendar_users', 'preferences', "TEXT NOT NULL DEFAULT '{}'");
      this.addSqliteColumn(db, 'calendar_users', 'status', "TEXT NOT NULL DEFAULT 'ACTIVE'");
      this.addSqliteColumn(db, 'calendar_users', 'info_acknowledged', 'INTEGER NOT NULL DEFAULT 0');
      this.addSqliteColumn(db, 'calendar_events', 'end_date', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'calendar_events', 'start_time', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'calendar_events', 'end_time', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'calendar_events', 'description', "TEXT DEFAULT ''");
      this.addSqliteColumn(db, 'calendar_events', 'author', "TEXT DEFAULT ''");
      this.addSqliteColumn(db, 'calendar_events', 'deleted_at', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'notification_deliveries', 'applies_at', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'notification_deliveries', 'deleted_at', 'TEXT DEFAULT NULL');
      this.addSqliteColumn(db, 'vp_only_users', 'must_change_pin', 'INTEGER NOT NULL DEFAULT 1');
      this.addSqliteColumn(db, 'vp_only_users', 'info_acknowledged', 'INTEGER NOT NULL DEFAULT 0');
      this.addSqliteColumn(db, 'vp_only_users', 'display_preferences', "TEXT NOT NULL DEFAULT '{}'");
      this.addSqliteColumn(db, 'user_named_plan_filters', 'subject_colors_json', "TEXT NOT NULL DEFAULT '{}'");
      const missingAppliesAt = db.prepare("SELECT user_id,event_key FROM notification_deliveries WHERE applies_at IS NULL AND deleted_at IS NULL").all();
      const updateAppliesAt = db.prepare("UPDATE notification_deliveries SET applies_at=? WHERE user_id=? AND event_key=? AND applies_at IS NULL");
      for (const row of missingAppliesAt) {
        const appliesAt = typeof row.event_key === 'string' ? notificationAppliesAtFromEventKey(row.event_key) : null;
        if (appliesAt) updateAppliesAt.run(appliesAt.toISOString(), row.user_id as number | bigint, row.event_key as string);
      }
      const oldFilterSlots = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_saved_plan_filters'").get();
      if (oldFilterSlots) {
        db.exec(`INSERT OR IGNORE INTO user_named_plan_filters(user_id,name,class_name,subject_keys_json)
          SELECT user_id,'Preset '||slot,class_name,subject_keys_json FROM user_saved_plan_filters WHERE slot BETWEEN 1 AND 3;
          DROP TABLE user_saved_plan_filters;`);
      }
      const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_subjects'").get();
      if (legacy) {
        db.exec('INSERT OR IGNORE INTO user_subject_selections(user_id,class_name,subject_key) SELECT s.user_id,u.class_name,s.subject_key FROM user_subjects s JOIN users u ON u.id=s.user_id; DROP TABLE user_subjects;');
      }
    } finally {
      db.close();
      applySqlitePermissions(this.backend.path, 0o600, 'database');
    }
  }

  private addSqliteColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name));
    if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  private async initializeMysql(connection: DbConnection): Promise<void> {
    const statements = [
      `CREATE TABLE IF NOT EXISTS vp_users(id BIGINT AUTO_INCREMENT PRIMARY KEY,username VARCHAR(64) NOT NULL UNIQUE,pin_hash VARCHAR(255) NOT NULL DEFAULT '',class_name VARCHAR(64) NOT NULL,active TINYINT(1) NOT NULL DEFAULT 1,ntfy_topic VARCHAR(255) NOT NULL UNIQUE,ntfy_username VARCHAR(255) NOT NULL UNIQUE,ntfy_password_encrypted LONGBLOB NOT NULL,info_acknowledged TINYINT(1) NOT NULL DEFAULT 0,created_at VARCHAR(40) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS user_features(username VARCHAR(64) PRIMARY KEY,features LONGTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_selected_classes(user_id BIGINT NOT NULL,class_name VARCHAR(64) NOT NULL,PRIMARY KEY(user_id,class_name),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_subject_selections(user_id BIGINT NOT NULL,class_name VARCHAR(64) NOT NULL,subject_key VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,PRIMARY KEY(user_id,class_name,subject_key),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_named_plan_filters(user_id BIGINT NOT NULL,name VARCHAR(32) NOT NULL,class_name VARCHAR(64) NOT NULL,subject_keys_json LONGTEXT NOT NULL,subject_colors_json LONGTEXT NULL,PRIMARY KEY(user_id,name),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_standard_plan_colors(user_id BIGINT NOT NULL,class_name VARCHAR(64) NOT NULL,colors_json LONGTEXT NOT NULL,PRIMARY KEY(user_id,class_name),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_teacher_selections(user_id BIGINT NOT NULL,teacher_name VARCHAR(64) NOT NULL,PRIMARY KEY(user_id,teacher_name),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_user_notification_settings(user_id BIGINT PRIMARY KEY,settings_json LONGTEXT NOT NULL,FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS app_sessions(token_hash CHAR(64) PRIMARY KEY,username VARCHAR(64) NOT NULL,csrf_token VARCHAR(255) NOT NULL,expires_at DATETIME(3) NOT NULL,created_at DATETIME(3) NOT NULL,INDEX idx_app_sessions_user(username),INDEX idx_app_sessions_expiry(expires_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_only_users(username VARCHAR(64) PRIMARY KEY,user_id BIGINT NOT NULL UNIQUE,pin_hash VARCHAR(255) NOT NULL,active TINYINT(1) NOT NULL DEFAULT 1,must_change_pin TINYINT(1) NOT NULL DEFAULT 1,info_acknowledged TINYINT(1) NOT NULL DEFAULT 0,display_preferences LONGTEXT NOT NULL DEFAULT '{}',created_by VARCHAR(64) NOT NULL,created_at VARCHAR(40) NOT NULL,FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_only_sessions(token_hash CHAR(64) PRIMARY KEY,username VARCHAR(64) NOT NULL,csrf_token VARCHAR(255) NOT NULL,expires_at DATETIME(3) NOT NULL,created_at DATETIME(3) NOT NULL,INDEX idx_vp_only_sessions_user(username),FOREIGN KEY(username) REFERENCES vp_only_users(username) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_login_attempts(id BIGINT AUTO_INCREMENT PRIMARY KEY,username VARCHAR(64) NOT NULL,ip_address VARCHAR(64) NOT NULL,attempted_at VARCHAR(40) NOT NULL,successful TINYINT(1) NOT NULL,INDEX idx_vp_login_attempts_lookup(username,ip_address,attempted_at),INDEX idx_vp_login_attempts_expiry(attempted_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS vp_notification_deliveries(user_id BIGINT NOT NULL,event_key VARCHAR(255) NOT NULL,delivered_at VARCHAR(40) NOT NULL,applies_at VARCHAR(40) DEFAULT NULL,deleted_at VARCHAR(40) DEFAULT NULL,PRIMARY KEY(user_id,event_key),FOREIGN KEY(user_id) REFERENCES vp_users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ];
    for (const statement of statements) await connection.exec(statement);
    // MariaDB 10.10+ uses utf8mb4_uca1400_ai_ci as default for bare "utf8mb4" tables, which
    // breaks joins like LOWER(s.username)=LOWER(u.username) against utf8mb4_unicode_ci columns.
    // vp_only_users and vp_only_sessions stay as they are because their username columns are
    // linked by a foreign key; the session query compares them with an explicit COLLATE.
    const collationRows = await connection.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('app_sessions','vp_user_selected_classes','vp_user_subject_selections','vp_user_named_plan_filters','vp_user_standard_plan_colors','vp_user_teacher_selections','vp_user_notification_settings','vp_login_attempts','vp_notification_deliveries','user_event_completions') AND TABLE_COLLATION<>'utf8mb4_unicode_ci'",
    );
    if (collationRows.rows.length) {
      await connection.query('SET FOREIGN_KEY_CHECKS=0');
      try {
        for (const row of collationRows.rows) {
          const table = asString(row.TABLE_NAME);
          if (/^[a-z_]+$/.test(table)) {
            await connection.query(`ALTER TABLE \`${table}\` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
          }
        }
      } finally {
        await connection.query('SET FOREIGN_KEY_CHECKS=1');
      }
    }
    // Subject keys differ by case (for example "DE1" and "de1"), so this
    // column must compare case-sensitively in existing installations too.
    const subjectKeyColumns = await connection.query(
      "SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vp_user_subject_selections' AND COLUMN_NAME='subject_key'",
    );
    if (subjectKeyColumns.rows.length && asString(subjectKeyColumns.rows[0].COLLATION_NAME) !== 'utf8mb4_bin') {
      await connection.query('ALTER TABLE vp_user_subject_selections MODIFY subject_key VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL');
    }
    const oldFilterSlots = await connection.query("SHOW TABLES LIKE 'vp_user_saved_plan_filters'");
    if (oldFilterSlots.rows.length) {
      await connection.query(`INSERT IGNORE INTO vp_user_named_plan_filters(user_id,name,class_name,subject_keys_json)
        SELECT user_id,CONCAT('Preset ',slot),class_name,subject_keys_json FROM vp_user_saved_plan_filters WHERE slot BETWEEN 1 AND 3`);
      await connection.query('DROP TABLE vp_user_saved_plan_filters');
    }
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_users ADD COLUMN pin_hash VARCHAR(255) NOT NULL DEFAULT ''"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_users ADD COLUMN info_acknowledged TINYINT(1) NOT NULL DEFAULT 0"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_only_users ADD COLUMN must_change_pin TINYINT(1) NOT NULL DEFAULT 1"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_only_users ADD COLUMN info_acknowledged TINYINT(1) NOT NULL DEFAULT 0"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_only_users ADD COLUMN display_preferences LONGTEXT NOT NULL DEFAULT '{}'"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_user_named_plan_filters ADD COLUMN subject_colors_json LONGTEXT NULL"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_notification_deliveries ADD COLUMN applies_at VARCHAR(40) DEFAULT NULL"));
    await ignoreMysqlDuplicateColumn(connection.query("ALTER TABLE vp_notification_deliveries ADD COLUMN deleted_at VARCHAR(40) DEFAULT NULL"));
    const missingAppliesAt = await connection.query("SELECT user_id,event_key FROM vp_notification_deliveries WHERE applies_at IS NULL AND deleted_at IS NULL");
    for (const row of missingAppliesAt.rows) {
      const eventKey = asString(row.event_key);
      const appliesAt = eventKey ? notificationAppliesAtFromEventKey(eventKey) : null;
      if (appliesAt) await connection.query(
        "UPDATE vp_notification_deliveries SET applies_at=? WHERE user_id=? AND event_key=? AND applies_at IS NULL",
        [appliesAt.toISOString(), row.user_id, eventKey],
      );
    }
    await ignoreMissingOrDuplicateMysqlCalendarColumn(connection.query("ALTER TABLE users ADD COLUMN class_name VARCHAR(64) NOT NULL DEFAULT '11'"));
    await ignoreMissingMysqlCalendarTables(connection.query("INSERT IGNORE INTO vp_only_users(username,user_id,pin_hash,active,must_change_pin,info_acknowledged,created_by,created_at) SELECT LOWER(v.username),v.id,v.pin_hash,v.active,0,0,'migration',v.created_at FROM vp_users v LEFT JOIN users u ON LOWER(u.username)=LOWER(v.username) WHERE u.username IS NULL AND v.pin_hash<>''"));
    await ignoreMissingMysqlCalendarTables(connection.query("UPDATE vp_users v INNER JOIN users u ON LOWER(u.username)=LOWER(v.username) SET v.pin_hash='' WHERE v.pin_hash<>''"));
    await connection.query("CREATE TABLE IF NOT EXISTS user_event_completions(username VARCHAR(64) NOT NULL,event_id VARCHAR(255) NOT NULL,PRIMARY KEY(username,event_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    const oldSubjects = await connection.query("SHOW TABLES LIKE 'vp_user_subjects'");
    if (oldSubjects.rows.length) {
      await connection.query(`INSERT IGNORE INTO vp_user_subject_selections(user_id,class_name,subject_key)
        SELECT old.user_id,p.class_name,old.subject_key FROM vp_user_subjects old JOIN vp_users p ON p.id=old.user_id`);
      await connection.query('DROP TABLE vp_user_subjects');
    }
    const oldSessions = await connection.query("SHOW TABLES LIKE 'vp_sessions'");
    if (oldSessions.rows.length) {
      const sessions = await connection.query(`SELECT s.token_hash,p.username,s.csrf_token,s.expires_at,s.created_at
        FROM vp_sessions s JOIN vp_users p ON p.id=s.user_id`);
      for (const session of sessions.rows) {
        await connection.query('INSERT IGNORE INTO app_sessions(token_hash,username,csrf_token,expires_at,created_at) VALUES(?,?,?,?,?)', [
          session.token_hash,
          asString(session.username).toLowerCase(),
          session.csrf_token,
          session.expires_at,
          session.created_at,
        ]);
      }
      await connection.query('DROP TABLE vp_sessions');
    }
  }

  private async userFromRow(row: Row): Promise<User> {
    const encrypted = row.ntfy_password_encrypted;
    const token = Buffer.isBuffer(encrypted) || encrypted instanceof Uint8Array ? encrypted : Buffer.from(String(encrypted ?? ''), 'utf8');
    const displayPreferences = parseJsonObject(row.display_preferences ?? row.calendar_preferences);
    return {
      id: asNumber(row.id),
      username: asString(row.username),
      class_name: asString(row.class_name),
      active: asBoolean(row.active),
      ntfy_topic: asString(row.ntfy_topic),
      ntfy_username: asString(row.ntfy_username),
      ntfy_password: decryptFernet(token, this.encryptionKey),
      vp_only: asBoolean(row.vp_only),
      must_change_pin: asBoolean(row.must_change_pin),
      info_acknowledged: asBoolean(row.info_acknowledged),
      vp_block_mode: displayPreferences.vpBlockMode !== false,
      vp_show_times: displayPreferences.vpShowTimes === true,
      onboarding_done: displayPreferences.onboardingDone === true,
    };
  }

  async isAdmin(username: string): Promise<boolean> {
    const normalized = validateUsername(username);
    return this.withConnection(async db => {
      const result = await db.query(
        this.backend.kind === 'sqlite'
          ? 'SELECT status FROM calendar_users WHERE username=? COLLATE NOCASE'
          : 'SELECT status FROM users WHERE LOWER(username)=LOWER(?)',
        [normalized],
      );
      return result.rows[0]?.status === 'ADMIN';
    });
  }

  async usernameExists(username: string): Promise<boolean> {
    const normalized = validateUsername(username);
    return this.withConnection(async db => {
      const sql = this.backend.kind === 'sqlite'
        ? 'SELECT 1 AS found FROM users WHERE username=? COLLATE NOCASE UNION SELECT 1 FROM calendar_users WHERE username=? COLLATE NOCASE'
        : 'SELECT 1 AS found FROM users WHERE LOWER(username)=LOWER(?) UNION SELECT 1 FROM vp_users WHERE LOWER(username)=LOWER(?)';
      return (await db.query(sql, [normalized, normalized])).rows.length > 0;
    });
  }

  async createUser(username: string, pin: string, className: string, credentials: CreateUserOptions): Promise<User> {
    const normalized = validateUsername(username);
    if (pin) validatePin(pin);
    const resolvedClass = className.trim();
    if (!resolvedClass || resolvedClass.length > 64) throw new ValueError('Die Klasse ist ungültig.');
    const pinHash = pin ? await hashAccountPin(pin) : '';
    const encryptedPassword = encryptFernet(credentials.ntfy_password, this.encryptionKey);
    try {
      return await this.withConnection(async db => {
        if (this.backend.kind === 'sqlite') {
          const inserted = await db.query(
            'INSERT INTO users(username,pin_hash,class_name,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at) VALUES(?,?,?,?,?,?,?)',
            [normalized, pinHash, resolvedClass, credentials.ntfy_topic, credentials.ntfy_username, encryptedPassword, dbTime()],
          );
          await db.query('INSERT INTO calendar_users(username,courses,pin,preferences,status) VALUES(?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET pin=excluded.pin', [normalized, '[]', pin ? hashSharedPin(pin) : null, '{}', 'ACTIVE']);
          const rows = await db.query('SELECT * FROM users WHERE id=?', [inserted.insertId]);
          return this.userFromRow(rows.rows[0]!);
        }
        await db.query('INSERT INTO users(username,courses,pin,preferences,status) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE pin=VALUES(pin)', [normalized.toLowerCase(), '[]', pin ? hashSharedPin(pin) : null, '{}', 'ACTIVE']);
        const inserted = await db.query('INSERT INTO vp_users(username,pin_hash,class_name,active,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at) VALUES(?,?,?,1,?,?,?,?)', [normalized, '', resolvedClass, credentials.ntfy_topic, credentials.ntfy_username, encryptedPassword, dbTime()]);
        const rows = await db.query('SELECT * FROM vp_users WHERE id=?', [inserted.insertId]);
        return this.userFromRow(rows.rows[0]!);
      });
    } catch (error) {
      if (isIntegrityError(error)) throw new ValueError('Der Benutzername existiert bereits.');
      throw error;
    }
  }

  async createVpOnlyUser(username: string, pin: string, className: string, options: CreateUserOptions & { created_by: string }): Promise<User> {
    const normalized = validateUsername(username);
    const createdBy = validateUsername(options.created_by);
    validatePin(pin);
    const resolvedClass = className.trim();
    if (!resolvedClass || resolvedClass.length > 64) throw new ValueError('Die Klasse ist ungültig.');
    const pinHash = await hashAccountPin(pin);
    const encryptedPassword = encryptFernet(options.ntfy_password, this.encryptionKey);
    try {
      return await this.withConnection(async db => {
        const calendar = await db.query(this.backend.kind === 'sqlite'
          ? 'SELECT 1 AS found FROM calendar_users WHERE username=? COLLATE NOCASE'
          : 'SELECT 1 AS found FROM users WHERE LOWER(username)=LOWER(?)', [normalized]);
        if (calendar.rows.length) throw new ValueError('Name bereits vergeben.');
        const inserted = await db.query(
          this.backend.kind === 'sqlite'
            ? 'INSERT INTO users(username,pin_hash,class_name,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at) VALUES(?,?,?,?,?,?,?)'
            : 'INSERT INTO vp_users(username,pin_hash,class_name,active,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at) VALUES(?,"",?,?,1,?,?,?)',
          this.backend.kind === 'sqlite'
            ? [normalized, '', resolvedClass, options.ntfy_topic, options.ntfy_username, encryptedPassword, dbTime()]
            : [normalized, resolvedClass, options.ntfy_topic, options.ntfy_username, encryptedPassword, dbTime()],
        );
        const userId = inserted.insertId;
        await db.query('INSERT INTO vp_only_users(username,user_id,pin_hash,active,must_change_pin,info_acknowledged,created_by,created_at) VALUES(?,?,?,1,1,0,?,?)',
          [this.backend.kind === 'sqlite' ? normalized : normalized.toLowerCase(), userId, pinHash, createdBy.toLowerCase(), dbTime()]);
        const rows = await db.query(`SELECT profile.*,1 AS vp_only,1 AS must_change_pin FROM ${this.table('users')} profile WHERE profile.id=?`, [userId]);
        return this.userFromRow(rows.rows[0]!);
      });
    } catch (error) {
      if (error instanceof ValueError) throw error;
      if (isIntegrityError(error)) throw new ValueError('Name bereits vergeben.');
      throw error;
    }
  }

  async getUser(username: string): Promise<User> {
    const normalized = validateUsername(username);
    return this.withConnection(async db => {
      const rows = await db.query(
        `SELECT profile.*,CASE WHEN only_users.username IS NULL THEN 0 ELSE 1 END AS vp_only,COALESCE(only_users.must_change_pin,0) AS must_change_pin
         FROM ${this.table('users')} profile LEFT JOIN vp_only_users only_users ON only_users.user_id=profile.id
         WHERE ${this.backend.kind === 'sqlite' ? 'profile.username=? COLLATE NOCASE' : 'LOWER(profile.username)=LOWER(?)'}`,
        [normalized],
      );
      if (!rows.rows[0]) throw new ValueError('Benutzer nicht gefunden.');
      return this.userFromRow(rows.rows[0]);
    });
  }

  async getLoginIdentity(username: string): Promise<{ username: string; pin_required: boolean }> {
    const normalized = validateUsername(username);
    return this.withConnection(async db => {
      if (this.backend.kind === 'sqlite') {
        const result = await db.query(`SELECT u.username,COALESCE(o.pin_hash,u.pin_hash) AS pin_hash,u.active,o.active AS only_active FROM users u LEFT JOIN vp_only_users o ON o.user_id=u.id WHERE u.username=? COLLATE NOCASE`, [normalized]);
        const row = result.rows[0];
        if (!row || !asBoolean(row.active) || row.only_active === 0) throw new ValueError('Benutzer nicht gefunden.');
        return { username: asString(row.username), pin_required: Boolean(row.pin_hash) };
      }
      const shared = await db.query('SELECT u.username,u.pin,u.status,v.active FROM users u LEFT JOIN vp_users v ON LOWER(v.username)=LOWER(u.username) WHERE LOWER(u.username)=LOWER(?)', [normalized]);
      if (shared.rows[0]) {
        const row = shared.rows[0];
        if (row.status === 'BLOCKED' || row.active === 0) throw new ValueError('Benutzer nicht gefunden.');
        return { username: asString(row.username), pin_required: Boolean(row.pin) };
      }
      const only = await db.query('SELECT v.username,o.pin_hash,o.active FROM vp_only_users o JOIN vp_users v ON v.id=o.user_id WHERE LOWER(o.username)=LOWER(?)', [normalized]);
      const row = only.rows[0];
      if (!row || !asBoolean(row.active)) throw new ValueError('Benutzer nicht gefunden.');
      return { username: asString(row.username), pin_required: Boolean(row.pin_hash) };
    });
  }

  async acknowledgeInfo(username: string): Promise<void> {
    await this.withConnection(async db => {
      for (const table of ['users', 'vp_users', 'vp_only_users']) await db.query(`UPDATE ${table} SET info_acknowledged=1 WHERE LOWER(username)=LOWER(?)`, [username]);
    });
  }

  async infoAcknowledged(username: string): Promise<boolean> {
    return this.withConnection(async db => {
      for (const table of ['users', 'vp_only_users', 'vp_users']) {
        const row = (await db.query(`SELECT info_acknowledged FROM ${table} WHERE LOWER(username)=LOWER(?)`, [username])).rows[0];
        if (row) return asBoolean(row.info_acknowledged);
      }
      return false;
    });
  }

  async listVpOnlyUsers(): Promise<Array<{ username: string; class_name: string; active: boolean; must_change_pin: boolean; info_acknowledged: boolean; created_by: string; created_at: string }>> {
    return this.withConnection(async db => {
      const rows = await db.query(`SELECT o.username,p.class_name,o.active,o.must_change_pin,o.info_acknowledged,o.created_by,o.created_at FROM vp_only_users o JOIN ${this.table('users')} p ON p.id=o.user_id ORDER BY o.created_at DESC,o.username ASC`);
      return rows.rows.map(row => ({
        username: asString(row.username), class_name: asString(row.class_name), active: asBoolean(row.active),
        must_change_pin: asBoolean(row.must_change_pin), info_acknowledged: asBoolean(row.info_acknowledged),
        created_by: asString(row.created_by), created_at: asString(row.created_at),
      }));
    });
  }

  async listAdminPanelUsers(): Promise<Array<{
    username: string;
    class_name: string;
    kind: 'VP-only' | 'Kalender + VP';
    status: string;
    vp_only: boolean;
    can_set_calendar_status: boolean;
    is_admin: boolean;
  }>> {
    return this.withConnection(async db => {
      let rows: Row[];
      if (this.backend.kind === 'sqlite') {
        rows = (await db.query(`SELECT * FROM (
          SELECT p.username,p.class_name,p.active,CASE WHEN o.username IS NULL THEN 0 ELSE 1 END AS vp_only,
            COALESCE(c.status,'ACTIVE') AS calendar_status
          FROM users p LEFT JOIN vp_only_users o ON o.user_id=p.id
          LEFT JOIN calendar_users c ON c.username=p.username COLLATE NOCASE
          UNION
          SELECT c.username,'' AS class_name,1 AS active,0 AS vp_only,COALESCE(c.status,'ACTIVE') AS calendar_status
          FROM calendar_users c LEFT JOIN users p ON p.username=c.username COLLATE NOCASE WHERE p.id IS NULL
        ) account_list ORDER BY LOWER(username)`)).rows;
      } else {
        rows = (await db.query(`SELECT p.username,p.class_name,p.active,CASE WHEN o.username IS NULL THEN 0 ELSE 1 END AS vp_only,
          COALESCE(c.status,'ACTIVE') AS calendar_status FROM vp_users p
          LEFT JOIN vp_only_users o ON o.user_id=p.id LEFT JOIN users c ON LOWER(c.username)=LOWER(p.username)
          UNION SELECT c.username,COALESCE(p.class_name,'') AS class_name,1 AS active,0 AS vp_only,COALESCE(c.status,'ACTIVE') AS calendar_status
          FROM users c LEFT JOIN vp_users p ON LOWER(p.username)=LOWER(c.username) WHERE p.id IS NULL
          ORDER BY username`)).rows;
      }
      return rows.map(row => {
        const only = asBoolean(row.vp_only);
        const calendarStatus = asString(row.calendar_status, 'ACTIVE') || 'ACTIVE';
        return {
          username: asString(row.username),
          class_name: asString(row.class_name),
          kind: only ? 'VP-only' : 'Kalender + VP',
          status: only && !asBoolean(row.active) ? 'BLOCKED' : calendarStatus,
          vp_only: only,
          can_set_calendar_status: !only,
          is_admin: !only && calendarStatus === 'ADMIN',
        };
      });
    });
  }

  async getGlobalCalendarCategories(): Promise<Array<{ id: string; name: string; color: string; sort_order: number }>> {
    return this.withConnection(async db => (await db.query(
      `SELECT id,name,color,sort_order FROM ${this.table('categories')} ORDER BY sort_order,name`,
    )).rows.map(row => ({
      id: asString(row.id), name: asString(row.name), color: asString(row.color), sort_order: asNumber(row.sort_order),
    })));
  }

  async saveGlobalCalendarCategory(id: string, name: string, color: string): Promise<void> {
    const categoryId = id.trim().toUpperCase().replace(/ /g, '_');
    const categoryName = name.trim();
    const normalizedColor = color.trim();
    if (!categoryId || categoryId.length > 64 || !categoryName || categoryName.length > 64
      || !/^#[0-9a-f]{6}$/i.test(normalizedColor)) throw new ValueError('Ungültige Kategorie.');
    await this.withConnection(async db => {
      const next = asNumber((await db.query(`SELECT COALESCE(MAX(sort_order),-1)+1 AS next_order FROM ${this.table('categories')}`)).rows[0]?.next_order);
      const sql = this.backend.kind === 'sqlite'
        ? `INSERT INTO ${this.table('categories')}(id,name,color,sort_order) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color`
        : `INSERT INTO ${this.table('categories')}(id,name,color,sort_order) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),color=VALUES(color)`;
      await db.query(sql, [categoryId, categoryName, normalizedColor, next]);
    });
  }

  async deleteGlobalCalendarCategory(id: string): Promise<void> {
    const categoryId = id.trim();
    if (!categoryId || categoryId.length > 64) throw new ValueError('Ungültige Kategorie.');
    await this.withConnection(async db => { await db.query(`DELETE FROM ${this.table('categories')} WHERE id=?`, [categoryId]); });
  }

  async getGlobalCourses(): Promise<Array<{ id: string; name: string; teacher: string; type: string; sort_order: number }>> {
    return this.withConnection(async db => (await db.query('SELECT id,name,teacher,type,sort_order FROM courses ORDER BY sort_order,name')).rows.map(row => ({
      id: asString(row.id), name: asString(row.name), teacher: asString(row.teacher), type: asString(row.type), sort_order: asNumber(row.sort_order),
    })));
  }

  async saveGlobalCourse(id: string, name: string, teacher: string, courseType: 'LK' | 'GK' | 'AG'): Promise<void> {
    const courseId = id.trim() || name.trim();
    const courseName = name.trim() || courseId;
    const courseTeacher = teacher.trim();
    if (!courseId || courseId.length > 64 || !courseName || courseName.length > 64 || courseTeacher.length > 64
      || !['LK', 'GK', 'AG'].includes(courseType)) throw new ValueError('Ungültiger Kurs.');
    await this.withConnection(async db => {
      const next = asNumber((await db.query('SELECT COALESCE(MAX(sort_order),-1)+1 AS next_order FROM courses')).rows[0]?.next_order);
      const sql = this.backend.kind === 'sqlite'
        ? 'INSERT INTO courses(id,name,teacher,type,sort_order) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,teacher=excluded.teacher,type=excluded.type'
        : 'INSERT INTO courses(id,name,teacher,type,sort_order) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),teacher=VALUES(teacher),type=VALUES(type)';
      await db.query(sql, [courseId, courseName, courseTeacher, courseType, next]);
    });
  }

  async deleteGlobalCourse(id: string): Promise<void> {
    const courseId = id.trim();
    if (!courseId || courseId.length > 64) throw new ValueError('Ungültiger Kurs.');
    await this.withConnection(async db => { await db.query('DELETE FROM courses WHERE id=?', [courseId]); });
  }

  async reorderGlobalCourses(courseIds: string[], courseTypes: string[]): Promise<void> {
    if (courseIds.length !== courseTypes.length || courseIds.length > 500) throw new ValueError('Ungültige Kurs-Reihenfolge.');
    const normalized = courseIds.map((id, index) => ({ id: id.trim(), type: courseTypes[index]!.trim().toUpperCase() }));
    const seen = new Set<string>();
    for (const course of normalized) {
      if (!course.id || course.id.length > 64 || !['LK', 'GK', 'AG'].includes(course.type)) throw new ValueError('Ungültige Kurs-Reihenfolge.');
      if (seen.has(course.id.toLowerCase())) throw new ValueError('Doppelte Kurse in der Reihenfolge.');
      seen.add(course.id.toLowerCase());
    }
    if (!normalized.length) return;
    await this.withConnection(async db => {
      const placeholders = normalized.map(() => '?').join(',');
      const existing = (await db.query(`SELECT id FROM courses WHERE LOWER(id) IN (${placeholders})`, normalized.map(course => course.id.toLowerCase()))).rows;
      if (new Set(existing.map(row => asString(row.id).toLowerCase())).size !== seen.size) throw new ValueError('Mindestens ein Kurs existiert nicht.');
      for (const [sortOrder, course] of normalized.entries()) await db.query('UPDATE courses SET sort_order=?,type=? WHERE LOWER(id)=LOWER(?)', [sortOrder, course.type, course.id]);
    });
  }

  async setCalendarStatus(username: string, status: 'ACTIVE' | 'READ_ONLY' | 'BLOCKED'): Promise<void> {
    const normalized = validateUsername(username);
    if (!['ACTIVE', 'READ_ONLY', 'BLOCKED'].includes(status)) throw new ValueError('Ungültiger Status.');
    await this.withConnection(async db => {
      const result = await db.query(
        this.backend.kind === 'sqlite'
          ? "UPDATE calendar_users SET status=? WHERE username=? COLLATE NOCASE AND status<>'ADMIN'"
          : "UPDATE users SET status=? WHERE LOWER(username)=LOWER(?) AND status<>'ADMIN'",
        [status, normalized],
      );
      if (result.affectedRows !== 1) throw new ValueError('Kalendernutzer nicht gefunden oder nicht änderbar.');
      if (status === 'BLOCKED') await this.deleteUserSessionsWithConnection(db, normalized);
    });
  }

  async setRequiredCalendarPin(username: string, pin: string): Promise<void> {
    const normalized = validateUsername(username);
    validatePin(pin);
    const sharedHash = hashSharedPin(pin);
    await this.withConnection(async db => {
      const table = this.backend.kind === 'sqlite' ? 'calendar_users' : 'users';
      const row = (await db.query(`SELECT pin,preferences FROM ${table} WHERE LOWER(username)=LOWER(?)`, [normalized])).rows[0];
      const preferences = parseJsonObject(row?.preferences);
      if (!row || (row.pin && !preferences.forcePinChange)) throw new ValueError('Eine PIN ist bereits vergeben. Bitte melde dich erneut an.');
      preferences.forcePinChange = false;
      const updated = await db.query(`UPDATE ${table} SET pin=?,preferences=? WHERE LOWER(username)=LOWER(?)`, [sharedHash, JSON.stringify(preferences), normalized]);
      if (updated.affectedRows !== 1) throw new ValueError('Eine PIN ist bereits vergeben. Bitte melde dich erneut an.');
    });
  }

  async changeVpOnlyPin(username: string, pin: string): Promise<void> {
    const normalized = validateUsername(username);
    validatePin(pin);
    const hash = await hashAccountPin(pin);
    await this.withConnection(async db => {
      const result = await db.query('UPDATE vp_only_users SET pin_hash=?,must_change_pin=0 WHERE LOWER(username)=LOWER(?) AND active=1', [hash, normalized]);
      if (result.affectedRows !== 1) throw new ValueError('PIN kann nur für aktive VP-only-Nutzer geändert werden.');
    });
  }

  async saveVpDisplayPreferences(username: string, preferences: { vpBlockMode: boolean; vpShowTimes: boolean; onboardingDone?: boolean }): Promise<void> {
    const normalized = validateUsername(username);
    await this.withConnection(async db => {
      const existing = await db.query(
        this.backend.kind === 'sqlite'
          ? 'SELECT display_preferences FROM vp_only_users WHERE username=? COLLATE NOCASE'
          : 'SELECT display_preferences FROM vp_only_users WHERE LOWER(username)=LOWER(?)',
        [normalized],
      );
      if (!existing.rows.length) throw new ValueError('VP-only-Einstellungen konnten nicht gespeichert werden.');
      const current = parseJsonObject(existing.rows[0]?.display_preferences);
      const value = JSON.stringify({
        ...current,
        vpBlockMode: preferences.vpBlockMode,
        vpShowTimes: preferences.vpShowTimes,
        ...(preferences.onboardingDone !== undefined ? { onboardingDone: preferences.onboardingDone === true } : {}),
      });
      const result = await db.query(
        this.backend.kind === 'sqlite'
          ? 'UPDATE vp_only_users SET display_preferences=? WHERE username=? COLLATE NOCASE'
          : 'UPDATE vp_only_users SET display_preferences=? WHERE LOWER(username)=LOWER(?)',
        [value, normalized],
      );
      if (result.affectedRows > 1) throw new Error('Mehrere Nutzerprofile wurden geändert.');
    });
  }

  async adminSetUserPin(username: string, pin: string): Promise<void> {
    const normalized = validateUsername(username);
    validatePin(pin);
    const [accountHash, sharedHash] = await Promise.all([hashAccountPin(pin), Promise.resolve(hashSharedPin(pin))]);
    await this.withConnection(async db => {
      const only = await db.query(`SELECT o.user_id FROM vp_only_users o JOIN ${this.table('users')} p ON p.id=o.user_id
        ${this.backend.kind === 'mysql' ? 'LEFT JOIN users u ON LOWER(u.username)=LOWER(p.username)' : ''}
        WHERE LOWER(p.username)=LOWER(?) AND p.active=1 AND o.active=1 ${this.backend.kind === 'mysql' ? 'AND u.username IS NULL' : ''}`, [normalized]);
      if (only.rows[0]) {
        const id = only.rows[0].user_id;
        await db.query('UPDATE vp_only_users SET pin_hash=?,must_change_pin=1 WHERE user_id=?', [accountHash, id]);
        await db.query(this.backend.kind === 'sqlite' ? 'DELETE FROM sessions WHERE user_id=?' : 'DELETE FROM app_sessions WHERE LOWER(username)=LOWER(?)', [this.backend.kind === 'sqlite' ? id : normalized]);
        await db.query('DELETE FROM vp_only_sessions WHERE LOWER(username)=LOWER(?)', [normalized]);
        return;
      }
      const table = this.backend.kind === 'sqlite' ? 'calendar_users' : 'users';
      const row = (await db.query(`SELECT preferences FROM ${table} WHERE LOWER(username)=LOWER(?)`, [normalized])).rows[0];
      if (!row) throw new ValueError('Benutzer nicht gefunden.');
      const preferences = parseJsonObject(row.preferences);
      preferences.forcePinChange = true;
      await db.query(`UPDATE ${table} SET pin=?,preferences=? WHERE LOWER(username)=LOWER(?)`, [sharedHash, JSON.stringify(preferences), normalized]);
      if (this.backend.kind === 'sqlite') await db.query('UPDATE users SET pin_hash=? WHERE username=? COLLATE NOCASE', [accountHash, normalized]);
      else await db.query('UPDATE vp_users SET pin_hash="" WHERE LOWER(username)=LOWER(?)', [normalized]);
      await this.deleteUserSessionsWithConnection(db, normalized);
    });
  }

  async setPin(username: string, pin: string): Promise<void> {
    const normalized = validateUsername(username);
    validatePin(pin);
    const [accountHash, sharedHash] = await Promise.all([hashAccountPin(pin), Promise.resolve(hashSharedPin(pin))]);
    await this.withConnection(async db => {
      if (this.backend.kind === 'sqlite') {
        const result = await db.query('UPDATE users SET pin_hash=? WHERE username=? COLLATE NOCASE', [accountHash, normalized]);
        await db.query('INSERT INTO calendar_users(username,courses,pin,preferences,status) VALUES(?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET pin=excluded.pin', [normalized, '[]', sharedHash, '{}', 'ACTIVE']);
        if (result.affectedRows !== 1) throw new ValueError('Benutzer nicht gefunden.');
      } else {
        await db.query('INSERT INTO users(username,courses,pin,preferences,status) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE pin=VALUES(pin)', [normalized.toLowerCase(), '[]', sharedHash, '{}', 'ACTIVE']);
        const count = await db.query('SELECT id FROM vp_users WHERE LOWER(username)=LOWER(?)', [normalized]);
        if (!count.rows.length) throw new ValueError('Benutzer nicht gefunden.');
        await db.query('UPDATE vp_users SET pin_hash="" WHERE LOWER(username)=LOWER(?)', [normalized]);
      }
    });
  }

  async setActive(username: string, active: boolean): Promise<void> {
    const normalized = validateUsername(username);
    await this.withConnection(async db => {
      const result = await db.query(`UPDATE ${this.table('users')} SET active=? WHERE LOWER(username)=LOWER(?)`, [active, normalized]);
      if (result.affectedRows !== 1) throw new ValueError('Benutzer nicht gefunden.');
      if (!active) await this.deleteUserSessionsWithConnection(db, normalized);
    });
  }

  async deleteUser(username: string): Promise<void> {
    const normalized = validateUsername(username);
    await this.withConnection(async db => {
      if (this.backend.kind === 'sqlite') {
        await db.query('DELETE FROM user_features WHERE username=? COLLATE NOCASE', [normalized]);
        await db.query('DELETE FROM users WHERE username=? COLLATE NOCASE', [normalized]);
        await db.query('DELETE FROM calendar_users WHERE username=? COLLATE NOCASE', [normalized]);
        await db.query('DELETE FROM vp_only_sessions WHERE username=? COLLATE NOCASE', [normalized]);
      } else {
        await db.query('DELETE FROM user_features WHERE LOWER(username)=LOWER(?)', [normalized]);
        await db.query('DELETE FROM vp_users WHERE LOWER(username)=LOWER(?)', [normalized]);
        await db.query('DELETE FROM users WHERE LOWER(username)=LOWER(?)', [normalized]);
        await db.query('DELETE FROM vp_only_sessions WHERE LOWER(username)=LOWER(?)', [normalized]);
        await db.query('DELETE FROM app_sessions WHERE LOWER(username)=LOWER(?)', [normalized]);
      }
    });
  }

  async recordFailedLoginAttempt(username: string, ipAddress: string): Promise<void> {
    await this.withConnection(async db => {
      await db.query(`INSERT INTO ${this.table('attempts')}(username,ip_address,attempted_at,successful) VALUES(?,?,?,0)`, [username.trim().slice(0, 64), ipAddress, dbTime()]);
    });
  }

  private async attemptRows(db: DbConnection, ipAddress: string): Promise<Date[]> {
    const since = dbTime(new Date(Date.now() - LOGIN_ESCALATION_WINDOW_MS));
    let rows: Row[];
    if (this.backend.kind === 'mysql') {
      try {
        rows = (await db.query(`SELECT attempted_at FROM vp_login_attempts WHERE ip_address=? AND successful=0 AND attempted_at>=?
          UNION ALL SELECT attempted_at FROM calendar_login_attempts WHERE ip_address=? AND successful=0 AND attempted_at>=?
          ORDER BY attempted_at DESC LIMIT 4096`, [ipAddress, since, ipAddress, since])).rows;
      } catch {
        rows = (await db.query(`SELECT attempted_at FROM vp_login_attempts WHERE ip_address=? AND successful=0 AND attempted_at>=? ORDER BY attempted_at DESC LIMIT 4096`, [ipAddress, since])).rows;
      }
    } else {
      rows = (await db.query(`SELECT attempted_at FROM login_attempts WHERE ip_address=? AND successful=0 AND attempted_at>=? ORDER BY attempted_at DESC LIMIT 4096`, [ipAddress, since])).rows;
    }
    return rows.map(row => parseTime(row.attempted_at)).filter((date): date is Date => date !== null);
  }

  private async ipLockRemaining(db: DbConnection, ipAddress: string): Promise<number> {
    const now = Date.now();
    const failures = await this.attemptRows(db, ipAddress);
    const recent = failures.filter(date => now - date.getTime() <= LOGIN_WINDOW_MS);
    if (recent.length < LOGIN_MAX_FAILURES) return 0;
    const escalation = Math.max(1, Math.ceil(failures.length / LOGIN_MAX_FAILURES));
    const lockMs = Math.min(LOGIN_LOCK_BASE_MS * (2 ** (escalation - 1)), LOGIN_LOCK_MAX_MS);
    return Math.max(0, Math.ceil((Math.max(...recent.map(date => date.getTime())) + lockMs - now) / 1000));
  }

  private async accountLockRemaining(db: DbConnection, username: string, ipAddress: string): Promise<number> {
    const table = this.table('attempts');
    const lastSuccess = (await db.query(
      `SELECT MAX(attempted_at) AS last_success FROM ${table} WHERE LOWER(username)=LOWER(?) AND ip_address=? AND successful=1`,
      [username, ipAddress],
    )).rows[0]?.last_success;
    const successfulAt = parseTime(lastSuccess);
    const now = Date.now();
    const cutoff = Math.max(now - LOGIN_WINDOW_MS, successfulAt?.getTime() ?? 0);
    const escalationCutoff = Math.max(now - LOGIN_ESCALATION_WINDOW_MS, successfulAt?.getTime() ?? 0);
    const failures = (await db.query(
      `SELECT attempted_at FROM ${table} WHERE LOWER(username)=LOWER(?) AND ip_address=? AND successful=0 AND attempted_at>=? ORDER BY attempted_at DESC LIMIT ?`,
      [username, ipAddress, dbTime(new Date(cutoff)), LOGIN_MAX_FAILURES],
    )).rows.map(row => parseTime(row.attempted_at)).filter((date): date is Date => date !== null);
    if (failures.length < LOGIN_MAX_FAILURES) return 0;
    const countRow = (await db.query(
      `SELECT COUNT(*) AS count FROM ${table} WHERE LOWER(username)=LOWER(?) AND ip_address=? AND successful=0 AND attempted_at>=?`,
      [username, ipAddress, dbTime(new Date(escalationCutoff))],
    )).rows[0];
    const escalation = Math.max(1, Math.ceil(asNumber(countRow?.count) / LOGIN_MAX_FAILURES));
    const lockMs = Math.min(LOGIN_LOCK_BASE_MS * (2 ** (escalation - 1)), LOGIN_LOCK_MAX_MS);
    return Math.max(0, Math.ceil((failures[0]!.getTime() + lockMs - now) / 1000));
  }

  async ipLockRemainingSeconds(ipAddress: string): Promise<number> {
    return this.withConnection(db => this.ipLockRemaining(db, ipAddress));
  }

  async authenticate(username: string, pin: string, ipAddress: string): Promise<User | null> {
    const normalized = username.trim();
    return this.withConnection(async db => {
      const ipLock = await this.ipLockRemaining(db, ipAddress);
      if (ipLock) throw new IpLoginLockedError(ipLock);
      const accountLock = await this.accountLockRemaining(db, normalized, ipAddress);
      if (accountLock) throw new LoginLockedError(accountLock);
      const userRows = await db.query(`SELECT p.*,o.pin_hash AS vp_only_pin_hash,o.active AS vp_only_active,o.must_change_pin,o.info_acknowledged,CASE WHEN o.username IS NULL THEN 0 ELSE 1 END AS vp_only
        FROM ${this.table('users')} p LEFT JOIN vp_only_users o ON o.user_id=p.id
        WHERE ${this.backend.kind === 'sqlite' ? 'p.username=? COLLATE NOCASE' : 'LOWER(p.username)=LOWER(?)'}`, [normalized]);
      let row = userRows.rows[0];
      let calendarRow: Row | undefined;
      if (!row && this.backend.kind === 'mysql') {
        calendarRow = (await db.query('SELECT username,pin,status,class_name,preferences FROM users WHERE LOWER(username)=LOWER(?)', [normalized])).rows[0];
        const calendarPin = asString(calendarRow?.pin);
        if (calendarRow && calendarRow.status !== 'BLOCKED' && (calendarPin ? verifySharedPin(pin, calendarPin) : pin.length === 0)) {
          const calendarUsername = asString(calendarRow.username);
          const resolvedClass = asString(calendarRow.class_name || process.env.VP_DEFAULT_CLASS || '11').trim() || '11';
          const ntfyPassword = generateNtfyPassword();
          await db.query(`INSERT INTO vp_users(username,pin_hash,class_name,active,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at)
            VALUES(?,'',?,1,?,?,?,?) ON DUPLICATE KEY UPDATE username=VALUES(username)`, [
            calendarUsername,
            resolvedClass,
            `vp-${calendarUsername.toLowerCase()}`,
            `vp_${calendarUsername.toLowerCase()}`,
            encryptFernet(ntfyPassword, this.encryptionKey),
            dbTime(),
          ]);
          row = (await db.query(`SELECT p.*,o.pin_hash AS vp_only_pin_hash,o.active AS vp_only_active,o.must_change_pin,o.info_acknowledged,0 AS vp_only
            FROM vp_users p LEFT JOIN vp_only_users o ON o.user_id=p.id WHERE LOWER(p.username)=LOWER(?)`, [calendarUsername])).rows[0];
        }
      }
      let valid = false;
      if (row && asBoolean(row.active) && (row.vp_only === 0 || asBoolean(row.vp_only_active))) {
        if (asBoolean(row.vp_only)) {
          const stored = asString(row.vp_only_pin_hash);
          if (!stored && asBoolean(row.must_change_pin)) valid = pin.length === 0;
          else valid = (await verifyAccountPin(stored, pin)).valid;
        } else if (this.backend.kind === 'mysql') {
          calendarRow ??= (await db.query('SELECT pin,status,preferences FROM users WHERE LOWER(username)=LOWER(?)', [normalized])).rows[0];
          if (calendarRow) {
            const calendarPin = asString(calendarRow.pin);
            valid = calendarRow.status !== 'BLOCKED' && (calendarPin ? verifySharedPin(pin, calendarPin) : pin.length === 0);
            if (valid) {
              row.must_change_pin = !calendarPin || parseJsonObject(calendarRow.preferences).forcePinChange === true ? 1 : 0;
              row.calendar_preferences = calendarRow.preferences;
              if (row.pin_hash) await db.query('UPDATE vp_users SET pin_hash="" WHERE id=?', [row.id]);
            }
          } else {
            valid = (await verifyAccountPin(asString(row.pin_hash), pin)).valid;
          }
        } else {
          valid = (await verifyAccountPin(asString(row.pin_hash), pin)).valid;
        }
      }
      await db.query(`INSERT INTO ${this.table('attempts')}(username,ip_address,attempted_at,successful) VALUES(?,?,?,?)`, [normalized, ipAddress, dbTime(), valid]);
      if (!valid || !row) {
        const after = await this.ipLockRemaining(db, ipAddress);
        if (after) throw new IpLoginLockedError(after);
        return null;
      }
      const user = await this.userFromRow({ ...row, active: 1 });
      if (!asBoolean(row.vp_only) && this.backend.kind === 'sqlite' && !asString(row.pin_hash)) user.must_change_pin = true;
      return user;
    });
  }

  private tokenHash(token: string): string {
    return createHash('sha256').update(token, 'ascii').digest('hex');
  }

  async createSession(userId: number): Promise<[string, string]> {
    const token = randomBytes(32).toString('base64url');
    const csrf = randomBytes(32).toString('base64url');
    await this.withConnection(async db => {
      const row = (await db.query(`SELECT username FROM ${this.table('users')} WHERE id=?`, [userId])).rows[0];
      if (!row) throw new ValueError('Benutzer nicht gefunden.');
      const only = (await db.query('SELECT username FROM vp_only_users WHERE user_id=?', [userId])).rows[0];
      const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS);
      const createdAt = new Date();
      if (only) {
        await db.query('INSERT INTO vp_only_sessions(token_hash,username,csrf_token,expires_at,created_at) VALUES(?,?,?,?,?)', [
          this.tokenHash(token),
          asString(only.username).toLowerCase(),
          csrf,
          this.backend.kind === 'sqlite' ? expiresAt.toISOString() : expiresAt,
          this.backend.kind === 'sqlite' ? createdAt.toISOString() : createdAt,
        ]);
      } else if (this.backend.kind === 'sqlite') {
        await db.query('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,created_at) VALUES(?,?,?,?,?)', [this.tokenHash(token), userId, csrf, expiresAt.toISOString(), createdAt.toISOString()]);
      } else {
        await db.query('INSERT INTO app_sessions(token_hash,username,csrf_token,expires_at,created_at) VALUES(?,?,?,?,?)', [this.tokenHash(token), asString(row.username).toLowerCase(), csrf, expiresAt, createdAt]);
      }
    });
    return [token, csrf];
  }

  async getSession(token: string | null | undefined): Promise<Session | null> {
    if (!token || token.length > 256) return null;
    return this.withConnection(async db => {
      const hash = this.tokenHash(token);
      const now = this.backend.kind === 'sqlite' ? dbTime() : new Date();
      let result: Row | undefined;
      if (this.backend.kind === 'sqlite') {
        result = (await db.query(`SELECT u.*,s.csrf_token,0 AS vp_only,COALESCE(c.info_acknowledged,0) AS info_acknowledged,c.preferences AS calendar_preferences,
          CASE WHEN u.pin_hash='' OR COALESCE(json_extract(c.preferences,'$.forcePinChange'),0)=1 THEN 1 ELSE 0 END AS must_change_pin
          FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN calendar_users c ON c.username=u.username COLLATE NOCASE
          WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`, [hash, now])).rows[0];
      } else {
        const shared = (await db.query('SELECT s.username,s.csrf_token,u.status,u.pin,u.preferences,u.info_acknowledged,u.class_name FROM app_sessions s JOIN users u ON LOWER(u.username) COLLATE utf8mb4_unicode_ci=LOWER(s.username) COLLATE utf8mb4_unicode_ci WHERE s.token_hash=? AND s.expires_at>?', [hash, now])).rows[0];
        if (shared && shared.status !== 'BLOCKED') {
          const calendarUsername = asString(shared.username);
          const existingProfile = await db.query('SELECT id FROM vp_users WHERE LOWER(username)=LOWER(?)', [calendarUsername]);
          if (!existingProfile.rows.length) {
            const ntfyPassword = generateNtfyPassword();
            const className = asString(shared.class_name || process.env.VP_DEFAULT_CLASS || '11').trim() || '11';
            await db.query(`INSERT INTO vp_users(username,pin_hash,class_name,active,ntfy_topic,ntfy_username,ntfy_password_encrypted,created_at)
              VALUES(?,'',?,1,?,?,?,?) ON DUPLICATE KEY UPDATE username=VALUES(username)`, [
              calendarUsername,
              className,
              `vp-${calendarUsername.toLowerCase()}`,
              `vp_${calendarUsername.toLowerCase()}`,
              encryptFernet(ntfyPassword, this.encryptionKey),
              dbTime(),
            ]);
          }
          result = (await db.query('SELECT p.*,s.csrf_token,0 AS vp_only,0 AS must_change_pin,u.info_acknowledged,u.preferences AS calendar_preferences FROM vp_users p JOIN app_sessions s ON LOWER(s.username) COLLATE utf8mb4_unicode_ci=LOWER(p.username) COLLATE utf8mb4_unicode_ci LEFT JOIN users u ON LOWER(u.username) COLLATE utf8mb4_unicode_ci=LOWER(p.username) COLLATE utf8mb4_unicode_ci WHERE s.token_hash=? AND p.active=1', [hash])).rows[0];
          if (result) result.must_change_pin = !shared.pin || parseJsonObject(shared.preferences).forcePinChange === true;
        }
      }
      if (!result) {
        result = (await db.query(`SELECT p.*,s.csrf_token,1 AS vp_only,o.must_change_pin,o.info_acknowledged,o.display_preferences
          FROM vp_only_sessions s JOIN vp_only_users o ON ${this.backend.kind === 'sqlite' ? 'o.username=s.username' : 'LOWER(o.username) COLLATE utf8mb4_unicode_ci=LOWER(s.username) COLLATE utf8mb4_unicode_ci'}
          JOIN ${this.table('users')} p ON p.id=o.user_id
          WHERE s.token_hash=? AND s.expires_at>? AND p.active=1 AND o.active=1`, [hash, now])).rows[0];
      }
      if (!result) return null;
      return { user: await this.userFromRow(result), csrf_token: asString(result.csrf_token) };
    });
  }

  async deleteSession(token: string | null | undefined): Promise<void> {
    if (!token) return;
    await this.withConnection(async db => {
      const hash = this.tokenHash(token);
      await db.query(`DELETE FROM ${this.backend.kind === 'sqlite' ? 'sessions' : 'app_sessions'} WHERE token_hash=?`, [hash]);
      await db.query('DELETE FROM vp_only_sessions WHERE token_hash=?', [hash]);
    });
  }

  async deleteUserSessions(username: string): Promise<void> {
    const normalized = validateUsername(username);
    await this.withConnection(db => this.deleteUserSessionsWithConnection(db, normalized));
  }

  private async deleteUserSessionsWithConnection(db: DbConnection, username: string): Promise<void> {
    if (this.backend.kind === 'sqlite') await db.query('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username=? COLLATE NOCASE)', [username]);
    else await db.query('DELETE FROM app_sessions WHERE LOWER(username)=LOWER(?)', [username]);
    await db.query('DELETE FROM vp_only_sessions WHERE LOWER(username)=LOWER(?)', [username]);
  }

  async deleteExpiredLoginAttempts(): Promise<void> {
    await this.withConnection(async db => { await db.query(`DELETE FROM ${this.table('attempts')} WHERE attempted_at<?`, [dbTime(new Date(Date.now() - LOGIN_ESCALATION_WINDOW_MS))]); });
  }

  async deleteExpiredSessions(): Promise<void> {
    await this.withConnection(async db => {
      await db.query(`DELETE FROM ${this.backend.kind === 'sqlite' ? 'sessions' : 'app_sessions'} WHERE expires_at<=?`, [this.backend.kind === 'sqlite' ? dbTime() : new Date()]);
      await db.query('DELETE FROM vp_only_sessions WHERE expires_at<=?', [this.backend.kind === 'sqlite' ? dbTime() : new Date()]);
    });
  }

  async loadNotifySettings(userId: number): Promise<[NotifySettings, boolean]> {
    return this.withConnection(async db => {
      const row = (await db.query(`SELECT settings_json FROM ${this.table('settings')} WHERE user_id=?`, [userId])).rows[0];
      return [decodeSettings(row), Boolean(row)];
    });
  }

  async saveNotifySettings(userId: number, settings: Partial<NotifySettings>): Promise<void> {
    const normalized = normalizeSettings(settings);
    await this.withConnection(async db => this.saveSettings(db, userId, normalized.json));
  }

  private async saveSettings(db: DbConnection, userId: number, payload: string): Promise<void> {
    const sql = this.backend.kind === 'sqlite'
      ? `INSERT INTO ${this.table('settings')}(user_id,settings_json) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET settings_json=excluded.settings_json`
      : `INSERT INTO ${this.table('settings')}(user_id,settings_json) VALUES(?,?) ON DUPLICATE KEY UPDATE settings_json=VALUES(settings_json)`;
    await db.query(sql, [userId, payload]);
  }

  async saveSubscriptionPreferences(
    userId: number,
    classNames: Set<string>,
    subjectSelections: ReadonlyMap<string, Set<string>>,
    settings: Partial<NotifySettings>,
    teacherNames: Set<string> = new Set(),
  ): Promise<void> {
    const classes = new Set([...classNames].map(name => name.trim()).filter(Boolean));
    const teachers = new Set([...teacherNames].map(name => name.trim()).filter(Boolean));
    if ([...classes, ...teachers].some(name => name.length > 64)) throw new ValueError('Mindestens eine Auswahl ist ungültig.');
    if (!classes.size && !teachers.size) throw new ValueError('Mindestens eine Klasse oder Lehrkraft muss ausgewählt sein.');
    const selectionKeys = [...subjectSelections.keys()].map(name => name.trim()).filter(Boolean);
    if (selectionKeys.length !== classes.size || selectionKeys.some(name => !classes.has(name))) throw new ValueError('Die Fachauswahl passt nicht zu den ausgewählten Klassen.');
    for (const values of subjectSelections.values()) {
      if ([...values].some(value => !value.startsWith('subject:') || value.length > 160)) throw new ValueError('Ungültige Fachauswahl.');
    }
    const normalized = normalizeSettings(settings);
    await this.withConnection(async db => {
      await db.query(`DELETE FROM ${this.table('classes')} WHERE user_id=?`, [userId]);
      await db.query(`DELETE FROM ${this.table('subjects')} WHERE user_id=?`, [userId]);
      await db.query(`DELETE FROM ${this.table('teachers')} WHERE user_id=?`, [userId]);
      for (const name of [...classes].sort()) await db.query(`INSERT INTO ${this.table('classes')}(user_id,class_name) VALUES(?,?)`, [userId, name]);
      for (const [className, subjects] of subjectSelections) {
        for (const subject of [...subjects].sort()) await db.query(`INSERT INTO ${this.table('subjects')}(user_id,class_name,subject_key) VALUES(?,?,?)`, [userId, className.trim(), subject]);
      }
      for (const teacher of [...teachers].sort()) await db.query(`INSERT INTO ${this.table('teachers')}(user_id,teacher_name) VALUES(?,?)`, [userId, teacher]);
      await this.saveSettings(db, userId, normalized.json);
    });
  }

  async getSelectedTeachers(userId: number): Promise<string[]> {
    return this.withConnection(async db => (await db.query(`SELECT teacher_name FROM ${this.table('teachers')} WHERE user_id=? ORDER BY teacher_name`, [userId])).rows.map(row => asString(row.teacher_name)));
  }

  async getSelectedClasses(userId: number, fallbackClassName?: string): Promise<[string[], boolean]> {
    return this.withConnection(async db => {
      const rows = (await db.query(`SELECT class_name FROM ${this.table('classes')} WHERE user_id=? ORDER BY class_name`, [userId])).rows;
      if (rows.length) return [rows.map(row => asString(row.class_name)), true];
      const fallback = fallbackClassName ?? asString((await db.query(`SELECT class_name FROM ${this.table('users')} WHERE id=?`, [userId])).rows[0]?.class_name);
      return [fallback ? [fallback] : [], false];
    });
  }

  async replaceSelectedClasses(userId: number, classNames: Set<string>): Promise<void> {
    const values = [...new Set([...classNames].map(value => value.trim()).filter(Boolean))].sort();
    if (!values.length) throw new ValueError('Mindestens eine Klasse muss ausgewählt sein.');
    if (values.some(value => value.length > 64)) throw new ValueError('Mindestens eine Klasse ist ungültig.');
    await this.withConnection(async db => {
      await db.query(`DELETE FROM ${this.table('classes')} WHERE user_id=?`, [userId]);
      for (const value of values) await db.query(`INSERT INTO ${this.table('classes')}(user_id,class_name) VALUES(?,?)`, [userId, value]);
    });
  }

  async getSubjectSelections(userId: number): Promise<[Record<string, Set<string>>, boolean]> {
    return this.withConnection(async db => {
      const rows = (await db.query(`SELECT class_name,subject_key FROM ${this.table('subjects')} WHERE user_id=? ORDER BY class_name,subject_key`, [userId])).rows;
      const result: Record<string, Set<string>> = {};
      for (const row of rows) {
        const className = asString(row.class_name);
        (result[className] ??= new Set()).add(asString(row.subject_key));
      }
      return [result, rows.length > 0];
    });
  }

  async getSavedPlanFilters(userId: number): Promise<SavedPlanFilter[]> {
    return this.withConnection(async db => {
      const rows = (await db.query(
        `SELECT name,class_name,subject_keys_json,subject_colors_json FROM ${this.backend.kind === 'sqlite' ? 'user_named_plan_filters' : 'vp_user_named_plan_filters'} WHERE user_id=? ORDER BY name`,
        [userId],
      )).rows;
      const filters: SavedPlanFilter[] = [];
      for (const row of rows) {
        const name = asString(row.name).trim();
        const className = asString(row.class_name).trim();
        let subjectKeys: unknown;
        try {
          subjectKeys = JSON.parse(asString(row.subject_keys_json));
        } catch (error) {
          throw new Error('Gespeicherte VP-Filterdaten sind beschädigt.', { cause: error });
        }
        if (!name || name.length > 32 || !className || className.length > 64 || !Array.isArray(subjectKeys)
          || subjectKeys.some(value => typeof value !== 'string' || !value.startsWith('subject:') || value.length > 160)) {
          throw new Error('Gespeicherte VP-Filterdaten sind ungültig.');
        }
        const subjectColors = readPlanSubjectColors(row.subject_colors_json);
        filters.push({
          name,
          class_name: className,
          subject_keys: [...new Set(subjectKeys)] as string[],
          ...(Object.keys(subjectColors).length ? { subject_colors: subjectColors } : {}),
        });
      }
      return filters;
    });
  }

  async savePlanFilter(userId: number, filter: SavedPlanFilter): Promise<void> {
    const name = filter.name.trim();
    const className = filter.class_name.trim();
    const subjectKeys = [...new Set(filter.subject_keys)];
    if (!name || name.length > 32 || !className || className.length > 64
      || subjectKeys.length > 128
      || subjectKeys.some(value => typeof value !== 'string' || !value.startsWith('subject:') || value.length > 160)) {
      throw new ValueError('Der gespeicherte Filter ist ungültig.');
    }
    const subjectColors = validatePlanSubjectColors(filter.subject_colors);
    await this.withConnection(async db => {
      const table = this.backend.kind === 'sqlite' ? 'user_named_plan_filters' : 'vp_user_named_plan_filters';
      const sql = this.backend.kind === 'sqlite'
        ? `INSERT INTO ${table}(user_id,name,class_name,subject_keys_json,subject_colors_json) VALUES(?,?,?,?,?) ON CONFLICT(user_id,name) DO UPDATE SET class_name=excluded.class_name,subject_keys_json=excluded.subject_keys_json,subject_colors_json=excluded.subject_colors_json`
        : `INSERT INTO ${table}(user_id,name,class_name,subject_keys_json,subject_colors_json) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE class_name=VALUES(class_name),subject_keys_json=VALUES(subject_keys_json),subject_colors_json=VALUES(subject_colors_json)`;
      await db.query(sql, [userId, name, className, JSON.stringify(subjectKeys), JSON.stringify(subjectColors)]);
    });
  }

  async getStandardPlanColors(userId: number, className: string): Promise<Record<string, string>> {
    const normalizedClass = className.trim();
    if (!normalizedClass || normalizedClass.length > 64) return {};
    return this.withConnection(async db => {
      const rows = (await db.query(
        `SELECT colors_json FROM ${this.backend.kind === 'sqlite' ? 'user_standard_plan_colors' : 'vp_user_standard_plan_colors'} WHERE user_id=? AND class_name=?`,
        [userId, normalizedClass],
      )).rows;
      return readPlanSubjectColors(rows[0]?.colors_json);
    });
  }

  async saveStandardPlanColors(userId: number, className: string, colors: Record<string, string>): Promise<void> {
    const normalizedClass = className.trim();
    if (!normalizedClass || normalizedClass.length > 64) throw new ValueError('Die Klasse ist ungültig.');
    const validated = validatePlanSubjectColors(colors);
    await this.withConnection(async db => {
      const table = this.backend.kind === 'sqlite' ? 'user_standard_plan_colors' : 'vp_user_standard_plan_colors';
      if (!Object.keys(validated).length) {
        await db.query(`DELETE FROM ${table} WHERE user_id=? AND class_name=?`, [userId, normalizedClass]);
        return;
      }
      const sql = this.backend.kind === 'sqlite'
        ? `INSERT INTO ${table}(user_id,class_name,colors_json) VALUES(?,?,?) ON CONFLICT(user_id,class_name) DO UPDATE SET colors_json=excluded.colors_json`
        : `INSERT INTO ${table}(user_id,class_name,colors_json) VALUES(?,?,?) ON DUPLICATE KEY UPDATE colors_json=VALUES(colors_json)`;
      await db.query(sql, [userId, normalizedClass, JSON.stringify(validated)]);
    });
  }

  async deletePlanFilter(userId: number, name: string): Promise<void> {
    const normalizedName = name.trim();
    if (!normalizedName || normalizedName.length > 32) throw new ValueError('Das Preset ist ungültig.');
    await this.withConnection(async db => {
      await db.query(
        `DELETE FROM ${this.backend.kind === 'sqlite' ? 'user_named_plan_filters' : 'vp_user_named_plan_filters'} WHERE user_id=? AND name=?`,
        [userId, normalizedName],
      );
    });
  }

  async getSubjects(userId: number): Promise<Set<string>> {
    const [selections] = await this.getSubjectSelections(userId);
    return new Set(Object.values(selections).flatMap(values => [...values]));
  }

  async replaceSubjects(userId: number, values: Set<string> | ReadonlyMap<string, Set<string>>): Promise<void> {
    let selections: ReadonlyMap<string, Set<string>>;
    if (values instanceof Set) {
      const user = (await this.withConnection(async db => (await db.query(`SELECT class_name FROM ${this.table('users')} WHERE id=?`, [userId])).rows[0]));
      if (!user) throw new ValueError('Benutzer nicht gefunden.');
      selections = new Map([[asString(user.class_name), values]]);
    } else {
      selections = values;
    }
    for (const keys of selections.values()) if ([...keys].some(key => !key.startsWith('subject:') || key.length > 160)) throw new ValueError('Ungültige Fachauswahl.');
    const rows = [...selections].flatMap(([className, keys]) => [...keys].map(key => [userId, className, key] as const));
    await this.withConnection(async db => {
      await db.query(`DELETE FROM ${this.table('subjects')} WHERE user_id=?`, [userId]);
      for (let offset = 0; offset < rows.length; offset += 150) {
        const batch = rows.slice(offset, offset + 150);
        const valuesSql = batch.map(() => '(?,?,?)').join(',');
        await db.query(
          `INSERT INTO ${this.table('subjects')}(user_id,class_name,subject_key) VALUES${valuesSql}`,
          batch.flat(),
        );
      }
    });
  }

  async getCalendarCourseIds(username: string): Promise<Set<string>> {
    return this.withConnection(async db => {
      const row = (await db.query(`SELECT courses FROM ${this.table('calendarUsers')} WHERE LOWER(username)=LOWER(?)`, [username])).rows[0];
      if (!row) return new Set<string>();
      try {
        const courses: unknown = JSON.parse(asString(row.courses, '[]'));
        return new Set(Array.isArray(courses) ? courses.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).map(value => value.trim()) : []);
      } catch {
        return new Set<string>();
      }
    });
  }

  async getCalendarCourseColors(username: string): Promise<Record<string, string>> {
    return this.withConnection(async db => {
      const row = (await db.query(`SELECT preferences FROM ${this.table('calendarUsers')} WHERE LOWER(username)=LOWER(?)`, [username])).rows[0];
      if (!row) return {};
      try {
        const preferences: unknown = JSON.parse(asString(row.preferences, '{}'));
        if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return {};
        const raw = (preferences as { courseColors?: unknown }).courseColors;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
        const colors: Record<string, string> = {};
        for (const [courseId, color] of Object.entries(raw as Record<string, unknown>)) {
          if (/^[A-Za-z0-9_-]{1,32}$/.test(courseId) && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) colors[courseId] = color;
        }
        return colors;
      } catch {
        return {};
      }
    });
  }

  async replaceCalendarCourseIds(username: string, courseIds: Set<string>): Promise<void> {
    const normalized = [...new Set([...courseIds].map(value => value.trim()).filter(Boolean))].sort();
    await this.withConnection(async db => { await db.query(`UPDATE ${this.table('calendarUsers')} SET courses=? WHERE LOWER(username)=LOWER(?)`, [JSON.stringify(normalized), username]); });
  }

  async getCalendarEventTypes(username?: string): Promise<CalendarEventTypeOption[]> {
    const categories = await this.withConnection(async db => {
      const rows = (await db.query(`SELECT id,name FROM ${this.table('categories')} ORDER BY sort_order,name`)).rows;
      if (rows.length) return rows.map(row => ({ id: asString(row.id), label: asString(row.name) }));
      return (await db.query(`SELECT DISTINCT type FROM ${this.table('events')} ORDER BY type`)).rows.map(row => ({ id: asString(row.type), label: asString(row.type) })).filter(row => row.id);
    });
    if (!username || this.backend.kind !== 'mysql') return categories;
    const privateData = await this.getPrivateCalendar(username);
    const privateCategories = privateData.categories.flatMap(value => {
      if (value === null || typeof value !== 'object') return [];
      const item = value as { id?: unknown; name?: unknown };
      return item.id && item.name ? [{ id: String(item.id), label: String(item.name) }] : [];
    });
    return [...categories, ...privateCategories];
  }

  async getCalendarEvents(username?: string): Promise<CalendarEvent[]> {
    const events = await this.withConnection(async db => {
      const rows = (await db.query(`SELECT id,title,date,end_date,start_time,end_time,course_id,type,description,author FROM ${this.table('events')} WHERE deleted_at IS NULL ORDER BY date,COALESCE(start_time,''),title`)).rows;
      return rows.map(row => ({
        id: asString(row.id), title: asString(row.title), date: asString(row.date),
        end_date: typeof row.end_date === 'string' ? row.end_date : null,
        start_time: typeof row.start_time === 'string' ? row.start_time : null,
        end_time: typeof row.end_time === 'string' ? row.end_time : null,
        course_id: asString(row.course_id), event_type: asString(row.type),
        description: asString(row.description), author: asString(row.author),
      }));
    });
    if (!username || this.backend.kind !== 'mysql') return events;
    const privateData = await this.getPrivateCalendar(username);
    const privateEvents = privateData.events.flatMap(value => {
      if (value === null || typeof value !== 'object') return [];
      const item = value as Record<string, unknown>;
      return item.id && item.date && item.type ? [{
        id: String(item.id), title: asString(item.title), date: String(item.date),
        end_date: typeof item.endDate === 'string' ? item.endDate : null,
        start_time: typeof item.startTime === 'string' ? item.startTime : null,
        end_time: typeof item.endTime === 'string' ? item.endTime : null,
        course_id: `PRIVATE:${asString(item.title, 'Privat')}`, event_type: String(item.type),
        description: asString(item.description), author: username,
      }] : [];
    });
    return [...events, ...privateEvents];
  }

  async getPrivateCalendar(username: string): Promise<PrivateCalendarData> {
    if (this.backend.kind !== 'mysql') return { categories: [], events: [] };
    const secret = privateDataSecret();
    return this.withConnection(async db => {
      const row = (await db.query('SELECT nonce,ciphertext,auth_tag FROM user_private_calendar_data WHERE LOWER(username)=LOWER(?)', [username])).rows[0];
      if (!row) return { categories: [], events: [] };
      const nonce = asBytes(row.nonce);
      const ciphertext = asBytes(row.ciphertext);
      const authTag = asBytes(row.auth_tag);
      if (!nonce || !ciphertext || !authTag) throw new Error('Stored private calendar record is malformed.');
      return decryptPrivateData(username, { nonce, ciphertext, auth_tag: authTag }, secret);
    });
  }

  async savePrivateCalendar(username: string, data: PrivateCalendarData): Promise<void> {
    if (this.backend.kind !== 'mysql') throw new ValueError('Private Kalenderdaten sind nur mit MariaDB verfügbar.');
    const secret = privateDataSecret();
    const encrypted = encryptPrivateData(username, data, secret);
    await this.withConnection(async db => {
      await db.query('INSERT INTO user_private_calendar_data(username,nonce,ciphertext,auth_tag) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE nonce=VALUES(nonce),ciphertext=VALUES(ciphertext),auth_tag=VALUES(auth_tag)', [username.toLowerCase(), encrypted.nonce, encrypted.ciphertext, encrypted.auth_tag]);
    });
  }

  async isCalendarEventCompleted(username: string, eventId: string): Promise<boolean> {
    return this.withConnection(async db => (await db.query('SELECT 1 AS found FROM user_event_completions WHERE LOWER(username)=LOWER(?) AND event_id=?', [username, eventId])).rows.length > 0);
  }

  async markDeliveryOnce(userId: number, eventKey: string, appliesAt?: Date): Promise<boolean> {
    try {
      await this.withConnection(async db => {
        await db.query(
          `INSERT INTO ${this.table('deliveries')}(user_id,event_key,delivered_at,applies_at) VALUES(?,?,?,?)`,
          [userId, eventKey, dbTime(), dbTime(appliesAt ?? new Date())],
        );
      });
      return true;
    } catch (error) {
      if (isIntegrityError(error)) return false;
      throw error;
    }
  }

  async forgetDelivery(userId: number, eventKey: string): Promise<void> {
    await this.withConnection(async db => { await db.query(`DELETE FROM ${this.table('deliveries')} WHERE user_id=? AND event_key=?`, [userId, eventKey]); });
  }

  async markDeliveryDeleted(userId: number, eventKey: string): Promise<void> {
    await this.withConnection(async db => { await db.query(`UPDATE ${this.table('deliveries')} SET deleted_at=? WHERE user_id=? AND event_key=?`, [dbTime(), userId, eventKey]); });
  }

  async deliveryDeletionCandidates(cutoff: Date, limit = 200): Promise<Array<[User, string]>> {
    if (!Number.isInteger(limit) || limit < 0) throw new ValueError('Ungültige Kandidatenbegrenzung.');
    if (limit === 0) return [];
    return this.withConnection(async db => {
      const rows = await db.query(
        this.backend.kind === 'sqlite'
          ? `SELECT profile.*,delivery.event_key,
               CASE WHEN only_user.username IS NULL THEN 0 ELSE 1 END AS vp_only,
               COALESCE(only_user.must_change_pin,0) AS must_change_pin
             FROM notification_deliveries delivery
             JOIN users profile ON profile.id=delivery.user_id
             LEFT JOIN vp_only_users only_user ON only_user.user_id=profile.id
             WHERE delivery.deleted_at IS NULL AND COALESCE(delivery.applies_at,delivery.delivered_at)<=?
             ORDER BY COALESCE(delivery.applies_at,delivery.delivered_at) ASC,profile.id ASC,delivery.event_key ASC LIMIT ?`
          : `SELECT profile.*,delivery.event_key,
               IF(only_user.username IS NULL,0,1) AS vp_only,
               COALESCE(only_user.must_change_pin,0) AS must_change_pin
             FROM vp_notification_deliveries delivery
             JOIN vp_users profile ON profile.id=delivery.user_id
             LEFT JOIN vp_only_users only_user ON only_user.user_id=profile.id
             WHERE delivery.deleted_at IS NULL AND COALESCE(delivery.applies_at,delivery.delivered_at)<=?
             ORDER BY COALESCE(delivery.applies_at,delivery.delivered_at) ASC,profile.id ASC,delivery.event_key ASC LIMIT ?`,
        [dbTime(cutoff), limit],
      );
      const candidates: Array<[User, string]> = [];
      for (const row of rows.rows) {
        candidates.push([await this.userFromRow(row), asString(row.event_key)]);
      }
      return candidates;
    });
  }

  async getUserFeatures(username: string): Promise<UserFeatureOverrides> {
    const normalized = username.trim().toLowerCase();
    if (!normalized) return {};
    return this.withConnection(async db => {
      const result = await db.query(
        this.backend.kind === 'sqlite'
          ? 'SELECT features FROM user_features WHERE username=? COLLATE NOCASE'
          : 'SELECT features FROM user_features WHERE LOWER(username)=LOWER(?)',
        [normalized],
      );
      return parseUserFeatureOverrides(result.rows[0]?.features);
    });
  }

  async getNotificationRecipients(username?: string): Promise<NotificationRecipient[]> {
    const rows = await this.withConnection(async db => {
      const filter = username === undefined ? '' : ` AND LOWER(p.username)=LOWER(?)`;
      return (await db.query(`SELECT p.*,CASE WHEN o.username IS NULL THEN 0 ELSE 1 END AS vp_only,COALESCE(o.must_change_pin,0) AS must_change_pin FROM ${this.table('users')} p
        LEFT JOIN vp_only_users o ON o.user_id=p.id WHERE p.active=1 AND (o.username IS NULL OR o.active=1)${filter}`,
        username === undefined ? [] : [username])).rows;
    });
    const recipients: NotificationRecipient[] = [];
    for (const row of rows) {
      const user = await this.userFromRow(row);
      const features = resolveUserFeatures(await this.getUserFeatures(user.username), { vpOnly: user.vp_only });
      if (!features.notify) continue;
      user.features = features;
      const [selectedClasses, hasClasses] = await this.getSelectedClasses(user.id, user.class_name);
      const [subjectSelections] = await this.getSubjectSelections(user.id);
      const [notifySettings] = await this.loadNotifySettings(user.id);
      recipients.push({
        user,
        selected_classes: hasClasses ? selectedClasses : [user.class_name],
        subject_selections: subjectSelections,
        notify_settings: notifySettings,
        calendar_courses: user.vp_only || !features.calendar ? new Set() : await this.getCalendarCourseIds(user.username),
        selected_teachers: await this.getSelectedTeachers(user.id),
      });
    }
    return recipients;
  }

  async subscribedUsers(): Promise<Array<[User, Set<string>]>> {
    return (await this.getNotificationRecipients()).map(recipient => [
      recipient.user,
      new Set(Object.values(recipient.subject_selections).flatMap(subjects => [...subjects])),
    ]);
  }

  async close(): Promise<void> {
    await this.ready;
    const pool = this.pool;
    this.pool = undefined;
    if (pool) await pool.end();
  }
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return { ...parsed };
  } catch {
    return {};
  }
}

function isIntegrityError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; errno?: unknown; errcode?: unknown; name?: unknown };
  return candidate.code === 'SQLITE_CONSTRAINT_UNIQUE'
    || candidate.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
    || candidate.code === 'ER_DUP_ENTRY'
    || candidate.errno === 1062
    || candidate.errcode === 1555
    || candidate.errcode === 2067
    || candidate.name === 'IntegrityError';
}
