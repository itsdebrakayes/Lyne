/**
 * CourtsWorkspace — a court's day, from the week's list to the last outcome.
 *
 * Five views, one per person in the building (routes/hearings.js, listFeed.js):
 *
 *   Week Check   the registry reads the week's list in (connector or PDF dropped
 *                here), compares every sitting with its own list, ticks it
 *                Checked, and publishes. Nothing a machine read goes public
 *                until a person has checked it.
 *   Courtroom    the courtroom clerk's desk (the Live Line station, worded for
 *                a courtroom): call, in court, and the four ways a hearing
 *                ends. Everyone else watches the same running order.
 *   Floor        the Court Administrator: every courtroom at once.
 *   Bench List   what the judge sees before calling the list: read-only, with
 *                the matters the Practice Directions put first.
 *   Statistics   outcomes, adjournment reasons in the Statistics Unit's own
 *                categories, and how long people waited to be called.
 *
 * Words are the Judiciary's: matter, sitting, courtroom, Disposed Of, Next
 * Stage, Adjourned, Stood Down. A restricted matter shows its number only.
 */
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowRight, Bell, CalendarCheck, CalendarX, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, Eye,
  FileUp, Gavel, Lock, MapPin, Megaphone, Scale, ShieldCheck, SkipForward, Timer, Users, Video,
} from 'lucide-react';
import api from '@/lib/apiClient';
import { titleCase } from '@/dashboard/insights';
import { Card, Heatmap, Note, Pills, Select, Stat, Status } from '@/design/ui';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { useSectorTerms } from '@/hooks/useSectorTerms';
import { spot } from '@/components/tourSpots';
import { useNow } from '@/lib/timing';
import { COURT_PERMS, type CourtsRole } from './courtNav';
import { addDays, clock, dayName, errorText, mins, mondayOf, pad, timeOf, todayISO } from './courtFormat';
import { CourtEndOfDay } from './CourtEndOfDay';
import { CourtMatters } from './CourtMatters';
import './courts.css';

/* ══════════════════════ types ══════════════════════ */

type Sitting = {
  id: string;
  name: string;
  presiding?: string | null;
  session_date: string;
  starts_at: string;
  status: 'draft' | 'open' | 'closed' | 'in_progress' | 'completed' | 'cancelled';
  venue_name?: string | null;
  hearing_mode?: 'in_person' | 'remote' | 'hybrid';
  has_meeting_link?: boolean;
  checked_at?: string | null;
  checked_by_name?: string | null;
  from_feed?: boolean;
  cause_list_count: number;
  checked_in_count: number;
  branch_name?: string | null;
  service_id?: string | null;
};

type Standing = 'being_heard' | 'called' | 'present' | 'stood_down' | 'expected' | 'not_arrived'
  | 'continued' | 'adjourned' | 'disposed' | 'absent' | 'left';

type Matter = {
  reference: string;
  reference_key: string;
  /** Aged 70 and over, a minor, a custody plea or in custody: called before the rest (`CALL_FIRST` on the server). */
  call_first: boolean;
  title: string | null;
  hearing_type: string | null;
  time: string | null;
  standing: Standing;
  ticket_id: string | null;
  ticket_number: string | null;
  position: number | null;
  arrived_at: string | null;
  called_at: string | null;
  in_court_at: string | null;
  /** Who called it and to which courtroom, where several courtrooms call from one line. */
  called_by: string | null;
  courtroom: string | null;
  checked_in_via: 'app' | 'kiosk' | 'walk_in' | 'web' | null;
  waiting_minutes: number | null;
  flags: string[];
  priority_flags: string[];
  restricted: boolean;
  outcome: { outcome: string; reason: string | null; reason_label: string | null; next_date: string | null } | null;
  stood_down_times: number;
  earlier_adjournments: number;
};

type SittingDetail = {
  sitting: Sitting & { meeting_url?: string | null; branch_name?: string | null };
  totals: { listed: number; present: number; not_arrived: number; disposed: number; continued: number; adjourned: number; absent: number };
  matters: Matter[];
};

type Reason = { value: string; label: string; group?: string };
type Terms = {
  outcomes: Record<string, { label: string; past: string; next_date: boolean }>;
  groups: Record<string, string>;
  reasons: Record<string, Reason[]>;
  /** How often this court recorded each reason in the last 90 days, by outcome. */
  used?: Record<string, Record<string, number>>;
  /** The adjournment reasons for a matter whose person never came. */
  not_appearing?: string[];
};

type FeedImport = {
  id: string; received_at: string; file_name: string | null; status: 'applied' | 'rejected';
  rows_read: number; rows_loaded: number; sittings_created: number; sittings_updated: number;
  first_date: string | null; last_date: string | null; error: string | null; format: string;
  problems: Array<{ row: number; reference: string | null; reason: string }>;
  key_label: string | null; uploaded_by_name: string | null;
};

export type CourtsView = 'week' | 'courtroom' | 'floor' | 'bench' | 'history' | 'stats' | 'day';


/* ══════════════════════ helpers ══════════════════════ */

const VIA: Record<string, string> = { app: 'on their phone', web: 'online', kiosk: 'at the information desk', walk_in: 'at the registry' };

const FLAG_LABEL: Record<string, string> = {
  aged_70_plus: 'Aged 70+', minor: 'Minor', custody_plea: 'Custody Plea', in_custody: 'In Custody', restricted: 'Restricted',
};

const STANDING: Record<Standing, { label: string; kind: 'open' | 'busy' | 'soon' | 'closed' | 'free' | 'neutral' }> = {
  being_heard: { label: 'Being Heard', kind: 'open' },
  called: { label: 'Called', kind: 'open' },
  present: { label: 'Present', kind: 'open' },
  stood_down: { label: 'Stood Down', kind: 'soon' },
  expected: { label: 'Registered, Not Here', kind: 'neutral' },
  not_arrived: { label: 'Not Arrived', kind: 'neutral' },
  continued: { label: 'Next Stage', kind: 'closed' },
  adjourned: { label: 'Adjourned', kind: 'closed' },
  disposed: { label: 'Disposed Of', kind: 'closed' },
  absent: { label: 'Did Not Attend', kind: 'closed' },
  left: { label: 'Left', kind: 'closed' },
};

const MODE: Record<string, { label: string; icon: typeof Video }> = {
  remote: { label: 'Video Conference', icon: Video },
  hybrid: { label: 'Hybrid', icon: Video },
};

function ModeTag({ mode }: { mode?: string | null }) {
  const m = mode ? MODE[mode] : null;
  if (!m) return null;
  const Icon = m.icon;
  return <span className="ct-tag"><Icon size={11} />{m.label}</span>;
}

function Flags({ flags }: { flags: string[] }) {
  const shown = flags.filter((f) => FLAG_LABEL[f]);
  /* Always a cell, even an empty one: the rows are grids, and a missing cell
     moves every column after it. */
  return (
    <span className="ct-flags">
      {shown.map((f) => (
        <span key={f} className={`ct-flag ${f === 'restricted' ? 'lock' : ''}`}>
          {f === 'restricted' ? <Lock size={10} /> : null}{FLAG_LABEL[f]}
        </span>
      ))}
    </span>
  );
}

function MatterTitle({ m }: { m: Matter }) {
  if (m.restricted) return <span className="ct-restricted"><Lock size={12} />Restricted. Case number only.</span>;
  return <span className="ct-title">{m.title || 'Title Not On The List'}</span>;
}


/* ══════════════════════ shared data ══════════════════════ */

function useSittings(businessId: string, branchId: string | null | undefined, from: string, to: string) {
  return useQuery({
    queryKey: ['court-sittings', businessId, branchId, from, to],
    queryFn: () => api.get<Sitting[]>(`/sessions?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}&from=${from}&to=${to}`),
    enabled: Boolean(businessId),
    refetchInterval: 30_000,
  });
}

