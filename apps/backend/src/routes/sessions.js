/**
 * sessions.js — the front door to a queue you had to be entitled to join.
 *
 * Migration 027 built the session (a capped day you register for in advance);
 * 029 added the eligibility gate in front of it. This route is where the two
 * meet, and where the traffic-court flow designed in
 * docs/TRAFFIC_COURT_FLOW_DESIGN.md actually runs.
 *
 * THE SHAPE OF IT
 *
 *   check eligibility ─▶ register (get an access code) ─▶ check in (get a ticket)
 *
 * After the third step nothing is session-specific ever again: the person holds
 * an ordinary queue_ticket and every existing mechanism — position, ETA,
 * calling, counters, the verification code at the desk, served/no-show
 * analytics — applies untouched. `session_registrations.queue_ticket_id` is that
 * seam, and it is deliberately the only thing linking the two halves.
 *
 * FOUR RULES THIS FILE ENFORCES, EACH FOR A REASON
 *
 * 1. Eligibility DEGRADES, it does not block. A court whose IT could not send
 *    this morning's cause list must still be able to run its day. No list loaded
 *    means a code is still issued and the registration is flagged `verified: 0`,
 *    which the clerk's board shows. What we must never do is display a checked
 *    entitlement and an unchecked one identically.
 *
 * 2. The public half is UNAUTHENTICATED. A motorist under a court deadline will
 *    not install an app and create an account first — if they have to, the
 *    product is useless to them and therefore to the court. So the portal path
 *    takes no token, and the cost of that is paid in rate limiting and in
 *    never leaking anything an attacker did not already know.
 *
 * 3. The eligibility endpoint is an ENUMERATION ORACLE by nature — it answers
 *    "does this reference exist". Mitigated three ways: a hard rate limit, an
 *    optional second factor, and one single generic failure message so "no such
 *    ticket" and "wrong surname" are indistinguishable from outside.
 *
 * 4. Capacity is real. The whole promise of registering in advance is that the
 *    cap is enforced, because people travel across the island on the strength of
 *    it. Counting and inserting therefore happen under a row lock, not
 *    optimistically.
 */
const router = require('express').Router();
const { listedSectorClause } = require('../utils/listing');
const { clock12 } = require('../utils/joinWindow');
const { activeClosure, closureMessage } = require('../utils/branchClosures');
const caseAlerts = require('../utils/caseAlerts');
const { stopCode } = require('../utils/smsAlerts');
const crypto = require('crypto');
const { randomUUID: uuidv4 } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const {
  requireStaffRole, requireBranchAccess, assertBusinessAccess,
  scopedBusinessId, scopedBranchId, roleName, sectionServiceIds,
} = require('../middleware/tenantAccess');
const { auditLog } = require('../middleware/auditLog');
const { planSession, sittingHours } = require('../utils/sessionPlan');
const { KINDS, rulesFor, slotTimes, setupProblem, capacityFor } = require('../utils/sessionKinds');
const { SECTOR_JOIN, SECTOR_COLUMNS, withTerms } = require('../utils/sectorTerms');
const { issueTicketSlot, beginSlotTransaction } = require('../utils/ticketSlot');
const { projectedWaitMinutes } = require('../utils/etaMath');
const {
  appointmentWindow, appointmentTiming, appointmentInsertIndex, appointmentMessage, slotLabel,
} = require('../utils/appointments');

/** Statuses a member of the public is allowed to see at all. */
const PUBLIC_STATUSES = ['open', 'closed', 'in_progress'];

/** Registrations that occupy a capped place. `cancelled` and `no_show` do not. */
const HOLDS_A_PLACE = ['registered', 'checked_in'];

/**
 * One message for every eligibility failure. Distinguishing "that ticket is not
 * listed today" from "that surname does not match" would hand an attacker a
 * free confirmation that the ticket exists. The clerk at the counter can be
 * told the difference in person; an anonymous HTTP client cannot.
 */
const ELIGIBILITY_DENIED =
  'We could not find you on the list for this session with those details. Check them against your booking, letter or ticket, or contact the organisation directly.';

// ── Codes ────────────────────────────────────────────────────

/**
 * The access code, read off a screen and typed at a door, sometimes days later,
 * sometimes off a photograph of a screen. So: no O/0, no I/1/L, no U/V, no 5/S,
 * no 8/B. Eight characters from a 26-symbol alphabet is ~37 bits, which is far
 * more than a session of a few thousand needs, and the uniqueness constraint
 * (session_id, registration_code) catches the rest.
 */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTWXY34679';

function createRegistrationCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * What we match references on. People type ticket numbers with spaces, dashes,
 * and in lowercase; a court exports them one canonical way. Both sides go
 * through here, so "tk 4471-22", "TK4471/22" and "tk-4471-22" are one key.
 */
function referenceKey(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Surnames are compared loosely and on purpose. A person filling this in has a
 * court date and is anxious; "O'Brien" vs "OBrien" vs "Obrien" must not be the
 * thing that stops them. The surname is a second factor against guessing, not
 * an identity assertion — the clerk still sees the summons at the counter.
 */
function surnameKey(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z]/g, '');
}

// ── Shaping ──────────────────────────────────────────────────

const SESSION_SELECT = `
  ss.id, ss.business_id, ss.branch_id, ss.service_id, ss.queue_id,
  ss.kind, ss.all_services, ss.slot_minutes, ss.per_slot,
  DATE_FORMAT(ss.announce_from, '%Y-%m-%d') AS announce_from,
  ss.name, ss.description, ss.venue_name, ss.venue_address,
  -- A calendar date, formatted as one. Left as a DATE it comes back through the
  -- driver as a Date object pinned to local midnight, so a client in any other
  -- zone renders the Saturday sitting as the Friday. A court date is not an
  -- instant and must not carry a timezone.
  DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS session_date,
  ss.starts_at, ss.ends_at, ss.capacity,
  ss.requires_eligibility, ss.second_factor,
  ss.registration_opens_at, ss.registration_closes_at,
  ss.arrive_minutes_before, ss.appointment_early_minutes, ss.appointment_late_minutes, ss.status,
  b.name AS business_name, b.sector,
  br.name AS branch_name, br.address AS branch_address,
  sv.name AS service_name,
  (SELECT GROUP_CONCAT(x.service_id ORDER BY s2.name SEPARATOR ',')
     FROM scheduled_session_services x JOIN services s2 ON s2.id = x.service_id
    WHERE x.session_id = ss.id) AS extra_service_ids,
  (SELECT GROUP_CONCAT(s2.name ORDER BY s2.name SEPARATOR '\n')
     FROM scheduled_session_services x JOIN services s2 ON s2.id = x.service_id
    WHERE x.session_id = ss.id) AS extra_service_names,
  (SELECT COUNT(*) FROM session_registrations r
    WHERE r.session_id = ss.id AND r.status IN ('registered','checked_in')) AS registered_count,
  (SELECT COUNT(*) FROM session_registrations r
    WHERE r.session_id = ss.id AND r.status = 'checked_in') AS checked_in_count,
  (SELECT COUNT(*) FROM session_cause_list cl WHERE cl.session_id = ss.id) AS cause_list_count
`;

const SESSION_FROM = `
  FROM scheduled_sessions ss
  JOIN businesses b ON b.id = ss.business_id
  ${SECTOR_JOIN}
  LEFT JOIN branches br ON br.id = ss.branch_id
  LEFT JOIN services sv ON sv.id = ss.service_id
`;

function shapeSession(row) {
  if (!row) return row;
  const capacity = Number(row.capacity) || 0;
  const registered = Number(row.registered_count) || 0;
  const kind = KINDS.includes(row.kind) ? row.kind : 'places';
  /* Which services it covers, the same shape for every kind: extra hours keeps
     them in scheduled_session_services, the others in service_id. */
  const many = rulesFor(kind).manyServices;
  const { extra_service_ids: extraIds, extra_service_names: extraNames, ...rest } = row;
  return withTerms({
    ...rest,
    kind,
    all_services: Boolean(row.all_services),
    slot_minutes: row.slot_minutes == null ? null : Number(row.slot_minutes),
    per_slot: row.per_slot == null ? null : Number(row.per_slot),
    service_ids: many ? String(extraIds || '').split(',').filter(Boolean) : [row.service_id].filter(Boolean),
    service_names: many ? String(extraNames || '').split('\n').filter(Boolean) : [row.service_name].filter(Boolean),
    requires_eligibility: Boolean(row.requires_eligibility),
    capacity,
    registered_count: registered,
    checked_in_count: Number(row.checked_in_count) || 0,
    // The number people actually act on. Never negative: an over-subscribed
    // session (staff registered past the cap on purpose) should read 0 places
    // left, not "-3 places left".
    places_remaining: Math.max(0, capacity - registered),
    cause_list_count: Number(row.cause_list_count) || 0,
    // Where the session physically happens. 027 refuses to invent a branch row
    // for a hired venue, so the caller would otherwise have to know which of two
    // fields to read.
    location_name: row.venue_name || row.branch_name || null,
    location_address: row.venue_address || row.branch_address || null,
    // Only meaningful for people holding an appointment time (migration 042),
    // but always present so the admin can show and edit it.
    appointment_window: appointmentWindow(row),
  });
}

