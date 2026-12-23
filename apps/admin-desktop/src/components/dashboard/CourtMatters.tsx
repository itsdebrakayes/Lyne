/**
 * CourtMatters — a court's Matters, and the clerk's History.
 *
 * History is the whole period on one page: four figures, a courtroom list
 * that filters (All, then each courtroom), outcome chips with counts, Clerk,
 * Hearing and Date dropdowns, and one table with a header per day, select-all
 * and a selection bar. Supervisors, Court Administrators and the Division also
 * keep watch lists: named lists of matters that keep coming back, each with
 * the person who watches it (routes/watchLists.js, utils/watchAlerts.js).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowLeft, CalendarCheck, Check, CheckCircle2, ChevronDown, ChevronRight, Clock, Download, Eye, Gavel,
  Link2, Lock, Plus, Search, Trash2, X,
} from 'lucide-react';
import api from '@/lib/apiClient';
import { downloadCsv } from '@/lib/csv';
import { titleCase } from '@/dashboard/insights';
import { InlineSearch, Note, Select, Selection, Stat, Status, avatarStyle, initials } from '@/design/ui';
import { HISTORY_ROWS, dayHead, dayName, errorText, mins, timeOf, todayISO } from './courtFormat';
import './matters.css';

export type HistoryRow = {
  id: string; date: string; room: string; service_id: string | null; judge: string | null; clerk: string | null;
  reference: string | null; reference_key: string | null; title: string | null; restricted: boolean; hearing_type: string | null;
  outcome: 'disposed' | 'continued' | 'adjourned'; outcome_label: string; reason: string | null; reason_label: string | null; next_date: string | null;
  waited_minutes: number | null; called_at: string | null; recorded_at: string; earlier: number; earlier_adjourned: number;
  /** 'expired': erased at the limit without the court's system ever confirming it. */
  record: 'waiting' | 'filed' | 'erased' | 'expired';
};
type RecordFeed = {
  waiting: number; oldest_waiting_at: string | null; last_delivered_at: string | null;
  connected: boolean; connector_last_seen_at: string | null; keep_days: number;
  unconfirmed_days: number; erasing_soon: number; erased_on: string | null;
  /** Whoever runs the court may take a copy of what is waiting. */
  can_download: boolean;
};
type WatchList = {
  id: string; name: string; purpose: string | null; tags: string[]; branch_id: string | null;
  watcher: { id: string; name: string | null } | null; morning_note: boolean; matters?: number; created_at: string;
};
type WatchItem = {
  reference: string; reference_key: string; title: string | null; hearing_type: string | null; restricted: boolean; room: string | null;
  appearances: number; adjourned: number; history: string[];
  last: { date: string; outcome: string; outcome_label: string; reason_label: string | null; next_date: string | null } | null;
};
type Person = { id: string; name: string; role: string };