function useSittingDetail(id: string, live = false) {
  return useQuery({
    queryKey: ['court-sitting', id],
    queryFn: () => api.get<SittingDetail>(`/hearings/sittings/${id}`),
    enabled: Boolean(id),
    refetchInterval: live ? 10_000 : false,
  });
}

function SittingPicker({ sittings, value, onChange }: { sittings: Sitting[]; value: string; onChange: (id: string) => void }) {
  if (!sittings.length) return null;
  return (
    <Select label="Sitting" value={value} onChange={onChange}
      options={sittings.map((s) => [s.id, `${s.name}${s.presiding ? ` · ${s.presiding}` : ''}`])} />
  );
}

/* ══════════════════════ Week Check ══════════════════════ */

function FeedDrop({ businessId }: { businessId: string }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const imports = useQuery({
    queryKey: ['court-imports', businessId],
    queryFn: () => api.get<{ imports: FeedImport[]; drafts_waiting: { count: number } }>(`/list-feed/imports?business_id=${businessId}`),
    enabled: Boolean(businessId),
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return api.post<{ duplicate: boolean; import: FeedImport }>('/list-feed/upload', {
        business_id: businessId, file_name: file.name, content_base64: btoa(bin),
      });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['court-imports', businessId] });
      qc.invalidateQueries({ queryKey: ['court-sittings'] });
    },
  });
  const last = upload.data?.import || imports.data?.imports?.[0];
  const where = last?.format === 'csv' ? 'Row' : 'Line';

  return (
    <Card span={5} title="The Week's List" cap="From the case system's export, or the List of Sittings PDF the registry already makes."
      tools={<span className="ct-tag"><ShieldCheck size={11} />Encrypted In Transit</span>}>
      <button type="button" className={`ct-drop${over ? ' over' : ''}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) upload.mutate(f); }}>
        <FileUp size={20} />
        <b>{upload.isPending ? 'Reading the list…' : 'Drop the PDF or CSV Here'}</b>
        <small>Or let the connector send it every Friday evening. Sittings arrive as drafts.</small>
      </button>
      <input ref={input} type="file" accept=".pdf,.csv,.tsv,.txt" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
      {upload.isError ? <Note icon={AlertTriangle} tone="bad" title="The List Was Not Read" body={errorText(upload.error)} /> : null}
      {last ? (
        <div className="ct-import">
          <div className="ct-importhead">
            {last.status === 'applied' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} className="bad" />}
            <b>{last.file_name || 'List'}</b>
            <span>{last.uploaded_by_name ? `Uploaded by ${last.uploaded_by_name}` : last.key_label ? `Sent by ${last.key_label}` : ''}</span>
          </div>
          {last.status === 'applied' ? (
            <p>{last.rows_loaded} matters read into {last.sittings_created + last.sittings_updated} sittings
              ({last.sittings_created} new, {last.sittings_updated} updated){last.first_date ? `, ${dayName(last.first_date, 'short')} to ${dayName(last.last_date || last.first_date, 'short')}` : ''}.</p>
          ) : <p className="bad">{last.error}</p>}
          {last.problems.length ? (
            <details>
              <summary>{last.problems.length} {last.problems.length === 1 ? 'entry needs' : 'entries need'} a person</summary>
              <ul>{last.problems.slice(0, 12).map((p, i) => <li key={i}><b>{where} {p.row}</b>{p.reference ? ` · ${p.reference}` : ''}: {p.reason}</li>)}</ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function SittingEditor({ sitting }: { sitting: Sitting }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState(sitting.hearing_mode || 'in_person');
  const [link, setLink] = useState('');
  const save = useMutation({
    mutationFn: () => api.put(`/sessions/${sitting.id}`, { hearing_mode: mode, ...(link.trim() ? { meeting_url: link.trim() } : {}) }),
    onSuccess: () => { setLink(''); qc.invalidateQueries({ queryKey: ['court-sittings'] }); qc.invalidateQueries({ queryKey: ['court-sitting', sitting.id] }); },
  });
  return (
    <div className="ct-edit">
      <Pills value={mode} onChange={(v) => setMode(v as typeof mode)}
        options={[['in_person', 'In Person'], ['remote', 'Video'], ['hybrid', 'Hybrid']]} />
      {mode !== 'in_person' ? (
        <input className="ct-input" value={link} onChange={(e) => setLink(e.target.value)}
          placeholder={sitting.has_meeting_link ? 'Video link set. Paste a new one to replace it' : 'Paste the video link (https://…)'} />
      ) : null}
      <button type="button" className="qx-btn ghost" disabled={save.isPending} onClick={() => save.mutate()}>Save</button>
      {save.isError ? <small className="bad">{errorText(save.error)}</small> : null}
    </div>
  );
}

function WeekCheck({ businessId, branchId, canPublish }: { businessId: string; branchId?: string | null; canPublish: boolean }) {
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => {
    const t = todayISO();
    const [y, m, d] = t.split('-').map(Number);
    const dow = new Date(y, m - 1, d).getDay();
    return mondayOf(dow === 0 || dow === 6 ? addDays(t, 2) : t);
  });
  const to = addDays(week, 4);
  const sittings = useSittings(businessId, branchId, week, to);
  const [open, setOpen] = useState('');
  const detail = useSittingDetail(open);

  const list = useMemo(() => [...(sittings.data || [])].filter((s) => s.status !== 'cancelled')
    .sort((a, b) => (a.session_date + a.starts_at + a.name).localeCompare(b.session_date + b.starts_at + b.name)), [sittings.data]);
  const days = useMemo(() => [0, 1, 2, 3, 4].map((n) => addDays(week, n)), [week]);
  const checked = list.filter((s) => s.checked_at).length;
  const drafts = list.filter((s) => s.status === 'draft');
  const readyToPublish = drafts.filter((s) => s.checked_at).length;
  const matters = list.reduce((a, s) => a + s.cause_list_count, 0);

  const check = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.patch(`/sessions/${id}/check`, { checked: on }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['court-sittings'] }),
  });
  const publish = useMutation({
    mutationFn: () => api.post<{ published: number; still_to_check: number }>('/list-feed/publish', { business_id: businessId, from: week, to }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['court-sittings'] }),
  });

  return (
    <div className="qx-grid">
      <Stat span={3} icon={CalendarCheck} label="Sittings This Week" value={list.length} foot={`${matters} matters listed across ${new Set(list.map((s) => s.name)).size} courtrooms.`} />
      <Stat span={3} icon={CheckCircle2} label="Checked Against The List" value={`${checked} of ${list.length}`}
        chip={list.length && checked === list.length ? { dir: 'good', text: 'All Checked' } : undefined}
        foot="A registrar compares each sitting with the court's own list." />
      <Stat span={3} icon={Megaphone} label="Waiting To Publish" value={drafts.length} foot={drafts.length ? `${readyToPublish} checked and ready.` : 'Everything checked is already public.'} />
      <div className="s3 ct-publish">
        <div className="ct-weeknav">
          <button type="button" className="qx-icon" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft size={16} /></button>
          <span>Week of {dayName(week, 'short')}</span>
          <button type="button" className="qx-icon" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight size={16} /></button>
        </div>
        {canPublish ? (
          <button type="button" className="qx-btn ct-big" disabled={!readyToPublish || publish.isPending} onClick={() => publish.mutate()}>
            <Megaphone size={15} />Publish {readyToPublish || ''} Checked {readyToPublish === 1 ? 'Sitting' : 'Sittings'}
          </button>
        ) : <small>A registrar publishes the week.</small>}
        {publish.data ? <small>{publish.data.published} published. {publish.data.still_to_check ? `${publish.data.still_to_check} still to check.` : ''}</small> : null}
        {publish.isError ? <small className="bad">{errorText(publish.error)}</small> : null}
      </div>

      <Card span={open ? 7 : 12} title="Sittings" cap="Tick each one once it matches the paper list. A corrected file clears the tick on anything it changes.">
        {sittings.isLoading ? <div className="qx-skel" style={{ height: 240, borderRadius: 14 }} /> : null}
        {!sittings.isLoading && !list.length ? <div className="qx-empty">No sittings this week yet. Drop the week's list on the left, or wait for the connector.</div> : null}
        {days.map((d) => {
          const today = list.filter((s) => s.session_date === d);
          if (!today.length) return null;
          return (
            <div key={d} className="ct-day">
              <div className="ct-dayhead">{dayName(d)}<span>{today.length} sittings</span></div>
              {today.map((s) => (
                <div key={s.id} className={`ct-sitrow${open === s.id ? ' on' : ''}`} onClick={() => setOpen(open === s.id ? '' : s.id)}>
                  <span className="ct-time">{clock(s.starts_at)}</span>
                  <span className="ct-room">
                    <b>{s.name}</b>
                    <small>{s.venue_name && s.venue_name !== s.name ? s.venue_name.replace(`${s.name}, `, '') : s.branch_name}</small>
                  </span>
                  <span className="ct-judge">{s.presiding || <i>Judge Not Named</i>}</span>
                  <span className="ct-count">{s.cause_list_count} <small>matters</small></span>
                  <span className="ct-tags"><ModeTag mode={s.hearing_mode} />{s.status === 'draft' ? <span className="ct-tag dim">Draft</span> : <span className="ct-tag">Published</span>}</span>
                  <button type="button" className={`ct-check${s.checked_at ? ' on' : ''}`}
                    title={s.checked_at ? `Checked by ${s.checked_by_name || 'a registrar'}` : 'Mark As Checked'}
                    onClick={(e) => { e.stopPropagation(); check.mutate({ id: s.id, on: !s.checked_at }); }}>
                    <CheckCircle2 size={15} />{s.checked_at ? 'Checked' : 'Check'}
                  </button>
                </div>
              ))}
            </div>
          );
        })}
      </Card>

      {open ? (
        <Card span={5} title={detail.data ? `${detail.data.sitting.name}, ${dayName(detail.data.sitting.session_date, 'short')}` : 'Sitting'}
          cap={detail.data?.sitting.presiding || undefined}
          tools={<button type="button" className="qx-btn ghost" onClick={() => setOpen('')}>Close</button>}>
          {detail.data ? (
            <>
              {detail.data.sitting.venue_name ? <p className="ct-where"><MapPin size={13} />{detail.data.sitting.venue_name}</p> : null}
              <SittingEditor key={open} sitting={list.find((s) => s.id === open) || detail.data.sitting} />
              <div className="ct-mini">
                {detail.data.matters.map((m) => (
                  <div key={m.reference_key} className="ct-minirow">
                    <span className="ct-ref">{m.reference}</span>
                    <span className="ct-mtitle"><MatterTitle m={m} /><small>{[m.time ? clock(m.time) : null, m.hearing_type].filter(Boolean).join(' · ')}</small></span>
                    <Flags flags={m.flags.filter((f) => f !== 'restricted')} />
                  </div>
                ))}
              </div>
            </>
          ) : <div className="qx-skel" style={{ height: 200, borderRadius: 14 }} />}
        </Card>
      ) : null}

      <FeedDrop businessId={businessId} />
      <Card span={7} title="Before It Goes Public" cap="What the registry is checking for">
        <ul className="ct-list">
          <li><b>Every sitting is right.</b> Courtroom, judge, day and time match the paper list.</li>
          <li><b>Every matter is on it.</b> Anything missing can be added by hand on the Sessions screen.</li>
          <li><b>Video sittings have their link.</b> It is sent only to the people on that matter, when they are nearly up.</li>
          <li><b>Restricted matters show a number only.</b> Children and sexual offences are never named on any screen or message.</li>
        </ul>
      </Card>
    </div>
  );
}

/* ══════════════════════ Courtroom ══════════════════════ */

const OUTCOMES = ['disposed', 'continued', 'adjourned', 'stood_down'] as const;
const OUTCOME_LOOK: Record<(typeof OUTCOMES)[number], { hint: string; icon: typeof Gavel }> = {
  disposed: { hint: 'Dealt With Today', icon: CheckCircle2 },
  continued: { hint: 'To Its Next Step', icon: ArrowRight },
  adjourned: { hint: 'Could Not Go Ahead', icon: CalendarX },
  stood_down: { hint: 'Later Today', icon: Clock },
};

type Draft = { key: string; outcome: string; reason: string; nextDate: string; nextTime: string; note: string };
const blankDraft = (key: string): Draft => ({ key, outcome: '', reason: '', nextDate: '', nextTime: '', note: '' });

function draftReady(d: Draft, terms: Terms) {
  const def = d.outcome ? terms.outcomes[d.outcome] : null;
  return Boolean(d.outcome && (d.outcome === 'disposed' || d.outcome === 'stood_down' || d.reason) && (!def?.next_date || d.nextDate));
}

/** Present matters in the order the clerk should call them: the ones the
    Practice Directions put first, then the list's own order. */
function callOrder(matters: Matter[]) {
  const waiting = matters.filter((m) => m.ticket_id && ['present', 'stood_down'].includes(m.standing));
  const first = (m: Matter) => (m.call_first ? 0 : 1);
  return [...waiting].sort((a, b) => first(a) - first(b));
}

function since(from: string | null | undefined, now: number) {
  if (!from) return '—:—';
  const s = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function waitedMinutes(m: Matter) {
  if (!m.arrived_at || !m.called_at) return null;
  return Math.max(0, Math.round((new Date(m.called_at).getTime() - new Date(m.arrived_at).getTime()) / 60000));
}

/** True when this desk called the matter, or nobody has (a list with one desk). */
const calledHere = (m: Matter, me: string | null) => !m.called_by || !me || m.called_by === me;

function StageTags({ m }: { m: Matter }) {
  const flags = m.flags.filter((f) => FLAG_LABEL[f] && f !== 'restricted');
  return (
    <div className="ql-tags">
      {m.hearing_type ? <span className="ql-tag"><Gavel size={13} />{m.hearing_type}</span> : null}
      {m.time ? <span className="ql-tag"><Clock size={13} />Listed {clock(m.time)}</span> : null}
      {flags.map((f) => <span key={f} className="ql-tag">{FLAG_LABEL[f]}</span>)}
      {m.restricted ? <span className="ql-tag"><Lock size={13} />Restricted</span> : null}
      {m.stood_down_times ? <span className="ql-tag">Stood down {m.stood_down_times}× today</span> : null}
      {m.earlier_adjournments ? <span className="ql-tag">{m.earlier_adjournments} earlier adjournment{m.earlier_adjournments === 1 ? '' : 's'}</span> : null}
    </div>
  );
}

function StageTitle({ m }: { m: Matter }) {
  return m.restricted
    ? <div className="ql-who ct-stagewho"><Lock size={16} />Restricted. Case number only.</div>
    : <div className="ql-who">{m.title || 'Title Not On The List'}</div>;
}

/* How the hearing ended, on the desk itself: the court's version of the
   counter's Complete step. */
/* The reasons this court actually records come first, most used first; the
   rest of the Judiciary's list is one tap away. A court with no history yet
   sees the whole list. */
function reasonsInUse(terms: Terms, outcome: string, all: boolean) {
  const used = terms.used?.[outcome] || {};
  const list = (terms.reasons[outcome] || []).map((r, i) => ({ r, i, n: used[r.value] || 0 }));
  const anyUsed = list.some((x) => x.n > 0);
  const shown = list.filter((x) => all || !anyUsed || x.n > 0).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.r);
  return { shown, hidden: list.length - shown.length };
}

function DeskOutcome({ terms, draft, onChange, timed }: { terms: Terms; draft: Draft; onChange: (d: Draft) => void; timed: boolean }) {
  const [all, setAll] = useState(false);
  const def = draft.outcome ? terms.outcomes[draft.outcome] : null;
  const { shown: reasons, hidden } = draft.outcome ? reasonsInUse(terms, draft.outcome, all) : { shown: [], hidden: 0 };
  const grouped = draft.outcome === 'adjourned'
    ? Object.entries(terms.groups).map(([g, label]) => ({ label, items: reasons.filter((r) => r.group === g) })).filter((g) => g.items.length)
    : [{ label: '', items: reasons }];
  return (
    <div className="ql-incomplete ql-transfer ct-deskout">
      <div className="ql-incomplete-head">
        <span className="ql-incomplete-badge"><Gavel size={16} /></span>
        <div>
          <b>How Did It End?</b>
          <small>In the Judiciary&apos;s own terms. Adjournment reasons are the Statistics Unit&apos;s categories.</small>
        </div>
      </div>
      <div className="ql-reasons">
        {OUTCOMES.map((o) => {
          const Icon = OUTCOME_LOOK[o].icon;
          const on = draft.outcome === o;
          return (
            <button key={o} type="button" className={on ? 'on' : ''} aria-pressed={on}
              onClick={() => { setAll(false); onChange({ ...draft, outcome: o, reason: '' }); }}>
              <span className="ic"><Icon size={17} /></span>
              <span className="tx"><b>{terms.outcomes[o]?.label || o}</b><small>{OUTCOME_LOOK[o].hint}</small></span>
              <span className="tick">{on ? <Check size={12} /> : null}</span>
            </button>
          );
        })}
      </div>
      {reasons.length ? (
        <div className="ct-deskreasons">
          {grouped.map((g) => (
            <div key={g.label || 'all'}>
              {g.label ? <small className="ct-glabel">{g.label}</small> : null}
              <div className="ct-chips">
                {g.items.map((r) => (
                  <button key={r.value} type="button" className={`ct-chip${draft.reason === r.value ? ' on' : ''}`}
                    aria-pressed={draft.reason === r.value} onClick={() => onChange({ ...draft, reason: r.value })}>{titleCase(r.label)}</button>
                ))}
              </div>
            </div>
          ))}
          {hidden ? <button type="button" className="ct-chip" onClick={() => setAll(true)}>{`${hidden} More Reasons`}</button> : null}
        </div>
      ) : null}
      {def?.next_date ? (
        <div className="ct-nextdate">
          <label>Next Date<input type="date" className="ct-input" min={addDays(todayISO(), 1)} value={draft.nextDate} onChange={(e) => onChange({ ...draft, nextDate: e.target.value })} /></label>
          {timed ? <label>Time<input type="time" className="ct-input" value={draft.nextTime} onChange={(e) => onChange({ ...draft, nextTime: e.target.value })} /></label> : null}
          <small>The court user is told before they leave, and put on that sitting&apos;s list.</small>
        </div>
      ) : null}
      {draft.outcome ? (
        <input className="ct-input" value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })}
          placeholder="Note for the file (staff only, never sent)" maxLength={400} />
      ) : null}
    </div>
  );
}

/* The courtroom clerk's desk: the Live Line station, worded for a courtroom.
   Free → Call. Called → Matter In Court, Call Again, or Not Here (stood down).
   In court → how it ended. */
function ClerkDesk({ sitting, matters, terms, me, room }: {
  sitting: SittingDetail['sitting']; matters: Matter[]; terms?: Terms;
  /** The clerk at this desk, and their courtroom: where several courtrooms call
      from one line, each desk holds only the matter it called. */
  me: string | null; room: string | null;
}) {
  const qc = useQueryClient();
  const current = matters.find((m) => m.standing === 'being_heard' && calledHere(m, me))
    || matters.find((m) => m.standing === 'called' && calledHere(m, me));
  const stage: 'idle' | 'called' | 'in_court' = current?.standing === 'being_heard' ? 'in_court' : current ? 'called' : 'idle';
  const queue = callOrder(matters);
  const next = queue[0];
  const after = stage === 'idle' ? queue[1] : queue[0];
  const behind = stage === 'idle' ? Math.max(0, queue.length - 2) : Math.max(0, queue.length - 1);
  const sharedRoom = room && room !== sitting.name ? room : null;
  const dealt = matters.filter((m) => ['disposed', 'continued', 'adjourned'].includes(m.standing) && (!sharedRoom || m.courtroom === sharedRoom)).length;
  const now = useNow(1000).getTime();
  const [held, setDraft] = useState<Draft>(blankDraft(''));
  const draft = held.key === current?.reference_key ? held : blankDraft(current?.reference_key || '');
  const [error, setError] = useState('');

  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(''),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['court-sitting', sitting.id] }),
    onError: (e) => setError(errorText(e)),
  });
  const busy = act.isPending;
  const call = (ticketId: string) => act.mutate(() => api.put(`/tickets/${ticketId}/status`, { new_status: 'called' }));
  const id = current?.ticket_id || '';
  const def = draft.outcome && terms ? terms.outcomes[draft.outcome] : null;
  const record = () => act.mutate(() => api.post(`/hearings/tickets/${id}/outcome`, {
    outcome: draft.outcome,
    reason: draft.reason || undefined,
    next_date: def?.next_date ? draft.nextDate : undefined,
    next_time: def?.next_date && draft.nextTime ? draft.nextTime : undefined,
    note: draft.note.trim() || undefined,
  }));

  const shown = current || next;
  return (
    <div className="ql-station">
      <section className="ql-stage">
        <div className="ql-eyebrow">
          {stage === 'in_court' ? 'In Court Now' : stage === 'called' ? 'Called — Waiting For Them' : 'Your Courtroom Is Free'}
        </div>
        <div className="ql-big" {...spot('ticket')} style={shown ? undefined : { opacity: 0.45 }}>{shown ? shown.reference : '— —'}</div>
        {shown ? <StageTitle m={shown} /> : <div className="ql-who">Matters appear here as they check in</div>}
        {shown ? <StageTags m={shown} /> : null}
        <div className="ql-meta">
          {stage !== 'idle' && current && waitedMinutes(current) !== null ? <span><Users size={14} />Waited {waitedMinutes(current)} min before the call</span> : null}
          {stage === 'idle' && next?.waiting_minutes != null ? <span><Users size={14} />Here {mins(next.waiting_minutes)}</span> : null}
          <span><CheckCircle2 size={14} />{dealt} dealt with {sharedRoom ? `in ${sharedRoom} ` : ''}today</span>
          <span><MapPin size={14} />{sharedRoom ? `${sharedRoom} · ${sitting.name} Line` : sitting.name}{sitting.presiding ? ` · ${sitting.presiding}` : ''}</span>
        </div>

        <div className="ql-clocks" {...spot('timers')}>
          {stage === 'idle' ? (
            <>
              <div className="ql-clock"><b>{queue.length}</b><small>Here Now</small></div>
              <div className="ql-clock"><b>{matters.filter((m) => ['expected', 'not_arrived'].includes(m.standing)).length}</b><small>Not Arrived</small></div>
            </>
          ) : (
            <>
              <div className="ql-clock"><b>{since(current?.called_at, now)}</b><small>Since You Called</small></div>
              {stage === 'in_court' ? <div className="ql-clock"><b>{since(current?.in_court_at, now)}</b><small>This Hearing</small></div> : null}
            </>
          )}
        </div>

        {stage === 'in_court' && terms ? (
          <DeskOutcome terms={terms} draft={draft} onChange={setDraft} timed={matters.some((m) => m.time)} />
        ) : null}

        {after ? (
          <div className="ql-upnext">
            <span className="ql-eyebrow">Next Up</span>
            <div className="r">
              <span className="qx-av" style={{ background: 'rgba(255,255,255,.14)' }}><Scale size={15} /></span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b>{after.reference}</b>
                <small>{after.restricted ? 'Restricted. Case number only.' : after.title || after.hearing_type || 'Title Not On The List'}</small>
              </div>
              {after.waiting_minutes != null ? <span className="w">Here {mins(after.waiting_minutes)}</span> : null}
            </div>
            <small className="more">{behind ? `${behind} more after them` : 'Last One Waiting'}</small>
          </div>
        ) : null}

        {error ? <div className="ql-verifymsg bad" role="alert">{error}</div> : null}

        <div className="ql-acts" {...spot('actions')}>
          {stage === 'idle' ? (
            <button type="button" className="ql-btn primary" disabled={!next?.ticket_id || busy} aria-busy={busy}
              onClick={() => next?.ticket_id && call(next.ticket_id)}>
              <Megaphone size={18} />{busy ? 'Calling…' : next ? `Call ${next.reference}` : 'Nobody Waiting'}
            </button>
          ) : null}
          {stage === 'called' ? (
            <>
              <button type="button" className="ql-btn primary" disabled={busy}
                onClick={() => act.mutate(() => api.post(`/hearings/tickets/${id}/in-court`, {}))}>
                <Gavel size={18} />Matter In Court
              </button>
              <button type="button" className="ql-btn" disabled={busy}
                onClick={() => act.mutate(() => api.put(`/tickets/${id}/status`, { new_status: 'called', notes: 'Called again' }))}>
                <Bell size={17} />Call Again
              </button>
              <button type="button" className="ql-btn" disabled={busy}
                title="Stood down: they keep their place and can be called later today"
                onClick={() => act.mutate(() => api.post(`/hearings/tickets/${id}/outcome`, { outcome: 'stood_down' }))}>
                <SkipForward size={17} />Not Here · Stand Down
              </button>
            </>
          ) : null}
          {stage === 'in_court' ? (
            <button type="button" className="ql-btn primary" disabled={!terms || !draftReady(draft, terms) || busy} aria-busy={busy} onClick={record}>
              <CheckCircle2 size={18} />{busy ? 'Saving…' : def ? `Record ${def.label}` : 'Choose How It Ended'}
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function MatterRow({ m, action }: { m: Matter; action?: ReactNode }) {
  const st = STANDING[m.standing];
  return (
    <div className={`ct-mrow st-${m.standing}`}>
      <span className="ct-ref">{m.reference}<small>{m.ticket_number || ''}</small></span>
      <span className="ct-mtitle">
        <MatterTitle m={m} />
        <small>{[m.time ? clock(m.time) : null, m.hearing_type, m.earlier_adjournments ? `${m.earlier_adjournments} earlier adjournment${m.earlier_adjournments === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}</small>
      </span>
      <Flags flags={m.flags.filter((f) => f !== 'restricted')} />
      <span className="ct-wait">{m.waiting_minutes !== null ? <><Clock size={12} />{mins(m.waiting_minutes)}</> : m.outcome?.next_date ? `To ${dayName(m.outcome.next_date, 'short')}` : ''}</span>
      <Status kind={st.kind}>{st.label}{m.courtroom && ['being_heard', 'called'].includes(m.standing) ? ` · ${m.courtroom}` : ''}{m.outcome?.reason_label && m.standing === 'adjourned' ? `: ${titleCase(m.outcome.reason_label)}` : ''}</Status>
      {action || <span />}
    </div>
  );
}

