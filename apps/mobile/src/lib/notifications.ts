import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from './apiClient';
import { calledHint } from './calledHint';

/* The push token this phone registered, kept so sign-out can unregister it, and
   a flag for an unregister that could not reach the server (offline), retried on
   the next launch. Neither is personal: a token identifies the phone, not a person. */
const PUSH_TOKEN_KEY = 'lyne.pushToken';
const PUSH_UNREGISTER_PENDING = 'lyne.pushUnregisterPending';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// Android: queue updates are the whole point of the app — max importance so
// they heads-up over other apps, plus a persistent "live ticket" channel that
// mirrors the in-app active-ticket pill (Android's version of a Live Activity).
// iOS Live Activities (lock screen + Dynamic Island) additionally need an EAS
// dev build with an ActivityKit widget extension — see design-specs/queue-notifications.html.
export async function ensureNotificationChannels() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('queue-alerts', {
    name: 'Queue alerts',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 240, 120, 240],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  await Notifications.setNotificationChannelAsync('live-ticket', {
    name: 'Live ticket',
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: null,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
}

const LIVE_TICKET_ID = 'live-ticket';

/* The departure reminder needs a stable identifier for one reason: without one
   there is no handle to cancel it with. It was scheduled anonymously, so
   leaving the queue could dismiss the live-ticket notification and still leave
   a "Time to head out" alert armed — which then fired, for a line the person
   had already left. A person can hold only one live ticket, so one id is
   enough. */
const DEPARTURE_ID = 'departure-reminder';

type LiveTicketInput = {
  ticketId: string;
  ticketNumber: string;
  status: 'waiting' | 'called' | 'in_service';
  ahead: number;
  estimatedWaitMinutes: number;
  branchName?: string;
  /** From calledHint(ticket): where to go once called. */
  calledHint?: string;
};

/**
 * Keep one persistent, silently-updating notification while the user is in
 * line — like a media/Uber ongoing notification. Replaced in place on every
 * position change; dismissed when the ticket goes terminal.
 */
export async function updateLiveTicketNotification(input: LiveTicketInput) {
  const { status } = input;
  const title = status === 'called'
    ? `${input.ticketNumber} — it's your turn!`
    : status === 'in_service'
      ? `${input.ticketNumber} · being served`
      : `Ticket ${input.ticketNumber} · ${input.ahead} ahead`;
  const body = status === 'called'
    ? input.calledHint || calledHint()
    : `${input.branchName || 'Your branch'} · ~${input.estimatedWaitMinutes} min`;

  await ensureNotificationChannels();
  return Notifications.scheduleNotificationAsync({
    identifier: LIVE_TICKET_ID,
    content: {
      title,
      body,
      data: { ticketId: input.ticketId, live: true },
      ...(Platform.OS === 'android' ? {
        sticky: status !== 'called',
        color: '#1fc2de',
        channelId: status === 'called' ? 'queue-alerts' : 'live-ticket',
      } : {
        interruptionLevel: status === 'called' ? 'timeSensitive' : 'passive',
      }),
    } as Notifications.NotificationContentInput,
    trigger: null,
  });
}

export async function dismissLiveTicketNotification() {
  await Notifications.dismissNotificationAsync(LIVE_TICKET_ID).catch(() => {});
}

type DepartureReminderInput = {
  ticketId?: string;
  branchId?: string;
  branchName: string;
  branchLatitude?: number;
  branchLongitude?: number;
  estimatedWaitMinutes: number;
  leadTimeMinutes?: number;
};

function projectId() {
  return Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
}

export async function registerPushNotifications() {
  const existing = await Notifications.getPermissionsAsync();
  const finalStatus = existing.status === 'granted'
    ? existing.status
    : (await Notifications.requestPermissionsAsync()).status;

  if (finalStatus !== 'granted') return null;

  const id = projectId();
  const token = id
    ? (await Notifications.getExpoPushTokenAsync({ projectId: id })).data
    : (await Notifications.getExpoPushTokenAsync()).data;

  await api.post('/notifications/register-device', {
    expo_push_token: token,
    platform: Platform.OS,
    device_name: Constants.deviceName || null,
  });
  await AsyncStorage.multiSet([[PUSH_TOKEN_KEY, token], [PUSH_UNREGISTER_PENDING, '0']]).catch(() => {});

  return token;
}

/**
 * Stop this phone getting the signed-out account's notifications. Called on
 * sign-out (and so on account deletion); needs no session, because the token
 * alone names the device. If the server cannot be reached the attempt is kept
 * and retried by retryPendingUnregister on the next launch.
 */
export async function unregisterPushDevice() {
  let token: string | null = null;
  try { token = await AsyncStorage.getItem(PUSH_TOKEN_KEY); } catch { /* fall through */ }
  if (!token) return;
  try {
    await api.post('/notifications/unregister-device', { expo_push_token: token }, false);
    await AsyncStorage.multiSet([[PUSH_UNREGISTER_PENDING, '0']]);
  } catch {
    await AsyncStorage.setItem(PUSH_UNREGISTER_PENDING, '1').catch(() => {});
  }
}

/**
 * Alerts already on this phone belong to whoever set them. On sign-out the
 * server stops sending, but a reminder scheduled on the phone ("Time to head
 * out"), the live-ticket notification and anything still sitting in the
 * notification list would carry on for an account that is no longer here.
 */
export async function clearLocalNotifications() {
  try { await Notifications.cancelAllScheduledNotificationsAsync(); } catch { /* nothing scheduled */ }
  try { await Notifications.dismissAllNotificationsAsync(); } catch { /* nothing shown */ }
  try { await Notifications.setBadgeCountAsync(0); } catch { /* no badge */ }
}

/* The account this phone's token was last sent to the server for, in this run. */
let registeredFor: string | null = null;

/**
 * After a sign-in, point this phone's alerts at the account now signed in —
 * without asking for permission (that is asked when someone joins a line).
 * The server moves an existing token to the new account, so the previous
 * account's alerts can never reach it again.
 */
export async function refreshPushRegistration(userId: string) {
  if (registeredFor === userId) return;
  registeredFor = userId;
  try {
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') return;
    await registerPushNotifications();
  } catch {
    registeredFor = null; // try again on the next sign-in event
  }
}

/** For sign-out: the next account must register afresh. */
export function forgetPushRegistration() { registeredFor = null; }

/** A sign-out that happened offline: finish unregistering now. */
export async function retryPendingUnregister() {
  try {
    if ((await AsyncStorage.getItem(PUSH_UNREGISTER_PENDING)) === '1') await unregisterPushDevice();
  } catch { /* next launch */ }
}

function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const aa =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((aLat * Math.PI) / 180) *
      Math.cos((bLat * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return r * 2 * Math.atan2(Math.sqrt(aa), Math.sqrt(1 - aa));
}

/**
 * The drive to the branch: live traffic from the server (Mapbox, POST
 * /travel/drive-time), or the straight-line guess at 30 km/h when the server
 * cannot be reached. The server falls back to the same guess on its side.
 */
async function driveMinutes(input: DepartureReminderInput, lat: number, lng: number): Promise<number> {
  if (input.branchId) {
    try {
      const r = await api.post<{ minutes: number }>('/travel/drive-time', { branch_id: input.branchId, lat, lng });
      if (Number.isFinite(r.minutes)) return r.minutes;
    } catch { /* offline: the guess below */ }
  }
  const km = distanceKm(lat, lng, input.branchLatitude as number, input.branchLongitude as number);
  return Math.max(5, Math.ceil((km / 30) * 60));
}

export async function scheduleDepartureReminder(input: DepartureReminderInput) {
  if (input.branchLatitude === undefined || input.branchLongitude === undefined) return null;

  const permission = await Location.requestForegroundPermissionsAsync();
  if (permission.status !== 'granted') return null;

  const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  const travelMinutes = await driveMinutes(input, current.coords.latitude, current.coords.longitude);
  const leadTime = input.leadTimeMinutes ?? 10;
  const secondsUntilReminder = Math.max(60, (input.estimatedWaitMinutes - travelMinutes - leadTime) * 60);

  return Notifications.scheduleNotificationAsync({
    identifier: DEPARTURE_ID,
    content: {
      title: 'Time to head out',
      body: `Leave soon to reach ${input.branchName} before your queue is called.`,
      data: { ticketId: input.ticketId, branchName: input.branchName },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: secondsUntilReminder,
      repeats: false,
    },
  });
}

/**
 * Cancel the pending departure reminder.
 *
 * Called whenever the ticket stops being live — left, cancelled, served or
 * no-showed. `cancelScheduledNotificationAsync` removes it before it fires;
 * `dismissNotificationAsync` clears it from the tray if it already has. Both
 * are needed, and both are safe to call when nothing is scheduled.
 */
export async function cancelDepartureReminder() {
  await Notifications.cancelScheduledNotificationAsync(DEPARTURE_ID).catch(() => {});
  await Notifications.dismissNotificationAsync(DEPARTURE_ID).catch(() => {});
}

/**
 * A reminder for a quiet hour the customer picked off the heatmap.
 *
 * "Remind me" on screen 02 of the Predictive Insights design. It fires the
 * evening before at 7pm, which is when somebody can still rearrange a morning —
 * a reminder at 8am for a 10am slot is a reminder you cannot act on.
 *
 * If the next occurrence of that weekday is today and 7pm has already passed,
 * it schedules for the following week rather than firing immediately. A
 * notification that arrives the instant you ask for it reads as a bug.
 */
/**
 * Ask for notification permission, or confirm we already have it.
 *
 * Split out of registerPushNotifications because a local reminder needs the
 * permission and nothing else — no push token, no device registration, no
 * network call. Asking for a server-side push registration in order to set an
 * alarm on the device would fail offline for no reason.
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return true;
  if (!existing.canAskAgain) return false;
  const asked = await Notifications.requestPermissionsAsync();
  return Boolean(asked.granted);
}

export async function scheduleQuietHourReminder(input: {
  branchName: string;
  serviceName: string;
  dow: number;
  hour: number;
  avgWait: number;
}): Promise<Date | null> {
  const now = new Date();
  const target = new Date(now);
  /* The day BEFORE the quiet slot, at 7pm. */
  const daysUntil = (input.dow - now.getDay() + 7) % 7;
  target.setDate(now.getDate() + daysUntil - 1);
  target.setHours(19, 0, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 7);

  const hourLabel = input.hour > 12 ? `${input.hour - 12} PM` : `${input.hour} ${input.hour >= 12 ? 'PM' : 'AM'}`;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `Quiet at ${input.branchName} tomorrow`,
      body: `${input.serviceName} is quietest around ${hourLabel} — about ${Math.round(input.avgWait)} minutes.`,
      data: { kind: 'quiet_hour' },
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: target },
  });
  return target;
}