/**
 * Is the registration window open right now? Both bounds are optional and each
 * NULL means "unbounded on that side" — a session with neither accepts
 * registrations for as long as its status says `open`, which is how a same-day
 * ordinary sitting works.
 */
function registrationWindow(session, now = new Date()) {
  if (!rulesFor(session.kind).saysComing) {
    return { open: false, reason: 'Nobody needs to say they are coming to this. Join the line when it opens.' };
  }
  if (session.status !== 'open') {
    return { open: false, reason: session.status === 'closed'
      ? 'This session has closed: it is no longer taking names.'
      : 'This session is not taking names.' };
  }
  if (session.registration_opens_at && now < new Date(session.registration_opens_at)) {
    return { open: false, reason: 'This session has not opened yet: you cannot say you are coming until it does.' };
  }
  if (session.registration_closes_at && now > new Date(session.registration_closes_at)) {
    return { open: false, reason: 'This session has closed: it is no longer taking names.' };
  }
  return { open: true };
}

/** Every appointment time with the room it has left (kind `appointments`). */
async function freeTimes(db, session) {
  const [held] = await db.query(
    `SELECT TIME_FORMAT(appointment_time, '%H:%i') AS t, COUNT(*) AS n FROM session_registrations
      WHERE session_id = ? AND status IN ('registered','checked_in') AND appointment_time IS NOT NULL
      GROUP BY appointment_time`,
    [session.id]
  );
  const taken = new Map(held.map((h) => [h.t, Number(h.n)]));
  const perSlot = Number(session.per_slot) || 0;
  return slotTimes(session.starts_at, session.ends_at, session.slot_minutes).map((time) => ({
    time, label: slotLabel(time), left: Math.max(0, perSlot - (taken.get(time) || 0)),
  }));
}

/**
 * Decide whether a reference entitles somebody to a place.
 *
 * Returns `verified` separately from `eligible` because they are different
 * claims and the clerk's board depends on the difference:
 *   eligible=true, verified=true   — matched against the list the court gave us
 *   eligible=true, verified=false  — nothing to check against; self-declared
 *   eligible=false                 — there IS a list and they are not on it
 */
async function evaluateEligibility(conn, session, { reference, surname }) {
  if (!session.requires_eligibility) {
    return { eligible: true, verified: false, gate: 'none', division: null, appointment_time: null };
  }

  const [[counts]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM session_cause_list WHERE session_id = ?',
    [session.id]
  );
  // Rule 1: degrade, do not block. No list means we cannot check, which is not
  // the same as the person being ineligible.
  if (!Number(counts.cnt)) {
    return { eligible: true, verified: false, gate: 'no_list', division: null, appointment_time: null };
  }

  const key = referenceKey(reference);
  if (!key) return { eligible: false, verified: false, gate: 'listed', division: null };

  const [rows] = await conn.query(
    'SELECT reference, party_surname, division, appointment_time FROM session_cause_list WHERE session_id = ? AND reference_key = ? LIMIT 1',
    [session.id, key]
  );
  if (!rows.length) {
    return { eligible: false, verified: false, gate: 'listed', division: null };
  }

  const entry = rows[0];
  if (session.second_factor === 'surname') {
    const given = surnameKey(surname);
    const held = surnameKey(entry.party_surname);
    // A list row with no surname cannot be second-factored. Failing closed here
    // would lock out people whose own court supplied an incomplete file, so the
    // match passes and `verified` still tells the truth.
    if (held && (!given || !held.startsWith(given.slice(0, 4)))) {
      return { eligible: false, verified: false, gate: 'listed', division: null };
    }
  }

  return {
    eligible: true, verified: true, gate: 'listed', division: entry.division || null,
    // The organisation's own booking, carried with the list (migration 042).
    appointment_time: entry.appointment_time || null,
  };
}

/**
 * Which queue does checking in to this session join?
 *
 * Explicit `queue_id` wins. Otherwise resolve today's queue for the session's
 * branch + service, creating it if the day has not opened one yet — the same
 * ensure-then-lock the walk-in path uses. A session at a hired venue with no
 * branch and no explicit queue cannot be resolved, and says so rather than
 * silently putting people in some other branch's line.
 */
async function resolveQueue(conn, session) {
  if (session.queue_id) {
    const [rows] = await conn.query('SELECT * FROM queues WHERE id = ? FOR UPDATE', [session.queue_id]);
    if (rows.length) return rows[0];
  }
  if (!session.branch_id || !session.service_id) return null;

  /* CURDATE(), not new Date().toISOString(): the ISO string is the UTC date,
     which in Jamaica is already tomorrow from 7 p.m., so an evening check-in
     joined a line dated tomorrow that nobody was calling. The check-in's own
     "is it the day of the session" test already uses the database's date. */
  await conn.query(
    `INSERT INTO queues (id, branch_id, service_id, queue_date, max_capacity)
     VALUES (?, ?, ?, CURDATE(), ?)
     ON DUPLICATE KEY UPDATE is_active = TRUE`,
    [uuidv4(), session.branch_id, session.service_id, Math.max(50, Number(session.capacity) || 50)]
  );
  const [rows] = await conn.query(
    'SELECT * FROM queues WHERE branch_id = ? AND service_id = ? AND queue_date = CURDATE() FOR UPDATE',
    [session.branch_id, session.service_id]
  );
  return rows[0] || null;
}

function broadcast(queueId, ticket) {
  /* Every live ticket in this queue has a new place in line: push it to their
     lock screens (Live Activity) and Android ongoing notifications. */
  require('../utils/liveUpdates').scheduleQueueRefresh(queueId, ticket);
  try {
    const { broadcastQueueUpdate } = require('./sse');
    broadcastQueueUpdate(queueId, ticket).catch(() => {});
  } catch { /* sse module not yet loaded */ }
}

function validationMessage(error) {
  return error.issues?.[0]?.message || 'Invalid request data.';
}

// ── Schemas ──────────────────────────────────────────────────

const eligibilitySchema = z.object({
  reference: z.string().trim().min(1, 'Enter your reference number.').max(60),
  surname:   z.string().trim().max(120).optional(),
});

const registerSchema = eligibilitySchema.extend({
  name:  z.string().trim().max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email('Enter a valid email address.').max(160).optional(),
});

/* The public form. The reference is only REQUIRED where the session checks a
   list: a court case number, a loan approval. A session open to anyone
   (Saturday banking) has no reference to give, so a signed-in customer holds a
   place on their account alone, and a guest by name. */
const HHMM = /^\d{2}:\d{2}(:\d{2})?$/;

/* A time from the public is accepted only for a session whose kind is
   `appointments`, only if it is one of the times Lyne made for it, and only
   while that time has room. Anywhere else a person could jump the line by
   typing 09:00; there the time has to come from the organisation, through the
   list or the desk. */
const publicRegisterSchema = registerSchema.extend({
  reference: z.string().trim().max(60).optional(),
  time: z.string().regex(HHMM, 'Pick one of the times.').optional(),
  /** Asked to be texted when called. A phone number alone is not agreement. */
  sms_consent: z.boolean().optional(),
});

const staffRegisterSchema = registerSchema.extend({
  appointment_time: z.string().regex(HHMM, 'appointment_time must be HH:MM.').nullish(),
});

/* A code, or for appointments the organisation booked, the reference on its list. */
const checkInSchema = z.object({
  code: z.string().trim().min(4, 'Enter your access code.').max(60),
});

const createSessionSchema = z.object({
  kind:          z.enum(KINDS).optional(),
  business_id:   z.string().max(64).optional(),
  branch_id:     z.string().max(64).nullish(),
  service_id:    z.string().max(64).nullish(),
  service_ids:   z.array(z.string().max(64)).max(200).optional(),
  all_services:  z.boolean().optional(),
  slot_minutes:  z.number().int().min(5).max(240).nullish(),
  per_slot:      z.number().int().min(1).max(500).nullish(),
  announce_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'announce_from must be YYYY-MM-DD.').nullish(),
  queue_id:      z.string().max(64).nullish(),
  name:          z.string().trim().min(1, 'Give the session a name.').max(140),
  description:   z.string().trim().max(400).nullish(),
  venue_name:    z.string().trim().max(160).nullish(),
  venue_address: z.string().trim().max(255).nullish(),
  session_date:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'session_date must be YYYY-MM-DD.'),
  starts_at:     z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'starts_at must be HH:MM.'),
  ends_at:       z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullish(),
  /* Required for `places` only; made from the times for `appointments`, and
     meaningless for the two kinds nobody takes a capped place in. */
  capacity:      z.number().int().min(1, 'Capacity must be at least 1.').max(100000).optional(),
  requires_eligibility: z.boolean().optional(),
  second_factor: z.enum(['none', 'surname']).optional(),
  registration_opens_at:  z.string().max(40).nullish(),
  registration_closes_at: z.string().max(40).nullish(),
  arrive_minutes_before:  z.number().int().min(0).max(600).nullish(),
  appointment_early_minutes: z.number().int().min(0).max(240).nullish(),
  appointment_late_minutes:  z.number().int().min(0).max(240).nullish(),
  status: z.enum(['draft', 'open', 'closed', 'in_progress', 'completed', 'cancelled']).optional(),
});

