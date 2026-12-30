export interface ParserOptions {
  AUFZÄHLUNGS_TRENNZEICHEN?: string;
  BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN?: boolean;
  KLASSENBEZEICHNER_PATTERN?: string;
  STUNDE_HERVERLEGT_PATTERN?: string;
}

function pythonNamedGroups(pattern: string): string {
  return pattern.replace(/\(\?P<([A-Za-z_]\w*)>/g, '(?<$1>');
}

export class Parser {
  readonly AUFZÄHLUNGS_TRENNZEICHEN: string;
  readonly BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN: boolean;
  readonly KLASSENBEZEICHNER_PATTERN: string;
  readonly STUNDE_HERVERLEGT_PATTERN: string;

  constructor(options: ParserOptions = {}) {
    this.AUFZÄHLUNGS_TRENNZEICHEN = options.AUFZÄHLUNGS_TRENNZEICHEN ?? ' ';
    this.BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN = options.BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN ?? true;
    this.KLASSENBEZEICHNER_PATTERN = pythonNamedGroups(options.KLASSENBEZEICHNER_PATTERN ?? String.raw`(?P<stufe>[1-9][0-9]?)(?P<suffix>[a-z])`);
    this.STUNDE_HERVERLEGT_PATTERN = pythonNamedGroups(options.STUNDE_HERVERLEGT_PATTERN ?? String.raw`verlegt von St\.(?P<periode>\d+);`);
  }

  clone(overrides: ParserOptions = {}): Parser {
    for (const key of Object.keys(overrides)) {
      if (!['AUFZÄHLUNGS_TRENNZEICHEN', 'BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN', 'KLASSENBEZEICHNER_PATTERN', 'STUNDE_HERVERLEGT_PATTERN'].includes(key)) {
        throw new TypeError(`Unbekannte Parser-Parameter: ${key}`);
      }
    }
    return new Parser({ ...this, ...overrides });
  }

  slice_aufzählung(value: string): string[] {
    if (!value) return [];
    const parts = value.split(this.AUFZÄHLUNGS_TRENNZEICHEN).map(part => part.trim()).filter(Boolean);
    if (!this.BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN) return parts;
    const result: string[] = [];
    for (const part of parts) {
      if (!part.includes('-')) { result.push(part); continue; }
      const [start, end] = part.split(/-(.*)/s, 2);
      const pattern = new RegExp(`^(?:${this.KLASSENBEZEICHNER_PATTERN})$`);
      const s = pattern.exec(start.trim());
      const e = pattern.exec((end ?? '').trim());
      if (!s?.groups || !e?.groups) { result.push(part); continue; }
      const { stufe: sGrade, suffix: sSuffix } = s.groups;
      const { stufe: eGrade, suffix: eSuffix } = e.groups;
      if (/^\d+$/.test(sSuffix) && /^\d+$/.test(eSuffix)) {
        if (sGrade === eGrade) for (let i = Number(sSuffix); i <= Number(eSuffix); i++) result.push(`${sGrade}/${i}`);
        else for (let grade = Number(sGrade); grade <= Number(eGrade); grade++) result.push(`${grade}/${sSuffix}`);
      } else if (/^[a-z]$/i.test(sSuffix) && /^[a-z]$/i.test(eSuffix)) {
        const letters = 'abcdefghijklmnopqrstuvwxyz';
        const lettersRange = letters.slice(letters.indexOf(sSuffix.toLowerCase()), letters.indexOf(eSuffix.toLowerCase()) + 1);
        if (sGrade === eGrade) for (const letter of lettersRange) result.push(`${sGrade}${letter}`);
        else for (let grade = Number(sGrade); grade <= Number(eGrade); grade++) for (const letter of lettersRange) result.push(`${grade}${letter}`);
      } else result.push(part);
    }
    return result;
  }
}
