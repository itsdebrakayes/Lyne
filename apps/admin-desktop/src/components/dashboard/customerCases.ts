/**
 * customerCases.ts — the words and sums behind Customer Cases.
 *
 * The screen, the design preview and the tests all read these, so a case is
 * described the same way wherever it shows. The server decides who is a case
 * (apps/backend/src/routes/analytics.js, /customer-cases); this file only says
 * why, in a sentence a manager can act on.
 */

export type Pattern = 'same_service' | 'multiple_services';
export type PersonFlag = 'priority' | 'watch';

export interface CaseRow {
  user_id: string;
  full_name: string;
  /** Masked in the list. The detail shows them in full. */
  email: string | null;
  phone: string | null;
  visits: number;
  resolved: number;
  unresolved: number;
  services_tried: number;
  services: string[];
  pattern: Pattern;
  reasons?: Array<'repeat_unresolved' | 'frequent_this_week'>;
  visits_7d?: number;
  flags?: PersonFlag[];
  watched_by?: string | null;
  /** How their visits ended: a closed_reason, or the status when there was none. */
  outcomes: string[];
  first_visit: string;
  last_visit: string;
}

export interface Visit {
  id: string;
  queue_date: string;
  branch_name: string;
  service_name: string;
  ticket_number: string;
  status: string;
  closed_reason: string | null;
  note?: string | null;
  channel: string;
  waited_minutes: number | null;
  served_by: string | null;
  counter_label?: string | null;
}

export interface CaseDetailData {
  customer: { id: string; full_name: string; email: string | null; phone: string | null; member_since: string };
  summary: { visits: number; resolved: number; unresolved: number; services_tried: number; branches: number };
  visits: Visit[];
}

export type WatchData = {
  current: { supervisor_id: string; supervisor_name: string } | null;
  history: Array<{ supervisor_name: string; assigned_by_name: string | null; started_at: string; ended_at: string | null; end_reason: string | null }>;
  supervisors: Array<{ id: string; full_name: string; branch_name: string | null }>;
  me: string;
  role: string;
};

export type FlagRow = {
  id: string; flag: PersonFlag; note: string | null; created_at: string; cleared_at: string | null; set_by: string | null;
};

export type WatchMove = 'take' | 'assign' | 'transfer' | 'release';

/* ─────────────────────── outcomes ─────────────────────── */

/** A clerk's closing reason, in the words a manager reads. */
const OUTCOME: Record<string, string> = {
  wrong_documents: 'Wrong documents',
  needs_test_first: 'Needs a test first',
  rescheduled: 'Rescheduled',
  left_before_seen: 'Left before being seen',
  referred_elsewhere: 'Referred elsewhere',
  customer_left: 'Left part-way',
  day_ended: 'Day ended',
  system_issue: 'System problem',
  wrong_service: 'Wrong service',
  service_not_finalised: 'Not finished',
  branch_closed_before_called: 'Branch closed first',
  wait_too_long: 'Wait too long',
  came_back_later: 'Coming back later',
  no_longer_needed: 'No longer needed',
  wrong_line: 'Wrong line',
  served_elsewhere: 'Helped elsewhere',
  transferred: 'Moved to another line',
  other: 'Other reason',
  left: 'Left the line',
  cancelled: 'Cancelled',
  no_show: 'No answer',
  served: 'Served',
};
export const outcomeWord = (k: string) => OUTCOME[k] || k.replace(/_/g, ' ');

/** Served, and nothing closed it early. A transfer is still a finished visit. */
export const visitResolved = (v: Pick<Visit, 'status' | 'closed_reason'>) =>
  v.status === 'served' && (!v.closed_reason || v.closed_reason === 'transferred');

export function visitOutcome(v: Pick<Visit, 'status' | 'closed_reason'>): { word: string; tone: 'ok' | 'bad' | 'live' } {
  if (v.status === 'in_service') return { word: 'Being served', tone: 'live' };
  if (v.status === 'called') return { word: 'Called now', tone: 'live' };
  if (v.status === 'waiting') return { word: 'In the line now', tone: 'live' };
  if (visitResolved(v)) return { word: 'Served', tone: 'ok' };
  return { word: outcomeWord(v.closed_reason || v.status), tone: 'bad' };
}

