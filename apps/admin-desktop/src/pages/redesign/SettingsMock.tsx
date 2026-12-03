/**
 * Settings with a second nav inside it (dev-only mock), from "Environments &
 * access": a "Find a setting" box, a switcher for which court, then the
 * sections in three groups. The chosen section fills the right.
 */
import { useState, type ElementType } from 'react';
import {
  Bell, Bot, Building2, ChevronsUpDown, CheckCircle2, ClipboardList, Clock, Gavel, KeyRound, Lock, Monitor, Plug, Plus,
  Search, Settings2, Target, UserRound, Users, XCircle,
} from 'lucide-react';
import { avatarStyle, initials } from '@/design/ui';
import { LyneMascot } from './LyneMascot';
import { COURT, ROOMS } from './mockCourt';

type Item = { key: string; label: string; icon: ElementType };
const GROUPS: Array<{ title: string; items: Item[] }> = [
  { title: `Settings For This Court`, items: [
    { key: 'general', label: 'General', icon: Settings2 },
    { key: 'rooms', label: 'Courtrooms & Hours', icon: Gavel },
    { key: 'screens', label: 'Kiosks & Lobby Screens', icon: Monitor },
    { key: 'bring', label: 'What To Bring', icon: ClipboardList },
    { key: 'targets', label: 'Targets', icon: Target },
  ] },
  { title: 'Workspace', items: [
    { key: 'lyne', label: 'Lyne, Your Assistant', icon: Bot },
    { key: 'members', label: 'Members', icon: Users },
    { key: 'connections', label: 'Court System Connection', icon: Plug },
    { key: 'keys', label: 'Access Keys', icon: KeyRound },
    { key: 'org', label: 'Organisation', icon: Building2 },
  ] },
  { title: 'You', items: [
    { key: 'profile', label: 'Profile', icon: UserRound },
    { key: 'alerts', label: 'Notifications', icon: Bell },
  ] },
];

export function SettingsMock() {
  const [at, setAt] = useState('screens');
  const [q, setQ] = useState('');
  const [checked, setChecked] = useState(false);
  const item = GROUPS.flatMap((g) => g.items).find((i) => i.key === at)!;
  const needle = q.trim().toLowerCase();

  return (
    <div className="rd-settings">
      <nav className="qx-card rd-setnav">
        <label className="rd-find"><Search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a setting" /></label>
        <div className="rd-eb">Settings For</div>
        <button type="button" className="rd-switch">
          <span className="qx-av" style={avatarStyle(COURT)}>{initials(COURT)}</span>
          <span><b>{COURT}</b><small>{ROOMS.length} courtrooms · 3 screens</small></span>
          <ChevronsUpDown />
        </button>
        {GROUPS.map((g) => {
          const items = g.items.filter((i) => !needle || i.label.toLowerCase().includes(needle));
          if (!items.length) return null;
          return (
            <div key={g.title} className="rd-setgroup">
              {g.title !== GROUPS[0].title ? <div className="rd-eb">{g.title}</div> : null}
              {items.map((i) => (
                <button key={i.key} type="button" className={`rd-setitem${at === i.key ? ' on' : ''}`} onClick={() => setAt(i.key)}>
                  <i.icon />{i.label}
                </button>
              ))}
            </div>
          );
        })}
      </nav>

      <section className="rd-setbody">
        {at === 'screens' ? (
          <>
            <div className="rd-sethead">
              <div><h2 className="rd-h2">Kiosks & Lobby Screens</h2><p>Where court users check in, and where they see their matter called. Each one keeps its own settings.</p></div>
              <button type="button" className="qx-btn"><Plus />Add A Screen</button>
            </div>
            <div className="qx-card rd-device">
              <div className="rd-devtop"><Monitor /><div><b>Check-In Kiosk<span className="qx-tag">Main Lobby</span></b><small>Every courtroom · English</small></div>
                <span className="rd-pill ok"><CheckCircle2 />Online · seen 1 min ago</span></div>
              <div className="rd-eb rd-devlabel">What It Asks</div>
              <div className="rd-devrow"><span className="rd-ini">1</span><div><b>Case or ticket number</b><small>Then the court user's surname, to confirm it is theirs</small></div><span className="rd-pill ok">Working</span></div>
              <div className="rd-devrow"><span className="rd-ini">2</span><div><b>Aged 70 or over, or with a child</b><small>Puts the matter first in its courtroom's list</small></div><span className="rd-pill ok">Working</span></div>
              <button type="button" className="rd-linkbtn rd-devadd"><Plus />Add A Question</button>
            </div>
            <div className="qx-card rd-device">
              <div className="rd-devtop"><Monitor /><div><b>Lobby Screen<span className="qx-tag">Court No. 9 Corridor</span></b><small>Shows calls for Court No. 9 and Court No. 11</small></div>
                {checked ? <span className="rd-pill ok"><CheckCircle2 />Online · just now</span>
                  : <><span className="rd-pill bad"><XCircle />Offline</span><button type="button" className="qx-btn ghost" onClick={() => setChecked(true)}>Check Again</button></>}
              </div>
              {checked ? null : (
                <div className="rd-devwarn"><XCircle />The corridor screen hasn't answered for the last 3 checks. Court users there won't see their matter called until it is back; the kiosk and phones still tell them.</div>
              )}
            </div>
            <div className="qx-card rd-device">
              <div className="rd-devtop"><Monitor /><div><b>Information Desk Tablet<span className="rd-pill"><Lock />Administrators Only</span></b><small>Donna Paulsen · checks in court users who need help</small></div>
                <span className="rd-pill ok"><CheckCircle2 />Online · seen 3 min ago</span></div>
              <div className="rd-devnote"><Lock />Only the Court Administrator can change this tablet. You can still see who it checked in. <button type="button" className="rd-linkbtn">Ask Rachel Zane To Change It</button></div>
            </div>
          </>
        ) : at === 'rooms' ? (
          <>
            <div className="rd-sethead"><div><h2 className="rd-h2">Courtrooms & Hours</h2><p>Each courtroom, who usually presides, and when it sits.</p></div><button type="button" className="qx-btn"><Plus />Add A Courtroom</button></div>
            <div className="qx-card">
              {ROOMS.map((r) => (
                <div key={r.key} className="qx-setrow"><div><b>{r.name}</b><small>{r.division} · {r.judge}</small></div><span className="rd-pill"><Clock />10:00 AM – 4:00 PM</span></div>
              ))}
            </div>
          </>
        ) : at === 'lyne' ? (
          <>
            <div className="rd-sethead"><div><h2 className="rd-h2">Lyne, Your Assistant</h2><p>What Lyne watches for you, and who it tells.</p></div></div>
            <div className="qx-card rd-lynecard"><LyneMascot size={84} wave /><div><b>Lyne is watching 6 courtrooms</b><small>Flags a courtroom before it falls behind, a matter before its next date, and a target before it slips.</small></div></div>
          </>
        ) : (
          <>
            <div className="rd-sethead"><div><h2 className="rd-h2">{item.label}</h2><p>This section keeps what it has today, moved under this menu.</p></div></div>
            <div className="qx-card rd-pad"><p className="rd-dim">The same fields as the current Settings tab, in the same order.</p></div>
          </>
        )}
      </section>
    </div>
  );
}
