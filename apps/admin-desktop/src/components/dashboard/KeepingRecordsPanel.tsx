/**
 * KeepingRecordsPanel — Settings → Keeping Records (routes/records.js).
 *
 * Three questions an executive is asked: how long do you keep it, how do you
 * stop it being erased while a complaint is open, and what do you give an
 * auditor. The periods come from the server, which is what erases, so this
 * screen can never promise a different number.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Archive, Download, PauseCircle } from 'lucide-react';
import api from '@/lib/apiClient';
import { saveDownload } from '@/lib/saveDownload';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import { today } from '@/dashboard/dateWindow';
import { Card, Note, Status } from '@/design/ui';
import { Bad, Sure, type Place } from './settingsParts';

type Pause = {
  id: string; branch_id: string | null; branch_name: string | null; from_date: string; to_date: string | null; reason: string;
  placed_by: string | null; placed_at: string; lifted_by: string | null; lifted_at: string | null; days_open: number;
  visits?: number; results?: number;
};
type Records = {
  visit_months: number; log_months: number; audit_years: number; audit_year_choices: number[];
  court: { keep_days: number; unconfirmed_days: number } | null; pauses: Pause[];
};

const KEY = ['records-kept'];
/** A pause open this long is asked about: keeping people's details needs a live reason. */
const LONG_OPEN_DAYS = 180;

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const moment = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const n = (v: number, one: string, many: string) => `${v.toLocaleString('en-JM')} ${v === 1 ? one : many}`;
const days = (p: Pause) => (!p.to_date ? `From ${day(p.from_date)} On` : p.to_date === p.from_date ? day(p.from_date) : `${day(p.from_date)} To ${day(p.to_date)}`);

function HowLong({ span, records }: { span: number; records: Records }) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const [years, setYears] = useState(records.audit_years);
  const save = useMutation({
    mutationFn: () => api.put('/records/audit-years', { years }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); qc.invalidateQueries({ queryKey: ['audit-log'] }); },
  });
  const { court } = records;
  const rows: Array<[string, string, string]> = [
    [`${t.visitor.one} Details`, 'Name, phone, email, what they told you, messages and comments. The visit stays, with nobody on it.', `${records.visit_months} Months`],
    ...(court ? [['Case Numbers, Notes And Lists', `Erased once the court's own system confirms it has the result. If it never does, ${court.unconfirmed_days} days after the result was recorded.`,
      court.keep_days === 0 ? 'The Day Of The Hearing' : `${n(court.keep_days, 'Day', 'Days')} After The Hearing`] as [string, string, string]] : []),
    ['Addresses And Devices', 'The internet address and the device behind each action in the activity log.', `${records.log_months} Months`],
    ['Counts And Waiting Times', 'How many people, and how long they waited. Nobody is named.', 'No Limit'],
  ];
  return (
    <Card span={span} title="How Long Records Are Kept" cap="Lyne erases what is past its time every night, by itself.">
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div className="qx-setrow">
          <div>
            <b>Audit Record</b>
            <small>Which member of staff did what, and when. No {lower(t.visitor.one)} is named. Seven years covers the six that tax records and most claims need, and the year in progress.</small>
          </div>
          <span className="qx-field">
            <select aria-label="Years the audit record is kept" value={years} onChange={(e) => { save.reset(); setYears(Number(e.target.value)); }}>
              {records.audit_year_choices.map((y) => <option key={y} value={y}>{y} Years</option>)}
            </select>
          </span>
        </div>
        {years !== records.audit_years ? (
          <div className="sp-form" style={{ margin: '12px 0' }}>
            <Note icon={AlertTriangle} tone={years < records.audit_years ? 'warn' : undefined} title={`Keep The Audit Record For ${years} Years?`}
              body={years < records.audit_years
                ? `Anything older than ${years} years is erased tonight and cannot be brought back.`
                : 'This counts from tonight. Anything already erased does not come back.'} />
            <div className="sp-end">
              <button type="button" className="qx-btn" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : `Keep ${years} Years`}</button>
              <button type="button" className="qx-btn ghost" disabled={save.isPending} onClick={() => { save.reset(); setYears(records.audit_years); }}>Cancel</button>
              <Bad error={save.error} />
            </div>
          </div>
        ) : null}
        {rows.map(([what, about, how]) => (
          <div className="qx-setrow" key={what}><div><b>{what}</b><small>{about}</small></div><span className="kr-how">{how}</span></div>
        ))}
      </div>
    </Card>
  );
}

