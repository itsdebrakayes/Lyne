/**
 * Branch Manager inner tabs.
 *
 * A manager is NOT a smaller executive. The executive asks "which branch is the
 * problem"; the manager already knows which branch — theirs — and is asking
 * "what do I do in the next hour". So every screen here is scoped to one branch
 * and biased toward an action rather than an analysis:
 *
 *   Staff & Counters — who is on, who is free, which window is the bottleneck
 *   Services         — which line is backing up, and is it staffed for it
 *   Busy Times       — when the pressure lands here, and when cover is free
 *   Targets          — what this branch is held to, company target vs override
 *   Reports          — a branch pack, short enough to actually be read
 *   Settings         — this branch's hours, counters and kiosk
 *   Support          — answers pitched at running a floor, not a company
 *
 * Same contract as the Executive tabs: data comes from a context whose default
 * is the fixture set, so the preview needs no provider and the live app supplies
 * one. Every list is guarded for empty — designed alongside the full state, not
 * retrofitted after something black-screens.
 */
import { TargetHistory } from './TargetHistory';
import { ClosuresPanel } from '../../components/dashboard/ClosuresPanel';
import { LobbyScreensPanel } from '../../components/dashboard/LobbyScreensPanel';
import { BranchTwoFactorPanel, MicrosoftAccountPanel } from '../../components/dashboard/TwoFactorPanel';
import { createContext, useContext, useMemo, useState } from 'react';
import type { CSSProperties, ElementType } from 'react';
import { useSectorTerms, lower } from '@/hooks/useSectorTerms';
import {
  AlertTriangle, ArrowRight, Building2, Check, CheckCircle2, ChevronDown, Clock, Coffee, Download, MapPin, Timer,
  FileText, Headphones, Mail, MessageSquare, Plus, TrendingUp, UserX, Users, Waypoints, Zap, PlayCircle,
} from 'lucide-react';
import {
  Card, Stat, Chart, Table, Row, InlineSearch, IconBtn, Status, Focus, Note, Heatmap,
  Funnel, LegendToggle,
  Chip, Select, Ring, avatarStyle, initials,
} from '@/design/ui';
import { Seg, Bars, Toggle, EmptyTab } from './ExecTabsQX';
import MessageComposer from '../../components/MessageComposer';
import { fmtN } from '../insights';
import { replayTour } from '../../hooks/useTour';
import { buildBranchReportDoc, stripPageMarks, type Edition } from '../branchReportDoc';
import { ReportDownloadButtons, ReportPreview } from './ReportExport';
import { LinesTickets } from './LinesTicketsQX';
import { buildLineTickets, type LineTicket } from './lineTickets';

/* ══════════════════════ window cover ══════════════════════
   A branch with no windows configured is NOT a branch where every window is
   covered — that reading is how "0 of 0" came to sit under the reassuring
   caption while a queue was building. Zero capacity is its own state, and it
   is a setup problem rather than a staffing one. */
export function coverTone(open: number, counters: number): 'primary' | 'warn' {
  if (!counters) return 'warn';
  return open < counters ? 'warn' : 'primary';
}
export function coverFoot(open: number, counters: number): string {
  if (!counters) return 'No windows set up for this branch yet';
  const free = counters - open;
  if (free <= 0) return 'Every window is covered';
  return `${free} window${free === 1 ? '' : 's'} free to open`;
}

/* ══════════════════════ types ══════════════════════ */
export type MgrStaff = {
  id: string; name: string; counter: string; svc: string;
  seen: number; avg: number; since: string;
  state: 'serving' | 'idle' | 'break' | 'slow' | 'off';
  note?: string;
};
export type MgrSvc = {
  id: string; code: string; name: string; waiting: number; wait: number;
  counters: number; open: number; longest: number;
  state: 'open' | 'busy' | 'soon' | 'closed';
  /* What the selected period did; the fields above are the floor right now. */
  visits?: number; served?: number; noShows?: number;
  periodWait?: number; periodCounter?: number; dropoff?: number;
};
export type MgrTargetRow = {
  key: string; label: string; unit: string; now: number;
  company: number; branch: number | null; goodWhen: 'up' | 'down'; help: string;
};

export type MgrTabData = {
  /** e.g. "Aug 2 – August 31, 2026". Absent means the screen is showing today. */
  periodLabel?: string;
  /** The Reports tab's own period and the data fetched for it. */
  report?: { period: string; setPeriod: (p: string) => void; evidence?: unknown; failed?: boolean };
  /** "Today", or the dates selected. Named on any figure that follows the period. */
  windowLabel?: string;
  branchName: string; org: string; managerName: string;
  staff: MgrStaff[];
  services: MgrSvc[];
  hours: string[];
  /** the service each row of svcHeat belongs to */
  heatRows?: string[];
  svcHeat: number[][];
  dow: { labels: string[]; values: number[] };
  targets: MgrTargetRow[];
  /** Average wait per week, oldest first, for the weekly columns on Targets. */
  waitWeeks?: Array<{ from: string; wait: number; visits: number }>;
  /** Everyone in the branch's lines today, live and finished, for Lines & Tickets. */
  tickets?: LineTicket[];
  /** False until every line's tickets have loaded once. */
  ticketsLoaded?: boolean;
  faq: Array<{ q: string; a: string }>;
  openFrom: string; openTo: string;
  generatedOn: string;
  /* ── overview-only ── */
  servedToday: number;
  todayByHour: number[];
  yesterdayByHour: number[];
  servedHourLabels?: string[];
  /* Counts are TODAY's. `typicalLeaveMin` deliberately is not — there is no
     per-day average-abandonment figure, and one day rarely has enough
     abandonments to average honestly, so it is a 90-day typical and is
     labelled as one rather than passed off as today's. */
  funnel: { joined: number; called: number; served: number; left: number; typicalLeaveMin: number | null };
  /* A manager does not move people onto desks — the section board is the
     supervisor's, and two people rearranging one floor is how a queue stalls.
     So the manager asks, and the ask lands in the supervisor's bell. */
  onAskSupervisor?: (message: string) => Promise<void> | void;
  askState?: 'idle' | 'sending' | 'sent' | 'error';
  askError?: string | null;

  /* A branch manager sets THIS BRANCH's targets; an executive sets the company
     ones. The tab used to be read-only and told managers to "speak to your
     executive", which is not how this is supposed to work. */
  onSaveBranchTargets?: (values: Record<string, number>, reason: string) => Promise<void> | void;
  targetsSaveState?: 'idle' | 'saving' | 'saved' | 'error';
  targetsSaveError?: string | null;
  targetsSetBy?: string | null;
  targetsSetAt?: string | null;

  /* Settings tab. Every control here either persists or is visibly disabled —
     the tab used to be pure useState, so a manager could switch a policy off,
     watch it move, and change nothing. */
  settings?: {
    branch: { text_when_called?: boolean; sms_available?: boolean; allow_overflow: boolean; line_helper_enabled?: boolean; updated_by_name?: string | null };
    alerts: { idle_after_minutes: number | null; line_over_target: 'on' | 'off' };
    hours: { opening_time: string | null; closing_time: string | null } | null;
  } | null;
  onSaveBranchSettings?: (patch: { allow_overflow?: boolean; line_helper_enabled?: boolean; text_when_called?: boolean }) => Promise<void> | void;
  onSaveAlertPrefs?: (patch: { idle_after_minutes?: number | null; line_over_target?: 'on' | 'off' }) => Promise<void> | void;
  settingsSaveState?: 'idle' | 'saving' | 'saved' | 'error';
  settingsSaveError?: string | null;
};

/* ══════════════════════ fixtures ══════════════════════ */
const FX_STAFF: MgrStaff[] = [
  { id: 's1', name: 'Marcia Brown', counter: 'TRN-3', svc: 'TRN Registration', seen: 4, avg: 21, since: '8:02am', state: 'idle', note: 'No one called in 62 minutes while 8 people wait' },
  { id: 's2', name: 'Devon Clarke', counter: 'PAY-2', svc: 'Tax Payments', seen: 11, avg: 38, since: '8:00am', state: 'slow', note: 'Averaging 38 min a customer against a usual 20' },
  { id: 's3', name: 'Sandra Williams', counter: 'TRN-1', svc: 'TRN Registration', seen: 19, avg: 18, since: '7:58am', state: 'serving' },
  { id: 's4', name: 'Michael Reid', counter: 'INC-1', svc: 'Income Tax Filing', seen: 15, avg: 24, since: '8:05am', state: 'serving' },
  { id: 's5', name: 'Kayla Grant', counter: 'GCT-1', svc: 'GCT Registration', seen: 12, avg: 20, since: '8:01am', state: 'serving' },
  { id: 's6', name: 'Omar Bennett', counter: '—', svc: 'Unassigned', seen: 0, avg: 0, since: '11:40am', state: 'break', note: 'On break since 11:40' },
  { id: 's7', name: 'Nadine Foster', counter: '—', svc: 'Unassigned', seen: 0, avg: 0, since: '—', state: 'off', note: 'Rostered off today' },
];

const FX_SERVICES: MgrSvc[] = [
  { id: 'trn', code: 'TRN', name: 'TRN Registration', waiting: 14, wait: 48, counters: 4, open: 2, longest: 61, state: 'busy' },
  { id: 'pay', code: 'PAY', name: 'Tax Payments', waiting: 9, wait: 22, counters: 3, open: 3, longest: 27, state: 'open' },
  { id: 'inc', code: 'INC', name: 'Income Tax Filing', waiting: 6, wait: 19, counters: 2, open: 2, longest: 24, state: 'open' },
  { id: 'gct', code: 'GCT', name: 'GCT Registration', waiting: 3, wait: 12, counters: 2, open: 1, longest: 15, state: 'open' },
  { id: 'enq', code: 'ENQ', name: 'General Enquiries', waiting: 2, wait: 8, counters: 2, open: 1, longest: 11, state: 'open' },
];