/* ─────────────────────── dates ─────────────────────── */

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Yesterday", "26 Nov", or "26 Nov 2025" for another year. */
export function dayWords(v: string, now: Date = new Date()): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const back = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (back === 0) return 'Today';
  if (back === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** "in one day" for a cluster on one morning, "over 12 days" otherwise. */
export function spanWords(from: string, to: string): string {
  const days = Math.round((dayStart(new Date(to)) - dayStart(new Date(from))) / 86_400_000);
  return days < 1 ? 'in one day' : `over ${days + 1} days`;
}

/** The same, inside a sentence: "today", "yesterday", "on 26 Nov". */
export function onDayWords(v: string, now: Date = new Date()): string {
  const day = dayWords(v, now);
  return day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : `on ${day}`;
}

const timesWord = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/* ─────────────────────── why they are here ─────────────────────── */

/** The row's sentence: what went wrong, how often, and how it ended. */
export function whyText(c: CaseRow): string {
  const parts: string[] = [];
  if (c.unresolved > 0) {
    const visits = c.unresolved === 1 ? '1 visit' : `${c.unresolved} visits`;
    const forWhat = c.pattern === 'same_service' && c.services[0] ? ` for ${c.services[0]}` : '';
    const when = c.unresolved > 1 ? ` ${spanWords(c.first_visit, c.last_visit)}` : '';
    const across = c.pattern === 'multiple_services' && c.services_tried > 1 ? `, across ${c.services_tried} services` : '';
    parts.push(`${visits}${forWhat} ended unfinished${when}${across}.`);
  }
  const ends = c.outcomes.filter((o) => o !== 'served' && o !== 'transferred').map((o) => outcomeWord(o).toLowerCase());
  if (ends.length) parts.push(`How they ended: ${joinNames(ends.slice(0, 3))}.`);
  if (c.reasons?.includes('frequent_this_week') && c.visits_7d) parts.push(`Came in ${c.visits_7d} times this week.`);
  if (!parts.length && c.flags?.length) {
    parts.push(`Flagged ${joinNames(c.flags.map((f) => (f === 'priority' ? 'Priority' : 'Watch')))} by staff.`);
  }
  return parts.join(' ');
}

export type WhyKey = 'all' | 'same' | 'often' | 'no_answer' | 'documents' | 'left' | 'flagged' | 'unwatched';

const LEFT = new Set(['left', 'left_before_seen', 'customer_left', 'wait_too_long']);

const WHY: Array<{ key: Exclude<WhyKey, 'all'>; label: string; test: (c: CaseRow) => boolean }> = [
  { key: 'same', label: 'Same service again', test: (c) => c.pattern === 'same_service' && c.unresolved >= 2 },
  { key: 'often', label: 'In often this week', test: (c) => Boolean(c.reasons?.includes('frequent_this_week')) },
  { key: 'no_answer', label: 'No answer when called', test: (c) => c.outcomes.includes('no_show') },
  { key: 'documents', label: 'Wrong documents', test: (c) => c.outcomes.includes('wrong_documents') },
  { key: 'left', label: 'Left the line', test: (c) => c.outcomes.some((o) => LEFT.has(o)) },
  { key: 'flagged', label: 'Flagged by staff', test: (c) => Boolean(c.flags?.length) },
  { key: 'unwatched', label: 'Nobody watching', test: (c) => !c.watched_by },
];

/** All, then only the reasons somebody on the list actually has. */
export function whyChips(cases: CaseRow[]): Array<{ key: WhyKey; label: string; n: number }> {
  return [
    { key: 'all' as WhyKey, label: 'All', n: cases.length },
    ...WHY.map((w) => ({ key: w.key as WhyKey, label: w.label, n: cases.filter(w.test).length })).filter((w) => w.n > 0),
  ];
}

export const matchesWhy = (c: CaseRow, key: WhyKey) => key === 'all' || Boolean(WHY.find((w) => w.key === key)?.test(c));

/** The status cell: one word for the state, one line for who has it. */
export function caseState(c: Pick<CaseRow, 'flags' | 'watched_by'>): { word: string; tone: 'bad' | 'blue'; watch: string } {
  const watch = c.watched_by ? `Watched by ${c.watched_by}` : 'Nobody watching';
  if (c.flags?.includes('priority')) return { word: 'Priority', tone: 'bad', watch };
  if (c.watched_by) return { word: 'Being watched', tone: 'blue', watch };
  return { word: 'Needs a look', tone: 'bad', watch };
}

/* ─────────────────────── the detail ─────────────────────── */

const JOINED: Record<string, string> = {
  app: 'joined from the app', kiosk: 'joined at the kiosk', walk_in: 'added at the door', web: 'checked in on the web',
};

/** "26 Nov · joined from the app · waited 12 min · Devon Clarke at W4" */
export function visitLine(v: Visit, now: Date = new Date()): string {
  return [
    dayWords(v.queue_date, now),
    JOINED[v.channel] || `joined by ${v.channel.replace(/_/g, ' ')}`,
    v.waited_minutes != null ? `waited ${v.waited_minutes} min` : null,
    v.served_by ? `${v.served_by}${v.counter_label ? ` at ${v.counter_label}` : ''}` : null,
  ].filter(Boolean).join(' · ');
}

/** "Devon Clarke (W4) twice, Natalie Francis (W5) once." Most visits first. */
export function servedWords(visits: Array<Pick<Visit, 'served_by' | 'counter_label'>>): string {
  const by = new Map<string, { count: number; counters: Set<string> }>();
  for (const v of visits) {
    if (!v.served_by) continue;
    const row = by.get(v.served_by) ?? { count: 0, counters: new Set<string>() };
    row.count += 1;
    if (v.counter_label) row.counters.add(v.counter_label);
    by.set(v.served_by, row);
  }
  if (!by.size) return '';
  return `${[...by.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([name, r]) => `${name}${r.counters.size ? ` (${[...r.counters].join(', ')})` : ''} ${timesWord(r.count)}`)
    .join(', ')}.`;
}

/** What watching means, said for this person. */
export function watchWords(current: WatchData['current'], person: string, me?: string): string {
  const them = firstName(person);
  const what = `when ${them} joins a line, when each visit ends, and when a flag changes`;
  if (!current) return `Nobody is watching yet. Whoever watches it hears ${what}.`;
  return `${current.supervisor_id === me ? 'You hear' : `${firstName(current.supervisor_name)} hears`} ${what}.`;
}

const ENDED: Record<string, string> = { transferred: 'passed on', reassigned: 'reassigned', released: 'let go' };

/** "Joy Bennett, 2 Nov to 20 Nov, passed on" for each watch that has ended. */
export function watchHistory(history: WatchData['history'], now: Date = new Date()): string[] {
  return history.filter((h) => h.ended_at).map((h) =>
    `${h.supervisor_name}, ${dayWords(h.started_at, now)} to ${dayWords(h.ended_at as string, now)}${h.end_reason ? `, ${ENDED[h.end_reason] ?? h.end_reason}` : ''}`);
}

export type WatchOption = { id: string; name: string; area: string | null; on: boolean; action: WatchMove | null; tag: string };

/**
 * The supervisors the viewer can hand the case to, and what pressing each does.
 * A manager assigns or moves it. A supervisor takes an unwatched case, and can
 * pass on one that is theirs. Anyone else sees who has it and nothing to press.
 */
export function watchOptions(w: WatchData): WatchOption[] {
  const manager = w.role === 'manager' || w.role === 'executive';
  const mine = w.current?.supervisor_id === w.me;
  return w.supervisors.map((s) => {
    const on = s.id === w.current?.supervisor_id;
    const area = w.role === 'executive' ? s.branch_name : null;
    if (on) return { id: s.id, name: s.full_name, area, on, action: null, tag: s.id === w.me ? 'You' : 'Watching' };
    if (manager) return { id: s.id, name: s.full_name, area, on, action: w.current ? 'transfer' : 'assign', tag: w.current ? 'Move here' : 'Assign' };
    if (mine) return { id: s.id, name: s.full_name, area, on, action: 'transfer', tag: 'Pass on' };
    if (!w.current && s.id === w.me) return { id: s.id, name: s.full_name, area, on, action: 'take', tag: 'Take it' };
    return { id: s.id, name: s.full_name, area, on, action: null, tag: '' };
  });
}

/** The watcher, or a manager, can let a case go. */
export const canRelease = (w: WatchData) =>
  Boolean(w.current) && (w.role === 'manager' || w.role === 'executive' || w.current?.supervisor_id === w.me);
