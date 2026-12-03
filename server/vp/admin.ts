import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";
import type { NtfyService } from "./service";
import type { Plan, User } from "./types";
import type { SubscriptionNotifier } from "./subscriptions";

export interface AdminUserStore {
  createUser(username: string, pin: string, className: string, ntfyCredentials: {
    ntfy_topic: string; ntfy_username: string; ntfy_password: string;
  }): Promise<User>;
  setPin(username: string, pin: string): Promise<void>;
  setActive(username: string, active: boolean): Promise<void>;
  getUser(username: string): Promise<User>;
  deleteUser(username: string): Promise<void>;
  getSubjects(userId: number): Promise<Set<string>>;
}

export interface AdminDependencies {
  root: string;
  store(): AdminUserStore;
  service(): NtfyService;
  fetchPlan(date: Date): Promise<Plan>;
  notifier(store: AdminUserStore, ntfyUrl: string): SubscriptionNotifier;
  maybeDelegate?: (scriptName: string, args: readonly string[]) => void;
  promptPin?: () => Promise<string>;
  now?: () => Date;
  output?: (message: string) => void;
}

type AdminCommand =
  | { command: "create-user"; username: string; className: string; pin?: string }
  | { command: "reset-pin"; username: string; pin?: string }
  | { command: "set-active"; username: string; active: boolean }
  | { command: "delete-user"; username: string }
  | { command: "send-test"; username: string; type: "morning" | "change" | "next"; block?: number }
  | { command: "emulate-schedule"; username: string; time: string; runDate?: string };

function usage(): string {
  return [
    "VpMobil-Nutzerverwaltung (nur Server-Admin)",
    "  create-user USERNAME --class CLASS [--pin PIN]",
    "  reset-pin USERNAME [--pin PIN]",
    "  set-active USERNAME --active true|false",
    "  delete-user USERNAME",
    "  send-test USERNAME --type morning|change|next [--block 1|2|3]",
    "  emulate-schedule USERNAME --time HH:MM [--date YYYY-MM-DD]",
  ].join("\n");
}