/* A listed matter called in court with nobody there. Nobody checked in, so
   there is no ticket to close: the adjournment (a warrant, in a traffic court)
   is recorded against the matter on today's list. */
function NotAppeared({ sittingId, m, terms, onDone }: { sittingId: string; m: Matter; terms: Terms; onDone: () => void }) {
  const qc = useQueryClient();
  const used = terms.used?.adjourned || {};
  const reasons = (terms.reasons.adjourned || []).filter((r) => (terms.not_appearing || []).includes(r.value))
    .sort((a, b) => (used[b.value] || 0) - (used[a.value] || 0));
  const [reason, setReason] = useState(reasons[0]?.value || '');
  const [nextDate, setNextDate] = useState('');
  const save = useMutation({
    mutationFn: () => api.post(`/hearings/sittings/${sittingId}/not-appeared`, { reference_key: m.reference_key, reason, next_date: nextDate }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['court-sitting', sittingId] }); onDone(); },
  });
  return (
    <div className="ct-absent">
      <Pills label="Why" value={reason} onChange={setReason} options={reasons.map((r) => [r.value, titleCase(r.label)] as [string, string])} />
      <label className="ct-absentdate">Next Date
        <input type="date" className="ct-input" min={addDays(todayISO(), 1)} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
      </label>
      <button type="button" className="qx-btn" disabled={!reason || !nextDate || save.isPending} onClick={() => save.mutate()}>
        Record Adjourned
      </button>
      {save.isError ? <small className="ct-absenterr">{errorText(save.error)}</small> : null}
    </div>
  );
}

