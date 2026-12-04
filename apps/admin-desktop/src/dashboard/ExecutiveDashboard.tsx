/**
 * ExecutiveDashboard — company-wide surface in the redesigned kit.
 * Reuses the shared useDashboardData() layer and the same sub-cards as the
 * Manager dashboard, rendered business-wide.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/lib/apiClient';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNotifications } from '@/hooks/useNotifications';
import MessageComposer from '../components/MessageComposer';
import { LayoutGrid, Building2, UserCheck, Waypoints, Grid3x3, Target, FileText, Settings, Headphones, TrendingUp, CalendarClock } from 'lucide-react';
import { useAdminAuth } from '../hooks/useAdminAuth';
import Spotlight, { TOURS } from '../components/Spotlight';
import { useTour } from '../hooks/useTour';
import { useDashboardData } from '../hooks/useDashboardData';
import { type NavItem } from './kit';
import { Shell as QxShell, Head as QxHead, Pills as QxPills, RefreshIcon as QxRefresh, Focus, Freshness, greetingFor } from '@/design/ui';
import { ExecutiveOverviewQX } from './qx/ExecutiveOverviewQX';
import { ExecDataProvider, execTab, EXEC_TAB_HEAD } from './qx/ExecTabsQX';
import { SessionsWorkspace } from '../components/dashboard/SessionsWorkspace';
import { CourtsTab } from '../components/dashboard/CourtsWorkspace';
import { CourtOverview } from '../components/dashboard/CourtOverview';
import { AskLyne, AskLyneButton, AskLyneCard } from '../components/dashboard/AskLyne';
import { courtHead, courtViewFor, isCourt, navFor } from '../components/dashboard/courtNav';
import { buildExecData } from './qx/execLiveData';
import { lower, useSectorTerms, type SectorTerms } from '../hooks/useSectorTerms';

/* Kept verbatim from the Help & Support tab this replaced — these answers were
   written against how the system actually behaves and should not be re-guessed. */
/** The Division's / executive's Help questions, in this organisation's words. */
const execFaq = (t: SectorTerms) => {
  const place = lower(t.location.one);
  const mgr = lower(t.manager.one);
  return [
    { q: `How Do I Set ${t.org} Targets?`,
      a: `Open Targets and set the average wait in minutes, the share of ${lower(t.visit.many)} you expect to be completed, and the share who never answer the call that you will tolerate, then save. Every ${place}, ${mgr} and ${lower(t.roles.supervisor)} screen is measured against those numbers straight away.` },
    { q: `What Does The ${t.location.one} Health Score Mean?`,
      a: `It is a single score out of 100 blending how the ${place}’s wait time compares to your target, how many ${lower(t.visit.many)} it completes, how few people miss their call, and its staffing discipline. Roughly: 80+ is good, 60–79 is fair, under 60 needs attention. Open a ${mgr} to see which of the four is dragging the score down.` },
    { q: `How Do I Support An Underperforming ${t.location.one}?`,
      a: `Start with the Overview, which puts what most needs attention first. Then open ${t.manager.many} for that ${place}’s score breakdown, and Busy Times to see which days it is under pressure. The usual fix is moving cover to the peak days shown there.` },
    { q: 'Where Do These Numbers Come From?',
      a: `Every figure is counted from real tickets — someone ${lower(t.arrive.past)}, was called, and was either ${lower(t.served)} or did not answer. Nothing is estimated except items explicitly labelled as a forecast, which come from the prediction models.` },
    { q: `Why Does A ${t.location.one} Show Fewer People Than I Counted?`,
      a: `The system only knows about people who ${lower(t.arrive.past)}, through the Lyne app or a ${place} kiosk. Someone who walked up to a ${lower(t.counter.one)} without taking a ticket was never in the queue, so they are not in the count.` },
    { q: 'How Often Do The Numbers Update?',
      a: 'They recalculate automatically in the background on a schedule, and the timestamp beside Update always tells you how fresh they are. If you need them recalculated immediately — before a meeting, say — press Update.' },
  ];
};
import { CalendarDays, MapPin } from 'lucide-react';
import { num, fmtN, titleCase, managerScores, dailyRollup, clockLabel, deriveOpsAlerts } from './insights';
import { labelFor, makeWindow, previousWindow, rowsIn, today, windowDaysOf } from './dateWindow';
import { DateWindowChip } from './DateWindowChip';
import { Empty } from './ManagerDashboard';

