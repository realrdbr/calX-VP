import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { request } from "../server/vp/diagnostics";
import { ScheduleNotifier, NotificationState, notificationAppliesAtFromEventKey } from "../server/vp/notifications";
import { lookForUpdate, type VpDataAdapter } from "../server/vp/ntfyMain";
import { runAdmin, type AdminDependencies } from "../server/vp/admin";
import { createProvisionerServer, ensurePublisher, ensureReader } from "../server/vp/provisioner";
import { NtfyService } from "../server/vp/service";
import { SubscriptionNotifier, subjectOptions } from "../server/vp/subscriptions";
import { syncUsers } from "../server/vp/syncUsers";
import type { CalendarEvent, NtfyFetch, NotificationRecipient, NotificationStore, Plan, User } from "../server/vp/types";

test("provisioner enforces the HMAC and 30-second timestamp window", async t => {
  const server = createProvisionerServer({
    secret: "shared-secret",
    now: () => 1_800_000_000_000,
    runner: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { ok: true });

  const body = JSON.stringify({ timestamp: 1_800_000_000, username: "test_user", topic: "vpmobil-test", password: "0123456789abcdef" });
  const signature = createHmac("sha256", "shared-secret").update(body).digest("hex");
  const accepted = await fetch(`${url}/ensure`, {
    method: "POST", body,
    headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)), "X-Provisioner-Signature": signature },
  });
  assert.equal(accepted.status, 200);
  const denied = await fetch(`${url}/ensure`, {
    method: "POST", body,
    headers: { "Content-Length": String(Buffer.byteLength(body)), "X-Provisioner-Signature": "0".repeat(64) },
  });
  assert.equal(denied.status, 401);
  const staleBody = JSON.stringify({ timestamp: 1_799_999_900, username: "test_user", topic: "vpmobil-test", password: "0123456789abcdef" });
  const staleSignature = createHmac("sha256", "shared-secret").update(staleBody).digest("hex");
  const stale = await fetch(`${url}/ensure`, {
    method: "POST", body: staleBody,
    headers: { "Content-Length": String(Buffer.byteLength(staleBody)), "X-Provisioner-Signature": staleSignature },
  });
  assert.equal(stale.status, 400);
});

test("publisher provisioning removes old wildcard rules and grants write-only access", () => {
  const commands: string[][] = [];
  ensurePublisher({ password: "0123456789abcdef" }, "publisher", args => {
    commands.push(args);
    return { status: 0, stdout: "", stderr: "" };
  });
  assert.deepEqual(commands.slice(-2), [
    ["access", "--reset", "publisher", "*"],
    ["access", "publisher", "*", "write-only"],
  ]);
});

test("reader provisioning clears stale ACLs then grants only the user's private topic", () => {
  const commands: string[][] = [];
  ensureReader(
    { topic: "vpmobil-private", password: "0123456789abcdef" },
    "reader_1",
    args => {
      commands.push(args);
      return { status: 0, stdout: "", stderr: "" };
    },
  );
  assert.deepEqual(commands.map(args => args.slice(0, 3)), [
    ["user", "add", "reader_1"],
    ["access", "--reset", "reader_1"],
    ["access", "reader_1", "vpmobil-private"],
  ]);
  assert.deepEqual(commands[2], ["access", "reader_1", "vpmobil-private", "read-write"]);
});

test("provisioner request uses a sorted JSON body and HMAC signature", async () => {
  let observedUrl = "";
  let observedInit: RequestInit | undefined;
  const fetcher: NtfyFetch = async (url, init) => {
    observedUrl = url;
    observedInit = init;
    return new Response("{}", { status: 200 });
  };
  const service = new NtfyService({
    root: ".",
    env: { NTFY_INTERNAL_URL: "http://ntfy.internal", NTFY_PROVISIONER_URL: "http://provisioner", NTFY_PROVISIONER_SECRET: "secret" },
    fetcher,
    now: () => 1_800_000_000_000,
  });
  await service.provision("ensure", { username: "reader", password: "0123456789abcdef", topic: "vpmobil-topic" });
  const body = JSON.stringify({ password: "0123456789abcdef", timestamp: 1_800_000_000, topic: "vpmobil-topic", username: "reader" });
  assert.equal(observedUrl, "http://provisioner/ensure");
  assert.equal(observedInit?.body, body);
  assert.equal(
    new Headers(observedInit?.headers).get("X-Provisioner-Signature"),
    createHmac("sha256", "secret").update(body).digest("hex"),
  );
});

