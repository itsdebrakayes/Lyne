/**
 * CustomerCasesWorkspace — the people the branch keeps failing.
 *
 * Every other analytics screen measures the branch: how fast a line moved, how
 * many a clerk served, whether a target was met. All of it is blind to the one
 * failure a customer actually experiences — coming back, again, and leaving
 * without the thing they came for. A branch can hit every target it has while
 * the same forty people cycle through it unserved.
 *
 * Same errand or several matters: four visits for one service is a process
 * failing that person; four different services is somebody with a lot to do.
 *
 * Two rules the server keeps, both worth keeping:
 *  • A visit counts only once it has ENDED. Somebody in the line right now is
 *    not evidence of anything.
 *  • A visit is RESOLVED only if it was served with no closed_reason. "Wrong
 *    documents" ends the visit, not the errand.
 *
 * The list sits beside the person it has selected: why they are here, every
 * visit, who served them, which supervisor is watching, and the flags staff
 * set. The words for all of it live in customerCases.ts.
 */
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, RotateCcw } from 'lucide-react';
import api from '@/lib/apiClient';
import { Select, avatarStyle, initials } from '@/design/ui';
import {
  caseState, canRelease, dayWords, matchesWhy, onDayWords, servedWords, visitLine, visitOutcome, watchHistory,
  watchOptions, watchWords, whyChips, whyText,
  type CaseDetailData, type CaseRow, type FlagRow, type PersonFlag, type WatchData, type WatchMove, type WhyKey,
} from './customerCases';

/* ═══════════════════════ the list ═══════════════════════ */

export type CasesView = {
  cases: CaseRow[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  minVisits: number;
  onMinVisits: (n: number) => void;
  days: number;
  /** Only when the dashboard has no period of its own to pass down. */
  onDays?: (n: number) => void;
  selected: string | null;
  onSelect: (userId: string) => void;
  panel: (row: CaseRow) => ReactNode;
};

const DAYS: Array<[string, string]> = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['180', 'Last 6 months']];
const AFTER: Array<[string, string]> = [['2', 'After 2 unfinished visits'], ['3', 'After 3 unfinished visits'], ['5', 'After 5 unfinished visits']];