/* One courtroom. The courtroom clerk runs it from the desk; everyone else
   (supervisor, Court Administrator, the Division) watches the same order and
   can change nothing in it. */
function Courtroom({ businessId, branchId, canCall, serviceId }: { businessId: string; branchId?: string | null; canCall: boolean; serviceId?: string | null }) {
  const qc = useQueryClient();
  const { roles } = useSectorTerms();
  const today = todayISO();
  const sittings = useSittings(businessId, branchId, today, today);
  const live = (sittings.data || []).filter((s) => !['draft', 'cancelled'].includes(s.status));
  const mine = canCall && serviceId ? live.filter((s) => s.service_id === serviceId) : [];
  const choices = mine.length ? mine : live;
  const [chosen, setChosen] = useState('');
  const id = choices.some((s) => s.id === chosen) ? chosen : choices[0]?.id || '';
  const detail = useSittingDetail(id, true);
  const terms = useQuery({ queryKey: ['hearing-terms'], queryFn: () => api.get<Terms>('/hearings/terms'), staleTime: Infinity, enabled: canCall });
  const { admin } = useAdminAuth();
  const me = canCall ? admin?.staffRecord?.id || null : null;
  const shift = useQuery({
    queryKey: ['my-shift'],
    queryFn: () => api.get<{ shift: { counter_label: string | null } | null }>('/staff/me/shift'),
    enabled: canCall,
  });
  const room = shift.data?.shift?.counter_label || admin?.staffRecord?.counter_label || null;

  const matters = detail.data?.matters || [];
  const inCourt = matters.filter((m) => ['being_heard', 'called'].includes(m.standing) && calledHere(m, me));
  const waiting = callOrder(matters);
  const free = !inCourt.length;
  const call = useMutation({
    mutationFn: (ticketId: string) => api.put(`/tickets/${ticketId}/status`, { new_status: 'called' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['court-sitting', id] }),
  });
  const [absent, setAbsent] = useState('');

  const actionFor = (m: Matter) => {
    if (!canCall) return undefined;
    if (m.ticket_id && ['present', 'stood_down'].includes(m.standing)) {
      return (
        <button type="button" className="qx-btn ghost" disabled={!free || call.isPending}
          title={free ? 'Call this matter out of turn' : 'Record how the matter in court ended first'}
          onClick={() => call.mutate(m.ticket_id as string)}>Call</button>
      );
    }
    if (!m.ticket_id && ['expected', 'not_arrived'].includes(m.standing)) {
      return (
        <button type="button" className="qx-btn ghost" aria-expanded={absent === m.reference_key}
          title="Called in court and nobody answered" onClick={() => setAbsent(absent === m.reference_key ? '' : m.reference_key)}>
          Did Not Appear
        </button>
      );
    }
    return undefined;
  };
  const section = (title: string, list: Matter[], empty?: string) => (list.length || empty ? (
    <div className="ct-section">
      <div className="ct-sechead">{title}<span>{list.length}</span></div>
      {list.length ? list.map((m) => (
        <Fragment key={m.reference_key}>
          <MatterRow m={m} action={actionFor(m)} />
          {absent === m.reference_key && s && terms.data ? (
            <NotAppeared sittingId={s.id} m={m} terms={terms.data} onDone={() => setAbsent('')} />
          ) : null}
        </Fragment>
      )) : <div className="qx-empty">{empty}</div>}
    </div>
  ) : null);

  if (!sittings.isLoading && !live.length) {
    return <div className="qx-grid"><Card span={12} title="No Sittings Today"><div className="qx-empty">There is nothing published for today at this court. Sittings appear here once the week is checked and published.</div></Card></div>;
  }
  const s = detail.data?.sitting;
  const t = detail.data?.totals;

  return (
    <div className="qx-grid">
      <div className="s12 ct-roombar">
        {choices.length > 1 ? <SittingPicker sittings={choices} value={id} onChange={setChosen} /> : null}
        {s ? (
          <>
            <span className="ct-where"><MapPin size={13} />{s.venue_name || s.name}</span>
            {s.presiding ? <span className="ct-where"><Scale size={13} />{s.presiding}</span> : null}
            <ModeTag mode={s.hearing_mode} />
          </>
        ) : null}
        <span style={{ flex: 1 }} />
        {!canCall ? <span className="ct-tag dim"><Eye size={11} />Watching. The {roles.line_staff} calls and records.</span> : null}
      </div>
      {call.isError ? <div className="s12"><Note icon={AlertTriangle} tone="bad" title="The Matter Was Not Called" body={errorText(call.error)} /></div> : null}

      {canCall && s ? (
        <div className="s12"><ClerkDesk sitting={s} matters={matters} terms={terms.data} me={me} room={room} /></div>
      ) : (
        <>
          <Stat span={3} icon={Users} label="Listed" value={t?.listed ?? '—'} foot={`${t ? t.disposed + t.continued + t.adjourned : 0} dealt with so far.`} />
          <Stat span={3} icon={CheckCircle2} label="Here Now" value={t?.present ?? '—'} foot="Checked in and waiting, or in court." />
          <Stat span={3} icon={Clock} label="Not Arrived" value={t?.not_arrived ?? '—'} foot="On the list, not checked in yet." />
          <Stat span={3} icon={Timer} label="Longest Wait" value={mins(Math.max(0, ...waiting.map((m) => m.waiting_minutes || 0)))} foot="Since they checked in." />
        </>
      )}

      <Card span={12} title="Running Order" cap="Present matters in the order they will be called; priority matters first.">
        {inCourt.length ? section('In Court', inCourt) : null}
        {section('Waiting', waiting, 'Nobody is waiting.')}
        {section('Not Arrived', matters.filter((m) => ['expected', 'not_arrived'].includes(m.standing)))}
        {section('Dealt With', matters.filter((m) => ['disposed', 'continued', 'adjourned', 'absent', 'left'].includes(m.standing)))}
      </Card>
    </div>
  );
}