function parseCommand(args: readonly string[]): AdminCommand {
  const [command, username, ...rest] = args;
  if (!command || command === "--help" || command === "-h") throw new Error(usage());
  const flags: Record<string, string> = {};
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index];
    if (!flag.startsWith("--")) throw new Error(`Unbekanntes Argument: ${flag}\n${usage()}`);
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} benötigt einen Wert.`);
    flags[flag] = value;
    index++;
  }
  const allowed = (keys: string[]) => {
    for (const key of Object.keys(flags)) if (!keys.includes(key)) throw new Error(`Unbekannte Option: ${key}`);
  };
  if (command === "create-user") {
    allowed(["--class", "--pin"]);
    if (!username || !flags["--class"]) throw new Error(usage());
    return { command, username, className: flags["--class"], pin: flags["--pin"] };
  }
  if (command === "reset-pin") {
    allowed(["--pin"]);
    if (!username) throw new Error(usage());
    return { command, username, pin: flags["--pin"] };
  }
  if (command === "set-active") {
    allowed(["--active"]);
    if (!username || !["true", "false"].includes(flags["--active"] ?? "")) throw new Error(usage());
    return { command, username, active: flags["--active"] === "true" };
  }
  if (command === "delete-user") {
    allowed([]);
    if (!username) throw new Error(usage());
    return { command, username };
  }
  if (command === "send-test") {
    allowed(["--type", "--block"]);
    if (!username || !["morning", "change", "next"].includes(flags["--type"] ?? "")) throw new Error(usage());
    const block = flags["--block"] === undefined ? undefined : Number(flags["--block"]);
    if (block !== undefined && ![1, 2, 3].includes(block)) throw new Error("--block muss 1, 2 oder 3 sein.");
    return { command, username, type: flags["--type"] as "morning" | "change" | "next", block };
  }
  if (command === "emulate-schedule") {
    allowed(["--time", "--date"]);
    if (!username || !/^\d{2}:\d{2}$/.test(flags["--time"] ?? "")) throw new Error(usage());
    if (flags["--date"] && !/^\d{4}-\d{2}-\d{2}$/.test(flags["--date"])) throw new Error("--date muss YYYY-MM-DD sein.");
    return { command, username, time: flags["--time"], runDate: flags["--date"] };
  }
  throw new Error(`Unbekannter Befehl: ${command}\n${usage()}`);
}

async function promptPin(): Promise<string> {
  const readline = createInterface({ input: stdin, output: stdout });
  try { return await readline.question("Vierstellige PIN: "); }
  finally { readline.close(); }
}

function dateFromIso(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error("Ungültiges Datum.");
  }
  return date;
}

export async function runAdmin(args: readonly string[], dependencies: AdminDependencies): Promise<void> {
  dependencies.maybeDelegate?.("server/vp/admin.ts", args);
  const parsed = parseCommand(args);
  const store = dependencies.store();
  const write = dependencies.output ?? console.log;
  const now = dependencies.now ?? (() => new Date());
  const pin = async (value?: string) => value || await (dependencies.promptPin ?? promptPin)();

  if (parsed.command === "create-user") {
    const service = dependencies.service();
    await service.ensureRunning();
    const [topic, ntfyUsername, ntfyPassword] = await service.createReader();
    try {
      const user = await store.createUser(parsed.username, await pin(parsed.pin), parsed.className, {
        ntfy_topic: topic, ntfy_username: ntfyUsername, ntfy_password: ntfyPassword,
      });
      write(`Nutzer ${user.username} für Klasse ${user.class_name} angelegt. ntfy-Topic: ${user.ntfy_topic}`);
    } catch (error) {
      await service.deleteReader(ntfyUsername);
      throw error;
    }
    return;
  }
  if (parsed.command === "reset-pin") {
    await store.setPin(parsed.username, await pin(parsed.pin));
    write("PIN geändert.");
    return;
  }
  if (parsed.command === "set-active") {
    await store.setActive(parsed.username, parsed.active);
    write("Nutzerstatus geändert.");
    return;
  }
  if (parsed.command === "delete-user") {
    const user = await store.getUser(parsed.username);
    await store.setActive(user.username, false);
    const service = dependencies.service();
    await service.ensureRunning();
    await service.deleteReader(user.ntfy_username);
    await store.deleteUser(user.username);
    write(`Nutzer ${user.username} und sein ntfy-Zugang wurden gelöscht.`);
    return;
  }
  const user = await store.getUser(parsed.username);
  if (!user.active) throw new Error("Der Nutzer ist deaktiviert.");
  if (parsed.command === "send-test") {
    const service = dependencies.service();
    await service.ensureRunning();
    const plan = await dependencies.fetchPlan(now());
    await dependencies.notifier(store, service.internalUrl).sendTest(
      user, await store.getSubjects(user.id), plan, parsed.type, parsed.block,
    );
    write(`Testbenachrichtigung (${parsed.type}) an ${user.username} gesendet.`);
    return;
  }
  const runDate = parsed.runDate ? dateFromIso(parsed.runDate) : now();
  const [hour, minute] = parsed.time.split(":").map(Number);
  if (hour > 23 || minute > 59) throw new Error("Ungültige Uhrzeit.");
  const emulatedNow = new Date(runDate.getFullYear(), runDate.getMonth(), runDate.getDate(), hour, minute);
  const service = dependencies.service();
  const sent = await dependencies.notifier(store, service.internalUrl).pollOnce(
    await dependencies.fetchPlan(runDate),
    emulatedNow,
    { recipientUsername: user.username },
  );
  write(`Scheduler für ${user.username} am ${emulatedNow.toLocaleDateString("de-DE")} um ${parsed.time} emuliert: ${sent} Benachrichtigung(en) gesendet.`);
}

export function adminRoot(moduleUrl: string): string {
  return resolve(new URL(moduleUrl).pathname, "..");
}