test("diagnostics retries one short 429 and leaves long or non-recoverable limits alone", async () => {
  let calls = 0;
  const accepted = new Response("", { status: 200 });
  const fetcher: NtfyFetch = async () => {
    calls++;
    return calls === 1
      ? new Response(JSON.stringify({ code: 42901 }), { status: 429, headers: { "Retry-After": "2" } })
      : accepted;
  };
  const sleeps: number[] = [];
  assert.equal(await request(fetcher, "http://ntfy.invalid/topic", {
    operation: "test", method: "POST", retryRateLimit: true, sleep: async ms => { sleeps.push(ms); },
  }), accepted);
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [2000]);

  calls = 0;
  const rejected: NtfyFetch = async () => {
    calls++;
    return new Response(JSON.stringify({ code: 42902 }), { status: 429, headers: { "Retry-After": "2" } });
  };
  await assert.rejects(request(rejected, "http://ntfy.invalid/topic", {
    operation: "test", retryRateLimit: true, sleep: async () => assert.fail("not retried"),
  }));
  assert.equal(calls, 1);
});

test("schedule notifier stores successful state and does not duplicate morning messages", async () => {
  const messages: Array<{ url: string; body: string }> = [];
  const fetcher: NtfyFetch = async (url, init) => {
    messages.push({ url, body: String(init?.body) });
    return new Response("", { status: 200 });
  };
  const notifier = await ScheduleNotifier.create({
    classes: ["11"], topic: "private-topic", ntfyUrl: "http://ntfy.internal", stateFile: null, morningTime: "07:00",
  }, fetcher);
  const plan: Plan = {
    datum: new Date(2026, 8, 10),
    klassen: { "11": { stunden: { 1: [{ fach: "MA", räume: ["101"] }] } } },
  };
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 7)), 1);
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 7, 1)), 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0].body, /1\. Block: MA in 101/);
  assert.ok(notifier.state.morning_sent.has("private-topic:2026-09-10"));
  const loaded = await NotificationState.load(null);
  assert.equal(loaded.morning_sent.size, 0);
});

function testUser(): User {
  return {
    id: 8, username: "alice", class_name: "11", active: true,
    ntfy_topic: "vpmobil-secret-topic", ntfy_username: "alice_ntfy", ntfy_password: "user-secret-password",
  };
}

function testRecipient(user: User): NotificationRecipient {
  return {
    user,
    selected_classes: ["11"],
    subject_selections: { "11": new Set(["subject:MA"]) },
    notify_settings: {
      lesson_notifications_enabled: true,
      lesson_notification_times: ["07:00", "09:10", "11:00", "13:15"],
      daily_summary_day_before: false,
      calendar_notifications_enabled: false,
      calendar_notification_time: "16:00",
      calendar_notification_days_before: 1,
      calendar_notification_types: [],
    },
    calendar_courses: new Set(),
  };
}