/* ══════════════════════ Floor ══════════════════════ */

type FloorRoom = {
  id: string; sitting_id: string; room: string; line: string; shared_line: boolean; clerk: string | null; presiding: string | null; venue: string | null; mode: string; status: string;
  starts_at: string | null; branch_name: string | null; listed: number; arrived: number; waiting: number;
  in_court: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number | null;
  avg_wait_to_call_minutes: number | null; now_hearing: string | null;
};

function Floor({ businessId, branchId, canFlag }: { businessId: string; branchId?: string | null; canFlag: boolean }) {
  const [open, setOpen] = useState('');
  const floor = useQuery({
    queryKey: ['court-floor', businessId, branchId],
    queryFn: () => api.get<{ totals: { courtrooms: number; listed: number; arrived: number; waiting: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number }; rooms: FloorRoom[] }>(
      `/hearings/floor?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId),
    refetchInterval: 15_000,
  });
  const t = floor.data?.totals;
  const rooms = floor.data?.rooms || [];
  const worst = [...rooms].sort((a, b) => (b.longest_wait_minutes || 0) - (a.longest_wait_minutes || 0))[0];
  const worstAt = worst ? (worst.shared_line ? `On the ${worst.line} line` : `In ${worst.room}`) : '';
  if (open) {
    return (
      <>
        <div style={{ marginBottom: 14 }}>
          <button type="button" className="qx-btn ghost" onClick={() => setOpen('')}><ChevronLeft size={14} />Every Courtroom</button>
        </div>
        <BenchList businessId={businessId} branchId={branchId} canFlag={canFlag} sittingId={open} />
      </>
    );
  }
  return (
    <div className="qx-grid">
      <Stat span={3} icon={Gavel} label="Courtrooms Sitting" value={t?.courtrooms ?? '—'} foot={`${t?.listed ?? 0} matters listed today.`} />
      <Stat span={3} icon={Users} label="In The Building" value={t?.arrived ?? '—'} foot={`${t?.waiting ?? 0} waiting to be called.`} />
      <Stat span={3} icon={Clock} label="Not Arrived" value={t?.not_arrived ?? '—'} foot="Listed today, not checked in." />
      <Stat span={3} icon={Timer} label="Longest Wait" value={mins(t?.longest_wait_minutes ?? null)}
        chip={worst && (worst.longest_wait_minutes || 0) > 90 ? { dir: 'bad', text: worst.shared_line ? worst.line : worst.room } : undefined}
        foot={worst?.longest_wait_minutes ? `${worstAt}.` : 'Nobody is waiting.'} />
      {rooms.map((r) => r.shared_line ? <SharedRoomCard key={r.id} r={r} onOpen={() => setOpen(r.sitting_id)} /> : (() => {
        const pct = r.listed ? Math.round((r.dealt_with / r.listed) * 100) : 0;
        const long = (r.longest_wait_minutes || 0) > 90;
        return (
          <div key={r.id} className={`s4 ct-roomcard${long ? ' long' : ''}`} role="button" tabIndex={0}
            title={`Open ${r.room}'s list`} onClick={() => setOpen(r.sitting_id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(r.sitting_id); } }}>
            <div className="ct-rchead">
              <b>{r.room}</b>
              <ModeTag mode={r.mode} />
            </div>
            <small className="ct-rcwhere">{r.venue ? r.venue.replace(`${r.room}, `, '') : r.branch_name}{r.presiding ? ` · ${r.presiding}` : ''}</small>
            <div className="ct-rcnow">{r.now_hearing ? <><Gavel size={12} />Hearing {r.now_hearing}</> : <span className="dim">Between Matters</span>}</div>
            <div className="ct-rcnums">
              <div><b>{r.waiting}</b><small>Waiting</small></div>
              <div className={long ? 'bad' : ''}><b>{mins(r.longest_wait_minutes)}</b><small>Longest Wait</small></div>
              <div><b>{r.not_arrived}</b><small>Not Arrived</small></div>
            </div>
            <div className="ct-bar"><i style={{ width: `${pct}%` }} /></div>
            <small className="ct-rcfoot">{r.dealt_with} of {r.listed} dealt with{r.avg_wait_to_call_minutes !== null ? ` · called after ${mins(r.avg_wait_to_call_minutes)} on average` : ''}</small>
          </div>
        );
      })())}
      {!floor.isLoading && !rooms.length ? <Card span={12} title="No Courtrooms Sitting"><div className="qx-empty">Nothing is published for today.</div></Card> : null}
    </div>
  );
}

