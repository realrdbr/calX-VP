import 'dotenv/config';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { AccountStore } from './accounts.ts';
import { startVpServer, type VPData, type VPDependencies, type VPPageRenderers, type VPStore, type VPUser } from './app.ts';
import { PlanDataService, ALL_ROOMS, find_occupied_rooms_in_plan, set_all_rooms, toPageCompatiblePlan } from './data.ts';
import { addDays, dateIso, renderVpHtmlResponse } from './pages/web-utils.ts';
import { renderLogin, renderRequiredPin, renderSubscriptions } from './pages/account-page.ts';
import { renderPlanPage } from './pages/plan-page.ts';
import { renderTeacherPage } from './pages/teacher-page.ts';
import {
  renderRoomsPage, describeRoomPlan, getRoomPlanVersion,
} from './pages/rooms-page.ts';
import { roomCategorySetsFromEnv, type FreeRoomDetail } from './roomCategories.ts';
import { loadRoomScheduleData, renderRoomSchedulePage } from './pages/room-schedule-page.ts';
import { renderLegalPage } from './pages/legal.ts';
import { getWeekVersion } from './pages/plan-page.ts';
import { refresh_school_weeks, school_week, adjacent_school_week, is_instructional_week } from './schoolCalendar.ts';
import { SubscriptionNotifier, availableClassNamesFromPlans, availableTeacherNamesFromPlans, subjectKey, subjectOptionsFromPlans } from './subscriptions.ts';
import { NtfyService } from './service.ts';
import { resolveNtfyCacheFile } from './ntfyCache.ts';
import { maybeDelegateToAppContainer } from './cliRuntime.ts';
import { runAdmin } from './admin.ts';
import { runSyncUsers } from './syncUsers.ts';
import type { NotificationStore, Plan, User as NotificationUser } from './types.ts';
import type { PageCompatiblePlan } from './data.ts';
import type { TimetablePlan, WeekPlans } from './pages/schedule-utils.ts';

function databaseUrl(env: NodeJS.ProcessEnv): string | null {
  const configured = env.APP_DATABASE_URL?.trim();
  if (configured) return configured;
  if (!env.DB_HOST || !env.DB_USER || !env.DB_NAME) return null;
  const user = encodeURIComponent(env.DB_USER);
  const password = encodeURIComponent(env.DB_PASSWORD ?? '');
  const database = encodeURIComponent(env.DB_NAME);
  return `mariadb://${user}:${password}@${env.DB_HOST}:${env.DB_PORT || '3306'}/${database}`;
}

async function buildStore(env: NodeJS.ProcessEnv): Promise<AccountStore> {
  const url = databaseUrl(env);
  if (!url) return AccountStore.create(env.APP_DATABASE || 'data/vpmobil.sqlite3', env.APP_ENCRYPTION_KEY ?? '');

  const retries = positiveInteger(env.DB_CONNECT_RETRIES, 20);
  const waitSeconds = positiveInteger(env.DB_CONNECT_WAIT_SECONDS, 2);
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await AccountStore.create(url, env.APP_ENCRYPTION_KEY ?? '');
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      console.warn(`[vp] Datenbankverbindung noch nicht bereit (${attempt}/${retries}); erneuter Versuch in ${waitSeconds}s.`);
      await delay(waitSeconds * 1000);
    }
  }
  throw new Error('Datenbankverbindung fehlgeschlagen.', { cause: lastError });
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('Datenbank-Wartezeit und Wiederholungsanzahl müssen positive Ganzzahlen sein.');
  return parsed;
}

function weekPlans(value: unknown): WeekPlans {
  if (value instanceof Map || (value !== null && typeof value === 'object' && !Array.isArray(value))) return value as WeekPlans;
  throw new TypeError('Expected a week-plan map or record.');
}

function planList(value: unknown): Array<Plan | null> {
  if (Array.isArray(value)) return value as Array<Plan | null>;
  if (value instanceof Map) return [...value.values()] as Array<Plan | null>;
  throw new TypeError('Expected a plan list.');
}

