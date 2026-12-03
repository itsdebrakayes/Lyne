/**
 * A new Matters watch list (dev-only mock), from the "New plan" reference.
 * Details on top; on the left the matters that belong on it, grouped by
 * courtroom with their history (why each one is here); on the right the list
 * at a glance: how many, split by reason, who watches it, and its schedule.
 * The same layout serves Customer Cases outside a court.
 */
import { useMemo, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Eye } from 'lucide-react';
import { avatarStyle, initials } from '@/design/ui';
import { MATTERS, ROOMS, WATCHERS, type Matter } from './mockCourt';

type Why = 'witness' | 'attorney' | 'absent' | 'other';
const WHY_LABEL: Record<Why, string> = { witness: 'Witness absent', attorney: 'Attorney absent', absent: 'Court user did not attend', other: 'Other reasons' };
const WHY_COLOR: Record<Why, string> = { witness: 'var(--c-primary)', attorney: 'var(--c-primary-bright)', absent: 'var(--c-second)', other: 'var(--c-faint)' };
const whyOf = (m: Matter): Why => (m.reason === 'Witness Absent' ? 'witness' : m.reason === 'Attorney Absent' ? 'attorney'
  : m.reason === 'Court User Did Not Attend' ? 'absent' : 'other');

/** A matter is a candidate when it has been adjourned, now or before. */
const CANDIDATES = MATTERS.filter((m) => m.outcome === 'adjourned' || m.before.some((x) => !x));

