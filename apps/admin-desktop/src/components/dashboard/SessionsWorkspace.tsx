/**
 * SessionsWorkspace — a day outside the ordinary, run from the admin side.
 *
 * This is the front-of-house half of routes/sessions.js. There are four kinds
 * of session (sessionKinds.ts): extra opening hours, appointments the
 * organisation booked, appointments people book, and a day with limited
 * places. The screen takes the shape of the kind, and of the moment:
 *
 *   BEFORE THE DAY   set the session up, load the list, watch people say
 *                    they're coming against a cap that is real
 *   ON THE DAY       one clerk, a queue of people at a door, and a single
 *                    question repeated four hundred times: "what is your code?"
 *
 * The second one is why the check-in panel is the largest thing on screen when
 * the session is today, and why the answer it gives back is a ticket number set
 * in 40px type. A clerk reads that number out across a desk to somebody who has
 * been standing outside since seven — it is not a confirmation toast, it is the
 * output of the whole product.
 *
 * TWO THINGS THIS SCREEN REFUSES TO DO
 *
 * 1. It will not show a checked entitlement and an unchecked one the same way.
 *    `verified` is the difference between "the court's own list says this person
 *    is due today" and "they typed something and we had nothing to check it
 *    against". Both are admitted — see rule 1 in sessions.js — but a board that
 *    displays them identically is telling the court something untrue.
 *
 * 2. It will not call an unverified registration a PROBLEM. With no cause list
 *    loaded, every registration is unverified and that is the normal, expected,
 *    working state. So it is reported in plain type with the reason next to it,
 *    never in red. Red is for things that are wrong.
 */
import { createContext, useContext, useMemo, useState, useEffect} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, CalendarDays, CheckCircle2, ClipboardList, Clock, FileUp, ListChecks, Megaphone,
  MapPin, PanelLeftClose, PanelLeftOpen, Plus, ShieldCheck, ShieldQuestion, Ticket, UserCheck, Users, X, ChevronDown} from 'lucide-react';
import api from '@/lib/apiClient';
import { Card, InlineSearch, Note, Row, Stat, Status, Table } from '@/design/ui';
import { useSectorTerms, lower } from '@/hooks/useSectorTerms';
import { NewSessionPanel, type Named } from './NewSession';
import {
  KIND_COPY, LIST_FILE, LIST_FILE_HINT, howItRuns, joinNames, kindOf, listSummary, parseList,
  type SessionKind,
} from './sessionKinds';

/* ══════════════════════ types ══════════════════════ */

export type AdminSession = {
  id: string;
  business_id: string;
  /** Missing on a session from before migration 056, which was always `places`. */
  kind?: SessionKind;
  branch_id: string | null;
  service_id: string | null;
  /** Every service it covers: one, or for extra hours several (none when all_services). */
  service_ids?: string[];
  service_names?: string[];
  all_services?: boolean;
  /** Appointments people book: how long each takes, and how many people at each time. */
  slot_minutes?: number | null;
  per_slot?: number | null;
  /** Extra hours: the first day the app shows the notice. */
  announce_from?: string | null;
  registration_opens_at?: string | null;
  registration_closes_at?: string | null;
  name: string;
  description?: string | null;
  session_date: string;          // 'YYYY-MM-DD' — a calendar date, never an instant
  starts_at: string;
  ends_at?: string | null;
  capacity: number;
  requires_eligibility: boolean;
  second_factor: 'none' | 'surname';
  arrive_minutes_before?: number | null;
  /** When an appointment's check-in opens and how long its slot is held (migration 042). */
  appointment_window?: { early: number; late: number };
  status: 'draft' | 'open' | 'closed' | 'in_progress' | 'completed' | 'cancelled';
  registered_count: number;
  checked_in_count: number;
  places_remaining: number;
  cause_list_count: number;
  location_name?: string | null;
  location_address?: string | null;
  branch_name?: string | null;
  service_name?: string | null;
};

type Registration = {
  id: string;
  registration_code: string;
  reference?: string | null;
  /** "10:30" when the organisation booked this person a time. */
  appointment_time?: string | null;
  verified: boolean;
  status: 'registered' | 'checked_in' | 'no_show' | 'cancelled';
  guest_name?: string | null;
  guest_phone?: string | null;
  registered_at?: string | null;
  checked_in_at?: string | null;
  user_name?: string | null;
  ticket_number?: string | null;
  ticket_status?: string | null;
};

type RegistrationsPayload = {
  session: AdminSession;
  summary: {
    registered: number; checked_in: number; no_show: number;
    cancelled: number; unverified: number;
  };
  registrations: Registration[];
};

/* ══════════════════════ helpers ══════════════════════ */

