/**
 * SupervisorDashboard — a read-only operational view for a branch/section lead.
 * Reuses the shared useDashboardData() layer (branch-scoped for supervisors) and
 * the Manager cards, minus the editing controls: a supervisor watches the floor
 * and SEES the branch targets, but does not set them.
 */
import { useSectorTerms } from '../hooks/useSectorTerms';
import { useEffect, useMemo, useState } from 'react';
import { useNotifications } from '@/hooks/useNotifications';
import MessageComposer from '../components/MessageComposer';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import api from '@/lib/apiClient';
import { LayoutGrid, Users, Grid3x3, Target, Headphones, Hand, CalendarClock, UserSearch } from 'lucide-react';
import { CustomerCasesWorkspace } from '../components/dashboard/CustomerCasesWorkspace';
import { CustomerDirectory } from '../components/dashboard/CustomerDirectory';
import { useDashboardData } from '../hooks/useDashboardData';
import { labelFor, makeWindow, rowsIn, today, windowDaysOf } from './dateWindow';
import { DateWindowChip } from './DateWindowChip';
import { type NavItem } from './kit';
import { CalendarDays, MapPin } from 'lucide-react';
import { useAdminAuth } from '../hooks/useAdminAuth';
import Spotlight from '../components/Spotlight';
import { useTour } from '../hooks/useTour';
import { Shell as QxShell, Head as QxHead, Pills as QxPills, RefreshIcon as QxRefresh, Freshness, greetingFor } from '@/design/ui';
import { SupDataProvider, supTab, SupCourtClerks, SupCourtOverview, SupDesksTab, SupOverviewQX, SUP_TAB_HEAD } from './qx/SupTabsQX';
import { SessionsWorkspace } from '../components/dashboard/SessionsWorkspace';
import { CourtsTab } from '../components/dashboard/CourtsWorkspace';
import { AskLyne, AskLyneButton, AskLyneCard } from '../components/dashboard/AskLyne';
import { courtHead, courtSupervisorFaq, courtViewFor, isCourt, navFor } from '../components/dashboard/courtNav';
import { useCourtFloor } from '../components/dashboard/useCourtFloor';
import { buildSupData } from './qx/supLiveData';

const SUP_FAQ = [
  { q: 'How Do I Put Someone On A Desk?', a: 'On Desk Assignment, tap the person and then tap the desk. Dragging works the same way, but tapping is the reliable one on a tablet. The change takes effect on their next call, so nobody mid-conversation is interrupted.' },
  { q: 'Why Is Someone Marked Idle?', a: 'Their desk has called nobody for a sustained stretch while people wait for that service. Usually there is a good reason — it is simply the first thing worth checking when a line stops moving.' },
  { q: 'Can I Leave A Desk Uncovered?', a: 'Yes, and sometimes you should. An empty desk on a quiet service costs nothing, so the board only flags one when people are actually waiting for it.' },
  { q: 'Who Sees What I Change Here?', a: 'Desk assignments are visible to your branch manager and appear on the customer-facing screens straight away. Nothing here changes anyone’s roster or pay.' },
];
/* The supervisor's heatmap comes from demandHourly via buildSupData, and
   manager_performance is never written by the live pipeline, so neither is
   read here. */
import { num, fmtN, dailyRollup, deriveOpsAlerts } from './insights';

