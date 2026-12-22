/**
 * ExecutiveOverviewQX — the approved QX overview, wired to the LIVE data layer.
 *
 * Every number here comes from useDashboardData(); nothing is mocked. Where a
 * figure genuinely isn't available yet the card says so rather than inventing
 * one — a dashboard that quietly fabricates a number is worse than one that
 * admits a gap.
 */
import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, TrendingUp, UserX, Users } from 'lucide-react';
import {
  Card, Stat, Chart, LegendToggle, Funnel, Split, Ring, Table, Row, InlineSearch,
  IconBtn, Status, Focus, Note, Heatmap, Chip, Select, RefreshIcon, avatarStyle, initials,
} from '@/design/ui';
import { num, fmtN, titleCase, insightData } from '../insights';
import { anomalyWords } from '../anomalyWords';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import { DateWindow, labelFor, previousWindow, shiftDays } from '../dateWindow';

const BRANCH_GRID = 'minmax(0,2.2fr) minmax(0,1.2fr) 84px 96px 96px';

/** Roll the raw analytics rows up to one row per day for a single branch. */
function scopedDaily(rows: any[], branchId: string) {
  const byDate = new Map<string, any>();
  for (const r of rows) {
    if (String(r.branch_id || '') !== branchId) continue;
    const k = String(r.summary_date).slice(0, 10);
    const cur = byDate.get(k) || { summary_date: r.summary_date, total_visitors: 0 };
    cur.total_visitors += num(r.total_visitors);
    byDate.set(k, cur);
  }
  return [...byDate.values()].sort((a, b) => String(a.summary_date).localeCompare(String(b.summary_date)));
}

export type ExecOverviewData = {
  /** The reporting window the header chip is showing. */
  win: DateWindow;
  /** daily rollup rows, oldest → newest */
  summary: any[];
  /** un-rolled analytics rows, so the chart can re-scope to one branch */
  rawSummary: any[];
  week: any[];
  served: number;
  completed: number;
  noShows: number;
  avgWait: number;
  target: any;
  /** Branches derived from /analytics/branch-trends — the only source that
      actually returns one row per branch. See the note on branchRows. */
  branches: Array<{ id: string; name: string; mgr: string; waiting: number; wait: number; score: number }>;
  /** Every location set up, visited yet or not. */
  locations: Array<{ id: string; name: string }>;
  branchTrends: any[];
  channels: any;
  balking: any;
  preds: any[];
  heat: { cols: number; colLabels: string[]; rows: { label: string; levels: number[] }[] };
  search: string;
  onSearch: (v: string) => void;
  showA: boolean; setShowA: (v: boolean) => void;
  showB: boolean; setShowB: (v: boolean) => void;
  onNav: (k: string) => void;
  onRefresh: () => void;
};