export function WatchListMock({ onBack }: { onBack: () => void }) {
  const [name, setName] = useState('Adjourned Twice Or More');
  const [watcher, setWatcher] = useState<string>(WATCHERS[0]);
  const [on, setOn] = useState<Set<string>>(() => new Set(CANDIDATES.filter((m) => m.outcome === 'adjourned').map((m) => m.id)));
  const [open, setOpen] = useState<Set<string>>(new Set([ROOMS[0].name]));
  const [schedule, setSchedule] = useState(true);
  const [quick, setQuick] = useState('');

  const byRoom = useMemo(() => ROOMS.map((r) => ({ room: r.name, matters: CANDIDATES.filter((m) => m.room === r.name) }))
    .filter((g) => g.matters.length), []);
  const chosen = CANDIDATES.filter((m) => on.has(m.id));
  const rooms = new Set(chosen.map((m) => m.room)).size;
  const split = (['witness', 'attorney', 'absent', 'other'] as Why[]).map((w) => ({ w, n: chosen.filter((m) => whyOf(m) === w).length }));

  const setMany = (ids: string[], value: boolean) => setOn((cur) => {
    const next = new Set(cur);
    for (const id of ids) { if (value) next.add(id); else next.delete(id); }
    return next;
  });
  const quickStart = (k: string) => {
    setQuick(k);
    if (k === 'twice') setOn(new Set(CANDIDATES.filter((m) => m.before.filter((x) => !x).length + (m.outcome === 'adjourned' ? 1 : 0) >= 2).map((m) => m.id)));
    if (k === 'absent') setOn(new Set(CANDIDATES.filter((m) => whyOf(m) === 'absent').map((m) => m.id)));
    if (k === 'witness') setOn(new Set(CANDIDATES.filter((m) => whyOf(m) === 'witness').map((m) => m.id)));
  };

  return (
    <div className="rd-page">
      <button type="button" className="rd-back" onClick={onBack}><ArrowLeft />Back To Matters</button>
      <h2 className="rd-h2">New Watch List</h2>

      <div className="qx-card rd-pad">
        <h3 className="rd-h3">Watch List Details</h3>
        <div className="rd-form3">
          <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label><span>Watched By</span>
            <span className="rd-person">
              <span className="qx-av" style={avatarStyle(watcher)}>{initials(watcher)}</span>
              <select value={watcher} onChange={(e) => setWatcher(e.target.value)}>{WATCHERS.map((w) => <option key={w}>{w}</option>)}</select>
              <ChevronDown />
            </span>
          </label>
          <label><span>Division <small>· optional</small></span>
            <span className="rd-person"><select defaultValue="Criminal"><option>Criminal</option><option>Civil</option><option>Traffic</option><option>Family</option></select><ChevronDown /></span>
          </label>
        </div>
        <div className="rd-form2">
          <label><span>Why It Exists <small>· optional</small></span><input defaultValue="Matters that keep coming back without going ahead, before their next date" /></label>
          <label><span>Tags</span><span className="rd-tags"><i>adjournments</i><i>witnesses</i></span></label>
        </div>
      </div>

      <div className="rd-planwrap">
        <div className="qx-card rd-plancard">
          <div className="rd-pad">
            <h3 className="rd-h3">Which matters belong on this watch list?</h3>
            <div className="rd-chiprow">
              <span className="rd-chiplabel">Quick Start</span>
              <button type="button" className={`rd-chip${quick === 'twice' ? ' on' : ''}`} onClick={() => quickStart('twice')}>Adjourned Twice Or More</button>
              <button type="button" className={`rd-chip${quick === 'witness' ? ' on' : ''}`} onClick={() => quickStart('witness')}>Witness Absent</button>
              <button type="button" className={`rd-chip${quick === 'absent' ? ' on' : ''}`} onClick={() => quickStart('absent')}>Court User Did Not Attend</button>
              <button type="button" className="rd-chip"><Copy />Copy A List</button>
            </div>
          </div>
          <div className="rd-plantable">
            <div className="rd-planhead"><span>Courtroom / Matter</span><span>On The List</span><span>Why It Belongs</span></div>
            {byRoom.map((g) => {
              const ids = g.matters.map((m) => m.id);
              const n = ids.filter((id) => on.has(id)).length;
              const isOpen = open.has(g.room);
              return (
                <div key={g.room}>
                  <div className="rd-planrow group">
                    <span className="rd-pickcell">
                      <span className="qx-box"><input type="checkbox" checked={n === ids.length} ref={(el) => { if (el) el.indeterminate = n > 0 && n < ids.length; }}
                        onChange={() => setMany(ids, n !== ids.length)} aria-label={`All of ${g.room}`} /></span>
                      <button type="button" className="rd-caret" onClick={() => setOpen((cur) => { const x = new Set(cur); if (x.has(g.room)) x.delete(g.room); else x.add(g.room); return x; })}
                        aria-label={isOpen ? 'Collapse' : 'Expand'}>{isOpen ? <ChevronDown /> : <ChevronRight />}</button>
                      <b>{g.room}</b><small>{g.matters.length} {g.matters.length === 1 ? 'matter' : 'matters'}</small>
                    </span>
                    <span className="rd-link">{n} {n === 1 ? 'matter' : 'matters'}</span>
                    <span className="rd-dim">{g.matters.filter((m) => m.outcome === 'adjourned').length} adjourned this week</span>
                  </div>
                  {isOpen ? g.matters.map((m) => (
                    <div key={m.id} className="rd-planrow child">
                      <span className="rd-pickcell">
                        <span className="qx-box"><input type="checkbox" checked={on.has(m.id)} onChange={() => setMany([m.id], !on.has(m.id))} aria-label={m.title} /></span>
                        <span className="rd-ref">{m.ref}</span><b>{m.title}</b><span className="qx-tag">{m.hearing}</span>
                      </span>
                      <span className="rd-link">{on.has(m.id) ? 'Included' : '—'}</span>
                      <span className="rd-why">
                        {m.reason ? <i className="warn">Adjourned · {m.reason}</i> : <i className="ok">{m.outcome === 'stood' ? 'Stood down today' : 'Went ahead'}</i>}
                        {m.before.filter((x) => !x).length ? <i>{m.before.filter((x) => !x).length}× adjourned before</i> : null}
                        {m.next ? <i>Next {m.next}</i> : null}
                      </span>
                    </div>
                  )) : null}
                </div>
              );
            })}
          </div>
        </div>

        <aside className="qx-card rd-inplan">
          <div className="rd-pad">
            <div className="rd-eb">In This Watch List</div>
            <div className="rd-bignum"><b>{chosen.length}</b><span>matters from {rooms} {rooms === 1 ? 'courtroom' : 'courtrooms'}</span></div>
            <div className="rd-splitbar">
              {split.map((s) => <i key={s.w} style={{ width: `${(s.n / Math.max(1, chosen.length)) * 100}%`, background: WHY_COLOR[s.w] }} />)}
            </div>
            <div className="rd-legend">
              {split.map((s) => <span key={s.w}><i style={{ background: WHY_COLOR[s.w] }} />{s.n} {WHY_LABEL[s.w].toLowerCase()}</span>)}
            </div>
          </div>
          <div className="rd-watcher">
            <span className="qx-av" style={avatarStyle(watcher)}>{initials(watcher)}</span>
            <div>
              <b>{watcher} watches these {chosen.length} matters</b>
              <p>A note when one is listed again, and the morning of its next date, with what was missing last time.</p>
              <span className="rd-watchmeta"><span className="qx-tag"><Eye />Watching: on</span><button type="button" className="rd-linkbtn">Change</button></span>
            </div>
          </div>
          <div className="rd-pad">
            <div className="rd-schedhead">
              <b>Watch It On A Schedule</b>
              <button type="button" className="qx-tog" aria-pressed={schedule} aria-label="Watch it on a schedule" onClick={() => setSchedule((v) => !v)}><i /></button>
            </div>
            {schedule ? (
              <dl className="rd-dl">
                <dt>Days</dt><dd>Every sitting day</dd>
                <dt>Time</dt><dd>8:00 AM · before the list is called</dd>
                <dt>Also tell</dt><dd>Rachel Zane</dd>
              </dl>
            ) : <p className="rd-dim">Only when you open it.</p>}
            <button type="button" className="qx-btn rd-wide"><Check />Create Watch List</button>
          </div>
        </aside>
      </div>
    </div>
  );
}