export function CasesScreen(v: CasesView) {
  const [whyPicked, setWhy] = useState<WhyKey>('all');
  const [line, setLine] = useState('');

  const chips = whyChips(v.cases);
  const why = chips.some((c) => c.key === whyPicked) ? whyPicked : 'all';
  const lines = [...new Set(v.cases.flatMap((c) => c.services))].sort();
  const shown = v.cases.filter((c) => matchesWhy(c, why) && (!line || c.services.includes(line)));
  const current = shown.find((c) => c.user_id === v.selected) ?? shown[0];

  return (
    <div className="qx-stack qx-cs">
      <div className="qx-cs-bar">
        <span className="qx-cs-label">Why</span>
        <div className="qx-fchips" role="group" aria-label="Why they are here">
          {chips.map((c) => (
            <button key={c.key} type="button" className={`qx-fchip${why === c.key ? ' on' : ''}`}
              aria-pressed={why === c.key} onClick={() => setWhy(c.key)}>
              {c.label} <b>{c.n}</b>
            </button>
          ))}
        </div>
        <span className="qx-cs-tools">
          {lines.length > 1 ? (
            <Select label="Line" value={line} onChange={setLine}
              options={[['', 'Any line'], ...lines.map((l): [string, string] => [l, l])]} />
          ) : null}
          {v.onDays ? <Select label="Looking back" value={String(v.days)} onChange={(x) => v.onDays?.(Number(x))} options={DAYS} /> : null}
          <Select label="Who counts as a case" value={String(v.minVisits)} onChange={(x) => v.onMinVisits(Number(x))} options={AFTER} />
        </span>
      </div>

      {v.loading ? <div className="qc-note">Looking through the last {v.days} days…</div> : null}

      {v.failed && !v.loading ? (
        <div className="qc-note qc-note--bad">
          <AlertCircle size={16} />
          <span>These cases could not be loaded.</span>
          <button type="button" className="qc-linkbtn" onClick={v.onRetry}>Try again</button>
        </div>
      ) : null}

      {!v.loading && !v.failed && v.cases.length === 0 ? (
        <div className="qc-empty">
          <RotateCcw size={22} />
          <b>Nobody is stuck</b>
          <p>
            No one has {v.minVisits} or more unfinished visits in the last {v.days} days, nobody has been in
            often this week, and nobody is flagged. Look further back, or count people sooner, to find a
            longer-running pattern.
          </p>
        </div>
      ) : null}

      {v.cases.length > 0 ? (
        <div className="qx-cs-body">
          <section className="qx-card qx-cs-list" aria-label="Cases">
            <div className="qx-table">
              <div className="qx-thead qx-cs-grid">
                <span>Customer</span><span>Why they are here</span><span>Visits</span><span>Last visit</span><span>Status</span>
              </div>
              {shown.length === 0 ? <div className="qx-empty">Nobody on the list matches. Choose All to see everyone.</div> : null}
              {shown.map((c) => {
                const on = c.user_id === current?.user_id;
                const state = caseState(c);
                return (
                  <button key={c.user_id} type="button" className={`qx-trow qx-cs-grid qx-cs-row${on ? ' on' : ''}`}
                    aria-pressed={on} onClick={() => v.onSelect(c.user_id)}>
                    <span className="qx-cellmain">
                      <span className="qx-av" style={avatarStyle(c.full_name)}>{initials(c.full_name)}</span>
                      <span>
                        <b>{c.full_name}</b>
                        <small>{[c.phone, c.email].filter(Boolean).join(' · ')}</small>
                      </span>
                    </span>
                    <span className="qx-cs-why">{whyText(c)}</span>
                    <span className="qx-cs-num">{c.visits}</span>
                    <span className="qx-cs-when">{dayWords(c.last_visit)}</span>
                    <span className="qx-cs-state">
                      <span className={`qx-cs-pill ${state.tone}`}>{state.word}</span>
                      <small>{state.watch}</small>
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="qx-cs-foot">
              Counts people with a Lyne account. Walk-ins added at the kiosk without one cannot be
              recognised from one visit to the next, so they are not here.
            </p>
          </section>
          <aside className="qx-card qx-cs-panel" aria-label="The selected case">
            {current ? v.panel(current) : <p className="qx-faint">Choose somebody on the list.</p>}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

/* ═══════════════════════ the person ═══════════════════════ */

export type PanelView = {
  /** The list row, when opened from the list: it carries why they are a case. */
  row?: CaseRow;
  detail?: CaseDetailData;
  detailFailed?: boolean;
  watch?: WatchData;
  flags: FlagRow[];
  onWatch: (move: WatchMove, supervisorId?: string) => Promise<unknown>;
  onFlag: (flag: PersonFlag, note: string) => Promise<unknown>;
  onClearFlag: (id: string) => Promise<unknown>;
  busy: boolean;
  error: string | null;
};

const FLAG_WORD: Record<PersonFlag, string> = { priority: 'Priority', watch: 'Watch list' };
const FIRST_VISITS = 5;

export function CasePanel(p: PanelView) {
  const [note, setNote] = useState('');
  const [allVisits, setAllVisits] = useState(false);

  const person = p.detail?.customer;
  const name = person?.full_name ?? p.row?.full_name ?? '';
  const active = p.flags.filter((f) => !f.cleared_at);
  const has = (f: PersonFlag) => active.some((a) => a.flag === f);
  const state = caseState({
    flags: active.map((f) => f.flag),
    watched_by: p.watch ? p.watch.current?.supervisor_name ?? null : p.row?.watched_by,
  });
  const contact = [person?.phone ?? p.row?.phone, person?.email ?? p.row?.email].filter(Boolean).join(' · ');
  const visits = p.detail?.visits ?? [];
  const served = servedWords(visits);
  const options = p.watch ? watchOptions(p.watch) : [];
  const before = p.watch ? watchHistory(p.watch.history) : [];
  const flag = (f: PersonFlag) => p.onFlag(f, note).then(() => setNote(''), () => undefined);

  return (
    <div className="qx-cs-person">
      <header className="qx-cs-head">
        <span className="qx-av" style={avatarStyle(name)}>{initials(name)}</span>
        <span>
          <b>{name}</b>
          <small>{contact}</small>
        </span>
        <span className={`qx-cs-pill ${state.tone}`}>{state.word}</span>
      </header>

      {p.row ? <p className="qx-cs-reason">{whyText(p.row)}</p> : null}

      {p.detail ? (
        <p className="qx-cs-sum">
          <span><b>{p.detail.summary.visits}</b> visits</span>
          <span className={p.detail.summary.unresolved ? 'bad' : ''}><b>{p.detail.summary.unresolved}</b> unfinished</span>
          <span><b>{p.detail.summary.resolved}</b> served</span>
          <span>With Lyne since {dayWords(p.detail.customer.member_since)}</span>
        </p>
      ) : null}

      <h3 className="qx-cs-h">Every visit, most recent first</h3>
      {p.detailFailed ? <div className="qc-note qc-note--bad"><AlertCircle size={16} /><span>Could not load their visits.</span></div>
        : !p.detail ? <p className="qx-faint">Loading their visits…</p>
          : (
            <>
              <ol className="qx-cs-visits">
                {(allVisits ? visits : visits.slice(0, FIRST_VISITS)).map((x) => {
                  const out = visitOutcome(x);
                  return (
                    <li key={x.id}>
                      <code>{x.ticket_number}</code>
                      <span>
                        <b>{x.service_name}</b>
                        <small>{visitLine(x)}</small>
                        {x.note ? <q>{x.note}</q> : null}
                      </span>
                      <span className={`qx-cs-pill ${out.tone}`}>{out.word}</span>
                    </li>
                  );
                })}
              </ol>
              {visits.length > FIRST_VISITS ? (
                <button type="button" className="qx-ns-link" onClick={() => setAllVisits(!allVisits)}>
                  {allVisits ? 'Show the latest only' : `Show all ${visits.length} visits`}
                </button>
              ) : null}
            </>
          )}

      <h3 className="qx-cs-h">Who served them</h3>
      <p className="qx-cs-text">{p.detail ? served || 'No officer is recorded against these visits.' : '…'}</p>

      <h3 className="qx-cs-h">Supervisor watching this case</h3>
      {!p.watch ? <p className="qx-faint">Loading…</p> : options.length === 0 ? (
        <p className="qx-cs-text">There is no supervisor at this branch to watch it. Add one in Staff &amp; Counters.</p>
      ) : (
        <div className="qx-cs-sups">
          {options.map((o) => (
            <button key={o.id} type="button" className={`qx-cs-sup${o.on ? ' on' : ''}`} aria-pressed={o.on}
              disabled={!o.action || p.busy}
              onClick={() => { if (o.action) p.onWatch(o.action, o.action === 'take' ? undefined : o.id).catch(() => undefined); }}>
              <span className="qx-av" style={avatarStyle(o.name)}>{initials(o.name)}</span>
              <span><b>{o.name}</b>{o.area ? <small> · {o.area}</small> : null}</span>
              {o.tag ? <i>{o.tag}</i> : null}
            </button>
          ))}
        </div>
      )}
      {p.watch ? (
        <p className="qx-cs-note">
          {watchWords(p.watch.current, name, p.watch.me)}
          {canRelease(p.watch) ? (
            <> <button type="button" className="qx-ns-link" disabled={p.busy}
              onClick={() => { p.onWatch('release').catch(() => undefined); }}>Let it go</button></>
          ) : null}
        </p>
      ) : null}
      {before.length ? <p className="qx-cs-note">Before: {before.join('; ')}.</p> : null}

      <h3 className="qx-cs-h">Flags</h3>
      {active.map((f) => (
        <div key={f.id} className="qx-cs-flag">
          <span>
            <b>{FLAG_WORD[f.flag]}</b>{f.note ? ` · ${f.note}` : ''}
            <small>Set {onDayWords(f.created_at)}{f.set_by ? ` by ${f.set_by}` : ''}</small>
          </span>
          <button type="button" className="qx-ns-link" disabled={p.busy}
            onClick={() => { p.onClearFlag(f.id).catch(() => undefined); }}>Clear</button>
        </div>
      ))}
      {has('priority') && has('watch') ? null : (
        <>
          <label className="qx-field qx-cs-notefield">
            <span>Note for the team</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} rows={2}
              placeholder="Saved with the flag. Only staff see it." />
          </label>
          <div className="qx-cs-acts">
            {!has('watch') ? <button type="button" className="qx-btn ghost" disabled={p.busy} onClick={() => flag('watch')}>Add To Watch List</button> : null}
            {!has('priority') ? <button type="button" className="qx-btn" disabled={p.busy} onClick={() => flag('priority')}>Mark As Priority</button> : null}
          </div>
        </>
      )}
      <p className="qx-cs-note">
        Priority means they are seen sooner in every line here. On the watch list, supervisors are told when they arrive.
      </p>
      {p.error ? <div className="qc-note qc-note--bad"><span>{p.error}</span></div> : null}
    </div>
  );
}

/* ═══════════════════════ live ═══════════════════════ */

const errorWords = (e: unknown) => (e ? (e instanceof Error ? e.message : 'That did not save. Try again.') : null);

function LiveCasePanel({ businessId, userId, row }: { businessId: string; userId: string; row?: CaseRow }) {
  const qc = useQueryClient();
  const flagsKey = ['person-flags', businessId, userId];
  const detail = useQuery({
    queryKey: ['customer-detail', businessId, userId],
    queryFn: () => api.get<CaseDetailData>(`/analytics/customers/${userId}?business_id=${businessId}&days=180`),
  });
  const watch = useQuery({ queryKey: ['case-watch', userId], queryFn: () => api.get<WatchData>(`/case-watch?user_id=${userId}`) });
  const flags = useQuery({
    queryKey: flagsKey,
    queryFn: () => api.get<{ flags: FlagRow[] }>(`/analytics/customers/${userId}/flags?business_id=${businessId}`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['case-watch', userId] });
    qc.invalidateQueries({ queryKey: flagsKey });
    qc.invalidateQueries({ queryKey: ['customer-cases'] });
  };
  const move = useMutation({
    mutationFn: ({ path, supervisor }: { path: WatchMove; supervisor?: string }) =>
      api.post(`/case-watch/${path}`, { user_id: userId, supervisor_id: supervisor }),
    onSuccess: refresh,
  });
  const setFlag = useMutation({
    mutationFn: ({ flag, note }: { flag: PersonFlag; note: string }) =>
      api.post(`/analytics/customers/${userId}/flags`, { business_id: businessId, flag, note: note.trim() || undefined }),
    onSuccess: refresh,
  });
  const clearFlag = useMutation({
    mutationFn: (id: string) => api.delete(`/analytics/customers/${userId}/flags/${id}?business_id=${businessId}`),
    onSuccess: refresh,
  });

  return (
    <CasePanel
      row={row}
      detail={detail.data}
      detailFailed={Boolean(detail.error)}
      watch={watch.data}
      flags={flags.data?.flags ?? []}
      onWatch={(path, supervisor) => move.mutateAsync({ path, supervisor })}
      onFlag={(flag, note) => setFlag.mutateAsync({ flag, note })}
      onClearFlag={(id) => clearFlag.mutateAsync(id)}
      busy={move.isPending || setFlag.isPending || clearFlag.isPending}
      error={errorWords(move.error || setFlag.error || clearFlag.error)}
    />
  );
}

export function CustomerCasesWorkspace({ businessId, branchId, window: win }: {
  businessId?: string; branchId?: string;
  /** The period the dashboard has selected. Without one, this screen offers its own. */
  window?: { from: string; to: string; days: number };
}) {
  const [ownDays, setDays] = useState(30);
  const days = win?.days ?? ownDays;
  const [minVisits, setMinVisits] = useState(3);
  const [selected, setSelected] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['customer-cases', businessId, branchId, days, win?.from, win?.to, minVisits],
    queryFn: () => api.get<{ window_days: number; min_visits: number; cases: CaseRow[] }>(
      `/analytics/customer-cases?business_id=${businessId}`
      + `${branchId ? `&branch_id=${branchId}` : ''}${win ? `&from=${win.from}&to=${win.to}` : `&days=${days}`}&min_visits=${minVisits}`,
    ),
    enabled: Boolean(businessId),
  });

  if (!businessId) return <div className="qc-note">Loading your branch…</div>;

  return (
    <CasesScreen
      cases={q.data?.cases ?? []}
      loading={q.isLoading}
      failed={Boolean(q.error)}
      onRetry={() => q.refetch()}
      minVisits={minVisits}
      onMinVisits={setMinVisits}
      days={days}
      onDays={win ? undefined : setDays}
      selected={selected}
      onSelect={setSelected}
      panel={(row) => <LiveCasePanel key={row.user_id} businessId={businessId} userId={row.user_id} row={row} />}
    />
  );
}

/** One person on their own page, opened from the customer directory. */
export function CaseDetail({ businessId, userId, onBack }: { businessId: string; userId: string; onBack: () => void }) {
  return (
    <div className="qx-stack">
      <button type="button" className="qc-back" onClick={onBack}><ArrowLeft size={16} /> Back</button>
      <section className="qx-card qx-cs-panel is-page">
        <LiveCasePanel businessId={businessId} userId={userId} />
      </section>
    </div>
  );
}

export default CustomerCasesWorkspace;