const causeListSchema = z.object({
  replace: z.boolean().optional(),
  entries: z.array(z.object({
    reference: z.string().trim().min(1).max(60),
    surname:   z.string().trim().max(120).nullish(),
    division:  z.string().trim().max(80).nullish(),
    // The client's appointment, from the organisation's booking tool.
    time:      z.string().regex(HHMM, 'time must be HH:MM.').nullish(),
  })).min(1, 'The list is empty.').max(20000),
});

// ═════════════════════════════════════════════════════════════
// PUBLIC — no account, no token. See rule 2 at the top of the file.
// ═════════════════════════════════════════════════════════════

// GET /api/sessions/public?business_id= — what is coming up
//
// Deliberately shows `closed` and `in_progress` alongside `open`: somebody who
// registered last week still needs to find their session on the day, and a
// person who missed the window needs to see that it closed rather than that it
// vanished. `draft` and `cancelled` are never public.
router.get('/public', async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    const where = [
      `ss.status IN (${PUBLIC_STATUSES.map(() => '?').join(',')})`, 'ss.session_date >= CURDATE()',
      // Extra hours are a notice, and a notice starts showing on the day chosen for it.
      "(ss.kind <> 'extra_hours' OR ss.announce_from IS NULL OR ss.announce_from <= CURDATE())",
    ];
    const params = [...PUBLIC_STATUSES];
    if (business_id) { where.push('ss.business_id = ?'); params.push(business_id); }
    if (branch_id)   { where.push('ss.branch_id = ?');   params.push(branch_id); }
    // The all-sessions list follows LISTED_SECTORS; one business's never does.
    if (!business_id && !branch_id) {
      const listed = listedSectorClause('b');
      if (listed.sql) { where.push(listed.sql.replace(/^ AND /, '')); params.push(...listed.params); }
    }

    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM}
        WHERE ${where.join(' AND ')}
        ORDER BY ss.session_date, ss.starts_at
        LIMIT 100`,
      params
    );
    res.json(rows.map(shapeSession));
  } catch (err) {
    console.error('sessions/public:', err);
    res.status(500).json({ error: 'Failed to load sessions.' });
  }
});

// GET /api/sessions/public/:id — one session, for the portal page
router.get('/public/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM}
        WHERE ss.id = ? AND ss.status IN (${PUBLIC_STATUSES.map(() => '?').join(',')})
        LIMIT 1`,
      [req.params.id, ...PUBLIC_STATUSES]
    );
    if (!rows.length) return res.status(404).json({ error: 'Session not found.' });
    res.json(shapeSession(rows[0]));
  } catch (err) {
    console.error('sessions/public/:id:', err);
    res.status(500).json({ error: 'Failed to load session.' });
  }
});

// GET /api/sessions/public/:id/times — the free appointment times
//
// Only for a session whose kind is `appointments`. Each time says how many
// people it can still take, so the app can grey out a full one rather than let
// somebody pick it and be refused.
router.get('/public/:id/times', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT} ${SESSION_FROM}
        WHERE ss.id = ? AND ss.status IN (${PUBLIC_STATUSES.map(() => '?').join(',')}) LIMIT 1`,
      [req.params.id, ...PUBLIC_STATUSES]
    );
    if (!rows.length) return res.status(404).json({ error: 'Session not found.' });
    const session = rows[0];
    if (!rulesFor(session.kind).times) return res.status(404).json({ error: 'This session has no appointment times.' });
    res.json({ slot_minutes: Number(session.slot_minutes), times: await freeTimes(pool, session) });
  } catch (err) {
    console.error('sessions/public/:id/times:', err);
    res.status(500).json({ error: 'Failed to load the times.' });
  }
});

// POST /api/sessions/public/:id/eligibility — "am I listed today?"
//
// Answers the question WITHOUT issuing anything or writing anything, so the
// portal can show the answer before asking for contact details. Rule 3 governs
// what may come back out of here.
router.post('/public/:id/eligibility', async (req, res) => {
  const parsed = eligibilitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  try {
    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? LIMIT 1`,
      [req.params.id]
    );
    if (!rows.length || !PUBLIC_STATUSES.includes(rows[0].status)) {
      return res.status(404).json({ error: 'Session not found.' });
    }
    const session = rows[0];
    const result = await evaluateEligibility(pool, session, parsed.data);

    if (!result.eligible) {
      return res.status(404).json({ eligible: false, error: ELIGIBILITY_DENIED });
    }
    res.json({
      eligible: true,
      verified: result.verified,
      // Honest about which of the two "yes"es this is, so the portal can say
      // "we could not check this against today's list" rather than implying a
      // confirmation the court never gave.
      checked_against_list: result.gate === 'listed',
      division: result.division,
      session_id: session.id,
      arrive_minutes_before: session.arrive_minutes_before,
    });
  } catch (err) {
    console.error('sessions eligibility:', err);
    res.status(500).json({ error: 'Failed to check eligibility.' });
  }
});

// POST /api/sessions/public/:id/register — take a place, get an access code
//
// Optionally authenticated: a mobile user's registration is linked to their
// account so it shows up under "my registrations", while the same endpoint
// serves an anonymous browser with no account at all.
router.post('/public/:id/register', optionalAuth, async (req, res) => {
  const parsed = publicRegisterSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const { surname, name, phone, email } = parsed.data;
  const reference = parsed.data.reference || '';

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // FOR UPDATE: rule 4. Two people registering for the last place at the same
    // moment must not both be told yes.
    const [rows] = await conn.query(
      `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? FOR UPDATE`,
      [req.params.id]
    );
    if (!rows.length || !PUBLIC_STATUSES.includes(rows[0].status)) {
      await conn.rollback();
      return res.status(404).json({ error: 'Session not found.' });
    }
    const session = rows[0];

    const window = registrationWindow(session);
    if (!window.open) {
      await conn.rollback();
      return res.status(409).json({ error: window.reason });
    }

    if (session.requires_eligibility && !reference) {
      await conn.rollback();
      return res.status(400).json({ error: 'Enter your reference number.' });
    }
    if (!reference && !req.dbUser?.id && !name) {
      await conn.rollback();
      return res.status(400).json({ error: 'Sign in, or enter your name, to hold a place.' });
    }

    const eligibility = await evaluateEligibility(conn, session, { reference, surname });
    if (!eligibility.eligible) {
      await conn.rollback();
      return res.status(404).json({ eligible: false, error: ELIGIBILITY_DENIED });
    }

    // Registering twice with the same reference returns the FIRST code rather
    // than issuing a second. Somebody who closes the tab and comes back has not
    // earned two places, and must not be told their first code is invalid.
    // Without a reference, the signed-in account is who they are.
    const [existing] = reference
      ? await conn.query(
        `SELECT id, registration_code, status, verified, appointment_time
           FROM session_registrations
          WHERE session_id = ? AND UPPER(REGEXP_REPLACE(COALESCE(reference,''), '[^A-Za-z0-9]', '')) = ?
            AND status IN ('registered','checked_in')
          LIMIT 1`,
        [session.id, referenceKey(reference)]
      )
      : req.dbUser?.id
        ? await conn.query(
          `SELECT id, registration_code, status, verified, appointment_time
             FROM session_registrations
            WHERE session_id = ? AND user_id = ? AND status IN ('registered','checked_in')
            LIMIT 1`,
          [session.id, req.dbUser.id]
        )
        : [[]];
    if (existing.length) {
      await conn.commit();
      return res.status(200).json({
        already_registered: true,
        registration_id: existing[0].id,
        registration_code: existing[0].registration_code,
        status: existing[0].status,
        verified: Boolean(existing[0].verified),
        appointment_time: slotLabel(existing[0].appointment_time),
        session: shapeSession(session),
      });
    }

    const rules = rulesFor(session.kind);
    const [[held]] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM session_registrations
        WHERE session_id = ? AND status IN ('registered','checked_in')`,
      [session.id]
    );
    if (rules.capped && Number(held.cnt) >= Number(session.capacity)) {
      await conn.rollback();
      return res.status(409).json({
        error: 'This session is full. No further places are available.',
        places_remaining: 0,
      });
    }

    /* The person's own pick, checked under the same row lock as the cap, so two
       people cannot both take the last place at 10:30. */
    let appointmentTime = eligibility.appointment_time || null;
    if (rules.times) {
      const picked = (parsed.data.time || '').slice(0, 5);
      const slot = (await freeTimes(conn, session)).find((t) => t.time === picked);
      if (!slot) {
        await conn.rollback();
        return res.status(400).json({ error: 'Pick one of the times.' });
      }
      if (slot.left <= 0) {
        await conn.rollback();
        return res.status(409).json({ error: `${slot.label} has just been taken. Pick another time.` });
      }
      appointmentTime = picked;
    }

    const registrationId = uuidv4();
    const code = createRegistrationCode();
    /* The booking this one replaces, if the person just moved one. */
    let movedFrom = null;
    if (req.dbUser?.id) {
      const [moved] = await conn.query(
        `SELECT r.id FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id
          WHERE r.user_id = ? AND r.status = 'rescheduled' AND ss.business_id = ?
            AND NOT EXISTS (SELECT 1 FROM session_registrations n WHERE n.rescheduled_from_id = r.id)
          ORDER BY r.registered_at DESC LIMIT 1`,
        [req.dbUser.id, session.business_id]);
      movedFrom = moved?.[0]?.id || null;
    }
    await conn.query(
      `INSERT INTO session_registrations
         (id, session_id, user_id, guest_name, guest_phone, guest_email, reference,
          appointment_time, verified, registration_code, rescheduled_from_id, sms_consent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        registrationId, session.id, req.dbUser?.id || null,
        seal(name || null), seal(phone || null), seal(email || null),
        reference || null, appointmentTime, eligibility.verified ? 1 : 0, code, movedFrom,
        parsed.data.sms_consent && phone ? new Date() : null,
      ]
    );

    await conn.commit();
    res.status(201).json({
      registration_id: registrationId,
      registration_code: code,
      verified: eligibility.verified,
      checked_against_list: eligibility.gate === 'listed',
      division: eligibility.division,
      appointment_time: slotLabel(appointmentTime),
      places_remaining: Math.max(0, Number(session.capacity) - Number(held.cnt) - 1),
      session: shapeSession(session),
    });
  } catch (err) {
    await conn.rollback();
    console.error('sessions register:', err);
    res.status(500).json({ error: 'Failed to register for this session.' });
  } finally {
    conn.release();
  }
});

