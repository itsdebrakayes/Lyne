/**
 * courtNav — the sidebar each tier sees in a court, and what each item is.
 *
 * Lyne's four tiers are spans of responsibility, and a court has the same four
 * (the Judiciary's Customer Service Charter escalates staff → Supervisor →
 * Court Administrator, under the Court Administration Division):
 *
 *   executive   Court Administration Division   every court in the island
 *   manager     Court Administrator             one court, all its courtrooms
 *   supervisor  Registry Supervisor             one division of that court
 *   line_staff  Courtroom Clerk                 one courtroom
 *
 * A court is not a branch with a Courts tab added: each tier gets a sidebar
 * built from the court day, and nothing on it is a bank's word. Every
 * dashboard asks navFor() for its sidebar, and courtHead() for the page head,
 * so the four court sidebars live here and nowhere else.
 */
import type { ElementType } from 'react';
import {
  BarChart3, Building2, CalendarCheck, CalendarClock, ClipboardCheck, Clock3, FileText, FolderSearch, Gavel, Grid3x3, Hand,
  Headphones, LayoutGrid, MonitorPlay, ScrollText, Settings, Target, TrendingUp, UserCheck, Users,
} from 'lucide-react';
import type { QxNav } from '@/design/ui';
import { linesHeading, lower, type SectorTerms } from '@/hooks/useSectorTerms';
import type { CourtsView } from './CourtsWorkspace';

export type CourtsRole = 'line_staff' | 'supervisor' | 'manager' | 'executive';
type Group = 'Main' | 'Analyse' | 'Account';

type CourtItem = {
  key: string;
  label: (t: SectorTerms) => string;
  icon: ElementType;
  group: Group;
  /** Drawn by CourtsTab when set; otherwise the dashboard's own screen for `key`. */
  view?: CourtsView;
  sub: (t: SectorTerms, place: string) => string;
};

const fixed = (s: string) => () => s;

/* The same item, worded for whichever tier holds it. */
const ITEM = {
  overview: (sub: CourtItem['sub']): CourtItem => ({ key: 'overview', label: fixed('Overview'), icon: LayoutGrid, group: 'Main', sub }),
  courtrooms: (label: string, sub: string): CourtItem => ({ key: 'courtrooms', label: label ? fixed(label) : (t) => t.service.many, icon: Gavel, group: 'Main', view: 'floor', sub: fixed(sub) }),
  sittings: (sub: string): CourtItem => ({ key: 'sittings', label: (t) => t.session.many, icon: CalendarClock, group: 'Main', view: 'week', sub: fixed(sub) }),
  matters: (sub: string): CourtItem => ({ key: 'matters', label: fixed('Matters'), icon: FolderSearch, group: 'Main', view: 'history', sub: fixed(sub) }),
  courtUsers: (): CourtItem => ({ key: 'customers', label: (t) => t.visitor.many, icon: Users, group: 'Main',
    sub: (t) => `Everyone who came to court: the parties, witnesses and attorneys. Find a ${lower(t.visitor.one)} by name or matter.` }),
  clerks: (sub: string): CourtItem => ({ key: 'staff', label: (t) => t.staff.many, icon: UserCheck, group: 'Main', sub: fixed(sub) }),
  endOfDay: (sub: string): CourtItem => ({ key: 'endofday', label: fixed('End Of Day'), icon: CalendarCheck, group: 'Analyse', view: 'day', sub: fixed(sub) }),
  statistics: (sub: string): CourtItem => ({ key: 'statistics', label: fixed('Statistics'), icon: BarChart3, group: 'Analyse', view: 'stats', sub: fixed(sub) }),
  busy: (sub: CourtItem['sub']): CourtItem => ({ key: 'busy', label: fixed('Busy Times'), icon: Grid3x3, group: 'Analyse', sub }),
  targets: (sub: string): CourtItem => ({ key: 'targets', label: fixed('Targets'), icon: Target, group: 'Analyse', sub: fixed(sub) }),
  reports: (sub: string): CourtItem => ({ key: 'reports', label: fixed('Reports'), icon: FileText, group: 'Analyse', sub: fixed(sub) }),
  settings: (sub: string): CourtItem => ({ key: 'settings', label: fixed('Settings'), icon: Settings, group: 'Account', sub: fixed(sub) }),
  support: (): CourtItem => ({ key: 'support', label: fixed('Help & Support'), icon: Headphones, group: 'Account', sub: fixed('Answers, and a person when you need one.') }),
};

