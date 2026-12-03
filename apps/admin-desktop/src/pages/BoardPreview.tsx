/**
 * BoardPreview — DEV-ONLY mock of the redesigned Section Board (the Division
 * Board in a court), for the owner to approve before it is built. Registered
 * only when import.meta.env.DEV is true, so it can never ship. Every name and
 * number here is invented.
 *
 * Switch between a court and a tax office with the control at the bottom
 * right: the layout is the same, only the words and the line of chips change
 * (each courtroom in a court, each service elsewhere).
 */
import { useMemo, useState, type DragEvent, type ReactElement } from 'react';
import {
  AlertTriangle, BarChart3, CalendarClock, CheckCircle2, FolderSearch, Grid3x3, Hand, Headphones,
  LayoutGrid, LayoutList, MapPin, MessageCircle, Plus, Target, UserRound, Users, XCircle,
} from 'lucide-react';
import { Head, InlineSearch, Row, Select, Shell, Table, avatarStyle, initials, type QxNav } from '@/design/ui';
import './boardPreview.css';

type Sector = 'court' | 'tax';
type Mark = 'ontrack' | 'behind' | 'overrun';
type Desk = {
  id: string; label: string; group: string; staffId: string | null;
  waiting: number; done: number; listed?: number;
  /** Longest wait to be called, in minutes, each half hour from 9:00 to now. */
  bars: number[];
  /** What is before the desk when nothing is wrong. */
  now: string;
  /** What is wrong when the desk is staffed but behind. */
  problem?: string;
  /** The same, as the end of a sentence that starts with the desk's name. */
  says?: string;
};
type Person = { id: string; name: string; state: 'available' | 'break' | 'off'; note: string };
type Words = {
  board: string; boardSub: string; staff: string; staffMany: string; desk: string; deskMany: string;
  on: string; allChips: string; served: string; section: string; place: string; across: string; byDesk: boolean;
  sectionMany: string;
};
type Scene = {
  words: Words; target: number; brandSub: string; context: string; account: { name: string; role: string };
  nav: QxNav[]; desks: Desk[]; people: Person[];
  today: { title: string; note: string; parts: Array<{ label: string; n: number; color: string }> };
  across: Array<{ name: string; mark: Mark; note: string; yours?: boolean }>;
};

