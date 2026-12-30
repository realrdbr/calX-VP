import fs from 'node:fs';
import path from 'node:path';
import { Parser } from './parser';
import { child, children, parseXml, serializeXml, text, xmlNode, type XmlNode } from './xml';

export type LocalDate = string;
export type ClockTime = string;
export type Planart = 'K' | 'L' | 'R';

const EMPTY_FIELDS = new Set(['', '-', '--', '---', '–', '—']);
const naturalSort = (a: string, b: string): number => {
  const left = a.match(/\d+|\D+/g) ?? [];
  const right = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const an = /^\d+$/.test(left[i]), bn = /^\d+$/.test(right[i]);
    const comparison = an && bn ? Number(left[i]) - Number(right[i]) : left[i].toLowerCase().localeCompare(right[i].toLowerCase());
    if (comparison) return comparison;
  }
  return left.length - right.length;
};
const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort(naturalSort);
const sortNumericMap = <T>(map: Map<number, T>): Map<number, T> => new Map([...map].sort(([a], [b]) => a - b));
const parseTime = (value: string): ClockTime | null => {
  if (!value) return null;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RangeError(`Invalid time: ${value}`);
  return value;
};
const parseGermanDate = (value: string): LocalDate => {
  const match = /(\d{1,2})\.\s*(\d{1,2})\s+(\d{4})/.exec(value);
  if (!match) throw new RangeError(`Das Datum '${value}' konnte nicht dekodiert werden.`);
  return validLocalDate(`${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`);
};
const parseShortDate = (value: string): LocalDate => {
  const year = Number(value.slice(0, 2));
  const fullYear = year >= 69 ? 1900 + year : 2000 + year;
  return validLocalDate(`${fullYear}-${value.slice(2, 4)}-${value.slice(4, 6)}`);
};
function validLocalDate(value: LocalDate): LocalDate {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new RangeError(`Invalid date: ${value}`);
  }
  return value;
}
const fmtGermanDate = (value: LocalDate): string => {
  const [year, month, day] = value.split('-');
  return `${day}.${month}.${year}`;
};
const fmtTimestamp = (value: string): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${fmtGermanDate(value.slice(0, 10))}, ${value.slice(11, 16)}`;
};
const timeNode = (tag: string, value: string | null): XmlNode | undefined => value ? xmlNode(tag, value) : undefined;
const valOrNull = (value: string): string | null => value || null;
const parseInteger = (value: string): number => {
  const normalized = value.trim();
  if (!/^[+-]?\d+$/.test(normalized)) throw new RangeError(`Invalid integer: ${value}`);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`Invalid integer: ${value}`);
  return parsed;
};

export class VpMobilPyModell {
  as_dict(hidden: string[] = []): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this)) if (!key.startsWith('_') && !hidden.includes(key)) result[key] = primitive(value);
    for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(this))) {
      if (key.startsWith('_') || hidden.includes(key) || key === 'constructor') continue;
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), key);
      if (descriptor?.get) result[key] = primitive((this as unknown as Record<string, unknown>)[key]);
    }
    return result;
  }

  copy<T extends this>(): T {
    return deepCopy(this, new Map()) as T;
  }
}

function primitive(value: unknown): unknown {
  if (value instanceof VpMobilPyModell) return value.as_dict();
  if (Array.isArray(value)) return value.map(primitive);
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [String(key), primitive(item)]));
  if (value instanceof Set) return [...value].map(primitive);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, primitive(item)]));
  return value;
}
function deepCopy<T>(value: T, seen: Map<object, unknown>): T {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Map) {
    const result = new Map(); seen.set(value, result);
    for (const [key, item] of value) result.set(deepCopy(key, seen), deepCopy(item, seen));
    return result as T;
  }
  if (value instanceof Set) {
    const result = new Set(); seen.set(value, result);
    for (const item of value) result.add(deepCopy(item, seen));
    return result as T;
  }
  const result = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
  seen.set(value, result);
  for (const [key, item] of Object.entries(value)) result[key] = deepCopy(item, seen);
  return result as T;
}

export class Stunde extends VpMobilPyModell {
  constructor(
    public periode: number,
    public beginn: ClockTime | null = null,
    public ende: ClockTime | null = null,
    public fach: string | null = null,
    public fachmeta: string | null = null,
    public fachänderung = false,
    public klassen: string[] = [],
    public klassenänderung = false,
    public lehrer: string[] = [],
    public lehreränderung = false,
    public räume: string[] = [],
    public raumänderung = false,
    public kursnummer: number | null = null,
    public info: string | null = null,
  ) { super(); }

  get ausfall(): boolean {
    return EMPTY_FIELDS.has(String(this.fach ?? '').trim())
      && !this.lehrer.some(value => !EMPTY_FIELDS.has(String(value ?? '').trim()))
      && !this.räume.some(value => !EMPTY_FIELDS.has(String(value ?? '').trim()))
      && Boolean(this.info?.trim());
  }
  get änderung(): boolean { return this.ausfall || this.fachänderung || this.lehreränderung || this.raumänderung || this.klassenänderung; }

  static from_xml(data: XmlNode, planart: Planart = 'K', options: { parser?: Parser; kontext?: string[]; kontextgeändert?: boolean } = {}): Stunde {
    if (!['K', 'L', 'R'].includes(planart)) throw new RangeError(`Invalid plan type: ${planart}`);
    const parser = options.parser ?? new Parser();
    const context = options.kontext ?? [];
    const changed = options.kontextgeändert ?? false;
    const field = (name: string) => child(data, name);
    const enumerate = (name: string, preserveRanges: boolean) => {
      const p = preserveRanges ? parser.clone({ BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN: false }) : parser;
      return p.slice_aufzählung(text(data, name)).sort(naturalSort);
    };
    const noRanges = (name: string) => enumerate(name, true);
    const leAttrs = field('Le')?.attributes ?? {};
    const raAttrs = field('Ra')?.attributes ?? {};
    let klassen: string[], lehrer: string[], räume: string[];
    let klassenänderung: boolean, lehreränderung: boolean, raumänderung: boolean;
    if (planart === 'K') {
      klassen = [...context].sort(naturalSort); lehrer = noRanges('Le'); räume = noRanges('Ra');
      klassenänderung = changed; lehreränderung = 'LeAe' in leAttrs; raumänderung = 'RaAe' in raAttrs;
    } else if (planart === 'L') {
      klassen = enumerate('Le', false); lehrer = [...context].sort(naturalSort); räume = noRanges('Ra');
      klassenänderung = 'LeAe' in leAttrs; lehreränderung = changed; raumänderung = 'RaAe' in raAttrs;
    } else {
      klassen = enumerate('Le', false); lehrer = noRanges('Le'); räume = [...context].sort(naturalSort);
      klassenänderung = 'RaAe' in raAttrs; lehreränderung = 'LeAe' in leAttrs; raumänderung = changed;
    }
    const number = text(data, 'Nr').replace(/\+$/, '');
    return new Stunde(
      parseInteger(text(data, 'St')),
      parseTime(text(data, 'Beginn')),
      parseTime(text(data, 'Ende')),
      text(data, 'Fa') === '---' ? null : valOrNull(text(data, 'Fa')),
      valOrNull(text(data, 'Ku2')),
      'FaAe' in (field('Fa')?.attributes ?? {}),
      klassen, klassenänderung, lehrer, lehreränderung, räume, raumänderung,
      number ? parseInteger(number) : null, valOrNull(text(data, 'If')),
    );
  }

  to_xml(planart: Planart, parser = new Parser()): XmlNode {
    return xmlNode('Std', undefined, {}, [
      xmlNode('St', this.periode), timeNode('Beginn', this.beginn), timeNode('Ende', this.ende),
      xmlNode('Fa', this.ausfall ? '---' : this.fach ?? ''),
      this.fachmeta ? xmlNode('Ku2', this.fachmeta) : undefined,
      xmlNode('Le', (planart === 'L' ? this.klassen : this.lehrer).join(parser.AUFZÄHLUNGS_TRENNZEICHEN),
        (planart === 'L' ? this.klassenänderung : this.lehreränderung) ? { LeAe: 'LeGeaendert' } : {}),
      xmlNode('Ra', (planart === 'R' ? this.klassen : this.räume).join(parser.AUFZÄHLUNGS_TRENNZEICHEN),
        (planart === 'R' ? this.klassenänderung : this.raumänderung) ? { RaAe: 'RaGeaendert' } : {}),
      this.kursnummer === null ? undefined : xmlNode('Nr', this.kursnummer),
      this.info ? xmlNode('If', this.info) : undefined,
    ]);
  }
}

export class Kurs extends VpMobilPyModell {
  constructor(public kursnummer: number | null, public kürzel: string | null = null, public fach: string | null = null, public lehrer: string | null = null, public klassen: string[] = []) { super(); }
  static from_xml(data: XmlNode, klassen: string[]): Kurs {
    const number = text(data, 'UeNr');
    const attrs = child(data, 'UeNr')?.attributes ?? {};
    return new Kurs(number ? parseInteger(number) : null, attrs.UeGr || attrs.UeFa || null, attrs.UeFa || null, attrs.UeLe || null, [...klassen]);
  }
  to_xml(): XmlNode {
    const attributes: Record<string, string> = {};
    if (this.lehrer) attributes.UeLe = this.lehrer;
    if (this.kürzel) attributes.UeGr = this.kürzel;
    if (this.fach) attributes.UeFa = this.fach;
    return xmlNode('Ue', undefined, {}, [xmlNode('UeNr', this.kursnummer, attributes)]);
  }
}

export class Aufsicht extends VpMobilPyModell {
  constructor(public lehrer: string[] = [], public vorStunde: number | null = null, public beginn: ClockTime | null = null, public zeitinfo: string | null = null, public ortinfo: string | null = null) { super(); }
  static from_xml(data: XmlNode, lehrer: string[]): Aufsicht {
    return new Aufsicht([...lehrer], text(data, 'AuVorStunde') ? parseInteger(text(data, 'AuVorStunde')) : null,
      parseTime(text(data, 'AuUhrzeit')), valOrNull(text(data, 'AuZeit')), valOrNull(text(data, 'AuOrt')));
  }
  to_xml(): XmlNode {
    return xmlNode('Aufsicht', undefined, {}, [
      this.vorStunde ? xmlNode('AuVorStunde', this.vorStunde) : undefined, this.beginn ? xmlNode('AuUhrzeit', 'HH:MM') : undefined,
      this.zeitinfo ? xmlNode('AuZeit', this.zeitinfo) : undefined, this.ortinfo ? xmlNode('AuOrt', this.ortinfo) : undefined,
    ]);
  }
}

export class Klausur extends VpMobilPyModell {
  constructor(public kurse: string[] = [], public lehrer: string | null = null, public periode: number | null = null,
    public beginn: ClockTime | null = null, public dauer: number | null = null, public info: string | null = null) { super(); }
  static from_xml(data: XmlNode, parser = new Parser()): Klausur {
    const duration = text(data, 'KlDauer');
    return new Klausur(parser.slice_aufzählung(text(data, 'KlKurs')) || [], valOrNull(text(data, 'KlKursleiter')),
      text(data, 'KlStunde') ? parseInteger(text(data, 'KlStunde')) : null, parseTime(text(data, 'KlBeginn')),
      duration ? parseInteger(duration) : null, valOrNull(text(data, 'KlKinfo')));
  }
  to_xml(parser = new Parser()): XmlNode {
    return xmlNode('Klausur', undefined, {}, [
      this.kurse.length ? xmlNode('KlKurs', this.kurse.join(parser.AUFZÄHLUNGS_TRENNZEICHEN)) : undefined,
      this.lehrer ? xmlNode('KlKursleiter', this.lehrer) : undefined,
      this.periode === null ? undefined : xmlNode('KlStunde', this.periode), this.beginn ? xmlNode('KlBeginn', 'HH:MM') : undefined,
      this.dauer ? xmlNode('KlDauer', this.dauer) : undefined, this.info ? xmlNode('Klinfo', this.info) : undefined,
    ]);
  }
}

export class Klasse extends VpMobilPyModell {
  stunden: Map<number, Stunde[]> = new Map();
  kurse: Map<number, Kurs> = new Map();
  klausuren: Klausur[] = [];
  constructor(public kürzel: string) { super(); }
  to_xml(parser = new Parser()): XmlNode {
    return xmlNode('Kl', undefined, {}, [xmlNode('Kurz', this.kürzel),
      xmlNode('Pl', undefined, {}, [...this.stunden.values()].flat().map(item => item.to_xml('K', parser))),
      xmlNode('Unterricht', undefined, {}, [...this.kurse.values()].map(item => item.to_xml())),
      xmlNode('Klausuren', undefined, {}, this.klausuren.map(item => item.to_xml(parser)))]);
  }
}

export class Lehrer extends VpMobilPyModell {
  stunden: Map<number, Stunde[]> = new Map();
  kurse: Map<number, Kurs> = new Map();
  aufsichten: Aufsicht[] = [];
  constructor(public kürzel: string) { super(); }
  to_xml(parser = new Parser()): XmlNode {
    return xmlNode('Kl', undefined, {}, [xmlNode('Kurz', this.kürzel),
      xmlNode('Pl', undefined, {}, [...this.stunden.values()].flat().map(item => item.to_xml('L', parser))),
      xmlNode('Unterricht', undefined, {}, [...this.kurse.values()].map(item => item.to_xml())),
      xmlNode('Aufsichten', undefined, {}, this.aufsichten.map(item => item.to_xml()))]);
  }
}

export class Raum extends VpMobilPyModell {
  stunden: Map<number, Stunde[]> = new Map();
  constructor(public kürzel: string) { super(); }
  to_xml(parser = new Parser()): XmlNode {
    return xmlNode('Kl', undefined, {}, [xmlNode('Kurz', this.kürzel),
      xmlNode('Pl', undefined, {}, [...this.stunden.values()].flat().map(item => item.to_xml('R', parser)))]);
  }
}

export interface VertretungsplanInput {
  datum?: LocalDate | null;
  dateiname?: string | null;
  zeitstempel?: string | null;
  freieTage?: LocalDate[];
  zusatzinfo?: string | null;
  zeitplan?: Map<number, [ClockTime | null, ClockTime | null]>;
  kurse?: Kurs[];
  stunden?: Stunde[];
  aufsichten?: Aufsicht[];
  klausuren?: Klausur[];
  planart?: Planart | null;
}

export class Vertretungsplan extends VpMobilPyModell {
  datum: LocalDate | null;
  dateiname: string | null;
  zeitstempel: string | null;
  freieTage: LocalDate[];
  zusatzinfo: string | null;
  zeitplan: Map<number, [ClockTime | null, ClockTime | null]>;
  kurse: Kurs[];
  stunden: Stunde[];
  aufsichten: Aufsicht[];
  klausuren: Klausur[];
  _planart: Planart | null;
  constructor(input: VertretungsplanInput = {}) {
    super();
    this.datum = input.datum ?? null; this.dateiname = input.dateiname ?? null; this.zeitstempel = input.zeitstempel ?? null;
    this.freieTage = input.freieTage ?? []; this.zusatzinfo = input.zusatzinfo ?? null; this.zeitplan = input.zeitplan ?? new Map();
    this.kurse = input.kurse ?? []; this.stunden = input.stunden ?? []; this.aufsichten = input.aufsichten ?? [];
    this.klausuren = input.klausuren ?? []; this._planart = input.planart ?? 'K';
  }

  get klassen(): Map<string, Klasse> {
    const result = new Map<string, Klasse>();
    for (const lesson of this.stunden) for (const name of lesson.klassen) {
      const item = result.get(name) ?? new Klasse(name); result.set(name, item);
      item.stunden.set(lesson.periode, [...(item.stunden.get(lesson.periode) ?? []), lesson].sort((a, b) => a.periode - b.periode));
    }
    for (const course of this.kurse) for (const name of course.klassen) {
      const item = result.get(name) ?? new Klasse(name); result.set(name, item);
      if (course.kursnummer !== null) item.kurse.set(course.kursnummer, course);
    }
    for (const exam of this.klausuren) {
      const names = new Set<string>();
      for (const courseRef of exam.kurse) for (const course of this.kurse) {
        if (course.kürzel === courseRef || String(course.kursnummer) === courseRef) course.klassen.forEach(name => names.add(name));
      }
      for (const name of names) { const item = result.get(name) ?? new Klasse(name); result.set(name, item); item.klausuren.push(exam); }
    }
    for (const item of result.values()) {
      item.stunden = sortNumericMap(item.stunden);
      item.kurse = sortNumericMap(item.kurse);
    }
    return new Map([...result].filter(([key]) => Boolean(key)).sort(([a], [b]) => naturalSort(a, b)));
  }

  get lehrer(): Map<string, Lehrer> {
    const result = new Map<string, Lehrer>();
    const ensure = (name: string) => { if (!result.has(name)) result.set(name, new Lehrer(name)); return result.get(name)!; };
    for (const lesson of this.stunden) {
      let teachers = lesson.lehrer.filter(value => value && !['-', '--', '---'].includes(value.trim()));
      if (lesson.ausfall && !teachers.length && lesson.kursnummer !== null) {
        teachers = [...new Set(this.kurse.filter(course => course.kursnummer === lesson.kursnummer
          && course.klassen.some(name => lesson.klassen.includes(name)) && course.lehrer).map(course => course.lehrer!) )];
      }
      for (const name of teachers) { const item = ensure(name); item.stunden.set(lesson.periode, [...(item.stunden.get(lesson.periode) ?? []), lesson]); }
    }
    for (const course of this.kurse) {
      const name = course.lehrer ?? '';
      if (course.kursnummer !== null) ensure(name).kurse.set(course.kursnummer, course);
    }
    for (const supervision of this.aufsichten) for (const name of supervision.lehrer) ensure(name).aufsichten.push(supervision);
    for (const item of result.values()) {
      item.stunden = sortNumericMap(item.stunden);
      item.kurse = sortNumericMap(item.kurse);
    }
    return new Map([...result].filter(([key]) => Boolean(key)).sort(([a], [b]) => naturalSort(a, b)));
  }

  get räume(): Map<string, Raum> {
    const result = new Map<string, Raum>();
    for (const lesson of this.stunden) for (const name of lesson.räume) {
      const item = result.get(name) ?? new Raum(name); result.set(name, item);
      item.stunden.set(lesson.periode, [...(item.stunden.get(lesson.periode) ?? []), lesson]);
    }
    for (const item of result.values()) item.stunden = sortNumericMap(item.stunden);
    return new Map([...result].filter(([key]) => Boolean(key)).sort(([a], [b]) => naturalSort(a, b)));
  }

  get abwesendeLehrer(): string[] {
    const absent = new Set<string>();
    for (const [name, teacher] of this.lehrer) {
      absent.add(name);
      for (const lessons of teacher.stunden.values()) if (lessons.some(item => !item.ausfall)) absent.delete(name);
    }
    return [...absent].sort(naturalSort);
  }

  as_dict(hidden: string[] = []): Record<string, unknown> {
    const result: Record<string, unknown> = {
      datum: this.datum ? fmtGermanDate(this.datum) : null,
      dateiname: this.dateiname,
      zeitstempel: this.zeitstempel ? fmtTimestamp(this.zeitstempel) : null,
      freieTage: this.freieTage.map(fmtGermanDate),
      zusatzinfo: this.zusatzinfo,
      zeitplan: Object.fromEntries([...this.zeitplan].map(([period, times]) => [String(period), times])),
      klassen: Object.fromEntries([...this.klassen].map(([key, item]) => [key, item.as_dict()])),
      lehrer: Object.fromEntries([...this.lehrer].map(([key, item]) => [key, item.as_dict()])),
      räume: Object.fromEntries([...this.räume].map(([key, item]) => [key, item.as_dict()])),
      abwesendeLehrer: this.abwesendeLehrer,
    };
    for (const key of hidden) delete result[key];
    return result;
  }

  freieRäume(beginn = '00:00', ende = '23:59', räume_context: string[] = []): string[] {
    const free = new Set(räume_context);
    for (const [name, room] of this.räume) {
      free.add(name);
      for (const lessons of room.stunden.values()) for (const lesson of lessons) {
        if (!lesson.beginn || !lesson.ende || lesson.ausfall || lesson.ende <= beginn || ende <= lesson.beginn) continue;
        free.delete(name);
      }
    }
    return [...free].sort(naturalSort);
  }

  get(key: string): Klasse | Lehrer | Raum | undefined { return this.klassen.get(key) ?? this.lehrer.get(key) ?? this.räume.get(key); }

  static from_xml(data: XmlNode | string | Uint8Array, parser = new Parser()): Vertretungsplan {
    const root = typeof data === 'string' || data instanceof Uint8Array ? parseXml(data) : data;
    const planart = text(root, 'Kopf/planart') as Planart | '';
    const datumText = text(root, 'Kopf/DatumPlan');
    const months: Record<string, string> = { Januar: '01', Februar: '02', März: '03', April: '04', Mai: '05', Juni: '06', Juli: '07', August: '08', September: '09', Oktober: '10', November: '11', Dezember: '12' };
    let datum: LocalDate | null = null;
    if (datumText) {
      let normalized = datumText;
      for (const [name, number] of Object.entries(months)) normalized = normalized.replace(name, number);
      datum = parseGermanDate(normalized);
    }
    const stamp = text(root, 'Kopf/zeitstempel');
    const timestamp = stamp ? `${stamp.slice(6, 10)}-${stamp.slice(3, 5)}-${stamp.slice(0, 2)}T${stamp.slice(12, 17)}:00` : null;
    const freeDays = children(root, 'FreieTage').filter(node => node.name === 'ft' && node.text).map(node => parseShortDate(node.text));
    const extra = child(root, 'ZusatzInfo');
    const info = extra ? extra.children.filter(node => node.name === 'ZiZeile' && node.text).map(node => node.text).join('\n') : null;
    const courses: Kurs[] = [], exams: Klausur[] = [], supervisions: Aufsicht[] = [], lessons: Stunde[] = [];
    const timetable = new Map<number, [ClockTime | null, ClockTime | null]>();
    for (const classNode of children(root, 'Klassen').filter(node => node.name === 'Kl')) {
      const className = text(classNode, 'Kurz');
      for (const node of children(classNode, 'Klausuren').filter(item => item.name === 'Klausur')) exams.push(Klausur.from_xml(node, parser));
      for (const node of children(classNode, 'Aufsichten').filter(item => item.name === 'Aufsicht')) {
        const supervision = Aufsicht.from_xml(node, [className]);
        const known = supervisions.find(item => item.beginn === supervision.beginn && item.ortinfo === supervision.ortinfo);
        if (known) known.lehrer = sortedUnique([...known.lehrer, ...supervision.lehrer]);
        else supervisions.push(supervision);
      }
      for (const node of (child(classNode, 'Pl')?.children ?? []).filter(item => item.name === 'Std')) {
        const lesson = Stunde.from_xml(node, planart as Planart, { parser, kontext: [className] });
        const known = lessons.find(item => item.periode === lesson.periode && item.kursnummer === lesson.kursnummer && item.fach === lesson.fach
          && item.info === lesson.info && item.fachänderung === lesson.fachänderung && item.lehreränderung === lesson.lehreränderung
          && item.raumänderung === lesson.raumänderung && item.klassenänderung === lesson.klassenänderung
          && ((item.klassen.length && JSON.stringify(item.klassen) === JSON.stringify(lesson.klassen) && JSON.stringify(item.lehrer) === JSON.stringify(lesson.lehrer) && JSON.stringify(item.räume) === JSON.stringify(lesson.räume))
            || (item.lehrer.length && JSON.stringify(item.lehrer) === JSON.stringify(lesson.lehrer) && item.räume.length && JSON.stringify(item.räume) === JSON.stringify(lesson.räume))));
        if (known) {
          known.klassen = sortedUnique([...known.klassen, ...lesson.klassen]);
          known.lehrer = sortedUnique([...known.lehrer, ...lesson.lehrer]);
          known.räume = sortedUnique([...known.räume, ...lesson.räume]);
        } else lessons.push(lesson);
        const previous = timetable.get(lesson.periode);
        if (previous) timetable.set(lesson.periode, [previous[0] ?? lesson.beginn, previous[1] ?? lesson.ende]);
        else timetable.set(lesson.periode, [lesson.beginn, lesson.ende]);
      }
      for (const node of children(classNode, 'KlStunden').filter(item => item.name === 'KlSt')) {
        if (!node.text || timetable.has(Number(node.text)) || !node.attributes.ZeitVon || !node.attributes.ZeitBis) continue;
        timetable.set(Number(node.text), [parseTime(node.attributes.ZeitVon), parseTime(node.attributes.ZeitBis)]);
      }
      for (const node of children(classNode, 'Unterricht').filter(item => item.name === 'Ue')) {
        const course = Kurs.from_xml(node, [className]);
        const known = courses.find(item => item.kursnummer === course.kursnummer);
        if (known) known.klassen = sortedUnique([...known.klassen, ...course.klassen]);
        else courses.push(course);
      }
    }
    courses.sort((a, b) => a.kursnummer === null ? 1 : b.kursnummer === null ? -1 : a.kursnummer - b.kursnummer);
    return new Vertretungsplan({ datum, dateiname: valOrNull(text(root, 'Kopf/datei')), zeitstempel: timestamp,
      freieTage: freeDays, zusatzinfo: info, zeitplan: timetable, kurse: courses, stunden: lessons,
      aufsichten: supervisions, klausuren: exams, planart: planart || 'K' });
  }

  to_xml(planart: Planart, parser = new Parser()): XmlNode {
    const weekday = this.datum ? new Date(`${this.datum}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long' }) : '';
    const month = this.datum ? new Date(`${this.datum}T12:00:00`).toLocaleDateString('de-DE', { month: 'long' }) : '';
    const [year, m, d] = (this.datum ?? '').split('-');
    const head = xmlNode('Kopf', undefined, {}, [
      xmlNode('planart', planart), this.datum ? xmlNode('DatumPlan', `${weekday}, ${d}. ${month} ${year}`) : undefined,
      this.zeitstempel ? xmlNode('zeitstempel', `${fmtGermanDate(this.zeitstempel.slice(0, 10))}, ${this.zeitstempel.slice(11, 16)}`) : undefined,
      this.dateiname ? xmlNode('datei', this.dateiname) : undefined,
    ]);
    const classes = planart === 'K' ? [...this.klassen.values()] : planart === 'L' ? [...this.lehrer.values()] : [...this.räume.values()];
    return xmlNode('VpMobil', undefined, { generator: `vpmobil==${process.env.VPMOBIL_VERSION ?? 'typescript'}` }, [
      head, xmlNode('FreieTage', undefined, {}, this.freieTage.map(day => xmlNode('ft', `${day.slice(2, 4)}${day.slice(5, 7)}${day.slice(8, 10)}`))),
      xmlNode('Klassen', undefined, {}, classes.map(item => item.to_xml(parser))),
      this.zusatzinfo ? xmlNode('ZusatzInfo', undefined, {}, this.zusatzinfo.split('\n').map(line => xmlNode('ZiZeile', line.trim()))) : undefined,
    ]);
  }

  to_xml_string(planart: Planart, parser = new Parser()): string { return `<?xml version="1.0" ?>\n${serializeXml(this.to_xml(planart, parser))}\n`; }

  static fromfile(filePath: string, parser = new Parser()): Vertretungsplan {
    return Vertretungsplan.from_xml(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''), parser);
  }

  save_xml(filePath: string, planart: Planart, options: { parser?: Parser; overwrite?: boolean } = {}): void {
    const target = path.resolve(filePath);
    if (options.overwrite === false && fs.existsSync(target)) throw new Error(`Datei '${target}' existiert bereits`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, this.to_xml_string(planart, options.parser));
  }

  saveasfile(filePath: string, options: { overwrite?: boolean; hidden?: string[] } = {}): void {
    const target = path.resolve(filePath);
    const extension = path.extname(target).toLowerCase();
    if (options.overwrite === false && fs.existsSync(target)) throw new Error(`Datei '${target}' existiert bereits.`);
    if (extension === '.toml') throw new RangeError('TOML-Serialisierung ist im TypeScript-Port nicht verfügbar.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(this.as_dict(options.hidden), null, 4));
  }
}

export { naturalSort };