const COURT_NAV: Record<CourtsRole, CourtItem[]> = {
  executive: [
    ITEM.overview((_t, place) => `Every court at ${place}, today.`),
    { key: 'branches', label: (t) => t.location.many, icon: Building2, group: 'Main',
      sub: (t) => `Every ${lower(t.location.one)}: who is sitting, who came, and how long they waited.` },
    { key: 'managers', label: (t) => t.manager.many, icon: UserCheck, group: 'Main',
      sub: (t) => `Who runs each ${lower(t.location.one)}, and how it is doing.` },
    ITEM.courtrooms('Courtrooms Now', 'Every courtroom sitting at this moment, across every court.'),
    ITEM.endOfDay('Today across every court: what was listed, who came, how every matter ended, and each courtroom.'),
    ITEM.statistics('The Chief Justice\'s measures, counted as each hearing ends.'),
    { key: 'trends', label: fixed('Trends'), icon: TrendingUp, group: 'Analyse', sub: fixed('How each court is moving, week by week.') },
    ITEM.busy((t) => `When ${lower(t.visitor.many)} arrive, by court and hour.`),
    ITEM.targets('What the Judiciary holds every court to.'),
    ITEM.reports('The statistics report, from the same figures as these screens.'),
    ITEM.settings('How the courts run Lyne.'),
    ITEM.support(),
  ],
  manager: [
    ITEM.overview((_t, place) => `Every courtroom at ${place}, right now.`),
    ITEM.courtrooms('', 'Every courtroom sitting today: who is presiding, how far through its list, and who is before the court. Open one for its running order.'),
    ITEM.clerks('Which clerk is in which courtroom today, since when, and what each has dealt with.'),
    ITEM.sittings('The week\'s List of Sittings: check each sitting against the paper list, then publish it to court users.'),
    ITEM.matters('Every matter dealt with: what happened, why, and its next date.'),
    ITEM.courtUsers(),
    { key: 'readiness', label: fixed('Readiness'), icon: ClipboardCheck, group: 'Main',
      sub: (t) => `What ${lower(t.visitor.many)} must bring to court.` },
    ITEM.endOfDay('Today at this court: what was listed, who came, how every matter ended and why, and what each courtroom did.'),
    ITEM.statistics('The Chief Justice\'s measures for this court, counted as each hearing ends.'),
    ITEM.busy((t) => `When ${lower(t.visitor.many)} arrive, by courtroom and hour.`),
    ITEM.targets('What this court is held to, and how far off it is.'),
    ITEM.reports('This court\'s report, from the same figures as these screens.'),
    ITEM.settings('This court\'s hours, courtrooms and alerts.'),
    ITEM.support(),
  ],
  supervisor: [
    { key: 'overview', label: (t) => `${t.section.one} Board`, icon: LayoutGrid, group: 'Main',
      sub: (t, place) => `Every courtroom in your ${lower(t.section.one)} at ${place}, right now.` },
    { key: 'desks', label: (t) => `${t.staff.one} Assignment`, icon: Hand, group: 'Main',
      sub: fixed('Put a clerk in each courtroom for the day.') },
    ITEM.clerks('The clerks in your division: who is in court, and who is free.'),
    ITEM.sittings('Check the week\'s List of Sittings against the paper list. The Court Administrator publishes it.'),
    ITEM.matters('Every matter your courtrooms dealt with: what happened, why, and its next date.'),
    ITEM.courtUsers(),
    ITEM.statistics('Your division\'s measures, counted as each hearing ends.'),
    ITEM.busy((t) => `When ${lower(t.visitor.many)} arrive, by courtroom and hour.`),
    ITEM.targets('What your division is held to.'),
    ITEM.support(),
  ],
  line_staff: [
    { key: 'courtroom', label: fixed('Courtroom'), icon: Gavel, group: 'Main', view: 'courtroom',
      sub: fixed('Call each matter, and record how it ended.') },
    { key: 'bench', label: fixed('Bench List'), icon: ScrollText, group: 'Main', view: 'bench',
      sub: fixed('Every matter on your courtroom\'s list today. Open one to see who is here, who is hearing it, and its earlier appearances.') },
    { key: 'sessions', label: fixed('Check-In'), icon: MonitorPlay, group: 'Main',
      sub: (t) => `Today's ${lower(t.session.many)} and the ${lower(t.visitor.many)} registered for them.` },
    { key: 'readiness', label: fixed('What To Bring'), icon: ClipboardCheck, group: 'Main',
      sub: (t) => `What ${lower(t.visitor.many)} must bring for your courtroom's matters.` },
    { key: 'history', label: fixed('History'), icon: Clock3, group: 'Main', view: 'history',
      sub: fixed('What your courtroom dealt with, day by day, with the judge and the clerk on every matter.') },
    { key: 'stats', label: fixed('My Stats'), icon: BarChart3, group: 'Main', sub: fixed('How your courtroom is moving.') },
    ITEM.support(),
  ],
};

/** What each court tier may do, mirrored from the API's role checks
 *  (hearings.js, listFeed.js, tickets.js PUT /:id/status). */
export const COURT_PERMS: Record<CourtsRole, { canPublish: boolean; canCall: boolean; canFlag: boolean }> = {
  line_staff: { canPublish: false, canCall: true, canFlag: true },
  supervisor: { canPublish: false, canCall: false, canFlag: true },
  manager: { canPublish: true, canCall: false, canFlag: true },
  executive: { canPublish: true, canCall: false, canFlag: false },
};

export const isCourt = (t: SectorTerms) => t.sector === 'judiciary';

type BaseNav = { key: string; label: string; icon: ElementType; group?: string };

