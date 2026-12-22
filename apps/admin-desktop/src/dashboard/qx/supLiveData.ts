/**
 * Maps the live layer onto the shape the Supervisor tabs read.
 *
 * A supervisor is branch-scoped, so useDashboardData() already returns only
 * their branch. What the API does NOT return is a per-desk staff assignment —
 * counters exist, and staff exist, but nothing joins one to the other outside
 * today's tickets. So the board infers each desk's occupant from who has been
 * serving at that counter today, and says nothing where it cannot tell.
 */
import type { SupTabData, SupWindow, SupDesk, SupStaff, SupTargetRow } from './SupTabsQX';
import { nameCase, num, titleCase } from '../insights';
import { presenceOf, type Presence } from './presence';
import { GOVERNMENT_TERMS, deskWord, lower, type SectorTerms } from '@/hooks/useSectorTerms';

/** "8:04 AM" from a timestamp, or a dash when there is genuinely nothing. */
const onSinceLabel = (signedIn?: unknown, firstActivity?: unknown) => {
  const raw = signedIn || firstActivity;
  if (!raw) return '—';
  const t = new Date(String(raw));
  return Number.isFinite(t.getTime())
    ? t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : '—';
};

export type SupLiveInput = {
  /** The tenant's words; government wording when absent. */
  terms?: SectorTerms;
  /** e.g. "Aug 2 – August 31, 2026". Absent means the screen is showing today. */
  periodLabel?: string;
  /** The period pills' window, already summed. See SupWindow in SupTabsQX. */
  window?: SupWindow;
  sectionName: string; branchName: string; supervisorName: string;
  /** live queue rows, one per service — used only for live waiting counts */
  queues: any[];
  /** /analytics/counters — the desks themselves, which exist independently of
      whether a queue has been opened or anyone has joined it */
  counters: any[];
  /** /analytics/staff with no dates: everyone who has ever worked here. The roster, never a count. */
  staff: any[];
  /** /analytics/staff for today: tickets_handled, avg_handle_minutes */
  staffToday: any[];
  /** productivity insight: { slowdowns: [], idle: [] } */
  productivity: any;
  demandHourly: any[];
  target: any;
  avgWait: number; avgService: number;
  /** trend behind the four headline stats, oldest first */
  sparks: { waiting: number[]; wait: number[]; served: number[]; covered: number[] };
  shiftFrom: string; shiftTo: string;
  faq: Array<{ q: string; a: string }>;
  /** Session assignments, owned by the dashboard so they survive tab changes. */
  assigned: Record<string, string | null>;
  /** who is on shift and on a break, live */
  presence?: Presence[];
  onAssign: (deskId: string, staffId: string | null) => void;
  /** False until /analytics/counters has answered. */
  desksLoaded: boolean;
};