const FX_HOURS = ['8am', '9am', '10am', '11am', '12pm', '1pm', '2pm', '3pm', '4pm'];
const FX_SVC_HEAT = [
  [6, 14, 26, 33, 31, 18, 28, 15, 7],
  [5, 11, 19, 24, 17, 12, 16, 9, 5],
  [3, 8, 14, 18, 12, 7, 11, 6, 3],
  [2, 5, 9, 13, 8, 5, 7, 4, 2],
  [1, 4, 7, 9, 6, 4, 5, 3, 1],
];
const FX_DOW = { labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], values: [268, 214, 196, 203, 291, 54] };

const FX_TARGETS: MgrTargetRow[] = [
  { key: 'wait', label: 'Average Wait', unit: 'min', now: 37, company: 20, branch: 30, goodWhen: 'down', help: 'From joining the line to being called.' },
  { key: 'done', label: 'Completed Visits', unit: '%', now: 88, company: 85, branch: null, goodWhen: 'up', help: 'Share of people who join and are served.' },
  { key: 'noshow', label: 'No-Show Rate', unit: '%', now: 9.1, company: 10, branch: null, goodWhen: 'down', help: 'People who take a ticket and never answer.' },
  { key: 'svc', label: 'Time At The Counter', unit: 'min', now: 26, company: 20, branch: null, goodWhen: 'down', help: 'How long a visit takes once called.' },
];

const FX_FAQ = [
  { q: 'How Do I Move Someone To A Busier Window?', a: 'Open Staff & Counters, choose the person, and pick the counter you want them on. The change takes effect on their next call — anyone already at their window is not interrupted.' },
  { q: 'What Does The Idle Flag Actually Mean?', a: 'It means a counter has called nobody for a sustained stretch while people are waiting for that service. It is not a judgement — a clerk can be legitimately tied up — but it is the first thing to check when a line is not moving.' },
  { q: 'Why Is My Branch Target Different From The Company One?', a: 'An executive can hold a branch to a stricter or looser number than the company target, usually temporarily. Where an override is in force, Targets shows both so you know which one you are being measured against.' },
  { q: 'Can I Change My Branch Opening Hours?', a: 'Hours are shown here but set centrally, because they also drive what customers see in the Lyne app and when remote joining opens. Contact your executive or Lyne support to change them.' },
  { q: 'Someone Took A Ticket And Left. What Happens?', a: 'If they do not answer when called they are recorded as a no-show, and the queue moves on automatically. If they left before being called at all, they are counted as having given up waiting — that figure is on your Overview.' },
];

const FX_TICKET_DAY = (hm: string) => `2026-07-28T${hm}:00`;
const FX_TICKETS: LineTicket[] = buildLineTickets(
  FX_SERVICES.map((s) => ({ id: s.id, service_id: s.id, service_name: s.name })),
  ([
    [['TRN-014', 'in_service', '10:02', 'Damion Richards', 'app', { called_at: '10:24', started_serving_at: '10:25', counter_label: 'W4' }],
      ['TRN-015', 'called', '10:20', 'Sasha-Kay Pinnock', 'kiosk', { called_at: '10:41', counter_label: 'W5', call_count: 2 }],
      ['TRN-016', 'waiting', '10:39', 'Kevin Mullings', 'app', { position: 1 }],
      ['TRN-017', 'waiting', '10:40', 'Andrea Lewin', 'kiosk', { position: 2 }],
      ['TRN-003', 'served', '08:14', 'Paul Wynter', 'app', { called_at: '08:31', completed_at: '08:44', counter_label: 'W4' }]],
    [['PAY-021', 'in_service', '09:58', 'Keisha Morgan', 'app', { called_at: '10:39', started_serving_at: '10:40', counter_label: 'W3' }],
      ['PAY-022', 'called', '10:03', 'Andre Spence', 'kiosk', { called_at: '10:42', counter_label: 'W2' }],
      ['PAY-024', 'waiting', '10:12', 'Tamara Ellis', 'kiosk', { position: 1, transferred_from_ticket_id: 'enq-7', transferred_from_number: 'ENQ-007' }],
      ['PAY-023', 'waiting', '10:05', 'Marcia Bailey', 'app', { position: 2 }],
      ['PAY-009', 'served', '08:40', 'Owen Clarke', 'walk_in', { called_at: '08:52', completed_at: '09:01', counter_label: 'W1' }],
      ['PAY-011', 'no_show', '09:02', 'Clive Russell', 'kiosk', { called_at: '09:20', completed_at: '09:24', counter_label: 'W2' }]],
    [['INC-009', 'waiting', '10:24', 'Rajiv Persaud', 'app', { position: 1 }],
      ['INC-010', 'waiting', '10:38', 'Joy Henry', 'app', { position: 2 }],
      ['INC-007', 'served', '09:31', 'Grace Allen', 'app', { called_at: '09:49', completed_at: '10:10', counter_label: 'W6' }]],
    [['GCT-003', 'waiting', '10:36', 'Nadine Coke', 'app', { position: 1, appointment_at: '10:45' }],
      ['GCT-002', 'left', '09:12', 'Hyacinth Morris', 'app', { completed_at: '09:46' }]],
    [['ENQ-011', 'in_service', '10:36', 'Winston Barrett', 'kiosk', { called_at: '10:39', started_serving_at: '10:40', counter_label: 'W8' }],
      ['ENQ-012', 'waiting', '10:41', 'Leroy Gordon', 'walk_in', { position: 1 }]],
  ] as Array<Array<[string, string, string, string, string, Record<string, unknown>]>>).map((line, li) => line.map(([n, status, joined, name, channel, extra], k) => ({
    id: `${li}-${k}`, ticket_number: n, status, joined_at: FX_TICKET_DAY(joined), user_name: name, channel,
    ...Object.fromEntries(Object.entries(extra).map(([key, v]) => [key, /_at$/.test(key) ? FX_TICKET_DAY(String(v)) : v])),
  }))),
  new Date(FX_TICKET_DAY('10:43')).getTime(),
);

/* ══════════════════════ data context ══════════════════════ */
export const MGR_FIXTURES: MgrTabData = {
  branchName: 'Half Way Tree', org: 'Tax Administration Jamaica', managerName: 'Andre Blake',
  staff: FX_STAFF, services: FX_SERVICES, hours: FX_HOURS, svcHeat: FX_SVC_HEAT, dow: FX_DOW,
  targets: FX_TARGETS, faq: FX_FAQ, openFrom: '8:00am', openTo: '4:00pm',
  waitWeeks: [['2026-06-03', 41], ['2026-06-10', 38], ['2026-06-17', 35], ['2026-06-24', 33],
    ['2026-07-01', 29], ['2026-07-08', 27], ['2026-07-15', 31], ['2026-07-22', 37]]
    .map(([from, wait]) => ({ from: from as string, wait: wait as number, visits: 1240 })),
  tickets: FX_TICKETS, ticketsLoaded: true,
  generatedOn: '28 July 2026',
  servedToday: 218,
  todayByHour: [12, 26, 41, 58, 54, 33, 47, 29, 14],
  yesterdayByHour: [10, 22, 36, 44, 47, 30, 38, 25, 12],
  funnel: { joined: 252, called: 234, served: 218, left: 18, typicalLeaveMin: 26 },
};

export const MGR_EMPTY: MgrTabData = {
  branchName: 'Your Branch', org: 'Your Organisation', managerName: '—',
  staff: [], services: [], hours: [], svcHeat: [], dow: { labels: [], values: [] },
  targets: [], faq: [], openFrom: '—', openTo: '—', generatedOn: '—',
  tickets: [], ticketsLoaded: true,
  servedToday: 0, todayByHour: [], yesterdayByHour: [],
  funnel: { joined: 0, called: 0, served: 0, left: 0, typicalLeaveMin: null },
};

const MgrCtx = createContext<MgrTabData>(MGR_FIXTURES);
export const MgrDataProvider = MgrCtx.Provider;
const useMgr = () => useContext(MgrCtx);

const heatData = (counts: number[][]) => {
  const flat = counts.flat();
  const max = (flat.length ? Math.max(...flat) : 0) || 1;
  return counts.map((r) => r.map((v) => v / max));
};

/* ONE label per state, for every tab. Overview and Staff & Counters used to
   carry separate wording for the same value — "Idle With Demand" here,
   "Idle With People Waiting" there — so the two screens read as if they
   disagreed about the same person. */
const STATE_LABEL: Record<MgrStaff['state'], string> = {
  serving: 'Serving', idle: 'Idle With People Waiting', break: 'On Break', slow: 'Running Slow', off: 'Not On Today',
};
const STATE_KIND: Record<MgrStaff['state'], 'open' | 'busy' | 'soon' | 'closed'> = {
  serving: 'open', idle: 'busy', break: 'soon', slow: 'busy', off: 'closed',
};

/* ══════════════════════ 1 · STAFF & COUNTERS ══════════════════════ */
/**
 * The manager's main working screen. Two questions, answered in this order:
 * who needs attention right now, and which counter is short. Everything else is
 * secondary, so the flagged people come first and the roster sits underneath.
 */
const STAFF_GRID = 'minmax(0,1.7fr) 84px minmax(0,1.3fr) 72px 84px minmax(0,1.6fr)';