function pagePlan(value: unknown): PageCompatiblePlan {
  return toPageCompatiblePlan(value) as PageCompatiblePlan;
}

function asDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function createStoreAdapter(accountStore: AccountStore): VPStore {
  const recordToMap = (values: Record<string, Set<string>>) => new Map(Object.entries(values));
  return {
    isAdmin: username => accountStore.isAdmin(username),
    getSession: token => accountStore.getSession(token),
    getUserFeatures: username => accountStore.getUserFeatures(username),
    ipLockRemainingSeconds: ip => accountStore.ipLockRemainingSeconds(ip),
    async getLoginIdentity(username) {
      const identity = await accountStore.getLoginIdentity(username);
      return [identity.username, identity.pin_required];
    },
    recordFailedLoginAttempt: (username, ip) => accountStore.recordFailedLoginAttempt(username, ip),
    authenticate: (username, pin, ip) => accountStore.authenticate(username, pin, ip),
    createSession: userId => accountStore.createSession(userId),
    deleteSession: token => accountStore.deleteSession(token),
    deleteUserSessions: username => accountStore.deleteUserSessions(username),
    acknowledgeInfo: username => accountStore.acknowledgeInfo(username),
    changeVpOnlyPin: (username, pin) => accountStore.changeVpOnlyPin(username, pin),
    saveVpDisplayPreferences: (username, preferences) => accountStore.saveVpDisplayPreferences(username, preferences),
    setRequiredCalendarPin: (username, pin) => accountStore.setRequiredCalendarPin(username, pin),
    getCalendarEventTypes: username => accountStore.getCalendarEventTypes(username),
    getSelectedClasses: (userId, defaultClass) => accountStore.getSelectedClasses(userId, defaultClass),
    getSelectedTeachers: userId => accountStore.getSelectedTeachers(userId),
    getSubjectSelections: userId => accountStore.getSubjectSelections(userId),
    getSavedPlanFilters: userId => accountStore.getSavedPlanFilters(userId),
    savePlanFilter: (userId, filter) => accountStore.savePlanFilter(userId, filter),
    deletePlanFilter: (userId, name) => accountStore.deletePlanFilter(userId, name),
    getStandardPlanColors: (userId, className) => accountStore.getStandardPlanColors(userId, className),
    saveStandardPlanColors: (userId, className, colors) => accountStore.saveStandardPlanColors(userId, className, colors),
    getCalendarCourseIds: username => accountStore.getCalendarCourseIds(username),
    getCalendarCourseColors: username => accountStore.getCalendarCourseColors(username),
    loadNotifySettings: userId => accountStore.loadNotifySettings(userId),
    infoAcknowledged: username => accountStore.infoAcknowledged(username),
    replaceSubjects: (userId, subjects) => accountStore.replaceSubjects(userId, recordToMap(subjects)),
    replaceCalendarCourseIds: (username, courseIds) => accountStore.replaceCalendarCourseIds(username, courseIds),
    saveSubscriptionPreferences: (userId, classes, subjects, settings, teachers) =>
      accountStore.saveSubscriptionPreferences(userId, classes, recordToMap(subjects), settings, teachers),
  };
}

function validRoomList(value: unknown): number[] {
  if (!Array.isArray(value) || value.some(room => typeof room !== 'number' || !Number.isFinite(room))) {
    throw new TypeError('Expected free-room results to be a list of numbers.');
  }
  return value;
}

