/**
 * sessionKinds.ts — the admin's half of migration 056: what each kind of
 * session is called, what it asks for, and the list people can come from.
 *
 * The rules themselves live in apps/backend/src/utils/sessionKinds.js; the
 * server refuses a set-up that breaks them. This file is the words and the
 * arithmetic the form shows before anything is sent.
 */

export type SessionKind = 'places' | 'own_appointments' | 'appointments' | 'extra_hours';

/** The order the form offers them: from the least asked of the public to the most. */
export const KIND_ORDER: SessionKind[] = ['extra_hours', 'own_appointments', 'appointments', 'places'];

export type KindCopy = {
  /** What the public does, in three or four words. */
  who: string;
  title: string;
  body: string;
  example: string;
  /** The create button, which says what pressing it does. */
  create: string;
  /** The tag on the session list and the header. */
  short: string;
};

export const KIND_COPY: Record<SessionKind, KindCopy> = {
  extra_hours: {
    who: 'Nobody signs up',
    title: 'Extra Opening Hours',
    body: 'Open outside your normal hours. People come and join the line as on any other day.',
    example: 'The tax office opening on a Saturday',
    create: 'Announce The Extra Hours',
    short: 'Extra Hours',
  },
  own_appointments: {
    who: 'You bring the list',
    title: 'Appointments You Already Booked',
    body: 'Load your list with each person’s time. They check in when they arrive and are called at their time.',
    example: 'Pension certificate appointments',
    create: 'Create And Load The List',
    short: 'Your Appointments',
  },
  appointments: {
    who: 'People pick a time',
    title: 'Appointments People Book',
    body: 'People pick a free time in the app. You set how long each one takes.',
    example: 'Small business TRN appointments',
    create: 'Open For Booking',
    short: 'Booked Times',
  },
  places: {
    who: 'People say they’re coming',
    title: 'A Day With Limited Places',
    body: 'People let you know they’re coming, with no set time. You can limit it to a list.',
    example: 'A property tax amnesty day',
    create: 'Open The Day',
    short: 'Limited Places',
  },
};

/** A session from before migration 056 has no kind, and was always `places`. */
export const kindOf = (s: { kind?: SessionKind | null }): SessionKind => s.kind || 'places';

/** Kinds where somebody tells you in advance that they are coming. */
export const saysComing = (kind: SessionKind) => kind !== 'extra_hours';

export function minutesOf(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : null;
}

/** How many appointment times fit between the start and the end. */
export function appointmentCount(startsAt: string, endsAt: string, slotMinutes: number): number {
  const start = minutesOf(startsAt);
  const end = minutesOf(endsAt);
  if (start == null || end == null || !(slotMinutes > 0) || end <= start) return 0;
  return Math.floor((end - start) / slotMinutes);
}

/** "9:00 AM", "1:30 PM": how the public is told a time. */
export function clockWords(hhmm: string | null | undefined): string {
  const mins = minutesOf(hhmm);
  if (mins == null) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** "Saturday 5 December", from a calendar date. */
export function dateWords(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** "Tax Payments", "Tax Payments and Enquiries", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The notice the public reads for extra hours, written from the set-up. */
export function extraHoursNotice(o: {
  place: string; date: string; from: string; to: string; services: string[]; all: boolean;
}): string {
  const what = o.all ? 'every service' : joinNames(o.services);
  return `${o.place} is open on ${dateWords(o.date)}, from ${clockWords(o.from)} to ${clockWords(o.to)}, for ${what}. `
    + 'Come in, or join the line from the app.';
}

export type Lead = 'now' | 'week' | 'three' | 'day';
export const LEADS: Array<[Lead, string]> = [
  ['now', 'Straight Away'], ['week', 'A Week Before'], ['three', '3 Days Before'], ['day', 'The Day Before'],
];

/** The first day the app shows the notice, or null for straight away. */
export function announceFrom(sessionDate: string, lead: Lead): string | null {
  const back = { now: null, week: 7, three: 3, day: 1 }[lead];
  if (back == null) return null;
  const [y, m, d] = sessionDate.split('-').map(Number);
  const at = new Date(y, m - 1, d - back);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/**
 * A date and a time as the server stores them: local wall clock, the same way
 * every other DATETIME in Lyne is kept (database timezone 'local').
 */
export function localStamp(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  return `${date} ${time}:00`;
}

/** How the day runs once the doors open: shown while setting it up, and on the session. */
export function howItRuns(kind: SessionKind, o: {
  from: string; lines: string; early: number; late: number;
}): string[] {
  switch (kind) {
    case 'extra_hours': return [
      `Lines open at ${clockWords(o.from)} for ${o.lines}.`,
      'Anyone can join, at the door or from the app 5 minutes after the doors open.',
      'No list and no check-in codes. It runs like a normal day.',
    ];
    case 'own_appointments': return [
      `People check in with their reference or code from ${o.early} minutes before their time.`,
      'On time, they go ahead of walk-ins.',
      `More than ${o.late} minutes late, they join in the usual order and are told why.`,
    ];
    case 'appointments': return [
      'Each person gets a code and their time when they say they’re coming.',
      `Check-in opens ${o.early} minutes before their time.`,
      'Anyone who misses their time joins in the usual order.',
    ];
    default: return [
      `People check in with their code, which puts them in the ${o.lines} line.`,
      'Walk-ups can be added at the door while places are left.',
      'Anyone who doesn’t come is marked a no-show when you close the day.',
    ];
  }
}

/* ─────────────────────── the list ─────────────────────── */

export type ListEntry = { reference: string; surname?: string; division?: string; time?: string };

/**
 * Reads somebody else's export: a court's cause list, a pension office's
 * bookings, an amnesty list. Separators are forgiven (comma, semicolon, tab or
 * two spaces), a heading row is dropped, and a column that reads as a time is
 * the appointment wherever it sits.
 */
export function parseList(raw: string): ListEntry[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line, i) => !(i === 0 && !/\d/.test(line) && /reference|ref\b|ticket|surname|name/i.test(line)))
    .map((line) => {
      const parts = line.split(/\t|,|;|\s{2,}/).map((p) => p.trim()).filter(Boolean);
      const timeAt = parts.findIndex((p, i) => i > 0 && /^\d{1,2}:\d{2}$/.test(p));
      const time = timeAt > 0 ? parts.splice(timeAt, 1)[0].padStart(5, '0') : undefined;
      return { reference: parts[0], surname: parts[1] || undefined, division: parts[2] || undefined, time };
    })
    .filter((e) => e.reference);
}

/** What was read, in a sentence, before anything is saved. */
export function listSummary(entries: ListEntry[]): string {
  if (!entries.length) return 'Paste the list or choose a CSV file. Commas, tabs and two-space columns all work.';
  const timed = entries.filter((e) => e.time).length;
  const people = entries.length === 1 ? '1 person' : `${entries.length} people`;
  if (!timed) return `Read ${people}.`;
  if (timed === entries.length) return `Read ${people}, all with a time.`;
  return `Read ${people}, ${timed} with a time.`;
}

export const LIST_FILE = /\.(csv|tsv|txt)$/i;
export const LIST_FILE_HINT = 'Choose a .csv, .tsv or .txt file. From Excel, use File → Save As → CSV.';
