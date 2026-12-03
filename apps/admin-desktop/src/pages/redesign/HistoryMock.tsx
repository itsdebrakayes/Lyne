/**
 * History of matters (dev-only mock): the week on one page. Four figures on
 * top, a courtroom list on the left that filters (All, then each courtroom),
 * outcome chips with counts, dropdowns, and one table with a header per day,
 * select-all and a selection bar. Built from the Runs and Tests references.
 */
import { useMemo, useState } from 'react';
import { CalendarCheck, CheckCircle2, Clock, Download, Eye, Gavel, Search } from 'lucide-react';
import { InlineSearch, Select, Selection, Stat } from '@/design/ui';
import { DAYS, HEARINGS, MATTERS, OUTCOME_LABEL, ROOMS, type Matter, type Outcome } from './mockCourt';

const OUTCOMES: Outcome[] = ['disposed', 'next', 'adjourned', 'stood'];
const OUTCOME_TONE: Record<Outcome, string> = { disposed: 'ok', next: 'ok', adjourned: 'warn', stood: 'flat' };
const GRID = '34px minmax(0,2.7fr) minmax(0,1fr) minmax(0,1.1fr) 62px minmax(0,1.25fr) 150px';

export function HistoryMock() {
  const [room, setRoom] = useState('all');
  const [find, setFind] = useState('');
  const [outcome, setOutcome] = useState<'all' | Outcome>('all');
  const [clerk, setClerk] = useState('any');
  const [hearing, setHearing] = useState('any');
  const [when, setWhen] = useState('week');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  const inWindow = (m: Matter) => when === 'week' || (when === 'today' ? m.day === DAYS[0].key : m.day >= DAYS[1].key);
  const base = MATTERS.filter(inWindow);
  const byRoom = (m: Matter) => room === 'all' || m.room === room;
  const rest = (m: Matter) => (clerk === 'any' || m.clerk === clerk) && (hearing === 'any' || m.hearing === hearing)
    && (!q.trim() || `${m.ref} ${m.title} ${m.room} ${m.clerk}`.toLowerCase().includes(q.trim().toLowerCase()));
  const shown = base.filter(byRoom).filter(rest).filter((m) => outcome === 'all' || m.outcome === outcome);
  const countOutcome = (o: Outcome) => base.filter(byRoom).filter(rest).filter((m) => m.outcome === o).length;

  const went = base.filter((m) => m.outcome === 'disposed' || m.outcome === 'next').length;
  const due = went + base.filter((m) => m.outcome === 'adjourned').length;
  const avgWait = Math.round(base.reduce((t, m) => t + m.waited, 0) / Math.max(1, base.length));

  const groups = useMemo(() => {
    const m = new Map<string, Matter[]>();
    for (const x of shown) m.set(x.dayLabel, [...(m.get(x.dayLabel) || []), x]);
    return [...m.entries()];
  }, [shown]);

  const ids = shown.map((m) => m.id);
  const allOn = ids.length > 0 && ids.every((id) => picked.includes(id));
  const some = ids.some((id) => picked.includes(id)) && !allOn;
  const toggleAll = () => setPicked(allOn ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const rooms = ROOMS.map((r) => ({ name: r.name, n: base.filter((m) => m.room === r.name).length }));
  const roomList = rooms.filter((r) => !find.trim() || r.name.toLowerCase().includes(find.trim().toLowerCase()));

  return (
    <div className="rd-page">
      <div className="qx-grid">
        <Stat span={3} icon={Gavel} label="Matters Called" value={base.length} foot={when === 'today' ? 'Today' : 'Since Monday'} />
        <Stat span={3} icon={CheckCircle2} label="Went Ahead As Listed" value={`${Math.round((went / Math.max(1, due)) * 1000) / 10}%`}
          chip={{ dir: went / Math.max(1, due) >= 0.85 ? 'good' : 'bad', text: 'Target 85%' }} foot={`${went} of ${due} that were due to go ahead`} />
        <Stat span={3} icon={Clock} label="Average Wait To Be Called" value={avgWait} unit="min" foot="From check-in to the clerk calling the matter" />
        <Stat span={3} icon={CalendarCheck} label="Before The Court Now" value={3} foot="Court No. 9 · Court No. 18 · Chambers" />
      </div>

      <div className="rd-split">
        <aside className="qx-card rd-side">
          <div className="rd-sidehead"><h3>Courtrooms</h3></div>
          <label className="rd-find"><Search /><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a courtroom" /></label>
          <button type="button" className={`rd-siderow${room === 'all' ? ' on' : ''}`} onClick={() => setRoom('all')}>
            <Gavel /><span>All Matters</span><small>{base.length}</small>
          </button>
          {roomList.map((r) => (
            <button key={r.name} type="button" className={`rd-siderow${room === r.name ? ' on' : ''}`} onClick={() => setRoom(r.name)}>
              <span className="rd-roomdot" /><span>{r.name}</span><small>{r.n}</small>
            </button>
          ))}
        </aside>

        <div className="rd-main">
          <div className="rd-chiprow">
            <span className="rd-chiplabel">Outcome</span>
            <button type="button" className={`rd-chip${outcome === 'all' ? ' on' : ''}`} onClick={() => setOutcome('all')}>
              All Matters<small>{base.filter(byRoom).filter(rest).length}</small>
            </button>
            {OUTCOMES.map((o) => (
              <button key={o} type="button" className={`rd-chip${outcome === o ? ' on' : ''}`} onClick={() => setOutcome(o)}>
                {OUTCOME_LABEL[o]}<small>{countOutcome(o)}</small>
              </button>
            ))}
            <span className="rd-grow" />
            <InlineSearch value={q} onChange={setQ} placeholder="Search Matters…" />
          </div>
          <div className="rd-chiprow">
            <Select label="Clerk" value={clerk} onChange={setClerk}
              options={[['any', 'Clerk: Anyone'], ...ROOMS.map((r) => [r.clerk, `Clerk: ${r.clerk}`] as [string, string])]} />
            <Select label="Hearing" value={hearing} onChange={setHearing}
              options={[['any', 'Hearing: Any'], ...HEARINGS.map((h) => [h, `Hearing: ${h}`] as [string, string])]} />
            <Select label="Date" value={when} onChange={setWhen}
              options={[['week', 'Date: This Week'], ['two', 'Date: Last 2 Days'], ['today', 'Date: Today']]} />
            <span className="rd-grow" />
            <small className="rd-tz">Times shown in Jamaica time</small>
          </div>

          <Selection count={picked.length} noun="matter" onClear={() => setPicked([])}>
            <button type="button" className="qx-btn ghost"><Eye />Add To A Watch List</button>
            <button type="button" className="qx-btn ghost"><Download />Export</button>
          </Selection>

          <div className="qx-card rd-tablecard">
            <div className="qx-table">
              <div className="qx-thead" style={{ gridTemplateColumns: GRID }}>
                <span className="qx-box">
                  <input type="checkbox" checked={allOn} ref={(el) => { if (el) el.indeterminate = some; }} onChange={toggleAll}
                    aria-label={allOn ? 'Clear selection' : `Select all ${ids.length}`} />
                </span>
                <span>Matter</span><span>Called</span><span>Ended</span><span>Waited</span><span>Appearances</span><span>Outcome</span>
              </div>
              {groups.map(([label, rows]) => (
                <div key={label}>
                  <div className="rd-dayhead">{label}<small>{rows.length}</small></div>
                  {rows.map((m) => {
                    const on = picked.includes(m.id);
                    return (
                      <div key={m.id} className={`qx-selrow rd-row${on ? ' on' : ''}`} style={{ gridTemplateColumns: GRID }}>
                        <span className="qx-box"><input type="checkbox" checked={on} onChange={() => toggle(m.id)} aria-label={`Select ${m.title}`} /></span>
                        <div className="rd-cell">
                          <b><span className="rd-ref">{m.ref}</span>{m.title}</b>
                          <small>{m.hearing} · {m.room} · {m.judge}</small>
                        </div>
                        <div className="rd-cell"><b>{m.called}</b><small>by {m.clerk}</small></div>
                        <div className="rd-cell"><b>{m.ended}</b><small>{m.next ? `Next date ${m.next}` : m.outcome === 'stood' ? 'Back on the list at 2:00 PM' : 'Matter closed'}</small></div>
                        <div className="qx-num">{m.waited} min</div>
                        <div className="rd-cell">
                          <span className="rd-dots">
                            {[...m.before, m.outcome !== 'adjourned'].map((ok, i) => <i key={i} className={ok ? '' : 'adj'} />)}
                          </span>
                          <small>{m.before.length + 1}{['st', 'nd', 'rd'][m.before.length] || 'th'} appearance{m.before.filter((x) => !x).length ? ` · ${m.before.filter((x) => !x).length} adjourned before` : ''}</small>
                        </div>
                        <div className="rd-cell">
                          <span className={`rd-out ${OUTCOME_TONE[m.outcome]}`}>{OUTCOME_LABEL[m.outcome]}</span>
                          {m.reason ? <small>{m.reason}</small> : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
              {!shown.length ? <div className="qx-empty">No matters match these filters.</div> : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