function createPageRenderers(env: NodeJS.ProcessEnv, basePath = ''): VPPageRenderers {
  const roomQuality = roomCategorySetsFromEnv(env);
  return {
    renderLogin: options => renderLogin(options.error, {
      username: options.username,
      pinStep: options.pin_step,
      lockedSeconds: options.locked_seconds,
      showCalendarLink: env.CALENDAR_APP_ENABLED !== 'false',
    }),
    renderSubscriptions: options => renderSubscriptions(
      options.user,
      options.class_options,
      options.selected_classes,
      options.subject_options_by_class,
      options.selected_subjects_by_class,
      options.settings,
      options.event_type_options,
      options.csrf_token,
      options.ntfy_public_url,
      {
        saved: options.saved,
        error: options.error,
        testSent: options.test_sent,
        teacherOptions: options.teacher_options,
        selectedTeachers: options.selected_teachers,
        canChangePin: options.can_change_pin,
        forcePinChange: options.force_pin_change,
        isAdmin: options.is_admin,
        adminMode: options.admin_mode,
        adminModeExpiresAt: options.admin_mode_expires_at,
        sessionUsername: options.session_username,
        showCalendarLink: env.CALENDAR_APP_ENABLED !== 'false',
      },
    ),
    renderRequiredPin: (session, error) => renderRequiredPin(session, error),
    renderPlanPage: (week, selectedClass, selectedSubjects, options) => renderPlanPage(week, {
      selectedClass,
      selectedSubjects,
      filtersActive: options.filters_active,
      blockMode: options.block_mode,
      logoutCsrfToken: options.logout_csrf_token,
      canChangePin: options.can_change_pin,
      forcePinChange: options.force_pin_change,
      isAdmin: options.is_admin,
      adminMode: options.admin_mode,
      adminModeExpiresAt: options.admin_mode_expires_at,
      sessionUsername: options.session_username,
      errorMessage: options.error_message,
      pinModalError: options.pin_modal_error,
      pinModalChanged: options.pin_modal_changed,
      selectedSubjectKeys: options.selected_subject_keys,
      savedFilters: options.saved_filters,
      activeFilterName: options.active_filter_name,
      showFilterPresets: options.show_filter_presets,
      data: options.data ? {
        weekPlans: weekPlans(options.data.weekPlans),
        cataloguePlans: options.data.cataloguePlans as Array<TimetablePlan | null> | undefined,
        normalWeekFor: options.data.normalWeekFor
          ? date => {
            const normalWeek = options.data!.normalWeekFor!(date);
            return normalWeek == null ? undefined : weekPlans(normalWeek);
          }
          : undefined,
      } : undefined,
    }),
    renderTeacherPage: (week, teacher, options) => renderTeacherPage(week, teacher, {
      blockMode: options.block_mode,
      logoutCsrfToken: options.logout_csrf_token,
      canChangePin: options.can_change_pin,
      forcePinChange: options.force_pin_change,
      isAdmin: options.is_admin,
      adminMode: options.admin_mode,
      adminModeExpiresAt: options.admin_mode_expires_at,
      sessionUsername: options.session_username,
      errorMessage: options.error_message,
      data: options.data ? {
        weekPlans: weekPlans(options.data.weekPlans),
        nextWeekPlans: weekPlans(options.data.nextWeekPlans),
        cataloguePlans: options.data.cataloguePlans as Array<TimetablePlan | null> | undefined,
        normalWeekFor: options.data.normalWeekFor
          ? date => {
            const normalWeek = options.data!.normalWeekFor!(date);
            return normalWeek == null ? undefined : weekPlans(normalWeek);
          }
          : undefined,
      } : undefined,
    }),
    renderRoomsPage: (date, hour, freeRooms, options) => renderRoomsPage(date, hour, {
      freeRooms: freeRooms === null ? null : validRoomList(freeRooms),
      loading: options.loading,
      planVersion: options.plan_version,
      planDescription: options.plan_description,
      logoutCsrfToken: options.logout_csrf_token,
      canChangePin: options.can_change_pin,
      forcePinChange: options.force_pin_change,
      isAdmin: options.is_admin,
      adminMode: options.admin_mode,
      adminModeExpiresAt: options.admin_mode_expires_at,
      sessionUsername: options.session_username,
      errorMessage: options.error_message,
      freeRoomDetails: options.free_room_details as readonly FreeRoomDetail[] | null | undefined,
      ...roomQuality,
    }),
    renderRoomSchedulePage: (week, room, options) => renderRoomSchedulePage(week, room, {
      blockMode: options.block_mode,
      logoutCsrfToken: options.logout_csrf_token,
      canChangePin: options.can_change_pin,
      forcePinChange: options.force_pin_change,
      isAdmin: options.is_admin,
      adminMode: options.admin_mode,
      adminModeExpiresAt: options.admin_mode_expires_at,
      sessionUsername: options.session_username,
      errorMessage: options.error_message,
      data: {
        weekPlans: weekPlans(options.data?.weekPlans),
        nextWeekPlans: weekPlans(options.data?.nextWeekPlans),
        officialWeeklyPlans: options.data?.officialWeeklyPlans as WeekPlans[] | undefined,
        subjectCatalogPlans: options.data?.subjectCatalogPlans as Array<TimetablePlan | null> | undefined,
        missingWeekData: options.data?.missingWeekData,
      },
    }),
    renderLegalPage: options => renderLegalPage({
      imprint: options.imprint,
      infoAckRequired: options.info_ack_required,
      infoCsrfToken: options.info_csrf_token,
    }),
    renderHtmlResponse: (html, options) =>
      renderVpHtmlResponse(options.path, html, { nonce: options.nonce, basePath: options.basePath ?? basePath }).body,
  };
}

