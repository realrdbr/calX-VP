import type { UserFeatures } from '../userFeatures.ts';

export interface Lesson {
  fach?: string | null;
  fachmeta?: string | null;
  räume?: readonly string[];
  periode?: number | null;
  änderung?: boolean;
  ausfall?: boolean;
  kursnummer?: string | number | null;
  info?: string | null;
  lehrer?: readonly string[];
  [key: string]: unknown;
}

export interface Course {
  kürzel?: string | null;
  fach?: string | null;
  lehrer?: string | null;
}

export interface PlanClass {
  stunden?: Record<number, Lesson[]>;
  kurse?: Record<string | number, Course>;
  [key: string]: unknown;
}

export interface Plan {
  datum?: Date | null;
  zeitstempel?: Date | null;
  zeitplan?: Record<number, [Date | null, Date | null] | [string | null, string | null]>;
  klassen?: Record<string, PlanClass>;
  lehrer?: Record<string, PlanClass>;
  unterrichtsfrei?: boolean;
  freieTage?: unknown;
  [key: string]: unknown;
}

export interface User {
  id: number;
  username: string;
  class_name: string;
  active: boolean;
  ntfy_topic: string;
  ntfy_username: string;
  ntfy_password: string;
  vp_only?: boolean;
  features?: UserFeatures;
}

export interface SavedPlanFilter {
  name: string;
  class_name: string;
  subject_keys: readonly string[];
  subject_colors?: Record<string, string>;
}

export interface NotifySettings {
  lesson_notifications_enabled: boolean;
  lesson_notification_times: readonly string[];
  daily_summary_day_before: boolean;
  calendar_notifications_enabled: boolean;
  calendar_notification_time: string;
  calendar_notification_times?: Record<string, string> | null;
  calendar_notification_days_before: number;
  calendar_notification_days_before_by_type?: Record<string, number> | null;
  calendar_notification_types: readonly string[];
}

export interface NotificationRecipient {
  user: User;
  selected_classes: readonly string[];
  subject_selections: Record<string, Set<string>>;
  notify_settings: NotifySettings;
  calendar_courses: Set<string>;
  selected_teachers?: readonly string[];
}

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  course_id?: string | null;
  event_type: string;
  description?: string | null;
  author?: string;
}

export type NotificationRecipientStore =
  | { notificationRecipients(username?: string): Awaitable<NotificationRecipient[]> }
  | { getNotificationRecipients(username?: string): Awaitable<NotificationRecipient[]> };

export interface NotificationStoreOperations {
  markDeliveryOnce(userId: number, eventKey: string, appliesAt?: Date): Awaitable<boolean>;
  forgetDelivery(userId: number, eventKey: string): Awaitable<void>;
  deliveryDeletionCandidates(cutoff: Date, limit?: number): Awaitable<Array<[User, string]>>;
  markDeliveryDeleted(userId: number, eventKey: string): Awaitable<void>;
  getCalendarEvents(username: string): Awaitable<CalendarEvent[]>;
  isCalendarEventCompleted(username: string, eventId: string): Awaitable<boolean>;
}

export type NotificationStore = NotificationRecipientStore & NotificationStoreOperations;

export type Awaitable<T> = T | Promise<T>;

export async function getNotificationRecipients(
  store: NotificationRecipientStore,
  username?: string,
): Promise<NotificationRecipient[]> {
  if ("notificationRecipients" in store) return await store.notificationRecipients(username);
  return await store.getNotificationRecipients(username);
}

export interface NtfyResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  clone(): NtfyResponse;
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface NtfyFetch {
  (url: string, init?: RequestInit): Promise<NtfyResponse>;
}