export function buildSupData(i: SupLiveInput): SupTabData {
  /* ── who is flagged, from the productivity insight ── */
  const slow = new Map<string, string>();
  const idle = new Map<string, string>();
  const atCounter = new Map<string, string>();
  for (const r of (Array.isArray(i.productivity?.slowdowns) ? i.productivity.slowdowns : [])) {
    if (r.staff_name) { slow.set(String(r.staff_name), String(r.message || '')); if (r.counter_label) atCounter.set(String(r.staff_name), String(r.counter_label)); }
  }
  for (const r of (Array.isArray(i.productivity?.idle) ? i.productivity.idle : [])) {
    if (r.staff_name) { idle.set(String(r.staff_name), String(r.message || '')); if (r.counter_label) atCounter.set(String(r.staff_name), String(r.counter_label)); }
  }

  /* Who is actually ON a desk, from the counters feed — which now reads
     staff_assignments. This is what decides "serving" vs "free to cover". */
  const onDesk = new Map<string, string>();
  for (const c of i.counters) {
    if (c.staff_id) onDesk.set(String(c.staff_id), String(c.counter_label || ''));
    if (c.staff_name) onDesk.set(String(c.staff_name), String(c.counter_label || ''));
  }

  const onBreak = new Set((i.presence ?? []).filter((p) => p.on_break).map((p) => String(p.staff_id)));

  const didToday = new Map(i.staffToday.map((s) => [String(s.staff_id), s]));
  const staff: SupStaff[] = i.staff.map((s) => {
    const name = nameCase(s.full_name) || '—';
    const did = didToday.get(String(s.staff_id));
    const seen = Math.round(num(did?.tickets_handled));
    const desk = onDesk.get(String(s.staff_id)) || onDesk.get(String(s.full_name)) || '';
    const counter = desk || atCounter.get(s.full_name) || '—';
    /* Serving means AT A DESK serving people — not "has handled a ticket at
       some point today". Reading it off tickets_handled marked everyone in the
       branch as serving, including people with no window at all. Anyone in the
       branch without a desk is free to cover. */
    const here = presenceOf(i.presence, s);
    const state: SupStaff['state'] = here === 'off' ? 'off'
      : here === 'break' ? 'break'
      : idle.has(s.full_name) ? 'idle'
      : desk ? 'serving'
      : 'unassigned';
    return {
      id: String(s.staff_id || s.full_name),
      name,
      deskId: desk || null,
      desk: counter,
      seen,
      avg: Math.round(num(did?.avg_handle_minutes)),
      // The shift's clock-in first, then today's sign-in, then today's first call.
      onSince: onSinceLabel(s.clocked_in_at || s.signed_in_at, s.first_activity_at),
      state,
      breakDue: false,
      note: idle.get(s.full_name) || slow.get(s.full_name),
    };
  });

  /* ── desks ──
     From counters, NOT from queues. Desk assignment is work a supervisor does
     BEFORE the day starts — setting up at 8am for an 8:30 open — so the board
     has to be fully usable with no queues open and nobody waiting. Building it
     off queue rows meant it collapsed to an empty state exactly when it was
     most needed. The only genuinely empty case is a branch with no counters
     configured at all. */
  /* A queue belongs to the SECTION (the service), not to one desk — the
     endpoint reports the same service_waiting on every counter of that service.
     Assigning it to each desk made one queue of 35 read as 140 across four
     desks, and a branch of 44 people read as 229. Split it across the desks
     that serve it so the totals reconcile. */
  const desksPerService = new Map<string, number>();
  for (const c of i.counters) {
    const k = String(c.service_id || c.service_name || '');
    desksPerService.set(k, (desksPerService.get(k) || 0) + 1);
  }

  const desks: SupDesk[] = i.counters.map((c) => {
    const k = String(c.service_id || c.service_name || '');
    const share = Math.max(1, desksPerService.get(k) || 1);
    return {
      id: String(c.counter_id),
      label: String(c.counter_label || `Counter ${c.counter_number ?? ''}`).trim(),
      svc: titleCase(c.service_name) || 'Unassigned',
      staffId: c.staff_id ? String(c.staff_id) : null,
      staffName: c.staff_name ? nameCase(c.staff_name) : null,
      onBreak: c.staff_id ? onBreak.has(String(c.staff_id)) : false,
      waiting: Math.round(num(c.service_waiting) / share),
      servedToday: Math.round(num(c.served_today)),
      serviceId: c.service_id ? String(c.service_id) : null,
      bars: Array.isArray(c.wait_bars) ? c.wait_bars.map((b: any) => ({ at: String(b.at), minutes: Math.round(num(b.minutes)) })) : [],
      nowServing: c.now_serving ? String(c.now_serving) : null,
      lastCalled: c.last_called_at ? String(c.last_called_at).trim() : null,
    };
  });

  /* Covered = someone on the desk, the same count Busy Times prints. */
  const coverPct = desks.length ? Math.round((desks.filter((x) => x.staffId).length / desks.length) * 100) : 0;

  /* ── demand by desk-hour, reused from the branch grid ── */
  const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;
  const hourSet = [...new Set(i.demandHourly.map((c) => num(c.bucket)))].sort((a, b) => a - b);
  const hours = hourSet.map(hourLabel);
  const rowNames = [...new Set(i.demandHourly.map((c) => String(c.row_name || '')))].filter(Boolean);
  const deskHeat = rowNames.map((rn) => hourSet.map((h) => {
    const cell = i.demandHourly.find((c) => String(c.row_name) === rn && num(c.bucket) === h);
    return Math.round(num(cell?.visit_count));
  }));

  const words = i.terms ?? GOVERNMENT_TERMS;
  const section = lower(words.section.one);
  const desk = deskWord(words);
  const targets: SupTargetRow[] = [
    { key: 'wait', label: 'Average Wait', unit: 'min', now: i.avgWait, target: num(i.target?.target_wait_minutes) || 20, goodWhen: 'down', help: `From ${lower(words.arrive.ing)} to being called, in this ${section}.` },
    { key: 'cover', label: `${desk.many} Covered`, unit: '%', now: coverPct, target: 80, goodWhen: 'up', help: `Share of this ${section}’s ${lower(desk.many)} with someone on them right now.` },
    { key: 'svc', label: `Time At The ${desk.one}`, unit: 'min', now: i.avgService || null, target: num(i.target?.target_service_minutes) || 20, goodWhen: 'down', help: `How long each ${lower(words.visit.one)} takes once the ${lower(words.visitor.one)} is called.` },
  ];

  return {
    /* Forwarded so the stat labels can name the window they are summing. */
    periodLabel: i.periodLabel,
    window: i.window,
    sectionName: i.sectionName,
    branchName: nameCase(i.branchName) || 'Your Branch',
    supervisorName: nameCase(i.supervisorName) || '—',
    desks, staff, hours, deskHeat, targets,
    faq: i.faq,
    // Demand rows come back keyed by service, which IS the section.
    assigned: i.assigned,
    onAssign: i.onAssign,
    sectionNames: rowNames.map((n) => titleCase(n) || n),
    sparks: i.sparks,
    /* The app's built-in fallback is not a target anyone set, so it never marks a
       desk. A branch's is_default only means it inherits the company's; the
       company's own says whether anyone set that. */
    waitTarget: i.target?.is_default && (i.target?.company ? i.target.company.is_default : true)
      ? null : num(i.target?.target_wait_minutes) || null,
    desksLoaded: i.desksLoaded,
    shiftFrom: i.shiftFrom, shiftTo: i.shiftTo,
  };
}
