/**
 * Targets (dev-only mock, not to be built until approved). The top is an
 * outline like the release gate's decision: where the court stands (exceeding,
 * met, below) and what is in the way, then each target with what it needs.
 * The four boxes stay. Below them, the "Lyne helps you meet them" band and one
 * card per courtroom with its week as a graph.
 */
import { useState } from 'react';
import {
  ArrowRight, BellRing, CalendarCheck, CheckCircle2, ChevronUp, Clock, Gavel, Eye, Lock, MessageCircle, RefreshCw, SlidersHorizontal, UserX, XCircle,
} from 'lucide-react';
import { Stat } from '@/design/ui';
import { ROOMS } from './mockCourt';

type Standing = 'exceeding' | 'met' | 'below';
const TARGETS: Array<{ key: string; label: string; source: string; now: string; target: string; standing: Standing; how: string; detail: string; required: boolean }> = [
  { key: 'certainty', label: 'Hearing Date Certainty', source: 'Judiciary Standard', now: '81%', target: '85% minimum · 95% the Chief Justice\'s aim', standing: 'below',
    how: 'Of hearings due to go ahead, how many did', detail: '6 adjourned this week · 4 of them witnesses absent', required: true },
  { key: 'wait', label: 'Check-In To Called', source: 'Set By The Division', now: '52 min', target: '45 min', standing: 'below',
    how: 'From a court user checking in to their matter being called', detail: 'Court No. 20 and Court No. 9 over all afternoon', required: true },
  { key: 'dna', label: 'Did Not Attend', source: 'Set By The Division', now: '9%', target: 'under 10%', standing: 'met',
    how: 'Listed matters nobody checked in for', detail: '4 court users not arrived today', required: true },
  { key: 'day', label: 'Dealt With On The Day', source: 'Set By This Court', now: '94%', target: '90%', standing: 'exceeding',
    how: 'Matters on the day\'s list that were called before the court rose', detail: '2 not reached yesterday', required: false },
];
const STANDING_LABEL: Record<Standing, string> = { exceeding: 'Exceeding', met: 'Met', below: 'Below' };

