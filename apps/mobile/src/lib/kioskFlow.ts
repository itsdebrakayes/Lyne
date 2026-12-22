/**
 * kioskFlow — what the entrance kiosk asks, in what order, and in what words.
 *
 * One question to a screen. Which questions depends on the place: a court asks
 * for the last name on the papers, a hospital asks its own questions first, a
 * branch that cannot text never offers to. Nothing here draws anything
 * (screens/kiosk does), so the order and the words are tested on their own.
 */
import type { ServiceSummary } from './mobileData';

export type Step =
  | 'standby' | 'home' | 'pick' | `q${number}`
  | 'num' | 'sur' | 'name' | 'dob' | 'reason' | 'tell' | 'phone' | 'ticket';
export type TypedStep = 'num' | 'sur' | 'name' | 'dob' | 'reason' | 'phone';
export type KioskIcon = 'date' | 'card' | 'file' | 'folder' | 'line' | 'ask';

export interface Journey {
  path: '' | 'booked' | 'line';
  /** The line was reached through What Do You Need Today?. */
  fromKind: boolean;
  tell: '' | 'text' | 'screen';
}

export interface Place {
  court: boolean;
  /** A court with nothing to walk up to: the number is the first question. */
  listOnly: boolean;
  healthcare: boolean;
  /** This branch can text people when they are called. */
  texts: boolean;
  /** How many yes or no questions the chosen line asks. */
  questions: number;
}

/** Every step this person sees, from the first to the ticket. */
export function stepsFor(j: Journey, p: Place): Step[] {
  if (j.path === 'booked') {
    return [p.listOnly ? 'standby' : 'home', 'num', ...(p.court ? ['sur' as const] : []), 'ticket'];
  }
  return [
    'home',
    ...(j.fromKind ? ['pick' as const] : []),
    ...Array.from({ length: p.questions }, (_, i) => `q${i}` as const),
    'name',
    ...(p.healthcare ? ['dob' as const, 'reason' as const] : []),
    ...(p.texts ? ['tell' as const, ...(j.tell === 'text' ? ['phone' as const] : [])] : []),
    'ticket',
  ];
}

export function stepAfter(step: Step, j: Journey, p: Place): Step {
  const steps = stepsFor(j, p);
  return steps[Math.min(steps.indexOf(step) + 1, steps.length - 1)];
}

export function stepBefore(step: Step, j: Journey, p: Place): Step {
  const steps = stepsFor(j, p);
  return steps[Math.max(steps.indexOf(step) - 1, 0)];
}

/** Nothing is left to ask after this step: its button sends. */
export const isLastQuestion = (step: Step, j: Journey, p: Place) => stepAfter(step, j, p) === 'ticket';

/* ── what may be typed ─────────────────────────────────────────────────── */

export const LONGEST: Record<TypedStep, number> = { num: 40, sur: 40, name: 40, dob: 8, reason: 80, phone: 10 };

/** Jamaica's own area code. Somebody with a 658 number deletes it and types theirs. */
export const AREA_CODE = '876';

/** A reason as a sentence, from keys that are all capitals. */
export const sentenceCase = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();

/** A name as people write it, from keys that are all capitals. */
export const nameCase = (t: string) =>
  t.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());

export const phoneText = (digits: string) =>
  [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)].filter(Boolean).join(' ');

export const dobText = (digits: string) =>
  [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(' / ');

/** MMDDYYYY as typed at the desk → YYYY-MM-DD, or null when it is not a past date. */
export function dobToIso(digits: string, today = new Date()): string | null {
  const m = digits.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!m) return null;
  const [, mm, dd, yyyy] = m;
  const d = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  if (d.getMonth() !== Number(mm) - 1 || d.getDate() !== Number(dd) || d > today || Number(yyyy) < 1900) return null;
  return `${yyyy}-${mm}-${dd}`;
}

/** Lyne texts Jamaican numbers only (apps/backend/src/utils/smsSender.js). */
export const canText = (digits: string) => /^(876|658)\d{7}$/.test(digits);

export type Readiness = 'ready' | 'not yet' | 'skip';

/** Whether the button under the keys may be pressed, or skips the question. */
export function readiness(step: TypedStep, value: string): Readiness {
  const text = value.trim();
  if (step === 'dob') return !text ? 'skip' : dobToIso(text) ? 'ready' : 'not yet';
  if (step === 'reason') return text ? 'ready' : 'skip';
  if (step === 'phone') return canText(text) ? 'ready' : 'not yet';
  return text.length >= (step === 'num' ? 4 : 2) ? 'ready' : 'not yet';
}

/* ── the lines ─────────────────────────────────────────────────────────── */

const count = (v: number | string | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
};