function createDataAdapter(service: PlanDataService, env: NodeJS.ProcessEnv): VPData {
  const backgroundSchoolRefresh = () => refresh_school_weeks(
    env.SCHULNUMMER ?? '',
    env.BENUTZERNAME ?? '',
    env.PASSWORT ?? '',
    env.VPMOBIL_CACHE_DIR ?? '.vp_cache',
    { background: true },
  );
  const getWeek = (date: Date) => service.get_week_plans_for_page(dateIso(date));
  const getCachedWeek = (date: Date) => service.get_week_plans_cached_for_page(dateIso(date));
  const getCatalog = () => service.get_subject_catalog_plans();
  const getCatalogCache = () => service.get_subject_catalog_plans_for_page();
  const normalWeekFor = (date: Date) => service.get_normal_week_for(dateIso(date));
  return {
    refreshSchoolWeeks: backgroundSchoolRefresh,
    schoolWeek: date => asDate(school_week(dateIso(date))),
    adjacentSchoolWeek: (date, direction) => asDate(adjacent_school_week(dateIso(date), direction)),
    getWeekPlansForPage: getWeek,
    getWeekVersion: plans => getWeekVersion(weekPlans(plans)),
    getSubjectCatalogPlans: getCatalog,
    getSubjectCatalogPlansForPage: getCatalogCache,
    getNormalWeekFor: normalWeekFor,
    loadPlanPageData: async week => ({ weekPlans: await getWeek(week), normalWeekFor }),
    async loadTeacherPageData(week) {
      const current = asDate(school_week(dateIso(week)));
      const next = asDate(adjacent_school_week(dateIso(current), 1));
      const [currentPlans, nextPlans, catalog] = await Promise.all([
        getWeek(current),
        getCachedWeek(next),
        getCatalogCache(),
      ]);
      return {
        weekPlans: currentPlans,
        nextWeekPlans: nextPlans,
        cataloguePlans: catalog,
        normalWeekFor,
      };
    },
    async loadRoomSchedulePageData(week) {
      const current = asDate(school_week(dateIso(week)));
      return loadRoomScheduleData(current, {
        getWeekPlans: getWeek,
        getCachedWeekPlans: getCachedWeek,
        getOfficialWeeklyPlans: async date => await service.get_cached_official_weekly_plans_for_page(dateIso(date)) ?? null,
        getSubjectCatalogPlans: getCatalogCache,
      });
    },
    availableClasses: plans => availableClassNamesFromPlans(planList(plans)),
    availableTeachers: plans => availableTeacherNamesFromPlans(planList(plans)),
    subjectOptions: (plans, className) => subjectOptionsFromPlans(planList(plans), className),
    subjectKey: value => subjectKey(value) ?? '',
    getRoomPlanForPage: (date, options) => service.get_room_plan_for_page(dateIso(date), options?.refresh ?? true),
    getRoomPlanError: date => service.get_room_plan_error(dateIso(date)),
    getRoomPlanVersion: (plan, date) => getRoomPlanVersion(
      plan as PageCompatiblePlan | null,
      date,
      (value, period) => find_occupied_rooms_in_plan(value, period, ALL_ROOMS),
    ),
    getFreeRooms: (plan, date, hour) => {
      if (!plan || typeof plan !== 'object') throw new TypeError('A room plan is required to calculate free rooms.');
      return service.get_free_rooms_cached(dateIso(date), hour, plan);
    },
    describeRoomPlan: plan => describeRoomPlan(plan as PageCompatiblePlan | null),
    getCachedPlanForWorker: date => service.get_cached_plan_for_worker(dateIso(date)),
    getKnownFreeSchoolDates: () => service.get_known_free_school_dates(),
    isInstructionalWeek: date => is_instructional_week(dateIso(date)),
  };
}

