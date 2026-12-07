/**
 * insights.ts — shared formatting + ML-insight extraction for the redesigned
 * Manager and Executive dashboards. The predictive_results rows arrive via the
 * shared useDashboardData() hook; these helpers pull the chartable pieces out.
 */
import { lower, type SectorTerms } from '@/hooks/useSectorTerms';
import { anomalyWords } from './anomalyWords';

export type Pred = { insight_type: string; insight_data?: unknown; branch_name?: string; generated_at?: string };

// One notifications-bell item. `id` is a STABLE signature of the underlying
// condition so acknowledging it keeps it read while the condition persists.
export type AlertItem = { id: string; tone: 'crit' | 'warn' | 'info'; title: string; body: string; tab?: string };

export const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const fmtN = (v: unknown) => num(v).toLocaleString();
export const pct = (v: unknown) => `${Math.round(num(v))}%`;

/** Title Case — the implemented convention ("Estimated Wait For Service"). */
export function titleCase(s?: string) {
  if (!s) return '';
  return s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    .split(' ').map((w) => w.replace(/^([^\p{L}\p{N}]*)(\p{L})/u, (_m, lead: string, c: string) => lead + c.toUpperCase())).join(' ');
}

/** A person's or a place's name with each word capitalised, keeping its
 *  hyphens and apostrophes (Kerry-Ann, O'Neil, Half-Way-Tree). titleCase is
 *  for keys such as time_to_pay and would turn Kerry-Ann into Kerry Ann. */
export function nameCase(s?: string) {
  if (!s) return '';
  return s.replace(/\s+/g, ' ').trim().replace(/(^|[\s'\u2019-])(\p{L})/gu, (_m, lead: string, c: string) => lead + c.toUpperCase());
}

export function parseInsight(raw: unknown): any {
  if (!raw) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return { summary: raw }; } }
  return raw;
}

export function latest(preds: Pred[], type: string): Pred | undefined {
  return preds
    .filter((p) => p.insight_type === type)
    .sort((a, b) => String(b.generated_at || '').localeCompare(String(a.generated_at || '')))[0];
}

export const insightData = (preds: Pred[], type: string) => parseInsight(latest(preds, type)?.insight_data);

/** Managers / branch scores from the manager_performance insight. */
export function managerScores(preds: Pred[]): any[] {
  const d = insightData(preds, 'manager_performance');
  return Array.isArray(d?.managers) ? d.managers : [];
}

/** Demand forecast branches (optionally scoped to one branch). */
export function demandBranches(preds: Pred[], branchId?: string): any[] {
  const d = insightData(preds, 'demand_forecast');
  const branches: any[] = Array.isArray(d?.branches) ? d.branches : [];
  const scoped = branchId ? branches.filter((b) => b.branch_id === branchId) : branches;
  return scoped.length ? scoped : branches;
}

export const clockLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'a' : 'p'}`;

/**
 * A MySQL TIME ("08:30:00") as a human clock time ("8:30am").
 *
 * Distinct from clockLabel, which takes an hour NUMBER for chart axes. Branch
 * opening hours arrive as strings, and passing one to clockLabel yields "NaN".
 * Returns null for a missing/!unparseable value so callers can choose their own
 * placeholder rather than printing "Invalid Date".
 */
export function timeLabel(time?: string | null): string | null {
  if (!time) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time));
  if (!m) return null;
  const h = Number(m[1]);
  const mins = m[2];
  if (!Number.isFinite(h) || h > 23) return null;
  const suffix = h < 12 ? 'am' : 'pm';
  const hour12 = ((h + 11) % 12) + 1;
  return mins === '00' ? `${hour12}${suffix}` : `${hour12}:${mins}${suffix}`;
}

/**
 * Build the notifications-bell feed from the operational signals the dashboards
 * already compute — the same idle/slowdown/anomaly/target data, gathered into
 * one "needs attention" list. Ordered most-urgent first. Ids are stable per
 * condition so the bell can track read/unread across refreshes.
 */
export function deriveOpsAlerts(
  preds: Pred[],
  productivity: { slowdowns?: any[]; idle?: any[] } | null,
  opts: {
    /** The organisation's words, so a court's bell says "this court" and "appearances". */
    terms: SectorTerms;
    opsTab?: string; targetsTab?: string; max?: number;
    /** Where an anomaly is explained; the executive's Trends tab says why it moved. */
    anomalyTab?: string;
    /** A manager or supervisor hears about their own branch only. The
     *  anomaly insight covers the whole organisation. */
    branchId?: string;
    /** False for a reader who does not hold the organisation's targets. */
    targets?: boolean;
    /** The reader's own "Alerts To Me" preferences (Settings tab). Absent means
     *  "no preference saved" — show everything, which is what this did before
     *  the preferences existed. `idleAfterMinutes: null` is a real choice
     *  ("never"), so it must be distinguished from undefined. */
    prefs?: { idleAfterMinutes?: number | null; lineOverTarget?: 'on' | 'off' };
  },
): AlertItem[] {
  const t = opts.terms;
  const opsTab = opts.opsTab ?? 'overview';
  const targetsTab = opts.targetsTab ?? 'targets';
  const anomalyTab = opts.anomalyTab ?? opsTab;
  const idleAfter = opts.prefs?.idleAfterMinutes;
  const idleOff = idleAfter === null;
  const idleFloor = typeof idleAfter === 'number' ? idleAfter : 0;
  const alerts: AlertItem[] = [];

  // 1) Idle windows WITH people waiting — the most urgent "act now".
  // Honours the reader's threshold: "After 20 min" genuinely suppresses a
  // window that has only been quiet for twelve.
  for (const i of idleOff ? [] : (productivity?.idle || [])) {
    if (Math.round(num(i.idle_minutes)) < idleFloor) continue;
    alerts.push({
      id: `idle:${i.staff_name}:${i.counter_label}`,
      tone: 'crit',
      title: `${i.staff_name || `A ${lower(t.window.one)}`} idle ${Math.round(num(i.idle_minutes))}m`,
      body: i.message || `${i.counter_label} — no one called in ${Math.round(num(i.idle_minutes))} min while ${num(i.waiting)} wait.`,
      tab: opsTab,
    });
  }
  // 2) Windows serving well above their own norm.
  /* The API's own sentence says "per customer"; the same sentence is written
     here in the organisation's word for the people it sees. */
  for (const s of productivity?.slowdowns || []) {
    alerts.push({
      id: `slow:${s.counter_label}:${s.service_name}`,
      tone: 'warn',
      title: `${s.counter_label || s.service_name} slower than usual`,
      body: s.counter_label
        ? `${s.staff_name || s.counter_label} is taking ~${Math.round(num(s.current_avg))} min per ${lower(t.visitor.one)} at ${s.counter_label}, against a usual ~${Math.round(num(s.baseline))}.`
        : `${s.service_name} ~${Math.round(num(s.current_avg))}m vs usual ~${Math.round(num(s.baseline))}m.`,
      tab: opsTab,
    });
  }
  // 3) Chronic operational anomalies (per branch, from the worker).
  const anom = insightData(preds, 'operational_anomalies');
  const anomalies: any[] = Array.isArray(anom?.anomalies) ? anom.anomalies : [];
  for (const a of anomalies.filter((x) => !opts.branchId || x.branch_id === opts.branchId).slice(0, 6)) {
    const said = anomalyWords(a, t);
    alerts.push({
      id: `anom:${a.branch_name}:${a.metric_key || a.metric}:${a.date}`,
      tone: a.severity === 'critical' ? 'crit' : 'warn',
      title: `${a.branch_name}: ${lower(said.label)} unusual`,
      body: said.sentence || `${said.label} broke from this ${lower(t.location.one)}'s norm.`,
      tab: anomalyTab,
    });
  }
  // 4) Targets trending off. Suppressed entirely when the reader has set
  // "A Line Goes Over Target" to Never.
  const ta = opts.targets === false || opts.prefs?.lineOverTarget === 'off' ? null : insightData(preds, 'target_attainment');
  /* The same names the Targets tab gives these three measures. */
  const TARGET_LABEL: Record<string, string> = {
    avg_wait_minutes: 'Average Wait', completion_rate_pct: `Completed ${t.visit.many}`, no_show_rate_pct: t.noShow.rate,
  };
  for (const m of (Array.isArray(ta?.metrics) ? ta.metrics : [])) {
    if (m.status && m.status !== 'on_track') {
      alerts.push({
        id: `target:${m.metric}`,
        tone: m.status === 'off_track' ? 'crit' : 'warn',
        title: `${TARGET_LABEL[m.metric] || titleCase(m.metric)} ${m.status === 'off_track' ? 'off target' : 'at risk'}`,
        body: `Now ${m.current} · target ${m.target} · projected ${m.projected} (${titleCase(m.trend || '')}).`,
        tab: targetsTab,
      });
    }
  }

  const rank: Record<string, number> = { crit: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => rank[a.tone] - rank[b.tone]);
  return alerts.slice(0, opts.max ?? 12);
}