test("subscription filtering keeps course metadata and authenticated sends use intended credentials", async () => {
  const user = testUser();
  const recipient = testRecipient(user);
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: NtfyFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("", { status: 200 });
  };
  const store: NotificationStore = {
    notificationRecipients: () => [recipient],
    markDeliveryOnce: () => true,
    forgetDelivery: () => undefined,
    deliveryDeletionCandidates: () => [],
    markDeliveryDeleted: () => undefined,
    getCalendarEvents: () => [],
    isCalendarEventCompleted: () => false,
  };
  const plan: Plan = {
    datum: new Date(2026, 8, 10),
    zeitstempel: new Date(2026, 8, 10, 8),
    klassen: {
      "11": {
        kurse: { "1": { kürzel: "ast1", lehrer: "AB", fach: "AST" } },
        stunden: { 1: [{ fach: "MA", räume: ["101"], periode: 1 }], 2: [{ fach: "EN", räume: ["102"], periode: 2 }] },
      },
    },
  };
  assert.deepEqual(subjectOptions(plan, "11").map(item => item.key), ["subject:EN", "subject:MA", "subject:ast1"]);
  const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", {
    fetcher, publisherAuth: ["server", "publish-only-secret"],
  });
  await notifier.sendTest(user, new Set(["subject:MA"]), plan, "morning");
  assert.equal(calls.length, 1);
  assert.match(String(calls[0].init?.body), /MA in 101/);
  assert.doesNotMatch(String(calls[0].init?.body), /EN in 102/);
  assert.equal(new Headers(calls[0].init?.headers).get("Authorization"), `Basic ${Buffer.from("server:publish-only-secret").toString("base64")}`);

  calls.length = 0;
  await notifier.sendUserTest(user);
  assert.equal(new Headers(calls[0].init?.headers).get("Authorization"), `Basic ${Buffer.from("alice_ntfy:user-secret-password").toString("base64")}`);
});

test("subscription polling schedules one morning and next-block message per persistent event key", async () => {
  const user = testUser();
  const recipient = testRecipient(user);
  recipient.notify_settings = {
    ...recipient.notify_settings,
    lesson_notification_times: ["07:00", "09:10", "11:00", "13:15"],
  };
  const calls: Array<{ body: string; title: string | null }> = [];
  const fetcher: NtfyFetch = async (_url, init) => {
    calls.push({ body: String(init?.body), title: new Headers(init?.headers).get("Title") });
    return new Response("", { status: 200 });
  };
  const eventKeys = new Set<string>();
  const appliedAt = new Map<string, Date | undefined>();
  const store: NotificationStore = {
    notificationRecipients: () => [recipient],
    markDeliveryOnce: (_id, key, appliesAt) => {
      if (eventKeys.has(key)) return false;
      eventKeys.add(key);
      appliedAt.set(key, appliesAt);
      return true;
    },
    forgetDelivery: (_id, key) => { eventKeys.delete(key); },
    deliveryDeletionCandidates: () => [],
    markDeliveryDeleted: () => undefined,
    getCalendarEvents: () => [],
    isCalendarEventCompleted: () => false,
  };
  const plan: Plan = {
    datum: new Date(2026, 8, 10), freieTage: [],
    zeitplan: { 1: ["07:45", "09:15"], 3: ["09:35", "11:05"] },
    klassen: { "11": { stunden: {
      3: [{ fach: "MA", räume: ["201"] }],
      4: [{ fach: "EN", räume: ["202"] }],
    } } },
  };
  const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", {
    fetcher, publisherAuth: ["publisher", "password"],
  });
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 9, 10)), 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.some(call => call.body.includes("Heute, 10.09.2026")));
  const next = calls.find(call => call.body.startsWith("Nächster"));
  assert.ok(next);
  assert.match(next.body, /MA in 201/);
  assert.doesNotMatch(next.body, /EN in 202/);
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 9, 11)), 0);
  assert.equal(calls.length, 2);
  assert.equal(appliedAt.get("morning:2026-09-10:class:11")?.getTime(), new Date(2026, 8, 10, 7, 0).getTime());
  assert.equal(appliedAt.get("next:2026-09-10:class:11:2")?.getTime(), new Date(2026, 8, 10, 9, 35).getTime());
});

