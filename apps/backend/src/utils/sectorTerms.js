/**
 * sectorTerms.js — the ONE place the system decides what to call people.
 *
 * Migration 024 moved the vocabulary into data: a tax office has customers at a
 * branch seen by an officer, a university has students at a campus office seen
 * by an adviser, a credit union has members, a diagnostic centre has patients.
 * The tables existed from that migration onward but nothing read them, so every
 * screen still said "Customer". This is the seam that makes them readable.
 *
 * Two rules govern everything here.
 *
 * 1. Government wording is the fallback, not a special case. If the sector row
 *    is missing — an org on a database where 024 has not been applied, or a
 *    sector added without a profile — the client receives exactly the words the
 *    system used before this file existed. A missing row must degrade to the old
 *    product, never to "undefined Served" on a dashboard.
 *
 * 2. identifier_label is allowed to be null and null MEANS something: do not ask
 *    for an identifier at all. A diagnostic centre must not be prompted for a
 *    Tax Registration Number. So it is passed through as null rather than being
 *    coerced to a default, and callers must treat null as "omit the field".
 */

// Exactly the wording on screen before the sector layer existed. Changing any
// string here silently rewords every government screen — don't.
const GOVERNMENT_DEFAULTS = Object.freeze({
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

/**
 * Job titles per sector, keyed by the staff role. A court has no branch
 * manager: the Courts Administration Division runs the courts, a Court
 * Administrator runs each one, a supervisor runs a registry section, and a
 * courtroom clerk runs one courtroom (Parish Court Customer Service Charter).
 * A sector missing here uses the default titles.
 */
const ROLE_TITLES = Object.freeze({
  judiciary: {
    line_staff: 'Courtroom Clerk',
    supervisor: 'Registry Supervisor',
    manager: 'Court Administrator',
    executive: 'Court Administration Division',
    kiosk_clerk: 'Information Desk',
  },
});

/** What a scheduled day is called. A court sits; everyone else holds a session. */
const SESSION_WORDS = Object.freeze({
  judiciary: { one: 'Sitting', many: 'Sittings' },
});

/**
 * Where a person is seen, and what has happened once they have been. The
 * screens say "Counter" in one place and "Window" in another for the same
 * desk, so both are kept, each with its default. In a court the desk is the
 * courtroom, the people at it are its clerks, a matter is dealt with, not
 * served, and what sets every court's targets is the Judiciary.
 * `org` names the whole organisation where a screen says "the company target".
 * `manager` is the person over one location, as the executive's screens list
 * them; `arrive` is how someone gets into the line (a court user checks in);
 * `noShow` names the measure of people who never answered (its `one` reads
 * before "Control", `many` labels the figure, `rate` labels the target);
 * `visit` is one person's time in the line, from arriving to being seen.
 */
const DESK_WORDS = Object.freeze({
  judiciary: {
    counter: { one: 'Courtroom', many: 'Courtrooms' },
    window: { one: 'Courtroom', many: 'Courtrooms' },
    served: 'Dealt With',
    staff: { one: 'Clerk', many: 'Clerks' },
    org: 'Judiciary',
    manager: { one: 'Court Administrator', many: 'Court Administrators' },
    arrive: { now: 'Check In', past: 'Checked In', ing: 'Checking In' },
    noShow: { one: 'Attendance', many: 'Did Not Attend', rate: 'Did Not Attend' },
    visit: { one: 'Appearance', many: 'Appearances' },
  },
});

/**
 * LEFT JOIN, deliberately. An INNER JOIN would make a business with an unknown
 * sector vanish from /businesses entirely — a vocabulary problem must never
 * become a "your organisation does not exist" problem.
 */
const SECTOR_JOIN = 'LEFT JOIN sector_profiles sp ON sp.sector = b.sector';

/** Prefixed so these never collide with a column on businesses itself. */
const SECTOR_COLUMNS = `
  sp.label             AS sp_label,
  sp.visitor_singular  AS sp_visitor_singular,
  sp.visitor_plural    AS sp_visitor_plural,
  sp.location_singular AS sp_location_singular,
  sp.location_plural   AS sp_location_plural,
  sp.service_singular  AS sp_service_singular,
  sp.service_plural    AS sp_service_plural,
  sp.server_singular   AS sp_server_singular,
  sp.server_plural     AS sp_server_plural,
  sp.section_singular  AS sp_section_singular,
  sp.section_plural    AS sp_section_plural,
  sp.identifier_label  AS sp_identifier_label,
  sp.identifier_hint   AS sp_identifier_hint
`;

/**
 * Build the terms object for one joined row.
 *
 * Note the identifier branch: a row that exists and says NULL is an instruction
 * ("ask for nothing"), while a row that is absent entirely is an accident (fall
 * back to the old TRN wording). Those two cases must not collapse into one.
 */
function shapeTerms(row) {
  if (!row || !row.sp_visitor_singular) {
    return { ...GOVERNMENT_DEFAULTS, sector: row?.sector || GOVERNMENT_DEFAULTS.sector };
  }

  return {
    sector: row.sector,
    label: row.sp_label,
    visitor: { one: row.sp_visitor_singular, many: row.sp_visitor_plural },
    location: { one: row.sp_location_singular, many: row.sp_location_plural },
    service: { one: row.sp_service_singular, many: row.sp_service_plural },
    server: { one: row.sp_server_singular, many: row.sp_server_plural },
    section: { one: row.sp_section_singular, many: row.sp_section_plural },
    identifier: row.sp_identifier_label
      ? { label: row.sp_identifier_label, hint: row.sp_identifier_hint }
      : null, // null = this sector does not collect an identifier at the desk
    roles: ROLE_TITLES[row.sector] || GOVERNMENT_DEFAULTS.roles,
    session: SESSION_WORDS[row.sector] || GOVERNMENT_DEFAULTS.session,
    counter: DESK_WORDS[row.sector]?.counter || GOVERNMENT_DEFAULTS.counter,
    window: DESK_WORDS[row.sector]?.window || GOVERNMENT_DEFAULTS.window,
    served: DESK_WORDS[row.sector]?.served || GOVERNMENT_DEFAULTS.served,
    staff: DESK_WORDS[row.sector]?.staff || GOVERNMENT_DEFAULTS.staff,
    org: DESK_WORDS[row.sector]?.org || GOVERNMENT_DEFAULTS.org,
    manager: DESK_WORDS[row.sector]?.manager || GOVERNMENT_DEFAULTS.manager,
    arrive: DESK_WORDS[row.sector]?.arrive || GOVERNMENT_DEFAULTS.arrive,
    noShow: DESK_WORDS[row.sector]?.noShow || GOVERNMENT_DEFAULTS.noShow,
    visit: DESK_WORDS[row.sector]?.visit || GOVERNMENT_DEFAULTS.visit,
  };
}

/**
 * Attach `terms` to a row and strip the sp_* scaffolding, so what reaches the
 * client is the shape it consumes rather than the shape the query produced.
 * Mutates and returns the same row — these are freshly-read query rows.
 */
function withTerms(row) {
  if (!row) return row;
  const terms = shapeTerms(row);
  for (const key of Object.keys(row)) {
    if (key.startsWith('sp_')) delete row[key];
  }
  row.terms = terms;
  return row;
}

module.exports = {
  GOVERNMENT_DEFAULTS,
  SECTOR_JOIN,
  SECTOR_COLUMNS,
  shapeTerms,
  withTerms,
};