/** 45 → "45 Min", 61 → "1 Hr 1 Min": across a lobby, hours read faster than "61". */
export const minutesText = (minutes: number | string | null | undefined) => {
  const m = count(minutes);
  if (!m) return 'No Wait';
  if (m < 60) return `${m} Min`;
  return `${Math.floor(m / 60)} Hr${m % 60 ? ` ${m % 60} Min` : ''}`;
};

export interface Line {
  id: string;
  name: string;
  icon: KioskIcon;
  waiting: number;
  /** "8 Min" or "No Wait". */
  wait: string;
  /** "4 Waiting" or "Nobody Waiting". */
  people: string;
  /** The line for somebody who does not know which line they need. */
  unsure: boolean;
}

const UNSURE = /\b(enquir\w*|inquir\w*|information|reception)\b/i;
const PAY = /\b(pay\w*|fines?|fees?|bail|bills?|cash\w*|tellers?|deposits?|withdraw\w*)\b/i;
const RECORDS = /\b(records?|collect\w*|pick[- ]?ups?)\b/i;
const PAPERS = /\b(fil(e|es|ing|ings)|papers?|cop(y|ies)|certifi\w*|documents?|appl(y|ication|ications)|renew\w*|regist(er|ration|rations)|licen[cs]\w*|passports?|permits?|forms?)\b/i;
const REGISTRY = /\bregistr(y|ies)\b/i;
const ACCOUNTS = /\baccounts?\b/i;
const MONEY = /\b(tax(es)?|tickets?)\b/i;

export function lineIcon(name: string): KioskIcon {
  if (UNSURE.test(name)) return 'ask';
  if (PAY.test(name)) return 'card';
  if (RECORDS.test(name)) return 'folder';
  if (PAPERS.test(name) || REGISTRY.test(name) || ACCOUNTS.test(name)) return 'file';
  return MONEY.test(name) ? 'card' : 'line';
}

/** The lines as the kiosk shows them, the one for "I'm not sure" last. */
export function linesFrom(services: ServiceSummary[]): Line[] {
  const lines = services.map((s): Line => {
    const waiting = count(s.waiting_count);
    return {
      id: s.id, name: s.name, icon: lineIcon(s.name), waiting,
      wait: waiting ? minutesText(Math.max(1, count(s.estimated_wait_minutes ?? s.avg_wait_minutes))) : 'No Wait',
      people: waiting ? `${waiting} Waiting` : 'Nobody Waiting',
      unsure: services.length > 1 && UNSURE.test(s.name),
    };
  });
  const last = lines.find((l) => l.unsure);
  return [...lines.filter((l) => l !== last).map((l) => ({ ...l, unsure: false })), ...(last ? [last] : [])];
}

/** Under the line's name once it is chosen. */
export const lineNote = (l: Line) => (l.waiting ? `${l.wait} Wait, ${l.people}` : 'No Wait');

/* ── more lines than fit ───────────────────────────────────────────────── */

/** Up to this many, the first screen goes straight to the lines. */
export const FEW = 6;

/** This many cards stand on one screen. More than that turn, three or four to a page. */
export const ON_ONE = 5;
const TO_A_PAGE = 4;

/** The cards page by page, evenly filled. Not being sure is on the first page, before anybody has to look further. */
export function pagesOf(lines: Line[]): Line[][] {
  if (lines.length <= ON_ONE) return [lines];
  const count = Math.ceil(lines.length / TO_A_PAGE);
  const unsure = lines.filter((l) => l.unsure);
  const named = lines.filter((l) => !l.unsure);
  let from = 0;
  return Array.from({ length: count }, (_, i) => {
    const size = Math.floor((lines.length + count - 1 - i) / count) - (i === 0 ? unsure.length : 0);
    from += size;
    return [...named.slice(from - size, from), ...(i === 0 ? unsure : [])];
  });
}

export interface Kind { title: string; icon: KioskIcon; note: string; lines: Line[] }

/**
 * What Do You Need Today?: a long list sorted into a few kinds of errand, each
 * naming its own lines. Null when there are few enough lines to show them all,
 * or when their names do not sort into at least two kinds; then every line is
 * shown.
 */