test("calendar reminders honor event type, ownership, and the 20-minute delivery window", async () => {
  const user = testUser();
  const recipient = testRecipient(user);
  recipient.notify_settings = {
    ...recipient.notify_settings,
    lesson_notifications_enabled: false,
    calendar_notifications_enabled: true,
    calendar_notification_time: "16:00",
    calendar_notification_days_before: 1,
    calendar_notification_types: ["HOMEWORK"],
  };
  let event: CalendarEvent = {
    id: "event-1", title: "Test", date: "2026-09-11", course_id: "ALLGEMEIN",
    event_type: "HOMEWORK", description: "", author: "alice",
  };
  const calls: RequestInit[] = [];
  const fetcher: NtfyFetch = async (_url, init) => {
    calls.push(init ?? {});
    return new Response("", { status: 200 });
  };
  const store: NotificationStore = {
    getNotificationRecipients: async () => [recipient],
    markDeliveryOnce: async () => true,
    forgetDelivery: async () => undefined,
    deliveryDeletionCandidates: async () => [],
    markDeliveryDeleted: async () => undefined,
    getCalendarEvents: async () => [event],
    isCalendarEventCompleted: async () => false,
  };
  const plan: Plan = { datum: new Date(2026, 8, 10), freieTage: [], klassen: {} };
  const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", { fetcher });
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 16, 0)), 1);
  assert.equal(calls.length, 1);
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 16, 21)), 0);
  assert.equal(calls.length, 1);

  event = { ...event, course_id: "NOT-SUBSCRIBED" };
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 16, 5)), 0);
  recipient.user = { ...user, vp_only: true };
  event = { ...event, course_id: "ALLGEMEIN" };
  assert.equal(await notifier.pollOnce(plan, new Date(2026, 8, 10, 16, 5)), 0);
});

test("async delivery cleanup queries the 200-row window and marks missing notifications deleted", async () => {
  const user = testUser();
  let queriedLimit = 0;
  let queriedCutoff = 0;
  const marked: string[] = [];
  let requestUrl = "";
  const store: NotificationStore = {
    notificationRecipients: async () => [],
    markDeliveryOnce: async () => true,
    forgetDelivery: async () => undefined,
    deliveryDeletionCandidates: async (cutoff, limit) => {
      queriedLimit = limit ?? 0;
      queriedCutoff = cutoff.getTime();
      return [[user, "morning:2026-09-10:class:11"]];
    },
    markDeliveryDeleted: async (_userId, eventKey) => { marked.push(eventKey); },
    getCalendarEvents: async () => [],
    isCalendarEventCompleted: async () => false,
  };
  const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", {
    cacheFile: null,
    fetcher: async url => {
      requestUrl = url;
      return new Response("", { status: 404 });
    },
  });
  const now = new Date(2026, 8, 11, 12);
  assert.equal(await notifier.deleteExpiredClientNotifications(now), 1);
  assert.equal(queriedLimit, 200);
  assert.equal(queriedCutoff, now.getTime() - 12 * 60 * 60 * 1000);
  assert.deepEqual(marked, ["morning:2026-09-10:class:11"]);
  assert.match(requestUrl, /vpmobil-secret-topic\/vprintfy-/);
});

test("expired notifications are removed from the ntfy server cache while delete tombstones stay", async () => {
  const user = testUser();
  const eventKey = "next:2026-09-10:class:11:2";
  const sequenceId = `vprintfy-${createHash("sha256").update(`${user.id}:${eventKey}`).digest("hex").slice(0, 32)}`;
  const directory = await mkdtemp(join(tmpdir(), "calle-ntfy-cache-"));
  const cacheFile = join(directory, "cache.db");
  let cache = new DatabaseSync(cacheFile);
  cache.exec("CREATE TABLE messages(topic TEXT NOT NULL, sequence_id TEXT NOT NULL, event TEXT NOT NULL)");
  cache.prepare("INSERT INTO messages(topic,sequence_id,event) VALUES(?,?,?)").run(user.ntfy_topic, sequenceId, "message");
  cache.prepare("INSERT INTO messages(topic,sequence_id,event) VALUES(?,?,?)").run(user.ntfy_topic, sequenceId, "message_delete");
  cache.close();
  const marked: string[] = [];
  const store: NotificationStore = {
    notificationRecipients: async () => [],
    markDeliveryOnce: async () => true,
    forgetDelivery: async () => undefined,
    deliveryDeletionCandidates: async () => [[user, eventKey]],
    markDeliveryDeleted: async (_userId, key) => { marked.push(key); },
    getCalendarEvents: async () => [],
    isCalendarEventCompleted: async () => false,
  };
  let requestMethod = "";
  let requestUrl = "";
  try {
    const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", {
      cacheFile,
      fetcher: async (url, init) => {
        requestUrl = url;
        requestMethod = init?.method ?? "";
        return new Response("", { status: 200 });
      },
    });
    assert.equal(await notifier.deleteExpiredClientNotifications(new Date(2026, 8, 11)), 1);
    assert.equal(requestMethod, "DELETE");
    assert.match(requestUrl, /vpmobil-secret-topic\/vprintfy-/);
    assert.deepEqual(marked, [eventKey]);
    cache = new DatabaseSync(cacheFile);
    const rows = cache.prepare("SELECT event FROM messages WHERE sequence_id=?").all(sequenceId) as Array<{ event: string }>;
    assert.deepEqual(rows.map(row => row.event), ["message_delete"]);
  } finally {
    try { cache.close(); } catch { /* Already closed. */ }
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy delivery keys infer the notification's applicability time", () => {
  assert.equal(notificationAppliesAtFromEventKey("morning:2026-09-11:day-before:class:11")?.getTime(), new Date(2026, 8, 11, 7, 0).getTime());
  assert.equal(notificationAppliesAtFromEventKey("next:2026-09-10:class:11:2")?.getTime(), new Date(2026, 8, 10, 9, 35).getTime());
  assert.equal(notificationAppliesAtFromEventKey("publication:2026-09-10:class:11:hash")?.getTime(), new Date(2026, 8, 10, 7, 45).getTime());
  assert.equal(notificationAppliesAtFromEventKey("calendar:event-1:2026-09-11:1:16:00")?.getTime(), new Date(2026, 8, 11, 0, 0).getTime());
  assert.equal(notificationAppliesAtFromEventKey("calendar:event-1"), null);
});