/* One courtroom of several calling from one line: who is at its desk, who is
   before it, and what it has done. The line's waiting is on the cards above,
   once, never repeated as if this courtroom owned it. */
function SharedRoomCard({ r, onOpen }: { r: FloorRoom; onOpen: () => void }) {
  return (
    <div className="s4 ct-roomcard" role="button" tabIndex={0} title={`Open the ${r.line} list`} onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}>
      <div className="ct-rchead">
        <b>{r.room}</b>
        <ModeTag mode={r.mode} />
      </div>
      <small className="ct-rcwhere">{r.clerk ? `Clerk ${r.clerk}` : 'No clerk at the desk today'}</small>
      <div className="ct-rcnow">{r.now_hearing ? <><Gavel size={12} />Hearing {r.now_hearing}</> : <span className="dim">Between Matters</span>}</div>
      <div className="ct-rcnums">
        <div><b>{r.in_court}</b><small>Before It</small></div>
        <div><b>{r.dealt_with}</b><small>Dealt With</small></div>
        <div><b>{mins(r.avg_wait_to_call_minutes)}</b><small>Called After</small></div>
      </div>
      <small className="ct-rcfoot">Calls from the {r.line} line, {r.waiting} waiting</small>
    </div>
  );
}

/* ══════════════════════ Bench List ══════════════════════ */