// POST /api/sessions/public/:id/check-in — code in, queue ticket out
//
// This is the seam. Everything before it is session machinery; everything after
// it is the ordinary queue, and nothing downstream needs to know a session was
// involved.
router.post('/public/:id/check-in', optionalAuth, (req, res) => checkIn(req, res, 'web'));

// POST /api/sessions/public/:id/cancel — give my place back.
//
// The signed-in person's own place only, and only before they have checked in
// (after that it is a ticket in the line, left from the ticket screen). The
// place frees up for someone else straight away, and because cancelled rows do
// not count as holding a reference, the same person can book again with new
// details. This is what "Change Or Cancel" on the phone does.
router.post('/public/:id/cancel', requireAuth, async (req, res) => {
  try {
    if (!req.dbUser?.id) return res.status(403).json({ error: 'Sign in to change a booking.' });
    /* Changing a booking is one booking moving, not one lost and one gained. The
       next booking this person makes with the organisation is linked back to it. */
    const moving = req.body?.reschedule === true;
    const [result] = await pool.query(
      `UPDATE session_registrations
          SET status = ?
        WHERE session_id = ? AND user_id = ? AND status = 'registered'`,
      [moving ? 'rescheduled' : 'cancelled', req.params.id, req.dbUser.id]
    );
    if (!result.affectedRows) {
      return res.status(404).json({ error: 'You do not hold a place in this session that can be given back.' });
    }
    res.json({ cancelled: true });
  } catch (err) {
    console.error('sessions public cancel:', err);
    res.status(500).json({ error: 'Could not give the place back. Try again.' });
  }
});

// ═════════════════════════════════════════════════════════════
// SHARED — check-in, used by both the portal and the clerk's desk
// ═════════════════════════════════════════════════════════════

/**
 * Appointments the organisation booked itself (kind `own_appointments`): the
 * person is on the list with a time, and may never have opened Lyne. Their
 * reference is enough at the door. The registration is made here, verified and
 * carrying the list's time, or the one they already made is used.
 */
