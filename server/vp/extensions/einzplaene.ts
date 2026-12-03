export type StudentName = [vorname: string, nachname: string];
export interface ExtractedPdfPage {
  text: string | null;
  extractTables?: (settings?: Record<string, unknown>) => Array<Array<Array<string | null>>>;
}
export type PdfPageReader = (path: string) => Promise<ExtractedPdfPage[]> | ExtractedPdfPage[];

const NAME_RE = /^Plan für .*?:\s*(.*?)\s+Tutor(?:in)?\s*:/i;
const PLAN_RE = /^Plan für .*?:\s*(.*?)\s+Tutor(?:in)?\s*:\s*(.*?)\s*$/i;

function studentFromLine(line: string): StudentName {
  const match = NAME_RE.exec(line.trim());
  if (!match) throw new RangeError('Konnte den Schülernamen aus der Plan-Zeile nicht lesen. Das PDF scheint anders formatiert zu sein.');
  const name = match[1].trim();
  const separator = name.indexOf(', ');
  if (separator < 0) throw new RangeError(`Unerwartetes Namensformat: '${name}'. Erwartet wird 'Nachname, Vorname'.`);
  return [name.slice(separator + 2), name.slice(0, separator)];
}

function parsePlanLine(line: string): [StudentName, string] {
  const match = PLAN_RE.exec(line.trim());
  if (!match) throw new RangeError(`Konnte die Plan-Zeile nicht lesen: '${line.trim()}'`);
  const name = match[1].trim(), separator = name.indexOf(', ');
  if (separator < 0) throw new RangeError(`Unerwartetes Namensformat: '${name}'`);
  return [[name.slice(separator + 2), name.slice(0, separator)], match[2].trim()];
}

export function kurse_from_pages(pages: ExtractedPdfPage[]): Record<string, StudentName[]> {
  if (!pages.length) return {};
  if (!(pages[0].text ?? '').startsWith('Schulname')) throw new RangeError('Das PDF ist auf unbekannte Weise formatiert.');
  const result = new Map<string, Set<string>>();
  const namesByKey = new Map<string, StudentName>();
  const settings = { vertical_strategy: 'lines', horizontal_strategy: 'lines', snap_tolerance: 3, join_tolerance: 3,
    intersection_tolerance: 3, edge_min_length: 3, min_words_vertical: 1, min_words_horizontal: 1, text_tolerance: 2 };
  for (const page of pages) {
    const lines = (page.text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const students = lines.filter(line => line.startsWith('Plan für ')).map(studentFromLine);
    if (!students.length) continue;
    const tableReader = page.extractTables;
    if (!tableReader) throw new Error('PDF page table extraction is not available.');
    let tables = tableReader(settings);
    if (tables.length !== students.length) {
      const fallback = tableReader();
      if (fallback.length === students.length) tables = fallback;
    }
    if (tables.length !== students.length) throw new RangeError(`Auf einer Seite wurden ${students.length} Schülerblöcke, aber ${tables.length} Tabellen erkannt. Die Zuordnung ist damit nicht eindeutig.`);
    students.forEach((student, studentIndex) => {
      const table = tables[studentIndex];
      if (!table || table.length < 2) return;
      const studentKey = `${student[0]}\u0000${student[1]}`;
      namesByKey.set(studentKey, student);
      for (const row of table.slice(1)) for (const cell of row.slice(1)) {
        const content = cell?.trim();
        if (!content) continue;
        const course = content.split(/\s+/, 1)[0];
        if (!result.has(course)) result.set(course, new Set());
        result.get(course)!.add(studentKey);
      }
    });
  }
  return Object.fromEntries([...result].sort(([a], [b]) => a.localeCompare(b)).map(([course, students]) =>
    [course, [...students].map(key => namesByKey.get(key)!).sort(compareNames)]));
}

export function tutoren_from_pages(pages: ExtractedPdfPage[]): Record<string, StudentName[]> {
  if (!pages.length) return {};
  if (!(pages[0].text ?? '').startsWith('Schulname')) throw new RangeError('Das PDF ist auf unbekannte Weise formatiert.');
  const result = new Map<string, Map<string, StudentName>>();
  for (const page of pages) for (const rawLine of (page.text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('Plan für ')) continue;
    const [student, tutor] = parsePlanLine(line);
    const key = `${student[0]}\u0000${student[1]}`;
    if (!result.has(tutor)) result.set(tutor, new Map());
    result.get(tutor)!.set(key, student);
  }
  return Object.fromEntries([...result].sort(([a], [b]) => a.localeCompare(b)).map(([tutor, students]) =>
    [tutor, [...students.values()].sort(compareNames)]));
}

export async function kurse(filePath: string, readPages: PdfPageReader): Promise<Record<string, StudentName[]>> {
  check_dependency(readPages);
  return kurse_from_pages(await readPages(filePath));
}
export async function tutoren(filePath: string, readPages: PdfPageReader): Promise<Record<string, StudentName[]>> {
  check_dependency(readPages);
  return tutoren_from_pages(await readPages(filePath));
}
export function check_dependency(reader?: PdfPageReader): void {
  if (typeof reader !== 'function') throw new Error('PDF-Funktionen benötigen einen PDF-Text- und Tabellenextraktor.');
}

function compareNames(a: StudentName, b: StudentName): number { return a[0].localeCompare(b[0]); }