export function TargetsMock({ onAsk }: { onAsk: () => void }) {
  const [open, setOpen] = useState(true);
  const below = TARGETS.filter((t) => t.standing === 'below' && t.required);
  return (
    <div className="rd-page">
      <div className={`rd-gate${below.length ? ' bad' : ''}`}>
        <div className="rd-gateleft">
          <div className="rd-eb">Where The Court Stands</div>
          <span className={`rd-verdict${below.length ? ' bad' : ''}`}>{below.length ? <XCircle /> : <CheckCircle2 />}{below.length ? `${below.length} Below Target` : 'On Target'}</span>
          <p>{below.length} of the Judiciary's targets {below.length === 1 ? 'is' : 'are'} below where they must be this month, and 1 is close. Hearing Date Certainty matters most.</p>
          <div className="rd-standing">
            {(['exceeding', 'met', 'below'] as Standing[]).map((s) => (
              <span key={s} className={s}>{STANDING_LABEL[s]}<b>{TARGETS.filter((t) => t.standing === s).length}</b></span>
            ))}
          </div>
          <small className="rd-updated"><RefreshCw />Updated by itself 4 min ago, when Court No. 9 recorded an outcome</small>
        </div>
        <div className="rd-gateright">
          <div className="rd-gatehead"><b>What's In The Way</b>
            <button type="button" className="rd-linkbtn" onClick={() => setOpen((v) => !v)}><ChevronUp style={{ transform: open ? undefined : 'rotate(180deg)' }} />{open ? 'Collapse' : 'Show'}</button>
          </div>
          {open ? (
            <>
              <div className="rd-wayrow"><XCircle className="bad" /><div><b>Hearing Date Certainty: 81%</b><small>Below the 85% minimum · 4 adjournments this week were witnesses absent</small></div><button type="button" className="rd-linkbtn">See The Matters<ArrowRight /></button></div>
              <div className="rd-wayrow"><XCircle className="bad" /><div><b>Check-In To Called: 52 min</b><small>Above the 45 min target in Court No. 20 and Court No. 9</small></div><button type="button" className="rd-linkbtn">Open Clerk Assignment<ArrowRight /></button></div>
              <div className="rd-wayrow"><Clock className="warn" /><div><b>Did Not Attend: 9%</b><small>Close to the 10% limit · 4 court users not arrived today</small></div><button type="button" className="rd-linkbtn">Remind Them<ArrowRight /></button></div>
            </>
          ) : null}
        </div>
      </div>

      <div className="qx-grid">
        <Stat span={3} icon={CalendarCheck} tone="bad" label="Hearing Date Certainty" value="81%" chip={{ dir: 'bad', text: 'Target 85%' }}
          foot="6 adjourned this week" spark={{ values: [88, 86, 84, 83, 81], tone: 'bad' }} />
        <Stat span={3} icon={Clock} tone="bad" label="Check-In To Called" value={52} unit="min" chip={{ dir: 'bad', text: 'Target 45' }}
          foot="Longest in Court No. 20" spark={{ values: [38, 41, 47, 50, 52], tone: 'bad' }} />
        <Stat span={3} icon={UserX} label="Did Not Attend" value="9%" chip={{ dir: 'warn', text: 'Under 10%' }}
          foot="4 not arrived today" spark={{ values: [7, 8, 8, 9, 9] }} />
        <Stat span={3} icon={Gavel} label="Dealt With On The Day" value="94%" chip={{ dir: 'good', text: 'Target 90%' }}
          foot="2 not reached yesterday" spark={{ values: [89, 91, 92, 93, 94] }} />
      </div>

      <div className="qx-card rd-must">
        <div className="rd-musthead">
          <div><h3 className="rd-h3">What Each Target Needs</h3>
            <p>Set by the Court Administration Division for every court, changed here for this one. Each is counted from the same lists and outcomes as the screens.</p></div>
          <button type="button" className="qx-btn">Change A Target</button>
        </div>
        {TARGETS.map((t) => (
          <div key={t.key} className="rd-mustrow">
            <span className="rd-mustic">{t.key === 'certainty' ? <CalendarCheck /> : t.key === 'wait' ? <Clock /> : t.key === 'dna' ? <UserX /> : <Gavel />}</span>
            <div className="rd-mustmain">
              <b>{t.label}<span className="qx-tag">{t.source}</span></b>
              <small>{t.how} · target {t.target}</small>
            </div>
            <div className={`rd-mustnow ${t.standing}`}><b>{t.now}</b><small>{t.detail}</small></div>
            <span className={`rd-req${t.required ? '' : ' opt'}`}>{t.required ? <><Lock />Counts</> : 'For Context'}</span>
          </div>
        ))}
        <div className="rd-mustfoot">Only targets that count decide where the court stands. The Chief Justice's 95% is shown as the aim, not the line.</div>
      </div>

      <div className="rd-band">
        <div className="rd-bandleft">
          <span className="rd-bandpill"><i />Watching · 6 courtrooms</span>
          <h3>Lyne Helps You Meet Them</h3>
          <p>Nothing to set up. Lyne watches every list as it runs and tells the right person before a target slips.</p>
          <div className="rd-bandstats"><span><b>6</b>matters flagged before they were called</span><span><b>2</b>clerks moved in time</span><span><b>8:00 AM</b>tomorrow's note</span></div>
          <div className="rd-bandbtns">
            <button type="button" className="rd-bandbtn">See What Lyne Is Watching</button>
            <button type="button" className="rd-bandbtn ghost" onClick={onAsk}><MessageCircle />Ask Lyne</button>
          </div>
        </div>
        {[['1 · You Set The Targets', 'Or keep the Judiciary\'s own'], ['2 · Lyne Watches Every List', 'As matters are called and ended'], ['3 · The Right Person Hears First', 'Before the target slips']].map(([a, b], i) => (
          <div key={a} className="rd-bandstep">
            <span className="rd-bandic">{[<SlidersHorizontal key="s" />, <Eye key="e" />, <BellRing key="b" />][i]}</span>
            <b>{a}</b><small>{b}</small>
          </div>
        ))}
      </div>

      <h3 className="rd-h3">By Courtroom</h3>
      <div className="rd-rooms">
        {ROOMS.slice(0, 4).map((r, i) => {
          const week = [[82, 79, 77, 74], [90, 86, 84, 80], [95, 96, 94, 97], [70, 68, 66, 61]][i];
          const bad = week[3] < 85;
          return (
            <div key={r.key} className="qx-card rd-room">
              <div className="rd-roomtop"><span className="rd-mustic"><Gavel /></span><b>{r.name}</b>
                <span className={`rd-pill ${bad ? 'bad' : 'ok'}`}>{bad ? `${week[3]}% · below` : 'On target'}</span></div>
              <div className="rd-roomline">{r.clerk} · {r.judge}</div>
              <div className="rd-weekbars">
                {week.map((v, j) => <span key={j} className={v < 85 ? 'over' : ''} style={{ height: `${(v - 60) * 2.5}%` }} title={`${['Mon', 'Tue', 'Wed', 'Thu'][j]} · ${v}%`} />)}
                <i style={{ bottom: `${(85 - 60) * 2.5}%` }} />
              </div>
              <div className="rd-roomline"><small>Mon</small><small>Date certainty, this week</small><small>Today</small></div>
              <button type="button" className="rd-linkbtn">Open {r.name}<ArrowRight /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
