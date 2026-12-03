/**
 * BoardPreview — DEV-ONLY preview of the supervisor's Clerk Assignment (Desk
 * Assignment outside a court), with invented data. Registered only when
 * import.meta.env.DEV is true, so it can never ship. The board itself is the
 * live component (AssignBoard), so this shows exactly what the real screen draws.
 *
 * Switch between a court and a tax office with the control at the bottom
 * right: the layout is the same, only the words and the line of chips change
 * (each courtroom in a court, each service elsewhere).
 */
import { useState } from 'react';
import {
  BarChart3, CalendarClock, FolderSearch, Grid3x3, Hand, Headphones,
  LayoutGrid, MapPin, Target, UserRound, Users,
} from 'lucide-react';
import { Head, Shell, type QxNav } from '@/design/ui';
import { AssignBoard, type BoardAcross, type BoardDesk, type BoardPerson, type BoardToday, type BoardWords } from '@/components/dashboard/AssignBoard';

type Sector = 'court' | 'tax';
type Desk = Omit<BoardDesk, 'barLabels'>;
type Scene = {
  title: string; sub: string;
  words: BoardWords; target: number; brandSub: string; context: string; account: { name: string; role: string };
  nav: QxNav[]; desks: Desk[]; people: BoardPerson[]; today: BoardToday; across: BoardAcross[];
};

const HALF_HOURS = ['9:00', '9:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '1:00', '1:30', '2:00', '2:30', '3:00'];
const COURT: Scene = {
  title: 'Clerk Assignment', sub: 'Put a clerk in each courtroom for the day.',
  words: {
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
  title: 'Desk Assignment', sub: 'Who sits where this shift, and where the holes are',
  words: {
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
      <div className="ab-dev">
        {(['court', 'tax'] as Sector[]).map((k) => (
          <button key={k} type="button" className={sector === k ? 'on' : ''} onClick={() => setSector(k)}>
            {k === 'court' ? 'Court' : 'Tax Office'}
          </button>
        ))}
      </div>
      <Shell brand="Lyne" brandSub={s.brandSub} nav={s.nav} active="desks" onNav={() => undefined}
        theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        account={s.account}
        context={<><MapPin size={13} /><span>{s.context.split(' · ')[0]}</span><b>· {s.context.split(' · ')[1]}</b></>}
        head={<Head title={s.title} sub={s.sub} live="Live" />}>
        <AssignBoard key={sector} words={s.words} target={s.target} today={s.today} across={s.across} people={s.people}
          desks={s.desks.map((d) => ({ ...d, barLabels: HALF_HOURS.slice(0, d.bars.length) }))}
          onAsk={() => undefined} />
      </Shell>
    </>
  );
}