export function MgrStaffTab() {
  const d = useMgr();
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'flagged'>('all');

  const flagged = d.staff.filter((s) => s.state === 'idle' || s.state === 'slow');
  const onFloor = d.staff.filter((s) => s.state !== 'off');
  /* Free to move = here today, but not sat at a desk. This used to read
     `state === 'break' || counter === '—'`, and `counter` was hardcoded '—' for
     every single person — so "Free To Move" always equalled the whole floor, and
     the three KPIs on this tab all showed the same number. */
  const free = onFloor.filter((s) => s.state === 'break' || s.counter === '—');

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    const base = only === 'flagged' ? flagged : d.staff;
    return base.filter((s) => !n || `${s.name} ${s.counter} ${s.svc}`.toLowerCase().includes(n));
  }, [q, only, d.staff, flagged]);

  if (!d.staff.length) {
    return <EmptyTab title="No Staff On This Branch Yet"
      body="Once staff accounts are attached to this branch they appear here with the counter they are on, how many people they have seen today, and anything that needs your attention." />;
  }

  const busiest = [...d.services].sort((a, b) => b.waiting - a.waiting)[0];
  const openWindows = d.services.reduce((t, s) => t + s.open, 0);
  const allWindows = d.services.reduce((t, s) => t + s.counters, 0);

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Users} label="On The Floor" value={onFloor.length}
        foot={`${d.staff.length} rostered to this branch today`} />
      <Stat span={3} icon={CheckCircle2} label="Counters Covered"
        tone={coverTone(openWindows, allWindows)}
        value={`${openWindows} of ${allWindows}`}
        foot={coverFoot(openWindows, allWindows)} />
      <Stat span={3} icon={AlertTriangle} tone={flagged.length ? 'bad' : 'primary'} label="Need Attention"
        value={flagged.length} chip={flagged.length ? { dir: 'bad', text: 'Now' } : { dir: 'flat', text: 'Clear' }}
        foot={flagged.length ? 'Idle or running slow while people wait' : 'Every counter is moving normally'} />
      <Stat span={3} icon={Coffee} label="Free To Move" value={free.length}
        foot={free.length ? 'On break or unassigned' : 'Nobody spare right now'} />

      {flagged.length ? (
        <div className="qx-stack s5">
          {busiest ? (
            <Focus eyebrow="Do This Next"
              /* The code is an internal abbreviation. "Move Someone Onto SD"
                 means nothing to a manager reading quickly; the line's name does. */
              title={`Move Someone Onto ${busiest.name}`}
              body={`${busiest.name} has ${busiest.waiting} people waiting on ${busiest.open} of ${busiest.counters} windows. The longest wait in that line is ${busiest.longest} minutes.`}
              stats={[{ label: 'Waiting', value: String(busiest.waiting), dir: 'bad' },
                      { label: 'Windows Free', value: String(busiest.counters - busiest.open) }]}
              action={{
                label: d.askState === 'sent' ? 'Supervisor Notified'
                  : d.askState === 'sending' ? 'Sending…'
                  : 'Ask Supervisor To Staff It',
                onClick: () => d.onAskSupervisor?.(
                  `${busiest.name} has ${busiest.waiting} waiting on ${busiest.open} of ${busiest.counters} windows — longest wait ${busiest.longest} min. Please put someone on ${busiest.name}.`),
                disabled: d.askState === 'sending' || d.askState === 'sent' || !d.onAskSupervisor,
              }} />
          ) : null}
          {/* A send that fails must say so. Previously the button simply never
              changed, which is indistinguishable from a click that did nothing —
              and that is precisely how the missing endpoint presented. */}
          {d.askState === 'error' ? (
            <Note icon={AlertTriangle} tone="bad" title="The Supervisor Was Not Notified"
              body={d.askError || 'The request could not be sent. Nothing was changed — try again, or speak to them directly.'} />
          ) : d.askState === 'sent' ? (
            <Note icon={CheckCircle2} title="Request Sent"
              body="Every supervisor on this branch has it in their notifications. You will see the desk filled on the section board once one of them acts." />
          ) : null}
          <Card title="Needs A Look" cap="Flagged automatically — worth checking, not a judgement">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {flagged.map((s) => (
                <Note key={s.id} icon={s.state === 'idle' ? Clock : AlertTriangle} tone={s.state === 'idle' ? 'warn' : 'bad'}
                  title={`${s.name} · ${s.counter}`} body={s.note || STATE_LABEL[s.state]} />
              ))}
            </div>
          </Card>
        </div>
      ) : null}

      <Card span={flagged.length ? 7 : 12} title={<>The Floor Right Now<span className="qx-count">{rows.length}</span></>}
        cap={`Counter and status are live. Seen and Avg cover ${d.windowLabel ?? 'Today'}.`}
        tools={<>
          <Seg value={only} onChange={setOnly} options={[['all', 'Everyone'], ['flagged', 'Needs Attention']]} />
          <InlineSearch value={q} onChange={setQ} placeholder="Search Name, Counter Or Service…" />
        </>}>
        <Table grid={STAFF_GRID} columns={['Staff', 'Counter', 'Service', 'Seen', 'Avg', 'Status']}
          items={rows} empty={q ? `Nobody matches “${q}”.` : 'Nobody to show.'}
          renderRow={(s) => (
            <Row key={s.id} grid={STAFF_GRID}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(s.name)}>{initials(s.name)}</span>
                <div style={{ minWidth: 0 }}><b>{s.name}</b><small>Since {s.since}</small></div>
              </div>
              <div title={s.counter} style={{ fontSize: 12.5, fontWeight: 700, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.counter}</div>
              <div title={s.svc} style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.svc}</div>
              <div className="qx-num">{s.seen}</div>
              <div className="qx-num">{s.avg ? s.avg : '—'}{s.avg ? <u> min</u> : null}</div>
              <div><Status kind={STATE_KIND[s.state]}>{STATE_LABEL[s.state]}</Status></div>
            </Row>
          )} />
      </Card>

      <Card span={12} title="Counters By Service" cap="Open against available. A service short of windows is where the line builds.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
          {d.services.map((s) => {
            const short = s.open < s.counters && s.waiting > 5;
            return (
              <div key={s.id} style={{
                borderRadius: 15, padding: '13px 14px', background: 'var(--c-surface-2)',
                border: `1px solid ${short ? 'var(--c-bad)' : 'var(--c-line)'}`,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 9 }}>
                  <span className="qx-av" style={{ ...avatarStyle(s.name), width: 26, height: 26, borderRadius: 9, fontSize: 9 }}>{s.code}</span>
                  <b style={{ fontSize: 12, fontWeight: 700 }}>{s.name}</b>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                  <span style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-.03em', color: short ? 'var(--c-bad)' : undefined }}>{s.open}</span>
                  <span style={{ fontSize: 12, color: 'var(--c-faint)', fontWeight: 700 }}>of {s.counters} open</span>
                </div>
                <div className="qx-bar" style={{ marginTop: 8 }}>
                  <i style={{ width: `${(s.open / Math.max(1, s.counters)) * 100}%`, background: short ? 'var(--c-bad)' : 'var(--c-primary)' }} />
                </div>
                <div style={{ marginTop: 8, fontSize: 11.5, color: short ? 'var(--c-bad)' : 'var(--c-faint)', fontWeight: 600 }}>
                  {s.waiting} waiting{short ? ` · ${s.counters - s.open} window free` : ''}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/* ══════════════════════ 2 · SERVICES ══════════════════════ */
const MSVC_GRID = 'minmax(0,2.2fr) 70px 70px 88px 96px 78px 84px 112px';

export function MgrServicesTab() {
  const d = useMgr();
  return (
    <LinesTickets lines={d.services.map((s) => ({ id: s.id, name: s.name, waiting: s.waiting }))}
      tickets={d.tickets ?? []} loaded={d.ticketsLoaded ?? true} summary={<MgrLineSummary />} />
  );
}

/** How each line did over the selected period: the third view on Lines & Tickets. */
function MgrLineSummary() {
  const d = useMgr();
  const [view, setView] = useState<'visits' | 'wait' | 'dropoff'>('visits');
  const label = d.windowLabel ?? 'Today';

  if (!d.services.length) {
    return <EmptyTab title="No Services On This Branch Yet"
      body="Services are configured when the branch is set up. Once they exist, each line shows how many people it handled, how long they waited, and how many windows cover it." />;
  }

  /* The cards read what the selected period did, because that is what the period
     control changes. Only the Right Now card is live: it is the one thing a
     period cannot describe, and on its own it reads all zeros once a branch closes. */
  const active = d.services.filter((s) => (s.visits ?? 0) > 0);
  const totalVisits = active.reduce((t, s) => t + (s.visits ?? 0), 0);
  const totalServed = active.reduce((t, s) => t + (s.served ?? 0), 0);
  const totalWaiting = d.services.reduce((t, s) => t + s.waiting, 0);
  const weightedWait = totalVisits
    ? Math.round(active.reduce((t, s) => t + (s.periodWait ?? 0) * (s.visits ?? 0), 0) / totalVisits) : 0;
  const worst = [...active].sort((a, b) => (b.periodWait ?? 0) - (a.periodWait ?? 0))[0];
  const best = [...active].sort((a, b) => (a.periodWait ?? 0) - (b.periodWait ?? 0))[0];
  const value = (s: MgrSvc) => (view === 'wait' ? s.periodWait ?? 0 : view === 'dropoff' ? Math.round(s.dropoff ?? 0) : s.visits ?? 0);
  const openWindows = d.services.reduce((t, s) => t + s.open, 0);
  const allWindows = d.services.reduce((t, s) => t + s.counters, 0);

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Users} label={`Visits · ${label}`} value={fmtN(totalVisits)}
        foot={`${fmtN(totalServed)} served, across ${active.length} of ${d.services.length} services`} />
      <Stat span={3} icon={Clock} tone={worst ? 'bad' : undefined} label="Longest Average Wait" value={worst ? worst.code : '—'}
        unit={worst ? `${worst.periodWait} min` : undefined} foot={worst ? worst.name : 'No visits in this period'} />
      <Stat span={3} icon={CheckCircle2} label="Shortest Average Wait" value={best ? best.code : '—'}
        unit={best ? `${best.periodWait} min` : undefined} foot={best ? best.name : 'No visits in this period'} />
      <Stat span={3} icon={Waypoints} label="Average Wait" value={weightedWait} unit="min"
        foot={`Across every visit · ${label}`} />

      <Card span={7} title="How Each Service Did" cap={label}
        tools={<Seg value={view} onChange={setView} options={[['visits', 'Visits'], ['wait', 'Average Wait'], ['dropoff', 'Did Not Finish']]} />}>
        {active.length ? (
          <Bars unit={view === 'wait' ? ' min' : view === 'dropoff' ? '%' : ''} invert={view !== 'visits'}
            items={[...active].sort((a, b) => value(b) - value(a)).map((s) => ({ name: s.name, value: value(s) }))} />
        ) : <div className="qx-empty">No visits in this period.</div>}
        {worst ? (
          <div style={{ marginTop: 13 }}>
            <Note icon={AlertTriangle} tone={worst.state === 'busy' ? 'bad' : 'warn'}
              title={`${worst.name} Had The Longest Wait`}
              body={`People waited ${worst.periodWait} minutes on average, and ${worst.periodCounter} minutes at the counter once called. ${Math.round(worst.dropoff ?? 0)}% of its ${fmtN(worst.visits ?? 0)} visits did not finish.`} />
          </div>
        ) : null}
      </Card>

      <div className="qx-stack s5">
        <Card title="Right Now" cap={totalWaiting ? `${totalWaiting} waiting, ${openWindows} of ${allWindows} windows open` : `Nobody waiting, ${openWindows} of ${allWindows} windows open`}>
          <div className="qx-sbreak">
            {d.services.map((s) => (
              <div key={s.id}>
                <div className="r"><span>{s.name}</span><b>{s.waiting} waiting · {s.open} / {s.counters}</b></div>
                <div className="qx-bar">
                  <i style={{
                    width: `${(s.open / Math.max(1, s.counters)) * 100}%`,
                    background: s.open < s.counters && s.waiting > 5 ? 'var(--c-bad)' : 'var(--c-primary)',
                  }} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card span={12} title={<>All Services<span className="qx-count">{d.services.length}</span></>}
        cap={`${label}. Waiting Now is live.`}>
        <Table grid={MSVC_GRID} columns={['Service', 'Visits', 'Served', 'Avg Wait', 'At Counter', 'No-Shows', 'Waiting Now', 'Status']}
          items={[...d.services].sort((a, b) => (b.periodWait ?? 0) - (a.periodWait ?? 0))}
          renderRow={(s) => (
            <Row key={s.id} grid={MSVC_GRID}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(s.name)}>{s.code}</span>
                <div style={{ minWidth: 0 }}><b>{s.name}</b><small>{s.open} of {s.counters} windows open</small></div>
              </div>
              <div className="qx-num">{fmtN(s.visits ?? 0)}</div>
              <div className="qx-num">{fmtN(s.served ?? 0)}</div>
              <div className="qx-num">{s.visits ? <>{s.periodWait}<u> min</u></> : '—'}</div>
              <div className="qx-num">{s.visits ? <>{s.periodCounter}<u> min</u></> : '—'}</div>
              <div className="qx-num">{fmtN(s.noShows ?? 0)}</div>
              <div className="qx-num">{s.waiting}</div>
              <div><Status kind={s.state}>{!s.visits ? 'No Visits' : s.state === 'busy' ? 'Over Target' : 'On Target'}</Status></div>
            </Row>
          )} />
        <div className="qx-tfoot" style={{ gridTemplateColumns: MSVC_GRID }}>
          <span>All Services</span>
          <b>{fmtN(totalVisits)}</b>
          <b>{fmtN(totalServed)}</b>
          <b>{weightedWait}<u> min avg</u></b>
          <span />
          <b>{fmtN(active.reduce((t, s) => t + (s.noShows ?? 0), 0))}</b>
          <b>{totalWaiting}</b>
          <span />
        </div>
      </Card>
    </div>
  );
}

/* ══════════════════════ 3 · BUSY TIMES ══════════════════════ */
export function MgrBusyTab() {
  const d = useMgr();
  const label = d.windowLabel ?? 'Today';
  const multiDay = Boolean(d.periodLabel);
  const perHour = d.hours.map((_, i) => d.svcHeat.reduce((t, r) => t + (r[i] ?? 0), 0));
  const heaviest = (d.heatRows ?? [])
    .map((name, i) => ({ name, visits: (d.svcHeat[i] ?? []).reduce((t, v) => t + v, 0) }))
    .sort((a, b) => b.visits - a.visits)[0];
  /* An hour only counts as one this branch actually OPERATES in. Filtering on
     v > 0 was not enough: a handful of stray after-hours tickets made midnight
     the "quietest open hour", so the board recommended scheduling breaks at
     12am. An hour carrying under 5% of the busiest hour is noise, not a lull —
     and this holds however the branch's nominal opening window is configured. */
  const busiest = Math.max(0, ...perHour);
  const FLOOR = busiest * 0.05;
  const operating = perHour.map((v, i) => ({ v, i })).filter(({ v }) => v > FLOOR);
  const peak = operating.length
    ? operating.reduce((a, b) => (b.v > a.v ? b : a)).i : -1;
  const quiet = operating.length
    ? operating.reduce((a, b) => (b.v < a.v ? b : a)).i : -1;

  if (!d.svcHeat.length || !d.hours.length || peak < 0) {
    return <EmptyTab title={`No Visits · ${label}`}
      body="Nobody joined a line at this branch in this period. Choose a longer period, or step back to an earlier one with the arrows on the date." />;
  }

  return (
    <div className="qx-grid">
      <Stat span={3} icon={TrendingUp} tone="bad" label="Busiest Hour" value={d.hours[peak]}
        chip={{ dir: 'bad', text: 'Peak' }}
        foot={`${fmtN(perHour[peak])} joined in that hour · ${label}`} />
      <Stat span={3} icon={Coffee} label="Best Hour For Breaks" value={d.hours[quiet]}
        foot="Quietest open hour — schedule cover changes here" />
      {/* The KPI value was the three-letter code with the real name demoted to
          the caption — so the biggest text on the card was "SD". Name up top,
          the number that earns the ranking underneath. */}
      <Stat span={3} icon={Waypoints} tone="bad" label="Heaviest Service"
        value={heaviest ? heaviest.name : '—'}
        foot={heaviest ? `${fmtN(heaviest.visits)} visits · ${label}` : 'No services yet'} />
      <Stat span={3} icon={Clock} label="Open" value={`${d.openFrom} – ${d.openTo}`}
        foot="Remote joining opens five minutes before the doors" />

      <Card span={12} title="When The Pressure Lands Here"
        cap={`Visits per hour by service · ${label}. Staff the darkest cells; the pale ones are safe for breaks and training.`}>
        <Heatmap rowLabels={d.heatRows ?? []} colLabels={d.hours}
          data={heatData(d.svcHeat)} display={d.svcHeat} unit="" />
      </Card>

      <Card span={multiDay ? 8 : 12} title="Through The Day" cap={`Everyone joining a line at this branch, by hour · ${label}`}>
        <div className="qx-chartfill">
          <Chart values={perHour} labels={d.hours} label={label} unit="joins" h={230} />
        </div>
      </Card>

      <div className={multiDay ? 'qx-stack s4' : 'qx-stack s12'}>
        {multiDay ? (
          <Card title="Which Day Is Heaviest" cap={`Visits per weekday · ${label}`}>
            <Bars items={d.dow.labels.map((l, i) => ({ name: l, value: d.dow.values[i] }))} />
          </Card>
        ) : null}
        <Focus eyebrow="Do This Next"
          title={`Put Your Cover On The ${d.hours[peak]} Block`}
          body={`${d.hours[peak]} is the heaviest hour at this branch. ${d.hours[quiet]} is the lightest, which is where breaks and training belong so they cost nothing.`}
          stats={[{ label: 'Peak Hour', value: d.hours[peak], dir: 'bad' }, { label: 'Quiet Hour', value: d.hours[quiet], dir: 'good' }]}
          action={{ label: 'Open Staff & Counters', onClick: () => undefined }} />
      </div>
    </div>
  );
}

/* ══════════════════════ 4 · TARGETS ══════════════════════ */
/**
 * A manager does not SET company targets — an executive does. What a manager
 * needs is to know exactly what they are being held to, including any override
 * on their branch, and how far off they are. So this screen reads rather than
 * edits, and shows both numbers wherever they differ.
 */

/** "Last changed 4 July by Andre Blake." — or a plain line if we do not know. */
function mgrLastChanged(who?: string | null, when?: string | null) {
  if (!who && !when) return 'This branch currently follows the company targets.';
  const d = when ? new Date(when) : null;
  const day = d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : null;
  return `Last changed${day ? ` ${day}` : ''}${who ? ` by ${who}` : ''}.`;
}

/** How far a target is missed, worded for its direction: a wait runs over, a completion rate falls short. */
function targetGap(t: MgrTargetRow, eff: number): string {
  const gap = Math.abs(+(t.now - eff).toFixed(1));
  return `${gap}${t.unit === '%' ? '%' : ` ${t.unit}`} ${t.goodWhen === 'down' ? 'Over' : 'Short'}`;
}

const TARGET_ICON: Record<string, ElementType> = { wait: Clock, done: CheckCircle2, noshow: UserX, svc: Timer };

function TargetStat({ t, eff, ok }: { t: MgrTargetRow; eff: number; ok: boolean }) {
  /* A completion rate reads against 100%. The others have no ceiling, so the
     scale is the larger of now and the target with room above, and the notch
     shows the target on the same scale. */
  const scale = t.goodWhen === 'up' && t.unit === '%' ? 100 : Math.max(t.now, eff, 0.1) * 1.25;
  const at = (v: number) => Math.max(0, Math.min(100, (v / scale) * 100));
  const pc = t.unit === '%';
  return (
    <Stat span={3} icon={TARGET_ICON[t.key] || TrendingUp} tone={ok ? 'primary' : 'bad'} label={t.label}
      value={pc ? `${t.now}%` : t.now} unit={pc ? undefined : t.unit}
      chip={ok ? { dir: 'good', text: 'Met', arrow: 'none' } : { dir: 'bad', text: targetGap(t, eff), arrow: 'none' }}
      meter={{ pct: at(t.now), target: at(eff), tone: ok ? 'primary' : 'bad' }}
      foot={`${t.branch != null ? 'Branch' : 'Company'} target ${eff}${pc ? '%' : ` ${t.unit}`}`} />
  );
}

function weekLabel(iso: string) {
  const [y, m, day] = iso.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** One column per week, the wait target dashed across them; a week over it is red. */
function WaitWeeks({ weeks, target }: { weeks: NonNullable<MgrTabData['waitWeeks']>; target: number }) {
  if (!weeks.some((w) => w.visits > 0)) {
    return <div className="qx-empty">No visits in these eight weeks yet. The columns fill in week by week.</div>;
  }
  const top = Math.max(target, ...weeks.map((w) => w.wait)) * 1.15 || 1;
  return (
    <div className="qx-tcols" style={{ '--tgt': target / top } as CSSProperties}>
      <i className="qx-tline" aria-hidden="true" />
      {weeks.map((w) => (
        <div className="qx-tcol" key={w.from}
          title={w.visits ? `Week of ${weekLabel(w.from)}: ${w.wait} min average wait, ${fmtN(w.visits)} visits` : `Week of ${weekLabel(w.from)}: no visits`}>
          <span className="v">{w.visits ? `${w.wait} min` : '—'}</span>
          <span className="tr">{w.visits ? <i className={w.wait > target ? 'bad' : ''} style={{ height: `${(w.wait / top) * 100}%` }} /> : null}</span>
          <span className="l">{weekLabel(w.from)}</span>
        </div>
      ))}
    </div>
  );
}

export function MgrTargetsTab() {
  const d = useMgr();
  /* Draft values start from whatever this branch is actually held to — its own
     override where one exists, otherwise the company number it inherits. */
  const [vals, setVals] = useState<Record<string, number>>(
    () => Object.fromEntries(d.targets.map((t) => [t.key, t.branch ?? t.company]))
  );
  const [reason, setReason] = useState('');
  const [dirty, setDirty] = useState(false);
  const set = (k: string, v: number) => { setVals((p) => ({ ...p, [k]: v })); setDirty(true); };

  if (!d.targets.length) {
    return <EmptyTab title="No Targets Set Yet"
      body="Targets are set by your executive and apply to every branch unless yours has a specific override. Once they are in place, this shows what you are held to and how far off you are." />;
  }

  const effective = (t: MgrTargetRow) => (vals[t.key] ?? t.branch ?? t.company);
  const isMet = (t: MgrTargetRow) => (t.goodWhen === 'down' ? t.now <= effective(t) : t.now >= effective(t));
  const met = d.targets.filter(isMet).length;
  const waitTarget = d.targets.find((t) => t.key === 'wait');

  return (
    <div className="qx-grid">
      {d.targets.map((t) => <TargetStat key={t.key} t={t} eff={effective(t)} ok={isMet(t)} />)}

      <Card span={7} title="What This Branch Is Held To"
        cap="You set these for this branch. Where you do not, the company target applies.">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {d.targets.map((t) => {
            const ok = isMet(t);
            const eff = effective(t);
            const unit = t.unit === '%' ? '%' : ` ${t.unit}`;
            return (
              <div className="qx-setrow" key={t.key}>
                <div>
                  <b>{t.label}</b>
                  <small>{t.help}</small>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 7, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }}>
                      Currently <b style={{ color: 'var(--c-text)' }}>{t.now}{unit}</b>
                    </span>
                    <Chip dir={ok ? 'good' : 'bad'} arrow="none">
                      {ok ? 'Meeting Target' : targetGap(t, eff)}
                    </Chip>
                    {t.branch != null ? <span className="qx-tag">Branch Override</span> : null}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button type="button" className="qx-btn ghost" aria-label={`Lower ${t.label} target`}
                    onClick={() => set(t.key, +(eff - 1).toFixed(1))}>−</button>
                  <div style={{ textAlign: 'center', minWidth: 84 }}>
                    <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-.03em' }}>
                      {eff}<u style={{ textDecoration: 'none', fontSize: 11, color: 'var(--c-faint)', marginLeft: 2 }}>{t.unit}</u>
                    </div>
                    {eff !== t.company ? (
                      <small style={{ display: 'block', color: 'var(--c-faint)', fontSize: 11, fontWeight: 600, marginTop: 2 }}>
                        Company {t.company}{t.unit === '%' ? '%' : ` ${t.unit}`}
                      </small>
                    ) : null}
                  </div>
                  <button type="button" className="qx-btn ghost" aria-label={`Raise ${t.label} target`}
                    onClick={() => set(t.key, +(eff + 1).toFixed(1))}>+</button>
                </div>
              </div>
            );
          })}
        </div>
        {dirty ? (
          <div className="qx-fieldrow" style={{ marginTop: 16 }}>
            <label>
              <span>Reason For The Change<small>Required · your executive sees it in the change history</small></span>
              <input value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Payday crowds with three tellers; 15 minutes is not realistic yet" />
            </label>
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
          <button type="button" className="qx-btn"
            disabled={!dirty || !reason.trim() || d.targetsSaveState === 'saving' || !d.onSaveBranchTargets}
            title={dirty && !reason.trim() ? 'Say why the target is changing first' : undefined}
            onClick={async () => { await d.onSaveBranchTargets?.(vals, reason.trim()); setDirty(false); setReason(''); }}>
            {d.targetsSaveState === 'saving' ? 'Saving…' : 'Save Branch Targets'}
          </button>
          <button type="button" className="qx-btn ghost" onClick={() => {
            setVals(Object.fromEntries(d.targets.map((t) => [t.key, t.branch ?? t.company]))); setDirty(false);
          }}>Reset</button>
          <button type="button" className="qx-btn ghost" onClick={() => {
            /* Explicitly hand a target back to the company number, rather than
               leaving people to guess what value "no override" is. */
            setVals(Object.fromEntries(d.targets.map((t) => [t.key, t.company]))); setDirty(true);
          }}>Use Company Targets</button>
          <span style={{ fontSize: 11.5, color: d.targetsSaveState === 'error' ? 'var(--c-bad)' : 'var(--c-faint)', fontWeight: 600 }}>
            {d.targetsSaveState === 'error'
              ? (d.targetsSaveError || 'Could not save. Nothing was changed.')
              : dirty ? 'Unsaved changes — nothing is applied until you save.'
              : d.targetsSaveState === 'saved' ? 'Saved. This branch is measured against these from now on.'
              : mgrLastChanged(d.targetsSetBy, d.targetsSetAt)}
          </span>
        </div>
      </Card>

      <div className="qx-stack s5">
        <Card title="How This Branch Is Tracking" cap="Against the targets in force right now">
          <div style={{ display: 'grid', placeItems: 'center', paddingBottom: 10 }}>
            {/* Was a percentage labelled "Targets Met", so "75" read as
                seventy-five targets — directly above a note saying "1 Of 4
                Targets Missed". Same fact, two framings, neither matching. The
                ring now counts the actual targets. */}
            <Ring value={met} max={d.targets.length}
              warn={met < d.targets.length} label={`Of ${d.targets.length} Met`} />
          </div>
          <div className="qx-sbreak">
            {d.targets.map((t) => {
              const ok = isMet(t);
              const eff = effective(t);
              const p = Math.max(0, Math.min(100, t.goodWhen === 'down'
                ? (eff / Math.max(0.1, t.now)) * 100
                : (t.now / Math.max(0.1, eff)) * 100));
              return (
                <div key={t.key}>
                  <div className="r"><span>{t.label}</span>
                    <b style={{ color: ok ? 'var(--c-good)' : 'var(--c-bad)' }}>{t.now}{t.unit === '%' ? '%' : ''}</b></div>
                  <div className="qx-bar"><i style={{ width: `${p}%`, background: ok ? 'var(--c-primary)' : 'var(--c-bad)' }} /></div>
                </div>
              );
            })}
          </div>
        </Card>
        <Note icon={met === d.targets.length ? CheckCircle2 : AlertTriangle} tone={met === d.targets.length ? undefined : 'warn'}
          title={met === d.targets.length ? 'Every Target Met' : `${d.targets.length - met} Of ${d.targets.length} Targets Missed`}
          body={met === d.targets.length
            ? 'This branch is inside every number it is held to.'
            : 'Wait time is the usual cause, and the usual fix is cover at the peak hour rather than more staff overall.'} />
      </div>
      <TargetHistory />

      {waitTarget ? (
        <Card span={7} title="Average Wait Against Target"
          cap={`Each of the last eight weeks at ${d.branchName}, against the ${effective(waitTarget)} min target.`}
          tools={(
            <div className="qx-legend" aria-label="Legend" style={{ margin: 0 }}>
              <span><i className="qx-legend-sw" />Inside Target</span>
              <span><i className="qx-legend-sw bad" />Over Target</span>
              <span><i className="qx-legend-sw line" />{effective(waitTarget)} Min Target</span>
            </div>
          )}>
          <WaitWeeks weeks={d.waitWeeks || []} target={effective(waitTarget)} />
        </Card>
      ) : null}
      <Card span={waitTarget ? 5 : 12} title="Where These Numbers Come From"
        cap="The number this branch is measured against, and who sets it.">
        <div className="qx-movers">
          {d.targets.map((t) => {
            const u = t.unit === '%' ? '%' : ` ${t.unit}`;
            const own = t.branch != null;
            return (
              <div className="qx-mover" key={t.key}>
                <span className="rk">{own ? <MapPin size={13} /> : <Building2 size={13} />}</span>
                <span className="tx">
                  <b>{t.label}: {own ? t.branch : t.company}{u}</b>
                  <small>{own
                    ? `This branch's own target. The company target is ${t.company}${u}.`
                    : 'The company target, set by your executive. This branch follows it.'}</small>
                </span>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 12 }}>
          <Note icon={Clock} title="Last Changed" body={mgrLastChanged(d.targetsSetBy, d.targetsSetAt)} />
        </div>
      </Card>
    </div>
  );
}

/* ══════════════════════ 5 · REPORTS ══════════════════════ */
/**
 * The branch report, to docs/reports/BRANCH_REPORT_REQUIREMENTS.md. Three editions,
 * each its own document, built from evidence the server computes for that period.
 * Covers this branch only, and complete days only.
 */
const REPORT_EDITIONS: Record<Edition, { label: string; about: string }> = {
  7: { label: 'Last 7 Days', about: 'Operational review: recent problems and next week\'s actions.' },
  30: { label: 'Last 30 Days', about: 'Management review: what explains this period, with a page for each operating day.' },
  90: { label: 'Last 90 Days', about: 'Performance review: what is changing persistently, week by week.' },
};

export function MgrReportsTab() {
  const live = useMgr();
  const [ownPeriod, setOwnPeriod] = useState('30');
  const edition = (live.report?.period ?? ownPeriod) as Edition;
  const setEdition = live.report?.setPeriod ?? setOwnPeriod;
  const evidence = live.report?.evidence;
  const built = useMemo(
    () => (evidence ? buildBranchReportDoc(evidence, edition, { managerName: live.managerName, generatedOn: live.generatedOn }) : null),
    [evidence, edition, live.managerName, live.generatedOn],
  );
  const preview = useMemo(() => (built ? stripPageMarks(built.html) : ''), [built]);
  const filename = `Branch Report - ${live.branchName} - ${REPORT_EDITIONS[edition].label} - ${live.generatedOn}`;

  return (
    <div className="qx-grid">
      <Card span={5} title="Build A Branch Report"
        cap="Covers this branch only, and complete days only: it ends yesterday.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div>
            <div className="qx-navlabel" style={{ marginBottom: 9, padding: 0 }}>Edition</div>
            <Seg value={edition} onChange={setEdition}
              options={[['7', 'Last 7 Days'], ['30', 'Last 30 Days'], ['90', 'Last 90 Days']]} />
            <p style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600, margin: '10px 0 0' }}>{REPORT_EDITIONS[edition].about}</p>
          </div>
          {live.report?.failed ? (
            <Note icon={AlertTriangle} tone="bad" title="The Report Could Not Be Built"
              body="The figures for this period did not load. Nothing is wrong with your data; try again in a moment." />
          ) : null}
          <ReportDownloadButtons html={built?.html ?? ''} filename={filename} disabled={!built} />
          <p style={{ fontSize: 11.5, color: 'var(--c-faint)', fontWeight: 600, margin: 0 }}>
            Length follows the branch: its services, staff and operating days. The PDF has page numbers in its contents; Word numbers its own pages.
          </p>
        </div>
      </Card>

      <Card span={7} title="Preview" cap="The whole document, as it downloads">
        <ReportPreview html={preview} title="Branch report preview" loaded={built ? 1 : 0} total={1} />
      </Card>
    </div>
  );
}

/* ══════════════════════ 6 · SETTINGS ══════════════════════ */
/**
 * Settings.
 *
 * This tab used to be a lie: three toggles backed by `useState` and two selects
 * wired to `onChange={() => undefined}`. A manager could switch "Text Customers
 * When Called" off, watch it move, and nothing anywhere changed — the worst kind
 * of control, because it is indistinguishable from a working one.
 *
 * Every control now either persists and takes effect, or is visibly disabled
 * with the reason. Two are disabled: there is no SMS provider and no kiosk
 * printer, so those toggles describe features that do not exist. Showing them
 * greyed with an explanation is honest; storing a preference nothing reads
 * would just be a prettier version of the same lie.
 */
export function MgrSettingsTab() {
  const terms = useSectorTerms();
  const d = useMgr();
  const saving = d.settingsSaveState === 'saving';
  const overflowOn = !!d.settings?.branch.allow_overflow;
  /* Defaults to ON, matching the column, so the toggle is never briefly wrong
     while the settings request is still in flight. */
  const helperOn = d.settings?.branch.line_helper_enabled !== false;
  const idleAfter = d.settings?.alerts.idle_after_minutes ?? null;
  const lineAlert = d.settings?.alerts.line_over_target ?? 'on';

  return (
    <div className="qx-grid">
      <ClosuresPanel span={12} />
      <BranchTwoFactorPanel span={12} />
      <MicrosoftAccountPanel span={12} />
      <LobbyScreensPanel span={12} services={d.services.map((sv) => ({ id: sv.id, name: sv.name }))} />
      <Card span={7} title="This Branch" cap="Shown to customers in the Lyne app and on the lobby kiosk">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="qx-setrow"><div><b>Branch Name</b><small>How customers see it when choosing where to go.</small></div><span className="qx-tag">{d.branchName}</span></div>
          <div className="qx-setrow"><div><b>Opening Hours</b><small>Also decides when remote joining opens, five minutes before the doors.</small></div><span className="qx-tag">{d.openFrom} – {d.openTo}</span></div>
          <div className="qx-setrow"><div><b>Services Offered</b><small>Configured centrally. Contact your executive to add or remove one.</small></div><span className="qx-tag">{d.services.length} Services</span></div>
          <div className="qx-setrow"><div><b>Counters</b><small>Physical windows available at this branch.</small></div><span className="qx-tag">{d.services.reduce((t, s) => t + s.counters, 0)} Counters</span></div>
        </div>
        <div style={{ marginTop: 13 }}>
          <Note icon={AlertTriangle} title="These Are Set Centrally"
            body="Branch details drive what customers see in the app, so they are changed by your executive rather than on the floor. Everything below is yours to control." />
        </div>
      </Card>

      <div className="qx-stack s5">
        <Card title="On The Floor" cap="Settings you control for this branch">
          <div className="qx-setrow">
            <div>
              <b>Allow Overflow Onto Any Window</b>
              <small>When a line is long, let a free clerk call from it even if it is not their usual service. Applies to this branch only.</small>
            </div>
            <Toggle on={overflowOn} label="Allow overflow"
              disabled={saving || !d.onSaveBranchSettings}
              onClick={() => d.onSaveBranchSettings?.({ allow_overflow: !overflowOn })} />
          </div>
          {/* THE OFF SWITCH FOR LINE HELPER.
              It ships on at every branch, which is the launch decision — so
              this is how a branch turns it off, and it has to be a toggle on
              the tab the manager already uses rather than a SQL statement
              somebody runs against production. The moment an agency objects to
              a ticket being held for somebody who is not in the building, the
              person they tell can act on it. */}
          <div className="qx-setrow">
            <div>
              <b>Let Lyne Hold A Place For {terms.visitor.many}</b>
              <small>
                Line Helper joins the line for a {lower(terms.visitor.one)} at a time they agree, and tells them
                when to leave home. If they are called before they arrive, their place passes to
                the next person — up to three turns, then the ticket ends. Switch this off and
                this branch stops offering it.
              </small>
            </div>
            <Toggle on={helperOn} label="Line Helper"
              disabled={saving || !d.onSaveBranchSettings}
              onClick={() => d.onSaveBranchSettings?.({ line_helper_enabled: !helperOn })} />
          </div>

          {/* Each text costs money, so this is off until a manager turns it on, and
              only people who said yes are ever texted. */}
          <div className="qx-setrow">
            <div>
              <b>Text {terms.visitor.many} When Called</b>
              <small>{d.settings?.branch.sms_available
                ? `Sends one text to ${lower(terms.visitor.many)} who asked for it, from the kiosk or the app. Each text is charged.`
                : 'Texting is not switched on for Lyne yet. Until then everyone is notified in the app.'}</small>
            </div>
            <Toggle on={Boolean(d.settings?.branch.text_when_called)} label="Text when called"
              disabled={saving || !d.onSaveBranchSettings || !d.settings?.branch.sms_available}
              onClick={() => d.onSaveBranchSettings?.({ text_when_called: !d.settings?.branch.text_when_called })} />
          </div>
          {/* Disabled, not fake: the kiosk has no printer driver. */}
          <div className="qx-setrow">
            <div>
              <b>Lobby Kiosk Prints Tickets</b>
              <small>Needs a receipt printer at the kiosk. Until then the clerk reads the number out.</small>
            </div>
            <Toggle on={false} label="Kiosk printing" disabled
              title="No kiosk printer is connected yet"
              onClick={() => undefined} />
          </div>
        </Card>
        <Card title="Alerts To Me" cap="Yours alone — another manager here can choose differently">
          <div className="qx-setrow">
            <div><b>Someone Idle While People Wait</b><small>A counter that has called nobody for a sustained stretch.</small></div>
            <Select label="Idle alert" value={idleAfter === null ? 'off' : String(idleAfter)}
              onChange={(v) => d.onSaveAlertPrefs?.({ idle_after_minutes: v === 'off' ? null : Number(v) })}
              options={[['10', 'After 10 min'], ['20', 'After 20 min'], ['off', 'Never']]} />
          </div>
          <div className="qx-setrow">
            <div><b>A Line Goes Over Target</b><small>Alerts you when a service passes the wait time this branch is held to.</small></div>
            {/* "Hourly Summary" was offered here and could never work — there is
                no digest/batching anywhere in the system. On or off is the truth. */}
            <Select label="Line alert" value={lineAlert}
              onChange={(v) => d.onSaveAlertPrefs?.({ line_over_target: v === 'off' ? 'off' : 'on' })}
              options={[['on', 'As It Happens'], ['off', 'Never']]} />
          </div>
          {d.settingsSaveState === 'error' ? (
            <div className="qx-note t-bad" style={{ marginTop: 10 }}>
              <b>Not saved.</b> {d.settingsSaveError || 'Try again.'}
            </div>
          ) : null}
        </Card>
      </div>
    </div>
  );
}

/* ══════════════════════ 7 · HELP & SUPPORT ══════════════════════ */
export function MgrSupportTab() {
  const d = useMgr();
  const [compose, setCompose] = useState(false);
  const [open, setOpen] = useState<string | null>(d.faq[0]?.q ?? null);
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? d.faq.filter((f) => `${f.q} ${f.a}`.toLowerCase().includes(n)) : d.faq;
  }, [q, d.faq]);

  return (
    <div className="qx-grid">
      <Card span={8} title={<>Common Questions<span className="qx-count">{shown.length}</span></>}
        cap="The things branch managers ask most"
        tools={<InlineSearch value={q} onChange={setQ} placeholder="Search Help…" />}>
        {!d.faq.length ? <div className="qx-empty">Help topics are on their way. Use the contact options beside this in the meantime.</div> : null}
        {d.faq.length && !shown.length ? <div className="qx-empty">Nothing matches “{q}”.</div> : null}
        {shown.map((f) => (
          <div className="qx-acc" key={f.q} data-open={open === f.q}>
            <button type="button" aria-expanded={open === f.q} onClick={() => setOpen(open === f.q ? null : f.q)}>
              {f.q}<ChevronDown size={16} />
            </button>
            {open === f.q ? <p>{f.a}</p> : null}
          </div>
        ))}
      </Card>

      <div className="qx-stack s4">
        <Card title="Ask Your Executive" cap="For anything set centrally">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            <button type="button" className="qx-btn" onClick={() => setCompose(true)}>
              <MessageSquare size={14} />Message Your Executive
            </button>
            {/* A real mailto, where this was a <button> with no onClick — four dead
                controls sat on this panel. The phone row is gone rather than
                relabelled: "(876) 555-0142" is a fabricated number (555 is a
                reserved fictional exchange), and shipping one on a support page
                is worse than offering no phone at all. Put it back when there is
                a line that answers. */}
            <a className="qx-btn ghost" href="mailto:customersupport@uselyne.com">
              <Mail size={14} />customersupport@uselyne.com
            </a>
                        <button type="button" className="qx-btn ghost" onClick={replayTour}>
              <PlayCircle size={14} />Replay The Tour
            </button>
          </div>
          <div style={{ marginTop: 13 }}>
            <Note icon={Clock} title="Support Hours"
              body="Monday to Friday, 8am – 5pm. Over-capacity alerts are monitored outside those hours." />
          </div>
        </Card>
        <Card title="This Branch" cap="Useful when you are reporting a problem">
          <div className="qx-setrow"><div><b>Branch</b></div><span className="qx-tag">{d.branchName}</span></div>
          <div className="qx-setrow"><div><b>Manager</b></div><span className="qx-tag">{d.managerName}</span></div>
          <div className="qx-setrow"><div><b>Kiosk Status</b></div><Status kind="open">Operational</Status></div>
        </Card>
      </div>
      {compose ? (
        <MessageComposer
          target={{ mode: 'role', to: 'executive', label: 'Your executive' }}
          onClose={() => setCompose(false)}
        />
      ) : null}
    </div>
  );
}

/* ══════════════════════ resolver ══════════════════════ */
export function mgrTab(tab: string, onNav: (k: string) => void) {
  switch (tab) {
    case 'staff': return <MgrStaffTab />;
    case 'services': return <MgrServicesTab />;
    case 'busy': return <MgrBusyTab />;
    case 'targets': return <MgrTargetsTab />;
    case 'reports': return <MgrReportsTab />;
    case 'settings': return <MgrSettingsTab />;
    case 'support': return <MgrSupportTab />;
    default: return null;
  }
}

export const MGR_TAB_HEAD: Record<string, { title: string; sub: string }> = {
  staff: { title: 'Staff & Counters', sub: 'Who is on, who is free, and which window is short' },
  services: { title: 'Lines & Tickets', sub: 'Everyone in line right now, who has finished today, and how each line did' },
  busy: { title: 'Busy Times', sub: 'When the pressure lands here, and when cover is free' },
  targets: { title: 'Targets', sub: 'What this branch is held to, and how far off it is' },
  reports: { title: 'Reports', sub: 'A branch pack you can take into a meeting' },
  settings: { title: 'Settings', sub: "This branch's hours, counters and alerts" },
  support: { title: 'Help & Support', sub: 'Answers, and a person when you need one' },
};

/* ══════════════════════ OVERVIEW ══════════════════════ */
/**
 * The approved manager overview, reading from the same context as the tabs so
 * the preview and the live app render one component rather than two copies.
 *
 * Deliberately now-facing: a manager's horizon is the next hour, so the headline
 * numbers are "right now" and "today", not the month.
 */
const MSVC_OGRID = 'minmax(0,2.4fr) 84px 96px 118px 118px';
/* The Staff cell stacks the name over "Since 9:26 AM" now that the sign-in
   time is real rather than an em-dash, so it needs more room than a bare
   name did — at 1.7fr the names were truncating to "Kem…" and "Alici…".
   Taken from Counter and Service, which carry short labels. */
const MSTAFF_OGRID = 'minmax(0,2.4fr) minmax(0,1.15fr) minmax(0,1fr) 64px 76px minmax(0,1.2fr)';

export function MgrOverviewQX({ onNav }: { onNav: (k: string) => void }) {
  const d = useMgr();
  const [showA, setShowA] = useState(true);
  const [showB, setShowB] = useState(true);
  const [sq, setSq] = useState('');

  const shownStaff = useMemo(() => {
    const n = sq.trim().toLowerCase();
    return n ? d.staff.filter((s) => `${s.name} ${s.counter} ${s.svc}`.toLowerCase().includes(n)) : d.staff;
  }, [sq, d.staff]);

  const waiting = d.services.reduce((t, s) => t + s.waiting, 0);
  const open = d.services.reduce((t, s) => t + s.open, 0);
  const counters = d.services.reduce((t, s) => t + s.counters, 0);
  /* Someone walking in right now waits as long as the line they pick, so the
     headline is weighted by how many people are in each line rather than a flat
     mean across services — a ten-deep line matters more than an empty one.
     Same figure as the table footer below, deliberately: the headline and the
     board it sits on top of must not disagree. The ACHIEVED wait (what people
     served today actually experienced) is a different question and lives on
     Targets, where the branch is measured on it. */
  const joinNowWait = waiting
    ? Math.round(d.services.reduce((t, s) => t + s.wait * s.waiting, 0) / waiting)
    : 0;
  const worst = [...d.services].sort((a, b) => b.wait - a.wait)[0];
  const free = d.staff.find((s) => s.state === 'break' || s.counter === '—');
  const targetWait = d.targets.find((t) => t.key === 'wait');
  const tWait = targetWait ? (targetWait.branch ?? targetWait.company) : 20;

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Users} tone={waiting > 25 ? 'bad' : 'primary'} label="Waiting Right Now" value={waiting}
        chip={waiting > 25 ? { dir: 'bad', text: 'Over' } : { dir: 'flat', text: 'Steady' }}
        foot={worst ? `Worst line is ${worst.name}` : 'Across every line at this branch'} />
      <Stat span={3} icon={Clock} tone={joinNowWait > tWait ? 'bad' : 'primary'} label="Wait If You Join Now" value={joinNowWait} unit="min"
        chip={joinNowWait > tWait ? { dir: 'bad', text: `${Math.round(joinNowWait - tWait)} Over` } : { dir: 'good', text: 'On Target' }}
        foot={`What we are telling people right now · target ${tWait} min`} />
      <Stat span={3} icon={CheckCircle2} tone="primary" label={d.periodLabel ? `Served · ${d.periodLabel}` : 'Served Today'} value={d.servedToday}
        foot={d.periodLabel ? `Seen and finished at a counter, ${d.periodLabel}` : 'Seen and finished at a counter today'} />
      <Stat span={3} icon={Users} tone={coverTone(open, counters)} label="Windows Open"
        value={`${open} of ${counters}`}
        foot={coverFoot(open, counters)} />

      <Card span={8} title="The Line Right Now" cap={`Every service at ${d.branchName}, worst first`}>
        {!d.services.length ? <div className="qx-empty">No services on this branch yet.</div> : (
          <>
            <Table grid={MSVC_OGRID} columns={['Service', 'Waiting', 'Est. Wait', 'Windows Open', 'Status']}
              items={[...d.services].sort((a, b) => b.wait - a.wait)}
              renderRow={(s) => (
                <Row key={s.id} grid={MSVC_OGRID} onClick={() => onNav('services')}>
                  <div className="qx-cellmain">
                    <span className="qx-av" style={avatarStyle(s.name)}>{s.code}</span>
                    <div style={{ minWidth: 0 }}><b>{s.name}</b><small>{s.longest} min longest wait</small></div>
                  </div>
                  <div className="qx-num">{s.waiting}</div>
                  <div className="qx-num">{s.wait}<u> min</u></div>
                  <div className="qx-num">{s.open}<u> of {s.counters}</u></div>
                  <div><Status kind={s.state}>{s.state === 'busy' ? 'Needs A Window' : 'Healthy'}</Status></div>
                </Row>
              )} />
            <div className="qx-tfoot" style={{ gridTemplateColumns: MSVC_OGRID }}>
              <span>All Services</span>
              <b>{waiting}</b>
              <b>{waiting ? Math.round(d.services.reduce((t, s) => t + s.wait * s.waiting, 0) / waiting) : 0}<u> min avg</u></b>
              <b>{open}<u> of {counters}</u></b>
              <span />
            </div>
          </>
        )}
      </Card>

      <div className="qx-stack s4">
        {worst ? (
          <Focus eyebrow="Do This Next"
            /* First name only produced "Move Demo Onto ITF" — this branch has
               four people whose first name is Demo, and ITF is an internal code.
               Both halves now name the thing the manager has to act on. */
            title={free ? `Move ${free.name} Onto ${worst.name}` : `Open Another ${worst.name} Window`}
            body={`${worst.name} has ${worst.waiting} people waiting on ${worst.open} of ${worst.counters} windows, and the longest wait in that line is ${worst.longest} minutes.`}
            /* Was "−18 min" under the label "Wait Time", which reads as a wait
               of minus eighteen minutes rather than a saving of eighteen. Say
               what the number does. */
            stats={[{ label: 'Saves About', value: `${Math.max(1, Math.round(worst.wait / 3))} min`, dir: 'good' },
                    { label: 'Waiting', value: String(worst.waiting), dir: 'bad' }]}
            action={{ label: 'Open Staff & Counters', onClick: () => onNav('staff') }} />
        ) : null}

        {/* Send it, from the panel it is read on.
            The recommendation named the fastest fix available this hour and its
            only button navigated to another tab — the manager still had to find
            the request over there and retype what this panel already knew. The
            navigation stays, because moving somebody yourself is often the right
            answer; this is for when the person who should move is not yours to
            move.

            Only when there is a window to open: where every window is already
            staffed the recommendation is about pace, and asking a supervisor to
            staff it would be asking for something impossible. */}
        {worst && worst.counters > 0 && worst.open < worst.counters ? (
          <Card title="Or Ask Someone Else To" cap="Lands in the notifications of every supervisor on this branch">
            <button type="button" className="qx-btn primary" style={{ width: '100%' }}
              disabled={d.askState === 'sending' || d.askState === 'sent' || !d.onAskSupervisor}
              onClick={() => d.onAskSupervisor?.(
                `${worst.name} has ${worst.waiting} waiting on ${worst.open} of ${worst.counters} windows — longest wait ${worst.longest} min. Opening one more is the fastest fix this hour; please put someone on it.`)}>
              {d.askState === 'sent' ? 'Supervisor Notified'
                : d.askState === 'sending' ? 'Sending…'
                : 'Ask Supervisor To Staff It'}
            </button>
            {d.askState === 'error' ? (
              <div className="qx-cap" style={{ color: 'var(--c-bad)', marginTop: 10 }}>
                {d.askError || 'The request could not be sent. Nothing was changed — try again, or speak to them directly.'}
              </div>
            ) : d.askState === 'sent' ? (
              <div className="qx-cap" style={{ marginTop: 10 }}>
                You will see the desk filled on the section board once one of them acts.
              </div>
            ) : null}
          </Card>
        ) : null}

        <Card title="Today Against Your Target" cap="The targets this branch is held to">
          {!d.targets.length ? <div className="qx-empty">No targets set yet.</div> : (
            <div className="qx-sbreak">
              {d.targets.slice(0, 3).map((t) => {
                const eff = t.branch ?? t.company;
                const ok = t.goodWhen === 'down' ? t.now <= eff : t.now >= eff;
                /* Draw the VALUE on a scale that holds both it and the target,
                   with the target marked. The old maths was a ratio clamped to
                   100 — so every metric that met its target rendered a full bar,
                   and three metrics in a row looked identical no matter how far
                   inside target they were. A bar that is always full is not a
                   bar. Scale headroom is 25% so a value sitting exactly on
                   target does not fill the track. */
                const scale = Math.max(t.now, eff, 0.1) * 1.25;
                const p = Math.max(0, Math.min(100, (t.now / scale) * 100));
                const tp = Math.max(0, Math.min(100, (eff / scale) * 100));
                return (
                  <div key={t.key}>
                    <div className="r">
                      <span>{t.label}</span>
                      <b style={{ color: ok ? 'var(--c-good)' : 'var(--c-bad)' }}>
                        {t.now}{t.unit === '%' ? '%' : ` ${t.unit}`}
                      </b>
                    </div>
                    <div className="qx-bar tgt" style={{ ['--tgt' as string]: `${tp}%` }}
                      title={`Target ${eff}${t.unit === '%' ? '%' : ` ${t.unit}`}`}>
                      <i style={{ width: `${p}%`, background: ok ? 'var(--c-primary)' : 'var(--c-bad)' }} />
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--c-faint)', fontWeight: 700, marginTop: 3 }}>
                      Target {eff}{t.unit === '%' ? '%' : ` ${t.unit}`}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <Card span={12} title={<>Staff On Counters<span className="qx-count">{shownStaff.length}</span></>}
        cap="Anyone idle while people wait, or serving well over their usual, is flagged first"
        tools={<InlineSearch value={sq} onChange={setSq} placeholder="Search Staff, Counter Or Service…" />}>
        <Table grid={MSTAFF_OGRID} columns={['Staff', 'Counter', 'Service', 'Seen', 'Avg', 'Status']}
          items={shownStaff} empty={sq ? `Nobody matches “${sq}”.` : 'No staff on this branch yet.'}
          renderRow={(s) => (
            <Row key={s.id} grid={MSTAFF_OGRID} onClick={() => onNav('staff')}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(s.name)}>{initials(s.name)}</span>
                {/* The alert text used to run unbounded here, so a flagged row
                    grew to four lines and knocked every column out of
                    alignment. One line, ellipsised, full text on hover — the
                    Status column already carries the state, this is only a hint. */}
                <div style={{ minWidth: 0 }}>
                  <b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</b>
                  <small title={s.note || undefined}
                    style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.note || `Since ${s.since}`}
                  </small>
                </div>
              </div>
              <div className="qx-num">{s.counter}</div>
              <div style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.svc}</div>
              <div className="qx-num">{s.seen}</div>
              <div className="qx-num">{s.avg ? s.avg : '—'}{s.avg ? <u> min</u> : null}</div>
              <div>
                <Status kind={STATE_KIND[s.state]}>{STATE_LABEL[s.state]}</Status>
              </div>
            </Row>
          )} />
      </Card>

      <Card span={8} title="Customers Served Today" cap="By hour, against the same hours yesterday"
        tools={<>
          <LegendToggle series="a" on={showA} onClick={() => setShowA((v) => !v)}>Today</LegendToggle>
          <LegendToggle series="b" on={showB} onClick={() => setShowB((v) => !v)}>Yesterday</LegendToggle>
        </>}>
        {d.todayByHour.length > 1 ? (
          <div className="qx-chartfill">
            <Chart values={d.todayByHour}
              compare={d.yesterdayByHour.length === d.todayByHour.length ? d.yesterdayByHour : null}
              labels={d.servedHourLabels?.length === d.todayByHour.length ? d.servedHourLabels : d.hours} label="Today" compareLabel="Yesterday"
              showA={showA} showB={showB} unit="served" h={236} />
          </div>
        ) : <div className="qx-empty">Not enough of today has happened yet to draw an hourly line.</div>}
      </Card>

      <Card span={4} title="Where Your Queue Leaks" cap="Today, at this branch">
        {d.funnel.joined ? (
          <Funnel steps={[
            { label: 'Joined The Line', value: d.funnel.joined, pct: 100, sub: 'App and kiosk', tone: 'primary' },
            { label: 'Called Forward', value: d.funnel.called, pct: d.funnel.joined ? (d.funnel.called / d.funnel.joined) * 100 : 0, sub: `${d.funnel.left} left before being called`, tone: 'primary' },
            { label: 'Actually Served', value: d.funnel.served, pct: d.funnel.joined ? (d.funnel.served / d.funnel.joined) * 100 : 0, sub: `${Math.max(0, d.funnel.called - d.funnel.served)} did not answer the call`, tone: 'good' },
            { label: 'Gave Up Waiting', value: d.funnel.left, pct: d.funnel.joined ? (d.funnel.left / d.funnel.joined) * 100 : 0, sub: d.funnel.typicalLeaveMin != null ? `Typically ${d.funnel.typicalLeaveMin} min before giving up (90-day average)` : 'Not enough history to say how long they wait first', tone: 'bad' },
          ]} />
        ) : <div className="qx-empty">No visits recorded yet today.</div>}
      </Card>

      <Card span={12} title="Busy Times" cap={`Visits per hour by service · ${d.windowLabel ?? 'Today'}. Staff the darkest cells; the pale ones are safe for breaks and training.`}>
        {d.svcHeat.length && d.hours.length
          ? <Heatmap rowLabels={d.heatRows ?? []} colLabels={d.hours} data={heatData(d.svcHeat)} display={d.svcHeat} unit="" />
          : <div className="qx-empty">No visits in this period.</div>}
      </Card>
    </div>
  );
}