const todayISO = () => {
  // Local calendar date. toISOString() would hand back UTC, which west of
  // Greenwich is tomorrow for the last five hours of every day — the session
  // would read as "today" on a screen where the clerk had already gone home.
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function dayLabel(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const date = new Date(y, m - 1, d);
  const diff = Math.round((date.getTime() - new Date(todayISO()).getTime()) / 86_400_000);
  const pretty = date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  if (diff === 0) return `Today · ${pretty}`;
  if (diff === 1) return `Tomorrow · ${pretty}`;
  return pretty;
}

function timeLabel(t?: string | null): string {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, '0')}${suffix}` : `${hour}${suffix}`;
}

/**
 * What a clerk is allowed to be shown when something fails.
 *
 * The API's own refusals are written for the person at the desk — "That access
 * code was not recognised for this session", "This session is full" — and pass
 * through untouched. What must NEVER reach a counter is the transport layer:
 * a clerk with eleven people in front of them was being shown "Missing or
 * invalid Authorization header", which tells them nothing they can act on and
 * makes the product look broken in front of the public.
 *
 * So the test is not "is this an error" but "was this sentence written for a
 * human". Anything that smells like plumbing is replaced with what to do next.
 */
const PLUMBING = /authorization|unauthori|token|HTTP \d|failed to fetch|networkerror|econn|cors|json/i;

function humanError(message: string): string {
  if (!message || PLUMBING.test(message)) {
    return 'We could not reach the system just now. Try once more — if it happens again, take their details on paper and tell your manager.';
  }
  return message;
}

const STATUS_KIND: Record<AdminSession['status'], 'open' | 'busy' | 'soon' | 'closed' | 'neutral'> = {
  draft: 'neutral', open: 'open', in_progress: 'busy',
  closed: 'soon', completed: 'closed', cancelled: 'closed',
};
const STATUS_WORD: Record<AdminSession['status'], string> = {
  draft: 'Draft', open: 'Open', in_progress: 'Running Now',
  closed: 'Not Taking Names', completed: 'Finished', cancelled: 'Cancelled',
};

/** The status in the words of the kind: extra hours are announced, not open for names. */
function statusWord(s: AdminSession): string {
  const kind = kindOf(s);
  if (kind === 'extra_hours') {
    if (s.status === 'open') return 'Announced';
    if (s.status === 'cancelled') return 'Called Off';
  }
  if (kind === 'appointments' && s.status === 'open') return 'Open For Booking';
  return STATUS_WORD[s.status];
}

/** One line on what the session holds, for the list beside it. */
function holdsLine(s: AdminSession): string {
  const kind = kindOf(s);
  if (kind === 'extra_hours') {
    return s.all_services ? 'Every line' : `${s.service_names?.length || 0} ${s.service_names?.length === 1 ? 'line' : 'lines'}`;
  }
  if (kind === 'own_appointments') return `${s.cause_list_count} booked`;
  return `${s.registered_count} of ${s.capacity}`;
}

/* ══════════════════════ check-in ══════════════════════ */

/**
 * The clerk's whole job, on the day. One field, one button, one enormous answer.
 *
 * The result stays on screen until the next code is entered rather than fading:
 * a clerk reads the number out, the person asks them to repeat it, and a toast
 * that has already gone is useless. Errors are equally sticky and say what to do
 * next, because "not recognised" with no follow-up leaves a queue standing.
 */
type SessionPlan = {
  demand: { registered: number; capacity: number; registration_closes_at?: string | null; is_final: boolean };
  service_time: { minutes: number; basis: string; samples: number; declared?: number | null };
  counters_available: number;
  plan: {
    usable: boolean; reason?: string;
    people: number; hours: number; service_minutes: number; per_window: number;
    windows_to_clear: number | null;
    windows_for_target: number | null;
    target_wait_minutes: number | null;
    target_unreachable: boolean;
    proposal: null | {
      windows: number; capacity: number; clears: boolean; shortfall: number;
      hours_to_clear: number; overruns_by_minutes: number;
      expected_wait_minutes: number | null; utilisation_pct: number;
    };
  };
};

/** How much weight the service time can carry, said plainly rather than implied. */
const BASIS_NOTE: Record<string, (n: number) => string> = {
  previous_sittings: (n) => `Measured from ${n} people served at previous sittings of this service.`,
  service_history: (n) => `Measured from ${n} people served on this service.`,
  service_history_thin: (n) => `Measured from only ${n} served — treat as indicative until more of this service has run.`,
  declared: () => 'No history yet for this service, so this is the time the service declares. Replace it with a measurement before promising anything on it.',
};

/**
 * SessionPlanPanel — how many windows this sitting needs.
 *
 * The one forecast in this product that is not a guess. Everything else has to
 * predict how many people will arrive; here they registered, so the headcount is
 * known and the only unknown — minutes per person — comes from history.
 *
 * Two numbers, deliberately separated, because they answer different promises:
 * what it takes to get everyone through the door, and what it takes to get them
 * through without a queue. The second is always the larger, and it is the one an
 * administrator can put in a press release.
 */
function SessionPlanPanel({ session }: { session: AdminSession }) {
  const [windows, setWindows] = useState<number | null>(null);
  const [target, setTarget] = useState(30);

  const q = useQuery({
    queryKey: ['session-plan', session.id, windows, target],
    queryFn: () => api.get<SessionPlan>(
      `/sessions/${session.id}/plan?target_wait=${target}${windows != null ? `&windows=${windows}` : ''}`
    ),
  });

  const d = q.data;
  /* Defaults to what the venue actually has, so the first thing an
     administrator sees is their own arrangement judged, not a blank form. */
  const effectiveWindows = windows ?? d?.counters_available ?? 0;
  useEffect(() => {
    if (windows == null && d?.counters_available) setWindows(d.counters_available);
  }, [d?.counters_available, windows]);

  if (q.isLoading) return <Card title="What This Sitting Needs" cap="Working it out…"><div className="qx-skel" style={{ height: 120, borderRadius: 14 }} /></Card>;
  if (q.error || !d?.plan) {
    return (
      <Card title="What This Sitting Needs" cap="Planning">
        <Note icon={AlertTriangle} tone="warn" title="Could Not Build A Plan"
          body="The sitting needs a length and a service before it can be planned." />
      </Card>
    );
  }
  if (!d.plan.usable) {
    return (
      <Card title="What This Sitting Needs" cap="Planning">
        <Note icon={AlertTriangle} tone="warn" title="Not Enough To Plan On" body={d.plan.reason || ''} />
      </Card>
    );
  }

  const p = d.plan;
  const prop = p.proposal;
  const short = prop && !prop.clears;

  return (
    <Card
      title="What This Sitting Needs"
      cap={d.demand.is_final
        ? `${d.demand.registered} registered · registration has closed`
        : `${d.demand.registered} registered so far · more may still register`}
    >
      {/* The evidence the whole answer rests on, stated before the answer. */}
      <div className="qx-setrow">
        <div>
          <b>{p.service_minutes} min per person</b>
          <small>{(BASIS_NOTE[d.service_time.basis] || (() => ''))(d.service_time.samples)}</small>
        </div>
        <span className={`qx-tag${d.service_time.basis === 'declared' ? ' warn' : ''}`}>
          {d.service_time.basis === 'declared' ? 'Declared' : `${d.service_time.samples} served`}
        </span>
      </div>

      {/* The two answers. */}
      <div className="qx-planrow">
        <div className="qx-planbox">
          <b>{p.windows_to_clear ?? '—'}</b>
          <small>Windows to get everyone through</small>
          <em>{p.per_window} people per window over {p.hours}h</em>
        </div>
        <div className="qx-planbox accent">
          <b>{p.target_unreachable ? '—' : (p.windows_for_target ?? '—')}</b>
          <small>Windows to hold a {p.target_wait_minutes}-minute wait</small>
          <em>{p.target_unreachable
            ? 'Not reachable at any practical number of windows'
            : 'What you could promise publicly'}</em>
        </div>
      </div>

      <div className="qx-setrow">
        <div><b>The Promise You Want To Make</b><small>Nobody waiting longer than this.</small></div>
        <label className="qx-select">
          <select value={target} onChange={(e) => setTarget(Number(e.target.value))} aria-label="Wait time to plan for">
            {[10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}
          </select>
          <ChevronDown />
        </label>
      </div>

      {/* Their own arrangement, judged. */}
      <div className="qx-setrow">
        <div><b>If You Open This Many</b><small>{d.counters_available} windows exist at this venue today.</small></div>
        <div className="qx-stepper">
          <button type="button" onClick={() => setWindows(Math.max(1, effectiveWindows - 1))} aria-label="One window fewer">−</button>
          <span>{effectiveWindows}</span>
          <button type="button" onClick={() => setWindows(effectiveWindows + 1)} aria-label="One window more">+</button>
        </div>
      </div>

      {prop ? (
        <Note
          icon={short ? AlertTriangle : CheckCircle2}
          tone={short ? 'warn' : undefined}
          title={short
            ? `${prop.windows} windows clears ${prop.capacity} of ${p.people}`
            : `${prop.windows} windows clears all ${p.people}`}
          body={short
            ? `${prop.shortfall} people would not be seen. At this width the room takes ${prop.hours_to_clear}h — ${Math.round(prop.overruns_by_minutes / 60 * 10) / 10}h past the end of the sitting.`
            : `Expected wait ${prop.expected_wait_minutes ?? '—'} min at ${prop.utilisation_pct}% utilisation. Finishes in ${prop.hours_to_clear}h of the ${p.hours}h available.`}
        />
      ) : null}

      {prop && !short && prop.utilisation_pct > 85 ? (
        <Note icon={AlertTriangle} tone="warn" title="Running Very Close To Capacity"
          body={`At ${prop.utilisation_pct}% utilisation a single late start or slow customer pushes the whole queue. One more window buys a lot of resilience.`} />
      ) : null}
    </Card>
  );
}

function CheckInPanel({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [result, setResult] = useState<
    | { kind: 'ok'; ticket: string; name: string | null; verified: boolean; repeat: boolean; appointment: string | null }
    | { kind: 'err'; message: string }
    | null
  >(null);

  const checkIn = useMutation({
    mutationFn: (value: string) => api.post<{
      already_checked_in?: boolean;
      verified?: boolean;
      reference?: string | null;
      ticket: { ticket_number: string; guest_name?: string | null };
      appointment?: { time: string; timing: string; message: string | null } | null;
    }>(`/sessions/${sessionId}/check-in`, { code: value }),
    onSuccess: (data) => {
      setResult({
        kind: 'ok',
        ticket: data.ticket?.ticket_number || '—',
        name: data.ticket?.guest_name || null,
        verified: Boolean(data.verified),
        repeat: Boolean(data.already_checked_in),
        appointment: data.appointment?.message || null,
      });
      setCode('');
      onDone();
    },
    onError: (err: Error) => setResult({ kind: 'err', message: humanError(err.message) }),
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = code.trim();
    if (value) checkIn.mutate(value);
  };

  return (
    <Card title="Check Someone In" cap="Ask for their access code and type it exactly as they read it">
      <form onSubmit={submit} className="qx-checkin">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="ABCD-1234"
          aria-label="Access code"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="qx-btn" disabled={!code.trim() || checkIn.isPending}>
          <UserCheck size={14} />{checkIn.isPending ? 'Checking In…' : 'Check In'}
        </button>
      </form>

      {/* Hyphens, spaces and lower case are all accepted by the API, so say so
          once here rather than letting a clerk retype a code that was fine. */}
      <p className="qx-hint">Hyphens, spaces and lower case are all fine.</p>

      {result?.kind === 'ok' ? (
        <div className="qx-callout">
          <small>{result.repeat ? 'Already Checked In — Same Ticket' : 'Checked In · Read This Number Out'}</small>
          <b>{result.ticket}</b>
          <p>
            {result.name ? `${result.name} · ` : ''}
            {result.verified
              ? 'Confirmed against today’s list.'
              : 'Not checked against a list — confirm their paperwork at the counter.'}
          </p>
          {/* On time: called ahead of walk-ins. Late: in the usual order. The
              clerk reads this out, so it is the API's own sentence. */}
          {result.appointment ? <p>{result.appointment}</p> : null}
        </div>
      ) : null}

      {result?.kind === 'err' ? (
        <div style={{ marginTop: 11 }}>
          <Note icon={AlertTriangle} tone="bad" title="Not Checked In" body={result.message} />
        </div>
      ) : null}
    </Card>
  );
}

/* ══════════════════════ saying they're coming ══════════════════════ */

/**
 * The supervisor's and manager's control: can people still say they're coming?
 * Closing stops new names anywhere (app, web, door) and leaves everyone already
 * expected untouched. Checking people in is the desk's job, so it is not
 * offered here.
 */
function RegistrationPanel({ session, onDone }: { session: AdminSession; onDone: () => void }) {
  const terms = useSectorTerms();
  const toggle = useMutation({
    mutationFn: (open: boolean) => api.post<AdminSession>(`/sessions/${session.id}/registration`, { open }),
    onSuccess: () => onDone(),
  });
  const open = session.status === 'open';
  const closed = session.status === 'closed' || session.status === 'draft';
  const capped = kindOf(session) !== 'own_appointments';
  const full = capped && session.places_remaining <= 0;
  const booking = kindOf(session) === 'appointments';

  return (
    <Card title={booking ? 'Booking' : 'Saying They’re Coming'}
      cap={open ? (booking ? 'People can book a time now' : 'People can say they’re coming now') : closed ? 'Not taking names' : statusWord(session)}>
      {open || closed ? (
        <>
          <Note
            icon={open ? Users : ShieldCheck}
            title={open
              ? (full ? 'Open, But Full' : capped ? `Open · ${session.places_remaining} ${booking ? 'Appointments' : 'Places'} Left` : 'Open')
              : 'Closed To New Names'}
            body={open
              ? `${terms.visitor.many} can still ${booking ? 'book a time' : 'say they’re coming'} in the app, on the web or at the door. Close it when the day is full enough or the deadline has passed.`
              : `Nobody new can ${booking ? 'book' : 'say they’re coming'}. The ${session.registered_count} already expected keep their places and check in on the day as normal.`}
          />
          <button
            type="button"
            className={open ? 'qx-btn' : 'qx-btn ghost'}
            style={{ marginTop: 12 }}
            disabled={toggle.isPending}
            onClick={() => toggle.mutate(!open)}
          >
            {toggle.isPending ? 'Saving…' : open ? 'Stop Taking Names' : session.status === 'draft' ? 'Open It Up' : 'Take Names Again'}
          </button>
          {toggle.error ? (
            <div style={{ marginTop: 10 }}>
              <Note icon={AlertTriangle} tone="bad" title="Not Changed" body={humanError((toggle.error as Error).message)} />
            </div>
          ) : null}
        </>
      ) : (
        <Note
          icon={Clock}
          title={session.status === 'in_progress' ? 'Running Now' : session.status === 'completed' ? 'This Session Has Finished' : 'Cancelled'}
          body={session.status === 'in_progress'
            ? `Check-in has started, so no new names are taken. The desks are checking ${lower(terms.visitor.many)} in as they arrive.`
            : 'The record below is what happened.'}
        />
      )}
    </Card>
  );
}

/* ══════════════════════ add someone at the door ══════════════════════ */

/**
 * Not a convenience feature. A court cannot exclude somebody without a
 * smartphone from a court date their summons names, so this path is the
 * difference between a lawful process and an unlawful one — which is also why
 * staff may add a person the eligibility gate refused, and why the API
 * records that as unverified rather than laundering it into a clean row.
 */
function DoorRegisterPanel({ session, onDone }: { session: AdminSession; onDone: () => void }) {
  const terms = useSectorTerms();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ reference: '', surname: '', name: '', phone: '', time: '' });
  const [issued, setIssued] = useState<{ code: string; overridden: boolean } | null>(null);

  const register = useMutation({
    mutationFn: () => api.post<{ registration_code: string; eligibility_overridden?: boolean }>(
      `/sessions/${session.id}/registrations`,
      {
        reference: form.reference.trim(),
        surname: form.surname.trim() || undefined,
        name: form.name.trim() || undefined,
        phone: form.phone.trim() || undefined,
        appointment_time: form.time || undefined,
      },
    ),
    onSuccess: (data) => {
      setIssued({ code: data.registration_code, overridden: Boolean(data.eligibility_overridden) });
      setForm({ reference: '', surname: '', name: '', phone: '', time: '' });
      onDone();
    },
  });

  const idLabel = terms.identifier?.label || 'Reference';

  if (!open) {
    return (
      <button type="button" className="qx-btn ghost" onClick={() => setOpen(true)}>
        <Plus size={14} />Add Someone At The Door
      </button>
    );
  }

  return (
    <Card
      title="Add Someone At The Door"
      cap={`For a ${lower(terms.visitor.one)} who didn’t say they were coming`}
      tools={<button type="button" className="qx-btn ghost" onClick={() => { setOpen(false); setIssued(null); }}><X size={14} />Close</button>}
    >
      <div className="qx-fieldrow">
        <label>
          <span>{idLabel}</span>
          <input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder={terms.identifier?.hint || ''} />
        </label>
        {session.second_factor === 'surname' ? (
          <label>
            <span>Surname</span>
            <input value={form.surname} onChange={(e) => setForm({ ...form, surname: e.target.value })} />
          </label>
        ) : null}
        <label>
          <span>Name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label>
          <span>Phone <small>Optional</small></span>
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        </label>
        <label>
          <span>Appointment Time <small>Optional</small></span>
          <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
        </label>
      </div>

      <button
        type="button"
        className="qx-btn"
        style={{ marginTop: 12 }}
        disabled={!form.reference.trim() || register.isPending}
        onClick={() => register.mutate()}
      >
        <Plus size={14} />{register.isPending ? 'Adding…' : 'Add Them And Issue A Code'}
      </button>

      {register.isError ? (
        <div style={{ marginTop: 11 }}>
          <Note icon={AlertTriangle} tone="bad" title="Not Added" body={humanError((register.error as Error).message)} />
        </div>
      ) : null}

      {issued ? (
        <div className="qx-callout">
          <small>Access Code · Write It On Their Slip</small>
          <b>{issued.code}</b>
          <p>
            {issued.overridden
              ? 'This person was not on today’s list. They are added as not checked, so look at their paperwork.'
              : 'Give them this code, then check them in with it.'}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

/* ══════════════════════ who can come ══════════════════════ */

/**
 * The organisation's own list: a court's cause list, a pension office's
 * bookings, an amnesty list, exported from whatever it already uses and pasted
 * or chosen as a CSV. For appointments it booked, the list is the session; for
 * the other kinds it limits who can say they're coming, and marks each person
 * as checked against it.
 */
function WhoCanComeCard({ session, canEdit, onDone }: { session: AdminSession; canEdit: boolean; onDone: () => void }) {
  const kind = kindOf(session);
  const booked = kind === 'own_appointments';
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [replace, setReplace] = useState(true);
  const [fileError, setFileError] = useState('');
  const entries = useMemo(() => parseList(raw), [raw]);
  const count = session.cause_list_count;

  const chooseFile = async (file: File | undefined) => {
    setFileError('');
    if (!file) return;
    if (!LIST_FILE.test(file.name)) { setFileError(LIST_FILE_HINT); return; }
    setRaw(await file.text());
  };

  const load = useMutation({
    mutationFn: () => api.post<{ imported: number; skipped: Array<{ reference: string; reason: string }>; cause_list_count: number }>(
      `/sessions/${session.id}/cause-list`,
      { entries, replace },
    ),
    onSuccess: () => { setRaw(''); setOpen(false); onDone(); },
  });

  const cap = booked
    ? 'The appointments you booked. Each person checks in with the reference on it.'
    : session.requires_eligibility
      ? `Only people on this list can say they’re coming${session.second_factor === 'surname' ? ', and they give their surname too' : ''}.`
      : 'Anyone can come. Load a list to check people against it.';

  return (
    <Card title={<>Who Can Come<span className="qx-count">{count}</span></>} cap={cap}
      tools={canEdit && open ? (
        <button type="button" className="qx-btn ghost" onClick={() => setOpen(false)}><X size={14} />Close</button>
      ) : null}>
      {!open ? (
        count ? (
          <div className="qx-setrow">
            <div><b>On The List</b><small>{booked ? 'Checked in by reference or code when they arrive.' : 'Checked against when somebody says they’re coming.'}</small></div>
            <span className="qx-tag">{count} {count === 1 ? 'person' : 'people'}</span>
          </div>
        ) : booked || session.requires_eligibility ? (
          <Note icon={AlertTriangle} tone="warn" title="No List Loaded Yet"
            body={booked ? 'Nobody can check in until your list of appointments is loaded.' : 'Load it before people start saying they’re coming, so each one can be checked against it.'} />
        ) : (
          <p className="qx-hint" style={{ marginTop: 0 }}>No list. Everyone who says they’re coming is shown as not checked against one.</p>
        )
      ) : null}
      {canEdit && !open ? (
        <button type="button" className="qx-btn ghost" style={{ marginTop: 12 }} onClick={() => setOpen(true)}>
          <FileUp size={14} />{count ? 'Replace The List' : 'Load The List'}
        </button>
      ) : null}
      {open ? (
        <>
          <textarea className="qx-textarea" value={raw} onChange={(e) => setRaw(e.target.value)} rows={8} spellCheck={false}
            placeholder={booked ? 'PEN-20391, Ivy Lawrence, 10:00\nPEN-20412, Calvin Douglas, 10:00' : 'TKT-040013, Wright, Court 3\nTKT-040026, Campbell, Court 3'}
            aria-label="Paste the list" />
          <label className="qx-btn ghost" style={{ marginTop: 8, display: 'inline-flex', cursor: 'pointer' }}>
            <FileUp size={14} />Choose A File
            <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden
              onChange={(e) => { void chooseFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {fileError ? <p className="qx-hint" role="alert">{fileError}</p> : null}
          <p className="qx-hint">
            {listSummary(entries)}
            {entries.some((e) => e.time)
              ? ` Check-in opens ${session.appointment_window?.early ?? 15} minutes before each time and the time is held ${session.appointment_window?.late ?? 10} minutes after.`
              : ''}
          </p>
          {count ? (
            <label className="qx-checkline">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              <span>Replace the {count} already on the list</span>
            </label>
          ) : null}
          <button type="button" className="qx-btn" style={{ marginTop: 12 }}
            disabled={!entries.length || load.isPending} onClick={() => load.mutate()}>
            <FileUp size={14} />{load.isPending ? 'Loading…' : `Load ${entries.length || ''} ${entries.length === 1 ? 'Person' : 'People'}`.replace('  ', ' ')}
          </button>
          {load.isError ? (
            <div style={{ marginTop: 11 }}>
              <Note icon={AlertTriangle} tone="bad" title="Not Loaded" body={humanError((load.error as Error).message)} />
            </div>
          ) : null}
        </>
      ) : null}
      {load.isSuccess && !open ? (
        <div style={{ marginTop: 11 }}>
          <Note icon={CheckCircle2} title={`${load.data.cause_list_count} On The List`}
            body={load.data.skipped.length
              ? `${load.data.imported} loaded. ${load.data.skipped.length} skipped: ${load.data.skipped.slice(0, 3).map((s) => `${s.reference} (${s.reason})`).join(', ')}${load.data.skipped.length > 3 ? '…' : ''}`
              : `${load.data.imported} loaded.`} />
        </div>
      ) : null}
    </Card>
  );
}

/* ══════════════════════ extra hours ══════════════════════ */

/**
 * Extra hours have nobody to expect and nothing to check in, so the only thing
 * to run is the notice: what it says, from when the app shows it, and taking it
 * back if the opening is called off.
 */
function NoticeCard({ session, canEdit, onDone }: { session: AdminSession; canEdit: boolean; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const status = useMutation({
    mutationFn: (to: 'open' | 'cancelled') => api.put<AdminSession>(`/sessions/${session.id}`, { status: to }),
    onSuccess: () => { setConfirm(false); onDone(); },
  });
  const shows = session.announce_from ? dayLabel(session.announce_from) : null;
  const live = session.status === 'open' || session.status === 'in_progress';
  return (
    <Card title="The Notice" cap={session.status === 'draft' ? 'Not shown to anyone yet' : live
      ? (shows && session.announce_from! > todayISO() ? `Shows in the app from ${shows}` : 'Showing in the app now')
      : statusWord(session)}>
      <p className="qx-ns-notice">{session.description || 'No notice written. People see only the times and the services.'}</p>
      {canEdit && session.status === 'draft' ? (
        <button type="button" className="qx-btn" style={{ marginTop: 12 }} disabled={status.isPending}
          onClick={() => status.mutate('open')}>{status.isPending ? 'Saving…' : 'Announce The Extra Hours'}</button>
      ) : null}
      {canEdit && live && !confirm ? (
        <button type="button" className="qx-btn ghost" style={{ marginTop: 12 }} onClick={() => setConfirm(true)}>
          <X size={14} />Call Off The Extra Hours
        </button>
      ) : null}
      {confirm ? (
        <div style={{ marginTop: 12 }}>
          <Note icon={AlertTriangle} tone="warn" title="Take The Notice Down?"
            body="The notice leaves the app and the lines do not open at these hours. People already in a line keep their place." />
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="qx-btn" disabled={status.isPending} onClick={() => status.mutate('cancelled')}>
              {status.isPending ? 'Saving…' : 'Call It Off'}
            </button>
            <button type="button" className="qx-btn ghost" onClick={() => setConfirm(false)}>Keep It</button>
          </div>
        </div>
      ) : null}
      {status.isError ? (
        <div style={{ marginTop: 10 }}>
          <Note icon={AlertTriangle} tone="bad" title="Not Changed" body={humanError((status.error as Error).message)} />
        </div>
      ) : null}
    </Card>
  );
}

/* ══════════════════════ data seam ══════════════════════
   Same contract as the Executive, Manager, Supervisor and Line tabs: the screen
   reads from a context whose DEFAULT is a fixture set, so the DEV design
   preview renders the real component with no provider, no account and no
   backend, while the live app supplies one.

   This is not a testing convenience. The house rule is that a screen is not
   verified until it has been walked, and a screen that can only be reached by
   signing in as a tenant that happens to have data is a screen nobody walks. */

export type SessionsData = {
  sessions: AdminSession[];
  detail: RegistrationsPayload | null;
  loading: boolean;
  /** Managers and executives create sessions and load lists. */
  canEdit: boolean;
  /** Register a walk-up at the door: the people in the branch (supervisor, manager). */
  canDoor: boolean;
  /** End the day: supervisor, manager and executive. */
  canClose: boolean;
  /* Who is looking, which decides the panel beside the list:
     'desk'    — line staff: check people in as they arrive.
     'oversee' — supervisors, managers, executives: open and close registration.
     Check-in belongs with whoever is at the door; running the day belongs
     with whoever is responsible for it. */
  mode?: 'desk' | 'oversee';
  active: string;
  onSelect: (id: string) => void;
  onRefresh: () => void;
  businessId?: string;
  branchId?: string | null;
  /** What the New Session form offers: the business's services and branches. */
  services?: Named[];
  branches?: Named[];
};

/* The Saturday sitting, as it looks the morning it runs. Chosen over a tidy
   half-empty fixture because the states worth LOOKING at are the awkward ones:
   a mix of arrived and expected, a no-show already recorded, and registrations
   that nobody could vouch for because no list was loaded. */
const FX_REGS: Registration[] = [
  { id: 'r1', registration_code: 'W7TH-JCM4', reference: 'TKT-040013', verified: true, status: 'checked_in', guest_name: 'Delroy Wright', checked_in_at: '2026-08-22T09:04:00', ticket_number: 'PAY-001', ticket_status: 'served' },
  { id: 'r2', registration_code: 'KQDP-3X6A', reference: 'TKT-040026', verified: true, status: 'checked_in', guest_name: 'Simone Case', checked_in_at: '2026-08-22T09:07:00', ticket_number: 'PAY-002', ticket_status: 'in_service' },
  { id: 'r3', registration_code: 'HFNW-7C9M', reference: 'TKT-040039', verified: true, status: 'checked_in', guest_name: 'Andre Gayle', checked_in_at: '2026-08-22T09:12:00', ticket_number: 'PAY-003', ticket_status: 'waiting' },
  { id: 'r4', registration_code: 'RTAY-4KQ6', reference: 'TKT-040052', verified: false, status: 'checked_in', guest_name: 'Nadia Blake', checked_in_at: '2026-08-22T09:19:00', ticket_number: 'PAY-004', ticket_status: 'waiting' },
  { id: 'r5', registration_code: 'MXCE-9GH3', reference: 'TKT-040065', verified: true, status: 'registered', guest_name: 'Kemar Wisdom' },
  { id: 'r6', registration_code: 'PJTW-6DA7', reference: 'TKT-040078', verified: false, status: 'registered', guest_name: 'Tashi Cameron' },
  { id: 'r7', registration_code: 'CQKF-4NX9', reference: 'TKT-040091', verified: true, status: 'registered', guest_name: 'Oneil Grant' },
  { id: 'r8', registration_code: 'YAHM-7PT3', reference: 'TKT-040104', verified: true, status: 'no_show', guest_name: 'Racquel Dixon' },
];

const FX_SESSIONS: AdminSession[] = [
  {
    id: 'ses-court-sat', business_id: 'biz-court-001', branch_id: 'br-court-camp', service_id: 'svc-court-pay',
    name: 'Saturday Traffic Ticket Sitting — Camp Road',
    description: 'Extra Saturday sitting to clear outstanding traffic tickets. Four judges sitting.',
    session_date: todayISO(), starts_at: '09:00:00', ends_at: '16:00:00',
    capacity: 400, requires_eligibility: true, second_factor: 'surname',
    arrive_minutes_before: 30, status: 'in_progress',
    registered_count: 87, checked_in_count: 44, places_remaining: 313, cause_list_count: 312,
    location_name: 'Camp Road Traffic Court', location_address: '36 Camp Road, Kingston 5',
    branch_name: 'Camp Road Traffic Court', service_name: 'Ticket Payment',
  },
  {
    id: 'ses-court-night', business_id: 'biz-court-001', branch_id: 'br-court-camp', service_id: 'svc-court-plea',
    name: 'Evening Sitting — Plea & Mitigation',
    session_date: '2026-09-04', starts_at: '17:00:00', ends_at: '21:00:00',
    capacity: 120, requires_eligibility: false, second_factor: 'none',
    arrive_minutes_before: 20, status: 'open',
    registered_count: 34, checked_in_count: 0, places_remaining: 86, cause_list_count: 0,
    location_name: 'Camp Road Traffic Court', location_address: '36 Camp Road, Kingston 5',
    branch_name: 'Camp Road Traffic Court', service_name: 'Plea & Mitigation',
  },
  {
    id: 'ses-court-extra', kind: 'extra_hours', business_id: 'biz-court-001', branch_id: 'br-court-camp', service_id: null,
    service_ids: ['svc-court-pay', 'svc-court-fines'], service_names: ['Ticket Payment', 'Court Fines'], all_services: false,
    name: 'Saturday Opening — Fines And Tickets',
    description: 'Camp Road Traffic Court is open on Saturday 12 September, from 9:00 AM to 1:00 PM, for Ticket Payment and Court Fines. Come in, or join the line from the app.',
    session_date: '2026-09-12', starts_at: '09:00:00', ends_at: '13:00:00', announce_from: '2026-09-05',
    capacity: 0, requires_eligibility: false, second_factor: 'none', status: 'open',
    registered_count: 0, checked_in_count: 0, places_remaining: 0, cause_list_count: 0,
    location_name: 'Camp Road Traffic Court', location_address: '36 Camp Road, Kingston 5',
    branch_name: 'Camp Road Traffic Court',
  },
];

const FX_SERVICES: Named[] = [
  { id: 'svc-court-pay', name: 'Ticket Payment' }, { id: 'svc-court-plea', name: 'Plea & Mitigation' },
  { id: 'svc-court-fines', name: 'Court Fines' }, { id: 'svc-court-lic', name: 'Licence Enquiries' },
  { id: 'svc-court-gen', name: 'General Enquiries' },
];
const FX_BRANCHES: Named[] = [{ id: 'br-court-camp', name: 'Camp Road Traffic Court', address: '36 Camp Road, Kingston 5' }];

export const SESSIONS_FIXTURES: SessionsData = {
  sessions: FX_SESSIONS,
  detail: {
    session: FX_SESSIONS[0],
    /* Reconciles with registered_count 87 = 43 still expected + 44 arrived.
       A fixture whose totals do not add up teaches whoever reads the preview
       to accept numbers that do not add up. */
    summary: { registered: 43, checked_in: 44, no_show: 6, cancelled: 2, unverified: 21 },
    registrations: FX_REGS,
  },
  loading: false,
  canEdit: true,
  canDoor: true,
  canClose: true,
  mode: 'oversee',
  active: 'ses-court-sat',
  businessId: 'biz-court-001',
  branchId: 'br-court-camp',
  services: FX_SERVICES,
  branches: FX_BRANCHES,
  onSelect: () => undefined,
  onRefresh: () => undefined,
};

/** The other half of the preview's job: prove the empty state was designed. */
export const SESSIONS_EMPTY: SessionsData = {
  ...SESSIONS_FIXTURES, sessions: [], detail: null, active: '',
};

const SessionsCtx = createContext<SessionsData>(SESSIONS_FIXTURES);
export const SessionsDataProvider = SessionsCtx.Provider;
const useSessions = () => useContext(SessionsCtx);

/** The preview's stand-in for the live wrapper: picking a session in the list opens it. */
export function SessionsPreview({ value }: { value: SessionsData }) {
  const [active, setActive] = useState(value.active);
  const session = value.sessions.find((s) => s.id === active);
  const detail = !session ? null : session.id === value.detail?.session.id ? value.detail : {
    session,
    summary: { registered: session.registered_count, checked_in: session.checked_in_count, no_show: 0, cancelled: 0, unverified: 0 },
    registrations: [],
  };
  return (
    <SessionsDataProvider value={{ ...value, active, detail, onSelect: setActive }}>
      <SessionsScreen />
    </SessionsDataProvider>
  );
}

/* ══════════════════════ the screen ══════════════════════ */

const REG_GRID = 'minmax(0,1.3fr) minmax(0,1.2fr) 108px 104px 88px';
/* Without a list there is no reference to show, so the column goes rather
   than standing empty on every row. */
const REG_GRID_NOREF = 'minmax(0,1.8fr) 108px 120px 96px';

type RegFilter = 'all' | Registration['status'];
const REG_FILTERS: Array<[RegFilter, string]> = [
  ['all', 'Everyone'], ['registered', 'Expected'], ['checked_in', 'Arrived'], ['no_show', 'Did Not Come'], ['cancelled', 'Cancelled'],
];

/** Extracted only so the screen below reads as a layout rather than 40 lines of table. */
function SessionRegistrations({ terms, rows, q, onSearch, filter, onFilter, showReference }: {
  terms: ReturnType<typeof useSectorTerms>;
  rows: Registration[];
  /** True for a session checked against a list: the reference is the person's
   *  booking or approval number on that list (PA-26-1041, a ticket number). */
  showReference: boolean;
  q: string;
  onSearch: (v: string) => void;
  filter: RegFilter;
  onFilter: (f: RegFilter) => void;
}) {
  const shown = filter === 'all' ? rows : rows.filter((r) => r.status === filter);
  const countOf = (f: RegFilter) => (f === 'all' ? rows.length : rows.filter((r) => r.status === f).length);
  return (
    <Card
      title={<>Who Is Expected<span className="qx-count">{rows.length}</span></>}
      cap="Everyone holding a place, and whether they have arrived"
    >
      <div className="qx-lt-bar">
        <small>People</small>
        <div className="qx-fchips" role="group" aria-label="People">
          {REG_FILTERS.filter(([k]) => k === 'all' || k === filter || countOf(k) > 0).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={filter === k}
              className={`qx-fchip${filter === k ? ' on' : ''}`}
              onClick={() => onFilter(k)}>{label}<b>{countOf(k)}</b></button>
          ))}
        </div>
      </div>
      <div className="qx-lt-search">
        <InlineSearch value={q} onChange={onSearch} placeholder="Name, check-in code or list reference" />
      </div>
      <Table
        grid={showReference ? REG_GRID : REG_GRID_NOREF}
        columns={showReference
          ? [terms.visitor.one, terms.identifier?.label || 'Booking Reference', 'Check-In Code', 'Status', 'Ticket']
          : [terms.visitor.one, 'Check-In Code', 'Status', 'Ticket']}
        items={shown}
        empty={q ? `Nobody matches “${q}”.` : filter !== 'all' ? 'Nobody in this group.' : 'Nobody has said they’re coming yet.'}
        renderRow={(r) => (
          <Row key={r.id} grid={showReference ? REG_GRID : REG_GRID_NOREF}>
            <span className="qx-strong">
              {r.user_name || r.guest_name || '—'}
              {r.appointment_time ? <small className="qx-mono" style={{ display: 'block', fontWeight: 500 }}>Appointment {r.appointment_time}</small> : null}
            </span>
{showReference ? (
            <span className="qx-ref">
              {r.reference || '—'}
              {/* The whole point of the flag. A tick means the organisation's own
                  list vouched for them; the query mark means nobody did. */}
              {r.verified
                ? <ShieldCheck size={13} className="qx-ok" aria-label="Confirmed against the list" />
                : <ShieldQuestion size={13} className="qx-unk" aria-label="Not checked against a list" />}
            </span>
            ) : null}
            <span className="qx-mono">{r.registration_code}</span>
            <span>
              {r.status === 'checked_in' ? <Status kind="open">Arrived</Status>
                : r.status === 'no_show' ? <Status kind="closed">Did Not Come</Status>
                  : r.status === 'cancelled' ? <Status kind="closed">Cancelled</Status>
                    : <Status kind="soon">Expected</Status>}
            </span>
            <span className="qx-mono">
              {r.ticket_number ? <><Ticket size={12} /> {r.ticket_number}</> : '—'}
            </span>
          </Row>
        )}
      />
    </Card>
  );
}

/** Today's sessions first, then what is coming, then what has finished. */
function SessionList({ list, active, today, canEdit, onSelect, onCreate, onHide }: {
  list: AdminSession[]; active: string; today: string; canEdit: boolean;
  onSelect: (id: string) => void; onCreate: () => void; onHide: () => void;
}) {
  const byTime = (a: AdminSession, b: AdminSession) => a.starts_at.localeCompare(b.starts_at);
  const groups: Array<[string, AdminSession[]]> = [
    ['Today', list.filter((s) => s.session_date === today).sort(byTime)],
    ['Coming Up', list.filter((s) => s.session_date > today).sort((a, b) => a.session_date.localeCompare(b.session_date) || byTime(a, b))],
    ['Earlier', list.filter((s) => s.session_date < today).sort((a, b) => b.session_date.localeCompare(a.session_date) || byTime(a, b))],
  ];
  return (
    <Card title="Sessions" tools={
      <button type="button" className="qx-btn ghost" aria-label="Hide the sessions" onClick={onHide}><PanelLeftClose /></button>
    }>
      {canEdit ? (
        <button type="button" className="qx-btn qx-seslist-new" onClick={onCreate}><Plus size={14} />New Session</button>
      ) : null}
      <div className="qx-seslist">
        {groups.filter(([, items]) => items.length).map(([label, items]) => (
          <div key={label}>
            <h4>{label}</h4>
            {items.map((s) => (
              <button key={s.id} type="button" className={s.id === active ? 'on' : ''} onClick={() => onSelect(s.id)}>
                <b>{s.name}</b>
                <small>
                  {s.session_date === today
                    ? `${timeLabel(s.starts_at)}${s.ends_at ? `–${timeLabel(s.ends_at)}` : ''}`
                    : dayLabel(s.session_date).replace(/^Tomorrow · .*/, 'Tomorrow')}
                  {' · '}{holdsLine(s)}
                </small>
              </button>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Nobody wants "The 0 who never arrived", or "1 people". */
function closeWarning(notArrived: number): string {
  const who = notArrived === 0 ? ''
    : notArrived === 1 ? 'The 1 person who hasn’t arrived will be marked as a no-show. '
      : `The ${notArrived} people who haven\u2019t arrived will be marked as no-shows. `;
  return `${who}Check-in will close.`;
}

export function SessionsScreen() {
  const terms = useSectorTerms();
  const d = useSessions();
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<RegFilter>('all');
  const [showList, setShowList] = useState(true);

  const list = d.sessions;
  const today = todayISO();
  const active = d.active;
  const selectedId = active;
  const setSelectedId = d.onSelect;
  const businessId = d.businessId;
  const branchId = d.branchId;
  const canEdit = d.canEdit;
  const refresh = d.onRefresh;

  /* Ending before the planned time is an interruption, so it needs a reason. */
  const [endReason, setEndReason] = useState('');
  const close = useMutation({
    mutationFn: () => api.post<{ marked_no_show: number }>(`/sessions/${active}/close`, { reason: endReason.trim() }),
    onSuccess: refresh,
  });

  const session = d.detail?.session;
  const summary = d.detail?.summary;
  const isToday = session?.session_date === today;

  const shown = useMemo(() => {
    const rows = d.detail?.registrations || [];
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((r) => `${r.reference ?? ''} ${r.guest_name ?? ''} ${r.user_name ?? ''} ${r.registration_code}`
      .toLowerCase().includes(needle));
  }, [d.detail, q]);

  if (creating && businessId) {
    return (
      <NewSessionPanel
        businessId={businessId}
        branchId={branchId}
        branches={d.branches || []}
        services={d.services || []}
        onCancel={() => setCreating(false)}
        onCreated={(id) => { setCreating(false); setSelectedId(id); refresh(); }}
      />
    );
  }

  if (d.loading) {
    return <div className="qx-empty">Loading sessions…</div>;
  }

  if (!list.length) {
    return (
      <div className="qx-grid">
        <Card span={12} title="No Sessions Yet" cap="A session is a day outside the ordinary">
          <div style={{ maxWidth: 620 }}>
            <Note
              icon={CalendarDays}
              title="What A Session Is For"
              body={`An ordinary queue is for a day the doors are simply open. A session is anything else: extra opening hours on a Saturday, appointments you booked or ${lower(terms.visitor.many)} pick, or a day with limited places that people let you know they’re coming to.`}
            />
          </div>
          {canEdit ? (
            // Width matched to the explanation above it. A button stretched to
            // the full twelve columns reads as a banner, not a thing to press.
            <div style={{ maxWidth: 620, marginTop: 14 }}>
              <button type="button" className="qx-btn" onClick={() => setCreating(true)}>
                <Plus size={14} />Create The First Session
              </button>
            </div>
          ) : (
            // A supervisor cannot create one, so tell them who can rather than
            // leaving them on a screen with nothing on it and no explanation.
            <p className="qx-hint" style={{ maxWidth: 620, marginTop: 14 }}>
              Your branch manager sets these up. Once a session exists you will be able to check people in from here.
            </p>
          )}
        </Card>
      </div>
    );
  }

  const open = isToday && session?.status !== 'completed' && session?.status !== 'cancelled';
  const kind = session ? kindOf(session) : 'places';
  const lines = session?.service_names || [];
  const lineWords = kind === 'extra_hours'
    ? (session?.all_services ? 'every line' : joinNames(lines))
    : session?.service_name ? `${session.service_name} line` : null;
  const deskCheckIn = d.mode === 'desk' && open && session ? <CheckInPanel sessionId={session.id} onDone={refresh} /> : null;

  return (
    <div className={`qx-ses${showList ? '' : ' no-list'}`}>
      {showList ? (
        <SessionList list={list} active={active} today={today} canEdit={canEdit}
          onSelect={setSelectedId} onCreate={() => setCreating(true)} onHide={() => setShowList(false)} />
      ) : null}

      {session ? (
        <div className="qx-ses-main">
          <div className="qx-ses-head">
            {!showList ? (
              <button type="button" className="qx-btn ghost" onClick={() => setShowList(true)}><PanelLeftOpen />Sessions</button>
            ) : null}
            <span className="qx-ses-ic"><CalendarDays /></span>
            <div style={{ minWidth: 0 }}>
              <h2>{session.name}<Status kind={STATUS_KIND[session.status]}>{statusWord(session)}</Status><span className="qx-tag">{KIND_COPY[kind].short}</span></h2>
              <p>
                {[
                  `${dayLabel(session.session_date)}, ${timeLabel(session.starts_at)}${session.ends_at ? ` to ${timeLabel(session.ends_at)}` : ''}`,
                  lineWords ? lineWords.charAt(0).toUpperCase() + lineWords.slice(1) : null,
                  session.location_name,
                ].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>

          {kind === 'extra_hours' ? (
            <div className="qx-grid">
              <Stat span={4} icon={Clock} label={isToday ? 'Open Today' : 'Open'}
                value={timeLabel(session.starts_at)} unit={session.ends_at ? `– ${timeLabel(session.ends_at)}` : undefined}
                foot={dayLabel(session.session_date)} />
              <Stat span={4} icon={ListChecks} label="Lines Open"
                value={session.all_services ? 'All' : `${lines.length}`}
                foot={session.all_services ? 'Every service, including any added later' : joinNames(lines)} />
              <Stat span={4} icon={Megaphone} label="The Notice"
                value={session.status === 'draft' ? 'Draft' : session.status === 'cancelled' ? 'Called Off'
                  : session.announce_from && session.announce_from > today ? 'Waiting' : 'Showing'}
                foot={session.status === 'draft' ? 'Nobody sees it until you announce it.'
                  : session.status === 'cancelled' ? 'It was taken down and the lines stay shut.'
                    : session.announce_from && session.announce_from > today ? `It appears in the app on ${dayLabel(session.announce_from)}.`
                      : 'People see it on the branch page now.'} />
            </div>
          ) : (
            <div className="qx-grid">
              {kind === 'own_appointments' ? (
                <Stat span={3} icon={ClipboardList} label="Booked"
                  value={`${session.cause_list_count}`} unit="on your list"
                  foot={session.cause_list_count ? 'Each checks in with their reference' : 'No list loaded yet'}
                  tone={session.cause_list_count ? 'primary' : 'warn'} />
              ) : (
                <Stat span={3} icon={Users} label={kind === 'appointments' ? 'Times Taken' : 'Places Taken'}
                  value={`${session.registered_count}`} unit={`of ${session.capacity}`}
                  foot={session.places_remaining
                    ? kind === 'appointments'
                      ? `${session.places_remaining} left · ${session.slot_minutes} min each, ${session.per_slot} at a time`
                      : `${session.places_remaining} still available`
                    : 'Full — no further places'}
                  tone={session.places_remaining ? 'primary' : 'warn'} />
              )}
              <Stat
                span={3} icon={UserCheck} label="Arrived"
                /* Both of these and the first tile are the session's own SQL
                   counts. Mixing in the row-derived summary here is how a screen
                   ends up reporting 87 places taken and 4 people arrived out of 8. */
                value={`${session.checked_in_count}`}
                foot={`${Math.max(0, (kind === 'own_appointments' ? session.cause_list_count : session.registered_count) - session.checked_in_count)} still to arrive`}
              />
              {kind === 'own_appointments' ? (
                <Stat span={3} icon={ShieldCheck} label="Check-In Opens"
                  value={`${session.appointment_window?.early ?? 15}`} unit="min before"
                  foot={`Each time is held ${session.appointment_window?.late ?? 10} minutes after`} />
              ) : (
                <Stat
                  span={3} icon={session.cause_list_count ? ShieldCheck : ShieldQuestion}
                  label={session.cause_list_count ? 'Confirmed Against The List' : 'Nothing To Check Against'}
                  value={session.cause_list_count
                    ? `${Math.max(0, (summary ? summary.registered + summary.checked_in + summary.no_show : 0) - (summary?.unverified ?? 0))}`
                    : `${summary?.unverified ?? 0}`}
                  /* Not a warning. With no list loaded EVERY name is unchecked,
                     and that is the normal working state — the counter check
                     catches what we cannot. Red here would cry wolf all day. */
                  foot={session.cause_list_count
                    ? `${summary?.unverified ?? 0} not on the list`
                    : 'No list loaded — confirm paperwork at the counter'}
                />
              )}
              <Stat
                span={3} icon={Clock} label={isToday ? 'Today' : 'Starts'}
                value={timeLabel(session.starts_at)}
                unit={session.ends_at ? `– ${timeLabel(session.ends_at)}` : undefined}
                foot={kind === 'places' && session.arrive_minutes_before
                  ? `Told to arrive ${session.arrive_minutes_before} min early`
                  : dayLabel(session.session_date)}
              />
            </div>
          )}

          {/* Two columns that each stack to their own height, so a short card
              on one side never leaves a hole beside a long table on the other. */}
          <div className="qx-ses-cols">
            {kind === 'extra_hours' ? (
              <div className="qx-stack">
                <Card title={<>Lines Open<span className="qx-count">{session.all_services ? 'All' : lines.length}</span></>}
                  cap={`${timeLabel(session.starts_at)} to ${timeLabel(session.ends_at)}, ${dayLabel(session.session_date)}`}>
                  {session.all_services ? (
                    <p className="qx-hint" style={{ marginTop: 0 }}>Every line at this branch opens, including any service added before the day.</p>
                  ) : lines.map((name) => (
                    <div key={name} className="qx-setrow">
                      <div><b>{name}</b><small>Joined at the door or from the app, as on any day.</small></div>
                      <span className="qx-tag">{timeLabel(session.starts_at)}–{timeLabel(session.ends_at)}</span>
                    </div>
                  ))}
                </Card>
                <Card title="How It Runs" cap="Nobody signs up for extra hours">
                  <ul className="qx-ns-day">
                    {howItRuns('extra_hours', { from: session.starts_at, lines: lineWords || 'the lines', early: 0, late: 0 })
                      .map((line) => <li key={line}><CheckCircle2 aria-hidden="true" />{line}</li>)}
                  </ul>
                </Card>
              </div>
            ) : (
              <div className="qx-stack">
                {deskCheckIn}

                <SessionRegistrations terms={terms} rows={shown} q={q} onSearch={setQ} filter={filter} onFilter={setFilter}
                  showReference={Boolean(session.requires_eligibility || shown.some((r) => r.reference))} />

                {d.canDoor ? (
                  <Card title="At The Door" cap={`A ${lower(terms.visitor.one)} who arrives without saying they were coming`}>
                    <DoorRegisterPanel session={session} onDone={refresh} />
                  </Card>
                ) : null}

                <Card title="The Day At A Glance" cap="What the record will show afterwards">
                  <div className="qx-setrow"><div><b>Arrived</b><small>Checked in so far.</small></div><span className="qx-tag">{session.checked_in_count}</span></div>
                  <div className="qx-setrow"><div><b>Still Expected</b><small>Said they’re coming, not here yet.</small></div><span className="qx-tag">{summary?.registered ?? 0}</span></div>
                  <div className="qx-setrow"><div><b>Did Not Come</b><small>A place nobody used.</small></div><span className="qx-tag">{summary?.no_show ?? 0}</span></div>
                  <div className="qx-setrow"><div><b>Gave The Place Back</b><small>Cancelled before the day.</small></div><span className="qx-tag">{summary?.cancelled ?? 0}</span></div>
                  <div className="qx-setrow">
                    <div><b>Not Checked Against A List</b><small>{session.cause_list_count ? 'Added anyway, so confirm at the counter.' : 'No list was loaded for this session.'}</small></div>
                    <span className="qx-tag">{summary?.unverified ?? 0}</span>
                  </div>
                </Card>
              </div>
            )}

            <div className="qx-stack">
              {kind === 'extra_hours' ? <NoticeCard session={session} canEdit={canEdit} onDone={refresh} />
                : d.mode !== 'desk'
                  ? <RegistrationPanel session={session} onDone={refresh} />
                  : !open ? (
                    <Card title="Check-In Opens On The Day" cap={dayLabel(session.session_date)}>
                      <Note
                        icon={Clock}
                        title={session.status === 'completed' ? 'This Session Has Finished' : 'Not Today'}
                        body={session.status === 'completed'
                          ? 'Nobody else can check in. The record below is what happened.'
                          : `People can say they’re coming now, but they can only check in on ${dayLabel(session.session_date).replace(/^.*· /, '')}. Checking in creates their place in the line, so it has to be the day they are actually here.`}
                      />
                    </Card>
                  ) : null}

              {kind !== 'extra_hours' ? <SessionPlanPanel session={session} /> : null}

              {kind !== 'extra_hours' && (kind === 'own_appointments' || canEdit || session.requires_eligibility || session.cause_list_count)
                ? <WhoCanComeCard session={session} canEdit={canEdit} onDone={refresh} />
                : null}

              <Card title="Where And What" cap="What people see in the app">
                <div className="qx-setrow">
                  <div><b>Where</b><small>{[session.location_name, session.location_address].filter(Boolean).join(', ') || 'Not set'}</small></div>
                  <MapPin size={15} aria-hidden="true" className="qx-faint" />
                </div>
                {kind !== 'extra_hours' ? (
                  <div className="qx-setrow">
                    <div><b>Which Line They Join</b><small>Checking in puts them into this line.</small></div>
                    <span className="qx-tag">{session.service_name || 'Not set'}</span>
                  </div>
                ) : null}
                {kind !== 'extra_hours' && session.description ? (
                  <div className="qx-setrow"><div><b>What They Were Told</b><small>{session.description}</small></div></div>
                ) : null}
                {kind !== 'extra_hours' && !session.service_name ? (
                  <div style={{ marginTop: 12 }}>
                    <Note icon={AlertTriangle} tone="warn" title="No Line Set For This Session"
                      body="Nobody can be checked in until this session points at a service, because there is no queue for them to join." />
                  </div>
                ) : null}
              </Card>

              {/* Set apart, and last. Ending the day writes a no-show against
                  every person who did not arrive — a permanent mark on somebody
                  who may have been stuck in traffic. It does not belong in a
                  stack of ordinary buttons where it can be hit by accident. */}
              {d.canClose && open && kind !== 'extra_hours' ? (
                <Card title="Close The Session" cap="Do this once the last person has been seen">
                  <Note icon={AlertTriangle} tone="warn" title="This Can’t Be Undone" body={closeWarning(summary?.registered ?? 0)} />
                  <label className="qx-field" style={{ marginTop: 12 }}><span>Reason, If Ending Early</span>
                    <input value={endReason} maxLength={255} onChange={(e) => setEndReason(e.target.value)} placeholder="Power outage, system down, staffing…" />
                  </label>
                  {close.isError ? <Note icon={AlertTriangle} tone="bad" title="Not Ended" body={close.error instanceof Error ? close.error.message : 'Try again.'} /> : null}
                  <button type="button" className="qx-btn" style={{ marginTop: 12 }}
                    disabled={close.isPending}
                    onClick={() => close.mutate()}>
                    <ClipboardList size={14} />
                    {close.isPending ? 'Closing…' : 'End The Day'}
                  </button>
                </Card>
              ) : null}

              {close.isSuccess ? (
                <Note icon={CheckCircle2} title="Day Closed"
                  body={close.data.marked_no_show === 1
                    ? '1 person did not arrive and was recorded as a no-show.'
                    : `${close.data.marked_no_show} people did not arrive and were recorded as no-shows.`} />
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="qx-ses-main">
          {!showList ? (
            <div className="qx-ses-head">
              <button type="button" className="qx-btn ghost" onClick={() => setShowList(true)}><PanelLeftOpen />Sessions</button>
            </div>
          ) : null}
          <div className="qx-empty">Loading the session…</div>
        </div>
      )}
    </div>
  );
}

/* ══════════════════════ live wrapper ══════════════════════ */

/**
 * Owns the queries and the selection, and hands the screen a plain data object.
 * Everything below this line is the only part that knows an API exists.
 */
export function SessionsWorkspace({ businessId, branchId, canEdit = true, canDoor = canEdit, canClose = canEdit, mode = 'oversee' }: {
  /** Undefined while the account is still resolving — every query is gated on it. */
  businessId?: string;
  branchId?: string | null;
  canEdit?: boolean;
  canDoor?: boolean;
  canClose?: boolean;
  mode?: 'desk' | 'oversee';
}) {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string>('');

  const sessions = useQuery({
    queryKey: ['sessions', businessId, branchId],
    queryFn: () => api.get<AdminSession[]>(
      `/sessions?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`,
    ),
    enabled: Boolean(businessId),
    refetchInterval: 60_000,
  });

  const list = useMemo(() => sessions.data || [], [sessions.data]);
  const today = todayISO();
  /* Open the session somebody on shift actually wants: today's, else the next
     one coming. Sorting by date alone opens a day that finished last month. */
  const active = useMemo(() => {
    if (selectedId && list.some((s) => s.id === selectedId)) return selectedId;
    return (
      list.find((s) => s.session_date === today)?.id
      || list.filter((s) => s.session_date > today).sort((a, b) => a.session_date.localeCompare(b.session_date))[0]?.id
      || list[0]?.id
      || ''
    );
  }, [selectedId, list, today]);

  const services = useQuery({
    queryKey: ['sessions-services', businessId, branchId],
    queryFn: () => api.get<Named[]>(`/services?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId) && canEdit,
    staleTime: 5 * 60_000,
  });
  const branches = useQuery({
    queryKey: ['sessions-branches', businessId],
    queryFn: () => api.get<Named[]>(`/branches?business_id=${businessId}`),
    enabled: Boolean(businessId) && canEdit,
    staleTime: 5 * 60_000,
  });

  const detail = useQuery({
    queryKey: ['session-registrations', active],
    queryFn: () => api.get<RegistrationsPayload>(`/sessions/${active}/registrations`),
    enabled: Boolean(active),
    refetchInterval: 30_000,
  });

  const value: SessionsData = {
    sessions: list,
    detail: detail.data ?? null,
    loading: sessions.isLoading,
    canEdit,
    canDoor,
    canClose,
    mode,
    active,
    businessId,
    branchId,
    services: services.data,
    branches: branches.data,
    onSelect: setSelectedId,
    onRefresh: () => {
      qc.invalidateQueries({ queryKey: ['session-registrations', active] });
      qc.invalidateQueries({ queryKey: ['sessions', businessId, branchId] });
    },
  };

  if (!businessId) return <div className="qx-empty">Loading your organisation…</div>;

  return <SessionsDataProvider value={value}><SessionsScreen /></SessionsDataProvider>;
}

export default SessionsWorkspace;