async function listRegistration(conn, session, typed) {
  const key = referenceKey(typed);
  if (!key) return null;
  const [entries] = await conn.query(
    'SELECT reference, surname, appointment_time FROM session_cause_list WHERE session_id = ? AND reference_key = ? LIMIT 1',
    [session.id, key]
  );
  if (!entries.length) return null;
  const [held] = await conn.query(
    `SELECT * FROM session_registrations
      WHERE session_id = ? AND UPPER(REGEXP_REPLACE(COALESCE(reference,''), '[^A-Za-z0-9]', '')) = ?
        AND status IN ('registered','checked_in')
      LIMIT 1 FOR UPDATE`,
    [session.id, key]
  );
  if (held.length) return held[0];
  const id = uuidv4();
  await conn.query(
    `INSERT INTO session_registrations (id, session_id, reference, appointment_time, verified, registration_code, guest_name)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    [id, session.id, entries[0].reference, entries[0].appointment_time || null, createRegistrationCode(), seal(entries[0].surname || null)]
  );
  const [[row]] = await conn.query('SELECT * FROM session_registrations WHERE id = ? FOR UPDATE', [id]);
  return row;
}

async function checkIn(req, res, channel) {
  const parsed = checkInSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  // Codes are shown grouped ("ACDE-4679") but people type them however they
  // like, so normalise before matching rather than demanding the hyphen.
  const typed = parsed.data.code.trim().toUpperCase();
  const compact = typed.replace(/[^A-Z0-9]/g, '');

  const conn = await pool.getConnection();
  try {
    await beginSlotTransaction(conn);

    const [sessions] = await conn.query(
      `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? LIMIT 1`,
      [req.params.id]
    );
    if (!sessions.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Session not found.' });
    }
    const session = sessions[0];

    if (session.status === 'cancelled') {
      await conn.rollback();
      return res.status(409).json({ error: 'This session has been cancelled.' });
    }
    if (session.status === 'draft') {
      await conn.rollback();
      return res.status(404).json({ error: 'Session not found.' });
    }

    const [regs] = await conn.query(
      `SELECT * FROM session_registrations
        WHERE session_id = ?
          AND UPPER(REPLACE(registration_code, '-', '')) = ?
        LIMIT 1 FOR UPDATE`,
      [session.id, compact]
    );
    const registration = regs[0]
      || (session.kind === 'own_appointments' ? await listRegistration(conn, session, typed) : null);
    if (!registration) {
      await conn.rollback();
      return res.status(404).json({
        error: session.kind === 'own_appointments'
          ? 'That code or reference was not recognised for this session.'
          : 'That access code was not recognised for this session.',
      });
    }

    if (registration.status === 'cancelled') {
      await conn.rollback();
      return res.status(409).json({ error: 'This registration was cancelled.' });
    }
    // Checking in twice is a person pressing a button again, not an error worth
    // punishing. Hand back the ticket they already have.
    if (registration.status === 'checked_in' && registration.queue_ticket_id) {
      const [[ticket]] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [registration.queue_ticket_id]);
      await conn.commit();
      // The ticket only carries appointment_at when the slot was honoured, so
      // the second press shows the same "Appointment at" as the first.
      const appointment = ticket?.appointment_at && registration.appointment_time
        ? { time: slotLabel(registration.appointment_time), timing: 'on_time', message: null }
        : null;
      return res.status(200).json({ already_checked_in: true, registration_id: registration.id, ticket, appointment });
    }

    // Check-in is a same-day act by definition: it puts you in TODAY's line.
    // Allowing it early would create a ticket in a queue nobody is calling from.
    const [[dateCheck]] = await conn.query(
      'SELECT DATEDIFF(?, CURDATE()) AS delta', [session.session_date]
    );
    if (Number(dateCheck.delta) > 0) {
      await conn.rollback();
      return res.status(409).json({ error: 'Check-in opens on the day of the session.' });
    }
    if (Number(dateCheck.delta) < 0) {
      await conn.rollback();
      return res.status(409).json({ error: 'This session has already taken place.' });
    }

    const closure = await activeClosure(conn, session.branch_id);
    if (closure) {
      await conn.rollback();
      return res.status(409).json({ error: closureMessage(closure) });
    }

    /* Not after the doors have shut: nobody is left to call the number, and the
       end-of-day sweep would cancel the ticket minutes later. A session that
       runs past the branch's usual closing keeps its own hours, and a Saturday
       session at a weekday branch is why this does not look at open_days. */
    const [closing] = await conn.query(
      `SELECT b.name, b.closing_time,
              NOW() >= GREATEST(TIMESTAMP(CURDATE(), b.closing_time), COALESCE(?, '1970-01-01')) AS past
         FROM branches b WHERE b.id = ?`,
      [session.ends_at || null, session.branch_id]
    );
    if (closing?.[0] && Number(closing[0].past) === 1) {
      await conn.rollback();
      return res.status(409).json({
        error: `${closing[0].name} closed at ${clock12(closing[0].closing_time)} today, so check-in has ended.`,
      });
    }

    /* An appointment (migration 042). Measured in the database's clock, the same
       one CURDATE() above used, so the slot and "now" can never disagree about
       which timezone the branch is in. */
    const apptWindow = appointmentWindow(session);
    let appointment = null;
    if (registration.appointment_time) {
      const [[slot]] = await conn.query(
        `SELECT TIMESTAMP(?, ?) AS slot_at,
                TIMESTAMPDIFF(SECOND, TIMESTAMP(?, ?), NOW()) / 60 AS minutes_from_slot`,
        [session.session_date, registration.appointment_time, session.session_date, registration.appointment_time]
      );
      const timing = appointmentTiming(slot.minutes_from_slot, apptWindow);
      appointment = {
        time: slotLabel(registration.appointment_time),
        slot_at: slot.slot_at,
        timing,
        message: appointmentMessage(timing, registration.appointment_time, apptWindow),
      };
      if (timing === 'early') {
        await conn.rollback();
        return res.status(409).json({ error: appointment.message, appointment });
      }
    }

    const queue = await resolveQueue(conn, session);
    if (!queue) {
      await conn.rollback();
      // A configuration fault, not the visitor's fault — say so plainly rather
      // than blaming their code.
      return res.status(409).json({
        error: 'This session has no line configured yet. Please see a member of staff.',
      });
    }

    const [[svc]] = await conn.query(
      'SELECT ticket_prefix, base_avg_time_minutes FROM services WHERE id = ? LIMIT 1',
      [queue.service_id]
    );
    const [[waiting]] = await conn.query(
      "SELECT COUNT(*) AS cnt FROM queue_tickets WHERE queue_id = ? AND status = 'waiting'",
      [queue.id]
    );

    const { position, ticketNumber, estimatedWait, verificationCode } = await issueTicketSlot(conn, {
      queueId: queue.id,
      branchId: queue.branch_id,
      serviceId: queue.service_id,
      prefix: svc?.ticket_prefix,
      avgTimeMinutes: svc?.base_avg_time_minutes,
      waitingAhead: Number(waiting.cnt),
    });

    /* Somebody registered at the desk (no account on the registration) who then
       checks in from their own signed-in phone: the code is the credential, so
       the person holding it owns the ticket. Without this the app could not open
       the ticket it had just been handed. Only on the public door, never at the
       staff desk, where the signed-in person is the clerk. */
    const ownerId = registration.user_id
      || (channel === 'web' && req.dbUser?.id ? req.dbUser.id : null);
    if (!registration.user_id && ownerId) {
      await conn.query('UPDATE session_registrations SET user_id = ? WHERE id = ?', [ownerId, registration.id]);
    }

    // A guest checking in from the portal has no account, so the token is the
    // only way they can come back to their own ticket — and the only thing
    // stopping anyone else reading it (migration 023).
    const guestToken = ownerId ? null : crypto.randomBytes(32).toString('base64url');

    const honoured = appointment?.timing === 'on_time';
    const ticketId = uuidv4();
    await conn.query(
      `INSERT INTO queue_tickets
         (id, queue_id, user_id, guest_name, guest_name_hash, guest_phone, guest_access_token,
          ticket_number, verification_code, position, status, estimated_wait_minutes, channel,
          appointment_at, notify_consent_at, sms_stop_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
      [
        ticketId, queue.id, ownerId,
        seal(registration.guest_name || null), fingerprint(registration.guest_name), seal(registration.guest_phone || null), guestToken,
        ticketNumber, verificationCode, position, estimatedWait, channel,
        honoured ? appointment.slot_at : null,
        /* A guest's yes from registering comes with them; an account's is on the account. */
        !ownerId && registration.sms_consent_at ? registration.sms_consent_at : null,
        !ownerId && registration.sms_consent_at && registration.guest_phone ? stopCode() : null,
      ]
    );
    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status)
       VALUES (?, ?, NULL, 'waiting')`,
      [uuidv4(), ticketId]
    );

    /* An honoured appointment goes ahead of the walk-ins, behind any earlier
       slot. Same technique as PUT /tickets/:id/move-to: reuse the line's own
       position numbers in the new order, so nobody called or in service moves. */
    if (honoured) {
      const [line] = await conn.query(
        `SELECT id, position, appointment_at FROM queue_tickets
          WHERE queue_id = ? AND status = 'waiting' ORDER BY position ASC FOR UPDATE`,
        [queue.id]
      );
      const others = line.filter((w) => w.id !== ticketId);
      const index = appointmentInsertIndex(others, appointment.slot_at);
      const order = others.map((w) => w.id);
      order.splice(index, 0, ticketId);
      const slots = line.map((w) => w.position).sort((a, b) => a - b);
      for (let i = 0; i < order.length; i += 1) {
        await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [slots[i], order[i]]);
      }
      const [[counters]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM counters WHERE branch_id = ? AND service_id = ? AND is_active = TRUE',
        [queue.branch_id, queue.service_id]
      );
      const wait = projectedWaitMinutes({
        ahead: index,
        perServiceMinutes: svc?.base_avg_time_minutes || 15,
        counters: counters.cnt,
      });
      await conn.query('UPDATE queue_tickets SET estimated_wait_minutes = ? WHERE id = ?', [wait, ticketId]);
      await conn.query(
        `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, notes)
         VALUES (?, ?, 'waiting', 'waiting', ?)`,
        [uuidv4(), ticketId, `Appointment ${appointment.time}: placed at ${index + 1} of ${order.length}, ahead of walk-ins`]
      );
    }

    await conn.query(
      `UPDATE session_registrations
          SET status = 'checked_in', checked_in_at = NOW(), queue_ticket_id = ?
        WHERE id = ?`,
      [ticketId, registration.id]
    );

    // A session that starts taking check-ins is running, whatever its status
    // said this morning. Saves the clerk a step they would forget.
    if (session.status === 'open' || session.status === 'closed') {
      await conn.query("UPDATE scheduled_sessions SET status = 'in_progress' WHERE id = ?", [session.id]);
    }
    // When it really began: the first person through the door.
    await conn.query('UPDATE scheduled_sessions SET started_at = COALESCE(started_at, NOW()) WHERE id = ?', [session.id]);

    await conn.commit();
    const [[ticket]] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticketId]);
    broadcast(queue.id, ticket);
    caseAlerts.visitStarted(ticketId);

    res.status(201).json({
      registration_id: registration.id,
      reference: registration.reference,
      verified: Boolean(registration.verified),
      ticket,
      appointment,
      // Returned once, at creation. It is not readable from any later response.
      guest_access_token: guestToken,
    });
  } catch (err) {
    await conn.rollback();
    console.error('sessions check-in:', err);
    res.status(500).json({ error: 'Failed to check in.' });
  } finally {
    conn.release();
  }
}

// ═════════════════════════════════════════════════════════════
// AUTHENTICATED USER
// ═════════════════════════════════════════════════════════════

// GET /api/sessions/mine — "what have I got booked?"
router.get('/mine', requireAuth, async (req, res) => {
  try {
    if (!req.dbUser) return res.json([]);
    const [rows] = await pool.query(
      `SELECT r.id AS registration_id, r.registration_code, r.reference, r.verified, r.appointment_time,
              r.status AS registration_status, r.registered_at, r.checked_in_at, r.queue_ticket_id,
              ${SESSION_SELECT}, ${SECTOR_COLUMNS}
         FROM session_registrations r
         JOIN scheduled_sessions ss ON ss.id = r.session_id
         JOIN businesses b ON b.id = ss.business_id
         ${SECTOR_JOIN}
         LEFT JOIN branches br ON br.id = ss.branch_id
         LEFT JOIN services sv ON sv.id = ss.service_id
        WHERE r.user_id = ? AND r.status IN ('registered','checked_in')
        ORDER BY ss.session_date, ss.starts_at`,
      [req.dbUser.id]
    );
    res.json(rows.map((row) => ({
      registration_id: row.registration_id,
      registration_code: row.registration_code,
      reference: row.reference,
      verified: Boolean(row.verified),
      appointment_time: slotLabel(row.appointment_time),
      registration_status: row.registration_status,
      registered_at: row.registered_at,
      checked_in_at: row.checked_in_at,
      queue_ticket_id: row.queue_ticket_id,
      session: shapeSession(row),
    })));
  } catch (err) {
    console.error('sessions/mine:', err);
    res.status(500).json({ error: 'Failed to load your registrations.' });
  }
});

// ═════════════════════════════════════════════════════════════
// STAFF
// ═════════════════════════════════════════════════════════════

const STAFF_VIEW = ['supervisor', 'manager', 'executive'];
const STAFF_EDIT = ['manager', 'executive'];

/** Loads a session and proves the caller's tenant owns it. */
async function loadOwnedSession(req, res) {
  const [rows] = await pool.query(
    `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? LIMIT 1`,
    [req.params.id]
  );
  if (!rows.length) {
    res.status(404).json({ error: 'Session not found.' });
    return null;
  }
  const session = rows[0];
  if (!assertBusinessAccess(req, session.business_id)) {
    res.status(403).json({ error: 'You do not have access to this session.' });
    return null;
  }
  // A branch-scoped role may only touch sessions at their own branch. A session
  // with no branch (a hired venue) is company-level, so it stays with executives.
  const scoped = scopedBranchId(req, session.branch_id);
  if (scoped && session.branch_id && scoped !== session.branch_id) {
    res.status(403).json({ error: 'You do not have access to this session.' });
    return null;
  }
  if (!session.branch_id && !['executive', 'platform_admin'].includes(roleName(req))) {
    res.status(403).json({ error: 'Only an executive can manage a session held away from a branch.' });
    return null;
  }
  return session;
}

// GET /api/sessions?from=&to= — the admin list
//
// Desk roles (line staff, the kiosk) read it too, for their own branch only:
// they are the people checking registrations in, and need to see the day.
router.get('/', requireAuth, requireStaffRole(...STAFF_VIEW, 'line_staff', 'kiosk_clerk'), async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });
    if (!assertBusinessAccess(req, businessId)) {
      return res.status(403).json({ error: 'You do not have access to this business.' });
    }

    const where = ['ss.business_id = ?'];
    const params = [businessId];

    // Managers and supervisors see their own branch's sessions plus the
    // company-level ones held at a venue, which they may still be staffing.
    const branchScope = scopedBranchId(req, req.query.branch_id);
    if (branchScope) {
      where.push('(ss.branch_id = ? OR ss.branch_id IS NULL)');
      params.push(branchScope);
    }
    // A supervisor with a section sees that section's sessions, plus any that
    // cover the whole day (no single service).
    const sectionIds = sectionServiceIds(req);
    if (sectionIds) { where.push('(ss.service_id IN (?) OR ss.service_id IS NULL)'); params.push(sectionIds); }
    if (req.query.from) { where.push('ss.session_date >= ?'); params.push(req.query.from); }
    if (req.query.to)   { where.push('ss.session_date <= ?'); params.push(req.query.to); }
    if (req.query.status) { where.push('ss.status = ?'); params.push(req.query.status); }

    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM}
        WHERE ${where.join(' AND ')}
        ORDER BY ss.session_date DESC, ss.starts_at
        LIMIT 200`,
      params
    );
    res.json(rows.map(shapeSession));
  } catch (err) {
    console.error('sessions list:', err);
    res.status(500).json({ error: 'Failed to load sessions.' });
  }
});

