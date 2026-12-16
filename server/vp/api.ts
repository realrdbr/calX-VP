import { addDays, formatDate, todayLocal, weekday } from './date';
import { Vertretungsplan, type LocalDate } from './models';
import { Parser } from './parser';
import { parseXml } from './xml';
import { fetch_weekly_plans, type WeeklyDayPlan } from './weekly';
import { orderServers } from './servers';

export enum Standardpfade {
  Klassen = '{schulnummer}/mobil/mobdaten/Klassen.xml',
  PlanKl = '{schulnummer}/mobil/mobdaten/PlanKl%Y%m%d.xml',
  Lehrer = '{schulnummer}/moble/mobdaten/Lehrer.xml',
  PlanLe = '{schulnummer}/moble/mobdaten/PlanLe%Y%m%d.xml',
  Raeume = '{schulnummer}/mobra/mobdaten/Raeume.xml',
  PlanRa = '{schulnummer}/mobra/mobdaten/PlanRa%Y%m%d.xml',
}

export class VpMobilPyError extends Error {
  constructor(message: string, public readonly response?: Response) { super(message); this.name = new.target.name; }
}
export class ResourceNotFound extends VpMobilPyError {}
export class Unauthorized extends VpMobilPyError {}

export class VertretungsplanZugang {
  readonly schulnummer: string | number;
  readonly benutzername: string;
  readonly passwort: string;
  readonly domain: string;
  readonly port?: number;
  readonly dateipfadschema: string;
  readonly scheme: string;
  private preferredBase: string | null = null;

  constructor(schulnummer: string | number, benutzername: string, passwort: string,
    options: { domain?: string; port?: number; dateipfadschema?: string; scheme?: string } = {}) {
    this.schulnummer = schulnummer;
    this.benutzername = benutzername;
    this.passwort = passwort;
    this.domain = (options.domain ?? 'stundenplan24.de').replace(/\/$/, '').split('://').at(-1)!;
    this.port = options.port;
    this.dateipfadschema = (options.dateipfadschema ?? Standardpfade.PlanKl).replace(/^\//, '');
    this.scheme = options.scheme ?? 'https';
  }

  get socket(): string {
    return `${this.scheme}://${this.domain}${this.port === undefined ? '' : `:${this.port}`}/`;
  }

  /** Base URLs to try, with the last working server first. */
  baseUrls(): string[] {
    const servers = orderServers(this.preferredBase);
    // Respect a custom domain/scheme passed through the options.
    const custom = this.socket;
    const defaultFirst = 'https://stundenplan24.de/';
    return servers.includes(custom) || custom === defaultFirst ? servers : [custom, ...servers.filter(server => server !== custom)];
  }

  noteBase(base: string): void {
    this.preferredBase = base;
  }

  private async requestOnce(base: string, path: string): Promise<Response> {
    const url = new URL(path, base);
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`${this.benutzername}:${this.passwort}`).toString('base64')}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403) throw new Unauthorized(`Zugangsdaten haben keinen Zugriff auf '${path}'`, response);
    if (response.status === 404) throw new ResourceNotFound(`Datei '${path}' existiert nicht`, response);
    if (!response.ok) throw new VpMobilPyError(`HTTP ${response.status} ${response.statusText}`, response);
    return response;
  }

  private async request(path: string): Promise<Response> {
    let notFound: ResourceNotFound | null = null;
    let lastError: unknown = null;
    for (const base of this.baseUrls()) {
      try {
        const response = await this.requestOnce(base, path);
        this.preferredBase = base;
        return response;
      } catch (error) {
        if (error instanceof Unauthorized) throw error;
        if (error instanceof ResourceNotFound) notFound = error;
        else lastError = error;
      }
    }
    throw notFound ?? lastError ?? new VpMobilPyError(`Datei '${path}' konnte auf keinem Server geladen werden.`);
  }

  async get(datum: LocalDate = todayLocal(), options: { datei?: string; parser?: Parser } = {}): Promise<Vertretungsplan> {
    const path = formatDate(datum, options.datei ?? this.dateipfadschema).replaceAll('{schulnummer}', String(this.schulnummer));
    let notFound: ResourceNotFound | null = null;
    let lastError: unknown = null;
    for (const base of this.baseUrls()) {
      try {
        const response = await this.requestOnce(base, path);
        const plan = Vertretungsplan.from_xml(new Uint8Array(await response.arrayBuffer()), options.parser ?? new Parser());
        this.preferredBase = base;
        return plan;
      } catch (error) {
        if (error instanceof Unauthorized) throw error;
        if (error instanceof ResourceNotFound) notFound = error;
        else lastError = error;
      }
    }
    throw notFound ?? lastError ?? new VpMobilPyError(`Datei '${path}' konnte auf keinem Server geladen werden.`);
  }
  async fetch(datum: LocalDate = todayLocal(), options: { datei?: string; parser?: Parser } = {}): Promise<Vertretungsplan> {
    return this.get(datum, options);
  }

  async getall(referenzplan: string = Standardpfade.Klassen, nur_zukünftige = false, wochenenden = false): Promise<Vertretungsplan[]> {
    const standard = await this.get(todayLocal(), { datei: referenzplan });
    const anchor = standard.datum ?? todayLocal();
    const result: Vertretungsplan[] = [];
    for (let offset = -7; offset < 15; offset++) {
      const day = addDays(anchor, offset);
      if (standard.freieTage.includes(day) || (!wochenenden && [0, 6].includes(weekday(day))) || (nur_zukünftige && day < todayLocal())) continue;
      try { result.push(await this.get(day)); } catch (error) { if (!(error instanceof VpMobilPyError)) throw error; }
    }
    return result;
  }

  async get_vpinfok(): Promise<[LocalDate | null, string | null, LocalDate[]]> {
    const path = `${this.schulnummer}/mobil/mobdaten/vpinfok.txt`;
    const response = await this.request(path);
    const text = await response.text();
    const section: Record<string, string> = {};
    let active = false;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) { active = trimmed.slice(1, -1).toLowerCase() === 'grunddaten'; continue; }
      if (!active || !trimmed || /^[;#]/.test(trimmed)) continue;
      const match = /^([^=]+)=(.*)$/.exec(trimmed);
      if (match) section[match[1].trim().toLowerCase()] = match[2].trim();
    }
    const dateText = section.datum;
    const time = section.uhrzeit || null;
    const dates = Object.entries(section).filter(([key]) => key.startsWith('plan')).map(([, value]) => {
      const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
      if (!match) throw new RangeError(`Invalid vpinfok date: ${value}`);
      return `${match[1]}-${match[2]}-${match[3]}`;
    });
    return [dateText ? dateFromDotted(dateText) : null, time, dates];
  }

  async fetch_weekly_plans(start_date?: LocalDate): Promise<Map<LocalDate, WeeklyDayPlan>> { return fetch_weekly_plans(this, start_date); }
}

function dateFromDotted(value: string): LocalDate {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) throw new RangeError(`Invalid date: ${value}`);
  return `${match[3]}-${match[2]}-${match[1]}`;
}