const OUTCOMES: Array<[HistoryRow['outcome'], string]> = [['disposed', 'Disposed Of'], ['continued', 'Next Stage'], ['adjourned', 'Adjourned']];
const SPLIT_COLORS = ['var(--c-primary)', 'var(--c-primary-bright)', 'var(--c-second)', 'var(--c-faint)'];
const GRID = '34px minmax(0,2.7fr) minmax(0,1fr) minmax(0,1.15fr) 66px minmax(0,1.25fr) minmax(0,1.3fr)';
const ordinal = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][((n % 100) - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'}`;
const roleWord: Record<string, string> = { supervisor: 'Registry Supervisor', manager: 'Court Administrator', executive: 'Court Administration Division' };

export function useHistory(businessId: string, branchId: string | null | undefined, serviceId: string | null | undefined, days: string) {
  return useQuery({
    queryKey: ['court-history', businessId, branchId, serviceId, days],
    queryFn: () => api.get<HistoryRow[]>(`/hearings/history?business_id=${businessId}&days=${days}${serviceId ? `&service_id=${serviceId}` : ''}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId),
  });
}

export function useRecordFeed(businessId?: string | null, branchId?: string | null) {
  return useQuery({
    queryKey: ['court-record-feed', businessId, branchId],
    queryFn: () => api.get<RecordFeed>(`/list-feed/records/status?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId),
    refetchInterval: 60_000,
  });
}

/** What the connector would have handed over (routes/courtRecord.js). */
type WaitingRecord = {
  court: string | null; courtroom: string | null; sitting_date: string; case_number: string | null; hearing_type: string | null;
  outcome_label: string; reason_label: string | null; next_date: string | null; next_time: string | null;
  judge: string | null; clerk: string | null; recorded_at: string; note: string | null;
};

/** Outcomes the court's system never confirmed, in their last week here, with a copy to enter by hand. Null the rest of the time. */
export function ErasingSoonNote({ f, businessId, branchId }: { f?: RecordFeed; businessId?: string | null; branchId?: string | null }) {
  const copy = useMutation({
    mutationFn: () => api.get<{ records: WaitingRecord[] }>(`/list-feed/records/waiting?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    onSuccess: ({ records }) => downloadCsv(`outcomes-not-in-the-court-system-${todayISO()}.csv`, [
      ['Court', 'Courtroom', 'Date', 'Case Number', 'Hearing', 'Outcome', 'Reason', 'Next Date', 'Next Time', 'Judge', 'Clerk', 'Recorded', 'Note'],
      ...records.map((r) => [r.court, r.courtroom, r.sitting_date, r.case_number, r.hearing_type, r.outcome_label, r.reason_label,
        r.next_date, r.next_time, r.judge, r.clerk, timeOf(r.recorded_at), r.note]),
    ]),
  });
  if (!f?.erasing_soon || !f.erased_on) return null;
  const n = f.waiting;
  const day = new Date(`${f.erased_on}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const when = f.erased_on <= todayISO() ? 'The first go tonight' : `The first ${f.erasing_soon === 1 ? 'goes' : 'go'} on ${day}`;
  return (
    <Note icon={AlertTriangle} tone="bad"
      title={`${n} ${n === 1 ? 'Outcome Has' : 'Outcomes Have'} Not Reached The Court’s System`}
      body={copy.isError ? errorText(copy.error)
        : `Lyne erases case details ${f.unconfirmed_days} days after they are recorded. ${when}. Check the connector on the registry computer${f.can_download ? ', or download them and enter them by hand' : ', or tell the Court Administrator'}.`}
      action={f.can_download ? (
        <button type="button" className="qx-btn" disabled={copy.isPending} onClick={() => copy.mutate()}><Download />Download {n === 1 ? 'It' : 'Them'}</button>
      ) : undefined} />
  );
}

/* The promise, said where the clerk can see it is being kept. */
function RecordFeedNote({ f }: { f?: RecordFeed }) {
  if (!f) return null;
  const keep = f.keep_days === 0
    ? 'the night that system confirms it has them'
    : `${f.keep_days} ${f.keep_days === 1 ? 'day' : 'days'} after the hearing, once that system has confirmed it has them`;
  const body = `Lyne passes every outcome to the court’s own case system, which stays the record. Lyne erases the case details ${keep}. If it never confirms, they are erased ${f.unconfirmed_days} days after they were recorded.`;
  if (!f.connected) {
    return <Note icon={Link2} title="Not Yet Connected To The Court’s Case System" body={`${body} Until the connection is made, outcomes wait here${f.waiting ? ` (${f.waiting} now)` : ''}.`} />;
  }
  const stale = f.oldest_waiting_at && Date.now() - new Date(f.oldest_waiting_at).getTime() > 24 * 3_600_000;
  return (
    <Note icon={stale ? AlertTriangle : CheckCircle2} tone={stale ? 'warn' : undefined}
      title={f.waiting ? `${f.waiting} ${f.waiting === 1 ? 'outcome' : 'outcomes'} waiting to go to the court’s system` : 'Every outcome is in the court’s system'}
      body={stale ? `${body} The oldest has waited more than a day: check the connector on the registry computer.` : body} />
  );
}

function MatterName({ reference, title, restricted, record }: { reference: string | null; title: string | null; restricted: boolean; record?: HistoryRow['record'] }) {
  return (
    <b>
      <span className="mt-ref">{reference || '—'}</span>
      {record === 'erased' ? <span className="mt-locked"><Lock />With the court’s system only</span>
        : record === 'expired' ? <span className="mt-locked"><Lock />Erased, never confirmed</span>
        : restricted ? <span className="mt-locked"><Lock />Restricted</span>
          : title || 'Title Not On The List'}
    </b>
  );
}

/** Earlier hearings, then this one: blue went ahead, the warm tone was adjourned. */
function Appearances({ before, adjournedBefore, now }: { before: number; adjournedBefore: number; now: string }) {
  const dots = [...Array(Math.max(0, before - adjournedBefore)).fill('ok'), ...Array(adjournedBefore).fill('adj'), now === 'adjourned' ? 'adj' : 'ok'];
  return (
    <>
      <span className="mt-dots">{dots.slice(-8).map((d, i) => <i key={i} className={d === 'adj' ? 'adj' : ''} />)}</span>
      <small>{ordinal(before + 1)} appearance{adjournedBefore ? ` · ${adjournedBefore} adjourned before` : ''}</small>
    </>
  );
}

/* ══════════════════════ History ══════════════════════ */

function History({ businessId, branchId, serviceId, canWatch, onWatch }: {
  businessId: string; branchId?: string | null; serviceId?: string | null; canWatch: boolean; onWatch: (rows: HistoryRow[]) => void;
}) {
  const [days, setDays] = useState('7');
  const [room, setRoom] = useState('all');
  const [find, setFind] = useState('');
  const [outcome, setOutcome] = useState<'all' | HistoryRow['outcome']>('all');
  const [clerk, setClerk] = useState('any');
  const [hearing, setHearing] = useState('any');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  const history = useHistory(businessId, branchId, serviceId, days);
  const feed = useRecordFeed(businessId, branchId);
  const standard = useQuery({
    queryKey: ['hearing-standards'],
    queryFn: () => api.get<{ standards: { hearing_date_certainty: { minimum: number; target: number } } }>('/hearings/terms').then((r) => r.standards),
    staleTime: 3_600_000,
  });
  const minimum = standard.data?.hearing_date_certainty.minimum;

  const base = history.data || [];
  const byRoom = (r: HistoryRow) => room === 'all' || r.room === room;
  const needle = q.trim().toLowerCase();
  const rest = (r: HistoryRow) => (clerk === 'any' || r.clerk === clerk) && (hearing === 'any' || r.hearing_type === hearing)
    && (!needle || `${r.reference} ${r.restricted ? '' : r.title} ${r.room} ${r.clerk} ${r.judge}`.toLowerCase().includes(needle));
  const inScope = base.filter(byRoom).filter(rest);
  const shown = inScope.filter((r) => outcome === 'all' || r.outcome === outcome);

  const went = base.filter((r) => r.outcome !== 'adjourned').length;
  const certainty = base.length ? Math.round((went / base.length) * 1000) / 10 : null;
  const waits = base.map((r) => r.waited_minutes).filter((v): v is number => v !== null);
  const avgWait = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null;
  const adjourned = base.filter((r) => r.outcome === 'adjourned');
  const topReason = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of adjourned) if (r.reason_label) counts.set(r.reason_label, (counts.get(r.reason_label) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  }, [adjourned]);

  const groups = useMemo(() => {
    const m = new Map<string, HistoryRow[]>();
    for (const r of shown) m.set(r.date, [...(m.get(r.date) || []), r]);
    return [...m.entries()];
  }, [shown]);
  const rooms = useMemo(() => [...new Set(base.map((r) => r.room))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [base]);
  const clerks = useMemo(() => [...new Set(base.map((r) => r.clerk).filter((c): c is string => Boolean(c)))].sort(), [base]);
  const hearings = useMemo(() => [...new Set(base.map((r) => r.hearing_type).filter((h): h is string => Boolean(h)))].sort(), [base]);

  const ids = shown.map((r) => r.id);
  const allOn = ids.length > 0 && ids.every((id) => picked.includes(id));
  const some = ids.some((id) => picked.includes(id)) && !allOn;
  const toggleAll = () => setPicked(allOn ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const pickedRows = base.filter((r) => picked.includes(r.id));

  const exportRows = (rows: HistoryRow[]) => downloadCsv(`matters-${todayISO()}.csv`, [
    ['Date', 'Courtroom', 'Case Number', 'Matter', 'Hearing', 'Judge', 'Clerk', 'Called', 'Ended', 'Waited (min)', 'Outcome', 'Reason', 'Next Date'],
    ...rows.map((r) => [r.date, r.room, r.reference, r.restricted || r.record === 'erased' || r.record === 'expired' ? '' : r.title, r.hearing_type, r.judge, r.clerk,
      timeOf(r.called_at), timeOf(r.recorded_at), r.waited_minutes, r.outcome_label, r.reason_label ? titleCase(r.reason_label) : '', r.next_date]),
  ]);

  const shownRooms = rooms.filter((r) => !find.trim() || r.toLowerCase().includes(find.trim().toLowerCase()));
  const period = days === '7' ? 'In the last 7 days' : `In the last ${days} days`;

  return (
    <div className="mt-page">
      <div className="qx-grid">
        <Stat span={3} icon={Gavel} label="Matters Dealt With" value={history.isLoading ? '—' : base.length} foot={period} />
        <Stat span={3} icon={CheckCircle2} label="Went Ahead As Listed" value={certainty ?? '—'} unit={certainty !== null ? '%' : undefined}
          chip={certainty !== null && minimum ? { dir: certainty >= minimum ? 'good' : 'bad', text: `Standard ${minimum}%` } : undefined}
          foot={base.length ? `${went} of ${base.length} disposed of or moved to their next stage` : 'Nothing dealt with yet'} />
        <Stat span={3} icon={Clock} label="Average Wait To Be Called" value={avgWait ?? '—'} unit={avgWait !== null ? 'min' : undefined}
          foot="From checking in to the clerk calling the matter" />
        <Stat span={3} icon={CalendarCheck} label="Adjourned" value={history.isLoading ? '—' : adjourned.length}
          foot={topReason ? `Most often: ${titleCase(topReason[0])} (${topReason[1]})` : 'None in this period'} />
      </div>

      {feed.data?.erasing_soon ? <ErasingSoonNote f={feed.data} businessId={businessId} branchId={branchId} /> : <RecordFeedNote f={feed.data} />}
      {history.isError ? <Note icon={AlertTriangle} tone="bad" title="The Matters Did Not Load" body={errorText(history.error)} /> : null}
      {(history.data?.length ?? 0) >= HISTORY_ROWS ? (
        <Note icon={AlertTriangle} tone="warn" title={`Showing The Latest ${HISTORY_ROWS.toLocaleString()} Matters`}
          body="This period holds more than that, so the figures above count only these. Choose a shorter period to see every matter." />
      ) : null}

      <div className={`mt-split${serviceId ? ' one' : ''}`}>
        {serviceId ? null : (
          <aside className="qx-card mt-side">
            <h3>Courtrooms</h3>
            <label className="mt-find"><Search /><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a courtroom" aria-label="Find a courtroom" /></label>
            <button type="button" className={`mt-siderow${room === 'all' ? ' on' : ''}`} onClick={() => setRoom('all')}>
              <Gavel /><span>All Matters</span><small>{base.length}</small>
            </button>
            {shownRooms.map((r) => (
              <button key={r} type="button" className={`mt-siderow${room === r ? ' on' : ''}`} onClick={() => setRoom(r)}>
                <span className="mt-roomdot" /><span>{r}</span><small>{base.filter((x) => x.room === r).length}</small>
              </button>
            ))}
          </aside>
        )}

        <div className="mt-main">
          <div className="mt-chiprow">
            <span className="mt-chiplabel">Outcome</span>
            <button type="button" className={`mt-chip${outcome === 'all' ? ' on' : ''}`} onClick={() => setOutcome('all')}>All Matters<small>{inScope.length}</small></button>
            {OUTCOMES.map(([k, label]) => (
              <button key={k} type="button" className={`mt-chip${outcome === k ? ' on' : ''}`} onClick={() => setOutcome(k)}>
                {label}<small>{inScope.filter((r) => r.outcome === k).length}</small>
              </button>
            ))}
            <span className="mt-grow" />
            <InlineSearch value={q} onChange={setQ} placeholder="Search Matters…" />
          </div>
          <div className="mt-chiprow">
            {clerks.length ? <Select label="Clerk" value={clerk} onChange={setClerk} options={[['any', 'Clerk: Anyone'], ...clerks.map((c) => [c, `Clerk: ${c}`] as [string, string])]} /> : null}
            {hearings.length ? <Select label="Hearing" value={hearing} onChange={setHearing} options={[['any', 'Hearing: Any'], ...hearings.map((h) => [h, `Hearing: ${h}`] as [string, string])]} /> : null}
            <Select label="Date" value={days} onChange={(v) => { setDays(v); setPicked([]); }}
              options={[['7', 'Date: Last 7 Days'], ['14', 'Date: Last 14 Days'], ['30', 'Date: Last 30 Days'], ['90', 'Date: Last 90 Days']]} />
            <span className="mt-grow" />
            <small className="mt-tz">Times shown in Jamaica time</small>
          </div>

          <Selection count={picked.length} noun="matter" onClear={() => setPicked([])}>
            {canWatch ? <button type="button" className="qx-btn ghost" onClick={() => onWatch(pickedRows)}><Eye />Add To A Watch List</button> : null}
            <button type="button" className="qx-btn ghost" onClick={() => exportRows(pickedRows)}><Download />Export</button>
          </Selection>

          <div className="qx-card mt-tablecard">
            <div className="qx-table">
              <div className="qx-thead" style={{ gridTemplateColumns: GRID }}>
                <span className="qx-box">
                  <input type="checkbox" checked={allOn} ref={(el) => { if (el) el.indeterminate = some; }} onChange={toggleAll}
                    aria-label={allOn ? 'Clear selection' : `Select all ${ids.length}`} disabled={!ids.length} />
                </span>
                <span>Matter</span><span>Called</span><span>Ended</span><span>Waited</span><span>Appearances</span><span>Outcome</span>
              </div>
              {groups.map(([day, rows]) => (
                <div key={day}>
                  <div className="mt-dayhead">{dayHead(day)}<small>{rows.length}</small></div>
                  {rows.map((r) => {
                    const on = picked.includes(r.id);
                    return (
                      <div key={r.id} className={`qx-selrow mt-row${on ? ' on' : ''}`} style={{ gridTemplateColumns: GRID }}>
                        <span className="qx-box"><input type="checkbox" checked={on} onChange={() => toggle(r.id)} aria-label={`Select ${r.reference || 'matter'}`} /></span>
                        <div className="mt-cell">
                          <MatterName reference={r.reference} title={r.title} restricted={r.restricted} record={r.record} />
                          <small>{[r.hearing_type, serviceId ? null : r.room, r.judge].filter(Boolean).join(' · ')}</small>
                        </div>
                        <div className="mt-cell"><b>{timeOf(r.called_at) || '—'}</b><small>{r.clerk ? `by ${r.clerk}` : ''}</small></div>
                        <div className="mt-cell"><b>{timeOf(r.recorded_at)}</b><small>{r.next_date ? `Next date ${dayName(r.next_date, 'short')}` : 'Matter closed'}</small></div>
                        <div className="qx-num">{mins(r.waited_minutes)}</div>
                        <div className="mt-cell"><Appearances before={r.earlier} adjournedBefore={r.earlier_adjourned} now={r.outcome} /></div>
                        <div className="mt-cell">
                          <Status kind={r.outcome === 'adjourned' ? 'soon' : 'closed'}>{r.outcome_label}</Status>
                          <small>{[r.reason_label ? titleCase(r.reason_label) : null, r.record === 'waiting' && feed.data?.connected ? 'Waiting to go to the court’s system' : null].filter(Boolean).join(' · ')}</small>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
              {history.isLoading ? <div className="qx-empty">Loading…</div> : null}
              {!history.isLoading && !shown.length ? (
                <div className="qx-empty">{base.length ? 'No matters match these filters.' : 'No matter has been dealt with in this period.'}</div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════ Watch lists ══════════════════════ */

function usePeople(businessId: string) {
  return useQuery({
    queryKey: ['watch-people', businessId],
    queryFn: () => api.get<Person[]>(`/watch-lists/people?business_id=${businessId}`),
    enabled: Boolean(businessId),
    staleTime: 300_000,
  });
}

/** The colour split of a list by why its matters were adjourned. */
function splitOf(reasons: Array<string | null>) {
  const counts = new Map<string, number>();
  for (const r of reasons) {
    const key = r ? titleCase(r) : 'Not Adjourned';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 3);
  const other = sorted.slice(3).reduce((t, [, n]) => t + n, 0);
  return (other ? [...top, ['Other Reasons', other] as [string, number]] : top).map(([label, n], i) => ({ label, n, color: SPLIT_COLORS[i] }));
}

function InThisList({ count, rooms, split, watcher, people, onWatcher, morning, onMorning, footer }: {
  count: number; rooms: number; split: ReturnType<typeof splitOf>;
  watcher: string; people: Person[]; onWatcher: (id: string) => void;
  morning: boolean; onMorning: (v: boolean) => void; footer?: ReactNode;
}) {
  const who = people.find((p) => p.id === watcher);
  return (
    <aside className="qx-card mt-inlist">
      <div className="mt-pad">
        <div className="mt-eb">In This Watch List</div>
        <div className="mt-bignum"><b>{count}</b><span>{count === 1 ? 'matter' : 'matters'} from {rooms} {rooms === 1 ? 'courtroom' : 'courtrooms'}</span></div>
        <div className="mt-splitbar">{split.map((s) => <i key={s.label} style={{ width: `${(s.n / Math.max(1, count)) * 100}%`, background: s.color }} />)}</div>
        <div className="mt-legend">{split.map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.n} · {s.label}</span>)}</div>
      </div>
      <div className="mt-watcher">
        {who ? <span className="qx-av" style={avatarStyle(who.name)}>{initials(who.name)}</span> : <span className="qx-av mt-nobody"><Eye /></span>}
        <div>
          <b>{who ? `${who.name} watches ${count === 1 ? 'this matter' : `these ${count} matters`}` : 'Nobody is watching this list yet'}</b>
          <p>{who ? 'A note on the bell when one is dealt with, with how it ended and its next date.' : 'Choose who should hear when one of these matters is dealt with.'}</p>
          <span className="mt-person">
            <select value={watcher} onChange={(e) => onWatcher(e.target.value)} aria-label="Watched by">
              <option value="">Nobody yet</option>
              {[...new Set(people.map((p) => p.role))].map((role) => (
                <optgroup key={role} label={roleWord[role] || role}>
                  {people.filter((p) => p.role === role).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>
              ))}
            </select>
            <ChevronDown />
          </span>
        </div>
      </div>
      <div className="mt-pad">
        <div className="mt-schedhead">
          <b>Morning Note On Sitting Days</b>
          <button type="button" className="qx-tog" aria-pressed={morning} aria-label="Morning note on sitting days" onClick={() => onMorning(!morning)}><i /></button>
        </div>
        {morning ? (
          <dl className="mt-dl">
            <dt>When</dt><dd>8:00 a.m. on each day one of these matters is listed</dd>
            <dt>What</dt><dd>Which of them are on that day’s lists, and in which courtroom</dd>
          </dl>
        ) : <p className="mt-dim">Only the note when a matter is dealt with.</p>}
        {footer}
      </div>
    </aside>
  );
}

type Candidate = HistoryRow & { adjournedTimes: number };

/** One row per matter: its latest hearing, and how often it has been adjourned. */
function latestByMatter(rows: HistoryRow[]): Candidate[] {
  const m = new Map<string, Candidate>();
  for (const r of rows) {
    if (!r.reference_key || m.has(r.reference_key)) continue;
    m.set(r.reference_key, { ...r, adjournedTimes: r.earlier_adjourned + (r.outcome === 'adjourned' ? 1 : 0) });
  }
  return [...m.values()];
}

function NewWatchList({ businessId, branchId, preset, onBack, onMade }: {
  businessId: string; branchId?: string | null; preset: HistoryRow[]; onBack: () => void; onMade: (id: string) => void;
}) {
  const qc = useQueryClient();
  const history = useHistory(businessId, branchId, null, '30');
  const people = usePeople(businessId);
  const [name, setName] = useState(preset.length ? '' : 'Adjourned Twice Or More');
  const [purpose, setPurpose] = useState('');
  const [tags, setTags] = useState('');
  const [watcher, setWatcher] = useState('');
  const [morning, setMorning] = useState(true);
  const [quick, setQuick] = useState('');
  const presetKeys = useMemo(() => new Set(preset.map((r) => r.reference_key).filter(Boolean) as string[]), [preset]);
  const candidates = useMemo(() => latestByMatter([...preset, ...(history.data || [])])
    .filter((c) => !c.restricted || presetKeys.has(c.reference_key || ''))
    .filter((c) => presetKeys.has(c.reference_key || '') || c.adjournedTimes > 0), [history.data, preset, presetKeys]);
  const [on, setOn] = useState<Set<string> | null>(null);
  const chosenKeys = on ?? (presetKeys.size ? presetKeys : new Set(candidates.filter((c) => c.adjournedTimes >= 2).map((c) => c.reference_key as string)));
  const [open, setOpen] = useState<Set<string>>(new Set());

  const byRoom = useMemo(() => {
    const m = new Map<string, Candidate[]>();
    for (const c of candidates) m.set(c.room, [...(m.get(c.room) || []), c]);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }, [candidates]);
  const chosen = candidates.filter((c) => chosenKeys.has(c.reference_key as string));
  const rooms = new Set(chosen.map((c) => c.room)).size;
  const split = splitOf(chosen.map((c) => (c.outcome === 'adjourned' ? c.reason_label : null)));

  const setMany = (keys: string[], value: boolean) => {
    const next = new Set(chosenKeys);
    for (const k of keys) { if (value) next.add(k); else next.delete(k); }
    setOn(next);
  };
  const quickStart = (k: string) => {
    setQuick(k);
    const has = (c: Candidate, words: string) => (c.reason_label || '').toLowerCase().includes(words);
    const pick = k === 'twice' ? candidates.filter((c) => c.adjournedTimes >= 2)
      : k === 'witness' ? candidates.filter((c) => has(c, 'witness'))
        : candidates.filter((c) => has(c, 'not appearing') || has(c, 'not available'));
    setOn(new Set(pick.map((c) => c.reference_key as string)));
    if (!name.trim() || ['Adjourned Twice Or More', 'Witness Absent', 'Defendant Or Claimant Not There'].includes(name)) {
      setName(k === 'twice' ? 'Adjourned Twice Or More' : k === 'witness' ? 'Witness Absent' : 'Defendant Or Claimant Not There');
    }
  };

  const make = useMutation({
    mutationFn: () => api.post<{ id: string }>('/watch-lists', {
      business_id: businessId, branch_id: branchId || null, name: name.trim(), purpose: purpose.trim() || null,
      tags: tags.split(',').map((t) => t.trim()).filter(Boolean), watcher_id: watcher || null, morning_note: morning,
      matters: chosen.map((c) => ({ reference: c.reference as string })),
    }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['watch-lists'] }); onMade(r.id); },
  });

  return (
    <div className="mt-page">
      <button type="button" className="mt-back" onClick={onBack}><ArrowLeft />Back To Watch Lists</button>
      <h2 className="mt-h2">New Watch List</h2>

      <div className="qx-card mt-pad">
        <h3 className="mt-h3">Watch List Details</h3>
        <div className="mt-form2">
          <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Adjourned Twice Or More" /></label>
          <label><span>Tags <small>· optional, separated by commas</small></span><input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="adjournments, witnesses" /></label>
        </div>
        <div className="mt-form1">
          <label><span>Why It Exists <small>· optional</small></span>
            <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Matters that keep coming back without going ahead, before their next date" /></label>
        </div>
      </div>

      <div className="mt-planwrap">
        <div className="qx-card mt-plancard">
          <div className="mt-pad">
            <h3 className="mt-h3">Which Matters Belong On This Watch List?</h3>
            <div className="mt-chiprow">
              <span className="mt-chiplabel">Quick Start</span>
              <button type="button" className={`mt-chip${quick === 'twice' ? ' on' : ''}`} onClick={() => quickStart('twice')}>Adjourned Twice Or More</button>
              <button type="button" className={`mt-chip${quick === 'witness' ? ' on' : ''}`} onClick={() => quickStart('witness')}>Witness Absent</button>
              <button type="button" className={`mt-chip${quick === 'absent' ? ' on' : ''}`} onClick={() => quickStart('absent')}>Defendant Or Claimant Not There</button>
            </div>
            <p className="mt-dim">Matters adjourned in the last 30 days{preset.length ? ', and the ones you chose' : ''}. Restricted matters can be added from History by their case number.</p>
          </div>
          <div className="mt-plantable">
            <div className="mt-planhead"><span>Courtroom / Matter</span><span>On The List</span><span>Why It Belongs</span></div>
            {history.isLoading ? <div className="qx-empty">Loading…</div> : null}
            {!history.isLoading && !byRoom.length ? <div className="qx-empty">No matter has been adjourned in the last 30 days.</div> : null}
            {byRoom.map(([roomName, list]) => {
              const keys = list.map((c) => c.reference_key as string);
              const n = keys.filter((k) => chosenKeys.has(k)).length;
              const isOpen = open.has(roomName) || byRoom.length === 1;
              return (
                <div key={roomName}>
                  <div className="mt-planrow group">
                    <span className="mt-pickcell">
                      <span className="qx-box"><input type="checkbox" checked={n === keys.length} ref={(el) => { if (el) el.indeterminate = n > 0 && n < keys.length; }}
                        onChange={() => setMany(keys, n !== keys.length)} aria-label={`All of ${roomName}`} /></span>
                      <button type="button" className="mt-caret" aria-label={isOpen ? 'Collapse' : 'Expand'}
                        onClick={() => setOpen((cur) => { const x = new Set(cur); if (x.has(roomName)) x.delete(roomName); else x.add(roomName); return x; })}>
                        {isOpen ? <ChevronDown /> : <ChevronRight />}
                      </button>
                      <b>{roomName}</b><small>{list.length} {list.length === 1 ? 'matter' : 'matters'}</small>
                    </span>
                    <span className="mt-link">{n} {n === 1 ? 'matter' : 'matters'}</span>
                    <span className="mt-dim">{list.filter((c) => c.outcome === 'adjourned').length} adjourned at their last hearing</span>
                  </div>
                  {isOpen ? list.map((c) => {
                    const k = c.reference_key as string;
                    return (
                      <div key={k} className="mt-planrow child">
                        <span className="mt-pickcell">
                          <span className="qx-box"><input type="checkbox" checked={chosenKeys.has(k)} onChange={() => setMany([k], !chosenKeys.has(k))} aria-label={c.reference || k} /></span>
                          <MatterName reference={c.reference} title={c.title} restricted={c.restricted} record={c.record} />
                        </span>
                        <span className="mt-link">{chosenKeys.has(k) ? 'Included' : '—'}</span>
                        <span className="mt-why">
                          {c.outcome === 'adjourned'
                            ? <i className="warn">Adjourned{c.reason_label ? ` · ${titleCase(c.reason_label)}` : ''}</i>
                            : <i className="ok">{c.outcome_label}</i>}
                          {c.earlier_adjourned ? <i>{c.earlier_adjourned}× adjourned before</i> : null}
                          {c.next_date ? <i>Next {dayName(c.next_date, 'short')}</i> : null}
                        </span>
                      </div>
                    );
                  }) : null}
                </div>
              );
            })}
          </div>
        </div>

        <InThisList count={chosen.length} rooms={rooms} split={split} watcher={watcher} people={people.data || []} onWatcher={setWatcher}
          morning={morning} onMorning={setMorning}
          footer={(
            <>
              {make.isError ? <div className="mt-error">{errorText(make.error)}</div> : null}
              <button type="button" className="qx-btn mt-wide" disabled={!name.trim() || !chosen.length || make.isPending} onClick={() => make.mutate()}>
                <Check />{make.isPending ? 'Creating…' : 'Create Watch List'}
              </button>
            </>
          )} />
      </div>
    </div>
  );
}

function WatchListDetail({ businessId, id, onBack }: { businessId: string; id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const people = usePeople(businessId);
  const list = useQuery({ queryKey: ['watch-lists', id], queryFn: () => api.get<WatchList & { items: WatchItem[] }>(`/watch-lists/${id}`) });
  const change = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put(`/watch-lists/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['watch-lists'] }),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/watch-lists/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['watch-lists'] }); onBack(); },
  });
  const [confirming, setConfirming] = useState(false);
  const d = list.data;
  if (list.isError) return <Note icon={AlertTriangle} tone="bad" title="The Watch List Did Not Load" body={errorText(list.error)} />;
  if (!d) return <div className="qx-empty">Loading…</div>;
  const items = d.items;
  const rooms = new Set(items.map((i) => i.room).filter(Boolean)).size;
  const split = splitOf(items.map((i) => (i.last?.outcome === 'adjourned' ? i.last.reason_label : null)));
  const LGRID = 'minmax(0,2.4fr) minmax(0,1.1fr) minmax(0,1.5fr) minmax(0,1fr) 36px';

  return (
    <div className="mt-page">
      <button type="button" className="mt-back" onClick={onBack}><ArrowLeft />Back To Watch Lists</button>
      <div className="mt-listhead">
        <div>
          <h2 className="mt-h2">{d.name}</h2>
          {d.purpose ? <p>{d.purpose}</p> : null}
          {d.tags.length ? <span className="mt-tags">{d.tags.map((t) => <i key={t}>{t}</i>)}</span> : null}
        </div>
        {confirming ? (
          <span className="mt-confirm">Delete this watch list? The matters stay in History.
            <button type="button" className="qx-btn ghost" onClick={() => setConfirming(false)}>Keep It</button>
            <button type="button" className="qx-btn mt-danger" disabled={remove.isPending} onClick={() => remove.mutate()}><Trash2 />Delete</button>
          </span>
        ) : <button type="button" className="qx-btn ghost" onClick={() => setConfirming(true)}><Trash2 />Delete Watch List</button>}
      </div>

      <div className="mt-planwrap">
        <div className="qx-card mt-tablecard">
          <div className="qx-table">
            <div className="qx-thead" style={{ gridTemplateColumns: LGRID }}>
              <span>Matter</span><span>Appearances</span><span>Last Hearing</span><span>Next Date</span><span />
            </div>
            {items.map((i) => (
              <div key={i.reference_key} className="qx-trow mt-row" style={{ gridTemplateColumns: LGRID }}>
                <div className="mt-cell">
                  <MatterName reference={i.reference} title={i.title} restricted={i.restricted} />
                  <small>{[i.hearing_type, i.room].filter(Boolean).join(' · ') || 'Not heard in Lyne yet'}</small>
                </div>
                <div className="mt-cell">
                  <span className="mt-dots">{i.history.slice(-8).map((o, n) => <i key={n} className={o === 'adjourned' ? 'adj' : ''} />)}</span>
                  <small>{i.appearances} {i.appearances === 1 ? 'hearing' : 'hearings'} · {i.adjourned} adjourned</small>
                </div>
                <div className="mt-cell">
                  {i.last ? <Status kind={i.last.outcome === 'adjourned' ? 'soon' : 'closed'}>{i.last.outcome_label}</Status> : <b>—</b>}
                  <small>{i.last ? [dayName(i.last.date, 'short'), i.last.reason_label ? titleCase(i.last.reason_label) : null].filter(Boolean).join(' · ') : ''}</small>
                </div>
                <div className="mt-cell"><b>{i.last?.next_date ? dayName(i.last.next_date, 'short') : '—'}</b></div>
                <button type="button" className="mt-x" aria-label={`Take ${i.reference} off this list`} disabled={change.isPending}
                  onClick={() => change.mutate({ remove: [i.reference_key] })}><X /></button>
              </div>
            ))}
            {!items.length ? <div className="qx-empty">No matters on this list. Select matters in History and add them here.</div> : null}
          </div>
        </div>
        <InThisList count={items.length} rooms={rooms} split={split} watcher={d.watcher?.id || ''} people={people.data || []}
          onWatcher={(w) => change.mutate({ watcher_id: w || null })} morning={d.morning_note} onMorning={(v) => change.mutate({ morning_note: v })}
          footer={change.isError ? <div className="mt-error">{errorText(change.error)}</div> : null} />
      </div>
    </div>
  );
}

function WatchLists({ businessId, adding, onOpen, onNew, onAdded }: {
  businessId: string; adding: HistoryRow[]; onOpen: (id: string) => void; onNew: () => void; onAdded: () => void;
}) {
  const qc = useQueryClient();
  const lists = useQuery({ queryKey: ['watch-lists', 'all', businessId], queryFn: () => api.get<WatchList[]>(`/watch-lists?business_id=${businessId}`), enabled: Boolean(businessId) });
  const add = useMutation({
    mutationFn: (id: string) => api.put(`/watch-lists/${id}`, { add: adding.filter((r) => r.reference).map((r) => ({ reference: r.reference })) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['watch-lists'] }); onAdded(); },
  });
  const all = lists.data || [];
  return (
    <div className="mt-page">
      <div className="mt-listhead">
        <div>
          <h2 className="mt-h2">{adding.length ? `Add ${adding.length} ${adding.length === 1 ? 'Matter' : 'Matters'} To A Watch List` : 'Watch Lists'}</h2>
          <p>{adding.length ? 'Choose a list, or start a new one with them.' : 'Matters that keep coming back, each list with the person who watches it.'}</p>
        </div>
        <button type="button" className="qx-btn" onClick={onNew}><Plus />New Watch List</button>
      </div>
      {lists.isError ? <Note icon={AlertTriangle} tone="bad" title="The Watch Lists Did Not Load" body={errorText(lists.error)} /> : null}
      {add.isError ? <Note icon={AlertTriangle} tone="bad" title="Those Matters Were Not Added" body={errorText(add.error)} /> : null}
      {!lists.isLoading && !all.length ? (
        <div className="qx-card mt-pad"><div className="qx-empty">No watch lists yet. Start one here, or select matters in History and add them to a new list.</div></div>
      ) : null}
      <div className="mt-lists">
        {all.map((l) => (
          <button key={l.id} type="button" className="qx-card mt-listcard" disabled={add.isPending} onClick={() => (adding.length ? add.mutate(l.id) : onOpen(l.id))}>
            <span className="mt-listtop"><Eye /><b>{l.name}</b><span className="mt-count">{l.matters ?? 0}</span></span>
            {l.purpose ? <small>{l.purpose}</small> : null}
            <span className="mt-listwho">
              {l.watcher?.name ? <><span className="qx-av" style={avatarStyle(l.watcher.name)}>{initials(l.watcher.name)}</span>Watched by {l.watcher.name}</> : 'Nobody is watching it yet'}
            </span>
            <span className="mt-listfoot">{adding.length ? <><Plus />Add Here</> : <>{l.morning_note ? 'Morning Note On' : 'Morning Note Off'}<ChevronRight /></>}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ══════════════════════ the screen ══════════════════════ */

type Screen = { kind: 'history' } | { kind: 'lists'; adding: HistoryRow[] } | { kind: 'new'; preset: HistoryRow[] } | { kind: 'list'; id: string };

/** Matters (supervisor and up) or the clerk's History (one courtroom, no watch lists). */
export function CourtMatters({ businessId, branchId, serviceId, canWatch }: {
  businessId: string; branchId?: string | null; serviceId?: string | null; canWatch: boolean;
}) {
  const [screen, setScreen] = useState<Screen>({ kind: 'history' });
  const tab = screen.kind === 'history' ? 'history' : 'lists';
  return (
    <div className="mt-wrap">
      {canWatch ? (
        <div className="qx-pills mt-tabs" role="group" aria-label="Matters">
          <button type="button" className={tab === 'history' ? 'on' : ''} aria-pressed={tab === 'history'} onClick={() => setScreen({ kind: 'history' })}>History</button>
          <button type="button" className={tab === 'lists' ? 'on' : ''} aria-pressed={tab === 'lists'} onClick={() => setScreen({ kind: 'lists', adding: [] })}>Watch Lists</button>
        </div>
      ) : null}
      {screen.kind === 'history' ? (
        <History businessId={businessId} branchId={branchId} serviceId={serviceId} canWatch={canWatch}
          onWatch={(rows) => setScreen({ kind: 'lists', adding: rows })} />
      ) : screen.kind === 'lists' ? (
        <WatchLists businessId={businessId} adding={screen.adding} onOpen={(id) => setScreen({ kind: 'list', id })}
          onNew={() => setScreen({ kind: 'new', preset: screen.adding })} onAdded={() => setScreen({ kind: 'lists', adding: [] })} />
      ) : screen.kind === 'new' ? (
        <NewWatchList businessId={businessId} branchId={branchId} preset={screen.preset}
          onBack={() => setScreen({ kind: 'lists', adding: [] })} onMade={(id) => setScreen({ kind: 'list', id })} />
      ) : (
        <WatchListDetail businessId={businessId} id={screen.id} onBack={() => setScreen({ kind: 'lists', adding: [] })} />
      )}
    </div>
  );
}