const NAV: NavItem[] = [
  { key: 'overview', label: 'Overview', icon: LayoutGrid },
  { key: 'trends', label: 'Trends', icon: TrendingUp },
  { key: 'branches', label: 'Branches', icon: Building2 },
  { key: 'managers', label: 'Managers', icon: UserCheck },
  { key: 'sessions', label: 'Sessions', icon: CalendarClock },
  { key: 'services', label: 'Services', icon: Waypoints, group: 'Analyse' },
  { key: 'busy', label: 'Busy Times', icon: Grid3x3, group: 'Analyse' },
  { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
  { key: 'reports', label: 'Reports', icon: FileText, group: 'Analyse' },
  { key: 'settings', label: 'Settings', icon: Settings, group: 'utility' },
  { key: 'support', label: 'Help & Support', icon: Headphones, group: 'utility' },
];

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Weekday of a calendar date. The date part is read as a date, not as an
 *  instant, so a midnight-UTC timestamp cannot become the day before in Jamaica. */
const weekdayOf = (v: unknown) => {
  const [y, m, d] = String(v).slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getDay();
};

/** Visits by location and weekday. `levels` (0–3) shade the Overview's grid;
 *  `perDay` is the people on an average one of that weekday in the period,
 *  which is what Busy Times counts and prints. */
function branchHeatmap(trends: any[]) {
  const byBranch = new Map<string, Map<number, number>>();
  const dates = new Map<number, Set<string>>();
  trends.forEach((t) => {
    const name = t.branch_name || 'Branch';
    const dow = weekdayOf(t.visit_date);
    if (!byBranch.has(name)) byBranch.set(name, new Map());
    const m = byBranch.get(name)!;
    m.set(dow, (m.get(dow) || 0) + num(t.total_visits));
    if (!dates.has(dow)) dates.set(dow, new Set());
    dates.get(dow)!.add(String(t.visit_date).slice(0, 10));
  });
  const max = Math.max(1, ...[...byBranch.values()].flatMap((m) => [...m.values()]));
  const order = [1, 2, 3, 4, 5, 6, 0];
  const lvl = (v: number) => (v <= 0 ? 0 : v / max > 0.66 ? 3 : v / max > 0.33 ? 2 : 1);
  const avg = (m: Map<number, number>, d: number) => Math.round((m.get(d) || 0) / Math.max(1, dates.get(d)?.size ?? 0));
  const rows = [...byBranch.entries()].map(([label, m]) => ({
    label: titleCase(label),
    levels: order.map((d) => lvl(m.get(d) || 0)),
    perDay: order.map((d) => avg(m, d)),
  }));
  return { cols: order.length, colLabels: order.map((d) => DOW[d]), rows };
}

export default function ExecutiveDashboard() {
  const d = useDashboardData();
  const { logout } = useAdminAuth();
  const tour = useTour('executive', !d.firstLoad.loading);
  const [tab, setTab] = useState('overview');
  const [period, setPeriod] = useState('7');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [asking, setAsking] = useState(false);
  const org = d.admin?.staffRecord.business_name || 'Your Business';
  const preds = d.predictions as any[];
  const terms = useSectorTerms();
  const alerts = useMemo(() => deriveOpsAlerts(preds, d.productivity, { terms, anomalyTab: 'trends' }), [preds, d.productivity, terms]);

  const summary = useMemo(() => dailyRollup(d.summary), [d.summary]);
  // The period pills drive the reporting window for real — every headline number
  // below recomputes from it, so the control is never decorative.
  const windowDays = windowDaysOf(period);
  /* The window ENDS on the anchor, which defaults to today but the chip can
     move — so "last week" is reachable, which it never was before. */
  const [anchor, setAnchor] = useState(today());
  const win = useMemo(() => makeWindow(anchor, windowDays), [anchor, windowDays]);
  /* Selected by DATE, not by array position. `summary.slice(-windowDays)` took
     the last N rows that happened to exist: with sixteen dated rows spread over
     twenty-four days, "7 Days" reached back to 15 August and "30 Days" and
     "90 Days" returned the identical sixteen rows — which is why the pills
     appeared to do nothing and the chip showed a range nobody asked for. */
  const week = useMemo(() => rowsIn(summary, win), [summary, win]);
  const rangeLabel = labelFor(win);
  const served = week.reduce((t, s) => t + num(s.total_visitors), 0);
  const completed = week.reduce((t, s) => t + num(s.completed_count), 0);
  const noShows = week.reduce((t, s) => t + num(s.no_show_count), 0);
  const avgWait = Math.round(week.reduce((t, s) => t + num(s.avg_wait_time_minutes), 0) / Math.max(1, week.length));
  const last = summary[summary.length - 1] || {};
  const target = d.targets;
  const managers = managerScores(preds).sort((a, b) => num(b.manager_score) - num(a.manager_score));
  /* Live, from the same queue feed the manager and supervisor rails read.
     This used to sum `waiting_now` off the manager_performance INSIGHT, which is
     regenerated every couple of hours and does not always carry that field — so
     an executive saw "0 People Are In Line" for a company with hundreds waiting,
     directly contradicting the branch screens. Three roles, one number. */
  const waitingNow = d.queues.reduce((t: number, q: any) => t + num(q.waiting_count), 0);
  const branchCount = new Set(d.branchTrends.map((t: any) => t.branch_id)).size || managers.length;
  const top = managers[0];
  const worst = managers[managers.length - 1];
  const heat = branchHeatmap(d.branchTrends);

  // ── Week-scoped totals per branch and per service ──────────────────────────
  // Every screen must reconcile to the SAME 7 days as the Overview hero numbers.
  // Previously these tables showed the ML pipeline's much longer window, which
  // made a single branch look bigger than the whole company for "this week".
  const weekScoped = useMemo(() => {
    const rows = d.summary as any[];
    const dates = [...new Set(rows.map((s) => String(s.summary_date).slice(0, 10)))].sort();
    const keep = new Set(dates.slice(-7));
    const inWeek = rows.filter((s) => keep.has(String(s.summary_date).slice(0, 10)));
    const group = (keyOf: (r: any) => string) => {
      const m = new Map<string, { served: number; done: number; ns: number; waitSum: number; n: number }>();
      for (const r of inWeek) {
        const k = keyOf(r);
        if (!k) continue;
        const cur = m.get(k) || { served: 0, done: 0, ns: 0, waitSum: 0, n: 0 };
        cur.served += num(r.total_visitors); cur.done += num(r.completed_count);
        cur.ns += num(r.no_show_count); cur.waitSum += num(r.avg_wait_time_minutes); cur.n += 1;
        m.set(k, cur);
      }
      return m;
    };
    return { byBranch: group((r) => String(r.branch_id || '')), byService: group((r) => String(r.service_id || '')) };
  }, [d.summary]);
  const zeroWeek = { served: 0, done: 0, ns: 0, waitSum: 0, n: 0 };
  const branchWeek = (id?: string) => weekScoped.byBranch.get(String(id || '')) || zeroWeek;

  // Contextual search — only on tabs that actually have a list to filter.
  const [q, setQ] = useState('');
  useEffect(() => { setQ(''); }, [tab]);
  const SEARCHABLE: Record<string, string> = {
    branches: 'Search branches or managers…',
    managers: 'Search managers or branches…',
    services: 'Search services…',
  };
  const needle = q.trim().toLowerCase();
  const match = (...vals: any[]) => !needle || vals.some((v) => String(v ?? '').toLowerCase().includes(needle));
  const shownManagers = managers.filter((m) => match(m.branch_name, m.manager_name));
  // Services come from the API already scoped to the same 7 days (analytics_summaries
  // has no service dimension, so this is computed from wait_time_records server-side).
  const shownServices = (d.services as any[]).filter((s) => match(s.service_name));

  // ── Trends tab: "at a glance" on Overview, full depth on its own tab ──
  const [showA, setShowA] = useState(true);
  const [showB, setShowB] = useState(true);
  const [range, setRange] = useState('week');
  const [monthOffset, setMonthOffset] = useState(0);
  const RANGES: [string, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['90', '90 Days']];

  const months = useMemo(() => {
    const set = new Set(summary.map((s: any) => String(s.summary_date).slice(0, 7)));
    return [...set].sort();
  }, [summary]);
  const activeMonth = months[months.length - 1 - monthOffset] || months[months.length - 1] || '';
  const monthName = activeMonth
    ? new Date(`${activeMonth}-01T00:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' })
    : '—';

  const drill = useMemo(() => {
    if (range === 'day') {
      const byHour = new Map<number, number>();
      (d.demandHourly as any[]).forEach((c) => byHour.set(num(c.bucket), (byHour.get(num(c.bucket)) || 0) + num(c.visit_count)));
      const hours = [...byHour.keys()].sort((a, b) => a - b);
      return {
        values: hours.map((h) => byHour.get(h) || 0), labels: hours.map((h) => clockLabel(h)),
        caption: 'Arrivals by hour of day, totalled across every branch — this is where your day peaks.', unit: 'customers',
      };
    }
    if (range === 'month') {
      const rows = summary.filter((s: any) => String(s.summary_date).slice(0, 7) === activeMonth);
      return {
        values: rows.map((s: any) => num(s.total_visitors)),
        labels: rows.map((s: any) => new Date(s.summary_date).toLocaleDateString([], { day: 'numeric' })),
        caption: `Customers served each day in ${monthName}.`, unit: 'served',
      };
    }
    const rows = summary.slice(-7);
    return {
      values: rows.map((s: any) => num(s.total_visitors)),
      labels: rows.map((s: any) => new Date(s.summary_date).toLocaleDateString([], { weekday: 'short' })),
      caption: 'Customers served each day over the last 7 days.', unit: 'served',
    };
  }, [range, summary, d.demandHourly, activeMonth, monthName]);
  const drillAvg = Math.round(drill.values.reduce((a, b) => a + b, 0) / Math.max(1, drill.values.length));
  const drillPeak = drill.values.length ? drill.values.indexOf(Math.max(...drill.values)) : -1;

  // The 90-day period broken into months, each with its own graph + reading.
  const [trendReport, setTrendReport] = useState(false);
  const reportMonths = useMemo(() => {
    const byMonth = new Map<string, any[]>();
    summary.slice(-90).forEach((s: any) => {
      const k = String(s.summary_date).slice(0, 7);
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k)!.push(s);
    });
    return [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [summary]);

  // 90 days is deliberately a REPORT, not a graph — 90 points at this traffic
  // is unreadable, so it's summarised week by week instead.
  const ninety = useMemo(() => {
    const rows = summary.slice(-90);
    const sum = (k: string) => rows.reduce((t: number, s: any) => t + num(s[k]), 0);
    const weeks: any[] = [];
    for (let i = 0; i < rows.length; i += 7) {
      const g = rows.slice(i, i + 7);
      if (!g.length) continue;
      weeks.push({
        from: g[0].summary_date, to: g[g.length - 1].summary_date,
        served: g.reduce((t: number, s: any) => t + num(s.total_visitors), 0),
        done: g.reduce((t: number, s: any) => t + num(s.completed_count), 0),
        ns: g.reduce((t: number, s: any) => t + num(s.no_show_count), 0),
        wait: g.reduce((t: number, s: any) => t + num(s.avg_wait_time_minutes), 0) / g.length,
      });
    }
    const best = rows.reduce((b: any, s: any) => (!b || num(s.total_visitors) > num(b.total_visitors) ? s : b), null);
    const quiet = rows.reduce((b: any, s: any) => (!b || num(s.total_visitors) < num(b.total_visitors) ? s : b), null);
    return {
      days: rows.length, served: sum('total_visitors'), done: sum('completed_count'), ns: sum('no_show_count'),
      wait: sum('avg_wait_time_minutes') / Math.max(1, rows.length),
      best, quiet, weeks: weeks.reverse(),
    };
  }, [summary]);

  const titles: Record<string, [string, string]> = {
    overview: ['The Business, In Five Seconds', `${branchCount} Branches, This Week, Against The Company Targets.`],
    trends: ['Trends', 'How The Business Is Moving Over Time — Pick A Period.'],
    branches: ['Branches', 'This Week · Ranked By Performance Score.'],
    managers: ['Managers', 'Where To Focus Your Attention This Week.'],
    services: ['Services', 'Company-Wide, Against The Wait Target.'],
    sessions: ['Sessions', 'Capped Days Across The Company — Including Any Held Away From A Branch.'],
    busy: ['Busy Times', 'Which Branch Is Under The Most Pressure, And When.'],
    targets: ['Company Targets', 'You Set These — Every Branch Works Toward Them.'],
    reports: ['Reports', 'A Preview Of What The Export Will Contain.'],
    settings: ['Settings', 'Company Details Shown To Customers.'],
    support: ['Help & Support', 'Common Questions For Executives.'],
  };

  const isOverview = tab === 'overview';

  /* Everything the ported tabs read, mapped from the live layer once. */
  /* The period the pills select, and the one immediately before it — which is
     what "measured against the same number of days immediately before" on the
     Trends card actually means. Both go to buildExecData, which was slicing a
     fixed fourteen days of its own and ignoring the pills entirely. */
  const prevWin = useMemo(() => previousWindow(win), [win]);
  const windowRows = useMemo(() => rowsIn(summary, win), [summary, win]);
  const prevRows = useMemo(() => rowsIn(summary, prevWin), [summary, prevWin]);

  const liveTabData = useMemo(() => buildExecData({
    summary, windowRows, prevRows,
    rawSummary: d.summary as any[], week, served, completed, noShows, avgWait,
    target, managers, branchTrends: d.branchTrends as any[], branchWeek, services: d.services as any[],
    channels: d.channels, preds, heat, org, adminName: d.admin?.name, terms,
    faq: execFaq(terms),
    queues: d.queues as any[], branchManagers: d.branchManagers as any[],
  }), [summary, windowRows, prevRows, d.summary, week, served, completed, noShows, avgWait, target, managers,
       d.branchTrends, branchWeek, d.services, d.channels, preds, heat, org, d.admin, terms,
       d.queues, d.branchManagers]);

  const qcExec = useQueryClient();
  /* The Save Targets button used to just clear its own dirty flag. */
  const [tgtState, setTgtState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [tgtError, setTgtError] = useState<string | null>(null);
  const saveCompanyTargets = useCallback(async (vals: Record<string, number>, reason?: string) => {
    setTgtState('saving'); setTgtError(null);
    try {
      await api.put('/targets', {
        business_id: d.admin?.staffRecord?.business_id,
        target_wait_minutes: Math.round(vals.wait),
        target_completion_rate: Math.round(vals.done),
        target_no_show_rate: Math.round(vals.noshow),
        ...(reason ? { note: reason } : {}),
      });
      await qcExec.invalidateQueries({ queryKey: ['targets'] });
      qcExec.invalidateQueries({ queryKey: ['target-history'] });
      setTgtState('saved');
    } catch (err) {
      setTgtState('error');
      setTgtError(err instanceof Error ? err.message : 'Could not save these targets.');
    }
  }, [d.admin, qcExec]);

  /* Same query as the first-run redirect in App.tsx: no location yet means
     setup was left for later, so the Overview offers to finish it. */
  const setupBranches = useQuery({
    queryKey: ['setup-branches', d.businessId],
    queryFn: () => api.get<unknown[]>(`/branches?business_id=${d.businessId}`),
    enabled: Boolean(d.businessId),
    staleTime: 60_000,
  });
  const setupUnfinished = setupBranches.data?.length === 0;

  const notify = useNotifications({ alerts, onNav: setTab, userKey: d.admin?.staffRecord.id });
  const court = isCourt(terms);
  const courtView = courtViewFor('executive', terms, tab);
  const head = courtHead('executive', terms, tab, org);

  return (
    <QxShell
      loading={d.firstLoad.loading} failed={d.firstLoad.failed} onRetry={() => d.refreshAll()}
      brand="Lyne"
      brandSub={org}
      nav={navFor('executive', terms, NAV.map((n) => ({ ...n, label: n.key === 'sessions' ? terms.session.many : n.label })))}
      active={tab}
      onNav={setTab}
      notifications={notify.unread}
      notify={notify}
      account={{ name: d.admin?.name || terms.roles.executive, role: terms.roles.executive, email: d.admin?.staffRecord.email, onSignOut: logout }}
      search={SEARCHABLE[tab] ? { value: q, onChange: setQ, placeholder: SEARCHABLE[tab] } : undefined}
      context={<><MapPin size={13} /><span>{org}</span><b>· {branchCount} {branchCount === 1 ? terms.location.one : terms.location.many}</b></>}
      railCard={court ? <AskLyneCard onAsk={() => setAsking(true)} /> : (
        <div className="qx-railcard">
          <small>Right Now</small>
          <b>{fmtN(waitingNow)} People Are In Line</b>
          <p>{worst ? `${titleCase(worst.branch_name)} needs the most help right now.` : 'All branches are running to target.'}</p>
          <button type="button" onClick={() => setTab('branches')}>See Which {terms.location.many}</button>
        </div>
      )}
      theme={theme}
      onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      head={
        <QxHead
          title={isOverview ? greetingFor(d.admin?.name) : head ? head.title : (EXEC_TAB_HEAD[tab]?.title ?? titles[tab]?.[0] ?? '')}
          sub={head ? head.sub : isOverview
            ? `Here's how ${org} is running over the last ${windowDays === 1 ? 'day' : `${windowDays} days`}.`
            : (EXEC_TAB_HEAD[tab]?.sub ?? titles[tab]?.[1] ?? '')}
          live={<Freshness at={d.lastUpdatedAt} fetching={d.isFetching} failed={d.hasError} />}
          right={<>
            {/* A session is one fixed DAY — a period pill over it would drive
                nothing and imply the screen below is a period view. */}
            {!(tab === 'sessions' || courtView || (court && isOverview)) ? <QxPills value={period} onChange={setPeriod}
              options={[['today', 'Today'], ['7', '7 Days'], ['14', '14 Days'], ['30', '30 Days'], ['90', '90 Days']]} /> : null}
            {tab === 'sessions' || courtView || (court && isOverview)
              ? <span className="qx-datechip"><CalendarDays size={14} />{new Date().toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}</span>
              : <DateWindowChip window={win} onChange={setAnchor} />}
            {court && tab !== 'settings' ? <AskLyneButton onAsk={() => setAsking(true)} /> : null}
            <button type="button" className="qx-btn ghost" onClick={() => d.refreshAll()}><QxRefresh size={14} />Update</button>
          </>}
        />
      }
    >
      {isOverview && setupUnfinished ? (
        <div className="qx-grid" style={{ marginBottom: 14 }}>
          <Focus span={12} eyebrow="Setup" title={`Finish Setting Up ${org}`}
            body={`There is no ${lower(terms.location.one)} yet, so these screens have nothing to show. What you typed in setup is kept on this computer.`}
            action={{ label: 'Finish Setup', onClick: () => { window.location.hash = '#/setup'; } }} />
        </div>
      ) : null}
      {isOverview && court ? <CourtOverview role="executive" businessId={d.businessId} onNav={setTab} /> : null}
      {isOverview && !court && (
        <ExecutiveOverviewQX
          win={win}
          summary={summary} rawSummary={d.summary as any[]} week={week} served={served} completed={completed} noShows={noShows}
          avgWait={avgWait} target={target} managers={managers} branches={liveTabData.branches} branchWeek={branchWeek}
          branchTrends={d.branchTrends} channels={d.channels} balking={d.balking}
          preds={preds} heat={heat}
          search={q} onSearch={setQ}
          showA={showA} setShowA={setShowA} showB={showB} setShowB={setShowB}
          onNav={setTab} onRefresh={() => d.refreshAll()}
        />
      )}

      {/* Every non-overview tab is the approved design, rendering the SAME
          components as the DEV preview — only the data source differs. */}
      {tour.running ? <Spotlight steps={TOURS.executive} onDone={tour.finish} /> : null}
      {asking ? <AskLyne businessId={d.businessId} scopeName={org} theme={theme} onClose={() => setAsking(false)} /> : null}
      {!isOverview && (
        <ExecDataProvider value={{ ...liveTabData, onSaveTargets: saveCompanyTargets,
          targetsSaveState: tgtState, targetsSaveError: tgtError,
          targetsSetBy: d.targets?.set_by_name ?? null, targetsSetAt: d.targets?.updated_at ?? null }}>
          {/* Sessions is company-wide and fetches its own data, so it is NOT
              branch-scoped here — an executive is also the only role allowed to
              hold a session away from a branch (a hired venue is a company
              commitment, and 027 declines to invent a branch row for one). */}
          {tab === 'sessions'
            ? <SessionsWorkspace businessId={d.businessId} canDoor={false} />
            : courtView ? <CourtsTab role="executive" view={courtView} businessId={d.businessId} />
            : execTab(tab, setTab)}
        </ExecDataProvider>
      )}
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