// POST /api/sessions — create one
router.post('/', requireAuth, requireStaffRole(...STAFF_EDIT), requireBranchAccess,
  auditLog('session_create', 'scheduled_session'), async (req, res) => {
    const parsed = createSessionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
    const data = parsed.data;

    try {
      const businessId = scopedBusinessId(req, data.business_id);
      if (!businessId || !assertBusinessAccess(req, businessId)) {
        return res.status(403).json({ error: 'You do not have access to this business.' });
      }
      const branchId = data.branch_id ? scopedBranchId(req, data.branch_id) : null;

      // A venue session is a company-level commitment (027 declines to invent a
      // branch row for the National Arena), so it is an executive's to make.
      if (!branchId && !['executive', 'platform_admin'].includes(roleName(req))) {
        return res.status(403).json({ error: 'Only an executive can create a session held away from a branch.' });
      }

      const kind = data.kind || 'places';
      const rules = rulesFor(kind);
      const problem = setupProblem(data);
      if (problem) return res.status(400).json({ error: problem });

      /* Every service named must be this business's own. */
      const named = [...new Set([data.service_id, ...(data.service_ids || [])].filter(Boolean))];
      if (named.length) {
        const [owned] = await pool.query(
          'SELECT id FROM services WHERE business_id = ? AND id IN (?)', [businessId, named]
        );
        if (owned.length !== named.length) {
          return res.status(400).json({ error: 'One of those services does not belong to this organisation.' });
        }
      }
      const serviceId = rules.manyServices ? null : (data.service_id || (data.service_ids || [])[0] || null);

      const id = uuidv4();
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query(
          `INSERT INTO scheduled_sessions
             (id, business_id, kind, branch_id, service_id, all_services, queue_id, name, description,
              venue_name, venue_address, session_date, starts_at, ends_at, capacity, slot_minutes, per_slot,
              requires_eligibility, second_factor,
              registration_opens_at, registration_closes_at, announce_from, arrive_minutes_before,
              appointment_early_minutes, appointment_late_minutes, status)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            id, businessId, kind, branchId, serviceId, rules.manyServices && data.all_services ? 1 : 0,
            data.queue_id || null, data.name, data.description || null,
            data.venue_name || null, data.venue_address || null,
            data.session_date, data.starts_at, data.ends_at || null, capacityFor({ ...data, kind }),
            rules.times ? data.slot_minutes : null, rules.times ? data.per_slot : null,
            // Appointments the organisation booked are, by definition, checked against its list.
            rules.needsList || data.requires_eligibility ? 1 : 0, data.second_factor || 'none',
            rules.saysComing ? data.registration_opens_at || null : null,
            rules.saysComing ? data.registration_closes_at || null : null,
            kind === 'extra_hours' ? data.announce_from || null : null,
            data.arrive_minutes_before ?? null,
            data.appointment_early_minutes ?? null, data.appointment_late_minutes ?? null,
            data.status || 'draft',
          ]
        );
        if (rules.manyServices && !data.all_services) {
          for (const sid of named) {
            await conn.query('INSERT INTO scheduled_session_services (session_id, service_id) VALUES (?, ?)', [id, sid]);
          }
        }
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }

      const [rows] = await pool.query(
        `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM} WHERE ss.id = ?`, [id]
      );
      res.status(201).json(shapeSession(rows[0]));
    } catch (err) {
      console.error('sessions create:', err);
      res.status(500).json({ error: 'Failed to create session.' });
    }
  });

// GET /api/sessions/:id — one session, staff view
/**
 * GET /api/sessions/:id/plan
 *
 * What this sitting needs, answered before it happens.
 *
 * Every other forecast in this product has to guess how many people will turn
 * up. A session does not: they registered. That leaves one unknown — how long
 * a person takes at the window — and history answers it. Known demand plus
 * measured service time is arithmetic, not a forecast, which is why this is
 * worth putting in front of an administrator a week out.
 *
 * Where the service time comes from, in order, because the honesty of the whole
 * answer rests on it:
 *
 *   1. previous sittings of this same service — a Saturday clearing sitting is
 *      not a Tuesday morning, so its own history is the best evidence
 *   2. all served tickets for the service
 *   3. the service's declared base time
 *
 * The response always names which was used and how many tickets back it, so
 * nobody mistakes a declared default for a measurement. A number derived from
 * three samples should not be presented with the same confidence as one derived
 * from three thousand.
 *
 * `windows` and `target_wait` are query parameters so the administrator can try
 * arrangements — this is a planner, not a report.
 */
router.get('/:id/plan', requireAuth, requireStaffRole(...STAFF_VIEW), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? LIMIT 1`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Session not found.' });
    const session = rows[0];

    if (req.dbStaff?.business_id && session.business_id !== req.dbStaff.business_id) {
      return res.status(403).json({ error: 'This session belongs to another organisation.' });
    }

    // Known demand. Registrations that are still live — a cancelled one is not
    // a person who is coming.
    const [[reg]] = await pool.query(
      `SELECT COUNT(*) AS cnt FROM session_registrations
        WHERE session_id = ? AND status IN ('registered','checked_in')`,
      [session.id]
    );
    const registered = Number(reg.cnt) || 0;

    // Service time, best evidence first.
    const [[fromSessions]] = await pool.query(
      `SELECT COUNT(*) AS n,
              AVG(TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at)) / 60 AS mins
         FROM session_registrations sr
         JOIN queue_tickets t ON t.id = sr.queue_ticket_id
         JOIN scheduled_sessions s2 ON s2.id = sr.session_id
        WHERE s2.service_id = ? AND t.status = 'served'
          AND t.started_serving_at IS NOT NULL AND t.completed_at IS NOT NULL`,
      [session.service_id]
    );
    const [[fromService]] = await pool.query(
      `SELECT COUNT(*) AS n,
              AVG(TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at)) / 60 AS mins
         FROM queue_tickets t
         JOIN queues q ON q.id = t.queue_id
        WHERE q.service_id = ? AND t.status = 'served'
          AND t.started_serving_at IS NOT NULL AND t.completed_at IS NOT NULL`,
      [session.service_id]
    );

    let serviceMinutes = null;
    let basis = null;
    let samples = 0;
    if (Number(fromSessions.n) >= 20 && Number(fromSessions.mins) > 0) {
      serviceMinutes = Number(fromSessions.mins); basis = 'previous_sittings'; samples = Number(fromSessions.n);
    } else if (Number(fromService.n) >= 20 && Number(fromService.mins) > 0) {
      serviceMinutes = Number(fromService.mins); basis = 'service_history'; samples = Number(fromService.n);
    } else if (Number(fromService.n) > 0 && Number(fromService.mins) > 0) {
      serviceMinutes = Number(fromService.mins); basis = 'service_history_thin'; samples = Number(fromService.n);
    } else {
      serviceMinutes = Number(session.base_avg_time_minutes) || 0; basis = 'declared'; samples = 0;
    }

    // Windows the venue physically has, which bounds any recommendation.
    const [[counters]] = await pool.query(
      'SELECT COUNT(*) AS cnt FROM counters WHERE branch_id = ? AND service_id = ?',
      [session.branch_id, session.service_id]
    );

    const hours = sittingHours(session.starts_at, session.ends_at);
    const expected = req.query.expected != null ? Number(req.query.expected) : registered;
    const windows = req.query.windows != null ? Number(req.query.windows) : null;
    const targetWait = req.query.target_wait != null ? Number(req.query.target_wait) : null;

    const plan = planSession({
      expected, hours, serviceMinutes, windows,
      targetWaitMinutes: Number.isFinite(targetWait) ? targetWait : null,
      /* Not capped at the counters the branch has today: the point of planning
         an arena sitting is to find out how many you need, which may be more
         than exist. The gap is reported rather than hidden by a ceiling. */
      maxWindows: 400,
    });

    res.json({
      session: {
        id: session.id, name: session.name, session_date: session.session_date,
        starts_at: session.starts_at, ends_at: session.ends_at,
        capacity: session.capacity, service_name: session.service_name,
      },
      demand: {
        registered,
        capacity: session.capacity,
        /* An uncapped sitting keeps taking registrations until the deadline, so
           today's count is a floor, not the final number. Says which it is. */
        registration_closes_at: session.registration_closes_at,
        is_final: Boolean(session.registration_closes_at && new Date(session.registration_closes_at) <= new Date()),
      },
      service_time: {
        minutes: Math.round(serviceMinutes * 10) / 10,
        basis,
        samples,
        declared: Number(session.base_avg_time_minutes) || null,
      },
      counters_available: Number(counters.cnt) || 0,
      plan,
    });
  } catch (err) {
    console.error('sessions/plan:', err);
    res.status(500).json({ error: 'Failed to build a plan for this session.' });
  }
});