function createWorker(
  accountStore: AccountStore,
  data: PlanDataService,
  notifier: SubscriptionNotifier,
  env: NodeJS.ProcessEnv,
): { run(signal: AbortSignal): Promise<void> } {
  const intervalSeconds = Math.max(15, positiveInteger(env.NOTIFICATION_INTERVAL_SECONDS, 60));
  let heartbeatAt = 0;
  let logCleanupAt = 0;
  let sessionCleanupAt = performance.now() + 3_600_000;
  let freeRoomWarmAt = performance.now() + 600_000;
  const timeZone = env.APP_TIMEZONE || 'Europe/Berlin';
  new Intl.DateTimeFormat('en', { timeZone }).format(new Date());

  return {
    async run(signal) {
      emit('ntfy.worker_started', {
        interval_seconds: intervalSeconds,
        timezone: timeZone,
        internal_endpoint: endpoint(notifier.ntfyUrl),
        public_endpoint: endpoint(env.NTFY_PUBLIC_URL ?? ''),
        behind_proxy: env.NTFY_BEHIND_PROXY ?? 'false',
      });
      try {
        await refresh_school_weeks(
          env.SCHULNUMMER ?? '',
          env.BENUTZERNAME ?? '',
          env.PASSWORT ?? '',
          env.VPMOBIL_CACHE_DIR ?? '.vp_cache',
          { background: true },
        );
        await data.get_subject_catalog_plans();
      } catch (error) {
        console.error('[ntfy] Schulkalender-/Kursdaten konnten nicht vorab geladen werden.', error);
      }

      while (!signal.aborted) {
        const started = performance.now();
        try {
          if (started >= logCleanupAt) {
            await accountStore.deleteExpiredLoginAttempts();
            logCleanupAt = started + 3_600_000;
          }
          if (started >= sessionCleanupAt) {
            await accountStore.deleteExpiredSessions();
            sessionCleanupAt = started + 3_600_000;
          }
          if (started >= freeRoomWarmAt) {
            freeRoomWarmAt = started + 600_000;
            void data.warm_free_room_caches_in_background().catch(error => {
              console.warn('[vp-data] Freie-Räume-Cache konnte nicht vorbereitet werden:', error);
            });
          }
          const now = new Date();
          const today = dateIso(now);
          const weekday = now.getDay();
          const nextDays = weekday === 5 ? 3 : weekday === 6 ? 2 : 1;
          const nextDate = addDays(now, nextDays);
          const [plan, nextPlan] = await Promise.all([
            data.get_cached_plan_for_page(today),
            data.get_cached_plan_for_page(dateIso(nextDate)),
          ]);
          const freeDates = data.get_known_free_school_dates();
          const schoolWeekStatus = is_instructional_week(today);
          const summarySchoolWeekStatus = is_instructional_week(dateIso(nextDate));
          const currentPlan = plan ? notificationPlan(plan) : { datum: asDate(today), zeitstempel: null, zeitplan: {}, klassen: {} };
          const tomorrowPlan = nextPlan
            ? notificationPlan(nextPlan)
            : { datum: asDate(dateIso(nextDate)), zeitstempel: null, zeitplan: {}, klassen: {} };
          const localNow = new Date();
          const sent = await notifier.pollOnce(currentPlan, localNow, {
            dayBeforePlan: tomorrowPlan,
            freeDates: freeDates ?? null,
            schoolWeekStatus,
            summarySchoolWeekStatus,
          });
          const deleted = await notifier.deleteExpiredClientNotifications(localNow);
          if (deleted) console.log(`[ntfy] ${deleted} abgelaufene ntfy-Benachrichtigung(en) auf Server und in Clients gelöscht.`);
          if (started >= heartbeatAt) {
            emit('ntfy.worker_heartbeat', {
              local_now: localNow.toISOString(),
              plan_date: currentPlan.datum ? dateIso(new Date(currentPlan.datum)) : today,
              plan_classes: Object.keys(currentPlan.klassen ?? {}).length,
              plan_updated: currentPlan.zeitstempel ? String(currentPlan.zeitstempel) : null,
              free_dates_known: freeDates !== null,
              school_week_known: schoolWeekStatus !== null,
              instructional_week: schoolWeekStatus,
              sent,
              failed: notifier.deliveryErrors.length,
            });
            heartbeatAt = started + 900_000;
          }
          if (sent) console.log(`[ntfy] ${sent} persönliche Benachrichtigung(en) gesendet.`);
          for (const error of notifier.deliveryErrors) console.error('[ntfy] Versand fehlgeschlagen; nächster Versuch folgt:', error);
        } catch (error) {
          emit('ntfy.worker_failed', { error_name: error instanceof Error ? error.name : 'UnknownError' }, 'ERROR');
        }
        const elapsed = performance.now() - started;
        if (elapsed > intervalSeconds * 1000) {
          emit('ntfy.worker_slow', { duration_seconds: Number((elapsed / 1000).toFixed(2)), interval_seconds: intervalSeconds }, 'WARN');
        }
        await delay(Math.max(1, intervalSeconds * 1000 - elapsed), undefined, { signal }).catch(error => {
          if (!signal.aborted) throw error;
        });
      }
    },
  };
}