test("morning and calendar notifications store the time they apply to, not the send time", async () => {
  const user = testUser();
  const recipient = testRecipient(user);
  recipient.notify_settings = {
    ...recipient.notify_settings,
    lesson_notification_times: ["07:00", "09:10", "11:00", "13:15"],
    daily_summary_day_before: true,
    calendar_notifications_enabled: true,
    calendar_notification_time: "16:00",
    calendar_notification_days_before: 1,
    calendar_notification_types: ["HOMEWORK"],
  };
  const appliedAt = new Map<string, Date | undefined>();
  const store: NotificationStore = {
    notificationRecipients: async () => [recipient],
    markDeliveryOnce: async (_id, key, appliesAt) => { appliedAt.set(key, appliesAt); return true; },
    forgetDelivery: async () => undefined,
    deliveryDeletionCandidates: async () => [],
    markDeliveryDeleted: async () => undefined,
    getCalendarEvents: async () => [{
      id: "event-1", title: "Test", date: "2026-09-11", start_time: "08:30",
      course_id: "ALLGEMEIN", event_type: "HOMEWORK",
    }],
    isCalendarEventCompleted: async () => false,
  };
  const plan: Plan = {
    datum: new Date(2026, 8, 10), freieTage: [],
    zeitplan: { 1: ["07:45", "09:15"] },
    klassen: { "11": { stunden: { 1: [{ fach: "MA", räume: ["201"] }] } } },
  };
  const dayBeforePlan: Plan = {
    datum: new Date(2026, 8, 11), freieTage: [],
    zeitplan: { 1: ["07:45", "09:15"] },
    klassen: { "11": { stunden: { 1: [{ fach: "MA", räume: ["201"] }] } } },
  };
  const notifier = new SubscriptionNotifier(store, "http://ntfy.internal", {
    fetcher: async () => new Response("", { status: 200 }),
    publisherAuth: ["publisher", "password"],
  });
  await notifier.pollOnce(plan, new Date(2026, 8, 10, 16, 0), { dayBeforePlan, freeDates: new Set() });
  assert.equal(appliedAt.get("morning:2026-09-11:day-before:class:11")?.getTime(), new Date(2026, 8, 11, 7, 0).getTime());
  assert.equal(appliedAt.get("calendar:event-1:2026-09-11:1:16:00")?.getTime(), new Date(2026, 8, 11, 8, 30).getTime());
});