router.get('/:id', requireAuth, requireStaffRole(...STAFF_VIEW), async (req, res) => {
  try {
    const session = await loadOwnedSession(req, res);
    if (!session) return;
    const [rows] = await pool.query(
      `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM} WHERE ss.id = ?`, [session.id]
    );
    res.json(shapeSession(rows[0]));
  } catch (err) {
    console.error('sessions get:', err);
    res.status(500).json({ error: 'Failed to load session.' });
  }
});

// PUT /api/sessions/:id — update
router.put('/:id', requireAuth, requireStaffRole(...STAFF_EDIT),
  auditLog('session_update', 'scheduled_session'), async (req, res) => {
    const parsed = createSessionSchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

    try {
      const session = await loadOwnedSession(req, res);
      if (!session) return;

      const FIELDS = [
        'branch_id', 'service_id', 'queue_id', 'name', 'description', 'venue_name', 'venue_address',
        'session_date', 'starts_at', 'ends_at', 'capacity', 'second_factor',
        'registration_opens_at', 'registration_closes_at', 'arrive_minutes_before', 'status',
        'appointment_early_minutes', 'appointment_late_minutes', 'announce_from',
      ];
      const sets = [];
      const params = [];
      for (const field of FIELDS) {
        if (parsed.data[field] !== undefined) {
          sets.push(`${field} = ?`);
          params.push(parsed.data[field] === '' ? null : parsed.data[field]);
        }
      }
      if (parsed.data.requires_eligibility !== undefined) {
        sets.push('requires_eligibility = ?');
        params.push(parsed.data.requires_eligibility ? 1 : 0);
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update.' });

      // Lowering capacity below what is already committed would silently
      // invalidate places people are holding. Refuse rather than quietly
      // over-subscribe.
      if (parsed.data.capacity !== undefined && Number(parsed.data.capacity) < Number(session.registered_count)) {
        return res.status(409).json({
          error: `${session.registered_count} places are already taken. Capacity cannot be set below that.`,
        });
      }

      params.push(session.id);
      await pool.query(`UPDATE scheduled_sessions SET ${sets.join(', ')} WHERE id = ?`, params);

      const [rows] = await pool.query(
        `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM} WHERE ss.id = ?`, [session.id]
      );
      res.json(shapeSession(rows[0]));
    } catch (err) {
      console.error('sessions update:', err);
      res.status(500).json({ error: 'Failed to update session.' });
    }
  });

// GET /api/sessions/:id/registrations — the clerk's board for the day
router.get('/:id/registrations', requireAuth, requireStaffRole(...STAFF_VIEW, 'line_staff', 'kiosk_clerk'), async (req, res) => {
  try {
    const session = await loadOwnedSession(req, res);
    if (!session) return;

    const where = ['r.session_id = ?'];
    const params = [session.id];
    if (req.query.status) { where.push('r.status = ?'); params.push(req.query.status); }
    /* Names are sealed (src/lib/fieldCrypto.js): the search matches here, after the pool opens them. */
    const needle = String(req.query.q || '').trim().toLowerCase();

    const [rows] = await pool.query(
      `SELECT r.id, r.registration_code, r.reference, r.appointment_time, r.verified, r.status,
              r.guest_name, r.guest_phone, r.guest_email,
              r.registered_at, r.checked_in_at, r.queue_ticket_id,
              u.full_name AS user_name,
              t.ticket_number, t.status AS ticket_status, t.position, t.appointment_at
         FROM session_registrations r
         LEFT JOIN users u ON u.id = r.user_id
         LEFT JOIN queue_tickets t ON t.id = r.queue_ticket_id
        WHERE ${where.join(' AND ')}
        -- Appointments in slot order first, then everybody else as before.
        ORDER BY r.appointment_time IS NULL, r.appointment_time,
                 r.checked_in_at IS NULL, r.checked_in_at, r.registered_at
        LIMIT ${needle ? 20000 : 1000}`,
      params
    );
    const shown = needle
      ? rows.filter((r) => [r.reference, r.guest_name, r.user_name, r.registration_code]
        .some((v) => String(v || '').toLowerCase().includes(needle))).slice(0, 1000)
      : rows;

    /* The court's own summary of its day: who is expected, who came, who did
       not, and how much of it we could actually vouch for.

       Computed by SQL over the WHOLE session, deliberately — NOT by counting
       the rows above. Those rows are filtered by ?status and ?q and capped at
       1000, so deriving the summary from them would mean a clerk typing a name
       into the search box watched "Arrived" fall from 41 to 1. It would also
       disagree with registered_count on the session itself, which is a separate
       SQL count — two numbers for one fact on one screen, which is the exact
       failure this codebase keeps having to fix. */
    const [[counts]] = await pool.query(
      `SELECT
         SUM(status = 'registered')  AS registered,
         SUM(status = 'checked_in')  AS checked_in,
         SUM(status = 'no_show')     AS no_show,
         SUM(status = 'cancelled')   AS cancelled,
         SUM(verified = 0 AND status <> 'cancelled') AS unverified
       FROM session_registrations WHERE session_id = ?`,
      [session.id]
    );

    res.json({
      session: shapeSession(session),
      summary: {
        registered: Number(counts.registered) || 0,
        checked_in: Number(counts.checked_in) || 0,
        no_show: Number(counts.no_show) || 0,
        cancelled: Number(counts.cancelled) || 0,
        unverified: Number(counts.unverified) || 0,
      },
      // True when the list below is not the whole session — so the screen can
      // say so rather than letting a 1000-row cap read as "that is everybody".
      truncated: shown.length >= 1000,
      registrations: shown.map((r) => ({
        ...r,
        verified: Boolean(r.verified),
        appointment_time: slotLabel(r.appointment_time),
      })),
    });
  } catch (err) {
    console.error('sessions registrations:', err);
    res.status(500).json({ error: 'Failed to load registrations.' });
  }
});

// POST /api/sessions/:id/registrations — a clerk registers somebody at the door
//
// Not optional, and not a convenience. A court cannot exclude people without
// smartphones from a mandatory court date, so the staff-assisted path is the
// difference between a lawful process and an unlawful one.
router.post('/:id/registrations', requireAuth,
  requireStaffRole(...STAFF_VIEW, 'kiosk_clerk'),
  auditLog('session_register_on_behalf', 'session_registration'), async (req, res) => {
    const parsed = staffRegisterSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(
        `SELECT ${SESSION_SELECT} ${SESSION_FROM} WHERE ss.id = ? FOR UPDATE`, [req.params.id]
      );
      if (!rows.length) { await conn.rollback(); return res.status(404).json({ error: 'Session not found.' }); }
      const session = rows[0];
      if (!assertBusinessAccess(req, session.business_id)) {
        await conn.rollback();
        return res.status(403).json({ error: 'You do not have access to this session.' });
      }

      const eligibility = await evaluateEligibility(conn, session, parsed.data);
      // Staff may override the gate — they are looking at the paperwork. The
      // registration is still recorded as unverified, so the override is
      // visible on the board rather than laundered into a clean row.
      const overridden = !eligibility.eligible;

      const [[held]] = await conn.query(
        `SELECT COUNT(*) AS cnt FROM session_registrations
          WHERE session_id = ? AND status IN ('registered','checked_in')`,
        [session.id]
      );
      if (!rulesFor(session.kind).saysComing) {
        await conn.rollback();
        return res.status(409).json({ error: 'Nobody needs to be added to extra hours. Give them a ticket for the line instead.' });
      }
      if (rulesFor(session.kind).capped && Number(held.cnt) >= Number(session.capacity)) {
        await conn.rollback();
        return res.status(409).json({ error: 'This session is full. No further places are available.' });
      }

      // A time typed at the desk wins over the list's: the clerk is looking at
      // the booking.
      const appointmentTime = parsed.data.appointment_time || eligibility.appointment_time || null;
      const registrationId = uuidv4();
      const code = createRegistrationCode();
      await conn.query(
        `INSERT INTO session_registrations
           (id, session_id, guest_name, guest_phone, guest_email, reference, appointment_time, verified, registration_code)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          registrationId, session.id,
          seal(parsed.data.name || null), seal(parsed.data.phone || null), seal(parsed.data.email || null),
          parsed.data.reference, appointmentTime, eligibility.verified && !overridden ? 1 : 0, code,
        ]
      );
      await conn.commit();
      res.status(201).json({
        registration_id: registrationId,
        registration_code: code,
        appointment_time: slotLabel(appointmentTime),
        verified: eligibility.verified && !overridden,
        eligibility_overridden: overridden,
      });
    } catch (err) {
      await conn.rollback();
      console.error('sessions staff register:', err);
      res.status(500).json({ error: 'Failed to register this person.' });
    } finally {
      conn.release();
    }
  });

// POST /api/sessions/:id/registration — open or close registration
//
// body: { open: boolean }. Closing stops new places being taken (the portal,
// the app and the door all refuse) without touching anyone already
// registered; they still check in on the day. Supervisors may do this too:
// they are the ones on the floor who see a sitting fill up. Reopening is only
// for a session that is still upcoming or running, never a finished one.
router.post('/:id/registration', requireAuth, requireStaffRole(...STAFF_VIEW),
  auditLog('session_registration_toggle', 'scheduled_session'), async (req, res) => {
    const open = req.body?.open;
    if (typeof open !== 'boolean') return res.status(400).json({ error: 'open must be true or false.' });
    try {
      const session = await loadOwnedSession(req, res);
      if (!session) return;
      if (!['open', 'closed', 'draft'].includes(session.status)) {
        return res.status(409).json({
          error: session.status === 'in_progress'
            ? 'This session is already running. Registration closed when check-in began.'
            : 'This session has finished.',
        });
      }
      await pool.query('UPDATE scheduled_sessions SET status = ? WHERE id = ?', [open ? 'open' : 'closed', session.id]);
      const [rows] = await pool.query(
        `SELECT ${SESSION_SELECT}, ${SECTOR_COLUMNS} ${SESSION_FROM} WHERE ss.id = ?`, [session.id]
      );
      res.json(shapeSession(rows[0]));
    } catch (err) {
      console.error('sessions registration toggle:', err);
      res.status(500).json({ error: 'Failed to change registration.' });
    }
  });

// POST /api/sessions/check-in-by-code — the desk or kiosk, code only
//
// body: { code }. A person at the door holds a code, not a session id. This
// finds which of TODAY's sessions at the caller's branch it belongs to, then
// runs the same check-in as everywhere else. Desk and kiosk roles only see
// their own branch, so a code from another branch reads as not recognised.
router.post('/check-in-by-code', requireAuth,
  requireStaffRole(...STAFF_VIEW, 'line_staff', 'kiosk_clerk'), async (req, res) => {
    const parsed = checkInSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
    try {
      const compact = parsed.data.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const branchId = scopedBranchId(req, req.body.branch_id);
      const businessId = req.dbStaff?.business_id;
      const [rows] = await pool.query(
        `SELECT ss.id FROM session_registrations r
           JOIN scheduled_sessions ss ON ss.id = r.session_id
          WHERE UPPER(REPLACE(r.registration_code, '-', '')) = ?
            AND ss.session_date = CURDATE()
            AND ss.business_id = ?
            ${branchId ? 'AND ss.branch_id = ?' : ''}
          LIMIT 1`,
        branchId ? [compact, businessId, branchId] : [compact, businessId]
      );
      if (!rows.length && compact) {
        const [listed] = await pool.query(
          `SELECT ss.id FROM session_cause_list cl
             JOIN scheduled_sessions ss ON ss.id = cl.session_id
            WHERE cl.reference_key = ? AND ss.kind = 'own_appointments'
              AND ss.session_date = CURDATE() AND ss.business_id = ?
              ${branchId ? 'AND ss.branch_id = ?' : ''}
            LIMIT 1`,
          branchId ? [compact, businessId, branchId] : [compact, businessId]
        );
        rows.push(...listed);
      }
      if (!rows.length) {
        return res.status(404).json({ error: 'That code is not booked for a session here today. Check the code, or ask a member of staff.' });
      }
      req.params.id = rows[0].id;
      return checkIn(req, res, 'kiosk');
    } catch (err) {
      console.error('sessions check-in-by-code:', err);
      res.status(500).json({ error: 'Failed to check in.' });
    }
  });

// POST /api/sessions/:id/check-in — the desk check-in
router.post('/:id/check-in', requireAuth,
  requireStaffRole(...STAFF_VIEW, 'line_staff', 'kiosk_clerk'),
  (req, res) => checkIn(req, res, 'kiosk'));

// POST /api/sessions/:id/cause-list — load the day's list
//
// Tier 2 of the design: the organisation exports the list it already produces
// and we match against it. Idempotent by (session, reference) so a corrected
// file can be re-sent without creating two entitlements to the same place.
router.post('/:id/cause-list', requireAuth, requireStaffRole(...STAFF_EDIT),
  auditLog('session_cause_list_import', 'scheduled_session'), async (req, res) => {
    const parsed = causeListSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

    const conn = await pool.getConnection();
    try {
      const session = await loadOwnedSession(req, res);
      if (!session) return;

      await conn.beginTransaction();
      if (parsed.data.replace) {
        await conn.query('DELETE FROM session_cause_list WHERE session_id = ?', [session.id]);
      }

      // Rows the court sent that we cannot key on are reported back rather than
      // dropped silently — a court that sent 400 lines and got 397 needs to know
      // which three, not just that the number moved.
      const skipped = [];
      const values = [];
      const seen = new Set();
      for (const entry of parsed.data.entries) {
        const key = referenceKey(entry.reference);
        if (!key) { skipped.push({ reference: entry.reference, reason: 'no usable reference' }); continue; }
        if (seen.has(key)) { skipped.push({ reference: entry.reference, reason: 'duplicate in file' }); continue; }
        seen.add(key);
        values.push([
          uuidv4(), session.id, entry.reference.trim(), key,
          entry.surname || null, entry.division || null, entry.time || null, req.dbStaff?.id || null,
        ]);
      }

      if (values.length) {
        // Chunked: a public-day list can run to tens of thousands of rows and a
        // single statement that large trips max_allowed_packet.
        for (let i = 0; i < values.length; i += 500) {
          await conn.query(
            `INSERT INTO session_cause_list
               (id, session_id, reference, reference_key, party_surname, division, appointment_time, imported_by)
             VALUES ?
             ON DUPLICATE KEY UPDATE
               reference = VALUES(reference),
               party_surname = VALUES(party_surname),
               division = VALUES(division),
               appointment_time = VALUES(appointment_time),
               imported_at = CURRENT_TIMESTAMP,
               imported_by = VALUES(imported_by)`,
            [values.slice(i, i + 500)]
          );
        }
      }

      // Turning the gate on is the point of loading a list; doing it implicitly
      // saves a second call the clerk would forget, and it is reversible.
      await conn.query('UPDATE scheduled_sessions SET requires_eligibility = 1 WHERE id = ?', [session.id]);

      const [[total]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM session_cause_list WHERE session_id = ?', [session.id]
      );
      await conn.commit();

      res.json({
        session_id: session.id,
        imported: values.length,
        skipped,
        cause_list_count: Number(total.cnt),
        replaced: Boolean(parsed.data.replace),
      });
    } catch (err) {
      await conn.rollback();
      console.error('sessions cause-list:', err);
      res.status(500).json({ error: 'Failed to import the list.' });
    } finally {
      conn.release();
    }
  });

// POST /api/sessions/:id/close — end the day and record who did not come
//
// The no-show number is the one a court actually cares about: a capped place
// that somebody else could have travelled for. It only becomes true once the
// day is declared over, which is why this is an explicit act and not a job.
// Ending the day belongs to whoever is running it on the floor (a supervisor
// or the branch manager) as much as to an executive.
router.post('/:id/close', requireAuth, requireStaffRole(...STAFF_VIEW),
  auditLog('session_close', 'scheduled_session'), async (req, res) => {
    try {
      const session = await loadOwnedSession(req, res);
      if (!session) return;
      if (['completed', 'cancelled'].includes(session.status)) {
        return res.status(409).json({ error: 'This session is already closed.' });
      }

      /* Ending before the planned end is an interruption, and the reason is the
         one thing nobody can reconstruct afterwards. */
      const reason = String(req.body?.reason || '').trim().slice(0, 255);
      const [[timing]] = await pool.query('SELECT ? > NOW() AS early', [session.ends_at]);
      if (Number(timing?.early) === 1 && reason.length < 3) {
        return res.status(400).json({ error: 'This session is ending early. Say why before ending it.', needs_reason: true });
      }

      const [result] = await pool.query(
        `UPDATE session_registrations
            SET status = 'no_show'
          WHERE session_id = ? AND status = 'registered'`,
        [session.id]
      );
      await pool.query(
        "UPDATE scheduled_sessions SET status = 'completed', ended_at = NOW(), ended_by = ?, end_reason = ? WHERE id = ?",
        [req.dbStaff?.id || null, reason || null, session.id]);

      res.json({
        session_id: session.id,
        status: 'completed',
        marked_no_show: result.affectedRows,
        checked_in: Number(session.checked_in_count),
      });
    } catch (err) {
      console.error('sessions close:', err);
      res.status(500).json({ error: 'Failed to close the session.' });
    }
  });

/**
 * The decision functions, exposed for test.
 *
 * These are the parts with real judgement in them — what counts as the same
 * reference, whether a window is open, and the three-way eligible/verified
 * answer — and they are worth testing directly rather than only through HTTP,
 * where a mocked connection would obscure what is actually being asserted.
 */
router.__internals = {
  freeTimes,
  listRegistration,
  referenceKey,
  surnameKey,
  createRegistrationCode,
  registrationWindow,
  evaluateEligibility,
  shapeSession,
  ELIGIBILITY_DENIED,
  CODE_ALPHABET,
};

module.exports = router;