type Appearance = {
  session_id: string; date: string; room: string; presiding: string | null; state: string; hearing_type: string | null;
  arrived_at: string | null; waited_minutes: number | null; clerk: string | null;
  outcome: { outcome: string; reason_label: string | null; next_date: string | null } | null;
};
const APPEARANCE_STATE: Record<string, string> = {
  disposed: 'Disposed Of', continued: 'Next Stage', adjourned: 'Adjourned', attended: 'Attended', absent: 'Did Not Attend',
};

/* One matter, opened: is the person here, who is hearing it, and every time it
   has been before the court. */
function MatterDetail({ m, sitting, businessId }: { m: Matter; sitting: SittingDetail['sitting']; businessId: string }) {
  const history = useQuery({
    queryKey: ['court-matter', businessId, m.reference_key],
    queryFn: () => api.get<{ appearances: Appearance[] }>(`/hearings/matters?business_id=${businessId}&reference=${encodeURIComponent(m.reference)}`),
    staleTime: 60_000,
  });
  const earlier = (history.data?.appearances || []).filter((a) => a.session_id !== sitting.id && a.date < todayISO());
  const here = ['being_heard', 'called', 'present', 'stood_down'].includes(m.standing);
  const facts: Array<[string, ReactNode]> = [
    ['Here', here || m.arrived_at
      ? `Checked in at ${timeOf(m.arrived_at)}${m.checked_in_via && VIA[m.checked_in_via] ? `, ${VIA[m.checked_in_via]}` : ''}`
      : 'Not checked in yet'],
    ['Now', STANDING[m.standing].label + (m.standing === 'present' && m.waiting_minutes != null ? `, waiting ${mins(m.waiting_minutes)}` : '')],
    ['Before', sitting.presiding || 'Not on the list'],
    ['Courtroom', sitting.venue_name || sitting.name],
    ['Listed', [m.time ? clock(m.time) : 'For the day', m.hearing_type].filter(Boolean).join(' · ')],
    ['Ticket', m.ticket_number || 'None yet'],
  ];
  return (
    <div className="ct-mdetail">
      <dl className="ct-facts">
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <div className="ct-sechead">Earlier Appearances<span>{earlier.length}</span></div>
      {history.isLoading ? <div className="qx-empty">Loading…</div> : null}
      {!history.isLoading && !earlier.length ? <div className="qx-empty">This is its first time before the court.</div> : null}
      {[...earlier].reverse().map((a) => (
        <div key={a.session_id} className="ct-approw">
          <span className="ct-time">{dayName(a.date, 'short')}</span>
          <span className="ct-mtitle">
            <b>{a.outcome ? APPEARANCE_STATE[a.outcome.outcome] : APPEARANCE_STATE[a.state] || a.state}{a.outcome?.reason_label ? `: ${titleCase(a.outcome.reason_label)}` : ''}</b>
            <small>{[a.room, a.hearing_type, a.outcome?.next_date ? `to ${dayName(a.outcome.next_date, 'short')}` : null].filter(Boolean).join(' · ')}</small>
          </span>
          <span className="ct-people"><Scale size={12} />{a.presiding || '—'}</span>
          <span className="ct-people"><Users size={12} />{a.clerk || '—'}</span>
        </div>
      ))}
    </div>
  );
}

function BenchList({ businessId, branchId, canFlag, serviceId, sittingId }: {
  businessId: string; branchId?: string | null; canFlag: boolean; serviceId?: string | null;
  /** Opened from a courtroom on the floor: start on that sitting. */
  sittingId?: string;
}) {
  const qc = useQueryClient();
  const today = todayISO();
  const sittings = useSittings(businessId, branchId, today, today);
  const live = (sittings.data || []).filter((s) => !['draft', 'cancelled'].includes(s.status));
  const mine = serviceId ? live.filter((s) => s.service_id === serviceId) : [];
  const choices = mine.length ? mine : live;
  const [chosen, setChosen] = useState(sittingId || '');
  const id = choices.some((s) => s.id === chosen) ? chosen : choices[0]?.id || '';
  const detail = useSittingDetail(id, true);
  const [open, setOpen] = useState('');
  const flag = useMutation({
    mutationFn: ({ key, flags }: { key: string; flags: string[] }) => api.patch(`/hearings/sittings/${id}/matters/${encodeURIComponent(key)}/flags`, { priority_flags: flags }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['court-sitting', id] }),
  });
  const matters = useMemo(() => {
    const list = [...(detail.data?.matters || [])];
    const pri = (m: Matter) => (m.call_first ? 0 : 1);
    const here = (m: Matter) => (['being_heard', 'called', 'present', 'stood_down'].includes(m.standing) ? 0 : ['expected', 'not_arrived'].includes(m.standing) ? 1 : 2);
    return list.sort((a, b) => here(a) - here(b) || pri(a) - pri(b) || String(a.time || '99').localeCompare(String(b.time || '99')));
  }, [detail.data]);
  const s = detail.data?.sitting;
  const priorityCount = matters.filter((m) => m.call_first && !['disposed', 'continued', 'adjourned'].includes(m.standing)).length;
  const here = matters.filter((m) => ['being_heard', 'called', 'present', 'stood_down'].includes(m.standing)).length;
  const remaining = matters.filter((m) => !['disposed', 'continued', 'adjourned', 'absent', 'left'].includes(m.standing)).length;

  return (
    <div className="qx-grid">
      <div className="s12 ct-roombar">
        {choices.length > 1 ? <SittingPicker sittings={choices} value={id} onChange={setChosen} /> : null}
        {s ? <span className="ct-where"><Scale size={13} />{s.presiding || 'Presiding Judge'}</span> : null}
        {s ? <span className="ct-where"><MapPin size={13} />{s.venue_name || s.name}</span> : null}
        <span style={{ flex: 1 }} />
        <span className="ct-tag"><Lock size={11} />Read Only</span>
      </div>
      <Stat span={3} icon={Users} label="Present Before The Court" value={`${here} of ${matters.length}`} foot="Checked in and waiting to be called." />
      <Stat span={3} icon={Gavel} label="Matters Remaining" value={remaining} foot="Listed today and not yet dealt with." />
      <Stat span={3} icon={AlertTriangle} label="To Take First" value={priorityCount} foot="Aged 70 and over, minors, custody pleas (Practice Directions 4 and 18 of 2021)." />
      <Stat span={3} icon={Clock} label="Not Arrived" value={matters.filter((m) => ['expected', 'not_arrived'].includes(m.standing)).length} foot="Listed, not in the building." />
      <Card span={12} title="Today's List" cap="In the order the court may take them. Open a matter for who is here, who is hearing it, and its earlier appearances.">
        <div className="ct-bench">
          {matters.map((m) => {
            const st = STANDING[m.standing];
            const isPri = m.call_first;
            const isOpen = open === m.reference_key;
            const toggle = () => setOpen(isOpen ? '' : m.reference_key);
            return (
              <div key={m.reference_key} className={`ct-bitem${isOpen ? ' open' : ''}`}>
                <div className={`ct-brow${isPri ? ' pri' : ''}`} role="button" tabIndex={0} aria-expanded={isOpen}
                  onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
                  <span className="ct-ref">{m.reference}</span>
                  <span className="ct-mtitle"><MatterTitle m={m} /><small>{[m.time ? clock(m.time) : null, m.hearing_type].filter(Boolean).join(' · ')}</small></span>
                  <Flags flags={m.flags.filter((f) => f !== 'restricted')} />
                  {canFlag && !m.restricted ? (
                    <span className="ct-flagset">
                      {['aged_70_plus', 'minor', 'custody_plea'].map((f) => {
                        const on = m.priority_flags.includes(f);
                        return (
                          <button key={f} type="button" className={`ct-chip sm${on ? ' on' : ''}`}
                            onClick={(e) => { e.stopPropagation(); flag.mutate({ key: m.reference_key, flags: on ? m.priority_flags.filter((x) => x !== f) : [...m.priority_flags, f] }); }}>
                            {FLAG_LABEL[f]}
                          </button>
                        );
                      })}
                    </span>
                  ) : <span />}
                  <Status kind={st.kind}>{st.label}</Status>
                  <ChevronDown size={15} className="ct-caret" />
                </div>
                {isOpen && s ? <MatterDetail m={m} sitting={s} businessId={businessId} /> : null}
              </div>
            );
          })}
          {!matters.length ? <div className="qx-empty">No matters listed.</div> : null}
        </div>
      </Card>
    </div>
  );
}