const HALF_HOURS = ['9:00', '9:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '1:00', '1:30', '2:00', '2:30', '3:00'];
const MARK_LABEL: Record<Mark, string> = { ontrack: 'On Track', behind: 'Falling Behind', overrun: 'Overrun' };
const MARK_ICON = { ontrack: CheckCircle2, behind: AlertTriangle, overrun: XCircle } as const;
const MARK_COLOR: Record<Mark, string> = { ontrack: 'var(--c-primary)', behind: 'var(--c-warn)', overrun: 'var(--c-bad)' };
/** Past this many times the target a desk is Overrun rather than Falling Behind. */
const OVERRUN_AT = 1.6;

const markOf = (d: Desk, target: number): Mark => {
  const last = d.bars[d.bars.length - 1];
  return last <= target ? 'ontrack' : last <= target * OVERRUN_AT ? 'behind' : 'overrun';
};

const COURT: Scene = {
  words: {
    board: 'Division Board', boardSub: 'How your division is covered right now, and how the rest of the court is doing',
    staff: 'Clerk', staffMany: 'Clerks', desk: 'Courtroom', deskMany: 'Courtrooms', on: 'In', allChips: 'All Courtrooms',
    served: 'Dealt With', section: 'Division', place: 'Justice Row Courthouse', across: 'Across The Court', byDesk: true,
    sectionMany: 'Divisions',
  },
  target: 45,
  brandSub: 'Pearson Specter',
  context: 'Justice Row Courthouse · Criminal Division',
  account: { name: 'Mike Ross', role: 'Registry Supervisor' },
  nav: [
    { key: 'overview', label: 'Division Board', icon: LayoutGrid, group: 'Main' },
    { key: 'desks', label: 'Clerk Assignment', icon: Hand, group: 'Main' },
    { key: 'staff', label: 'Clerks', icon: Users, group: 'Main' },
    { key: 'week', label: 'Sittings', icon: CalendarClock, group: 'Main' },
    { key: 'cases', label: 'Matters', icon: FolderSearch, group: 'Main' },
    { key: 'users', label: 'Court Users', icon: UserRound, group: 'Main' },
    { key: 'stats', label: 'Statistics', icon: BarChart3, group: 'Analyse' },
    { key: 'busy', label: 'Busy Times', icon: Grid3x3, group: 'Analyse' },
    { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
    { key: 'support', label: 'Help & Support', icon: Headphones, group: 'Account' },
  ],
  desks: [
    { id: 'c11', label: 'Court No. 11', group: 'Court No. 11', staffId: 'k1', waiting: 4, done: 5, listed: 12,
      bars: [12, 18, 25, 30, 41, 52, 66, 80, 95, 110, 124, 138, 150], now: '', problem: 'Nobody called since 10:17 · 4 waiting', says: 'has called nobody since 10:17, with 4 waiting' },
    { id: 'c20', label: 'Court No. 20', group: 'Court No. 20', staffId: null, waiting: 3, done: 4, listed: 9,
      bars: [10, 14, 20, 26, 31, 38, 44, 50, 47, 55, 58, 61, 63], now: '', problem: 'Longest wait 63 min · 3 waiting', says: 'has had someone waiting 63 min' },
    { id: 'c9', label: 'Court No. 9', group: 'Court No. 9', staffId: 's1', waiting: 3, done: 7, listed: 11,
      bars: [8, 12, 20, 28, 35, 44, 40, 46, 51, 49, 54, 57, 58], now: '', problem: 'Longest wait 58 min · 3 waiting', says: 'has had someone waiting 58 min' },
    { id: 'c18', label: 'Court No. 18', group: 'Court No. 18', staffId: 'a1', waiting: 2, done: 8, listed: 10,
      bars: [6, 10, 15, 22, 30, 26, 31, 35, 28, 24, 30, 27, 22], now: 'Hearing R v. Thompson' },
    { id: 'c16', label: 'Court No. 16', group: 'Court No. 16', staffId: 'p1', waiting: 1, done: 6, listed: 10,
      bars: [9, 14, 21, 25, 33, 38, 29, 31, 36, 30, 26, 22, 19], now: 'Hearing R v. Spence' },
    { id: 'c14', label: 'Court No. 14', group: 'Court No. 14', staffId: 'd1', waiting: 0, done: 9, listed: 9,
      bars: [5, 9, 14, 20, 24, 18, 15, 12, 9, 6, 4, 2, 1], now: 'List finished for today' },
  ],
  people: [
    { id: 'k1', name: 'Kevin Lindo', state: 'available', note: '' },
    { id: 's1', name: 'Shanice Morgan', state: 'available', note: '' },
    { id: 'a1', name: 'Annette Shaw', state: 'available', note: '' },
    { id: 'p1', name: 'Petrina Hall', state: 'available', note: '' },
    { id: 'd1', name: 'Dwayne Francis', state: 'available', note: '' },
    { id: 't1', name: 'Tamara Reid', state: 'available', note: 'Free since 1:40' },
    { id: 'w1', name: 'Andre Walters', state: 'available', note: 'Free since 2:05' },
    { id: 'n1', name: 'Nadine Clarke', state: 'break', note: 'Back at 3:15' },
    { id: 'g1', name: 'Gregory Mills', state: 'break', note: 'Back at 3:30' },
    { id: 'r1', name: 'Ricardo Gayle', state: 'off', note: 'On leave' },
    { id: 'h1', name: 'Hope Barrett', state: 'off', note: 'Not in today' },
  ],
  today: {
    title: '62 Matters Listed Today', note: 'Every division',
    parts: [
      { label: 'Dealt With', n: 31, color: 'var(--c-primary)' },
      { label: 'Before The Court', n: 6, color: 'var(--c-primary-bright)' },
      { label: 'Waiting', n: 14, color: 'var(--c-second)' },
      { label: 'Not Arrived', n: 11, color: 'var(--c-faint)' },
    ],
  },
  across: [
    { name: 'Criminal', mark: 'behind', note: '2 of 6 behind', yours: true },
    { name: 'Civil', mark: 'ontrack', note: 'All on time' },
    { name: 'Traffic', mark: 'overrun', note: '38 waiting' },
    { name: 'Family', mark: 'ontrack', note: 'All on time' },
  ],
};

const TAX: Scene = {
  words: {
    board: 'Section Board', boardSub: 'How your section is covered right now, and how the rest of the branch is doing',
    staff: 'Staff', staffMany: 'Staff', desk: 'Window', deskMany: 'Windows', on: 'On', allChips: 'All Services',
    served: 'Served', section: 'Section', place: 'Half Way Tree', across: 'Across The Branch', byDesk: false,
    sectionMany: 'Sections',
  },
  target: 20,
  brandSub: 'Lignum',
  context: 'Half Way Tree · Motor Vehicle Section',
  account: { name: 'Tanya Reid', role: 'Supervisor' },
  nav: [
    { key: 'overview', label: 'Section Board', icon: LayoutGrid, group: 'Main' },
    { key: 'desks', label: 'Desk Assignment', icon: Hand, group: 'Main' },
    { key: 'staff', label: 'Staff', icon: Users, group: 'Main' },
    { key: 'sessions', label: 'Sessions', icon: CalendarClock, group: 'Main' },
    { key: 'busy', label: 'Busy Times', icon: Grid3x3, group: 'Analyse' },
    { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
    { key: 'support', label: 'Help & Support', icon: Headphones, group: 'Account' },
  ],
  desks: [
    { id: 'mv3', label: 'MV-3', group: 'Motor Vehicle Registration', staffId: null, waiting: 6, done: 14,
      bars: [4, 6, 9, 12, 15, 18, 22, 25, 27, 30, 33, 35, 38], now: '', problem: 'Longest wait 38 min · 6 waiting in this line', says: 'has had someone waiting 38 min' },
    { id: 'mv2', label: 'MV-2', group: 'Motor Vehicle Registration', staffId: 'm2', waiting: 6, done: 27,
      bars: [5, 7, 10, 12, 14, 17, 19, 21, 20, 23, 22, 24, 25], now: '', problem: 'Longest wait 25 min · 6 waiting in this line', says: 'has had someone waiting 25 min' },
    { id: 'mv1', label: 'MV-1', group: 'Motor Vehicle Registration', staffId: 'm1', waiting: 6, done: 31,
      bars: [4, 6, 9, 12, 15, 14, 17, 19, 16, 18, 15, 17, 16], now: 'Serving A142' },
    { id: 'dl2', label: 'DL-2', group: "Driver's Licence", staffId: 'm4', waiting: 4, done: 22,
      bars: [3, 5, 8, 11, 14, 16, 19, 22, 24, 23, 25, 27, 29], now: '', problem: 'Longest wait 29 min · 4 waiting in this line', says: 'has had someone waiting 29 min' },
    { id: 'dl1', label: 'DL-1', group: "Driver's Licence", staffId: 'm3', waiting: 4, done: 25,
      bars: [3, 5, 7, 9, 12, 14, 13, 15, 14, 16, 15, 14, 13], now: 'Serving D088' },
    { id: 'fc1', label: 'FC-1', group: 'Fitness Certificate', staffId: 'm5', waiting: 1, done: 18,
      bars: [2, 4, 6, 8, 9, 11, 10, 9, 8, 10, 9, 7, 6], now: 'Serving F031' },
  ],
  people: [
    { id: 'm1', name: 'Sandra Williams', state: 'available', note: '' },
    { id: 'm2', name: 'Marcia Brown', state: 'available', note: '' },
    { id: 'm3', name: 'Kayla Grant', state: 'available', note: '' },
    { id: 'm4', name: 'Omar Bennett', state: 'available', note: '' },
    { id: 'm5', name: 'Rohan Case', state: 'available', note: '' },
    { id: 'm6', name: 'Lisa Campbell', state: 'available', note: 'Free since 2:10' },
    { id: 'm7', name: 'Devon Hall', state: 'available', note: 'Free since 2:40' },
    { id: 'm8', name: 'Simone Clarke', state: 'break', note: 'Back at 3:20' },
    { id: 'm9', name: 'Paul Edwards', state: 'off', note: 'Not in today' },
  ],
  today: {
    title: '214 Customers Today', note: 'Every section',
    parts: [
      { label: 'Served', n: 151, color: 'var(--c-primary)' },
      { label: 'Being Served', n: 9, color: 'var(--c-primary-bright)' },
      { label: 'Waiting', n: 38, color: 'var(--c-second)' },
      { label: 'Left Without Being Served', n: 16, color: 'var(--c-faint)' },
    ],
  },
  across: [
    { name: 'Motor Vehicle', mark: 'behind', note: '3 of 6 behind', yours: true },
    { name: 'Registrations', mark: 'ontrack', note: 'All on time' },
    { name: 'Cashiers', mark: 'overrun', note: '41 waiting' },
    { name: 'Property Tax', mark: 'ontrack', note: 'All on time' },
  ],
};

const SCENES: Record<Sector, Scene> = { court: COURT, tax: TAX };

export default function BoardPreview() {
  const [sector, setSector] = useState<Sector>('court');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const s = SCENES[sector];
  return (
    <>
      <div className="bp-dev">
        {(['court', 'tax'] as Sector[]).map((k) => (
          <button key={k} type="button" className={sector === k ? 'on' : ''} onClick={() => setSector(k)}>
            {k === 'court' ? 'Court' : 'Tax Office'}
          </button>
        ))}
      </div>
      <Shell brand="Lyne" brandSub={s.brandSub} nav={s.nav} active="overview" onNav={() => undefined}
        theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        account={s.account}
        context={<><MapPin size={13} /><span>{s.context.split(' · ')[0]}</span><b>· {s.context.split(' · ')[1]}</b></>}
        head={<Head title={s.words.board} sub={s.words.boardSub} live="Live" />}>
        <Board key={sector} scene={s} />
      </Shell>
    </>
  );
}

type DeskState = Mark | 'empty';
type Issue = { d: Desk; bad: boolean; text: string; place: boolean };
const STATE_ORDER: Record<DeskState, number> = { empty: 0, overrun: 1, behind: 2, ontrack: 3 };

function Board({ scene }: { scene: Scene }) {
  const { words: w, target } = scene;
  const [at, setAt] = useState<Record<string, string | null>>(() => Object.fromEntries(scene.desks.map((d) => [d.id, d.staffId])));
  /** Desks someone was put on here: the warning that was about them is cleared. */
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [want, setWant] = useState<'all' | DeskState>('all');
  const [sort, setSort] = useState('status');
  const [chips, setChips] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [picked, setPicked] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  const person = (id: string | null | undefined) => (id ? scene.people.find((p) => p.id === id) || null : null);
  const deskOf = (pid: string) => scene.desks.find((d) => at[d.id] === pid) || null;
  const stateOf = (d: Desk): DeskState => (!at[d.id] ? 'empty' : fresh.has(d.id) ? 'ontrack' : markOf(d, target));
  const stateLabel = (s: DeskState) => (s === 'empty' ? 'Empty' : MARK_LABEL[s]);
  const stateColor = (s: DeskState) => (s === 'empty' ? 'var(--c-faint)' : MARK_COLOR[s]);
  const count = (s: DeskState) => scene.desks.filter((d) => stateOf(d) === s).length;

  const groups = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of scene.desks) m.set(d.group, w.byDesk ? d.waiting : Math.max(m.get(d.group) || 0, d.waiting));
    return [...m.entries()];
  }, [scene.desks, w.byDesk]);

  const placed = new Set(Object.values(at).filter(Boolean) as string[]);
  const available = scene.people.filter((p) => p.state === 'available' && !placed.has(p.id));
  const onBreak = scene.people.filter((p) => p.state === 'break');
  const onDesk = scene.people.filter((p) => placed.has(p.id));
  const off = scene.people.filter((p) => p.state === 'off');

  /* What needs the supervisor, worst first. Recomputed from who is where, so
     putting someone on a desk takes it off this list straight away. */
  const issues: Issue[] = scene.desks.flatMap((d): Issue[] => {
    const s = stateOf(d);
    if (s === 'empty') return d.waiting ? [{ d, bad: true, text: `No ${w.staff.toLowerCase()} · ${d.waiting} waiting`, place: true }] : [];
    if (s === 'ontrack') return [];
    return [{ d, bad: s === 'overrun', text: d.problem || MARK_LABEL[s], place: false }];
  }).sort((a, b) => Number(b.bad) - Number(a.bad) || Number(b.place) - Number(a.place) || b.d.waiting - a.d.waiting);
  const across = scene.across.map((a) => (a.yours
    ? { ...a, mark: (issues.some((i) => i.bad) ? 'overrun' : issues.length ? 'behind' : 'ontrack') as Mark,
        note: issues.length ? `${issues.length} of ${scene.desks.length} need you` : 'All on time' }
    : a));

  const shown = scene.desks
    .filter((d) => want === 'all' || stateOf(d) === want)
    .filter((d) => !chips.size || chips.has(d.group))
    .filter((d) => {
      const needle = q.trim().toLowerCase();
      return !needle || `${d.label} ${d.group} ${person(at[d.id])?.name || ''}`.toLowerCase().includes(needle);
    })
    .sort((a, b) => {
      if (sort === 'waiting') return b.waiting - a.waiting;
      if (sort === 'wait') return b.bars[b.bars.length - 1] - a.bars[a.bars.length - 1];
      if (sort === 'name') return (person(at[a.id])?.name || '~').localeCompare(person(at[b.id])?.name || '~');
      return STATE_ORDER[stateOf(a)] - STATE_ORDER[stateOf(b)] || b.waiting - a.waiting;
    });

  const place = (deskId: string, pid: string) => {
    setAt((cur) => {
      const next = { ...cur };
      for (const k of Object.keys(next)) if (next[k] === pid) next[k] = null;
      next[deskId] = pid;
      return next;
    });
    setFresh((cur) => new Set(cur).add(deskId));
    setPicked(null);
  };
  const takeOff = (deskId: string) => {
    setAt((cur) => ({ ...cur, [deskId]: null }));
    setFresh((cur) => { const next = new Set(cur); next.delete(deskId); return next; });
  };
  const toggleChip = (g: string) => setChips((cur) => {
    const next = new Set(cur);
    if (next.has(g)) next.delete(g); else next.add(g);
    return next;
  });
  const focusDesk = (d: Desk) => { setChips(new Set([d.group])); setWant('all'); setQ(''); };
  const dropProps = (deskId: string) => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(deskId); },
    onDragLeave: () => setOver((o) => (o === deskId ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain');
      if (id) place(deskId, id);
      setOver(null); setDragging(false);
    },
  });

  const tile = (p: Person, movable: boolean, sub: string) => (
    <button key={p.id} type="button" className={`bp-tile${movable ? '' : ' still'}${picked === p.id ? ' picked' : ''}`}
      draggable={movable}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); setDragging(true); }}
      onDragEnd={() => { setDragging(false); setOver(null); }}
      onClick={() => movable && setPicked(picked === p.id ? null : p.id)}
      title={movable ? `Drag ${p.name} onto a ${w.desk.toLowerCase()}, or tap them and then its square` : undefined}>
      <span className="qx-av" style={avatarStyle(p.name)}>{initials(p.name)}</span>
      <span className="nm"><b>{p.name}</b><small>{sub}</small></span>
    </button>
  );
  const firstFree = available[0];
  const top = issues[0];
  const headline = !issues.length ? `Every ${w.desk} Is Covered And On Time`
    : issues.length === 1 ? `${issues[0].d.label} Needs You`
      : issues.length === 2 ? `${issues[0].d.label} And ${issues[1].d.label} Need You`
        : `${issues.length} ${w.deskMany} Need You`;
  const says = (i: Issue) => (i.place ? `${i.d.label} has no ${w.staff.toLowerCase()}, with ${i.d.waiting} waiting` : `${i.d.label} ${i.d.says || 'is behind'}`);
  const summary = !issues.length
    ? `Nothing in your ${w.section.toLowerCase()} needs you right now. This changes the moment a ${w.desk.toLowerCase()} falls behind or is left without a ${w.staff.toLowerCase()}.`
    : `${issues.slice(0, 2).map(says).join(', and ')}.${issues.length > 2 ? ` ${issues.length - 2} more below.` : ''}`;
  const parts = scene.today.parts;
  const total = parts.reduce((n, p) => n + p.n, 0);
  const states: DeskState[] = ['empty', 'overrun', 'behind', 'ontrack'];

  return (
    <div className="bp-page">
      {/* The whole location first, full width, so the section is never read
          on its own. Built from who is where, so placing someone updates it. */}
      <div className="qx-card bp-syn">
        <div className="bp-synhead">
          <span className={`bp-synicon${issues.some((i) => i.bad) ? ' bad' : ''}`}>{issues.length ? <AlertTriangle /> : <CheckCircle2 />}</span>
          <div className="bp-syntext">
            <h3>{headline}</h3>
            <p>{summary}</p>
          </div>
          <div className="bp-synact">
            {top && top.place && firstFree
              ? <button type="button" className="qx-btn" onClick={() => place(top.d.id, firstFree.id)}>Put {firstFree.name} {w.on} {top.d.label}</button>
              : top ? <button type="button" className="qx-btn" onClick={() => focusDesk(top.d)}>Show {top.d.label}</button> : null}
            <button type="button" className="qx-btn ghost" title="Ask Lyne is part of the chatbot work in the plan"><MessageCircle />Ask Lyne</button>
          </div>
        </div>
        <div className="bp-halves">
          <div className="bp-half">
            <div className="bp-eb">Right Now · {w.place}</div>
            <div className="bp-halftitle">{scene.today.title}<small>{scene.today.note}</small></div>
            <div className="bp-bigrow">
              <div className="bp-big"><b>{parts[0].n}</b><small>{parts[0].label}</small></div>
              <div className="bp-bigbar">
                <div className="bp-split">
                  {parts.map((p) => <i key={p.label} style={{ width: `${(p.n / total) * 100}%`, background: p.color }} />)}
                </div>
                <div className="bp-chips">
                  {parts.slice(1).map((p) => <span key={p.label} className="bp-chip">{p.label}<b style={{ background: p.color }}>{p.n}</b></span>)}
                </div>
              </div>
            </div>
            <div className="bp-look">
              {issues.length ? 'Needs A Look' : `Nothing in your ${w.section.toLowerCase()} needs a look.`}
              {issues.slice(0, 4).map((i) => (
                <button key={i.d.id} type="button" onClick={() => focusDesk(i.d)}>
                  <span className="bp-dot" style={{ background: i.bad ? 'var(--c-bad)' : 'var(--c-warn)' }} />{i.d.label}
                </button>
              ))}
            </div>
          </div>
          <div className="bp-half">
            <div className="bp-eb">{w.across}</div>
            <div className="bp-halftitle">
              {across.filter((a) => a.mark === 'ontrack').length} Of {across.length} {w.sectionMany} On Time
            </div>
            <div className="bp-nodes">
              {across.map((a) => {
                const Icon = MARK_ICON[a.mark];
                return (
                  <div key={a.name} className={`bp-node${a.yours ? ' yours' : ''}`}>
                    <span className={`ic ${a.mark}-tone`}><Icon /></span>
                    <b>{a.name}{a.yours ? <span className="qx-tag">Yours</span> : null}</b>
                    <small className={`${a.mark}-text`}>{a.note}</small>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="bp-bhead">
        <h2>{w.deskMany} In Your {w.section}</h2>
        <p>
          {scene.desks.length} {w.deskMany.toLowerCase()} · {count('ontrack')} On Track · {count('behind')} Falling Behind · {count('overrun')} Overrun
          {count('empty') ? ` · ${count('empty')} Empty` : ''}, from each {w.desk.toLowerCase()}'s longest wait against the {target} min target.
        </p>
        <div className="bp-split" title={`Overrun past ${Math.round(target * OVERRUN_AT)} min`}>
          {states.map((s) => <i key={s} style={{ width: `${(count(s) / scene.desks.length) * 100}%`, background: stateColor(s) }} />)}
        </div>
      </div>

      <div className="bp-filters">
        <InlineSearch value={q} onChange={setQ} placeholder={`Search ${w.staffMany} Or ${w.deskMany}…`} />
        <span className="bp-grow" />
        <div className="bp-seg" role="group" aria-label="View">
          <button type="button" className={view === 'grid' ? 'on' : ''} aria-label="Cards" onClick={() => setView('grid')}><LayoutGrid /></button>
          <button type="button" className={view === 'list' ? 'on' : ''} aria-label="List" onClick={() => setView('list')}><LayoutList /></button>
        </div>
        <div className="bp-seg" role="group" aria-label="Status">
          <button type="button" className={want === 'all' ? 'on' : ''} onClick={() => setWant('all')}>All<small>{scene.desks.length}</small></button>
          {states.filter((s) => s !== 'empty' || count('empty')).map((s) => (
            <button key={s} type="button" className={want === s ? 'on' : ''} onClick={() => setWant(s)}>{stateLabel(s)}<small>{count(s)}</small></button>
          ))}
        </div>
        <Select label="Sort" value={sort} onChange={setSort}
          options={[['status', 'Sort: Status'], ['waiting', 'Sort: Most Waiting'], ['wait', 'Sort: Longest Wait'], ['name', 'Sort: Name']]} />
      </div>

      {/* Every courtroom (every service elsewhere) on one line: All, one, or several. */}
      <div className="bp-line" role="group" aria-label={w.allChips}>
        <button type="button" className={chips.size ? '' : 'on'} onClick={() => setChips(new Set())}>{w.allChips}</button>
        {groups.map(([g, n]) => (
          <button key={g} type="button" className={chips.has(g) ? 'on' : ''} aria-pressed={chips.has(g)} onClick={() => toggleChip(g)}>
            {g}<small>{n} waiting</small>
          </button>
        ))}
      </div>

      {/* The cards and the people side by side, so the panel sits level with what it fills. */}
      <div className="bp-wrap">
        <div className="bp-col">
            {view === 'grid' ? (
              <div className="bp-cards">
                {shown.map((d) => {
                  const who = person(at[d.id]);
                  if (!who) {
                    /* Sunken and dashed, like the old board's empty desk: something
                       is missing here. Red while people wait, grey when nobody does. */
                    return (
                      <div key={d.id} className={`bp-emptycard${d.waiting ? ' alert' : ''}${picked || dragging ? ' target' : ''}${over === d.id ? ' dropping' : ''}`}
                        {...dropProps(d.id)} onClick={() => picked && place(d.id, picked)}
                        title={`Drag a ${w.staff.toLowerCase()} here, or tap one and then this ${w.desk.toLowerCase()}`}>
                        <span className="bp-hole" aria-hidden="true" />
                        <b>Empty {w.desk}</b>
                        <small>{d.label}{w.byDesk ? '' : ` · ${d.group}`}</small>
                        {d.waiting
                          ? <span className="bp-waitpill">{d.waiting} Waiting</span>
                          : <span className="bp-quiet">Nobody Waiting</span>}
                      </div>
                    );
                  }
                  const s = stateOf(d) as Mark;
                  const Icon = MARK_ICON[s];
                  const cleared = fresh.has(d.id);
                  return (
                    <div key={d.id} className={`qx-card bp-card${over === d.id ? ' dropping' : ''}`} {...dropProps(d.id)}>
                      <div className="bp-top">
                        <button type="button" className={`qx-av bp-sq${picked ? ' target' : ''}`} style={avatarStyle(who.name)}
                          title={picked ? 'Place them here' : `Tap to take ${who.name} off`}
                          onClick={() => (picked ? place(d.id, picked) : takeOff(d.id))}>{initials(who.name)}</button>
                        <div className="bp-who">
                          <b>{who.name}</b>
                          <small>{d.label} · {w.byDesk ? w.place : d.group}</small>
                        </div>
                      </div>
                      <div className="bp-mid">
                        <div className="bp-markcol">
                          <span className={`bp-mark ${s}-tone`}><Icon />{MARK_LABEL[s]}</span>
                          <small>{d.waiting} waiting</small>
                        </div>
                        <Bars values={d.bars} target={target} cleared={cleared} />
                      </div>
                      <div className="bp-foot">
                        {cleared
                          ? <span className="ok"><CheckCircle2 /><em>Placed just now · {d.waiting ? `${d.waiting} waiting to be called` : 'nobody waiting'}</em></span>
                          : s !== 'ontrack' && d.problem
                            ? <span className={s === 'overrun' ? 'bad' : 'warn'}><AlertTriangle /><em>{d.problem}</em></span>
                            : <span><em>{d.now || '—'}</em></span>}
                        <span>{w.served} {d.done}{d.listed ? ` of ${d.listed}` : ' today'}</span>
                      </div>
                    </div>
                  );
                })}
                {!shown.length ? <div className="qx-empty">Nothing matches these filters.</div> : null}
              </div>
            ) : (
              <div className="qx-card">
                <Table grid={LIST_GRID} columns={[w.staff, w.desk, 'Status', 'Waiting', 'Longest Wait', w.served]}
                  items={shown} empty="Nothing matches these filters."
                  renderRow={(d) => {
                    const who = person(at[d.id]);
                    const s = stateOf(d);
                    return (
                      <Row key={d.id} grid={LIST_GRID}>
                        <div className="qx-cellmain">
                          {who ? <span className="qx-av" style={avatarStyle(who.name)}>{initials(who.name)}</span> : null}
                          <div className="qx-clip"><b>{who ? who.name : `No ${w.staff}`}</b><small>{w.byDesk ? w.place : d.group}</small></div>
                        </div>
                        <div className="qx-clip" style={{ fontSize: 12.5, fontWeight: 700 }}>{d.label}</div>
                        <div><span className={`bp-mini ${s === 'empty' ? 'empty' : s}-tone`}>{stateLabel(s)}</span></div>
                        <div className="qx-num">{d.waiting}</div>
                        <div className="qx-num">{d.bars[d.bars.length - 1]} min</div>
                        <div className="qx-num">{d.done}{d.listed ? <u> of {d.listed}</u> : null}</div>
                      </Row>
                    );
                  }} />
              </div>
            )}
        </div>

        {/* The people, where the reference has its assistant: small tiles in
            separate areas, dragged onto a card's square. */}
        <aside className="bp-aside">
          {/* One backing card; each group is its own small sunken section in it. */}
          <div className="qx-card bp-people">
            <div className="bp-peoplehead">
              <h3>{w.staffMany}<span className="qx-count">{scene.people.length}</span></h3>
              <p>Drag someone onto a {w.desk.toLowerCase()}, or tap them and then the {w.desk.toLowerCase()}.</p>
            </div>
            <Well title="Available" note="Free to place" people={available} render={(p) => tile(p, true, p.note || 'Free now')} />
            <Well title={`${w.on} A ${w.desk}`} note="Drag to move" people={onDesk} render={(p) => tile(p, true, deskOf(p.id)?.label || '')} />
            <Well title="On A Break" people={onBreak} render={(p) => tile(p, false, p.note)} />
            <Well title="Not In Today" people={off} render={(p) => tile(p, false, p.note)} />
          </div>
        </aside>
      </div>
    </div>
  );
}

const LIST_GRID = 'minmax(0,1.6fr) minmax(0,1.1fr) 130px 76px 104px 104px';

function Well({ title, note, people, render }: { title: string; note?: string; people: Person[]; render: (p: Person) => ReactElement }) {
  return (
    <section className="bp-well">
      <div className="bp-wellhead">
        <h4>{title}<span className="qx-count">{people.length}</span></h4>
        {note ? <small>{note}</small> : null}
      </div>
      {people.length ? <div className="bp-tiles">{people.map(render)}</div> : <div className="bp-none">Nobody right now.</div>}
    </section>
  );
}

/** One bar per half hour: the longest wait to be called, against the target. */
function Bars({ values, target, cleared }: { values: number[]; target: number; cleared?: boolean }) {
  const top = Math.max(target * 2, ...values);
  return (
    <div className="bp-bars">
      <div className="bp-barrow" role="img" aria-label={`Longest wait each half hour today; the latest is ${values[values.length - 1]} minutes`}>
        <i className="bp-target" style={{ bottom: `${(target / top) * 100}%` }} title={`Target ${target} min`} />
        {values.map((v, i) => (
          <span key={HALF_HOURS[i]} className={`${v > target ? 'over' : ''}${i === values.length - 1 && !cleared ? ' now' : ''}`}
            style={{ height: `${Math.max(6, (v / top) * 100)}%` }} title={`${HALF_HOURS[i]} · ${v} min`} />
        ))}
      </div>
      <div className="bp-barlabels"><small>9:00</small><small>Now</small></div>
    </div>
  );
}