export function kindsOf(lines: Line[], court: boolean): Kind[] | null {
  if (lines.length <= FEW) return null;
  const pay: Line[] = [], papers: Line[] = [], rest: Line[] = [];
  for (const l of lines) {
    if (l.unsure) continue;
    if (PAY.test(l.name)) pay.push(l);
    else if (REGISTRY.test(l.name)) rest.push(l);
    else if (PAPERS.test(l.name) || RECORDS.test(l.name)) papers.push(l);
    else if (MONEY.test(l.name)) pay.push(l);
    else rest.push(l);
  }
  const registry = court && rest.some((l) => REGISTRY.test(l.name));
  const kinds = [
    { title: 'Pay Something', icon: 'card' as const, lines: pay },
    { title: court ? 'File Or Collect Papers' : 'Apply Or Collect Papers', icon: 'file' as const, lines: papers },
    { title: registry ? 'Speak To A Registry' : 'Speak To Someone', icon: registry ? 'folder' as const : 'line' as const, lines: rest },
  ].filter((k) => k.lines.length);
  if (kinds.length < 2) return null;
  return kinds.map((k) => {
    /* Under "Speak To A Registry": "Civil, Family, Probate", not the word four times. */
    const names = k.lines.map((l) => (registry && k.lines === rest ? l.name.replace(/ Registry$/i, '') : l.name));
    return { ...k, note: names.length > 5 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ') };
  });
}

/* ── the ticket ────────────────────────────────────────────────────────── */

/** What the API gives back for a new or repeated check-in. */
export interface KioskTicket {
  ticket_number: string;
  /** 1 is next. `position` is the day's running number and says nothing about how many are ahead. */
  waiting_position?: number | string | null;
  estimated_wait_minutes: number | string | null;
  triage_flag?: 'none' | 'possibly_urgent';
}

/** Where a court user goes (apps/backend/src/utils/courtTicket.js). */
export interface KioskCourt {
  reference: string;
  room: string;
  /** Several courtrooms call from one line: the room is given at the call. */
  shared_line?: boolean;
  where: string;
  matters_ahead: number;
}

export interface KioskAppointment { time?: string; timing?: string; message?: string | null }

export interface Fact { label: string; value: string }

export interface TicketWords {
  done: string;
  lead: string;
  big: string;
  /** The big words are a courtroom's name, not a number. */
  room: boolean;
  /** Two small tiles (one when a figure is not known), then a wide one. */
  facts: Fact[];
  wide: Fact;
  then: string;
  /** Their answers say they may need to be seen sooner. */
  urgent: boolean;
}

/** "Ground Floor, East Wing" from "Court No. 3, Ground Floor, East Wing". */
export const whereFrom = (room: string, where: string) =>
  (where.startsWith(room) ? where.slice(room.length) : `, ${where}`).replace(/^[,\s]+/, '');

const ON_SCREENS = 'Watch the screens in the lobby. Your number shows when it is your turn.';

const peopleAhead = (t: KioskTicket): Fact[] =>
  (t.waiting_position ? [{ label: 'People Ahead Of You', value: String(Math.max(0, Number(t.waiting_position) - 1)) }] : []);

const base = (t: KioskTicket) => ({
  lead: 'Your Number Is', big: t.ticket_number, room: false, urgent: t.triage_flag === 'possibly_urgent',
});

export function courtTicket(t: KioskTicket, c: KioskCourt): TicketWords {
  const ahead = { label: c.matters_ahead === 1 ? 'Matter Ahead Of You' : 'Matters Ahead Of You', value: String(c.matters_ahead) };
  const done = "You're Checked In";
  const wide = { label: 'Matter', value: c.reference };
  if (c.shared_line) {
    return {
      ...base(t), done, wide, facts: [ahead, { label: 'Wait', value: minutesText(t.estimated_wait_minutes) }],
      then: 'Every courtroom calls from this one line. The screens show your number and the courtroom to go to.',
    };
  }
  const where = whereFrom(c.room, c.where);
  return {
    ...base(t), done, wide, lead: 'Go To', big: c.room, room: true,
    facts: [ahead, { label: 'Your Number Today', value: t.ticket_number }],
    then: `Wait outside ${c.room}${where ? `, ${where}` : ''}. Your matter is called by its number and shown on the screens.`,
  };
}

export function bookedTicket(t: KioskTicket, a?: KioskAppointment | null): TicketWords {
  const kept = a?.time && a.timing === 'on_time';
  return {
    ...base(t), done: "You're Checked In",
    facts: [...peopleAhead(t), { label: 'Wait', value: minutesText(t.estimated_wait_minutes) }],
    wide: { label: 'Here For', value: kept ? `Appointment At ${a.time}` : 'Your Booking' },
    then: !kept && a?.message ? `${a.message} ${ON_SCREENS}` : ON_SCREENS,
  };
}

/** `texted` is the number to text, or null for somebody watching the screens. */
export function lineTicket(t: KioskTicket, line: string, texted: string | null): TicketWords {
  return {
    ...base(t), done: "You're In The Line",
    facts: [...peopleAhead(t), { label: 'Wait', value: minutesText(t.estimated_wait_minutes) }],
    wide: { label: 'Line', value: line },
    then: texted ? `We will text ${phoneText(texted)} when you are called, so you can wait nearby.` : ON_SCREENS,
  };
}