test("update polling preserves cache fallback and notifies only for newer remote plans", async () => {
  const cached: Plan = { datum: new Date(2026, 8, 10) };
  const remote: Plan = { datum: new Date(2026, 8, 10), zeitstempel: new Date(2026, 8, 10, 9) };
  const logs: string[] = [];
  const saved: Plan[] = [];
  const calls: string[] = [];
  const adapter: VpDataAdapter = {
    log: message => logs.push(message),
    cleanupCache: () => undefined,
    loadPlanFromCache: () => cached,
    fetchPlanFromVpMobil: async () => remote,
    isRemotePlanNewer: () => true,
    savePlanToCache: (_date, plan) => { saved.push(plan); },
    isNotFound: error => error instanceof Error && error.name === "ResourceNotFound",
    isUnauthorized: error => error instanceof Error && error.name === "Unauthorized",
  };
  await lookForUpdate(new Date(2026, 8, 10), adapter, {
    env: { NTFY_INTERNAL_URL: "https://push.invalid", NTFY_TOPIC: "all-users" },
    fetcher: async (url, init) => {
      calls.push(`${url}:${String(init?.body)}`);
      return new Response("", { status: 200 });
    },
  });
  assert.deepEqual(saved, [remote]);
  assert.deepEqual(calls, ["https://push.invalid/all-users:Neuer Plan verfügbar!"]);
  assert.ok(logs.some(message => message.includes("Send notification to all")));

  adapter.fetchPlanFromVpMobil = async () => { throw Object.assign(new Error("offline"), { name: "TimeoutError" }); };
  logs.length = 0;
  await lookForUpdate(new Date(2026, 8, 10), adapter);
  assert.ok(logs.some(message => message.includes("Nutze vorhandenen Cache")));
});

test("user synchronization ensures the publisher before provisioning every reader", async () => {
  const user = testUser();
  const events: string[] = [];
  const result = await syncUsers(
    { notificationRecipients: () => [testRecipient(user)] },
    {
      ensureServerPublisher: async () => { events.push("publisher"); },
      ensureReaderCredentials: async (topic, username, password) => {
        events.push(`${topic}:${username}:${password}`);
      },
    } as unknown as NtfyService,
  );
  assert.equal(result, 1);
  assert.deepEqual(events, ["publisher", "vpmobil-secret-topic:alice_ntfy:user-secret-password"]);
});

test("admin create-user provisions credentials and rolls them back if account creation fails", async () => {
  const events: string[] = [];
  const user = testUser();
  const dependencies: AdminDependencies = {
    root: ".",
    store: () => ({
      createUser: async (username, pin, className, credentials) => {
        events.push(`create:${username}:${pin}:${className}:${credentials.ntfy_topic}`);
        return user;
      },
      setPin: async () => undefined,
      setActive: async () => undefined,
      getUser: async () => user,
      deleteUser: async () => undefined,
      getSubjects: async () => new Set<string>(),
    }),
    service: () => ({
      ensureRunning: async () => { events.push("running"); },
      createReader: async () => ["vpmobil-secret-topic", "alice_ntfy", "user-secret-password"],
      deleteReader: async username => { events.push(`delete:${username}`); },
      internalUrl: "http://ntfy",
    } as unknown as NtfyService),
    fetchPlan: async () => ({}) as Plan,
    notifier: () => { throw new Error("not used"); },
    maybeDelegate: (script, args) => { events.push(`delegate:${script}:${args[0]}`); },
    promptPin: async () => "1234",
    output: message => { events.push(`output:${message}`); },
  };
  await runAdmin(["create-user", "alice", "--class", "11"], dependencies);
  assert.deepEqual(events.slice(0, 3), [
    "delegate:server/vp/admin.ts:create-user",
    "running",
    "create:alice:1234:11:vpmobil-secret-topic",
  ]);
  assert.ok(events[3].startsWith("output:Nutzer alice"));

  events.length = 0;
  const failed = {
    ...dependencies,
    store: () => ({
      createUser: async () => { throw new Error("database down"); },
      setPin: async () => undefined,
      setActive: async () => undefined,
      getUser: async () => user,
      deleteUser: async () => undefined,
      getSubjects: async () => new Set<string>(),
    }),
  };
  await assert.rejects(runAdmin(["create-user", "alice", "--class", "11", "--pin", "1234"], failed), /database down/);
  assert.deepEqual(events, ["delegate:server/vp/admin.ts:create-user", "running", "delete:alice_ntfy"]);
});