function Pauses({ span, records, places }: { span: number; records: Records; places: Place[] }) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const blank = { where: '', from: '', to: '', reason: '' };
  const [form, setForm] = useState(blank);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const refresh = () => { qc.invalidateQueries({ queryKey: KEY }); qc.invalidateQueries({ queryKey: ['audit-log'] }); };
  const place = useMutation({
    mutationFn: () => api.post('/records/pauses', { branch_id: form.where || null, from_date: form.from, to_date: form.to || null, reason: form.reason }),
    onSuccess: () => { setForm(blank); refresh(); },
  });
  const lift = useMutation({ mutationFn: (id: string) => api.post(`/records/pauses/${id}/lift`, {}), onSuccess: refresh });
  const every = `Every ${t.location.one}`;
  const open = records.pauses.filter((p) => !p.lifted_at);
  const ended = records.pauses.filter((p) => p.lifted_at);
  const held = (p: Pause) => [n(p.visits ?? 0, lower(t.visit.one), lower(t.visit.many)), ...(records.court ? [n(p.results ?? 0, 'result', 'results')] : [])].join(' and ');

  return (
    <Card span={span} title="Pause Erasing" cap={`For a complaint, an investigation or a court case. ${t.visit.many}${records.court ? ', results' : ''} and staff actions on the days you choose are not erased until you end the pause, even if a person deletes their account. It cannot bring back what has already gone.`}>
      <div className="sp-form">
        {open.length ? (
          <div className="sp-list">
            {open.map((p) => (
              <div className="sp-item" key={p.id}>
                <div className="sp-row">
                  <div className="sp-who"><div>
                    <b>{p.branch_name ?? every} · {days(p)}</b>
                    <small>{p.reason}</small>
                    <small>{[p.placed_by ? `Paused by ${p.placed_by}` : 'Paused', `on ${moment(p.placed_at)}`].join(' ')}</small>
                    {p.visits || p.results ? <small>Keeping {held(p)}.</small>
                      : <small className="sp-bad">Nothing was found on those days. Check the dates.</small>}
                    {p.days_open >= LONG_OPEN_DAYS ? <small className="sp-bad">Open for {n(p.days_open, 'day', 'days')}. End it if the matter is closed.</small> : null}
                  </div></div>
                  <div className="sp-acts">
                    <Status kind="neutral">Paused</Status>
                    <Sure label="End Pause" warning="Whatever is past its time is erased tonight and cannot be brought back." yes="End It" no="Keep It Paused"
                      busy={lift.isPending} onYes={() => lift.mutate(p.id)} />
                  </div>
                </div>
              </div>
            ))}
            <Bad error={lift.error} />
          </div>
        ) : <Note icon={PauseCircle} title="Nothing Is Paused" body="Records are erased on time, as above." />}

        <div className="sp-head">New Pause</div>
        <div className="qx-fieldrow">
          <label><span>Where</span>
            <select value={form.where} onChange={set('where')}>
              <option value="">{every}</option>
              {places.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label><span>First Day</span><input type="date" value={form.from} onChange={set('from')} /></label>
          <label><span>Last Day <small>Blank For Every Day After</small></span><input type="date" value={form.to} min={form.from || undefined} onChange={set('to')} /></label>
        </div>
        <label className="qx-field" style={{ flex: 'none' }}><span>Why (Do Not Name Anyone)</span>
          <input value={form.reason} maxLength={255} onChange={set('reason')} placeholder="Complaint 12 of June, a letter from the Ombudsman…" />
        </label>
        <div className="sp-end">
          <button type="button" className="qx-btn" disabled={!form.from || form.reason.trim().length < 3 || Boolean(form.to && form.to < form.from) || place.isPending} onClick={() => place.mutate()}>
            <PauseCircle size={14} />{place.isPending ? 'Pausing…' : 'Pause Erasing'}
          </button>
          <Bad error={place.error} />
        </div>

        {ended.length ? <div className="sp-head">Ended</div> : null}
        {ended.map((p) => (
          <div className="qx-setrow" key={p.id}>
            <div><b>{p.branch_name ?? every} · {days(p)}</b><small>{p.reason}</small></div>
            <span className="sp-dim">{[p.lifted_by ? `Ended by ${p.lifted_by}` : 'Ended', `on ${moment(p.lifted_at!)}`].join(' ')}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function ForAnAudit({ span }: { span: number }) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const get = useMutation({
    mutationFn: () => saveDownload('/export/audit', `lyne-audit-${from}-to-${to}.zip`, { from, to }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['audit-log'] }),
  });
  return (
    <Card span={span} title="For An Audit" cap={`What staff did and when, for the days an auditor asks about, as spreadsheet files. No ${lower(t.visitor.one)} is named in it. For the full copy, use Your Data.`}>
      <div className="sp-form">
        <div className="qx-fieldrow">
          <label><span>First Day</span><input type="date" value={from} max={today()} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span>Last Day</span><input type="date" value={to} min={from} max={today()} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="sp-end">
          <button type="button" className="qx-btn" disabled={!from || !to || to < from || get.isPending} onClick={() => get.mutate()}>
            <Download size={14} />{get.isPending ? 'Preparing…' : 'Download The Audit Record'}
          </button>
          <Bad error={get.error} />
          {get.data ? <span role="status" className="sp-dim">Saved as {get.data}.</span> : null}
        </div>
      </div>
    </Card>
  );
}

export function KeepingRecordsPanel({ span = 12, places }: { span?: number; places: Place[] }) {
  const records = useQuery({ queryKey: KEY, queryFn: () => api.get<Records>('/records') });
  if (!records.data) {
    return (
      <Card span={span} title="Keeping Records">
        {records.error
          ? <Note icon={Archive} tone="bad" title="Could Not Load This" body="Check your connection and reopen Settings." />
          : <div className="sp-dim">Loading…</div>}
      </Card>
    );
  }
  return (
    <>
      <HowLong key={records.data.audit_years} span={span} records={records.data} />
      <Pauses span={span} records={records.data} places={places} />
      <ForAnAudit span={span} />
    </>
  );
}
