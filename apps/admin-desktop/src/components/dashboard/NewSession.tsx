/**
 * NewSession — setting up a day outside the ordinary, led by what kind of day
 * it is. Each kind asks only for what it needs (sessionKinds.ts), and the right
 * column shows what the public will see while the form is filled in.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Check, FileUp, Plus, X } from 'lucide-react';
import api from '@/lib/apiClient';
import { Card, Note } from '@/design/ui';
import { useSectorTerms, lower } from '@/hooks/useSectorTerms';
import {
  KIND_COPY, KIND_ORDER, LEADS, LIST_FILE, LIST_FILE_HINT, announceFrom, appointmentCount, clockWords,
  dateWords, extraHoursNotice, howItRuns, joinNames, listSummary, localStamp, minutesOf, parseList,
  type Lead, type SessionKind,
} from './sessionKinds';

export type Named = { id: string; name: string; address?: string | null };

type Who = 'anyone' | 'list';

const pad = (n: number) => String(n).padStart(2, '0');
const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nextSaturday = () => {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
  return isoDate(d);
};
const plusMinutes = (hhmm: string, add: number) => {
  const m = (minutesOf(hhmm) ?? 0) + add;
  return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
};

function Seg<T extends string>({ value, options, onChange, label }: {
  value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="qx-seg" role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  );
}

function Step({ n, title, help, children }: { n: number; title: string; help?: string; children: ReactNode }) {
  return (
    <Card title={<span className="qx-ns-q"><span className="qx-ns-n">{n}</span>{title}</span>} cap={help}>
      {children}
    </Card>
  );
}

/** Paste or choose a file; says what it read before anything is saved. */
function ListInput({ raw, onRaw, hint, placeholder }: {
  raw: string; onRaw: (v: string) => void; hint: string; placeholder: string;
}) {
  const [fileError, setFileError] = useState('');
  const [fileName, setFileName] = useState('');
  const entries = useMemo(() => parseList(raw), [raw]);
  const choose = async (file: File | undefined) => {
    setFileError('');
    if (!file) return;
    if (!LIST_FILE.test(file.name)) { setFileError(LIST_FILE_HINT); return; }
    setFileName(file.name);
    onRaw(await file.text());
  };
  return (
    <div className="qx-ns-list">
      <div className="qx-ns-drop">
        <FileUp aria-hidden="true" />
        <div>
          <b>{fileName && entries.length ? `${fileName} · ${entries.length} ${entries.length === 1 ? 'person' : 'people'}` : 'Load The List'}</b>
          <small>{hint}</small>
        </div>
        <label className="qx-btn ghost">
          {fileName ? 'Choose Another File' : 'Choose A File'}
          <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden
            onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
      <textarea className="qx-textarea" rows={4} spellCheck={false} value={raw} placeholder={placeholder}
        aria-label="Paste the list" onChange={(e) => { setFileName(''); onRaw(e.target.value); }} />
      {fileError ? <p className="qx-hint" role="alert">{fileError}</p> : null}
      {entries.length ? (
        <div className="qx-ns-peek">
          {entries.slice(0, 3).map((e) => (
            <span key={e.reference}><b className="qx-mono">{e.reference}</b>{e.surname || '—'}<em>{e.time ? clockWords(e.time) : ''}</em></span>
          ))}
        </div>
      ) : null}
      <p className="qx-hint"><b>{listSummary(entries)}</b>{entries.length ? ' Nothing is saved until you create the session.' : ''}</p>
    </div>
  );
}