/**
 * Roll analytics-summary rows up to ONE row per day.
 * The /analytics/summary endpoint returns a row per (branch, date) — so for a
 * multi-branch executive (and any stale per-service rows) a date appears several
 * times. Charts and KPIs must sum across those rows to show the real daily total,
 * not a single branch's slice. Wait/service times are visitor-weighted averages.
 */
export function dailyRollup(rows: any[]): any[] {
  const byDate = new Map<string, any>();
  for (const r of rows) {
    const key = String(r.summary_date);
    const v = num(r.total_visitors);
    const cur = byDate.get(key) || {
      summary_date: r.summary_date, total_visitors: 0, completed_count: 0,
      no_show_count: 0, left_count: 0, _waitNum: 0, _svcNum: 0,
    };
    cur.total_visitors += v;
    cur.completed_count += num(r.completed_count);
    cur.no_show_count += num(r.no_show_count);
    cur.left_count += num(r.left_count);
    cur._waitNum += num(r.avg_wait_time_minutes) * v;   // weight by visitors
    cur._svcNum += num(r.avg_service_time_minutes) * v;
    byDate.set(key, cur);
  }
  return [...byDate.values()]
    .map((c) => ({
      ...c,
      avg_wait_time_minutes: c.total_visitors ? +(c._waitNum / c.total_visitors).toFixed(1) : 0,
      avg_service_time_minutes: c.total_visitors ? +(c._svcNum / c.total_visitors).toFixed(1) : 0,
      completion_rate: c.total_visitors ? +((c.completed_count / c.total_visitors) * 100).toFixed(1) : 0,
    }))
    .sort((a, b) => String(a.summary_date).localeCompare(String(b.summary_date)));
}
