import { createHash, randomBytes } from "node:crypto";
import { request, emit, errorFields, statusError } from "./diagnostics";
import { DEFAULT_BLOCKS, formatDate, localDateKey, parseDate, parseTime, type Block } from "./notifications";
import { openNtfyCacheCleaner, type NtfyCacheCleaner } from "./ntfyCache";
import { resolveNtfyPublisherAuth } from "./service";
import { getNotificationRecipients as getRecipients } from "./types";
import type {
  CalendarEvent, Lesson, NotificationRecipient, NotificationStore, NotifySettings, Plan, PlanClass, User, NtfyFetch,
} from "./types";

export const DEFAULT_LESSON_NOTIFICATION_TIMES = ["07:00", "09:10", "11:00", "13:15"] as const;
export const MAX_CALENDAR_NOTIFICATION_DAYS_BEFORE = 30;
export const NOTIFICATION_RETENTION_MS = 12 * 60 * 60 * 1000;
export const CLIENT_NOTIFICATION_RETENTION_MS = NOTIFICATION_RETENTION_MS;

function hasValue(value: unknown): boolean {
  return String(value ?? "").trim() !== "" && !["-", "--", "---", "–", "—"].includes(String(value ?? "").trim());
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function subjectKey(subject?: string | null): string | null {
  if (!subject) return null;
  const normalized = normalizeText(subject);
  return normalized ? `subject:${normalized}` : null;
}

export interface SubjectOption { key: string; label: string }

function subjectSortKey(key: string, label: string): [number, string, string, string, string] {
  const raw = key.startsWith("subject:") ? key.slice("subject:".length) : label;
  const isUpper = /[A-Z]/i.test(raw) && raw === raw.toLocaleUpperCase();
  return [isUpper ? 0 : 1, raw.toLocaleLowerCase(), raw, label.toLocaleLowerCase(), label];
}

function compareTuple(a: ReturnType<typeof subjectSortKey>, b: ReturnType<typeof subjectSortKey>): number {
  for (let i = 0; i < a.length; i++) {
    const av = a[i], bv = b[i];
    if (av === bv) continue;
    if (typeof av === "number" && typeof bv === "number") return av - bv;
    return String(av).localeCompare(String(bv));
  }
  return 0;
}

export function subjectDisplayLabel(subject?: string | null, teacher?: string | null): string | null {
  if (!subject) return null;
  const name = normalizeText(subject);
  const teacherName = normalizeText(teacher ?? "");
  return `${name}${teacherName ? ` (${teacherName})` : ""}`;
}

function courseFor(classItem: PlanClass, lesson: Lesson): PlanClass["kurse"] extends Record<string | number, infer C> ? C | undefined : never {
  const courses = classItem.kurse ?? {};
  const courseNumber = lesson.kursnummer;
  return (courseNumber === null || courseNumber === undefined ? undefined : courses[String(courseNumber)]) as
    PlanClass["kurse"] extends Record<string | number, infer C> ? C | undefined : never;
}

export function lessonSubject(classItem: PlanClass, lesson: Lesson): string | null {
  if (hasValue(lesson.fach)) return String(lesson.fach);
  if (hasValue(lesson.fachmeta)) return String(lesson.fachmeta);
  const course = courseFor(classItem, lesson);
  if (hasValue(course?.kürzel)) return String(course?.kürzel);
  return hasValue(course?.fach) ? String(course?.fach) : null;
}

export function lessonTeacher(classItem: PlanClass, lesson: Lesson): string | null {
  const teachers = (lesson.lehrer ?? []).filter(hasValue);
  if (teachers.length) return teachers.join(", ");
  const course = courseFor(classItem, lesson);
  return course?.lehrer ?? null;
}

export function lessonDisplayLabel(classItem: PlanClass, lesson: Lesson): string {
  return subjectDisplayLabel(lessonSubject(classItem, lesson), lessonTeacher(classItem, lesson)) ?? "Unbekannt";
}

export function subjectOptions(plan: Plan, className: string): SubjectOption[] {
  const classItem = plan.klassen?.[className];
  if (!classItem) return [];
  const labels = new Map<string, string>();
  for (const course of Object.values(classItem.kurse ?? {})) {
    const subject = course.kürzel || course.fach;
    const key = subjectKey(subject);
    if (key) labels.set(key, labels.get(key) ?? subjectDisplayLabel(subject, course.lehrer) ?? String(subject));
  }
  for (const lessons of Object.values(classItem.stunden ?? {})) {
    for (const lesson of lessons) {
      const subject = lessonSubject(classItem, lesson);
      const key = subjectKey(subject);
      if (key) labels.set(key, labels.get(key) ?? lessonDisplayLabel(classItem, lesson));
    }
  }
  return [...labels].sort(([ak, al], [bk, bl]) => compareTuple(subjectSortKey(ak, al), subjectSortKey(bk, bl)))
    .map(([key, label]) => ({ key, label }));
}

export function subjectOptionsFromPlans(plans: Iterable<Plan | null | undefined>, className: string): SubjectOption[] {
  const labels = new Map<string, string>();
  for (const plan of plans) for (const option of plan ? subjectOptions(plan, className) : []) {
    if (!labels.has(option.key)) labels.set(option.key, option.label);
  }
  return [...labels].sort(([ak, al], [bk, bl]) => compareTuple(subjectSortKey(ak, al), subjectSortKey(bk, bl)))
    .map(([key, label]) => ({ key, label }));
}

export function matchingLessons(classItem: PlanClass, lessons: Iterable<Lesson>, selected: Set<string>): Lesson[] {
  return [...lessons].filter(lesson => {
    const key = subjectKey(lessonSubject(classItem, lesson));
    return key !== null && selected.has(key);
  });
}

function classSortParts(name: string): Array<number | string> {
  return name.split(/(\d+)/).filter(Boolean).map(part => /^\d+$/.test(part) ? Number(part) : part.toLocaleLowerCase());
}

function compareClassName(a: string, b: string): number {
  const left = classSortParts(a), right = classSortParts(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    if (typeof left[i] === "number" && typeof right[i] === "number") return (left[i] as number) - (right[i] as number);
    return String(left[i]).localeCompare(String(right[i]));
  }
  return left.length - right.length;
}

export function availableClassNamesFromPlans(plans: Iterable<Plan | null | undefined>): string[] {
  const names = new Set<string>();
  for (const plan of plans) for (const name of Object.keys(plan?.klassen ?? {})) names.add(name);
  return [...names].sort(compareClassName);
}

export function availableTeacherNamesFromPlans(plans: Iterable<Plan | null | undefined>): string[] {
  const teachers = new Set<string>();
  const add = (value: string | null | undefined) => { if (hasValue(value)) teachers.add(normalizeText(value!)); };
  for (const plan of plans) {
    if (!plan) continue;
    for (const name of Object.keys(plan.lehrer ?? {})) add(name);
    for (const classItem of Object.values(plan.klassen ?? {})) {
      for (const lessons of Object.values(classItem.stunden ?? {})) {
        for (const lesson of lessons) for (const name of lesson.lehrer ?? []) add(name);
      }
      for (const course of Object.values(classItem.kurse ?? {})) add(course.lehrer);
    }
  }
  return [...teachers].sort((a, b) => a.toLocaleLowerCase().localeCompare(b.toLocaleLowerCase()) || a.localeCompare(b));
}

export interface SubscriptionNotifierOptions {
  fetcher?: NtfyFetch;
  timeout?: number;
  publisherAuth?: [string, string];
  now?: () => Date;
  monotonic?: () => number;
  blocks?: readonly Block[];
  cacheFile?: string | null;
  removeServerMessage?: (topic: string, sequenceId: string) => number | Promise<number>;
}

function basicAuth(auth: [string, string]): string {
  return `Basic ${Buffer.from(`${auth[0]}:${auth[1]}`).toString("base64")}`;
}

function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function timeMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new RangeError(`Invalid time: ${value}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function dateTime(date: Date, time: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0);
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function formatTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function eventDate(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day);
}

function quote(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export class SubscriptionNotifier {
  readonly ntfyUrl: string;
  readonly timeout: number;
  readonly blocks: readonly Block[];
  readonly deliveryErrors: string[] = [];
  private readonly fetcher: NtfyFetch;
  private readonly publisherAuth: [string, string];
  private readonly now: () => Date;
  private readonly monotonic: () => number;
  private readonly cacheFile?: string | null;
  private readonly removeServerMessage?: (topic: string, sequenceId: string) => number | Promise<number>;
  private readonly knownPlanSignatures = new Map<string, Map<string, string>>();

  constructor(readonly store: NotificationStore, ntfyUrl: string, options: SubscriptionNotifierOptions = {}) {
    this.ntfyUrl = ntfyUrl.replace(/\/+$/, "");
    this.timeout = options.timeout ?? 10;
    this.blocks = options.blocks ?? DEFAULT_BLOCKS;
    this.fetcher = options.fetcher ?? fetch as NtfyFetch;
    this.publisherAuth = options.publisherAuth ?? resolveNtfyPublisherAuth();
    this.now = options.now ?? (() => new Date());
    this.monotonic = options.monotonic ?? (() => performance.now());
    this.cacheFile = options.cacheFile;
    this.removeServerMessage = options.removeServerMessage;
  }

  private planSignature(classItem: PlanClass): string {
    const rows = Object.entries(classItem.stunden ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map(([period, lessons]) => [
      Number(period),
      lessons.map(lesson => [
        lesson.fach ?? null, lesson.räume ?? [], lesson.periode ?? null, lesson.änderung ?? false,
        lesson.ausfall ?? false, lesson.kursnummer ?? null, lesson.info ?? null, lesson.lehrer ?? [],
      ]),
    ]);
    return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }

  private lessonText(classItem: PlanClass, lessons: Lesson[]): string {
    if (!lessons.length) return "Freistunde";
    const changed = lessons.some(lesson => lesson.änderung);
    const parts = lessons.map(lesson => {
      if (lesson.ausfall) {
        const subject = lessonSubject(classItem, lesson);
        return `${subject ? `${subject}: ` : ""}Entfall${lesson.info ? ` (${lesson.info})` : ""}`;
      }
      return `${lessonSubject(classItem, lesson) || "Unterricht"} in ${lesson.räume?.join(", ") || "Raum unbekannt"}`;
    });
    const unique = [...new Set(parts)].join("; ");
    return changed ? `${unique} [Änderung]` : unique;
  }

  private blockLessons(classItem: PlanClass, block: Block): Lesson[] {
    return [...(classItem.stunden?.[block.period] ?? []), ...(classItem.stunden?.[block.period + 1] ?? [])];
  }

  private periodTime(plan: Plan, block: Block): [string, string | null] {
    const value = plan.zeitplan?.[block.period];
    return value
      ? [parseTime(value[0], block.start), value[1] === null ? null : parseTime(value[1], block.end ?? "23:59")]
      : [block.start, block.end];
  }

  private classBlockEntries(
    recipient: NotificationRecipient, plan: Plan, block: Block, changedOnly = false,
  ): Array<[string, string]> {
    const entries: Array<[string, string]> = [];
    for (const className of recipient.selected_classes) {
      const classItem = plan.klassen?.[className];
      if (!classItem) continue;
      const selected = recipient.subject_selections[className] ?? new Set<string>();
      if (!selected.size) continue;
      const lessons = matchingLessons(classItem, this.blockLessons(classItem, block), selected);
      if (!lessons.length || (changedOnly && !lessons.some(lesson => lesson.änderung))) continue;
      entries.push([className, this.lessonText(classItem, lessons)]);
    }
    return entries;
  }

  private teacherLessons(classItem: PlanClass, lessons: Iterable<Lesson>, teacherName: string): Lesson[] {
    return [...lessons].filter(lesson => {
      const teachers = new Set((lesson.lehrer ?? []).filter(hasValue) as string[]);
      if (!teachers.size) {
        const teacher = courseFor(classItem, lesson)?.lehrer;
        if (teacher) teachers.add(teacher);
      }
      return teachers.has(teacherName);
    });
  }

  private teacherBlockEntries(recipient: NotificationRecipient, plan: Plan, block: Block): Array<[string, string]> {
    const entries: Array<[string, string]> = [];
    for (const teacherName of recipient.selected_teachers ?? []) {
      const teacherItem = plan.lehrer?.[teacherName];
      if (teacherItem) {
        const lessons = this.blockLessons(teacherItem, block);
        if (lessons.length) entries.push([teacherName, this.lessonText(teacherItem, lessons)]);
        continue;
      }
      const rows: Array<[PlanClass, Lesson]> = [];
      for (const classItem of Object.values(plan.klassen ?? {})) {
        for (const lesson of this.teacherLessons(classItem, this.blockLessons(classItem, block), teacherName)) rows.push([classItem, lesson]);
      }
      const unique = new Map<Lesson, PlanClass>();
      for (const [classItem, lesson] of rows) if (!unique.has(lesson)) unique.set(lesson, classItem);
      const rendered = [...unique].map(([lesson, classItem]) => this.lessonText(classItem, [lesson]));
      if (rendered.length) entries.push([teacherName, [...new Set(rendered)].join("; ")]);
    }
    return entries;
  }

  private dailySummaryLinesForTarget(
    recipient: NotificationRecipient, plan: Plan, type: "class" | "teacher", target: string,
  ): string[] {
    const lines: string[] = [];
    let freeBlocks: string[] = [];
    const scoped: NotificationRecipient = type === "class"
      ? { ...recipient, selected_classes: [target], subject_selections: { [target]: recipient.subject_selections[target] ?? new Set() }, selected_teachers: [] }
      : { ...recipient, selected_classes: [], subject_selections: {}, selected_teachers: [target] };
    for (const block of this.blocks) {
      const entries = type === "class"
        ? this.classBlockEntries(scoped, plan, block)
        : this.teacherBlockEntries(scoped, plan, block);
      if (entries.length) {
        lines.push(...freeBlocks);
        freeBlocks = [];
        lines.push(`${block.number}. Block: ${entries[0][1]}`);
      } else freeBlocks.push(`${block.number}. Block: -`);
    }
    return lines;
  }

  private changeLinesForTarget(recipient: NotificationRecipient, plan: Plan, type: "class" | "teacher", target: string): string[] {
    const scoped: NotificationRecipient = type === "class"
      ? { ...recipient, selected_classes: [target], subject_selections: { [target]: recipient.subject_selections[target] ?? new Set() }, selected_teachers: [] }
      : { ...recipient, selected_classes: [], subject_selections: {}, selected_teachers: [target] };
    const lines: string[] = [];
    for (const block of this.blocks) {
      if (type === "class") {
        const entries = this.classBlockEntries(scoped, plan, block, true);
        if (entries.length) lines.push(`${block.number}. Block: ${entries[0][1]}`);
      } else {
        const entries = this.teacherBlockEntries(scoped, plan, block);
        const lessons = this.teacherLessonsForBlock(plan, block, target);
        if (entries.length && lessons.some(lesson => lesson.änderung)) lines.push(`${block.number}. Block: ${entries[0][1]}`);
      }
    }
    return lines;
  }

  private teacherLessonsForBlock(plan: Plan, block: Block, teacherName: string): Lesson[] {
    const teacherItem = plan.lehrer?.[teacherName];
    if (teacherItem) return this.blockLessons(teacherItem, block);
    const found = new Set<Lesson>();
    for (const classItem of Object.values(plan.klassen ?? {})) {
      for (const lesson of this.teacherLessons(classItem, this.blockLessons(classItem, block), teacherName)) found.add(lesson);
    }
    return [...found];
  }

  private nextBlockNotification(
    recipient: NotificationRecipient, plan: Plan, triggerTime: string, type: "class" | "teacher", target: string,
  ): [number, string, string, string] | null {
    const scoped: NotificationRecipient = type === "class"
      ? { ...recipient, selected_classes: [target], subject_selections: { [target]: recipient.subject_selections[target] ?? new Set() }, selected_teachers: [] }
      : { ...recipient, selected_classes: [], subject_selections: {}, selected_teachers: [target] };
    for (const block of this.blocks) {
      const start = this.periodTime(plan, block)[0];
      if (timeMinutes(start) <= timeMinutes(triggerTime)) continue;
      const entries = type === "class"
        ? this.classBlockEntries(scoped, plan, block)
        : this.teacherBlockEntries(scoped, plan, block);
      if (!entries.length) continue;
      let rooms: string[];
      if (type === "teacher") {
        rooms = this.teacherLessonsForBlock(plan, block, target).flatMap(lesson => lesson.räume ?? []).filter(Boolean).sort();
      } else {
        const classItem = plan.klassen?.[target];
        rooms = classItem
          ? matchingLessons(classItem, this.blockLessons(classItem, block), recipient.subject_selections[target] ?? new Set())
            .flatMap(lesson => lesson.räume ?? []).filter(Boolean).sort()
          : [];
      }
      const label = type === "class" ? `Klasse ${target}` : target;
      return [
        block.number,
        `(VPrintfy) ${label} · Nächster Raum: ${[...new Set(rooms)].join(", ") || "Freistunde"}`,
        `Nächster (${block.number}.) Block: ${entries[0][1]}`,
        start,
      ];
    }
    return null;
  }

  private sequenceId(user: User, eventKey: string): string {
    return `vprintfy-${createHash("sha256").update(`${user.id}:${eventKey}`).digest("hex").slice(0, 32)}`;
  }

  private async publish(user: User, message: string, title: string, priority = "default", sequenceId?: string): Promise<void> {
    const response = await request(this.fetcher, `${this.ntfyUrl}/${user.ntfy_topic}`, {
      operation: "publish",
      method: "POST",
      body: message,
      headers: {
        Title: encodeHeader(title),
        Priority: priority,
        Tags: "calendar",
        ...(sequenceId ? { "X-Sequence-ID": sequenceId } : {}),
        Authorization: basicAuth(this.publisherAuth),
      },
      signal: AbortSignal.timeout(this.timeout * 1000),
    });
    if (!response.ok) throw new Error(`ntfy HTTP ${response.status}`);
  }

  private async deliver(
    user: User, eventKey: string, message: string, title: string, priority = "default", appliesAt = this.now(),
  ): Promise<boolean> {
    if (!await this.store.markDeliveryOnce(user.id, eventKey, appliesAt)) {
      emit("ntfy.delivery_duplicate", { user_id: user.id, kind: eventKey.split(":", 1)[0] }, "DEBUG");
      return false;
    }
    const sequenceId = this.sequenceId(user, eventKey);
    try {
      await this.publish(user, message, title, priority, sequenceId);
    } catch (error) {
      await this.store.forgetDelivery(user.id, eventKey);
      this.deliveryErrors.push(`user_id=${user.id} kind=${eventKey.split(":", 1)[0]} ${JSON.stringify(await errorFields(error))}`);
      return false;
    }
    emit("ntfy.delivery_sent", { user_id: user.id, kind: eventKey.split(":", 1)[0] });
    return true;
  }

  private serverCacheFile(): string | null {
    return this.cacheFile === undefined ? process.env.NTFY_CACHE_FILE ?? null : this.cacheFile;
  }

  async deleteExpiredClientNotifications(now = this.now()): Promise<number> {
    const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_MS);
    let deleted = 0;
    const candidates = await this.store.deliveryDeletionCandidates(cutoff, 200);
    let cacheCleaner: NtfyCacheCleaner | null = null;
    let cacheCleanerOpened = false;
    const openCacheCleaner = () => {
      if (!cacheCleanerOpened) {
        cacheCleanerOpened = true;
        try {
          cacheCleaner = openNtfyCacheCleaner(this.serverCacheFile());
        } catch (error) {
          cacheCleanerOpened = false;
          throw error;
        }
      }
      return cacheCleaner;
    };
    try {
      for (const [user, eventKey] of candidates) {
        const sequenceId = this.sequenceId(user, eventKey);
        try {
          if (this.removeServerMessage) await this.removeServerMessage(user.ntfy_topic, sequenceId);
          else openCacheCleaner()?.removeOriginal(user.ntfy_topic, sequenceId);
        } catch (error) {
          const fields = await errorFields(error);
          this.deliveryErrors.push(`user_id=${user.id} operation=cache_delete ${JSON.stringify(fields)}`);
          emit("ntfy.delete_failed", { user_id: user.id, operation: "cache_delete", ...fields }, "ERROR");
          continue;
        }
        try {
          const response = await this.fetcher(`${this.ntfyUrl}/${user.ntfy_topic}/${quote(sequenceId)}`, {
            method: "DELETE", signal: AbortSignal.timeout(this.timeout * 1000),
            headers: { Authorization: basicAuth([user.ntfy_username, user.ntfy_password]) },
          });
          if (![200, 202, 204, 404].includes(response.status) && !response.ok) throw statusError(response);
        } catch (error) {
          const fields = await errorFields(error);
          this.deliveryErrors.push(`user_id=${user.id} operation=delete ${JSON.stringify(fields)}`);
          emit("ntfy.delete_failed", { user_id: user.id, ...fields }, "ERROR");
          continue;
        }
        await this.store.markDeliveryDeleted(user.id, eventKey);
        deleted += 1;
      }
    } finally {
      cacheCleaner?.close();
    }
    return deleted;
  }

  async sendUserTest(user: User): Promise<void> {
    const now = this.now();
    const eventKey = `test:user:${now.getTime()}:${randomBytes(8).toString("hex")}`;
    const sequenceId = this.sequenceId(user, eventKey);
    await this.store.markDeliveryOnce(user.id, eventKey, now);
    try {
      await request(this.fetcher, `${this.ntfyUrl}/${user.ntfy_topic}`, {
        operation: "user_test", retryRateLimit: true,
        method: "POST",
        body: "Deine Benachrichtigungen sind richtig verbunden.",
        headers: {
          Title: encodeHeader("(VPrintfy) Test erfolgreich"), Priority: "high", Tags: "white_check_mark",
          "X-Sequence-ID": sequenceId,
          Authorization: basicAuth([user.ntfy_username, user.ntfy_password]),
        },
        signal: AbortSignal.timeout(this.timeout * 1000),
      });
    } catch (error) {
      await this.store.forgetDelivery(user.id, eventKey);
      throw error;
    }
  }

  private async publishTest(user: User, kind: string, message: string, title: string, priority = "default"): Promise<void> {
    const now = this.now();
    const eventKey = `test:${kind}:${now.getTime()}:${randomBytes(8).toString("hex")}`;
    const sequenceId = this.sequenceId(user, eventKey);
    await this.store.markDeliveryOnce(user.id, eventKey, now);
    try {
      await this.publish(user, message, title, priority, sequenceId);
    } catch (error) {
      await this.store.forgetDelivery(user.id, eventKey);
      throw error;
    }
  }

  async sendTest(
    user: User, selected: Set<string>, plan: Plan, kind: string, blockNumber?: number | null,
  ): Promise<void> {
    const recipient: NotificationRecipient = {
      user,
      selected_classes: [user.class_name],
      subject_selections: { [user.class_name]: selected },
      notify_settings: defaultNotifySettings(),
      calendar_courses: new Set(),
      selected_teachers: [],
    };
    if (kind === "morning") {
      const entries = this.dailySummaryLinesForTarget(recipient, plan, "class", user.class_name);
      if (!entries.length) throw new Error("Für die ausgewählten Fächer enthält der aktuelle Plan keine Stunden.");
      const day = parseDate(plan.datum);
      await this.publishTest(user, "morning", `Heute, ${formatDate(day)}:\n${entries.join("\n")}`, "(VPrintfy) Heute");
      return;
    }
    if (kind === "change") {
      const timestamp = plan.zeitstempel;
      const changes = this.changeLinesForTarget(recipient, plan, "class", user.class_name);
      if (!timestamp || !changes.length) throw new Error("Für die ausgewählten Fächer enthält der aktuelle Plan keine Änderung.");
      await this.publishTest(
        user,
        "change",
        `Plan veröffentlicht/aktualisiert (${formatDate(timestamp)} ${formatTime(timestamp)}):\n${changes.join("\n")}`,
        "(VPrintfy) Plan-Änderung",
        "high",
      );
      return;
    }
    if (kind === "next") {
      if (blockNumber === null || blockNumber === undefined || blockNumber < 1 || blockNumber >= this.blocks.length) {
        throw new Error("Für next muss --block zwischen 1 und 3 liegen.");
      }
      const triggerTime = this.periodTime(plan, this.blocks[blockNumber - 1])[1];
      if (!triggerTime) throw new Error("Für den gewählten Block fehlt die Uhrzeit.");
      const notification = this.nextBlockNotification(recipient, plan, triggerTime, "class", user.class_name);
      if (!notification) throw new Error("Für die ausgewählten Fächer enthält der nächste Block keine Stunden.");
      await this.publishTest(
        user,
        "next",
        notification[2],
        notification[1].replace(`(VPrintfy) Klasse ${user.class_name} · `, "(VPrintfy) "),
        "high",
      );
      return;
    }
    throw new Error("Unbekannter Benachrichtigungstyp.");
  }

  private canUseCalendarNotifications(user: User): boolean {
    return !user.vp_only && user.features?.calendar !== false;
  }

  private eventMatchesRecipient(
    recipient: NotificationRecipient, event: CalendarEvent, selectedTypes: Set<string>,
  ): boolean {
    if (!this.canUseCalendarNotifications(recipient.user) || !selectedTypes.has(event.event_type)) return false;
    if (!event.course_id || event.course_id === "ALLGEMEIN") return true;
    return recipient.calendar_courses.has(event.course_id);
  }

  private calendarDaysBefore(event: CalendarEvent, settings: NotifySettings): number {
    const selected = settings.calendar_notification_days_before_by_type?.[event.event_type]
      ?? settings.calendar_notification_days_before;
    return Math.max(0, Math.min(MAX_CALENDAR_NOTIFICATION_DAYS_BEFORE, Math.trunc(Number(selected))));
  }

  private calendarNotificationTime(event: CalendarEvent, settings: NotifySettings): string {
    return settings.calendar_notification_times?.[event.event_type] ?? settings.calendar_notification_time;
  }

  private calendarNotificationAt(event: CalendarEvent, settings: NotifySettings): Date {
    const dueDate = addDays(eventDate(event.date), -this.calendarDaysBefore(event, settings));
    return dateTime(dueDate, this.calendarNotificationTime(event, settings));
  }

  private calendarNotificationIsDue(event: CalendarEvent, settings: NotifySettings, now: Date): boolean {
    const notificationAt = this.calendarNotificationAt(event, settings).getTime();
    return notificationAt <= now.getTime() && now.getTime() <= notificationAt + 20 * 60_000;
  }

  private calendarAppliesAt(event: CalendarEvent): Date {
    const start = typeof event.start_time === "string" && /^\d{2}:\d{2}/.test(event.start_time)
      ? event.start_time.slice(0, 5) : "00:00";
    return dateTime(eventDate(event.date), start);
  }

  private calendarMessage(event: CalendarEvent, completed = false): [string, string] {
    let title = `(VPrintfy) Kalender: ${event.title}`;
    const when = event.start_time ? `${event.date} ab ${event.start_time}` : event.date;
    const lines = [event.title, `Typ: ${event.event_type}`, `Datum: ${when}`];
    if (event.course_id) lines.push(`Kurs: ${event.course_id}`);
    if (event.description) lines.push("", event.description);
    if (completed) {
      title = `Erledigt – ${title}`;
      lines.unshift("Erledigt");
    }
    return [title, lines.join("\n")];
  }

  async pollOnce(
    plan: Plan,
    now = this.now(),
    options: {
      recipientUsername?: string;
      dayBeforePlan?: Plan | null;
      freeDates?: Set<string> | null;
      schoolWeekStatus?: boolean | null;
      summarySchoolWeekStatus?: boolean | null;
    } = {},
  ): Promise<number> {
    this.deliveryErrors.length = 0;
    const pollStarted = this.monotonic();
    const planDate = parseDate(plan.datum, now);
    const dateKey = localDateKey(planDate);
    const planFirstBlock = this.blocks[0];
    const planAppliesAt = dateTime(planDate, planFirstBlock ? this.periodTime(plan, planFirstBlock)[0] : "07:45");
    emit("ntfy.poll", { local_now: now.toISOString(), plan_date: plan.datum ? localDateKey(parseDate(plan.datum)) : null }, "DEBUG");
    const schoolWeekStatus = options.schoolWeekStatus ?? true;
    const summarySchoolWeekStatus = options.summarySchoolWeekStatus ?? true;
    const freeDates = options.freeDates;
    const dateIsFree = (date: Date) => Boolean(freeDates?.has(localDateKey(date)));
    const planIsFree = schoolWeekStatus === false || Boolean(plan.unterrichtsfrei) || dateIsFree(planDate);
    const planFreeStatusKnown = options.schoolWeekStatus !== null
      && (freeDates !== null && freeDates !== undefined || Object.prototype.hasOwnProperty.call(plan, "freieTage"));
    const known = this.knownPlanSignatures.get(dateKey) ?? new Map<string, string>();
    this.knownPlanSignatures.set(dateKey, known);
    const previousSignatures = new Map(known);
    const changedClasses = new Set<string>();
    if (!planIsFree) {
      for (const [className, classItem] of Object.entries(plan.klassen ?? {})) {
        const signature = this.planSignature(classItem);
        const previous = known.get(className);
        if (previous !== undefined && previous !== signature) changedClasses.add(className);
        known.set(className, signature);
      }
    }
    let sent = 0;
    for (const recipient of await getRecipients(this.store)) {
      let user = recipient.user;
      if (options.recipientUsername && user.username !== options.recipientUsername) continue;
      const settings = recipient.notify_settings;
      emit("ntfy.recipient_schedule", {
        user_id: user.id,
        lesson_enabled: settings.lesson_notifications_enabled,
        lesson_times: settings.lesson_notification_times,
        day_before: settings.daily_summary_day_before,
        calendar_enabled: settings.calendar_notifications_enabled,
        calendar_time: settings.calendar_notification_time,
        calendar_times: settings.calendar_notification_times,
        selected_classes: recipient.selected_classes.length,
        has_subjects: Object.values(recipient.subject_selections).some(values => values.size > 0),
      }, "DEBUG");

      const lessonTargets: Array<["class" | "teacher", string]> = [];
      for (const name of recipient.selected_classes) {
        if (recipient.subject_selections[name]?.size) lessonTargets.push(["class", name]);
      }
      for (const name of recipient.selected_teachers ?? []) lessonTargets.push(["teacher", name]);
      if (settings.lesson_notifications_enabled && lessonTargets.length) {
        const rawTimes = settings.lesson_notification_times?.length
          ? settings.lesson_notification_times : [...DEFAULT_LESSON_NOTIFICATION_TIMES];
        const summaryTime = rawTimes[0] ?? DEFAULT_LESSON_NOTIFICATION_TIMES[0];
        const summaryPlan = settings.daily_summary_day_before ? options.dayBeforePlan ?? plan : plan;
        const summaryDate = parseDate(summaryPlan.datum, planDate);
        const summaryIsFree = summarySchoolWeekStatus === false
          || Boolean(summaryPlan.unterrichtsfrei) || dateIsFree(summaryDate);
        const summaryStatusKnown = options.summarySchoolWeekStatus !== null
          && (freeDates !== null && freeDates !== undefined
            || Object.prototype.hasOwnProperty.call(summaryPlan, "freieTage"));
        const weekday = summaryDate.getDay() >= 1 && summaryDate.getDay() <= 5;
        const summaryDue = formatTime(now) >= summaryTime && weekday && summaryStatusKnown && !summaryIsFree;
        if (summaryDue) {
          for (const [type, target] of lessonTargets) {
            const lines = this.dailySummaryLinesForTarget(recipient, summaryPlan, type, target);
            if (!lines.length) continue;
            const label = type === "class" ? `Klasse ${target}` : target;
            sent += Number(await this.deliver(
              user,
              `morning:${localDateKey(summaryDate)}:${settings.daily_summary_day_before ? "day-before:" : ""}${type}:${quote(target)}`,
              `${settings.daily_summary_day_before ? "Morgen" : "Heute"}, ${formatDate(summaryDate)}:\n${lines.join("\n")}`,
              `(VPrintfy) ${label} · ${settings.daily_summary_day_before ? "Morgen" : "Heute"}`,
              "default", dateTime(summaryDate, summaryTime),
            ));
          }
        }

        const timetableTargets = planFreeStatusKnown && !planIsFree ? lessonTargets : [];
        if (plan.zeitstempel) {
          for (const [type, target] of timetableTargets) {
            if (type === "class" && !changedClasses.has(target)) continue;
            const changes = this.changeLinesForTarget(recipient, plan, type, target);
            if (!changes.length) continue;
            const label = type === "class" ? `Klasse ${target}` : target;
            const targetClass = plan.klassen?.[target];
            const targetTeacher = plan.lehrer?.[target];
            const signature = targetClass ? this.planSignature(targetClass)
              : targetTeacher ? this.planSignature(targetTeacher)
                : createHash("sha256").update(JSON.stringify(Object.values(plan.klassen ?? {}).flatMap(item =>
                  Object.entries(item.stunden ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map(([period, lessons]) => [
                    period,
                    lessons.filter(lesson => this.teacherLessons(item, [lesson], target).length)
                      .map(lesson => this.lessonText(item, [lesson])),
                  ]),
                ))).digest("hex");
            sent += Number(await this.deliver(
              user,
              `publication:${dateKey}:${type}:${quote(target)}:${signature}`,
              `Plan veröffentlicht/aktualisiert (${formatDate(plan.zeitstempel)} ${formatTime(plan.zeitstempel)}):\n${changes.join("\n")}`,
              `(VPrintfy) ${label} · Plan-Änderung`,
              "high", planAppliesAt,
            ));
          }
        }
        const blockTimes = [...new Set(rawTimes.slice(1))].map(value => [value, timeMinutes(value)] as const)
          .sort((a, b) => a[1] - b[1]);
        for (const [timeKey, minutes] of blockTimes) {
          if (timeMinutes(formatTime(now)) < minutes) continue;
          const trigger = dateTime(planDate, timeKey);
          if (now.getTime() - trigger.getTime() > 20 * 60_000) {
            emit("ntfy.schedule_expired", {
              user_id: user.id, scheduled_at: trigger.toISOString(), local_now: now.toISOString(),
            }, "DEBUG");
            continue;
          }
          for (const [type, target] of timetableTargets) {
            const notification = this.nextBlockNotification(recipient, plan, timeKey, type, target);
            if (!notification) continue;
            sent += Number(await this.deliver(
              user,
              `next:${dateKey}:${type}:${quote(target)}:${notification[0]}`,
              notification[2], notification[1], "high", dateTime(planDate, notification[3]),
            ));
          }
        }
      }

      if (this.canUseCalendarNotifications(user) && settings.calendar_notifications_enabled && settings.calendar_notification_types?.length) {
        const selectedTypes = new Set(settings.calendar_notification_types);
        for (const eventSnapshot of await this.store.getCalendarEvents(user.username)) {
          if (!this.eventMatchesRecipient(recipient, eventSnapshot, selectedTypes)
            || !this.calendarNotificationIsDue(eventSnapshot, settings, now)) continue;
          const currentRecipient = (await getRecipients(this.store, user.username))
            .find(item => item.user.id === user.id);
          if (!currentRecipient || !this.canUseCalendarNotifications(currentRecipient.user)) continue;
          const currentSettings = currentRecipient.notify_settings;
          if (!currentSettings.calendar_notifications_enabled) continue;
          const currentEvent = (await this.store.getCalendarEvents(user.username)).find(item => item.id === eventSnapshot.id);
          if (!currentEvent || !this.eventMatchesRecipient(
            currentRecipient, currentEvent, new Set(currentSettings.calendar_notification_types),
          )) continue;
          const deliveryNow = new Date(now.getTime() + (this.monotonic() - pollStarted));
          if (!this.calendarNotificationIsDue(currentEvent, currentSettings, deliveryNow)) continue;
          user = currentRecipient.user;
          const [title, message] = this.calendarMessage(
            currentEvent, await this.store.isCalendarEventCompleted(user.username, currentEvent.id),
          );
          const daysBefore = this.calendarDaysBefore(currentEvent, currentSettings);
          const notificationTime = this.calendarNotificationTime(currentEvent, currentSettings);
          sent += Number(await this.deliver(
            user,
            `calendar:${currentEvent.id}:${currentEvent.date}:${daysBefore}:${notificationTime}`,
            message, title, "high", this.calendarAppliesAt(currentEvent),
          ));
        }
      }
    }
    if (this.deliveryErrors.length) this.knownPlanSignatures.set(dateKey, previousSignatures);
    return sent;
  }
}

export function defaultNotifySettings(): NotifySettings {
  return {
    lesson_notifications_enabled: true,
    lesson_notification_times: DEFAULT_LESSON_NOTIFICATION_TIMES,
    daily_summary_day_before: false,
    calendar_notifications_enabled: false,
    calendar_notification_time: "16:00",
    calendar_notification_days_before: 1,
    calendar_notification_types: [],
  };
}