export async function scheduleQueueUpdateNotification(title: string, body: string, ticketId?: string) {
  return Notifications.scheduleNotificationAsync({
    content: { title, body, data: { ticketId } },
    trigger: null,
  });
}

/**
 * Reminders for a court date the person is following: the evening before at
 * 6pm, and 7am on the day. A court date cannot be moved by the person, so the
 * reminder is about getting there, not about choosing. Either one already
 * past is skipped, and following the same matter again replaces both rather
 * than stacking duplicates.
 */
export async function scheduleCourtDateReminders(input: {
  registrationId: string;
  sessionId: string;
  date: string;
  courtroom: string;
  court?: string | null;
  startsAt?: string;
}): Promise<{ allowed: boolean; scheduled: number }> {
  if (!(await ensureNotificationPermission())) return { allowed: false, scheduled: 0 };
  const [y, m, d] = input.date.slice(0, 10).split('-').map(Number);
  const where = [input.courtroom, input.court].filter(Boolean).join(', ');
  const sits = input.startsAt ? ` The court sits at ${input.startsAt}.` : '';
  const plan = [
    { id: `court-date-${input.registrationId}-eve`, at: new Date(y, m - 1, d - 1, 18, 0, 0),
      title: 'Court tomorrow', body: `${where}.${sits} Bring your summons or notice.` },
    { id: `court-date-${input.registrationId}-day`, at: new Date(y, m - 1, d, 7, 0, 0),
      title: 'Court today', body: `${where}.${sits} Check in on Lyne when you reach the courthouse.` },
  ];
  let scheduled = 0;
  for (const p of plan) {
    await Notifications.cancelScheduledNotificationAsync(p.id).catch(() => {});
    if (p.at.getTime() <= Date.now()) continue;
    await Notifications.scheduleNotificationAsync({
      identifier: p.id,
      content: { title: p.title, body: p.body, data: { kind: 'court_date', sessionId: input.sessionId } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: p.at },
    });
    scheduled += 1;
  }
  return { allowed: true, scheduled };
}