export function ExecutiveOverviewQX(d: ExecOverviewData) {
  // Branch scope for the chart — "all" plus every branch we have a score for.
  const [scope, setScope] = useState('all');
  const terms = useSectorTerms();
  const {
    win,
    summary, rawSummary, week, served, completed, noShows, avgWait, target, branches, locations,
    channels, balking, preds, heat, search, onSearch,
    showA, setShowA, showB, setShowB, onNav, onRefresh,
  } = d;

  /* Nobody has joined in this period, so there is nothing to judge: no "Under",
     no score, no "0% completed". */
  const quiet = served === 0;
  const quietChip = { dir: 'flat' as const, text: 'No Visits Yet' };
  const targetWait = num(target.target_wait_minutes) || 20;
  const targetDone = num(target.target_completion_rate) || 85;
  const completionPct = served ? Math.round((completed / served) * 100) : 0;
  const noShowPct = served ? +((noShows / served) * 100).toFixed(1) : 0;

  /* Period A is the selected window; period B is the equal-length window
     immediately before it.
     Both used to be taken by row position — A = slice(-14), B = slice(-28,-14) —
     and then B was thrown away entirely unless it happened to contain the same
     NUMBER of rows as A. With sixteen dated rows in the demo, B held two, the
     lengths disagreed, and the comparison silently became "not enough history"
     with its legend tag missing. That is the vanished second tag.
     Windows are calendar dates now, so B is genuinely the previous period and a
     day with no records is a gap in the line rather than a reason to abandon the
     comparison. It also follows the period pills, which the hardcoded 14 did not. */
  const { valuesA, valuesB, labels, rangeA, rangeB } = useMemo(() => {
    // `summary` is already rolled up per day. When a single branch is picked we
    // re-roll from the raw rows so the line genuinely narrows to that branch.
    const rows = scope === 'all' ? summary.slice() : scopedDaily(rawSummary, scope);
    const prev = previousWindow(win);
    const byDate = new Map(rows.map((r: any) => [String(r.summary_date).slice(0, 10), r]));

    /* Walked day by day rather than filtered, so both series have one point per
       DAY of the window and the two lines stay aligned. A missing day is a zero
       in its own slot; filtering would shorten one series and shift it. */
    const walk = (w: typeof win) => Array.from({ length: w.days }, (_, i) => {
      const iso = shiftDays(w.from, i);
      return { iso, row: byDate.get(iso) };
    });
    const a = walk(win);
    const b = walk(prev);
    const dayLabel = (iso: string) => {
      const [y, m, d] = iso.split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString([], { day: 'numeric' });
    };
    return {
      valuesA: a.map((p) => num(p.row?.total_visitors)),
      /* Shown whenever the previous window holds anything at all. Requiring a
         full period is what hid it — no real history is ever perfectly dense. */
      valuesB: b.some((p) => p.row) ? b.map((p) => num(p.row?.total_visitors)) : null,
      labels: a.map((p) => dayLabel(p.iso)),
      rangeA: labelFor(win),
      rangeB: labelFor(prev),
    };
  }, [summary, rawSummary, scope, win]);

  /* The queue funnel, from real counts: joined → called → served, and who left. */
  const funnel = useMemo(() => {
    const left = num(balking?.total_reneged) || week.reduce((t, s) => t + num(s.left_count), 0);
    const called = Math.max(0, served - left);
    const avgLeave = balking?.avg_renege_minutes != null ? Math.round(num(balking.avg_renege_minutes)) : null;
    return [
      { label: 'Joined The Line', value: served, pct: 100, sub: 'App and kiosk', tone: 'primary' as const },
      { label: 'Called Forward', value: called, pct: served ? (called / served) * 100 : 0, sub: `${fmtN(left)} left before being called`, tone: 'primary' as const },
      { label: 'Actually Served', value: completed, pct: served ? (completed / served) * 100 : 0, sub: `${fmtN(noShows)} did not answer the call`, tone: 'good' as const },
      { label: 'Gave Up Waiting', value: left, pct: served ? (left / served) * 100 : 0, sub: avgLeave != null ? `Average ${avgLeave} min before leaving` : 'Average wait before leaving not yet measured', tone: 'bad' as const },
    ];
  }, [served, completed, noShows, week, balking]);

  /* Only the two channels the product can actually produce. Rows the API reports
     as 'unknown' are legacy tickets with no channel recorded (see #66) — labelled
     honestly rather than renamed into a channel we don't offer. */
  const channelSegments = useMemo(() => {
    const rows: any[] = Array.isArray(channels?.channels) ? channels.channels : [];
    const get = (k: string) => num(rows.find((r) => r.channel === k)?.count);
    const app = get('app'); const kiosk = get('kiosk'); const unknown = get('unknown');
    const segs = [
      { label: 'Lyne App', value: app, color: 'var(--c-primary)', sub: 'Joined remotely from the phone' },
      { label: 'Branch Kiosk', value: kiosk, color: 'var(--c-second)', sub: 'Added at the branch' },
    ];
    if (unknown > 0) segs.push({ label: 'Not Recorded', value: unknown, color: 'color-mix(in oklab, var(--c-second) 45%, var(--c-surface-3))', sub: 'Older tickets from before channel tracking' });
    return segs;
  }, [channels]);

  /* The staffing recommendation the model already produces. */
  const staffing = insightData(preds, 'staffing_recommendation');
  const rec = (Array.isArray(staffing?.recommendations) ? staffing.recommendations : [])[0];

  const anomalies = insightData(preds, 'operational_anomalies');
  const worstAnomaly = (Array.isArray(anomalies?.anomalies) ? anomalies.anomalies : [])[0];
  const worstSaid = worstAnomaly ? anomalyWords(worstAnomaly, terms) : null;

  const health = useMemo(() => {
    const waitScore = Math.max(0, Math.min(1, targetWait / Math.max(1, avgWait)));
    const doneScore = Math.max(0, Math.min(1, completionPct / Math.max(1, targetDone)));
    const nsScore = Math.max(0, Math.min(1, (num(target.target_no_show_rate) || 10) / Math.max(0.1, noShowPct)));
    return Math.round(((waitScore + doneScore + nsScore) / 3) * 100);
  }, [avgWait, targetWait, targetDone, completionPct, noShowPct, target]);

  /* These used to be built from managerScores(), which reads a
     'manager_performance' insight the live pipeline does not produce — so the
     table read "nothing to show" and the branch dropdown was empty while the
     Branches TAB, built on branch-trends, listed them fine. Same missing data,
     three different symptoms. Both now use the one derived list. */
  const branchRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return branches
      .filter((b) => !needle || `${b.name} ${b.mgr}`.toLowerCase().includes(needle))
      .sort((a, b) => a.score - b.score);
  }, [branches, search]);

  /* Set up, but nobody has visited: listed, never scored. */
  const newRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return locations.filter((l) => !branches.some((b) => b.id === l.id) && (!needle || l.name.toLowerCase().includes(needle)))
      .map((l) => ({ id: l.id, name: l.name, isNew: true as const }));
  }, [locations, branches, search]);
  const placeCount = locations.length || branches.length;

  const totalWaiting = branchRows.reduce((t, b) => t + b.waiting, 0);

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Users} tone="primary" label={`${terms.visitor.many} ${terms.served}`} value={fmtN(served)}
        foot={placeCount ? `Across ${placeCount} ${lower(placeCount === 1 ? terms.location.one : terms.location.many)} this week` : `No ${lower(terms.location.one)} set up yet`}
        spark={valuesA.length > 1 ? { values: valuesA } : undefined} />
      <Stat span={3} icon={Clock} tone={quiet ? 'primary' : avgWait > targetWait ? 'bad' : 'good'} label="Average Wait"
        value={quiet ? '—' : avgWait} unit={quiet ? undefined : 'min'}
        chip={quiet ? quietChip : { dir: avgWait > targetWait ? 'bad' : 'good', text: avgWait > targetWait ? `${avgWait - targetWait} Over` : 'On Target' }}
        foot={`${terms.org} target is ${targetWait} minutes`}
        spark={week.length > 1 ? { values: week.map((s) => num(s.avg_wait_time_minutes)), tone: avgWait > targetWait ? 'bad' : 'good' } : undefined} />
      <Stat span={3} icon={CheckCircle2} tone={quiet ? 'primary' : 'good'} label={`Completed ${terms.visit.many}`} value={quiet ? '—' : `${completionPct}%`}
        chip={quiet ? quietChip : { dir: completionPct >= targetDone ? 'good' : 'bad', text: completionPct >= targetDone ? 'On Target' : 'Under' }}
        foot={quiet ? `${terms.org} target is ${targetDone}%` : `${fmtN(completed)} of ${fmtN(served)} seen and served`}
        spark={week.length > 1 ? { values: week.map((s) => num(s.completion_rate)), tone: 'good' } : undefined} />
      <Stat span={3} icon={UserX} tone={quiet ? 'primary' : 'warn'} label={terms.noShow.many} value={quiet ? '—' : `${noShowPct}%`}
        chip={quiet ? quietChip : { dir: 'flat', text: 'Tracking' }}
        foot={quiet ? `${terms.org} target is ${num(target.target_no_show_rate) || 10}%` : `${fmtN(noShows)} people never arrived`}
        spark={week.length > 1 ? { values: week.map((s) => num(s.no_show_count)), tone: 'warn' } : undefined} />

      <Card span={8} title="Customers Served"
        cap={valuesB ? 'This period against the same number of days immediately before it' : 'Not enough history yet for a like-for-like comparison'}
        tools={<>
          <Select label="Branch Scope" value={scope} onChange={setScope}
            options={[['all', 'All Branches'],
              ...branches.map((b) => [String(b.id), b.name] as [string, string])]} />
          <LegendToggle series="a" on={showA} onClick={() => setShowA(!showA)}>{rangeA}</LegendToggle>
          {valuesB ? <LegendToggle series="b" on={showB} onClick={() => setShowB(!showB)}>{rangeB}</LegendToggle> : null}
        </>}>
        <div className="qx-chartfill">
          {valuesA.length > 1 ? (
            <Chart values={valuesA} compare={valuesB} labels={labels} label={rangeA} compareLabel={rangeB}
              showA={showA} showB={showB} unit="served" h={236} />
          ) : <div className="qx-empty">No daily history yet.</div>}
        </div>
      </Card>

      <div className="qx-stack s4">
        {rec ? (
          <Focus eyebrow="Do This Next"
            title={titleCase(`Open ${num(rec.extra_counters) || 1} More ${rec.service_name || ''} Window${num(rec.extra_counters) > 1 ? 's' : ''} At ${rec.branch_name || ''}`)}
            body={rec.why || 'The model flagged this line as the biggest source of waiting time.'}
            stats={[
              // "Wait Time: 18 min" beside a staffing recommendation reads as
              // the wait, not the saving. Name the effect.
              { label: 'Saves About', value: rec.projected_wait_minutes != null ? `${Math.round(num(rec.current_wait_minutes) - num(rec.projected_wait_minutes))} min` : '—', dir: 'good' },
              { label: 'Windows', value: `+${num(rec.extra_counters) || 1}`, dir: 'good' },
            ]}
            action={{ label: 'View Branches', onClick: () => onNav('branches') }} />
        ) : (
          /* This card answers ONE question — is any branch short of cover? — but
             it used to answer it as "Nothing Needs Moving Right Now", which
             reads as an all-clear for the whole company. It sat directly beside
             a Needs Attention panel naming a branch in trouble, so the executive
             overview appeared to contradict itself on first glance.
             The claim is now scoped to what the staffing model actually checked,
             and when something else IS flagged the card says so instead of
             implying calm. */
          <Focus eyebrow="Do This Next" title={quiet ? 'Waiting For Your First Visits' : 'No Staffing Change Needed'}
            body={quiet ? 'Once people start joining, this card names the one change that would save the most waiting.' : worstAnomaly || (branchRows[0] && totalWaiting > 0)
              ? 'Cover matches demand at every branch — but something else is flagged. See Needs Attention, just below.'
              : 'No branch is short of cover against its demand. The staffing model republishes every two hours.'}
            action={{ label: 'View Branches', onClick: () => onNav('branches') }} />
        )}
        <Card title="Needs Attention" cap="Ranked by how many people it is costing">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {totalWaiting > 0 ? (
              <Note icon={AlertTriangle} tone={branchRows[0] && branchRows[0].score < 70 ? 'bad' : 'warn'}
                title={titleCase(`${branchRows[0]?.name || 'A branch'} Needs The Most Help`)}
                body={`${branchRows[0]?.waiting ?? 0} waiting, ${branchRows[0]?.wait ?? 0} min average.`} />
            ) : null}
            {worstSaid ? (
              <Note icon={Clock} tone="warn" title={titleCase(`${worstAnomaly.branch_name}: ${worstSaid.label} Is Unusual`)}
                body={worstSaid.sentence} />
            ) : null}
            {!totalWaiting && !worstAnomaly ? <div className="qx-empty">Nothing needs attention right now.</div> : null}
          </div>
        </Card>
      </div>

      <Card span={4} title="Where The Queue Leaks" cap="This week, island-wide">
        <Funnel steps={funnel} />
      </Card>

      {/* The window matters: this is a 90-day trend sitting beside a week-scoped
          funnel. Unlabelled, the two cards looked like they disagreed — 34,382
          joins here against 7,799 there. */}
      <Card span={4} title="How People Join" cap="Last 90 days · the only two ways a ticket gets created">
        {channelSegments.some((s) => s.value > 0)
          ? <Split segments={channelSegments} note="Every app join is one less person a clerk has to key in." />
          : <div className="qx-empty">No channel data for this period yet.</div>}
      </Card>

      <Card span={4} title="Company Health" cap="Wait, completion and no-show control">
        <div style={{ display: 'grid', placeItems: 'center', paddingBottom: 12 }}>
          {quiet ? <div className="qx-empty">Scored after the first visits.</div> : <Ring value={health} max={100} warn={health < 60} />}
        </div>
        <Note icon={TrendingUp} title="Measured Against Your Targets"
          body={`Target ${targetWait} min wait, ${targetDone}% completed, ${num(target.target_no_show_rate) || 10}% no-show.`} />
      </Card>

      <Card span={12} title={<>{terms.location.many}<span className="qx-count">{branchRows.length + newRows.length}</span></>}
        cap="Worst first, so the problem is the first thing you read"
        tools={<><InlineSearch value={search} onChange={onSearch} placeholder={`Search ${terms.location.one} Or ${terms.manager.one}…`} />
          <IconBtn label="Refresh" onClick={onRefresh}><RefreshIcon size={15} /></IconBtn></>}>
        <Table grid={BRANCH_GRID} columns={[terms.location.one, terms.manager.one, 'Waiting', 'Est. Wait', 'Health']}
          items={[...branchRows, ...newRows]} empty={search ? `No ${lower(terms.location.many)} match “${search}”.` : `No ${lower(terms.location.many)} yet.`}
          renderRow={(b) => ('isNew' in b ? (
            <Row key={b.id} grid={BRANCH_GRID} onClick={() => onNav('branches')}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(b.name)}>{initials(b.name)}</span>
                <div style={{ minWidth: 0 }}><b>{b.name}</b><small>No visits yet</small></div>
              </div>
              <div className="qx-cellmain">—</div>
              <div className="qx-num">0</div>
              <div className="qx-num">—</div>
              <div className="qx-end"><Chip dir="flat">New</Chip></div>
            </Row>
          ) : (
            <Row key={b.id} grid={BRANCH_GRID} onClick={() => onNav('branches')}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(b.name)}>{initials(b.name)}</span>
                <div style={{ minWidth: 0 }}><b>{b.name}</b>
                  <small><Status kind={b.score >= 75 ? 'open' : 'busy'}>{b.score >= 75 ? 'Running Well' : 'Needs Help'}</Status></small></div>
              </div>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(b.mgr)}>{initials(b.mgr)}</span>
                <div style={{ minWidth: 0 }}><b>{b.mgr}</b></div>
              </div>
              <div className="qx-num">{b.waiting}</div>
              <div className="qx-num">{b.wait}<u> min</u></div>
              <div className="qx-end"><Chip dir={b.score >= 75 ? 'good' : 'bad'}>{b.score}</Chip></div>
            </Row>
          ))} />
      </Card>

      <Card span={12} title="Busy Times"
        cap="Visits per hour by branch. Staff the darkest cells; the pale ones are safe for breaks and training.">
        {heat.rows.length ? (
          <Heatmap
            rowLabels={heat.rows.map((r) => titleCase(r.label))}
            colLabels={heat.colLabels}
            data={heat.rows.map((r) => r.levels.map((l) => l / 3))}
            display={heat.rows.map((r) => r.levels.map((l) => ['·', 'Low', 'Med', 'High'][Math.max(0, Math.min(3, l))]))}
          />
        ) : <div className="qx-empty">No demand history yet.</div>}
      </Card>
    </div>
  );
}