export function NewSessionPanel({ businessId, branchId, branches, services, onCreated, onCancel }: {
  businessId: string;
  /** The manager's own branch; an executive has none and picks one. */
  branchId?: string | null;
  branches: Named[];
  services: Named[];
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const terms = useSectorTerms();
  const [kind, setKind] = useState<SessionKind>('extra_hours');
  const copy = KIND_COPY[kind];

  const [name, setName] = useState('');
  const [date, setDate] = useState(nextSaturday);
  const [from, setFrom] = useState('09:00');
  const [to, setTo] = useState('13:00');

  const [atBranch, setAtBranch] = useState('');
  const branchPick = branchId || atBranch || branches[0]?.id || '';
  const [elsewhere, setElsewhere] = useState(false);
  const [venueName, setVenueName] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  const branch = branches.find((b) => b.id === branchPick);
  const place = elsewhere ? (venueName.trim() || 'The venue') : (branch?.name || 'Your branch');

  const [allServices, setAllServices] = useState(true);
  const [many, setMany] = useState<string[]>([]);
  const [one, setOne] = useState('');
  const chosen = kind === 'extra_hours'
    ? (allServices ? services : services.filter((s) => many.includes(s.id)))
    : services.filter((s) => s.id === one);

  const [notice, setNotice] = useState<string | null>(null);
  const [lead, setLead] = useState<Lead>('week');
  const autoNotice = extraHoursNotice({ place, date, from, to, services: chosen.map((s) => s.name), all: allServices });

  const [about, setAbout] = useState('');
  const [listRaw, setListRaw] = useState('');
  const [who, setWho] = useState<Who>('anyone');
  const [surname, setSurname] = useState(true);
  const [early, setEarly] = useState('15');
  const [late, setLate] = useState('10');
  const [slot, setSlot] = useState(15);
  const [perSlot, setPerSlot] = useState('2');
  const [places, setPlaces] = useState('120');
  const [arrive, setArrive] = useState('30');
  const [opensDate, setOpensDate] = useState('');
  const [opensTime, setOpensTime] = useState('08:00');
  const [closesDate, setClosesDate] = useState('');
  const [closesTime, setClosesTime] = useState('16:00');

  const entries = useMemo(() => parseList(listRaw), [listRaw]);
  const usesList = kind === 'own_appointments' || ((kind === 'places' || kind === 'appointments') && who === 'list');
  const times = appointmentCount(from, to, slot);
  const perTime = Number(perSlot) || 0;

  const missing = !name.trim() ? 'Give it a name.'
    : !from || !to ? 'Give the times it starts and ends.'
      : (minutesOf(to) ?? 0) <= (minutesOf(from) ?? 0) ? 'The end time must be after the start time.'
        : kind === 'extra_hours' && !allServices && !many.length ? 'Choose at least one service to open.'
          : kind !== 'extra_hours' && !one ? `Choose the ${lower(terms.service.one)} this is for.`
            : !elsewhere && !branchPick ? 'Choose where it is held.'
              : elsewhere && !venueName.trim() ? 'Say where it is held.'
                : kind === 'own_appointments' && !entries.length ? 'Load your list of appointments.'
                  : kind === 'appointments' && (!times || !perTime) ? 'No appointment fits. Make the session longer or the appointments shorter.'
                    : kind === 'places' && !(Number(places) > 0) ? 'Say how many places there are.'
                      : null;

  const create = useMutation({
    mutationFn: async (status: 'open' | 'draft') => {
      const saying = kind !== 'extra_hours';
      const created = await api.post<{ id: string }>('/sessions', {
        kind,
        business_id: businessId,
        branch_id: branchId || (elsewhere ? undefined : branchPick) || undefined,
        name: name.trim(),
        description: (kind === 'extra_hours' ? (notice ?? autoNotice) : about).trim() || undefined,
        venue_name: elsewhere ? venueName.trim() : undefined,
        venue_address: elsewhere ? venueAddress.trim() || undefined : undefined,
        session_date: date,
        starts_at: from,
        ends_at: to,
        service_id: kind === 'extra_hours' ? undefined : one,
        all_services: kind === 'extra_hours' ? allServices : undefined,
        service_ids: kind === 'extra_hours' && !allServices ? many : undefined,
        announce_from: kind === 'extra_hours' ? announceFrom(date, lead) : undefined,
        slot_minutes: kind === 'appointments' ? slot : undefined,
        per_slot: kind === 'appointments' ? perTime : undefined,
        capacity: kind === 'places' ? Number(places) : undefined,
        arrive_minutes_before: kind === 'places' ? Number(arrive) || 0 : undefined,
        appointment_early_minutes: kind === 'own_appointments' || kind === 'appointments' ? Number(early) || 0 : undefined,
        appointment_late_minutes: kind === 'own_appointments' || kind === 'appointments' ? Number(late) || 0 : undefined,
        requires_eligibility: usesList,
        second_factor: usesList && kind !== 'own_appointments' && surname ? 'surname' : 'none',
        registration_opens_at: saying && opensDate ? localStamp(opensDate, opensTime) : undefined,
        registration_closes_at: saying && closesDate ? localStamp(closesDate, closesTime) : undefined,
        status,
      });
      if (usesList && entries.length) {
        try {
          await api.post(`/sessions/${created.id}/cause-list`, { entries, replace: true });
        } catch (err) {
          return { id: created.id, listError: (err as Error).message };
        }
      }
      return { id: created.id, listError: '' };
    },
    onSuccess: (r) => { if (!r.listError) onCreated(r.id); },
  });

  const toggleMany = (id: string) => {
    setAllServices(false);
    setMany((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  };

  /* ── what the public will see ── */
  const svcNames = chosen.map((s) => s.name);
  const firstTimes = Array.from({ length: Math.min(times, 8) }, (_, i) => plusMinutes(from, i * slot));
  const preview = {
    extra_hours: {
      tag: 'Extra Hours', title: `${place} is open on ${dateWords(date).split(' ')[0]}`,
      meta: `${dateWords(date)} · ${clockWords(from)} to ${clockWords(to)}`,
      body: notice ?? autoNotice, button: `Join A Line From ${clockWords(plusMinutes(from, 5))}`,
    },
    own_appointments: {
      tag: 'Your Appointment', title: name || copy.example,
      meta: `${dateWords(date)} at ${clockWords(entries.find((e) => e.time)?.time || from)} · ${place}`,
      body: `Check in from ${early || 0} minutes before your time with your reference. You’ll be called at your time.`,
      button: 'Check In',
    },
    appointments: {
      tag: 'Pick A Time', title: name || copy.example, meta: `${dateWords(date)} · ${slot} minutes each`,
      body: 'Pick a time. You’ll get a code to check in with on the day.',
      button: firstTimes[0] ? `I’ll Come At ${clockWords(firstTimes[0])}` : 'I’ll Come',
    },
    places: {
      tag: 'Limited Places', title: name || copy.example,
      meta: `${dateWords(date)}, ${clockWords(from)} to ${clockWords(to)} · ${places || 0} places`,
      body: who === 'list'
        ? `Enter your reference${surname ? ' and surname' : ''} to check you’re on the list.`
        : `Let us know you’re coming, then arrive ${arrive || 0} minutes early on the day.`,
      button: 'I’m Coming',
    },
  }[kind];

  const what = kind === 'extra_hours'
    ? (allServices ? 'every service' : joinNames(svcNames) || 'the services you choose')
    : svcNames[0] || 'chosen';
  const onTheDay = howItRuns(kind, { from, lines: what, early: Number(early) || 0, late: Number(late) || 0 });

  const listHint = kind === 'own_appointments'
    ? 'A CSV or Excel export, or paste it. One person per line: reference, name, time.'
    : 'A CSV or paste it. One person per line: reference, then surname.';

  const takingNames = (
    <>
      <label>
        <span>{kind === 'appointments' ? 'Booking Opens' : 'People Can Say They’re Coming From'} <small>Optional</small></span>
        <span className="qx-ns-pair">
          <input type="date" value={opensDate} onChange={(e) => setOpensDate(e.target.value)} aria-label="Opens on" />
          <input type="time" value={opensTime} onChange={(e) => setOpensTime(e.target.value)} aria-label="Opens at" />
        </span>
      </label>
      <label>
        <span>{kind === 'appointments' ? 'Booking Closes' : 'Until'} <small>Optional</small></span>
        <span className="qx-ns-pair">
          <input type="date" value={closesDate} onChange={(e) => setClosesDate(e.target.value)} aria-label="Closes on" />
          <input type="time" value={closesTime} onChange={(e) => setClosesTime(e.target.value)} aria-label="Closes at" />
        </span>
      </label>
    </>
  );

  const whoCanCome = (
    <>
      <div className="qx-ns-row">
        <span className="qx-ns-label">{kind === 'appointments' ? 'Who Can Book' : 'Who Can Come'}</span>
        <Seg label="Who can come" value={who} onChange={setWho}
          options={[['anyone', 'Anyone'], ['list', 'Only People On Our List']]} />
      </div>
      {who === 'list' ? (
        <>
          <ListInput raw={listRaw} onRaw={setListRaw} hint={listHint} placeholder={'TKT-040013, Wright\nTKT-040026, Campbell'} />
          <label className="qx-checkline">
            <input type="checkbox" checked={surname} onChange={(e) => setSurname(e.target.checked)} />
            <span>Also ask for their surname, so a guessed reference proves nothing</span>
          </label>
        </>
      ) : null}
    </>
  );

  return (
    <div className="qx-ns">
      <div className="qx-ns-head">
        <div>
          <h1>New Session</h1>
          <p>Start with the kind of day. Lyne then asks only what that kind needs.</p>
        </div>
        <div className="qx-ns-actions">
          <button type="button" className="qx-btn ghost" onClick={onCancel}><X size={14} />Cancel</button>
          <button type="button" className="qx-btn ghost" disabled={Boolean(missing) || create.isPending}
            onClick={() => create.mutate('draft')}>Save As Draft</button>
          <button type="button" className="qx-btn" disabled={Boolean(missing) || create.isPending}
            onClick={() => create.mutate('open')}>
            <Plus size={14} />{create.isPending ? 'Creating…' : copy.create}
          </button>
        </div>
      </div>
      {missing ? <p className="qx-hint qx-ns-missing">{missing}</p> : null}
      {create.isError ? (
        <Note icon={AlertTriangle} tone="bad" title="Not Created" body={(create.error as Error).message} />
      ) : null}
      {create.data?.listError ? (
        <Note icon={AlertTriangle} tone="warn" title="Created, But The List Did Not Load"
          body={`${create.data.listError} Open the session and load it again from its Who Can Come card.`} />
      ) : null}
      {create.data?.listError ? (
        <div><button type="button" className="qx-btn" onClick={() => onCreated(create.data.id)}>Open The Session<ArrowRight size={14} /></button></div>
      ) : null}

      <h2 className="qx-ns-q"><span className="qx-ns-n">1</span>What Kind Of Day Is It?</h2>
      <div className="qx-ns-kinds" role="radiogroup" aria-label="Kind of session">
        {KIND_ORDER.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k}
            className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
            <small>{KIND_COPY[k].who}</small>
            <b>{KIND_COPY[k].title}</b>
            <span>{KIND_COPY[k].body}</span>
            <em>{KIND_COPY[k].example}</em>
          </button>
        ))}
      </div>

      <div className="qx-ns-body">
        <div className="qx-stack">
          <Step n={2} title="When And Where">
            <div className="qx-fieldrow wide">
              <label style={{ gridColumn: '1 / -1' }}>
                <span>What It’s Called</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder={copy.example} />
                <small className="qx-ns-help">{kind === 'extra_hours'
                  ? 'Only your staff see this. The public sees the notice below.'
                  : 'This is the title people see in the app.'}</small>
              </label>
              <label><span>Date</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
              <label><span>From</span><input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label><span>To</span><input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
            <div className="qx-ns-row">
              <span className="qx-ns-label">Where</span>
              <Seg label="Where" value={elsewhere ? 'else' : 'branch'} onChange={(v) => setElsewhere(v === 'else')}
                options={[['branch', branchId ? `At ${branch?.name || 'Your Branch'}` : 'At A Branch'], ['else', 'Somewhere Else']]} />
            </div>
            {elsewhere ? (
              <div className="qx-fieldrow wide">
                <label><span>Place</span><input value={venueName} onChange={(e) => setVenueName(e.target.value)} placeholder="Community Hall" /></label>
                <label style={{ gridColumn: 'span 2' }}><span>Address</span><input value={venueAddress} onChange={(e) => setVenueAddress(e.target.value)} /></label>
              </div>
            ) : !branchId ? (
              <div className="qx-fieldrow wide">
                <label>
                  <span>Branch</span>
                  <select value={branchPick} onChange={(e) => setAtBranch(e.target.value)}>
                    <option value="">Choose a branch…</option>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </label>
              </div>
            ) : (
              <p className="qx-hint">People are sent to {branch?.name || 'your branch'}{branch?.address ? `, ${branch.address}` : ''}.</p>
            )}
          </Step>

          <Step n={3}
            title={kind === 'extra_hours' ? 'Which Services Are Open' : `Which ${terms.service.one} It Is For`}
            help={kind === 'extra_hours' ? 'All of them, or only the ones you’re staffing for.' : 'One service. Everyone who comes is for this.'}>
            {kind === 'extra_hours' ? (
              <div className="qx-ns-row">
                <Seg label="Services" value={allServices ? 'all' : 'some'} onChange={(v) => setAllServices(v === 'all')}
                  options={[['all', 'All Services'], ['some', 'Only Some']]} />
              </div>
            ) : null}
            <div className={kind === 'extra_hours' ? 'qx-ns-chks' : 'qx-ns-chks one'} role={kind === 'extra_hours' ? undefined : 'radiogroup'}>
              {services.map((s) => {
                const on = kind === 'extra_hours' ? allServices || many.includes(s.id) : one === s.id;
                return (
                  <button key={s.id} type="button" aria-pressed={on} className={on ? 'on' : ''}
                    onClick={() => (kind === 'extra_hours' ? toggleMany(s.id) : setOne(s.id))}>
                    <i>{on ? <Check /> : null}</i>{s.name}
                  </button>
                );
              })}
              {!services.length ? <p className="qx-hint">No services yet. Add one in Services first.</p> : null}
            </div>
            <p className="qx-hint">
              {kind === 'extra_hours'
                ? (allServices ? 'Every line opens. Services added later open too.' : `${chosen.length} of ${services.length} lines open. People see only these in the app.`)
                : chosen[0] ? `Checking in puts each person in the ${chosen[0].name} line.` : 'Checking in puts each person in this line.'}
            </p>
          </Step>

          {kind === 'extra_hours' ? (
            <Step n={4} title="Telling People" help="Nobody signs up. People hear about it in the app and on the branch page.">
              <label className="qx-field">
                <span>The Notice</span>
                <textarea className="qx-textarea qx-ns-prose" rows={3} maxLength={400} value={notice ?? autoNotice}
                  onChange={(e) => setNotice(e.target.value)} />
              </label>
              <p className="qx-hint">
                {notice == null ? 'Written for you from the date, the times and the services. Change it if you like.'
                  : <button type="button" className="qx-ns-link" onClick={() => setNotice(null)}>Write it for me again</button>}
              </p>
              <div className="qx-ns-row">
                <span className="qx-ns-label">Start Showing It</span>
                <Seg label="Start showing it" value={lead} onChange={setLead} options={LEADS} />
              </div>
              <p className="qx-hint">Joining from the app works as on a normal day: it opens 5 minutes after the doors, so the people already standing outside go first.</p>
            </Step>
          ) : null}

          {kind === 'own_appointments' ? (
            <Step n={4} title="Your Appointments" help="You booked these yourselves. Lyne checks people in and calls them at their time.">
              <ListInput raw={listRaw} onRaw={setListRaw} hint={listHint} placeholder={'PEN-20391, Ivy Lawrence, 10:00\nPEN-20412, Calvin Douglas, 10:00'} />
              <div className="qx-fieldrow" style={{ marginTop: 12 }}>
                <label><span>Check-In Opens <small>Minutes before their time</small></span>
                  <input type="number" min={0} max={240} value={early} onChange={(e) => setEarly(e.target.value)} /></label>
                <label><span>Their Time Is Held For <small>Minutes after</small></span>
                  <input type="number" min={0} max={240} value={late} onChange={(e) => setLate(e.target.value)} /></label>
              </div>
            </Step>
          ) : null}

          {kind === 'appointments' ? (
            <Step n={4} title="Appointment Times" help="People pick a free time in the app. Lyne makes the times from the hours above.">
              <div className="qx-ns-row">
                <span className="qx-ns-label">Each Appointment Takes</span>
                <Seg label="Each appointment takes" value={String(slot)} onChange={(v) => setSlot(Number(v))}
                  options={[['10', '10 Min'], ['15', '15 Min'], ['20', '20 Min'], ['30', '30 Min']]} />
              </div>
              <div className="qx-fieldrow qx-ns-two" style={{ marginTop: 12 }}>
                <label><span>People At Each Time</span>
                  <input type="number" min={1} max={500} value={perSlot} onChange={(e) => setPerSlot(e.target.value)} />
                  <small className="qx-ns-help">Usually the number of windows serving it.</small></label>
                <label><span>That Makes</span>
                  <b className="qx-ns-made">{times && perTime
                    ? `${times * perTime} appointments: ${times} times between ${clockWords(from)} and ${clockWords(to)}, ${perTime} ${perTime === 1 ? 'person' : 'people'} at each`
                    : 'No appointment fits between the start and end times.'}</b></label>
              </div>
              <div className="qx-fieldrow qx-ns-two" style={{ marginTop: 12 }}>{takingNames}</div>
              <div className="qx-fieldrow qx-ns-two" style={{ marginTop: 12 }}>
                <label><span>Check-In Opens <small>Minutes before their time</small></span>
                  <input type="number" min={0} max={240} value={early} onChange={(e) => setEarly(e.target.value)} /></label>
                <label><span>Their Time Is Held For <small>Minutes after</small></span>
                  <input type="number" min={0} max={240} value={late} onChange={(e) => setLate(e.target.value)} /></label>
              </div>
              {whoCanCome}
            </Step>
          ) : null}

          {kind === 'places' ? (
            <Step n={4} title="Places" help="People let you know they’re coming and check in on the day. No set times.">
              <div className="qx-fieldrow wide">
                <label><span>Places</span><input type="number" min={1} value={places} onChange={(e) => setPlaces(e.target.value)} /></label>
                <label><span>Ask People To Arrive Early By <small>Minutes</small></span>
                  <input type="number" min={0} value={arrive} onChange={(e) => setArrive(e.target.value)} /></label>
              </div>
              <div className="qx-fieldrow qx-ns-two" style={{ marginTop: 12 }}>{takingNames}</div>
              {whoCanCome}
            </Step>
          ) : null}

          {kind !== 'extra_hours' ? (
            <Card title="What People Should Know" cap="Optional. Shown under the title in the app.">
              <textarea className="qx-textarea qx-ns-prose" rows={3} maxLength={400} value={about}
                onChange={(e) => setAbout(e.target.value)} placeholder="Bring your ticket and a photo ID." aria-label="What people should know" />
            </Card>
          ) : null}
        </div>

        <div className="qx-stack">
          <Card title="What People Will See" cap="In the Lyne app and on the branch page">
            <div className="qx-ns-phone">
              <span className="qx-tag">{preview.tag}</span>
              <b>{preview.title}</b>
              <small>{preview.meta}</small>
              {kind === 'appointments' && firstTimes.length ? (
                <div className="qx-ns-times">
                  {firstTimes.map((t, i) => <span key={t} className={i === 0 ? 'on' : ''}>{clockWords(t).replace(' ', ' ')}</span>)}
                </div>
              ) : null}
              <p>{preview.body}</p>
              <span className="qx-ns-pvbtn">{preview.button}</span>
            </div>
          </Card>
          <Card title="On The Day" cap="How it runs once the doors open">
            <ul className="qx-ns-day">
              {onTheDay.map((line) => <li key={line}><Check aria-hidden="true" />{line}</li>)}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