const NAV: NavItem[] = [
  { key: 'overview', label: 'Section Board', icon: LayoutGrid },
  { key: 'desks', label: 'Desk Assignment', icon: Hand },
  { key: 'staff', label: 'Staff', icon: Users },
  { key: 'cases', label: 'Customer Cases', icon: UserSearch },
  /* Separate from Customer Cases on purpose. Cases answers "who are we
     failing"; this is the plain directory, and it used to be the case
     list or nothing — a customer served correctly every time could not be
     looked up at all. */
  { key: 'customers', label: 'Customers', icon: Users },
  { key: 'sessions', label: 'Sessions', icon: CalendarClock },
  { key: 'busy', label: 'Busy Times', icon: Grid3x3, group: 'Analyse' },
  { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
  { key: 'support', label: 'Help & Support', icon: Headphones, group: 'utility' },
];

export default function SupervisorDashboard() {
  const terms = useSectorTerms();
  const d = useDashboardData();
  const { logout } = useAdminAuth();
  const tour = useTour('supervisor', !d.firstLoad.loading, () => setTab('overview'));
  /* Desks come from counters, which exist whether or not the day has opened —
     a supervisor sets the board up before the doors do. */
  const countersQuery = useQuery({
    queryKey: ['sup-counters', d.businessId, d.branchId],
    queryFn: () => api.get<any[]>(`/analytics/counters?business_id=${d.businessId}${d.branchId ? `&branch_id=${d.branchId}` : ''}`),
    enabled: !!d.businessId,
    refetchInterval: 30_000,
  });
  const day = today();
  const staffToday = useQuery({
    queryKey: ['sup-staff-today', d.businessId, d.branchId, day],
    queryFn: () => api.get<any[]>(`/analytics/staff?business_id=${d.businessId}${d.branchId ? `&branch_id=${d.branchId}` : ''}&from=${day}&to=${day}`),
    enabled: !!d.businessId,
    refetchInterval: 30_000,
  });
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [asking, setAsking] = useState(false);
  const [period, setPeriod] = useState('today');
  /* Desk assignments are WRITTEN THROUGH to staff_assignments, not held in
     React. Local state meant a move survived changing tabs but vanished on
     refresh, and the two boards disagreed because each held its own copy. The
     database is the one place both screens — and the line staff app — read
     from. Local state here is only an optimistic overlay until the refetch
     lands, so the board does not visibly lag a tap. */
  const [assigned, setAssigned] = useState<Record<string, string | null>>({});

  const assignMutation = useMutation({
    mutationFn: async ({ deskId, staffId }: { deskId: string; staffId: string | null }) => {
      if (staffId) {
        return api.post('/assignments', {
          staff_id: staffId,
          counter_id: deskId,
          /* The branch's date. toISOString is UTC, which after 7pm in Jamaica is
             tomorrow, so an evening move landed on the wrong day. */
          assignment_date: today(),
        });
      }
      // Clearing a desk: remove today's assignment for it.
      const existing = (countersQuery.data || []).find((c: any) => String(c.counter_id) === deskId);
      if (existing?.assignment_id) return api.delete(`/assignments/${existing.assignment_id}`);
      return null;
    },
    onSettled: () => { countersQuery.refetch(); },
  });

  const onAssign = (deskId: string, staffId: string | null) => {
    setAssigned((p) => ({ ...p, [deskId]: staffId }));
    assignMutation.mutate({ deskId, staffId });
  };
  const todayLabel = new Date().toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  const [tab, setTab] = useState('overview');
  const branchName = d.admin?.staffRecord.branch_name || 'Your Branch';
  /* The part of the branch this supervisor runs (migration 043). Without one
     they cover the whole branch, and the screens say so. */
  const sectionName = d.admin?.staffRecord.section_name || null;
  const scopeName = sectionName ? `${branchName} · ${sectionName}` : branchName;
  const preds = d.predictions as any[];

  const summary = useMemo(() => dailyRollup(d.summary), [d.summary]);
  const last = summary[summary.length - 1] || {};
  const waitingNow = d.queues.reduce((t, q: any) => t + num(q.waiting_count), 0);
  const liveWait = Math.round(d.queues.reduce((t, q: any) => t + num(q.avg_wait_minutes), 0) / Math.max(1, d.queues.length)) || Math.round(num(last.avg_wait_time_minutes));
  /* The manager's dashboard had the same fault and was fixed the same way:
     `period` was written by the pills and read by nothing. The difference here
     is where the window can honestly land. A manager's screen is mostly
     reporting, so most of it takes a date range. A supervisor's is the floor
     right now, and only Busy Times is about time — so the window is summed
     here and consumed there, and the pills appear on that tab alone. */
  const [anchor, setAnchor] = useState(today());
  const win = useMemo(() => makeWindow(anchor, windowDaysOf(period)), [anchor, period]);
  const windowRows = useMemo(() => rowsIn(summary, win), [summary, win]);
  /* Busy Times counts the chosen period, as the manager's does, so the hour it
     names and the number beside it describe the dates on the chip. */
  const periodHourly = useQuery({
    queryKey: ['sup-period-hour', d.analyticsQuery, win.from, win.to],
    queryFn: () => api.get<any[]>(`/analytics/demand?${d.analyticsQuery}&from=${win.from}&to=${win.to}&rows=service&by=hour`),
    enabled: Boolean(d.analyticsQuery), placeholderData: keepPreviousData,
  });
  const sumIn = (k: string) => windowRows.reduce((t, s: any) => t + num(s[k]), 0);
  /* These three were the period pills' entire purpose and were read by nothing.
     They now travel to Busy Times as `window` — the one tab on this dashboard
     where a date range describes the content, every other one being live by
     design. Undefined when the branch has no summary rows at all, so the tab
     omits the cards rather than showing three confident zeros. */
  const supWindow = useMemo(() => {
    if (!windowRows.length) return undefined;
    const completed = sumIn('completed_count');
    const noShows = sumIn('no_show_count');
    return {
      label: win.days > 1 ? labelFor(win) : 'Today',
      days: win.days,
      visitors: sumIn('total_visitors') || completed + noShows,
      completed,
      noShows,
    };
  }, [windowRows, win]);

  // Contextual search — supervisors only have a staff list to filter.
  const [q, setQ] = useState('');
  useEffect(() => { setQ(''); }, [tab]);
  const needle = q.trim().toLowerCase();
  /* PASSED to buildSupData below, which is the whole of the fix. This was
     computed here and never handed to anything: the Staff tab rendered
     `d.staff`, so the search box accepted text, highlighted, and filtered
     nothing. */
  const shownStaff = (d.staff as any[]).filter((s) => !needle
    || String(s.full_name ?? '').toLowerCase().includes(needle)
    || String(s.staff_code ?? '').toLowerCase().includes(needle));
  const target = d.targets;


  const titles: Record<string, [string, string]> = {
    overview: ['Your Floor, Right Now', `${scopeName} — Live Queues, Waits And What Needs Attention.`],
    staff: ['Staff', `Who's Serving In ${sectionName || branchName} And How Today Is Going.`],
    sessions: [terms.session.many, 'A Capped Day People Registered For — Check Them In As They Arrive.'],
    busy: ['Busy Times', 'When The Branch Is Busiest — Plan Cover And Breaks.'],
    targets: ['Targets', 'The Branch Targets Your Manager Set — For Reference.'],
    support: ['Help & Support', 'Common Questions For Supervisors.'],
  };

  const liveData = useMemo(() => buildSupData({
    terms,
    periodLabel: labelFor(win),
    window: supWindow,
    /* Sections are not modelled on the staff record — a supervisor is attached
       to a branch. Labelled by branch rather than inventing a section name. */
    sectionName: sectionName || branchName,
    branchName, supervisorName: d.admin?.name || '',
    queues: d.queues as any[], counters: countersQuery.data || [], presence: d.presence,
    desksLoaded: !countersQuery.isLoading,
    staff: shownStaff, staffToday: staffToday.data ?? [], productivity: d.productivity,
    demandHourly: periodHourly.data ?? [], target: d.effectiveTarget,
    avgWait: liveWait,
    avgService: Math.round(num(last.avg_service_time_minutes)),
    // The staff record carries no opening hours, so these come from the branch
    // rows the queues report. Left as dashes rather than invented when absent.
    shiftFrom: (d.queues as any[])[0]?.opening_time || '—',
    shiftTo: (d.queues as any[])[0]?.closing_time || '—',
    faq: isCourt(terms) ? courtSupervisorFaq(terms) : SUP_FAQ,
    assigned, onAssign,
    /* Trend behind each headline stat. Six points of today's own history from
       the demand grid — no separate endpoint reports these per section yet. */
    sparks: (() => {
      const hourly = (d.demandHourly as any[]) || [];
      const buckets = [...new Set(hourly.map((c) => num(c.bucket)))].sort((a, b) => a - b).slice(-6);
      const perHour = buckets.map((b) => hourly.filter((c) => num(c.bucket) === b)
        .reduce((t, c) => t + num(c.visit_count), 0));
      let run = 0;
      return {
        waiting: perHour,
        wait: perHour.map((v) => Math.round(v / 3)),
        served: perHour.map((v) => (run += v)),
        covered: perHour.map(() => 0),
      };
    })(),
  }), [assigned, d.admin, branchName, d.queues, countersQuery.data, countersQuery.isLoading, shownStaff, d.productivity, d.demandHourly,
       d.effectiveTarget, liveWait, last, supWindow, win, d.presence, terms, staffToday.data]);

  const uncovered = liveData.desks.find((x) => !x.staffId && x.waiting > 0) || null;

  /* The floor's own alerts: an idle desk with people waiting, a slow one, and
     this branch's anomalies. The organisation's targets belong to whoever
     sets them, so they ring for the manager and the executive instead. */
  const alerts = useMemo(() => deriveOpsAlerts(preds, d.productivity, { terms, branchId: d.branchId, targets: false }),
    [preds, d.productivity, d.branchId, terms]);
  const notify = useNotifications({ alerts, onNav: setTab, userKey: d.admin?.staffRecord.id });
  const court = isCourt(terms);
  const floor = useCourtFloor(d.businessId, d.branchId, court);
  const courtView = courtViewFor('supervisor', terms, tab);
  const head = courtHead('supervisor', terms, tab, sectionName || branchName);

  return (
    <QxShell
      loading={d.firstLoad.loading} failed={d.firstLoad.failed} onRetry={() => d.refreshAll()}
      brand="Lyne"
      brandSub={scopeName}
      nav={navFor('supervisor', terms, NAV.map((n) => ({ ...n, label: n.key === 'cases' ? `${terms.visitor.one} Cases` : n.key === 'sessions' ? terms.session.many : n.label })))}
      active={tab}
      onNav={setTab}
      notifications={notify.unread}
      notify={notify}
      account={{ name: d.admin?.name || terms.roles.supervisor, role: terms.roles.supervisor, email: d.admin?.staffRecord.email, onSignOut: logout }}
      search={tab === 'staff' ? { value: q, onChange: setQ, placeholder: 'Search staff by name or code…' } : undefined}
      context={<><MapPin size={13} /><span>{scopeName}</span><b>· {court ? `${floor.data?.totals.courtrooms ?? '–'} ${terms.counter.many} Sitting Today` : `${liveData.desks.length} Desks`}</b></>}
      railCard={court ? <AskLyneCard onAsk={() => setAsking(true)} /> : (
        <div className="qx-railcard">
          <small>Right Now</small>
          <b>{fmtN(waitingNow)} People Are In Line</b>
          <p>{uncovered ? `${uncovered.label} is empty with people waiting.` : 'Every desk with a queue is covered.'}</p>
          <button type="button" onClick={() => setTab('desks')}>Open Desk Assignment</button>
        </div>
      )}
      theme={theme}
      onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      head={
        <QxHead
          title={tab === 'overview' ? greetingFor(d.admin?.name) : head ? head.title : (SUP_TAB_HEAD[tab]?.title ?? titles[tab]?.[0] ?? '')}
          sub={head ? head.sub : tab === 'overview'
            ? `Here's how ${sectionName || branchName} is covered right now.`
            : (SUP_TAB_HEAD[tab]?.sub ?? titles[tab]?.[1] ?? '')}
          live={<Freshness at={d.lastUpdatedAt} fetching={d.isFetching} failed={d.hasError} />}
          right={<>
            {/* The pills drive the window cards on Busy Times and nothing
                else, so Busy Times is where they appear. Every other tab here
                is live by design — the Section Board is "right now", Desk
                Assignment is this shift, and Served Today carries a comment
                saying it must not be period-labelled. A pill over those changed
                one label and no number, which is the "filters don't work"
                report: the control responded to the click and the screen did
                not. Sessions was already excluded for the same reason, one tab
                at a time. */}
            {tab === 'busy' ? <QxPills value={period} onChange={setPeriod}
              options={[['today', 'Today'], ['7', '7 Days'], ['30', '30 Days']]} /> : null}
            {tab === 'busy'
              ? <DateWindowChip window={win} onChange={setAnchor} />
              : <span className="qx-datechip"><CalendarDays size={14} />{todayLabel}</span>}
            {court && tab !== 'settings' ? <AskLyneButton onAsk={() => setAsking(true)} /> : null}
            <button type="button" className="qx-btn ghost" onClick={() => d.refreshAll()}><QxRefresh size={14} />Update</button>
          </>}
        />
      }
    >
      {tour.running ? <Spotlight role="supervisor" onDone={tour.finish} /> : null}
      {asking ? <AskLyne businessId={d.businessId} branchId={d.branchId} scopeName={sectionName || branchName} theme={theme} onClose={() => setAsking(false)} /> : null}
      <SupDataProvider value={liveData}>
        {tab === 'overview' ? (court ? <SupCourtOverview businessId={d.businessId} branchId={d.branchId} onNav={setTab} /> : <SupOverviewQX onNav={setTab} />)
          : courtView ? <CourtsTab role="supervisor" view={courtView} businessId={d.businessId} branchId={d.branchId} />
          : tab === 'sessions' ? <SessionsWorkspace businessId={d.businessId} branchId={d.branchId} canEdit={false} canDoor canClose />
            : tab === 'cases' ? <CustomerCasesWorkspace businessId={d.businessId} branchId={d.branchId} />
            : tab === 'customers' ? <CustomerDirectory businessId={d.businessId} branchId={d.branchId} />
            : court && tab === 'staff' ? <SupCourtClerks businessId={d.businessId} branchId={d.branchId} />
            : tab === 'desks' ? <SupDesksTab businessId={d.businessId} branchId={d.branchId} />
            : supTab(tab, setTab)}
      </SupDataProvider>
      {/* The reply box for a message opened from the bell. It lives at the
          dashboard level rather than inside the popover because the popover
          closes the moment an item is clicked. */}
      {notify.replyTo ? (
        <MessageComposer
          target={{
            mode: 'reply',
            inReplyTo: notify.replyTo.id,
            label: notify.replyTo.from,
            quoted: notify.replyTo.quoted,
          }}
          onClose={notify.closeReply}
        />
      ) : null}
    </QxShell>
  );
}
