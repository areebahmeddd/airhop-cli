// expo-notifications for Node. The node has no notification shade: the chat
// screen shows unread counts and sounds the terminal's bell, and `airhop
// status --json` feeds anything else. Permission reads as denied, so Airhop's
// notification service schedules nothing, and every other call is accepted
// and does nothing.

export enum AndroidImportance {
  UNKNOWN = 0,
  UNSPECIFIED = 1,
  NONE = 2,
  MIN = 3,
  LOW = 4,
  DEFAULT = 5,
  HIGH = 6,
  MAX = 7,
}

export enum AndroidNotificationVisibility {
  UNKNOWN = 0,
  PUBLIC = 1,
  PRIVATE = 2,
  SECRET = 3,
}

export enum SchedulableTriggerInputTypes {
  CALENDAR = "calendar",
  DAILY = "daily",
  WEEKLY = "weekly",
  MONTHLY = "monthly",
  YEARLY = "yearly",
  DATE = "date",
  TIME_INTERVAL = "timeInterval",
}

export interface EventSubscription {
  remove(): void;
}

export interface NotificationContent {
  title: string | null;
  subtitle: string | null;
  body: string | null;
  data: Record<string, unknown>;
  sound?: boolean | string | null;
  categoryIdentifier?: string | null;
}

export type NotificationContentInput = Partial<NotificationContent> & {
  [key: string]: unknown;
};

export type NotificationTriggerInput =
  | null
  | { type: SchedulableTriggerInputTypes; [key: string]: unknown }
  | { channelId: string };

export interface NotificationRequest {
  identifier: string;
  content: NotificationContent;
  trigger: unknown;
}

export interface NotificationRequestInput {
  identifier?: string;
  content: NotificationContentInput;
  trigger: NotificationTriggerInput;
}

export interface Notification {
  date: number;
  request: NotificationRequest;
}

export interface NotificationResponse {
  notification: Notification;
  actionIdentifier: string;
  userText?: string;
}

export interface NotificationPermissionsStatus {
  status: "granted" | "denied" | "undetermined";
  granted: boolean;
  canAskAgain: boolean;
  expires: "never" | number;
}

export interface NotificationBehavior {
  shouldShowBanner: boolean;
  shouldShowList: boolean;
  shouldPlaySound: boolean;
  shouldSetBadge: boolean;
}

export interface NotificationHandler {
  handleNotification: (
    notification: Notification,
  ) => Promise<NotificationBehavior>;
}

export interface NotificationChannelInput {
  name: string | null;
  importance: AndroidImportance;
  [key: string]: unknown;
}

export interface NotificationAction {
  identifier: string;
  buttonTitle: string;
  [key: string]: unknown;
}

const DENIED: NotificationPermissionsStatus = {
  status: "denied",
  granted: false,
  canAskAgain: false,
  expires: "never",
};

export async function getPermissionsAsync(): Promise<NotificationPermissionsStatus> {
  return DENIED;
}

export async function requestPermissionsAsync(): Promise<NotificationPermissionsStatus> {
  return DENIED;
}

export function setNotificationHandler(
  _handler: NotificationHandler | null,
): void {}

export async function setNotificationChannelAsync(
  _id: string,
  _channel: NotificationChannelInput,
): Promise<null> {
  return null;
}

export async function setNotificationCategoryAsync(
  _id: string,
  _actions: NotificationAction[],
  _options?: Record<string, unknown>,
): Promise<null> {
  return null;
}

export function addNotificationResponseReceivedListener(
  _listener: (response: NotificationResponse) => void,
): EventSubscription {
  return { remove: () => {} };
}

export function getLastNotificationResponse(): NotificationResponse | null {
  return null;
}

export function clearLastNotificationResponse(): void {}

export async function scheduleNotificationAsync(
  request: NotificationRequestInput,
): Promise<string> {
  return request.identifier ?? "";
}

export async function getPresentedNotificationsAsync(): Promise<
  Notification[]
> {
  return [];
}

export async function getAllScheduledNotificationsAsync(): Promise<
  NotificationRequest[]
> {
  return [];
}

export async function dismissNotificationAsync(
  _identifier: string,
): Promise<void> {}

export async function dismissAllNotificationsAsync(): Promise<void> {}

export async function cancelScheduledNotificationAsync(
  _identifier: string,
): Promise<void> {}

export async function cancelAllScheduledNotificationsAsync(): Promise<void> {}

export async function setBadgeCountAsync(_count: number): Promise<boolean> {
  return false;
}
