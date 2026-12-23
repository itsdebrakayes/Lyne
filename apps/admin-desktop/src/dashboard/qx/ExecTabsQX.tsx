/**
 * Executive inner tabs — designed as screens in their own right.
 *
 * The rule applied throughout: a tab is NOT a filtered copy of the overview.
 * The overview answers "is the company alright today"; each tab answers one
 * different question, and is laid out around that question:
 *
 *   Trends    — where is this heading, and what actually moved?
 *   Branches  — which branch, and what specifically is wrong with it?
 *   Managers  — who is running their branch well, and how is that scored?
 *   Services  — which service line eats the day?
 *   Busy      — when does the pressure land?
 *   Targets   — what are we holding everyone to?
 *   Reports   — give me something I can hand to a minister.
 *   Settings  — the record of what this company is.
 *   Support   — get me unstuck.
 *
 * Title Case for every title, label and control. Sentence case only for prose.
 */
import { stateColour, targetFill, targetState, targetWords } from '../targetState';
import { createContext, useContext, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import api from '@/lib/apiClient';
import { deskIsLine, linesHeading, lower, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { replayTour } from '../../hooks/useTour';
import SupportAsk from '../../components/SupportAsk';
import { buildCompanyReport } from '../reportDoc';
import { ReportDownloadButtons, ReportPreview } from './ReportExport';
import { ClosuresPanel } from '../../components/dashboard/ClosuresPanel';
import { PublicInsightsPanel } from '../../components/dashboard/PublicInsightsPanel';
import { DataExportPanel } from '../../components/dashboard/DataExportPanel';
import { KeepingRecordsPanel } from '../../components/dashboard/KeepingRecordsPanel';
import { AuditLogPanel } from '../../components/dashboard/AuditLogPanel';
import { MicrosoftAccountPanel, OrgTwoFactorPanel } from '../../components/dashboard/TwoFactorPanel';
import { LobbyScreensPanel } from '../../components/dashboard/LobbyScreensPanel';
import { StationsPanel } from '../../components/dashboard/StationsPanel';
import { PeoplePanel } from '../../components/dashboard/PeoplePanel';
import { LinesPanel } from '../../components/dashboard/LinesPanel';
import { LocationsPanel } from '../../components/dashboard/LocationsPanel';
import { usePlaces } from '../../components/dashboard/settingsParts';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { SettingsMenu } from '../../components/dashboard/SettingsMenu';
import { TargetHistory } from './TargetHistory';
import {
  Activity, AlertTriangle, Award, Building2, CalendarOff, Check, CheckCircle2, ChevronDown, ChevronLeft,
  ChevronRight, Clock, Download, Eye, FileSpreadsheet, FileText, Headphones, KeyRound, Mail, MessageSquare, MonitorPlay, MonitorSmartphone,
  Archive, ScrollText, ShieldCheck, TrendingUp, Users, Waypoints, Zap, PlayCircle,
  LayoutList, MapPin, UserPlus,
} from 'lucide-react';
import {
  Card, Stat, Chart, LegendToggle, Ring, Table, Row, InlineSearch, IconBtn, Status,
  Focus, Note, Heatmap, Chip, Select, Split, Selection, avatarStyle, initials,
} from '@/design/ui';

/* ══════════════════════ small shared pieces ══════════════════════ */

export function Seg<T extends string>({ value, onChange, options }: {
  value: T; onChange: (v: T) => void; options: Array<[T, string]>;
}) {
  return (
    <div className="qx-seg" role="group">
      {options.map(([v, label]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}

export function Bars({ items, unit, invert }: {
  items: Array<{ name: string; value: number; bad?: boolean }>;
  unit?: string;
  /** true when a HIGHER number is the bad one (wait time), so the bar reads as pressure */
  invert?: boolean;
}) {
  const max = (items.length ? Math.max(...items.map((i) => i.value)) : 0) || 1;
  if (!items.length) return <div className="qx-empty">Nothing to compare yet.</div>;
  return (
    <div className="qx-bars">
      {items.map((i) => (
        <div className="qx-barrow" key={i.name}>
          <span className="nm">{i.name}</span>
          <span className="vl">{i.value.toLocaleString()}{unit ? <u>{unit}</u> : null}</span>
          <span className="tr">
            <i className={i.bad ?? (invert && i.value === max) ? 'bad' : ''} style={{ width: `${(i.value / max) * 100}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Every tab below indexes into a list (`branches[0]`, `Math.max(...values)`).
 * Against live data those lists can legitimately be empty — a new business with
 * no visits yet, or a measure the model layer does not produce. Reaching into an
 * empty array is what black-screened the Electron app, so each tab checks first
 * and says plainly why it has nothing to show.
 */
export function EmptyTab({ title, body }: { title: string; body: string }) {
  return (
    <div className="qx-grid">
      <Card span={12}>
        <div className="qx-empty" style={{ padding: '46px 20px' }}>
          <b style={{ display: 'block', fontSize: 15, fontWeight: 700, color: 'var(--c-text)', marginBottom: 6 }}>{title}</b>
          <span style={{ display: 'block', maxWidth: '58ch', margin: '0 auto', lineHeight: 1.55 }}>{body}</span>
        </div>
      </Card>
    </div>
  );
}

export function Toggle({ on, onClick, label, disabled, title }: {
  on: boolean; onClick: () => void; label: string;
  /** For a control whose FEATURE does not exist yet. Pass `title` with the
   *  reason — a dead toggle with no explanation is what this tab had before. */
  disabled?: boolean; title?: string;
}) {
  return (
    <button type="button" className="qx-tog" aria-pressed={on} aria-label={label}
      onClick={onClick} disabled={disabled} title={title}
      aria-disabled={disabled || undefined}><i /></button>
  );
}

/* ══════════════════════ 1 · TRENDS ══════════════════════ */
/**
 * The tab she disliked most, and it deserved it — four charts side by side is a
 * data dump, not an answer. Rebuilt around a single question: what moved, by how
 * much, and is that good? One big switchable chart carries the shape, a ranked
 * plain-English list carries the meaning, and the per-branch table says who is
 * responsible for it.
 */
type Metric = 'served' | 'wait' | 'done' | 'noshow';
const FX_METRICS: Record<Metric, {
  label: string; unit: string; a: number[]; b: number[]; now: string; was: string;
  /** direction that counts as improvement */
  goodWhen: 'up' | 'down'; blurb: string;
}> = {
  served: {
    label: 'Customers Served', unit: 'served', goodWhen: 'up', now: '2,847', was: '2,533',
    a: [286, 341, 402, 377, 455, 398, 512, 468, 521, 559, 498, 604, 571, 622],
    b: [301, 318, 366, 392, 401, 372, 448, 431, 470, 486, 462, 511, 505, 528],
    blurb: 'More people are getting through the door and being seen.',
  },
  wait: {
    label: 'Average Wait', unit: 'min', goodWhen: 'down', now: '26 min', was: '31 min',
    a: [31, 30, 29, 30, 28, 29, 27, 28, 26, 27, 26, 25, 26, 26],
    b: [34, 33, 34, 32, 33, 31, 32, 30, 31, 30, 31, 29, 30, 31],
    blurb: 'Waits are coming down, but still six minutes over the company target.',
  },
  done: {
    label: 'Completed Visits', unit: '%', goodWhen: 'up', now: '91%', was: '86%',
    a: [86, 87, 86, 88, 88, 87, 89, 89, 90, 90, 91, 90, 91, 91],
    b: [83, 84, 83, 85, 84, 85, 86, 85, 86, 87, 86, 87, 86, 86],
    blurb: 'Nine in ten people who join the line now leave having been served.',
  },
  noshow: {
    label: 'No-Shows', unit: '%', goodWhen: 'down', now: '7.2%', was: '7.4%',
    a: [8.1, 7.9, 8.0, 7.6, 7.8, 7.5, 7.4, 7.6, 7.3, 7.4, 7.2, 7.3, 7.2, 7.2],
    b: [7.6, 7.8, 7.5, 7.7, 7.4, 7.6, 7.3, 7.5, 7.4, 7.2, 7.5, 7.3, 7.4, 7.4],
    blurb: 'Flat. People who book and never arrive are not getting better or worse.',
  },
};
const FX_DAYS = ['9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22'];
const FX_RANGE_A = '9 – 22 Jul';
const FX_RANGE_B = '25 Jun – 8 Jul';

const FX_MOVERS = [
  { name: 'Montego Bay Cut Its Wait By A Third', detail: 'Average wait fell from 24 to 16 minutes after a third TRN window opened on 14 July.', dir: 'good' as const, arrow: 'down' as const, delta: '8 min Faster' },
  { name: 'Ocho Rios Slowed Down Badly', detail: 'Service time drifted from 21 to 39 minutes a customer. This is the single biggest drag on the company average.', dir: 'bad' as const, arrow: 'up' as const, delta: '18 min Slower' },
  { name: 'App Joins Overtook Kiosk Joins Everywhere', detail: 'Eighty-nine per cent of tickets now start on a phone, up from seventy-six. Every one of those is a clerk not keying in a name.', dir: 'good' as const, arrow: 'up' as const, delta: '13 Points' },
  { name: 'Half Way Tree Is Still The Bottleneck', detail: 'Volume grew 11% but window count did not change, so the midday queue compounds exactly as it did last period.', dir: 'bad' as const, arrow: 'up' as const, delta: '11% Busier' },
];

/* Sunday is closed, so it is described in the note rather than drawn as an
   empty bar — a zero-length bar reads as a rendering fault, not as "shut". */
const FX_DOW = { labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], values: [612, 498, 455, 471, 688, 123] };

const FX_TRAJECTORY = [
  { id: 'mob', code: 'MBJ', name: 'Montego Bay', spark: [63, 66, 70, 74, 79, 82, 84], now: 84, was: 71, dir: 'good' as const },
  { id: 'man', code: 'MAN', name: 'Mandeville', spark: [80, 81, 83, 84, 85, 86, 87], now: 87, was: 80, dir: 'good' as const },
  { id: 'por', code: 'POR', name: 'Portmore', spark: [74, 75, 74, 76, 77, 77, 78], now: 78, was: 74, dir: 'good' as const },
  { id: 'kgn', code: 'HWT', name: 'Kingston — Half Way Tree', spark: [68, 67, 66, 65, 64, 63, 62], now: 62, was: 68, dir: 'bad' as const },
  { id: 'och', code: 'OCH', name: 'Ocho Rios', spark: [72, 70, 67, 64, 61, 59, 58], now: 58, was: 72, dir: 'bad' as const },
];
const TRAJ_GRID = 'minmax(0,2.4fr) 110px 92px 92px 96px';

export function ExecTrends({ onNav }: { onNav: (k: string) => void }) {
  const w = useSectorTerms();
  const servedLabel = `${w.visitor.many} ${w.served}`;
  const d = useExecData();
  const [metric, setMetric] = useState<Metric>('served');
  const [showA, setShowA] = useState(true);
  const [showB, setShowB] = useState(true);
  const m = d.metrics[metric];
  const hasSeries = Array.isArray(m?.a) && m.a.length > 1;
  /* No comparison period means no percentage — say "no comparison" rather than
     printing a change against zero. */
  const hasCompare = Array.isArray(m?.b) && m.b.length === m.a.length && m.b.length > 1;

  const delta = useMemo(() => {
    const avg = (xs: number[]) => (xs?.length ? xs.reduce((t, v) => t + v, 0) / xs.length : 0);
    const base = avg(m?.b || []);
    const pct = base ? ((avg(m?.a || []) - base) / base) * 100 : 0;
    const improved = m?.goodWhen === 'up' ? pct > 0 : pct < 0;
    return { pct, improved };
  }, [m]);

  if (!hasSeries) {
    return <EmptyTab title="Not Enough History To Show A Trend"
      body="Trends compare a period against the one immediately before it, so this needs at least a couple of days of visits. It will fill in on its own as tickets are issued." />;
  }

  return (
    <div className="qx-grid">
      <Card span={12} title="What Changed, And By How Much"
        cap={`${d.rangeA} measured against ${d.rangeB} — the same number of days immediately before, so it is like for like`}
        tools={<>
          <Seg value={metric} onChange={setMetric} options={[
            ['served', servedLabel], ['wait', 'Average Wait'], ['done', 'Completed'], ['noshow', w.noShow.many],
          ]} />
          <LegendToggle series="a" on={showA} onClick={() => setShowA((v) => !v)}>{d.rangeA}</LegendToggle>
          <LegendToggle series="b" on={showB} onClick={() => setShowB((v) => !v)}>{d.rangeB}</LegendToggle>
        </>}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap', margin: '2px 0 14px' }}>
          <span style={{ fontSize: 34, fontWeight: 700, letterSpacing: '-.035em' }}>{m.now}</span>
          {hasCompare ? (
            <Chip dir={delta.improved ? 'good' : 'bad'} arrow={delta.pct >= 0 ? 'up' : 'down'}>
              {Math.abs(delta.pct).toFixed(1)}%
            </Chip>
          ) : <span className="qx-tag">No Comparison Period Yet</span>}
          <span style={{ fontSize: 12.5, color: 'var(--c-dim)', fontWeight: 600 }}>
            {hasCompare ? <>against <b style={{ color: 'var(--c-text)' }}>{m.was}</b> last period — </> : null}{m.blurb}
          </span>
        </div>
        <div className="qx-chartfill">
          <Chart values={m.a} compare={m.b} labels={d.days} label={d.rangeA} compareLabel={d.rangeB}
            showA={showA} showB={showB} unit={m.unit} h={268} />
        </div>
      </Card>

      <Card span={7} title="Why It Moved" cap="Biggest effect first. Each line is one thing that actually happened.">
        {/* An empty anomaly list is a FINDING, not a failure, and it needs to
            say so. The card rendered an empty div under a heading promising
            "each line is one thing that actually happened", which reads as a
            panel that failed to load. Most tenants see this most of the time:
            anomalies are flagged against a branch's own normal, so a company
            running steadily produces none. */}
        {!d.movers.length ? (
          <Note icon={CheckCircle2}
            title="Nothing Moved Unusually In This Period"
            body={`Every ${lower(w.location.one)} stayed inside its own normal range for waits, completions and no-shows. This fills in when something steps outside it.`} />
        ) : null}
        <div className="qx-movers">
          {d.movers.map((mv, i) => (
            <div className="qx-mover" key={mv.name}>
              <span className="rk">{i + 1}</span>
              <span className="tx"><b>{mv.name}</b><small>{mv.detail}</small></span>
              <Chip dir={mv.dir} arrow={mv.arrow}>{mv.delta}</Chip>
            </div>
          ))}
        </div>
      </Card>

      <div className="qx-stack s5">
        <Card title="Which Day Is Heaviest" cap={`Average ${lower(w.visitor.many)} ${lower(w.served)} per weekday across the period`}>
          <Bars unit="" items={d.dow.labels.map((l, i) => ({ name: l, value: d.dow.values[i] }))} />
          {/* Read off the bars rather than asserted. This said "Monday And
              Friday Carry Half The Week" to every tenant, whatever their bars
              showed. */}
          {(() => {
            const items = d.dow.labels.map((l, i) => ({ name: l, value: d.dow.values[i] }));
            const live = items.filter((x) => x.value > 0);
            if (live.length < 2) return null;
            const total = live.reduce((t, x) => t + x.value, 0);
            const top = [...live].sort((x, y) => y.value - x.value).slice(0, 2);
            const share = Math.round(((top[0].value + top[1].value) / total) * 100);
            return (
              <div style={{ marginTop: 13 }}>
                <Note icon={Zap}
                  title={`${top[0].name} And ${top[1].name} Carry ${share}% Of The Week`}
                  body={`${top[0].name} averages ${top[0].value.toLocaleString()} ${lower(w.visitor.many)} and ${top[1].name} ${top[1].value.toLocaleString()}, against ${Math.round(total / live.length).toLocaleString()} on a typical open day. Staff the peaks from the quiet days rather than from overtime.`} />
              </div>
            );
          })()}
        </Card>
        {/* Measured. Every figure here was a literal — "late September", "five
            minutes over four weeks", "nine weeks", "sooner if Ocho Rios is
            fixed" — shown identically to every tenant. */}
        {(() => {
          const pr = d.projection;
          if (!pr?.enough) {
            return (
              <Focus eyebrow="Where This Lands" title="Not Enough Days To Project A Trend"
                body="A projection needs at least four days of wait figures inside the selected period. Widen the period, or let a few more days close."
                stats={[{ label: 'Gap To Target', value: pr ? `${Math.max(0, pr.gap)} min` : '—', dir: pr && pr.gap > 0 ? 'bad' : 'good' }]}
                action={{ label: 'Review Targets', onClick: () => onNav('targets') }} />
            );
          }
          const rate = `${pr.rate >= 0 ? '+' : '−'}${Math.abs(pr.rate).toFixed(1)} min/wk`;
          if (pr.horizon === 'already') {
            return (
              <Focus eyebrow="Where This Lands" title={`The ${w.org} Is Inside Its Wait Target`}
                body={`Average wait is ${Math.abs(pr.gap)} minute${Math.abs(pr.gap) === 1 ? '' : 's'} under target across this period. The work now is holding it there as volume grows.`}
                stats={[{ label: 'Under Target By', value: `${Math.abs(pr.gap)} min`, dir: 'good' },
                        { label: 'Rate Of Change', value: rate, dir: pr.rate <= 0 ? 'good' : 'bad' }]}
                action={{ label: 'Review Targets', onClick: () => onNav('targets') }} />
            );
          }
          if (!pr.horizon) {
            return (
              <Focus eyebrow="Where This Lands" title="Waits Are Not Closing On The Target"
                body={`Average wait is ${pr.gap} minutes above target and is ${pr.rate > 0.05 ? 'rising' : 'flat'} across this period, so the gap does not close on its own. This needs a staffing or process change rather than time.`}
                stats={[{ label: 'Gap To Target', value: `${pr.gap} min`, dir: 'bad' },
                        { label: 'Rate Of Change', value: rate, dir: 'bad' }]}
                action={{ label: 'Review Targets', onClick: () => onNav('targets') }} />
            );
          }
          return (
            <Focus eyebrow="Where This Lands" title={`On This Trend The Target Is Met In About ${pr.horizon}`}
              body={`Average wait is falling ${Math.abs(pr.rate).toFixed(1)} minutes a week across this period. Holding that rate closes the remaining ${pr.gap}-minute gap in roughly ${pr.horizon}.`}
              stats={[{ label: 'Gap To Target', value: `${pr.gap} min`, dir: 'bad' },
                      { label: 'Rate Of Change', value: rate, dir: 'good' }]}
              action={{ label: 'Review Targets', onClick: () => onNav('targets') }} />
          );
        })()}
      </div>

      <Card span={12} title={`${w.location.one} Health`} cap="Health score across this period, lowest first. A change needs a previous period to compare against."
        tools={<IconBtn label="Export Trend Report"><Download size={15} /></IconBtn>}>
        <Table grid={TRAJ_GRID} columns={[`${w.location.one}`, 'Direction', 'Was', 'Now', 'Change']}
          items={[...d.trajectory].sort((a, b) => (a.now - a.was) - (b.now - b.was))}
          renderRow={(t) => (
            <Row key={t.id} grid={TRAJ_GRID} onClick={() => onNav('branches')}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(t.name)}>{t.code}</span>
                <div style={{ minWidth: 0 }}><b>{t.name}</b>
                  {/* `was` equals `now` until a previous-period branch score
                      exists (see trajectory in execLiveData), so there is no
                      movement to report. This said "Improving each week" or
                      "Slipping each week" off the absolute score — so a branch
                      sitting at exactly 100 with a change of 0 was described,
                      in writing, as improving every week. Describe the state
                      that was actually measured, and describe movement only
                      when there is some. */}
                  <small>{t.now === t.was
                    ? (t.dir === 'good' ? 'Healthy · no change this period' : 'Needs attention · no change this period')
                    : t.now > t.was ? 'Improving this period' : 'Slipping this period'}</small></div>
              </div>
              <MiniSpark values={t.spark} bad={t.dir === 'bad'} />
              <div className="qx-num">{t.was}</div>
              <div className="qx-num">{t.now}</div>
              <div className="qx-end"><Chip dir={t.dir}>{t.now > t.was ? '+' : ''}{t.now - t.was}</Chip></div>
            </Row>
          )} />
      </Card>
    </div>
  );
}

/** A bare 7-point line, sized for a table cell. */
export function MiniSpark({ values, bad }: { values: number[]; bad?: boolean }) {
  if (!values || values.length < 2) return <span />;
  const w = 100, h = 26, min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 3 - ((v - min) / span) * (h - 6)}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden style={{ display: 'block' }}>
      <polyline points={pts} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
        stroke={bad ? 'var(--c-bad)' : 'var(--c-primary)'} />
    </svg>
  );
}

/* ══════════════════════ 2 · d.branches ══════════════════════ */
/**
 * Master/detail. The list alone was the old design's failure — it told you WHICH
 * branch was worst and then abandoned you. Picking a row now opens the branch's
 * actual diagnosis beside it.
 */
type Branch = {
  id: string; code: string; name: string; parish: string; mgr: string;
  waiting: number; wait: number; score: number; served: number; done: number; noshow: number;
  windows: number; open: number; state: 'open' | 'busy'; spark: number[]; problem?: string;
  /** what somebody joining now would wait at the branch's busiest line */
  etaNow?: number;
};
const FX_BRANCHES: Branch[] = [
  { id: 'och', code: 'OCH', name: 'Ocho Rios', parish: 'St. Ann', mgr: 'Kemar Lewis', waiting: 22, wait: 39, score: 58, served: 402, done: 79, noshow: 11.4, windows: 6, open: 4, state: 'busy', spark: [72, 70, 67, 64, 61, 59, 58], problem: 'Service time has drifted to 39 minutes a customer against a usual 21. This is a pace problem at the counter, not a volume problem — Ocho Rios sees fewer people than Portmore.' },
  { id: 'kgn', code: 'HWT', name: 'Kingston — Half Way Tree', parish: 'Kingston', mgr: 'Andre Blake', waiting: 34, wait: 37, score: 62, served: 918, done: 84, noshow: 8.2, windows: 9, open: 6, state: 'busy', spark: [68, 67, 66, 65, 64, 63, 62], problem: 'Volume grew 11% with no change in windows. TRN draws about ten people an hour with only two windows open, so the line compounds straight through midday.' },
  { id: 'por', code: 'POR', name: 'Portmore', parish: 'St. Catherine', mgr: 'Tanya Reid', waiting: 18, wait: 21, score: 78, served: 631, done: 89, noshow: 6.9, windows: 7, open: 6, state: 'open', spark: [74, 75, 74, 76, 77, 77, 78] },
  { id: 'mob', code: 'MBJ', name: 'Montego Bay', parish: 'St. James', mgr: 'Simone Clarke', waiting: 12, wait: 16, score: 84, served: 549, done: 93, noshow: 5.4, windows: 6, open: 6, state: 'open', spark: [63, 66, 70, 74, 79, 82, 84] },
  { id: 'man', code: 'MAN', name: 'Mandeville', parish: 'Manchester', mgr: 'Devon Hall', waiting: 9, wait: 14, score: 87, served: 347, done: 94, noshow: 4.8, windows: 5, open: 5, state: 'open', spark: [80, 81, 83, 84, 85, 86, 87] },
];
const BR_GRID = 'minmax(0,2.2fr) minmax(0,1.3fr) 80px 92px 88px';

export function ExecBranches({ onNav }: { onNav: (k: string) => void }) {
  const w = useSectorTerms();
  const servedLabel = `${w.visitor.many} ${w.served}`;
  const d = useExecData();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState('');
  const [view, setView] = useState<'wait' | 'served'>('wait');
  const [picked, setPicked] = useState<string[]>([]);

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    const list = n ? d.branches.filter((b) => `${b.name} ${b.parish} ${b.mgr}`.toLowerCase().includes(n)) : d.branches;
    return [...list].sort((a, b) => a.score - b.score);
  }, [q, d.branches]);
  const b = d.branches.find((x) => x.id === sel) || rows[0] || d.branches[0];

  const byScore = [...d.branches].sort((x, y) => y.score - x.score);
  const best = byScore[0];
  const worst = byScore[byScore.length - 1];
  const targetWait = Math.round(d.targets.find((t) => t.key === 'wait')?.target || 20);
  const served = d.branches.reduce((t, x) => t + x.served, 0);
  const coWait = served ? Math.round(d.branches.reduce((t, x) => t + x.wait * x.served, 0) / served) : 0;

  if (!d.branches.length) {
    return <EmptyTab title={`No ${w.location.one} Data Yet`}
      body={`${w.location.one} figures are counted from real visits. As soon as tickets are issued at a ${lower(w.location.one)} it will appear here with its wait time, completion rate and health score.`} />;
  }

  return (
    <div className="qx-grid">
      {/* These four were sample text (Mandeville, Ocho Rios, 26 minutes) shown
          to every organisation. Now they are read off the same rows as the table. */}
      <Stat span={3} icon={Building2} label={`${w.location.many} Reporting`} value={d.branches.length}
        foot={`${d.branches.reduce((t, x) => t + x.waiting, 0)} people waiting across them right now`} />
      <Stat span={3} icon={Award} tone="good" label="Best Performing" value={best.name.replace('Kingston — ', '')}
        chip={{ dir: 'good', text: String(best.score) }} foot={`${best.wait} min average wait, ${best.done}% completed`} />
      <Stat span={3} icon={AlertTriangle} tone={worst.score < 75 ? 'bad' : 'warn'} label={worst.score < 75 ? 'Needs Support' : 'Lowest Score'}
        value={worst.name.replace('Kingston — ', '')}
        chip={{ dir: worst.score < 75 ? 'bad' : 'flat', text: String(worst.score) }}
        foot={`${worst.wait} min average wait against a ${targetWait}-minute target`} />
      <Stat span={3} icon={Clock} tone={coWait > targetWait ? 'bad' : 'good'} label={`${w.org} Average Wait`} value={coWait} unit="min"
        chip={{ dir: coWait > targetWait ? 'bad' : 'good', text: coWait > targetWait ? `${coWait - targetWait} Over` : 'On Target' }}
        foot={`Target is ${targetWait} minutes`} />

      <Card span={7} title={<>{`All ${w.location.many}`}<span className="qx-count">{rows.length}</span></>}
        cap={`Worst first. Select a ${lower(w.location.one)} to see what is actually wrong with it.`}
        tools={<InlineSearch value={q} onChange={setQ} placeholder={`Search ${w.location.one}, Parish Or ${w.manager.one}…`} />}>
        <Selection count={picked.length} noun={lower(w.location.one)} plural={lower(w.location.many)} onClear={() => setPicked([])}>
          <button type="button" className="qx-btn" onClick={() => onNav('reports')}>
            <FileText size={14} />Report On These
          </button>
          <button type="button" className="qx-btn ghost" onClick={() => onNav('managers')}>
            {`Compare ${w.manager.many}`}
          </button>
        </Selection>
        <Table grid={BR_GRID} columns={[`${w.location.one}`, w.manager.one, 'Waiting', 'Est. Wait', 'Health']}
          items={rows} empty={`No ${lower(w.location.many)} match “${q}”.`}
          select={{ idOf: (b) => b.id, selected: picked, onChange: setPicked }}
          renderRow={(r) => (
            <Row key={r.id} grid={BR_GRID} onClick={() => setSel(r.id)}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.name)}>{r.code}</span>
                <div style={{ minWidth: 0 }}><b>{r.name}</b>
                  <small><Status kind={r.state}>{r.state === 'busy' ? 'Over Capacity' : 'Running Well'}</Status></small></div>
              </div>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.mgr)}>{initials(r.mgr)}</span>
                <div style={{ minWidth: 0 }}><b>{r.mgr}</b>{r.parish ? <small>{r.parish}</small> : null}</div>
              </div>
              <div className="qx-num">{r.waiting}</div>
              <div className="qx-num" title={`Average wait this period: ${r.wait} min`}>{r.etaNow ?? r.wait}<u> min</u></div>
              <div className="qx-end"><Chip dir={r.score >= 75 ? 'good' : 'bad'}>{r.score}</Chip></div>
            </Row>
          )} />
      </Card>

      <div className="qx-stack s5">
        <Card title={`${w.location.one} Detail`} cap="Selected from the list">
          <div className="qx-detail">
            <span className="qx-av" style={avatarStyle(b.name)}>{b.code}</span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h4>{b.name}</h4>
              <small>{[b.parish, b.mgr, `${b.open} of ${b.windows} ${lower(w.window.many)} open`].filter(Boolean).join(' · ')}</small>
            </div>
            <Ring value={b.score} max={100} size={84} warn={b.score < 75} />
          </div>
          <div className="qx-kv">
            <div><b>{b.served.toLocaleString()}</b><small>{`${w.served}`}</small></div>
            <div><b>{b.wait}<u>min</u></b><small>Avg Wait</small></div>
            <div><b>{b.done}<u>%</u></b><small>Completed</small></div>
            <div><b>{b.noshow}<u>%</u></b><small>{w.noShow.many}</small></div>
          </div>
          {b.problem
            ? <div style={{ marginTop: 13 }}><Note icon={AlertTriangle} tone="bad" title="What Is Going Wrong" body={b.problem} /></div>
            : <div style={{ marginTop: 13 }}><Note icon={CheckCircle2} title="Nothing Needs Your Attention Here"
                body={`${b.name} is inside the ${lower(w.org)} targets: ${b.wait} minutes average wait, ${b.done}% of ${lower(w.visit.many)} completed.`} /></div>}
          <div style={{ marginTop: 13 }}>
            <button type="button" className="qx-btn" onClick={() => onNav('managers')}>{`Open ${w.manager.one} Review`}</button>
          </div>
        </Card>

        <Card title={`Compare ${w.location.many}`} cap="Same measure, side by side"
          tools={<Seg value={view} onChange={setView} options={[['wait', 'Average Wait'], ['served', servedLabel]]} />}>
          <Bars unit={view === 'wait' ? ' min' : ''} invert={view === 'wait'}
            items={[...d.branches]
              .sort((x, y) => (view === 'wait' ? y.wait - x.wait : y.served - x.served))
              .map((x) => ({ name: x.name.replace('Kingston — ', ''), value: view === 'wait' ? x.wait : x.served }))} />
        </Card>
      </div>

      {/* Small multiples close the page out. Five branches make a short table,
          and without this the screen ends a third of the way up the viewport. */}
      <Card span={12} title={`Seven Weeks, ${w.location.one} By ${w.location.one}`}
        cap="Health score over time. Same scale on every card, so the shapes are comparable at a glance.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          {d.branches.map((br) => {
            const up = br.spark[br.spark.length - 1] >= br.spark[0];
            return (
              <button key={br.id} type="button" onClick={() => setSel(br.id)}
                style={{
                  textAlign: 'left', padding: '13px 14px', borderRadius: 14, background: 'var(--c-surface-2)',
                  border: `1px solid ${sel === br.id ? 'var(--c-primary)' : 'var(--c-line)'}`, color: 'var(--c-text)',
                }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 9 }}>
                  <span className="qx-av" style={{ ...avatarStyle(br.name), width: 26, height: 26, borderRadius: 9, fontSize: 9 }}>{br.code}</span>
                  <b style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {br.name.replace('Kingston — ', '')}
                  </b>
                  <span style={{ marginLeft: 'auto' }}><Chip dir={up ? 'good' : 'bad'} arrow={up ? 'up' : 'down'}>{br.score}</Chip></span>
                </div>
                <FullSpark values={br.spark} bad={!up} />
              </button>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/** A filled 7-point area, sized to whatever cell it is dropped into. */
function FullSpark({ values, bad }: { values: number[]; bad?: boolean }) {
  if (!values || values.length < 2) return <div style={{ height: 52 }} />;
  const w = 200, h = 52, min = Math.min(...values) - 3, max = Math.max(...values) + 3, span = max - min || 1;
  const pt = (v: number, i: number) => `${(i / (values.length - 1)) * w},${h - 4 - ((v - min) / span) * (h - 8)}`;
  const line = values.map(pt).join(' ');
  const col = bad ? 'var(--c-bad)' : 'var(--c-primary)';
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" aria-hidden style={{ display: 'block' }}>
      <polygon points={`0,${h} ${line} ${w},${h}`} fill={col} opacity={0.12} />
      <polyline points={line} fill="none" stroke={col} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"
        vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ══════════════════════ 3 · d.managers ══════════════════════ */
/**
 * People, not places. The score is the point of this screen, so the screen has
 * to show what the score is MADE of — an unexplained number out of 100 is the
 * fastest way to lose a manager's trust in the whole system.
 */
type Mgr = {
  id: string; name: string; branch: string; score: number; was: number;
  parts: { wait: number; done: number; noshow: number; staffing: number };
  tenure: string; note: string;
};
const FX_MANAGERS: Mgr[] = [
  { id: 'm5', name: 'Devon Hall', branch: 'Mandeville', score: 87, was: 80, tenure: '4 years', parts: { wait: 92, done: 94, noshow: 90, staffing: 72 }, note: 'Runs every window open through the midday peak. The only soft spot is training cover.' },
  { id: 'm4', name: 'Simone Clarke', branch: 'Montego Bay', score: 84, was: 71, tenure: '2 years', parts: { wait: 88, done: 93, noshow: 88, staffing: 67 }, note: 'Biggest improver in the company after opening a third TRN window on 14 July.' },
  { id: 'm3', name: 'Tanya Reid', branch: 'Portmore', score: 78, was: 74, tenure: '6 years', parts: { wait: 76, done: 89, noshow: 82, staffing: 65 }, note: 'Steady. Wait time is the one measure still short of target.' },
  { id: 'm1', name: 'Andre Blake', branch: 'Kingston — Half Way Tree', score: 62, was: 68, tenure: '3 years', parts: { wait: 48, done: 84, noshow: 79, staffing: 37 }, note: 'Carrying the busiest branch in the country on six of nine windows. Staffing discipline is the failing measure, not effort.' },
  { id: 'm2', name: 'Kemar Lewis', branch: 'Ocho Rios', score: 58, was: 72, tenure: '1 year', parts: { wait: 44, done: 79, noshow: 61, staffing: 52 }, note: 'Counters are averaging 39 minutes a customer against a company usual of 21. Needs a pace review before anything else.' },
];
const MGR_MATRIX_GRID = 'minmax(0,2.2fr) 132px 128px 122px 138px 84px';
const partLabels = (w: SectorTerms): Array<[keyof Mgr['parts'], string]> => [
  ['wait', 'Wait Time Control'], ['done', `Completed ${w.visit.many}`], ['noshow', `${w.noShow.one} Control`], ['staffing', 'Staffing Discipline'],
];

export function ExecManagers() {
  const w = useSectorTerms();
  const d = useExecData();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState('');
  const PART_LABEL = partLabels(w);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    const list = n ? d.managers.filter((m) => `${m.name} ${m.branch}`.toLowerCase().includes(n)) : d.managers;
    return [...list].sort((a, b) => a.score - b.score);
  }, [q, d.managers]);
  const m = d.managers.find((x) => x.id === sel) || d.managers[0];
  const avg = d.managers.length
    ? Math.round(d.managers.reduce((t, x) => t + x.score, 0) / d.managers.length)
    : 0;
  const byScore = [...d.managers].sort((a, b) => b.score - a.score);
  const top = byScore[0];
  const low = byScore[byScore.length - 1];
  const colAvg = PART_LABEL.map(([k, label]) => ({
    k, label, v: d.managers.length ? Math.round(d.managers.reduce((t, x) => t + x.parts[k], 0) / d.managers.length) : 0,
  }));
  const weakest = [...colAvg].sort((a, b) => a.v - b.v)[0];

  /* Manager scoring depends on a model insight the live pipeline does not
     currently write, so this is genuinely empty rather than broken. Saying so
     beats a blank screen, and beats inventing scores for named staff. */
  if (!m) {
    return <EmptyTab title={`${w.manager.one} Scores Are Not Available Yet`}
      body={`${w.manager.one} performance is produced by the prediction models, and that measure is not being generated at the moment. ${w.location.one}-level figures are unaffected — ${w.location.many}, ${w.service.many} and Busy Times all show live data.`} />;
  }

  return (
    <div className="qx-grid">
      <Card span={7} title={<>{w.manager.many}<span className="qx-count">{rows.length}</span></>}
        cap={`Lowest score first. Select a ${lower(w.manager.one)} to see how the score was built.`}
        tools={<InlineSearch value={q} onChange={setQ} placeholder={`Search ${w.manager.one} Or ${w.location.one}…`} />}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {rows.map((r) => (
            <button key={r.id} type="button" onClick={() => setSel(r.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 13, padding: '13px 4px', border: 0,
                borderBottom: '1px solid var(--c-line)', background: r.id === sel ? 'var(--c-primary-soft)' : 'transparent',
                borderRadius: 10, textAlign: 'left', color: 'var(--c-text)',
              }}>
              <Ring value={r.score} max={100} size={68} warn={r.score < 75} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <b style={{ display: 'block', fontSize: 15, fontWeight: 700 }}>{r.name}</b>
                <small style={{ display: 'block', color: 'var(--c-faint)', fontSize: 12.5, marginTop: 2 }}>{r.branch} · {r.tenure}</small>
              </span>
              <Chip dir={r.score >= r.was ? 'good' : 'bad'} arrow={r.score >= r.was ? 'up' : 'down'}>
                {r.score > r.was ? '+' : ''}{r.score - r.was}
              </Chip>
            </button>
          ))}
        </div>
      </Card>

      <div className="qx-stack s5">
        <Card title="How This Score Is Built" cap="Four measures, equally weighted">
          <div className="qx-detail">
            <span className="qx-av" style={avatarStyle(m.name)}>{initials(m.name)}</span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h4>{m.name}</h4>
              <small>{m.branch} · {m.tenure}</small>
            </div>
            <Ring value={m.score} max={100} size={84} warn={m.score < 75} />
          </div>
          <div className="qx-sbreak">
            {PART_LABEL.map(([k, label]) => {
              const v = m.parts[k];
              return (
                <div key={k}>
                  <div className="r"><span>{label}</span><b style={{ color: v < 60 ? 'var(--c-bad)' : undefined }}>{v}</b></div>
                  <div className="qx-bar"><i style={{ width: `${v}%`, background: v < 60 ? 'var(--c-bad)' : 'var(--c-primary)' }} /></div>
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 14 }}>
            <Note icon={m.score >= 75 ? CheckCircle2 : AlertTriangle} tone={m.score >= 75 ? undefined : 'warn'}
              title="Reviewer's Note" body={m.note} />
          </div>
        </Card>

        <Card title={`${w.org} Average`} cap={`Across ${d.managers.length} ${lower(d.managers.length === 1 ? w.manager.one : w.manager.many)}`}>
          <div style={{ display: 'grid', placeItems: 'center', paddingBottom: 10 }}>
            <Ring value={avg} max={100} warn={avg < 60} />
          </div>
          {top && low && top.id !== low.id ? (
            top.score === low.score
              ? <Note icon={TrendingUp} title={`Level At ${top.score}`}
                  body={`Every ${lower(w.manager.one)} scores ${top.score}.`} />
              : <Note icon={TrendingUp} title={`${top.name} Scores Highest`}
                  body={`${top.name} (${top.branch}) is on ${top.score}; ${low.name} (${low.branch}) is lowest on ${low.score}.`} />
          ) : null}
        </Card>
      </div>

      {/* The list gives one score; this gives the four behind it for everyone at
          once, so a company-wide weakness (staffing discipline) is visible as a
          column, not something you have to click five times to notice. */}
      <Card span={12} title={`Every ${w.manager.one}, Every Measure`}
        cap={`Anything under 60 is flagged. A whole column in red is a ${lower(w.org)} problem, not a person problem.`}>
        <Table grid={MGR_MATRIX_GRID}
          columns={[w.manager.one, ...PART_LABEL.map(([, label]) => label), 'Overall']}
          items={[...d.managers].sort((a, b) => a.score - b.score)}
          renderRow={(r) => (
            <Row key={r.id} grid={MGR_MATRIX_GRID} onClick={() => setSel(r.id)}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.name)}>{initials(r.name)}</span>
                <div style={{ minWidth: 0 }}><b>{r.name}</b><small>{r.branch}</small></div>
              </div>
              {PART_LABEL.map(([k]) => (
                <div key={k} className="qx-num" style={{ color: r.parts[k] < 60 ? 'var(--c-bad)' : undefined }}>
                  {r.parts[k]}
                </div>
              ))}
              <div className="qx-end"><Chip dir={r.score >= 75 ? 'good' : 'bad'} arrow="none">{r.score}</Chip></div>
            </Row>
          )} />
        <div className="qx-tfoot" style={{ gridTemplateColumns: MGR_MATRIX_GRID }}>
          <span>{`${w.org} Average`}</span>
          {colAvg.map(({ k, v }) => <b key={k} style={{ color: v < 60 ? 'var(--c-bad)' : undefined }}>{v}</b>)}
          <b style={{ textAlign: 'right' }}>{avg}</b>
        </div>
        {weakest ? (
          <div className="qx-tfootnote" style={{ marginTop: 8 }}>
            {`${weakest.label} is the weakest measure across the ${lower(w.org)}, averaging ${weakest.v}.`}
          </div>
        ) : null}
      </Card>
    </div>
  );
}

/* ══════════════════════ 4 · SERVICES ══════════════════════ */
/**
 * Island-wide by service line. The executive question here is capacity: which
 * service consumes the most counter-hours, and is it staffed in proportion to
 * the demand it actually generates?
 */
type Line = { id: string; code: string; name: string; joined: number; wait: number; svcMin: number; windows: number; share: number };
const FX_LINES: Line[] = [
  { id: 'trn', code: 'TRN', name: 'TRN Registration', joined: 1104, wait: 41, svcMin: 24, windows: 12, share: 39 },
  { id: 'pay', code: 'PAY', name: 'Tax Payments', joined: 812, wait: 19, svcMin: 9, windows: 9, share: 29 },
  { id: 'inc', code: 'INC', name: 'Income Tax Filing', joined: 449, wait: 23, svcMin: 18, windows: 6, share: 16 },
  { id: 'gct', code: 'GCT', name: 'GCT Registration', joined: 281, wait: 15, svcMin: 21, windows: 4, share: 10 },
  { id: 'prp', code: 'PRP', name: 'Property Tax', joined: 201, wait: 12, svcMin: 11, windows: 3, share: 7 },
];
const LINE_GRID = 'minmax(0,2.2fr) 96px 88px 100px 96px 110px';
const FX_SVC_HEAT = [
  [140, 302, 188, 264, 210],
  [96, 214, 141, 198, 163],
  [61, 118, 84, 106, 80],
  [38, 74, 52, 68, 49],
  [27, 51, 38, 47, 38],
];
const FX_SVC_HEAT_COLS = ['Half Way Tree', 'Ocho Rios', 'Portmore', 'Montego Bay', 'Mandeville'];
const heatData = (counts: number[][]) => {
  const flat = counts.flat();
  const max = (flat.length ? Math.max(...flat) : 0) || 1;
  return counts.map((r) => r.map((v) => v / max));
};

export function ExecServices() {
  const d = useExecData();
  const [view, setView] = useState<'demand' | 'time'>('demand');
  const totalJoined = d.lines.reduce((t, l) => t + l.joined, 0);
  const totalWindows = d.lines.reduce((t, l) => t + l.windows, 0);
  const targetWait = Math.round(d.targets.find((t) => t.key === 'wait')?.target || 20);
  const slowest = [...d.lines].sort((a, b) => b.wait - a.wait)[0];
  /* The line furthest short of its share of counters, for the note under the
     chart. It was a fixed paragraph about TRN shown to every organisation. */
  const gap = (l: Line) => l.share - (totalWindows ? Math.round((l.windows / totalWindows) * 100) : 0);
  const mostShort = [...d.lines].sort((a, b) => gap(b) - gap(a))[0];
  const mix = d.channelMix || { app: 0, kiosk: 0, walkIn: 0 };

  if (!d.lines.length) {
    return <EmptyTab title="No Service Data Yet"
      body="Service lines appear here once visits have been recorded against them. Each one will show its share of the queue, its wait, and how long a visit takes at the counter." />;
  }

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Waypoints} label="Service Lines" value={d.lines.length} foot="Offered across all branches" />
      <Stat span={3} icon={Users} label="Tickets This Period" value={totalJoined.toLocaleString()}
        chip={d.servedChangePct != null ? { dir: d.servedChangePct >= 0 ? 'good' : 'bad', text: `${d.servedChangePct > 0 ? '+' : ''}${d.servedChangePct}%` } : undefined}
        foot={d.servedChangePct != null ? 'Against the period before' : 'Across every branch and channel'} />
      <Stat span={3} icon={Clock} tone={slowest.wait > targetWait ? 'bad' : 'good'} label="Slowest Line" value={slowest.code} unit={`${slowest.wait} min wait`}
        chip={slowest.wait > targetWait ? { dir: 'bad', text: `${Math.round((slowest.wait / targetWait) * 10) / 10}× Target` } : { dir: 'good', text: 'On Target' }}
        foot={slowest.name} />
      <Stat span={3} icon={Activity} label="Counters Assigned" value={totalWindows}
        foot={`Company-wide, across ${d.branches.length || 'all'} branches`} />

      <Card span={7} title="Demand Against Capacity"
        cap="A service line is mis-staffed when its share of the queue is far from its share of the counters."
        tools={<Seg value={view} onChange={setView} options={[['demand', 'Share Of Demand'], ['time', 'Counter Minutes']]} />}>
        {view === 'demand' ? (
          <>
          {/* The key: two bars per line were unexplained. */}
          <div className="qx-legend" aria-label="Legend">
            <span><i className="qx-legend-sw a" />Share of everyone queuing</span>
            <span><i className="qx-legend-sw b" />Share of the counters open for it</span>
            <span><i className="qx-legend-sw bad" />Queue share well above counter share: under-staffed</span>
          </div>
          <div className="qx-bars">
            {d.lines.map((l) => {
              const capShare = Math.round((l.windows / totalWindows) * 100);
              const starved = l.share - capShare >= 6;
              return (
                <div className="qx-barrow" key={l.id}>
                  <span className="nm">{l.name}</span>
                  <span className="vl">{l.share}%<u> of queue</u></span>
                  <span className="tr"><i className={starved ? 'bad' : ''} style={{ width: `${l.share}%` }} /></span>
                  <span className="tr" style={{ marginTop: -2 }}><i className="b" style={{ width: `${capShare}%` }} /></span>
                  <span style={{ gridColumn: '1 / -1', fontSize: 11, color: starved ? 'var(--c-bad)' : 'var(--c-faint)', fontWeight: 600 }}>
                    {capShare}% of counters — {starved ? `short by about ${l.share - capShare} points` : 'in proportion'}
                  </span>
                </div>
              );
            })}
          </div>
          </>
        ) : (
          <Bars unit=" hrs" invert
            items={d.lines.map((l) => ({ name: l.name, value: Math.round((l.joined * l.svcMin) / 60) }))} />
        )}
        {mostShort && gap(mostShort) >= 6 ? (
          <Note icon={AlertTriangle} tone="warn" title={`${mostShort.name} Is Short Of Counters`}
            body={`It carries ${mostShort.share}% of the queue on ${totalWindows ? Math.round((mostShort.windows / totalWindows) * 100) : 0}% of the counters, and each visit takes about ${mostShort.svcMin} minutes at the counter. An extra window here buys back more waiting time than one anywhere else.`} />
        ) : (
          <Note icon={CheckCircle2} title="Counters Are In Proportion"
            body="No service line's share of the queue is far ahead of its share of the counters this period." />
        )}
      </Card>

      <div className="qx-stack s5">
        <Card title="How People Join" cap="Where each ticket this period came from">
          <Split note="Every app join is one less person a clerk has to key in at the counter."
            segments={[
              { label: 'Lyne App', value: mix.app, color: 'var(--c-primary)', sub: 'Joined remotely from the phone' },
              { label: 'Branch Kiosk', value: mix.kiosk, color: 'var(--c-second)', sub: 'Joined on the iPad at the door' },
              ...(mix.walkIn ? [{ label: 'At The Counter', value: mix.walkIn, color: 'color-mix(in oklab, var(--c-second) 45%, var(--c-surface-3))', sub: 'Added by staff' }] : []),
            ]} />
        </Card>
        <Card title="Longest Visits" cap="Average minutes at the counter, once called">
          <Bars unit=" min" invert items={[...d.lines].sort((a, b) => b.svcMin - a.svcMin).map((l) => ({ name: l.name, value: l.svcMin }))} />
        </Card>
      </div>

      <Card span={12} title="Every Service, Every Branch" cap="Tickets this period. Read down a column for a branch's mix, across a row for where a service is heaviest.">
        <Heatmap rowLabels={d.lines.map((l) => l.name)} colLabels={d.svcHeatCols}
          data={heatData(d.svcHeat)} display={d.svcHeat} unit="" />
      </Card>

      <Card span={12} title={<>Service Lines<span className="qx-count">{d.lines.length}</span></>}
        cap="Longest wait first">
        <Table grid={LINE_GRID} columns={['Service', 'Tickets', 'Windows', 'Avg Wait', 'At Counter', 'Status']}
          items={[...d.lines].sort((a, b) => b.wait - a.wait)}
          renderRow={(l) => (
            <Row key={l.id} grid={LINE_GRID}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(l.name)}>{l.code}</span>
                <div style={{ minWidth: 0 }}><b>{l.name}</b><small>{l.share}% of all tickets</small></div>
              </div>
              <div className="qx-num">{l.joined.toLocaleString()}</div>
              <div className="qx-num">{l.windows}</div>
              <div className="qx-num">{l.wait}<u> min</u></div>
              <div className="qx-num">{l.svcMin}<u> min</u></div>
              <div><Status kind={l.wait > targetWait ? 'busy' : 'open'}>{l.wait > targetWait ? `${l.wait - targetWait} Over Target` : 'On Target'}</Status></div>
            </Row>
          )} />
      </Card>
    </div>
  );
}

/* ══════════════════════ 5 · BUSY TIMES ══════════════════════ */
const FX_HOURS = ['8am', '9am', '10am', '11am', '12pm', '1pm', '2pm', '3pm', '4pm'];
const FX_BRANCH_HEAT = [
  [18, 42, 71, 88, 84, 52, 76, 44, 21],
  [14, 38, 66, 79, 55, 48, 51, 27, 16],
  [11, 31, 44, 68, 47, 26, 39, 22, 12],
  [7, 19, 34, 41, 38, 21, 24, 15, 8],
  [5, 14, 22, 33, 25, 18, 19, 10, 6],
];
const FX_BRANCH_HEAT_ROWS = ['Half Way Tree', 'Ocho Rios', 'Portmore', 'Montego Bay', 'Mandeville'];
const FX_LINE_HEAT = [
  [21, 48, 74, 92, 71, 44, 63, 36, 17],
  [16, 34, 52, 61, 58, 39, 47, 26, 13],
  [9, 22, 33, 44, 31, 19, 27, 16, 8],
  [6, 14, 21, 27, 20, 12, 17, 10, 5],
  [4, 10, 15, 19, 14, 9, 12, 7, 4],
];

/* THE COLUMNS OF THIS GRID ARE DAYS, NOT HOURS.
   branchHeatmap() in ExecutiveDashboard buckets branch visits by
   `new Date(visit_date).getDay()` and labels the columns Mon..Sun. The field it
   travels in is called `hours`, and this tab read it as hours — so the
   executive's "Busiest Hour" stat proudly reported "Monday".

   The data is right and useful: branch against day of week is the company-level
   question ("Half Way Tree is buried on Mondays"). It was only ever the labels
   that were wrong. The manager and supervisor Busy Times tabs are genuinely
   hourly — they read demandHourly — which is where the naming came from. */
const WEEKDAY: Record<string, string> = {
  Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday',
};
const weekday = (short: string) => WEEKDAY[short] ?? short;

export function ExecBusy() {
  const w = useSectorTerms();
  const d = useExecData();
  const [view, setView] = useState<'branch' | 'service'>('branch');
  const data = view === 'branch' ? d.branchHeat : d.lineHeat;
  const rows = view === 'branch' ? d.branchHeatRows : d.lines.map((l) => l.name);
  const days = d.hours;
  const perDay = days.map((_, i) => data.reduce((t, r) => t + (r[i] ?? 0), 0));
  const open = perDay.filter((v) => v > 0);
  const peakIdx = open.length ? perDay.indexOf(Math.max(...open)) : -1;
  const quietIdx = open.length ? perDay.indexOf(Math.min(...open)) : -1;

  /* Derived, where two of these stats used to be literals in the source:
     "Most Pressured Branch · Half Way Tree · 88 At Peak · Nearly three times
     Mandeville's peak", and "Midday Dip · 1pm · Volume drops about 40%". Both
     were written as fixed strings and shown to every tenant regardless of their
     data — a credit union with four branches was told about Half Way Tree. */
  const busiestRow = (() => {
    if (!data.length || !rows.length) return null;
    const totals = data.map((r) => r.reduce((t, v) => t + (v ?? 0), 0));
    const i = totals.indexOf(Math.max(...totals));
    if (i < 0 || !totals[i]) return null;
    const rest = totals.filter((_, j) => j !== i);
    const runnerUp = rest.length ? Math.max(...rest) : 0;
    return {
      name: rows[i],
      peak: Math.max(...(data[i] || [0])),
      multiple: runnerUp ? totals[i] / runnerUp : null,
    };
  })();

  if (!data.length || !d.hours.length || peakIdx < 0) {
    return <EmptyTab title="No Demand Pattern Yet"
      body="This grid needs a few days of visits before a pattern is worth reading. Once there is enough history it will show which hours carry the pressure and where there is free capacity." />;
  }

  return (
    <div className="qx-grid">
      <Stat span={3} icon={TrendingUp} tone="bad" label="Busiest Day" value={days[peakIdx]}
        chip={{ dir: 'bad', text: 'Peak' }} foot={`${perDay[peakIdx]} people ${lower(w.arrive.now)} on an average ${weekday(days[peakIdx])}, ${lower(w.org)}-wide`} />
      <Stat span={3} icon={Clock} label="Quietest Open Day" value={days[quietIdx]}
        foot="Safest day for breaks, training and back-office work" />
      {busiestRow ? (
        <Stat span={3} icon={Building2} tone="bad"
          label={view === 'branch' ? `Most Pressured ${w.location.one}` : `Most Pressured ${w.service.one}`}
          value={busiestRow.name}
          chip={{ dir: 'bad', text: `${busiestRow.peak} At Peak` }}
          foot={busiestRow.multiple === null
            ? `The only ${lower(view === 'branch' ? w.location.one : w.service.one)} with demand in this period`
            : busiestRow.multiple >= 1.25
              ? `About ${busiestRow.multiple.toFixed(1)}× the next busiest`
              : 'Narrowly ahead of the next busiest'} />
      ) : null}
      <Stat span={3} icon={Activity} label="Days With Demand" value={open.length}
        foot={`Of ${days.length} in the week — the rest are closed or empty`} />

      <Card span={12} title="When The Pressure Lands"
        cap={`${w.visit.many} on an average day of each weekday. Staff the darkest cells; the pale ones are safe for breaks and training.`}
        tools={<Seg value={view} onChange={setView} options={[['branch', `By ${w.location.one}`], ['service', `By ${w.service.one}`]]} />}>
        <Heatmap rowLabels={rows} colLabels={days} data={heatData(data)} display={data} unit=""
          closedCols={perDay.map((v, i) => (v > 0 ? -1 : i)).filter((i) => i >= 0)} />
      </Card>

      <Card span={8} title={`${w.org} Load Through The Week`} cap={`People who ${lower(w.arrive.past)} on an average day, by weekday`}>
        <div className="qx-chartfill">
          <Chart values={perDay} labels={days} label={w.visit.many} unit={lower(w.visit.many)} h={230} />
        </div>
      </Card>

      <div className="qx-stack s4">
        {/* Derived from this grid. It was a fixed sentence about Half Way Tree
            at 11am shown to every organisation, on a grid with no hours in it. */}
        {busiestRow ? (
          <Focus eyebrow="Do This Next"
            title={`Put Spare ${w.staff.many} On ${busiestRow.name} On ${weekday(days[peakIdx])}s`}
            body={`${weekday(days[peakIdx])} is the ${lower(w.org)}'s busiest day and ${busiestRow.name} carries the most of it. ${weekday(days[quietIdx])} is the quietest open day: move training and leave there, and the same people are free when the pressure lands.`}
            stats={[{ label: 'Busiest Day', value: days[peakIdx], dir: 'bad' }, { label: 'Quietest', value: days[quietIdx], dir: 'good' }]} />
        ) : null}
        <Card title="Reading This Grid" cap="What the colours mean in practice">
          <Note icon={AlertTriangle} tone="bad" title={`Darkest Cells Need Every ${w.window.one} Open`}
            body="These are the days people are most likely to give up and leave. Keep leave, training and meetings out of them." />
          <div style={{ height: 10 }} />
          <Note icon={CheckCircle2} title="Pale Cells Are Free Capacity"
            body={`The palest open day is ${weekday(days[quietIdx])}: the right day for training, back-office work and catching up.`} />
        </Card>
      </div>
    </div>
  );
}

/* ══════════════════════ 6 · d.targets ══════════════════════ */
/**
 * Executive-settable, never hardcoded — these are the numbers every other screen
 * in the system judges against, so this screen has to feel like the source of
 * truth it is: current value, the target, and the gap, all on one line.
 */
type TargetRow = { key: string; label: string; unit: string; now: number | null; target: number; goodWhen: 'up' | 'down'; help: string };
const FX_TARGETS: TargetRow[] = [
  { key: 'wait', label: 'Average Wait', unit: 'min', now: 26, target: 20, goodWhen: 'down', help: 'How long someone waits from joining the line to being called.' },
  { key: 'done', label: 'Completed Visits', unit: '%', now: 91, target: 85, goodWhen: 'up', help: 'Share of people who join and are actually served.' },
  { key: 'noshow', label: 'No-Show Rate', unit: '%', now: 7.2, target: 10, goodWhen: 'down', help: 'People who take a ticket and never answer the call.' },
  { key: 'svc', label: 'Time At The Counter', unit: 'min', now: 22, target: 20, goodWhen: 'down', help: 'How long a visit takes once the customer reaches the clerk.' },
];


/** "Last changed 4 July by Debra Samuels." — or nothing if we do not know. */
export function lastChanged(who?: string | null, when?: string | null, org = 'Company') {
  if (!who && !when) return `Set for the whole ${lower(org)}.`;
  const date = when ? new Date(when) : null;
  const day = date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
    : null;
  return `Last changed${day ? ` ${day}` : ''}${who ? ` by ${who}` : ''}.`;
}

type LocationTarget = {
  branch_id: string; is_default: boolean; note: string | null;
  target_wait_minutes: number | null; target_completion_rate: number | null; target_no_show_rate: number | null;
  company?: { target_wait_minutes: number | null; target_completion_rate: number | null; target_no_show_rate: number | null };
};

/** Each location's own targets, where its manager has set any, read from
 *  /targets/branch: the same figures that location's screens measure against. */
function LocationOverrides() {
  const w = useSectorTerms();
  const d = useExecData();
  const results = useQueries({
    queries: d.branches.map((b) => ({
      queryKey: ['branch-targets', b.id],
      queryFn: () => api.get<LocationTarget>(`/targets/branch?branch_id=${b.id}`),
      staleTime: 60_000,
    })),
  });
  const metrics: Array<[keyof Omit<LocationTarget, 'branch_id' | 'is_default' | 'note' | 'company'>, string, string]> = [
    ['target_wait_minutes', 'Average Wait', ' min'],
    ['target_completion_rate', `Completed ${w.visit.many}`, '%'],
    ['target_no_show_rate', w.noShow.rate, '%'],
  ];
  const own = d.branches.flatMap((b, i) => {
    const t = results[i]?.data;
    if (!t || t.is_default) return [];
    return metrics
      .filter(([k]) => t[k] != null && t[k] !== t.company?.[k])
      .map(([k, label, unit]) => ({ key: `${b.id}-${k}`, name: b.name, label, value: `${t[k]}${unit}`, note: t.note }));
  });
  const loading = results.some((r) => r.isLoading);

  return (
    <Card title={`${w.location.one} Overrides`} cap={`A ${lower(w.location.one)} can be held to a different target than the ${lower(w.org)} one. Its ${lower(w.manager.one)} sets it on their own Targets tab.`}>
      {own.length ? (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {own.map((o) => (
            <div className="qx-setrow" key={o.key}>
              <div><b>{o.name}</b><small>{o.note ? `${o.label} · ${o.note}` : o.label}</small></div>
              <span className="qx-tag">{o.value}</span>
            </div>
          ))}
        </div>
      ) : loading ? null : (
        <Note icon={CheckCircle2} title={`Every ${w.location.one} Works To The ${w.org} Targets`}
          body={`No ${lower(w.location.one)} has set its own target, so the figures on the left apply everywhere.`} />
      )}
    </Card>
  );
}

export function ExecTargets() {
  const w = useSectorTerms();
  const d = useExecData();
  const [vals, setVals] = useState<Record<string, number>>(
    () => Object.fromEntries(d.targets.map((t) => [t.key, t.target]))
  );
  const [reason, setReason] = useState('');
  const [dirty, setDirty] = useState(false);
  const set = (k: string, v: number) => { setVals((p) => ({ ...p, [k]: v })); setDirty(true); };

  const judged = d.targets.filter((t) => t.now !== null).length;
  const met = d.targets.filter((t) => targetState(t, vals[t.key]) === 'met').length;

  if (!d.targets.length) {
    return <EmptyTab title="No Targets Set Yet"
      body={`Targets are the numbers every ${lower(w.location.one)}, ${lower(w.manager.one)} and report is judged against. Once your organisation has visit data they can be set here, and everything else in the system measures against them.`} />;
  }

  return (
    <div className="qx-grid">
      <Card span={7} title={`${w.org} Targets`} cap={`You set these. Every ${lower(w.location.one)}, ${lower(w.manager.one)} and report in the system is judged against them.`}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {d.targets.map((t) => {
            const state = targetState(t, vals[t.key]);
            return (
              <div className="qx-setrow" key={t.key}>
                <div>
                  <b>{t.label}</b>
                  <small>{t.help}</small>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 7 }}>
                    <span style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }}>
                      Currently <b style={{ color: 'var(--c-text)' }}>{t.now === null ? '—' : `${t.now}${t.unit === '%' ? '%' : ` ${t.unit}`}`}</b>
                    </span>
                    <Chip dir={state === 'met' ? 'good' : state === 'missed' ? 'bad' : 'flat'}>{targetWords(t, vals[t.key], t.unit, 'Over')}</Chip>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button type="button" className="qx-btn ghost" aria-label={`Lower ${t.label} target`}
                    onClick={() => set(t.key, +(vals[t.key] - (t.unit === '%' ? 1 : 1)).toFixed(1))}>−</button>
                  <span style={{ minWidth: 74, textAlign: 'center', fontSize: 19, fontWeight: 700, letterSpacing: '-.03em' }}>
                    {vals[t.key]}<u style={{ textDecoration: 'none', fontSize: 11, color: 'var(--c-faint)', marginLeft: 2 }}>{t.unit}</u>
                  </span>
                  <button type="button" className="qx-btn ghost" aria-label={`Raise ${t.label} target`}
                    onClick={() => set(t.key, +(vals[t.key] + (t.unit === '%' ? 1 : 1)).toFixed(1))}>+</button>
                </div>
              </div>
            );
          })}
        </div>
        {dirty ? (
          <div className="qx-fieldrow" style={{ marginTop: 16 }}>
            <label>
              <span>Reason For The Change<small>Required · kept in the change history</small></span>
              <input value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)}
                placeholder={`e.g. Readiness lists are live, so fewer ${lower(w.visit.many)} should end incomplete`} />
            </label>
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16 }}>
          <button type="button" className="qx-btn"
            disabled={!dirty || !reason.trim() || d.targetsSaveState === 'saving' || !d.onSaveTargets}
            title={dirty && !reason.trim() ? 'Say why the target is changing first' : undefined}
            onClick={async () => { await d.onSaveTargets?.(vals, reason.trim()); setDirty(false); setReason(''); }}>
            <Check size={14} />{d.targetsSaveState === 'saving' ? 'Saving…' : 'Save Targets'}
          </button>
          <button type="button" className="qx-btn ghost" onClick={() => {
            setVals(Object.fromEntries(d.targets.map((t) => [t.key, t.target]))); setDirty(false);
          }}>Reset</button>
          <span style={{ fontSize: 11.5, color: d.targetsSaveState === 'error' ? 'var(--c-bad)' : 'var(--c-faint)', fontWeight: 600 }}>
            {d.targetsSaveState === 'error'
              ? (d.targetsSaveError || 'Could not save. Nothing was changed.')
              : dirty ? 'Unsaved changes — nothing is applied until you save.'
              : d.targetsSaveState === 'saved' ? `Saved. Every ${lower(w.location.one)} is measured against this from now on.`
              : lastChanged(d.targetsSetBy, d.targetsSetAt, w.org)}
          </span>
        </div>
      </Card>

      <div className="qx-stack s5">
        <Card title={`Where The ${w.org} Stands`} cap="Against the targets as they are set right now">
          <div style={{ display: 'grid', placeItems: 'center', paddingBottom: 10 }}>
            {judged ? <Ring value={met} max={judged} warn={met < judged} label={`Of ${judged} Met`} />
              : <div className="qx-empty">Judged after the first visits.</div>}
          </div>
          <div className="qx-sbreak">
            {d.targets.map((t) => {
              const state = targetState(t, vals[t.key]);
              return (
                <div key={t.key}>
                  <div className="r"><span>{t.label}</span><b style={{ color: stateColour[state] }}>{t.now === null ? '—' : `${t.now}${t.unit === '%' ? '%' : ''}`}</b></div>
                  <div className="qx-bar"><i style={{ width: `${targetFill(t, vals[t.key])}%`, background: state === 'missed' ? 'var(--c-bad)' : 'var(--c-primary)' }} /></div>
                </div>
              );
            })}
          </div>
        </Card>
        <LocationOverrides />
      </div>

      {/* A client will be asked "who changed that, from what, and why".
          Targets drive every score, so the record sits beside the controls. */}
      <TargetHistory />
    </div>
  );
}

/* ══════════════════════ 7 · REPORTS ══════════════════════ */
/**
 * This output leaves the building — it goes to a permanent secretary, a board,
 * or a minister, and someone will walk a team through it. So it is a real
 * document: cover, contents, an executive summary, a page per branch, analysis,
 * recommendations, methodology and appendix — twenty-odd pages, not a one-pager.
 *
 * The preview shows the ACTUAL WORDS, page by page, at document zoom. A stack
 * of grey placeholder bars tells you nothing about what you are about to send
 * out under your own name.
 */
/** "Service Line", or just "Courtroom" where each line is its own room. */
const lineWord = (w: SectorTerms) => (deskIsLine(w) ? w.service.one : `${w.service.one} Line`);

const reportTypes = (w: SectorTerms): Array<[string, string, string]> => [
  ['performance', 'Performance Summary', `Every measure against target, by ${lower(w.location.one)}, with written commentary`],
  ['quarter', 'Quarterly Review', `The full board pack — trends, ${lower(w.location.many)}, ${lower(w.service.many)}, staffing and recommendations`],
  ['branch', `${w.location.one} Comparison`, `${w.location.many} ranked side by side on every measure`],
  ['service', `${lineWord(w)} Review`, `Demand, capacity and ${lower(w.counter.one)} time by ${lower(w.service.one)}`],
];

type Section = { key: string; title: string; blurb: string; pages: number; locked?: boolean };
const reportSections = (w: SectorTerms): Section[] => [
  { key: 'cover', title: 'Cover And Contents', blurb: 'Title page, period, who prepared it, and the table of contents', pages: 2, locked: true },
  { key: 'summary', title: 'Executive Summary', blurb: 'The findings in plain English, for someone who reads only this', pages: 2, locked: true },
  { key: 'targets', title: 'Performance Against Targets', blurb: `Each ${lower(w.org)} target, where the ${lower(w.org)} landed, and the gap`, pages: 2 },
  { key: 'branches', title: `${w.location.one} By ${w.location.one}`, blurb: `A full page for every ${lower(w.location.one)} included, plus a ranking page`, pages: 1 },
  { key: 'services', title: `${lineWord(w)} Analysis`, blurb: `Demand against capacity, ${lower(w.counter.one)} minutes, where lines are mis-staffed`, pages: 2 },
  { key: 'busy', title: 'Demand Patterns', blurb: `When the pressure lands, by hour, weekday and ${lower(w.location.one)}`, pages: 2 },
  { key: 'managers', title: `${w.manager.one} Performance`, blurb: 'Scores with the four measures behind them, and movement', pages: 2 },
  { key: 'channels', title: `How People ${w.arrive.now}`, blurb: `App against kiosk adoption and what it saves at the ${lower(w.counter.one)}`, pages: 1 },
  { key: 'anomalies', title: 'Incidents And Anomalies', blurb: 'Anything the system flagged as outside its normal range', pages: 1 },
  { key: 'actions', title: 'Recommendations', blurb: 'What to do next, ranked by the waiting time it buys back', pages: 2 },
  { key: 'method', title: 'Methodology And Data Notes', blurb: 'How every figure was counted, and what is excluded', pages: 1 },
  { key: 'appendix', title: 'Appendix — Full Data Tables', blurb: 'The underlying daily figures, for anyone checking the working', pages: 2 },
];

type Page = { kind: string; section: string; title: string; branch?: Branch };

/** "Fourth Quarter 2026": the quarter a date falls in. */
const quarterLabel = (d: Date) => `${['First', 'Second', 'Third', 'Fourth'][Math.floor(d.getMonth() / 3)]} Quarter ${d.getFullYear()}`;

const FX_RECENT = [
  { name: 'Quarterly Review — Q2 2026', when: '1 Jul 2026', by: 'Debra Samuels', size: '4.1 MB', pages: 24 },
  { name: 'Performance Summary — June 2026', when: '1 Jul 2026', by: 'Debra Samuels', size: '1.9 MB', pages: 14 },
  { name: 'Branch Comparison — May 2026', when: '3 Jun 2026', by: 'Andre Blake', size: '1.2 MB', pages: 11 },
];
const RECENT_GRID = 'minmax(0,2.6fr) 104px 112px minmax(0,1.1fr) 80px 88px';

export function ExecReports() {
  const w = useSectorTerms();
  const d = useExecData();
  const [type, setType] = useState('quarter');
  const [period, setPeriod] = useState('q');
  const [branches, setBranches] = useState<string[]>(['all']);
  const REPORT_TYPES = reportTypes(w);
  const SECTIONS = reportSections(w);
  const [on, setOn] = useState<string[]>(() => SECTIONS.map((s) => s.key));

  const toggle = (id: string) => setBranches((p) => {
    if (id === 'all') return ['all'];
    const next = p.filter((x) => x !== 'all');
    const after = next.includes(id) ? next.filter((x) => x !== id) : [...next, id];
    return after.length ? after : ['all'];
  });
  const toggleSection = (k: string) => setOn((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));

  const included = branches.includes('all') ? d.branches : d.branches.filter((b) => branches.includes(b.id));
  const typeLabel = REPORT_TYPES.find((t) => t[0] === type)?.[1] || '';
  const periodLabel = ({ '30': 'Last 30 Days', '90': 'Last 90 Days', q: quarterLabel(new Date()), y: 'Year To Date' } as Record<string, string>)[period] || '';

  /* Flatten the chosen sections into actual pages. */
  const pages = useMemo<Page[]>(() => {
    const out: Page[] = [];
    const has = (k: string) => on.includes(k);
    out.push({ kind: 'cover', section: 'cover', title: 'Cover' });
    out.push({ kind: 'contents', section: 'cover', title: 'Contents' });
    if (has('summary')) {
      out.push({ kind: 'summary', section: 'summary', title: 'Executive Summary' });
      out.push({ kind: 'summary2', section: 'summary', title: 'Executive Summary' });
    }
    if (has('targets')) {
      out.push({ kind: 'targets', section: 'targets', title: 'Performance Against Targets' });
      out.push({ kind: 'targets2', section: 'targets', title: 'Performance Against Targets' });
    }
    if (has('branches')) {
      out.push({ kind: 'branchrank', section: 'branches', title: `${w.location.one} By ${w.location.one}` });
      included.forEach((b) => out.push({ kind: 'branch', section: 'branches', title: b.name, branch: b }));
    }
    if (has('services')) {
      out.push({ kind: 'services', section: 'services', title: `${lineWord(w)} Analysis` });
      out.push({ kind: 'services2', section: 'services', title: `${lineWord(w)} Analysis` });
    }
    if (has('busy')) {
      out.push({ kind: 'busy', section: 'busy', title: 'Demand Patterns' });
      out.push({ kind: 'busy2', section: 'busy', title: 'Demand Patterns' });
    }
    if (has('managers')) {
      out.push({ kind: 'managers', section: 'managers', title: `${w.manager.one} Performance` });
      out.push({ kind: 'managers2', section: 'managers', title: `${w.manager.one} Performance` });
    }
    if (has('channels')) out.push({ kind: 'channels', section: 'channels', title: `How People ${w.arrive.now}` });
    if (has('anomalies')) out.push({ kind: 'anomalies', section: 'anomalies', title: 'Incidents And Anomalies' });
    if (has('actions')) {
      out.push({ kind: 'actions', section: 'actions', title: 'Recommendations' });
      out.push({ kind: 'actions2', section: 'actions', title: 'Recommendations' });
    }
    if (has('method')) out.push({ kind: 'method', section: 'method', title: 'Methodology And Data Notes' });
    if (has('appendix')) {
      out.push({ kind: 'appendix', section: 'appendix', title: 'Appendix — Full Data Tables' });
      out.push({ kind: 'appendix2', section: 'appendix', title: 'Appendix — Full Data Tables' });
    }
    return out;
  }, [on, included, w]);

  const html = useMemo(() => buildCompanyReport(d, {
    typeLabel, periodLabel, sections: on,
    branchIds: branches.includes('all') ? 'all' : branches,
  }), [d, typeLabel, periodLabel, on, branches]);
  const filename = `${typeLabel} - ${d.org} - ${d.generatedOn}`;

  return (
    <div className="qx-grid">
      <Card span={5} title="Build A Report" cap="Choose what it covers. The document beside this rebuilds as you go.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div>
            <div className="qx-navlabel" style={{ marginBottom: 9, padding: 0 }}>Report Type</div>
            <div style={{ display: 'grid', gap: 8 }}>
              {REPORT_TYPES.map(([id, label, blurb]) => (
                <button key={id} type="button" onClick={() => setType(id)}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: 11, textAlign: 'left', padding: '11px 12px',
                    borderRadius: 13, border: `1px solid ${type === id ? 'var(--c-primary)' : 'var(--c-line-2)'}`,
                    background: type === id ? 'var(--c-primary-soft)' : 'var(--c-surface)', color: 'var(--c-text)',
                  }}>
                  <span style={{
                    width: 17, height: 17, borderRadius: '50%', flex: 'none', marginTop: 1, display: 'grid', placeItems: 'center',
                    border: `2px solid ${type === id ? 'var(--c-primary)' : 'var(--c-line-2)'}`,
                  }}>{type === id ? <i style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--c-primary)' }} /> : null}</span>
                  <span style={{ minWidth: 0 }}>
                    <b style={{ display: 'block', fontSize: 12.5, fontWeight: 700 }}>{label}</b>
                    <small style={{ display: 'block', color: 'var(--c-dim)', fontSize: 11.5, marginTop: 2 }}>{blurb}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="qx-navlabel" style={{ marginBottom: 9, padding: 0 }}>Period</div>
            <Seg value={period} onChange={setPeriod}
              options={[['30', 'Last 30 Days'], ['90', 'Last 90 Days'], ['q', 'This Quarter'], ['y', 'Year To Date']]} />
          </div>

          <div>
            <div className="qx-navlabel" style={{ marginBottom: 9, padding: 0 }}>{`${w.location.many} Included`}</div>
            <div className="qx-checks">
              {[['all', `All ${w.location.many}`] as [string, string],
                ...d.branches.map((b) => [b.id, b.name.replace('Kingston — ', '')] as [string, string])].map(([id, label]) => (
                <button key={id} type="button" className="qx-check" aria-pressed={branches.includes(id)} onClick={() => toggle(id)}>
                  {branches.includes(id) ? <Check size={13} /> : null}{label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="qx-navlabel" style={{ marginBottom: 4, padding: 0 }}>Sections Included</div>
            <div>
              {SECTIONS.map((s) => {
                const isOn = on.includes(s.key);
                const n = s.key === 'branches' ? 1 + included.length : s.pages;
                return (
                  <div className="qx-secrow" key={s.key}>
                    <button type="button" className="qx-secbox" aria-pressed={isOn} aria-label={s.title}
                      disabled={s.locked} onClick={() => !s.locked && toggleSection(s.key)}>
                      {isOn ? <Check size={12} /> : null}
                    </button>
                    <div><b>{s.title}</b><small>{s.blurb}</small></div>
                    <span className="qx-secpages">{isOn ? `${n} ${n === 1 ? 'page' : 'pages'}` : '—'}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <ReportDownloadButtons html={html} filename={filename}
            trailing={<span style={{ fontSize: 11.5, color: 'var(--c-faint)', fontWeight: 700, marginLeft: 'auto' }}>
              about {pages.length} pages
            </span>} />
        </div>
      </Card>

      <Card span={7} title="Preview" cap="The whole document, exactly as it downloads">
        <ReportPreview html={html} title={`${w.org} report preview`} />
      </Card>

      <Card span={12} title={<>Recently Generated<span className="qx-count">{d.recent.length}</span></>}
        cap="Kept for ninety days, then removed automatically">
        <Table grid={RECENT_GRID} columns={['Report', 'Length', 'Generated', 'By', 'Size', '']}
          items={d.recent}
          renderRow={(r) => (
            <Row key={r.name} grid={RECENT_GRID}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.name)}><FileText size={14} /></span>
                <div style={{ minWidth: 0 }}><b>{r.name}</b><small>Word document</small></div>
              </div>
              <div className="qx-num">{r.pages}<u> pages</u></div>
              <div style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }}>{r.when}</div>
              <div style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }}>{r.by}</div>
              <div className="qx-num">{r.size}</div>
              <div className="qx-end"><IconBtn label={`Download ${r.name}`}><Download size={15} /></IconBtn></div>
            </Row>
          )} />
      </Card>
    </div>
  );
}

/* ══════════════════════ 8 · SETTINGS ══════════════════════ */
export function ExecSettings() {
  const w = useSectorTerms();
  const d = useExecData();

  /* Everything on this screen is real or it is not here. It used to carry a
     hardcoded "5 Branches, 34 Line Staff", a "Government Enterprise" plan
     "invoiced to the Ministry of Finance", notification switches that saved
     nothing (addressed to a sample agency's email), retention dropdowns that
     changed nothing and a "Request Export" button with no handler. Every
     organisation's executive saw that, whoever they were. When notification
     preferences and billing have endpoints, they come back as working
     controls, as how long records are kept did (KeepingRecordsPanel). */
  const { admin } = useAdminAuth();
  const businessId = admin?.staffRecord.business_id;
  const all = usePlaces(businessId).data;
  const places = (all ?? d.branches).map((b) => ({ id: b.id, name: b.name }));
  /* Counted from what is set up, not from visits: a new organisation has had none. */
  const court = deskIsLine(w);
  const [managers, lines] = useQueries({ queries: [
    { queryKey: ['people', businessId], enabled: Boolean(businessId), queryFn: () => api.get<Array<{ role_name: string; is_active: number }>>(`/staff?business_id=${businessId}&include_inactive=1`) },
    { queryKey: ['settings-lines', businessId, court], enabled: Boolean(businessId), queryFn: () => api.get<unknown[]>(court ? `/analytics/counters?business_id=${businessId}` : `/services?business_id=${businessId}`) },
  ] });
  const general = (
    <>
      {/* Read-only until there is an endpoint to save them. */}
      <Card span={7} title="Organisation Details" cap="Printed on every report. To change them, contact Lyne support.">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {[
            ['Organisation Name', d.org || '—'],
            ['Reports Prepared By', d.preparedBy || '—'],
          ].map(([label, value]) => (
            <div className="qx-setrow" key={label}>
              <div><b>{label}</b></div>
              <input type="text" value={value} readOnly aria-label={label} />
            </div>
          ))}
        </div>
      </Card>

      <Card span={5} title="At A Glance" cap="What this organisation is made of">
        <div className="qx-kv">
          <div><b>{places.length}</b><small>{`${places.length === 1 ? w.location.one : w.location.many}`}</small></div>
          <div><b>{managers.data?.filter((p) => p.role_name === 'manager' && p.is_active).length ?? '–'}</b><small>{w.manager.many}</small></div>
          <div><b>{lines.data?.length ?? '–'}</b><small>{linesHeading(w)}</small></div>
        </div>
        <div style={{ marginTop: 13 }}>
          <Note icon={Building2} title={`Adding A ${w.location.one}`}
            body={`Add it under ${w.location.many}, give it its ${lower(w.service.many)} under ${linesHeading(w)}, then ask for its ${lower(w.roles.manager)}'s account under People.`} />
        </div>
      </Card>
    </>
  );

  return (
    <SettingsMenu
      scope={{ name: d.org || 'Your Organisation', sub: `${places.length} ${places.length === 1 ? w.location.one : w.location.many}` }}
      sections={[
        { key: 'general', group: 'The Organisation', label: 'General', icon: Building2, find: 'name report prepared by', body: general },
        ...(businessId && all ? [
          { key: 'places', group: 'The Organisation', label: w.location.many, icon: MapPin, find: 'location branch court add new address opening hours days', body: <LocationsPanel span={12} businessId={businessId} /> },
          { key: 'lines', group: 'The Organisation', label: linesHeading(w), icon: LayoutList, find: 'line desk window counter courtroom service add rename close', body: <LinesPanel span={12} branches={places} /> },
          { key: 'people', group: 'The Organisation', label: 'People', icon: UserPlus, find: 'staff add invite account remove switch off role move manager clerk supervisor', body: <PeoplePanel span={12} branches={places} /> },
        ] : []),
        { key: 'closures', group: 'The Organisation', label: 'Closures And Outages', icon: CalendarOff, find: 'holiday close outage day off', body: <ClosuresPanel span={12} branches={places} /> },
        { key: 'screens', group: 'The Organisation', label: 'Lobby Screens', icon: MonitorPlay, find: 'tv now serving signage display kiosk', body: <LobbyScreensPanel span={12} branches={places} /> },
        { key: 'stations', group: 'The Organisation', label: 'Kiosks And Screens', icon: MonitorSmartphone, find: 'kiosk tv pair code lyne station device computer unpair', body: <StationsPanel span={12} branches={places} /> },
        { key: 'public', group: 'The Organisation', label: 'What The Public Sees', icon: Eye, find: 'public insights best times app', body: <PublicInsightsPanel span={12} /> },
        { key: 'twofactor', group: 'Security And Records', label: 'Two-Factor Sign-In', icon: ShieldCheck, find: '2fa authenticator code password', body: <OrgTwoFactorPanel span={12} /> },
        { key: 'microsoft', group: 'Security And Records', label: 'Microsoft Account', icon: KeyRound, find: 'sign in single sign-on sso outlook', body: <MicrosoftAccountPanel span={12} /> },
        { key: 'data', group: 'Security And Records', label: 'Your Data', icon: FileSpreadsheet, find: 'export download spreadsheet csv records', body: <DataExportPanel span={12} /> },
        { key: 'records', group: 'Security And Records', label: 'Keeping Records', icon: Archive, find: 'retention how long kept erase delete pause legal hold complaint investigation audit auditor years', body: <KeepingRecordsPanel span={12} places={places} /> },
        { key: 'activity', group: 'Security And Records', label: 'Activity Log', icon: ScrollText, find: 'audit log changes history who', body: <AuditLogPanel span={12} /> },
      ]}
    />
  );
}

/* ══════════════════════ 9 · HELP & SUPPORT ══════════════════════ */
const FX_FAQ: Array<{ q: string; a: string }> = [
  { q: 'Where Do These Numbers Come From?', a: 'Every figure on your dashboard is counted from real tickets — someone joined a line, was called, and was either served or did not answer. Nothing is estimated except the items explicitly labelled as a forecast, which come from the prediction models and are refreshed every two hours.' },
  { q: 'What Is The Health Score Out Of 100?', a: 'Four measures, equally weighted: wait time control, completed visits, no-show control, and staffing discipline. Open any manager under the Managers tab to see the four component scores that produced their number.' },
  { q: 'Why Does A Branch Show Fewer People Than I Counted?', a: 'The system only knows about people who joined a line — through the Lyne app or a branch kiosk. Someone who walked up to a counter without taking a ticket was never in the queue, so they are not in the count.' },
  { q: 'Can I Change The Targets?', a: 'Yes. Targets are yours to set under the Targets tab, and every branch, manager score and report in the system is judged against whatever you set there. You can also hold an individual branch to a stricter or looser number using a branch override.' },
  { q: 'How Do I Add A New Branch?', a: 'Open Settings, then Branches. Add its services beside it, then ask for its manager under People.' },
  { q: 'Who Can See This Dashboard?', a: 'Only executive accounts see island-wide figures. A branch manager sees their own branch, a supervisor sees their section, and line staff see only their own window and queue.' },
];

export function ExecSupport() {
  const w = useSectorTerms();
  const d = useExecData();
  const [ask, setAsk] = useState(false);
  // `d.faq[0].q` threw outright when the list was empty, which is the same
  // black-screen class of bug as the Managers tab.
  const [open, setOpen] = useState<string | null>(d.faq[0]?.q ?? null);
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? d.faq.filter((f) => `${f.q} ${f.a}`.toLowerCase().includes(n)) : d.faq;
  }, [q]);

  return (
    <div className="qx-grid">
      <Card span={8} title={<>Common Questions<span className="qx-count">{shown.length}</span></>}
        cap="The things executives ask most"
        tools={<InlineSearch value={q} onChange={setQ} placeholder="Search Help…" />}>
        {shown.length === 0 ? <div className="qx-empty">Nothing matches “{q}”. Try the contact options beside this.</div> : null}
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
        <Card title="Still Stuck?" cap="We answer within one business day">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            {/* "Start A Conversation" never said with whom, and did nothing.
                An executive is the top of their own organisation — there is
                nobody above them inside it — so the only honest answer is
                Lyne support, which is us. It opens the answer panel below
                rather than a messaging box to a person who does not exist. */}
            <button type="button" className="qx-btn" onClick={() => setAsk(true)}>
              <MessageSquare size={14} />Ask Lyne Support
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
              body="Monday to Friday, 8am – 5pm Jamaica time. Over-capacity alerts are monitored outside those hours." />
          </div>
        </Card>
        <Card title="System Status" cap="Live">
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {[
              ['Dashboard', 'open'], ['Lyne Mobile App', 'open'], [`${w.location.one} Kiosks`, 'open'], ['Prediction Models', 'open'],
            ].map(([name, state]) => (
              <div className="qx-setrow" key={name}>
                <div><b>{name}</b></div>
                <Status kind={state as 'open'}>Operational</Status>
              </div>
            ))}
          </div>
        </Card>
      </div>
      {ask ? (
        <SupportAsk faq={d.faq} supportEmail="customersupport@uselyne.com" onClose={() => setAsk(false)} />
      ) : null}
    </div>
  );
}

/* ══════════════════════ data ══════════════════════ */
/**
 * The tabs read every figure from this context. The DEFAULT is the fixture set
 * the designs were built against, so the DEV preview renders with no provider
 * and the real app wraps the same components in a provider carrying live data.
 *
 * The point is that there is exactly ONE copy of the tab markup. A second,
 * "live" copy is how the period pills, date chip and branch filter went missing
 * from the Executive overview the first time it was ported.
 */
export type ExecTabData = {
  /** Where average wait is heading against target, measured from the window's
      own daily rows. Replaces a Focus card whose every figure was a literal. */
  projection?: { gap: number; rate: number; horizon: string | null; enough: boolean };

  metrics: typeof FX_METRICS;
  days: string[]; rangeA: string; rangeB: string;
  movers: typeof FX_MOVERS;
  dow: { labels: string[]; values: number[] };
  trajectory: typeof FX_TRAJECTORY;
  branches: Branch[];
  managers: Mgr[];
  lines: Line[];
  svcHeat: number[][]; svcHeatCols: string[];
  hours: string[];
  branchHeat: number[][]; branchHeatRows: string[]; lineHeat: number[][];
  targets: TargetRow[];
  recent: typeof FX_RECENT;
  faq: Array<{ q: string; a: string }>;
  /** printed on the report cover and in Settings */
  org: string; preparedBy: string; generatedOn: string;
  /** how people joined this period */
  channelMix?: { app: number; kiosk: number; walkIn: number };
  /** this period's served against the one before, in percent */
  servedChangePct?: number | null;

  /* Saving used to be `setDirty(false)` — the button cleared its own dirty flag
     and wrote nothing at all. These make it real. */
  onSaveTargets?: (values: Record<string, number>, reason: string) => Promise<void> | void;
  targetsSaveState?: 'idle' | 'saving' | 'saved' | 'error';
  targetsSaveError?: string | null;
  /** Who last changed them and when. Was hardcoded to a name and a date. */
  targetsSetBy?: string | null;
  targetsSetAt?: string | null;
};

export const EXEC_FIXTURES: ExecTabData = {
  metrics: FX_METRICS, days: FX_DAYS, rangeA: FX_RANGE_A, rangeB: FX_RANGE_B,
  movers: FX_MOVERS, dow: FX_DOW, trajectory: FX_TRAJECTORY,
  branches: FX_BRANCHES, managers: FX_MANAGERS, lines: FX_LINES,
  svcHeat: FX_SVC_HEAT, svcHeatCols: FX_SVC_HEAT_COLS,
  hours: FX_HOURS, branchHeat: FX_BRANCH_HEAT, branchHeatRows: FX_BRANCH_HEAT_ROWS,
  lineHeat: FX_LINE_HEAT, targets: FX_TARGETS, recent: FX_RECENT, faq: FX_FAQ,
  org: 'Tax Administration Jamaica', preparedBy: 'Debra Samuels',
  generatedOn: '27 July 2026',
};

/**
 * A brand-new business, or a measure the models are not producing. Kept beside
 * the fixtures so the empty states are something we can actually LOOK at in the
 * preview — the Electron app black-screened on exactly this shape because the
 * only data anyone ever rendered was the full fixture set.
 */
export const EXEC_EMPTY: ExecTabData = {
  metrics: {
    served: { label: 'Customers Served', unit: 'served', goodWhen: 'up', now: '0', was: '—', a: [], b: [], blurb: 'No visits recorded yet.' },
    wait: { label: 'Average Wait', unit: 'min', goodWhen: 'down', now: '—', was: '—', a: [], b: [], blurb: 'No visits recorded yet.' },
    done: { label: 'Completed Visits', unit: '%', goodWhen: 'up', now: '—', was: '—', a: [], b: [], blurb: 'No visits recorded yet.' },
    noshow: { label: 'No-Shows', unit: '%', goodWhen: 'down', now: '—', was: '—', a: [], b: [], blurb: 'No visits recorded yet.' },
  },
  days: [], rangeA: '—', rangeB: '—',
  movers: [], dow: { labels: [], values: [] }, trajectory: [],
  branches: [], managers: [], lines: [],
  svcHeat: [], svcHeatCols: [], hours: [], branchHeat: [], branchHeatRows: [], lineHeat: [],
  targets: [], recent: [], faq: [],
  org: 'Your Organisation', preparedBy: '—', generatedOn: '—',
};

const ExecDataCtx = createContext<ExecTabData>(EXEC_FIXTURES);
export const ExecDataProvider = ExecDataCtx.Provider;
function useExecData() { return useContext(ExecDataCtx); }

/* ══════════════════════ resolver ══════════════════════ */
export function execTab(tab: string, onNav: (k: string) => void) {
  switch (tab) {
    case 'trends': return <ExecTrends onNav={onNav} />;
    case 'branches': return <ExecBranches onNav={onNav} />;
    case 'managers': return <ExecManagers />;
    case 'services': return <ExecServices />;
    case 'busy': return <ExecBusy />;
    case 'targets': return <ExecTargets />;
    case 'reports': return <ExecReports />;
    case 'settings': return <ExecSettings />;
    case 'support': return <ExecSupport />;
    default: return null;
  }
}

/* Titles for the page head, so each tab reads as its own screen. */
export const EXEC_TAB_HEAD: Record<string, { title: string; sub: string }> = {
  trends: { title: 'Trends', sub: 'Where the company is heading, and what actually moved it' },
  branches: { title: 'Branches', sub: 'Every branch, worst first, and what is wrong with it' },
  managers: { title: 'Managers', sub: 'Who is running their branch well, and how that score is built' },
  services: { title: 'Services', sub: 'Which service lines consume the day' },
  busy: { title: 'Busy Times', sub: 'When the pressure lands, and where there is free capacity' },
  targets: { title: 'Targets', sub: 'The numbers every branch and manager is judged against' },
  reports: { title: 'Reports', sub: 'Formal documents you can hand to a minister' },
  settings: { title: 'Settings', sub: 'The record of what this company is' },
  support: { title: 'Help & Support', sub: 'Answers, and a person when you need one' },
};