/* ══════════════════════ Statistics ══════════════════════ */

type Stats = {
  outcomes: { disposed: number; continued: number; adjourned: number; stood_down: number };
  hearing_date_certainty: number | null;
  listed: number; attended: number; absent: number;
  adjournment_reasons: Array<{ reason: string; label: string; group: string; count: number }>;
  adjournment_groups: Array<{ group: string; label: string; count: number }>;
  wait_to_call: { average_minutes: number | null; by_room_day: Array<{ room: string; day: string; total_minutes: number; called: number }> };
};

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Courtrooms down the side, the period's parts across: weekdays over 7 days,
 *  Week 1 to 4 over 30, Month 1 to 3 over 90. Each cell is the average wait. */
function waitGrid(rows: Stats['wait_to_call']['by_room_day'], period: string, from: string) {
  const daysIn = (day: string) => Math.round((Date.parse(day) - Date.parse(from)) / 86400000);
  const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weekend = rows.some((r) => weekday(r.day) > 4);
  const cols = period === '7' ? WEEKDAYS.slice(0, weekend ? 7 : 5)
    : period === '30' ? ['Week 1', 'Week 2', 'Week 3', 'Week 4']
    : ['Month 1', 'Month 2', 'Month 3'];
  const col = (day: string) => (period === '7' ? weekday(day)
    : Math.min(cols.length - 1, Math.floor(daysIn(day) / (period === '30' ? 7 : 30))));
  const rooms = [...new Set(rows.map((r) => r.room))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const sums = rooms.map(() => cols.map(() => ({ total: 0, called: 0 })));
  for (const r of rows) {
    const cell = sums[rooms.indexOf(r.room)][col(r.day)];
    cell.total += r.total_minutes;
    cell.called += r.called;
  }
  const avg = sums.map((row) => row.map((c) => (c.called ? Math.round(c.total / c.called) : null)));
  const max = Math.max(1, ...avg.flat().map((v) => v ?? 0));
  return {
    rooms, cols,
    data: avg.map((row) => row.map((v) => (v ?? 0) / max)),
    display: avg.map((row) => row.map((v) => (v === null ? '—' : v))),
  };
}

function Statistics({ businessId, branchId }: { businessId: string; branchId?: string | null }) {
  const [period, setPeriod] = useState('30');
  const to = todayISO();
  const from = addDays(to, -Number(period) + 1);
  const stats = useQuery({
    queryKey: ['court-stats', businessId, branchId, from, to],
    queryFn: () => api.get<Stats>(`/hearings/stats?business_id=${businessId}&from=${from}&to=${to}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId),
  });
  const d = stats.data;
  const totalAdj = d?.adjournment_groups.reduce((a, g) => a + g.count, 0) || 0;
  const maxReason = Math.max(1, ...(d?.adjournment_reasons.map((r) => r.count) || [1]));
  const waits = d ? waitGrid(d.wait_to_call.by_room_day, period, from) : null;
  const nonAppearance = d && d.listed ? Math.round((d.absent / d.listed) * 1000) / 10 : null;

  return (
    <div className="qx-grid">
      <div className="s12 ct-roombar">
        <Pills value={period} onChange={setPeriod} options={[['7', '7 Days'], ['30', '30 Days'], ['90', '90 Days']]} />
        <span className="ct-where">Counted as each hearing ends. Nobody re-keys anything for the annual report.</span>
      </div>
      <Stat span={3} icon={CalendarCheck} label="Hearing Date Certainty" value={d?.hearing_date_certainty ?? '—'} unit={d?.hearing_date_certainty !== null && d ? '%' : undefined}
        foot="Hearings due to go ahead that did (disposed of or moved to the next stage)." />
      <Stat span={3} icon={Users} label="Did Not Attend" value={nonAppearance ?? '—'} unit={nonAppearance !== null ? '%' : undefined}
        foot={d ? `${d.absent} of ${d.listed} listed matters had nobody check in.` : ''} />
      <Stat span={3} icon={Timer} label="Check-In To Called" value={mins(d?.wait_to_call.average_minutes ?? null)} foot="Average wait in the building before the matter was called." />
      <Stat span={3} icon={Gavel} label="Adjourned" value={d?.outcomes.adjourned ?? '—'}
        foot={d ? `${d.outcomes.disposed} disposed of, ${d.outcomes.continued} to their next stage.` : ''} />

      <Card span={7} title="Why Matters Were Adjourned" cap="The Statistics Unit's categories, grouped by what could have changed them">
        <div className="ct-groups">
          {d?.adjournment_groups.map((g) => (
            <div key={g.group} className={`ct-group${g.group === 'attendance' ? ' lead' : ''}`}>
              <b>{totalAdj ? Math.round((g.count / totalAdj) * 100) : 0}%</b>
              <small>{g.label}</small>
            </div>
          ))}
        </div>
        <div className="ct-bars">
          {d?.adjournment_reasons.map((r) => (
            <div key={r.reason} className="ct-barrow">
              <span>{titleCase(r.label)}</span>
              <div className="ct-bar"><i className={r.group === 'attendance' ? 'lead' : ''} style={{ width: `${(r.count / maxReason) * 100}%` }} /></div>
              <b>{r.count}</b>
            </div>
          ))}
          {d && !d.adjournment_reasons.length ? <div className="qx-empty">No adjournments recorded in this period.</div> : null}
        </div>
      </Card>
      <Card span={5} title="Wait From Check-In To Being Called" cap="Average minutes in the building before the matter was called, by courtroom">
        {waits && waits.rooms.length
          ? <Heatmap rowLabels={waits.rooms} colLabels={waits.cols} data={waits.data} display={waits.display} unit="" scale={['Shorter', 'Longer']} />
          : null}
        {waits && !waits.rooms.length ? <div className="qx-empty">No matters called in this period.</div> : null}
      </Card>
    </div>
  );
}

/* ══════════════════════ shell ══════════════════════ */

/** One court view, as one sidebar item draws it (courtNav.ts says which). */
export function CourtsTab({ role, view, businessId, branchId, serviceId }: {
  role: CourtsRole; view: CourtsView; businessId?: string | null; branchId?: string | null;
  /** The clerk's own courtroom: their desk opens on it. */
  serviceId?: string | null;
}) {
  const { canPublish, canCall, canFlag } = COURT_PERMS[role];
  if (!businessId) return <div className="qx-empty">Loading your organisation…</div>;
  return (
    <div className="ct-wrap" key={view}>
      {view === 'week' ? <WeekCheck businessId={businessId} branchId={branchId} canPublish={canPublish} />
        : view === 'courtroom' ? <Courtroom businessId={businessId} branchId={branchId} canCall={canCall} serviceId={serviceId} />
          : view === 'floor' ? <Floor businessId={businessId} branchId={branchId} canFlag={canFlag} />
            : view === 'bench' ? <BenchList businessId={businessId} branchId={branchId} canFlag={canFlag} serviceId={serviceId} />
              : view === 'history' ? <CourtMatters businessId={businessId} branchId={branchId} serviceId={serviceId} canWatch={role !== 'line_staff'} />
                : view === 'day' ? <CourtEndOfDay businessId={businessId} branchId={branchId} />
                  : <Statistics businessId={businessId} branchId={branchId} />}
    </div>
  );
}
