/**
 * useSectorTerms — what THIS tenant calls the people it serves.
 *
 * The backend already decides this (see apps/backend/src/utils/sectorTerms.js)
 * and ships it on /auth/me as `record.terms`. Until now no screen read it, so a
 * tax office was shown the credit union's word "member" and a credit union was
 * shown "Customer". This hook is the client half of that seam.
 *
 * The two rules from the server side hold here as well, and for the same
 * reasons:
 *
 * 1. Government wording is the FALLBACK, not a special case. If terms are absent
 *    — an older API, a tenant whose sector has no profile row, the design
 *    preview injecting a mock account — every screen renders exactly the words
 *    it used before this file existed. A vocabulary gap must never surface as
 *    "undefined Served" on a manager's dashboard.
 *
 * 2. `identifier: null` MEANS something: this sector does not ask for an
 *    identifier at the desk. Callers must treat null as "omit the field", not as
 *    "fall back to TRN". A diagnostic centre must not prompt for a Tax
 *    Registration Number.
 *
 * Terms arrive Capitalised because most uses are labels and headings. For prose,
 * use the `lower()` helper rather than hand-rolling .toLowerCase() at each call
 * site, so a sector whose word is a proper noun can be special-cased in one
 * place later if one ever needs to be.
 */
import { useMemo } from 'react';
import { useAdminAuth } from './useAdminAuth';

export interface SectorWordPair {
  one: string;
  many: string;
}

export type StaffRole = 'line_staff' | 'supervisor' | 'manager' | 'executive' | 'kiosk_clerk';

export interface SectorTerms {
  sector: string;
  label: string;
  visitor: SectorWordPair;
  location: SectorWordPair;
  service: SectorWordPair;
  server: SectorWordPair;
  section: SectorWordPair;
  /** null = this sector collects no identifier at the desk. Omit the field. */
  identifier: { label: string; hint: string } | null;
  /** Job title per staff role: "Court Administrator" where others say "Branch Manager". */
  roles: Record<StaffRole, string>;
  /** A scheduled day: "Sitting" in a court, "Session" elsewhere. */
  session: SectorWordPair;
  /** Where a person is seen. Screens say Counter in some places and Window in
   *  others for the same desk; a court's desk is its courtroom. */
  counter: SectorWordPair;
  window: SectorWordPair;
  /** What has happened once a person has been seen: "Served", or "Dealt With" in a court. */
  served: string;
  /** The people at the desks: "Staff", or a court's "Clerks". */
  staff: SectorWordPair;
  /** The whole organisation, where a screen says "the company target": "Judiciary" in a court. */
  org: string;
  /** The person over one location, as the executive lists them: a court's "Court Administrator". */
  manager: SectorWordPair;
  /** How someone gets into the line, in the forms a sentence needs: a court user checks in. */
  arrive: { now: string; past: string; ing: string };
  /** People who never answered. `one` reads before "Control", `many` labels the figure,
   *  `rate` labels the target: "Did Not Attend" in a court. */
  noShow: { one: string; many: string; rate: string };
  /** One person's time in the line, from arriving to being seen: a court's "Appearance". */
  visit: SectorWordPair;
}

/** Must stay character-for-character identical to GOVERNMENT_DEFAULTS on the
 *  server. Changing a string here silently rewords every government screen. */
export const GOVERNMENT_TERMS: SectorTerms = Object.freeze({
  sector: 'government_revenue',
  label: 'Government Agency',
  visitor: { one: 'Customer', many: 'Customers' },
  location: { one: 'Branch', many: 'Branches' },
  service: { one: 'Service', many: 'Services' },
  server: { one: 'Officer', many: 'Officers' },
  section: { one: 'Section', many: 'Sections' },
  identifier: { label: 'TRN', hint: 'Nine-digit Tax Registration Number' },
  roles: { line_staff: 'Line Staff', supervisor: 'Supervisor', manager: 'Branch Manager', executive: 'Executive', kiosk_clerk: 'Kiosk' },
  session: { one: 'Session', many: 'Sessions' },
  counter: { one: 'Counter', many: 'Counters' },
  window: { one: 'Window', many: 'Windows' },
  served: 'Served',
  staff: { one: 'Staff', many: 'Staff' },
  org: 'Company',
  manager: { one: 'Manager', many: 'Managers' },
  arrive: { now: 'Join The Line', past: 'Joined The Line', ing: 'Joining The Line' },
  noShow: { one: 'No-Show', many: 'No-Shows', rate: 'No-Show Rate' },
  visit: { one: 'Visit', many: 'Visits' },
});

/** True where each line is served at the one desk that bears its name: a
 *  court's courtroom. Such a line has no other desk to overflow onto, and its
 *  desk and its line are one thing, not two columns. */
export const deskIsLine = (t: SectorTerms): boolean => t.counter.one === t.service.one;

/** One desk as the supervisor's screens name it: "Desk", or the courtroom
 *  where the desk and the line are one thing. */
export const deskWord = (t: SectorTerms): SectorWordPair => (deskIsLine(t) ? t.counter : { one: 'Desk', many: 'Desks' });

/** The desks that serve a line, where a screen counts them beside the lines:
 *  "Window", or "Desk" in a court, whose windows and lines are both courtrooms. */
export const servingDesk = (t: SectorTerms): SectorWordPair => (deskIsLine(t) ? { one: 'Desk', many: 'Desks' } : t.window);

/** The lines, as a heading over all of them: a court also runs a registry and
 *  an information desk, which are not courtrooms. */
export const linesHeading = (t: SectorTerms): string => (deskIsLine(t) ? `${t.service.many} And Desks` : t.service.many);

/** Mid-sentence form. "What members need", not "What Members need". */
export const lower = (word: string): string => (word || '').toLowerCase();

function complete(terms: SectorTerms | undefined): SectorTerms {
  // A partial object is as dangerous as a missing one — a half-filled row would
  // put "undefined" on screen. Require the one field every profile must have.
  if (!terms || !terms.visitor?.many) return GOVERNMENT_TERMS;
  if (terms.roles?.manager && terms.session?.many && terms.counter?.many && terms.window?.many && terms.served && terms.staff?.many && terms.org
    && terms.manager?.many && terms.arrive?.past && terms.noShow?.rate && terms.visit?.many) return terms;
  return {
    ...terms,
    roles: terms.roles?.manager ? terms.roles : GOVERNMENT_TERMS.roles,
    session: terms.session?.many ? terms.session : GOVERNMENT_TERMS.session,
    counter: terms.counter?.many ? terms.counter : GOVERNMENT_TERMS.counter,
    window: terms.window?.many ? terms.window : GOVERNMENT_TERMS.window,
    served: terms.served || GOVERNMENT_TERMS.served,
    staff: terms.staff?.many ? terms.staff : GOVERNMENT_TERMS.staff,
    org: terms.org || GOVERNMENT_TERMS.org,
    manager: terms.manager?.many ? terms.manager : GOVERNMENT_TERMS.manager,
    arrive: terms.arrive?.past ? terms.arrive : GOVERNMENT_TERMS.arrive,
    noShow: terms.noShow?.rate ? terms.noShow : GOVERNMENT_TERMS.noShow,
    visit: terms.visit?.many ? terms.visit : GOVERNMENT_TERMS.visit,
  };
}

/** The same object until the signed-in person's words change, so it is safe to depend on. */
export function useSectorTerms(): SectorTerms {
  const { admin } = useAdminAuth();
  const terms = (admin?.staffRecord as { terms?: SectorTerms } | undefined)?.terms;
  return useMemo(() => complete(terms), [terms]);
}