/** The sidebar for this tier: the court's own in a court, the tier's own everywhere else. */
export function navFor(role: CourtsRole, terms: SectorTerms, base: BaseNav[]): QxNav[] {
  if (isCourt(terms)) {
    return COURT_NAV[role].map((i) => ({ key: i.key, label: i.label(terms), icon: i.icon, group: i.group }));
  }
  return base.map((n) => ({ key: n.key, label: n.label, icon: n.icon, group: n.group === 'utility' ? 'Account' : n.group || 'Main' }));
}

function itemOf(role: CourtsRole, key: string) {
  return COURT_NAV[role].find((i) => i.key === key);
}

/** The court view an item draws, or null for the dashboard's own screen. */
export function courtViewFor(role: CourtsRole, terms: SectorTerms, key: string): CourtsView | null {
  return isCourt(terms) ? itemOf(role, key)?.view ?? null : null;
}

/** The page head for a court item; null outside a court or for an unknown key. */
export function courtHead(role: CourtsRole, terms: SectorTerms, key: string, place: string) {
  const item = isCourt(terms) ? itemOf(role, key) : undefined;
  return item ? { title: item.label(terms), sub: item.sub(terms, place) } : null;
}

/** What this tier's sidebar calls `key`: the court's word in a court, `fallback` elsewhere. */
export function navLabel(role: CourtsRole, terms: SectorTerms, key: string, fallback: string) {
  const item = isCourt(terms) ? itemOf(role, key) : undefined;
  return item ? item.label(terms) : fallback;
}

/** What a Court Administrator asks most, in place of the counter questions. */
export function courtFaq(t: SectorTerms) {
  const users = lower(t.visitor.many);
  return [
    { q: `How Do I Put A ${t.staff.one} In A ${t.counter.one}?`,
      a: `The ${t.roles.supervisor} does it for the day from ${t.staff.one} Assignment. A ${lower(t.counter.one)} sitting with no ${lower(t.staff.one)} shows on ${t.staff.many} and on the Overview, with how many ${users} are waiting for it.` },
    { q: `How Do I Add A ${t.staff.one} Or A ${t.counter.one}?`,
      a: `Open Settings. Under People, ask for the account with their name and work email: DKS Technologies approves it, then they choose their own password. Under ${linesHeading(t)}, add, rename or close a ${lower(t.counter.one)}; its name must match the court's own list.` },
    { q: `When Are ${t.visitor.many} Told Their ${t.counter.one}?`,
      a: `When the week's List of ${t.session.many} is published from ${t.session.many}. Each ${lower(t.visitor.one)} with a matter listed sees the ${lower(t.counter.one)}, the date and the time in the Lyne app, and is checked in on the day at the Information Desk or from the app.` },
    { q: `Why Is One ${t.counter.one}'s Wait So Long?`,
      a: `Matters are heard in the order the judge takes them, so one long hearing holds back everyone listed after it. ${t.service.many} shows each ${lower(t.counter.one)}'s list and who is before the court, so a matter that will not be reached today can be stood down early.` },
    { q: 'What Counts Towards Hearing Date Certainty?',
      a: `The share of matters due to be heard that went ahead on their date. A matter adjourned counts against it; one disposed of or continued to its next stage counts for it. Statistics shows it against the Judiciary's minimum and the Chief Justice's target.` },
    { q: 'What Happens When Nobody Answers For A Matter?',
      a: `The ${lower(t.staff.one)} records what the court did: adjourned, with the reason and the next date, or stood down. That is what goes back to the court's own record, and it is how Statistics counts attendance.` },
  ];
}

/** What a Registry Supervisor asks most, in place of the desk questions. */
export function courtSupervisorFaq(t: SectorTerms) {
  const room = lower(t.counter.one);
  const clerk = lower(t.staff.one);
  const users = lower(t.visitor.many);
  const assignment = navLabel('supervisor', t, 'desks', `${t.staff.one} Assignment`);
  return [
    { q: `How Do I Put A ${t.staff.one} In A ${t.counter.one}?`,
      a: `On ${assignment}, tap the ${clerk} and then tap the ${room}. Dragging works the same way, but tapping is the reliable one on a tablet. The change takes effect on the next matter called, so nobody is interrupted mid-hearing.` },
    { q: `What Does Between Matters Mean?`,
      a: `The ${clerk} is in the ${room} and its list is not finished, but nobody is before the court. If it lasts while ${users} are waiting, it is the first thing worth checking: the judge may have risen, or the next matter may not have answered.` },
    { q: `Can I Leave A ${t.counter.one} Without A ${t.staff.one}?`,
      a: `Only one that is not sitting. A ${room} sitting with no ${clerk} shows on ${navLabel('supervisor', t, 'overview', 'Overview')} and on the ${t.roles.manager}'s Overview, with how many ${users} are waiting for it.` },
    { q: 'Who Sees What I Change Here?',
      a: `${t.staff.one} assignments are visible to your ${t.roles.manager} and appear on the screens ${users} see straight away. Nothing here changes anyone’s roster or pay.` },
  ];
}

/** The first screen a tier opens on. */
export function firstTab(role: CourtsRole, terms: SectorTerms, fallback: string) {
  return isCourt(terms) ? COURT_NAV[role][0].key : fallback;
}
