import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Lesson, Plan, NtfyFetch } from "./types";
import { resolveNtfyPublisherAuth } from "./service";

export interface Block {
  number: number;
  start: string;
  end: string | null;
  period: number;
}

export const DEFAULT_BLOCKS: readonly Block[] = [
  { number: 1, start: "07:45", end: "09:15", period: 1 },
  { number: 2, start: "09:35", end: "11:05", period: 3 },
  { number: 3, start: "11:50", end: "13:20", period: 5 },
  { number: 4, start: "13:45", end: null, period: 7 },
];

export interface NotificationConfig {
  classes: readonly string[];
  topic?: string;
  ntfyUrl?: string;
  morningTime?: string;
  blocks?: readonly Block[];
  timeout?: number;
  stateFile?: string | null;
  title?: string;
}

export interface NotificationStateData {
  morning_sent: Set<string>;
  block_sent: Set<string>;
  publication_sent: Set<string>;
}

export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function parseDate(value: Date | string | null | undefined, fallback = new Date()): Date {
  if (!value) return fallback;
  if (value instanceof Date) return value;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function parseTime(value: Date | string | null | undefined, fallback: string): string {
  if (typeof value === "string" && /^\d{2}:\d{2}/.test(value)) return value.slice(0, 5);
  if (value instanceof Date) return `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
  return fallback;
}

export function formatDate(date: Date): string {
  return `${String(date.getDate()).padStart(2, "0")}.${String(date.getMonth() + 1).padStart(2, "0")}.${date.getFullYear()}`;
}

export function notificationAppliesAtFromEventKey(eventKey: string): Date | null {
  const parts = eventKey.split(":");
  const [kind] = parts;
  const localDateAt = (dateValue: string | undefined, time: string): Date | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue ?? "");
    if (!match) return null;
    const [hours, minutes] = time.split(":").map(Number);
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hours, minutes, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  };
  if (kind === "morning") return localDateAt(parts[1], "07:00");
  if (kind === "publication") return localDateAt(parts[1], DEFAULT_BLOCKS[0]?.start ?? "07:45");
  if (kind === "next") {
    const blockNumber = Number(parts[parts.length - 1]);
    const block = DEFAULT_BLOCKS.find(item => item.number === blockNumber);
    return localDateAt(parts[1], block?.start ?? "07:45");
  }
  if (kind === "calendar") {
    const match = /^calendar:.+:(\d{4}-\d{2}-\d{2}):\d+:\d{2}:\d{2}$/.exec(eventKey);
    return match ? localDateAt(match[1], "00:00") : null;
  }
  return null;
}

function encodedHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

export class NotificationState {
  morning_sent = new Set<string>();
  block_sent = new Set<string>();
  publication_sent = new Set<string>();

  static async load(path?: string | null): Promise<NotificationState> {
    const state = new NotificationState();
    if (!path) return state;
    try {
      const data = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      for (const key of ["morning_sent", "block_sent", "publication_sent"] as const) {
        const values = data[key];
        if (Array.isArray(values)) state[key] = new Set(values.filter((value): value is string => typeof value === "string"));
      }
    } catch { /* Missing or malformed state starts clean. */ }
    return state;
  }

  async save(path?: string | null): Promise<void> {
    if (!path) return;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({
      morning_sent: [...this.morning_sent].sort(),
      block_sent: [...this.block_sent].sort(),
      publication_sent: [...this.publication_sent].sort(),
    }, null, 2), "utf8");
  }
}

export class NtfyClient {
  constructor(readonly config: Required<Pick<NotificationConfig, "topic" | "ntfyUrl" | "timeout" | "title">>, private readonly fetcher: NtfyFetch = fetch as NtfyFetch) {}

  async publish(message: string, options: { title?: string | Uint8Array | null; priority?: string; tags?: string } = {}): Promise<void> {
    const rawTitle = options.title
      ? typeof options.title === "string" ? options.title : Buffer.from(options.title).toString("utf8")
      : this.config.title;
    const response = await this.fetcher(`${this.config.ntfyUrl.replace(/\/+$/, "")}/${this.config.topic}`, {
      method: "POST",
      body: message,
      headers: {
        Title: encodedHeader(rawTitle),
        Priority: options.priority ?? "default",
        ...(options.tags ? { Tags: options.tags } : {}),
        Authorization: `Basic ${Buffer.from(resolveNtfyPublisherAuth().join(":")).toString("base64")}`,
      },
      signal: AbortSignal.timeout(this.config.timeout * 1000),
    });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.text()).trim(); } catch { /* Ignore body read failures. */ }
      throw new Error(detail ? `ntfy hat die Nachricht abgelehnt: ${detail}` : `ntfy HTTP ${response.status}`);
    }
  }
}

export class ScheduleNotifier {
  readonly config: Required<Pick<NotificationConfig, "classes" | "topic" | "ntfyUrl" | "morningTime" | "blocks" | "timeout" | "title">> & Pick<NotificationConfig, "stateFile">;
  readonly client: NtfyClient;
  state: NotificationState;

  private constructor(config: NotificationConfig, state: NotificationState, fetcher: NtfyFetch) {
    this.config = {
      ...config,
      classes: config.classes,
      topic: config.topic ?? "vprintfy",
      ntfyUrl: config.ntfyUrl ?? process.env.NTFY_INTERNAL_URL ?? "",
      morningTime: config.morningTime ?? "07:00",
      blocks: config.blocks ?? DEFAULT_BLOCKS,
      timeout: config.timeout ?? 10,
      title: config.title ?? "Stundenplan",
    };
    if (!this.config.ntfyUrl) throw new Error("NTFY_INTERNAL_URL muss für Benachrichtigungen gesetzt sein.");
    this.state = state;
    this.client = new NtfyClient(this.config, fetcher);
  }

  static async create(config: NotificationConfig, fetcher: NtfyFetch = fetch as NtfyFetch): Promise<ScheduleNotifier> {
    return new ScheduleNotifier(config, await NotificationState.load(config.stateFile), fetcher);
  }

  private lessons(plan: Plan): Record<number, Lesson[]> {
    const grouped: Record<number, Lesson[]> = {};
    for (const name of this.config.classes) {
      for (const [period, lessons] of Object.entries(plan.klassen?.[name]?.stunden ?? {})) {
        (grouped[Number(period)] ??= []).push(...lessons);
      }
    }
    return grouped;
  }

  private blockLessons(lessons: Record<number, Lesson[]>, block: Block): Lesson[] {
    return [...(lessons[block.period] ?? []), ...(lessons[block.period + 1] ?? [])];
  }

  private periodTime(plan: Plan, block: Block): [string, string | null] {
    const value = plan.zeitplan?.[block.period];
    return value
      ? [parseTime(value[0], block.start), value[1] === null ? null : parseTime(value[1], block.end ?? "23:59")]
      : [block.start, block.end];
  }

  private lessonText(lessons: Lesson[]): string {
    if (!lessons.length) return "Freistunde";
    const changed = lessons.some(lesson => lesson.änderung);
    const entries = lessons.map(lesson => {
      if (lesson.ausfall) return `Entfall${lesson.info ? ` (${lesson.info})` : ""}`;
      return `${lesson.fach || "Unterricht"} in ${lesson.räume?.join(", ") || "Raum unbekannt"}`;
    });
    const unique = [...new Set(entries)].join("; ");
    return changed ? `${unique} [Änderung]` : unique;
  }

  async sendMorning(plan: Plan): Promise<boolean> {
    const date = parseDate(plan.datum);
    const key = `${this.config.topic}:${localDateKey(date)}`;
    if (this.state.morning_sent.has(key)) return false;
    const lessons = this.lessons(plan);
    const entries: string[] = [];
    let freeBlocks: string[] = [];
    for (const block of this.config.blocks) {
      const blockLessons = this.blockLessons(lessons, block);
      if (blockLessons.length) {
        entries.push(...freeBlocks);
        freeBlocks = [];
        entries.push(`${block.number}. Block: ${this.lessonText(blockLessons)}`);
      } else freeBlocks.push(`${block.number}. Block: -`);
    }
    await this.client.publish(`Heute, ${formatDate(date)}:\n${entries.join("\n")}`, {
      title: "(VPrintfy) Heute", priority: "default", tags: "calendar",
    });
    this.state.morning_sent.add(key);
    return true;
  }

  async sendNextRoom(plan: Plan, block: Block, now: Date): Promise<boolean> {
    const date = parseDate(plan.datum, now);
    const key = `${this.config.topic}:${localDateKey(date)}:${block.number}`;
    if (this.state.block_sent.has(key)) return false;
    const blockEnd = this.periodTime(plan, block)[1];
    if (!blockEnd) return false;
    const minute = (value: string) => {
      const [hour, mins] = value.split(":").map(Number);
      return hour * 60 + mins;
    };
    const nowTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (minute(nowTime) < minute(blockEnd) - 5 || minute(nowTime) >= minute(blockEnd)) return false;
    const nextBlock = this.config.blocks[this.config.blocks.indexOf(block) + 1];
    if (!nextBlock) return false;
    const lessons = this.lessons(plan);
    const nextLessons = this.blockLessons(lessons, nextBlock);
    const rooms = [...new Set(nextLessons.flatMap(lesson => lesson.räume ?? []).filter(Boolean))].sort();
    await this.client.publish(`Nächster (${nextBlock.number}.) Block: ${this.lessonText(nextLessons)}`, {
      title: `(VPrintfy) Nächster Raum: ${rooms.join(", ") || "Freistunde"}`,
      priority: "high", tags: "calendar",
    });
    this.state.block_sent.add(key);
    return true;
  }

  async sendPublicationChange(plan: Plan): Promise<boolean> {
    const timestamp = plan.zeitstempel;
    if (!timestamp) return false;
    const key = `${this.config.topic}:${timestamp.toISOString()}`;
    const lessons = this.lessons(plan);
    const changed = this.config.blocks.flatMap(block => {
      const blockLessons = this.blockLessons(lessons, block);
      return blockLessons.some(lesson => lesson.änderung)
        ? [`${block.number}. Block: ${this.lessonText(blockLessons)}`] : [];
    });
    if (!changed.length || this.state.publication_sent.has(key)) return false;
    await this.client.publish(`Plan veröffentlicht/aktualisiert (${formatDate(timestamp)} ${String(timestamp.getHours()).padStart(2, "0")}:${String(timestamp.getMinutes()).padStart(2, "0")}):\n${changed.join("\n")}`, {
      title: "(VPrintfy) Plan-Änderung", priority: "high", tags: "calendar",
    });
    this.state.publication_sent.add(key);
    return true;
  }

  async pollOnce(plan: Plan, now = new Date()): Promise<number> {
    let sent = 0;
    const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (currentTime >= this.config.morningTime) sent += Number(await this.sendMorning(plan));
    sent += Number(await this.sendPublicationChange(plan));
    for (const block of this.config.blocks) sent += Number(await this.sendNextRoom(plan, block, now));
    await this.state.save(this.config.stateFile);
    return sent;
  }

  async runForever(fetchPlan: (date: Date) => Promise<Plan>, intervalMs = 60_000): Promise<never> {
    while (true) {
      const today = new Date();
      await this.pollOnce(await fetchPlan(today));
      await new Promise(resolveSleep => setTimeout(resolveSleep, intervalMs));
    }
  }
}

export interface NotificationCliOptions {
  dryRun: boolean;
  now?: Date;
}

export async function runNotificationCli(
  args: readonly string[],
  fetchPlan: (date: Date) => Promise<Plan>,
  stateFile: string,
): Promise<void> {
  const dryRun = args.includes("--dry-run");
  const nowIndex = args.indexOf("--now");
  const nowArg = nowIndex >= 0 ? args[nowIndex + 1] : undefined;
  if (nowIndex >= 0 && !nowArg) throw new Error("--now benötigt YYYY-MM-DDTHH:MM.");
  const simulated = nowArg ? new Date(nowArg) : undefined;
  if (simulated && Number.isNaN(simulated.getTime())) throw new Error("Ungültiger Zeitpunkt für --now.");
  const config: NotificationConfig = {
    classes: ["11"], topic: "vprintfy", stateFile: dryRun ? null : stateFile,
  };
  const notifier = await ScheduleNotifier.create(config);
  if (dryRun) {
    notifier.state = new NotificationState();
    notifier.client.publish = async (message, options = {}) => {
      const title = options.title
        ? typeof options.title === "string" ? options.title : Buffer.from(options.title).toString("utf8")
        : notifier.config.title;
      console.log(`${title}:\n${message}\n`);
    };
  }
  if (simulated) await notifier.pollOnce(await fetchPlan(simulated), simulated);
  else await notifier.runForever(fetchPlan);
}

export function defaultNotificationStateFile(moduleDir: string): string {
  return join(moduleDir, "notification_state.json");
}
