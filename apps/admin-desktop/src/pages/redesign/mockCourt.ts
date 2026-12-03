/**
 * Invented data for the dev-only redesign preview: one fictional court, its
 * courtrooms, clerks and a week of matters. Nothing here is real.
 */
export const COURT = 'Justice Row Courthouse';

export const ROOMS = [
  { key: 'c9', name: 'Court No. 9', clerk: 'Harvey Specter', judge: 'Justice S. Thistlewood', division: 'Criminal' },
  { key: 'c11', name: 'Court No. 11', clerk: 'Jessica Pearson', judge: 'Justice R. Calloway', division: 'Criminal' },
  { key: 'c18', name: 'Court No. 18', clerk: 'Kerry-Ann Dunmore', judge: 'Justice D. Ormsby', division: 'Civil' },
  { key: 'c20', name: 'Court No. 20', clerk: 'Jermaine Kilbride', judge: 'Justice P. Hartigan', division: 'Traffic' },
  { key: 'ch', name: 'Chambers', clerk: 'Sophia Everleigh', judge: 'Master K. Fenwick', division: 'Civil' },
  { key: 'vc', name: 'Video Conference', clerk: 'Louis Litt', judge: 'Justice A. Merriweather', division: 'Family' },
] as const;

export type Outcome = 'disposed' | 'next' | 'adjourned' | 'stood';
export const OUTCOME_LABEL: Record<Outcome, string> = {
  disposed: 'Disposed Of', next: 'Next Stage', adjourned: 'Adjourned', stood: 'Stood Down',
};
export const REASONS = ['Witness Absent', 'Attorney Absent', 'Court User Did Not Attend', 'File Not Ready', 'Court Ran Out Of Time'] as const;
export const HEARINGS = ['Mention', 'Trial', 'Plea', 'Sentencing', 'Bail Application', 'Case Management'] as const;

export type Matter = {
  id: string; ref: string; title: string; hearing: string; room: string; clerk: string; judge: string;
  day: string; dayLabel: string; called: string; ended: string; waited: number;
  outcome: Outcome; reason?: string; next?: string;
  /** Earlier appearances: true went ahead, false adjourned. */
  before: boolean[];
};

const PARTIES = ['Thompson', 'Campbell', 'Brown', 'Morris', 'Spence', 'Grant', 'Henry', 'Reid', 'Clarke', 'Gordon',
  'Francis', 'Lewis', 'Walker', 'Bailey', 'Stewart', 'Robinson', 'Wright', 'Edwards', 'Allen', 'Palmer'];

let seed = 20261203;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
const clock = (min: number) => {
  const h = Math.floor(min / 60); const m = min % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export const DAYS = [
  { key: '2026-12-03', label: 'Today · Thu 3 Dec', group: 'today' },
  { key: '2026-12-02', label: 'Yesterday · Wed 2 Dec', group: 'yesterday' },
  { key: '2026-12-01', label: 'Earlier This Week', group: 'earlier' },
  { key: '2026-11-30', label: 'Earlier This Week', group: 'earlier' },
] as const;

export const MATTERS: Matter[] = (() => {
  const out: Matter[] = [];
  let n = 0;
  for (const d of DAYS) {
    const count = d.group === 'today' ? 9 : 8;
    for (let i = 0; i < count; i += 1) {
      const room = pick(ROOMS);
      const crim = room.division === 'Criminal' || room.division === 'Traffic';
      const a = pick(PARTIES); let b = pick(PARTIES); if (b === a) b = 'Henry';
      const roll = rnd();
      const outcome: Outcome = roll < 0.32 ? 'disposed' : roll < 0.58 ? 'next' : roll < 0.86 ? 'adjourned' : 'stood';
      const calledAt = 9 * 60 + 40 + Math.floor(rnd() * 300);
      const before = Array.from({ length: Math.floor(rnd() * 4) }, () => rnd() > 0.45);
      n += 1;
      out.push({
        id: `m${n}`,
        ref: crim ? `HCC2026CR0${400 + n}` : `SU2026CV0${1700 + n * 3}`,
        title: crim ? `R v. ${a}` : `${a} v. ${b}`,
        hearing: pick(HEARINGS), room: room.name, clerk: room.clerk, judge: room.judge,
        day: d.key, dayLabel: d.label,
        called: clock(calledAt), ended: clock(calledAt + 6 + Math.floor(rnd() * 30)),
        waited: 12 + Math.floor(rnd() * 90),
        outcome,
        reason: outcome === 'adjourned' ? pick(REASONS) : undefined,
        next: outcome === 'adjourned' || outcome === 'next' ? pick(['14 Jan', '21 Jan', '28 Jan', '4 Feb', '11 Feb']) : undefined,
        before,
      });
    }
  }
  return out;
})();

export const WATCHERS = ['Mike Ross', 'Rachel Zane', 'Harold Gunderson'] as const;