function endpoint(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

export async function createVpDependencies(
  env: NodeJS.ProcessEnv = process.env,
  options: { basePath?: string } = {},
): Promise<VPDependencies> {
  configureTimeZone(env);
  set_all_rooms(ALL_ROOMS);
  const store = await buildStore(env);
  const planData = new PlanDataService({
    cacheDir: env.VPMOBIL_CACHE_DIR ?? '.vp_cache',
    logger: message => console.warn(`[vp-data] ${message}`),
  });
  const ntfyService = new NtfyService({ root: process.cwd(), env });
  const subscriptionNotifier = new SubscriptionNotifier(store as NotificationStore, ntfyService.internalUrl, {
    cacheFile: resolveNtfyCacheFile(env, process.cwd()),
  });
  const notifier = {
    ensureReaderCredentials: (user: VPUser) =>
      ntfyService.ensureReaderCredentials(user.ntfy_topic, user.ntfy_username, user.ntfy_password),
    sendUserTest: (user: VPUser) => subscriptionNotifier.sendUserTest(user as NotificationUser),
  };
  const baseFeatureEnabled = env.VP_APP_ENABLED !== 'false' || env.CALENDAR_APP_ENABLED !== 'false';
  const notificationsEnabled = baseFeatureEnabled && env.NOTIFY_APP_ENABLED !== 'false';
  const lifecycle = {
    initialize: () => notificationsEnabled ? ntfyService.ensureRunning() : Promise.resolve(),
    warmPageCachesFromDisk: () => { planData.warm_page_caches_from_disk(); },
    warmFreeRoomResultsFromCache: async () => { await planData.warm_free_room_caches_in_background(); },
    notificationWorker: notificationsEnabled ? createWorker(store, planData, subscriptionNotifier, env) : undefined,
    onWorkerError: (error: unknown) => console.error('[ntfy] Worker beendet:', error),
    close: () => store.close(),
  };
  const dependencies: VPDependencies = {
    store: createStoreAdapter(store),
    pages: createPageRenderers(env, options.basePath),
    data: createDataAdapter(planData, env),
    notifier,
    lifecycle,
    rootDir: process.cwd(),
    env,
    basePath: options.basePath,
    logError: error => console.error('[vp] Anfrage fehlgeschlagen:', error),
  };
  return dependencies;
}

async function runServer(env: NodeJS.ProcessEnv): Promise<void> {
  await startVpServer(await createVpDependencies(env));
}

async function runCli(args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const [command, ...rest] = args;
  if (!command || command === 'serve') return runServer(env);
  if (command === 'admin') {
    maybeDelegateToAppContainer([...args]);
    const store = await buildStore(env);
    const service = new NtfyService({ root: process.cwd(), env });
    try {
      await runAdmin(rest, {
        root: process.cwd(),
        store: () => store,
        service: () => service,
        fetchPlan: date => planDataForCli(env, date),
        notifier: (userStore, ntfyUrl) => new SubscriptionNotifier(userStore as AccountStore, ntfyUrl),
      });
    } finally {
      await store.close();
    }
    return;
  }
  if (command === 'sync-users') {
    maybeDelegateToAppContainer([...args]);
    const store = await buildStore(env);
    const service = new NtfyService({ root: process.cwd(), env });
    try {
      await runSyncUsers({ buildStore: () => store as NotificationStore, createService: () => service });
    } finally {
      await store.close();
    }
    return;
  }
  if (command === '--help' || command === '-h') {
    console.log('Usage: main.ts [serve|admin COMMAND|sync-users]');
    return;
  }
  throw new Error(`Unknown VP command: ${command}`);
}

async function planDataForCli(env: NodeJS.ProcessEnv, date: Date): Promise<Plan> {
  const service = new PlanDataService({
    cacheDir: env.VPMOBIL_CACHE_DIR ?? '.vp_cache',
    logger: message => console.warn(`[vp-data] ${message}`),
  });
  return notificationPlan(await service.get_plan_for_page(dateIso(date)));
}

function notificationPlan(value: PageCompatiblePlan): Plan {
  const date = value.datum instanceof Date
    ? value.datum
    : typeof value.datum === 'string' ? asDate(value.datum.slice(0, 10)) : null;
  const timestamp = value.zeitstempel instanceof Date
    ? value.zeitstempel
    : typeof value.zeitstempel === 'string' ? new Date(value.zeitstempel) : null;
  return { ...value, datum: date, zeitstempel: timestamp };
}

function configureTimeZone(env: NodeJS.ProcessEnv): void {
  const timeZone = env.APP_TIMEZONE || 'Europe/Berlin';
  new Intl.DateTimeFormat('en', { timeZone }).format(new Date());
  process.env.TZ = timeZone;
}

const emit = (event: string, fields: Record<string, unknown>, level?: string): void => {
  const entry = { event, ...fields };
  const line = JSON.stringify(entry);
  if (level === 'ERROR' || level === 'WARN') console.error(line);
  else console.log(line);
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env;
  configureTimeZone(env);
  set_all_rooms(ALL_ROOMS);
  runCli(process.argv.slice(2), env).catch(error => {
    console.error('[vp] Start fehlgeschlagen:', error);
    process.exitCode = 1;
  });
}
