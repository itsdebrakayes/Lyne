/**
 * hearings.js — the courtroom half of a sitting (migration 057).
 *
 *   GET  /api/hearings/terms                the outcomes and reasons, for the admin app
 *   POST /api/hearings/tickets/:id/outcome  disposed of, adjourned to a date, or stood down
 *   GET  /api/hearings/sittings/:id         the courtroom list: who is here, who is not, what happened
 *   PATCH /api/hearings/sittings/:id/matters/:key/flags   mark a matter for priority (aged 70+, minor, custody plea)
 *   GET  /api/hearings/floor?date=          every courtroom at once, for the Court Administrator
 *   GET  /api/hearings/stats?from=&to=      outcomes, adjournment reasons and waiting, in the Judiciary's categories
 *   GET  /api/hearings/matters?reference=   one matter's history, built from every check-in
 *
 * A sitting's check-in makes an ordinary ticket (routes/sessions.js), so calling
 * the matter in is the ordinary Call. What differs is the end: a courtroom does
 * not finish a visit, it disposes of a matter, adjourns it to a date, or stands
 * it down until later the same day. The person must leave knowing their next
 * date, so an adjournment puts them on that sitting's list there and then when
 * the sitting already exists, and tells their phone.
 */
const router = require('express').Router();
const { randomUUID: uuidv4 } = require('crypto');
const crypto = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { courtroomsOf, recordedAtCounter } = require('../utils/courtFloor');
const { seal } = require('../lib/fieldCrypto');
const { requireAuth } = require('../middleware/auth');
const {
  requireStaffRole, requireTicketAccess, assertBusinessAccess, scopedBusinessId, scopedBranchId,
} = require('../middleware/tenantAccess');
const { auditLog } = require('../middleware/auditLog');
const { sendPushToUser } = require('../utils/pushSender');
const caseAlerts = require('../utils/caseAlerts');
const watchAlerts = require('../utils/watchAlerts');
const {
  OUTCOMES, GROUPS, STANDARDS, REASONS_BY_OUTCOME, NOT_APPEARING, callsFirst, reasonFor, reasonLabel,
} = require('../utils/hearingTerms');

const COURT_STAFF = ['line_staff', 'supervisor', 'manager', 'executive'];
/* The most /history returns: room for 90 days of a busy court, so the figures a
   screen counts from its rows are every matter, not the newest few hundred.
   The admin app shows a note when a period reaches it (HISTORY_ROWS in courtFormat.ts). */
const HISTORY_ROWS = 5000;
/* Running a courtroom is the courtroom clerk's job. Everyone above watches. */
const COURTROOM_CLERKS = ['line_staff'];

const referenceKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** "Thursday 14 January 2027" — a court date, never shifted by a timezone. */
function dayLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y || !m || !d) return String(iso);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

function clock(hhmm) {
  if (!hhmm) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

/* Flags are stored as a short comma list; only these words are ever written. */
const PRIORITY_FLAGS = ['aged_70_plus', 'minor', 'custody_plea'];
const splitFlags = (v) => String(v || '').split(',').map((f) => f.trim()).filter(Boolean);

const CODE_ALPHABET = 'ACDEFGHJKMNPQRTWXY34679';
function registrationCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

// GET /api/hearings/terms
/* `used` counts what this court recorded in the last 90 days, by outcome and
   reason, so the clerk's panel offers first what this court actually decides. */
router.get('/terms', requireAuth, requireStaffRole(...COURT_STAFF, 'kiosk_clerk'), async (req, res) => {
  const used = {};
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (businessId && assertBusinessAccess(req, businessId)) {
    const [rows] = await pool.query(
      `SELECT outcome, reason, COUNT(*) AS n FROM hearing_outcomes
        WHERE business_id = ? AND reason IS NOT NULL AND recorded_at >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
        GROUP BY outcome, reason`,
      [businessId]
    );
    for (const r of rows) (used[r.outcome] ||= {})[r.reason] = Number(r.n);
  }
  res.json({ outcomes: OUTCOMES, groups: GROUPS, reasons: REASONS_BY_OUTCOME, standards: STANDARDS, not_appearing: NOT_APPEARING, used });
});

const outcomeSchema = z.object({
  outcome: z.enum(['disposed', 'continued', 'adjourned', 'stood_down']),
  reason: z.string().trim().max(40).nullish(),
  next_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'next_date must be YYYY-MM-DD.').nullish(),
  next_time: z.string().regex(/^\d{2}:\d{2}$/, 'next_time must be HH:MM.').nullish(),
  note: z.string().trim().max(400).nullish(),
});

/**
 * Put the person on the next sitting's list, when that sitting exists: same
 * court, same courtroom, the adjourned-to date. Returns null when there is no
 * such sitting yet; the next date is still recorded, and the week's list will
 * carry the matter when it arrives.
 */
async function enrolInNextSitting(conn, { ticket, registration, nextDate, nextTime }) {
  if (!registration?.reference) return null;
  const [sittings] = await conn.query(
    `SELECT id, name FROM scheduled_sessions
      WHERE business_id = ? AND branch_id = ? AND service_id = ? AND session_date = ?
        AND status NOT IN ('cancelled','completed')
      ORDER BY starts_at LIMIT 1`,
    [ticket.business_id, ticket.branch_id, ticket.service_id, nextDate]
  );
  if (!sittings.length) return null;
  const next = sittings[0];
  const key = referenceKey(registration.reference);

  const [[listed]] = await conn.query(
    'SELECT party_surname, division, hearing_type, matter_title, list_flags FROM session_cause_list WHERE session_id = ? AND reference_key = ? LIMIT 1',
    [registration.session_id, key]
  );
  /* A matter that names nobody stays that way on every later list, whatever
     next week's file says about it. */
  const [[already]] = await conn.query(
    'SELECT list_flags FROM session_cause_list WHERE session_id = ? AND reference_key = ? LIMIT 1',
    [next.id, key]
  );
  const flags = [...new Set([listed?.list_flags, already?.list_flags].flatMap((f) => String(f || '').split(',')).filter(Boolean))];
  await conn.query(
    `INSERT INTO session_cause_list
       (id, session_id, reference, reference_key, party_surname, division, hearing_type, matter_title, appointment_time, list_flags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE appointment_time = COALESCE(VALUES(appointment_time), appointment_time), list_flags = VALUES(list_flags)`,
    [
      uuidv4(), next.id, registration.reference, key, listed?.party_surname || null, next.name,
      listed?.hearing_type || null, seal(listed?.matter_title || null), nextTime || null, flags.join(',') || null,
    ]
  );

  const [existing] = await conn.query(
    `SELECT id, registration_code FROM session_registrations
      WHERE session_id = ? AND reference_key = ? AND status IN ('registered','checked_in') LIMIT 1`,
    [next.id, key]
  );
  if (existing.length) return { session_id: next.id, session_name: next.name, registration_id: existing[0].id, code: existing[0].registration_code };

  const id = uuidv4();
  const code = registrationCode();
  await conn.query(
    `INSERT INTO session_registrations
       (id, session_id, user_id, guest_name, guest_phone, guest_email, reference, appointment_time,
        verified, registration_code, adjourned_from_ticket_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [
      id, next.id, registration.user_id || null,
      seal(registration.guest_name || null), seal(registration.guest_phone || null), seal(registration.guest_email || null),
      registration.reference, nextTime || null, code, ticket.id,
    ]
  );
  return { session_id: next.id, session_name: next.name, registration_id: id, code };
}

// POST /api/hearings/tickets/:id/outcome
router.post('/tickets/:id/outcome', requireAuth, requireStaffRole(...COURTROOM_CLERKS), requireTicketAccess,
  auditLog('hearing_outcome', 'queue_ticket'), async (req, res) => {
    const parsed = outcomeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
    const { outcome, reason, note } = parsed.data;
    const nextDate = parsed.data.next_date || null;
    const nextTime = parsed.data.next_time || null;

    const setsDate = OUTCOMES[outcome].next_date;
    if (reason && !reasonFor(outcome, reason)) return res.status(400).json({ error: 'That reason does not belong to this outcome.' });
    if (setsDate && !reason) return res.status(400).json({ error: outcome === 'adjourned' ? 'Choose why the matter could not go ahead.' : 'Choose what the matter comes back for.' });
    if (setsDate && !nextDate) return res.status(400).json({ error: 'Give the next date.' });
    if (!setsDate && nextDate) return res.status(400).json({ error: 'Only an adjournment or a next stage has a next date.' });

    // Imported late so this file loads in tests without the whole ticket router.
    const { applyStatusChange, notifyTicketUser, broadcast } = require('./tickets');

    const conn = await pool.getConnection();
    let pendingPush = null;
    try {
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await conn.beginTransaction();
      const [[ticket]] = await conn.query(
        `SELECT t.*, q.branch_id, q.service_id, b.business_id, b.name AS branch_name, s.name AS service_name
           FROM queue_tickets t
           JOIN queues q ON q.id = t.queue_id
           JOIN branches b ON b.id = q.branch_id
           JOIN services s ON s.id = q.service_id
          WHERE t.id = ? FOR UPDATE OF t`,
        [req.params.id]
      );
      if (!ticket) { await conn.rollback(); return res.status(404).json({ error: 'Ticket not found.' }); }
      /* A courtroom calls a matter and hears it; nobody reads out a code at the
         bar table. So an outcome can follow the call directly. */
      if (!['called', 'in_service'].includes(ticket.status)) {
        await conn.rollback();
        return res.status(409).json({ error: 'Call the matter in before recording what happened to it.' });
      }
      if (ticket.status === 'called' && outcome !== 'stood_down') {
        await conn.query('UPDATE queue_tickets SET started_serving_at = COALESCE(started_serving_at, called_at) WHERE id = ?', [ticket.id]);
        ticket.started_serving_at = ticket.started_serving_at || ticket.called_at;
      }
      if (setsDate) {
        const [[when]] = await conn.query('SELECT ? > CURDATE() AS future', [nextDate]);
        if (!Number(when.future)) { await conn.rollback(); return res.status(400).json({ error: 'The next date must be after today.' }); }
      }

      const [[registration]] = await conn.query('SELECT * FROM session_registrations WHERE queue_ticket_id = ? LIMIT 1', [ticket.id]);
      const reference = registration?.reference || null;
      const label = reasonLabel(outcome, reason);
      const now = new Date();
      let next = null;

      if (outcome === 'stood_down') {
        const [[last]] = await conn.query('SELECT COALESCE(MAX(position), 0) AS p FROM queue_tickets WHERE queue_id = ?', [ticket.queue_id]);
        await conn.query(
          `UPDATE queue_tickets
              SET status = 'waiting', position = ?, called_at = NULL, call_expires_at = NULL, started_serving_at = NULL
            WHERE id = ?`,
          [Number(last.p) + 1, ticket.id]
        );
        await conn.query(
          'INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes) VALUES (?, ?, ?, ?, ?, ?)',
          [uuidv4(), ticket.id, ticket.status, 'waiting', req.dbStaff?.id || null, `Stood down${label ? `: ${label}` : ''}`]
        );
        pendingPush = await notifyTicketUser(conn, ticket, 'queue_update',
          `Your matter${reference ? ` (${reference})` : ''} has been stood down for now. Stay close by: you will be called again later today.`);
      } else {
        await applyStatusChange(conn, ticket, {
          newStatus: 'served',
          prevStatus: ticket.status,
          extraFields: ', completed_at = ?, served_by_staff_id = COALESCE(served_by_staff_id, ?), closed_reason = NULL',
          extraParams: [now, req.dbStaff?.id || null],
          staffId: req.dbStaff?.id || null,
          notes: `${OUTCOMES[outcome].label}${label ? `: ${label}` : ''}${nextDate ? `, to ${nextDate}` : ''}`,
          now,
        });
        if (setsDate) {
          next = await enrolInNextSitting(conn, { ticket, registration, nextDate, nextTime });
          pendingPush = await notifyTicketUser(conn, ticket, 'queue_update',
            `Your matter${reference ? ` (${reference})` : ''} ${outcome === 'adjourned' ? 'was adjourned' : `comes back${label ? ` ${label.toLowerCase()}` : ''}`} to ${dayLabel(nextDate)}${nextTime ? ` at ${clock(nextTime)}` : ''}, ${ticket.service_name}, ${ticket.branch_name}.${next ? ' You are already on that day’s list in Lyne.' : ''}`);
        } else {
          pendingPush = await notifyTicketUser(conn, ticket, 'queue_update',
            `Your matter${reference ? ` (${reference})` : ''} has been dealt with today. You do not need to return for it unless the court tells you otherwise.`);
        }
      }

      const outcomeId = uuidv4();
      await conn.query(
        `INSERT INTO hearing_outcomes
           (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason,
            next_date, next_time, next_session_id, next_registration_id, note, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          outcomeId, ticket.business_id, ticket.id, registration?.id || null, registration?.session_id || null,
          reference, reference ? referenceKey(reference) : null, outcome, reason || null,
          nextDate, nextTime, next?.session_id || null, next?.registration_id || null, note || null, req.dbStaff?.id || null,
        ]
      );
      await conn.commit();

      if (outcome !== 'stood_down') caseAlerts.visitEnded(ticket.id);
      if (outcome !== 'stood_down' && reference) {
        watchAlerts.matterDealtWith({
          businessId: ticket.business_id, referenceKey: referenceKey(reference), reference, room: ticket.service_name,
          outcomeLabel: OUTCOMES[outcome].label, reasonLabel: label, nextLabel: nextDate ? dayLabel(nextDate) : null, by: req.dbStaff?.id || null,
        });
      }
      if (pendingPush) sendPushToUser(pendingPush.userId, pendingPush).catch(() => {});
      const [[updated]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
      const { verification_code: _code, ...staffSafe } = updated;
      broadcast(ticket.queue_id, staffSafe);

      res.status(201).json({
        id: outcomeId,
        outcome,
        reason: reason || null,
        reason_label: label,
        reference,
        next_date: nextDate,
        next_date_label: nextDate ? dayLabel(nextDate) : null,
        next_time: nextTime,
        next_sitting: next ? { session_id: next.session_id, name: next.session_name, registration_code: next.code } : null,
        ticket: staffSafe,
      });
    } catch (err) {
      try { await conn.rollback(); } catch { /* not in a transaction */ }
      console.error('hearings outcome:', err);
      res.status(500).json({ error: 'The outcome could not be saved. Nothing was changed; try again.' });
    } finally {
      conn.release();
    }
  });

const notAppearedSchema = z.object({
  reference_key: z.string().trim().min(1).max(60),
  reason: z.enum(NOT_APPEARING),
  next_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'next_date must be YYYY-MM-DD.'),
  note: z.string().trim().max(400).nullish(),
});

/* POST /api/hearings/sittings/:id/not-appeared — a listed matter was called and
   nobody answered. Nobody checked in, so there is no ticket to close: the
   adjournment (and, in a traffic court, the warrant) is recorded against the
   matter on today's list, and goes to the court's record like any other. */
router.post('/sittings/:id/not-appeared', requireAuth, requireStaffRole(...COURTROOM_CLERKS),
  auditLog('hearing_outcome', 'scheduled_session'), async (req, res) => {
    const parsed = notAppearedSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
    const { reference_key: key, reason, next_date: nextDate, note } = parsed.data;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [[sitting]] = await conn.query(
        `SELECT id, business_id, branch_id, name, DATE_FORMAT(session_date, '%Y-%m-%d') AS session_date,
                DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today, ? > CURDATE() AS next_is_future
           FROM scheduled_sessions WHERE id = ? FOR UPDATE`,
        [nextDate, req.params.id]
      );
      const scoped = sitting ? scopedBranchId(req, sitting.branch_id) : null;
      if (!sitting || !assertBusinessAccess(req, sitting.business_id) || (scoped && sitting.branch_id && scoped !== sitting.branch_id)) {
        await conn.rollback();
        return res.status(404).json({ error: 'Sitting not found.' });
      }
      const refuse = async (code, error) => { await conn.rollback(); return res.status(code).json({ error }); };
      if (sitting.session_date !== sitting.today) return refuse(409, 'Only a matter on today’s list can be recorded as not appearing.');
      if (!Number(sitting.next_is_future)) return refuse(400, 'The next date must be after today.');
      const [[listed]] = await conn.query(
        'SELECT reference FROM session_cause_list WHERE session_id = ? AND reference_key = ? LIMIT 1', [sitting.id, key]);
      if (!listed) return refuse(404, 'That matter is not on this list.');
      const [[registration]] = await conn.query(
        `SELECT id, status, queue_ticket_id FROM session_registrations
          WHERE session_id = ? AND reference_key = ? AND status <> 'cancelled' LIMIT 1`, [sitting.id, key]);
      if (registration && (registration.status === 'checked_in' || registration.queue_ticket_id)) {
        return refuse(409, 'Someone checked in for this matter. Call it from the desk and record what happened there.');
      }
      const [[done]] = await conn.query(
        `SELECT id FROM hearing_outcomes WHERE session_id = ? AND reference_key = ? AND outcome <> 'stood_down' LIMIT 1`, [sitting.id, key]);
      if (done) return refuse(409, 'What happened to this matter today is already recorded.');

      const id = uuidv4();
      await conn.query(
        `INSERT INTO hearing_outcomes
           (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason, next_date, note, recorded_by)
         VALUES (?, ?, NULL, ?, ?, ?, ?, 'adjourned', ?, ?, ?, ?)`,
        [id, sitting.business_id, registration?.id || null, sitting.id, listed.reference, key, reason, nextDate, note || null, req.dbStaff?.id || null]
      );
      await conn.commit();

      const label = reasonLabel('adjourned', reason);
      watchAlerts.matterDealtWith({
        businessId: sitting.business_id, referenceKey: key, reference: listed.reference, room: sitting.name,
        outcomeLabel: OUTCOMES.adjourned.label, reasonLabel: label, nextLabel: dayLabel(nextDate), by: req.dbStaff?.id || null,
      });
      res.status(201).json({
        id, outcome: 'adjourned', reason, reason_label: label, reference: listed.reference,
        next_date: nextDate, next_date_label: dayLabel(nextDate),
      });
    } catch (err) {
      try { await conn.rollback(); } catch { /* not in a transaction */ }
      console.error('hearings not-appeared:', err);
      res.status(500).json({ error: 'It could not be saved. Nothing was changed; try again.' });
    } finally {
      conn.release();
    }
  });

/* POST /api/hearings/tickets/:id/in-court — the called matter is before the
   court. A counter checks the customer's code before starting; a courtroom
   identifies the parties when the matter is called, so this step takes none.
   It applies to court lists only. */
router.post('/tickets/:id/in-court', requireAuth, requireStaffRole(...COURTROOM_CLERKS), requireTicketAccess,
  auditLog('hearing_in_court', 'queue_ticket'), async (req, res) => {
    const { applyStatusChange, broadcast } = require('./tickets');
    const conn = await pool.getConnection();
    try {
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await conn.beginTransaction();
      const [[ticket]] = await conn.query(
        `SELECT t.*, q.branch_id, q.service_id, b.business_id
           FROM queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches b ON b.id = q.branch_id
          WHERE t.id = ? FOR UPDATE OF t`,
        [req.params.id]
      );
      if (!ticket) { await conn.rollback(); return res.status(404).json({ error: 'Ticket not found.' }); }
      const [[court]] = await conn.query(
        `SELECT bz.sector FROM session_registrations r
           JOIN scheduled_sessions ss ON ss.id = r.session_id JOIN businesses bz ON bz.id = ss.business_id
          WHERE r.queue_ticket_id = ? LIMIT 1`,
        [ticket.id]
      );
      if (court?.sector !== 'judiciary') {
        await conn.rollback();
        return res.status(409).json({ error: 'Only a matter on a court list goes in without the ticket code.' });
      }
      if (ticket.status !== 'called') {
        await conn.rollback();
        return res.status(409).json({ error: ticket.status === 'in_service' ? 'This matter is already in court.' : 'Call the matter first.' });
      }
      const now = new Date();
      await applyStatusChange(conn, ticket, {
        newStatus: 'in_service',
        prevStatus: 'called',
        extraFields: ', started_serving_at = ?, served_by_staff_id = COALESCE(served_by_staff_id, ?)',
        extraParams: [now, req.dbStaff?.id || null],
        staffId: req.dbStaff?.id || null,
        notes: 'In court',
        now,
      });
      await conn.commit();
      const [[updated]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
      const { verification_code: _code, ...staffSafe } = updated;
      broadcast(ticket.queue_id, staffSafe);
      res.json({ ticket: staffSafe });
    } catch (err) {
      try { await conn.rollback(); } catch { /* not in a transaction */ }
      console.error('hearings in-court:', err);
      res.status(500).json({ error: 'That did not go through, and nothing was changed. Try again.' });
    } finally {
      conn.release();
    }
  });

/**
 * Where a listed matter stands right now, in the words a courtroom uses.
 * Exposed for test.
 */
function standing({ registration, ticket, outcomes, sittingDate, today }) {
  const final = [...(outcomes || [])].reverse().find((o) => o.outcome !== 'stood_down');
  if (final) return final.outcome;
  if (ticket?.status === 'in_service') return 'being_heard';
  if (ticket?.status === 'called') return 'called';
  if (ticket?.status === 'waiting') return (outcomes || []).some((o) => o.outcome === 'stood_down') ? 'stood_down' : 'present';
  if (ticket?.status === 'no_show') return 'absent';
  if (ticket && ['left', 'cancelled'].includes(ticket.status)) return 'left';
  if (registration?.status === 'no_show') return 'absent';
  if (sittingDate < today) return 'absent';
  return registration ? 'expected' : 'not_arrived';
}

// GET /api/hearings/sittings/:id — the courtroom list
router.get('/sittings/:id', requireAuth, requireStaffRole(...COURT_STAFF), async (req, res) => {
  try {
    const [[sitting]] = await pool.query(
      `SELECT ss.id, ss.business_id, ss.branch_id, ss.service_id, ss.name, ss.presiding, ss.status,
              DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS session_date, ss.starts_at,
              ss.venue_name, ss.hearing_mode, ss.meeting_url, ss.checked_at,
              br.name AS branch_name, DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today
         FROM scheduled_sessions ss LEFT JOIN branches br ON br.id = ss.branch_id
        WHERE ss.id = ?`,
      [req.params.id]
    );
    if (!sitting || !assertBusinessAccess(req, sitting.business_id)) return res.status(404).json({ error: 'Sitting not found.' });
    const scoped = scopedBranchId(req, sitting.branch_id);
    if (scoped && sitting.branch_id && scoped !== sitting.branch_id) return res.status(404).json({ error: 'Sitting not found.' });

    const [listed] = await pool.query(
      `SELECT reference, reference_key, party_surname, hearing_type, matter_title, appointment_time, list_flags, priority_flags
         FROM session_cause_list WHERE session_id = ?`,
      [sitting.id]
    );
    const [regs] = await pool.query(
      `SELECT r.id, r.reference, r.reference_key, r.status, r.verified, r.checked_in_at, r.adjourned_from_ticket_id,
              t.id AS ticket_id, t.ticket_number, t.status AS ticket_status, t.position, t.joined_at, t.called_at,
              t.started_serving_at, t.completed_at, t.channel, t.served_by_staff_id, c.label AS courtroom
         FROM session_registrations r LEFT JOIN queue_tickets t ON t.id = r.queue_ticket_id
         LEFT JOIN counters c ON c.id = t.served_at_counter_id
        WHERE r.session_id = ? AND r.status <> 'cancelled'`,
      [sitting.id]
    );
    const [outcomes] = await pool.query(
      `SELECT o.reference_key, o.outcome, o.reason, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date, o.recorded_at,
              (SELECT rc.label FROM counters rc WHERE rc.id = ${recordedAtCounter()}) AS recorded_in
         FROM hearing_outcomes o JOIN scheduled_sessions ss ON ss.id = o.session_id
        WHERE o.session_id = ? ORDER BY o.recorded_at`,
      [sitting.id]
    );
    const keys = [...new Set([...listed.map((l) => l.reference_key), ...regs.map((r) => r.reference_key)].filter(Boolean))];
    const [history] = keys.length
      ? await pool.query(
        `SELECT reference_key, COUNT(*) AS adjournments FROM hearing_outcomes
          WHERE business_id = ? AND outcome IN ('adjourned','continued') AND reference_key IN (?) AND (session_id IS NULL OR session_id <> ?)
          GROUP BY reference_key`,
        [sitting.business_id, keys, sitting.id]
      )
      : [[]];

    const byKey = new Map();
    for (const l of listed) byKey.set(l.reference_key, { listed: l });
    for (const r of regs) byKey.set(r.reference_key, { ...(byKey.get(r.reference_key) || {}), registration: r });

    const matters = [...byKey.entries()].map(([key, { listed: l, registration: r }]) => {
      const mine = outcomes.filter((o) => o.reference_key === key);
      const ticket = r?.ticket_id ? { status: r.ticket_status } : null;
      const final = [...mine].reverse().find((o) => o.outcome !== 'stood_down');
      const listFlags = splitFlags(l?.list_flags);
      const priority = splitFlags(l?.priority_flags);
      return {
        reference: l?.reference || r?.reference,
        flags: [...new Set([...listFlags, ...priority])],
        call_first: callsFirst([...listFlags, ...priority]),
        priority_flags: priority,
        restricted: listFlags.includes('restricted'),
        waiting_minutes: r?.ticket_status === 'waiting' && r.joined_at ? Math.max(0, Math.round((Date.now() - new Date(r.joined_at).getTime()) / 60000)) : null,
        reference_key: key,
        title: l?.matter_title || null,
        hearing_type: l?.hearing_type || null,
        time: l?.appointment_time ? String(l.appointment_time).slice(0, 5) : null,
        on_list: Boolean(l),
        verified: r ? Boolean(r.verified) : null,
        standing: standing({ registration: r, ticket, outcomes: mine, sittingDate: sitting.session_date, today: sitting.today }),
        ticket_id: r?.ticket_id || null,
        ticket_number: r?.ticket_number || null,
        position: r?.ticket_status === 'waiting' ? r.position : null,
        arrived_at: r?.checked_in_at || null,
        called_at: r?.called_at || null,
        in_court_at: r?.ticket_status === 'in_service' ? r.started_serving_at : null,
        called_by: r?.called_at ? r.served_by_staff_id || null : null,
        courtroom: r?.called_at ? r.courtroom || null : final && !r ? final.recorded_in || null : null,
        checked_in_via: r?.checked_in_at ? r.channel || null : null,
        outcome: final ? { outcome: final.outcome, reason: final.reason, reason_label: reasonLabel(final.outcome, final.reason), next_date: final.next_date } : null,
        stood_down_times: mine.filter((o) => o.outcome === 'stood_down').length,
        earlier_adjournments: Number(history.find((h) => h.reference_key === key)?.adjournments || 0),
      };
    });
    for (const m of matters) if (m.restricted) m.title = null;
    const ORDER = ['being_heard', 'called', 'present', 'stood_down', 'expected', 'not_arrived', 'continued', 'adjourned', 'disposed', 'absent', 'left'];
    matters.sort((a, b) => (ORDER.indexOf(a.standing) - ORDER.indexOf(b.standing))
      || String(a.time || '99').localeCompare(String(b.time || '99'))
      || String(a.arrived_at ? new Date(a.arrived_at).toISOString() : '~').localeCompare(String(b.arrived_at ? new Date(b.arrived_at).toISOString() : '~'))
      || String(a.reference).localeCompare(String(b.reference)));

    const count = (s) => matters.filter((m) => m.standing === s).length;
    res.json({
      sitting: { ...sitting, today: undefined },
      totals: {
        listed: listed.length,
        present: count('present') + count('called') + count('being_heard') + count('stood_down'),
        not_arrived: count('not_arrived') + count('expected'),
        disposed: count('disposed'),
        continued: count('continued'),
        adjourned: count('adjourned'),
        absent: count('absent'),
      },
      matters,
    });
  } catch (err) {
    console.error('hearings sitting:', err);
    res.status(500).json({ error: 'Failed to load the courtroom list.' });
  }
});

const flagsSchema = z.object({ priority_flags: z.array(z.enum(PRIORITY_FLAGS)).max(PRIORITY_FLAGS.length) });

// PATCH /api/hearings/sittings/:id/matters/:key/flags — staff mark a matter for
// priority. Only the three words the Practice Directions give; never free text.
router.patch('/sittings/:id/matters/:key/flags', requireAuth, requireStaffRole(...COURT_STAFF),
  auditLog('hearing_flags', 'scheduled_session'), async (req, res) => {
    const parsed = flagsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Choose from aged 70 or over, a minor, or a custody plea.' });
    try {
      const [[sitting]] = await pool.query('SELECT id, business_id, branch_id FROM scheduled_sessions WHERE id = ?', [req.params.id]);
      if (!sitting || !assertBusinessAccess(req, sitting.business_id)) return res.status(404).json({ error: 'Sitting not found.' });
      const scoped = scopedBranchId(req, sitting.branch_id);
      if (scoped && sitting.branch_id && scoped !== sitting.branch_id) return res.status(404).json({ error: 'Sitting not found.' });
      const value = [...new Set(parsed.data.priority_flags)].join(',') || null;
      const [result] = await pool.query(
        'UPDATE session_cause_list SET priority_flags = ? WHERE session_id = ? AND reference_key = ?',
        [value, sitting.id, referenceKey(req.params.key)]
      );
      if (!result.affectedRows) return res.status(404).json({ error: 'That matter is not on this sitting’s list.' });
      res.json({ reference_key: referenceKey(req.params.key), priority_flags: splitFlags(value) });
    } catch (err) {
      console.error('hearings flags:', err);
      res.status(500).json({ error: 'Failed to save the flags.' });
    }
  });

const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

function businessFrom(req, res) {
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) {
    res.status(403).json({ error: 'You do not have access to this organisation.' });
    return null;
  }
  return businessId;
}

// GET /api/hearings/floor?date=&branch_id= — every courtroom sitting that day:
// how many are listed, here, waiting and for how long, and who is being heard.
router.get('/floor', requireAuth, requireStaffRole(...COURT_STAFF), async (req, res) => {
  const businessId = businessFrom(req, res);
  if (!businessId) return;
  const branch = scopedBranchId(req, req.query.branch_id);
  try {
    const [rows] = await pool.query(
      `SELECT ss.id, ss.service_id, ss.name, ss.presiding, ss.venue_name, ss.hearing_mode, ss.status, ss.starts_at,
              br.name AS branch_name,
              (SELECT COUNT(*) FROM session_cause_list cl WHERE cl.session_id = ss.id) AS listed,
              SUM(t.status = 'waiting') AS waiting,
              SUM(t.status IN ('called','in_service')) AS in_court,
              MAX(CASE WHEN t.status = 'waiting' THEN TIMESTAMPDIFF(MINUTE, t.joined_at, NOW()) END) AS longest_wait,
              AVG(CASE WHEN t.called_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, t.joined_at, t.called_at) END) AS avg_wait_to_call,
              COUNT(DISTINCT CASE WHEN r.status = 'checked_in' THEN r.reference_key END) AS arrived,
              (SELECT COUNT(DISTINCT o.reference_key) FROM hearing_outcomes o
                WHERE o.session_id = ss.id AND o.outcome <> 'stood_down') AS dealt_with,
              (SELECT r2.reference FROM session_registrations r2 JOIN queue_tickets t2 ON t2.id = r2.queue_ticket_id
                WHERE r2.session_id = ss.id AND t2.status IN ('called','in_service') ORDER BY t2.called_at DESC LIMIT 1) AS now_hearing
         FROM scheduled_sessions ss
         LEFT JOIN branches br ON br.id = ss.branch_id
         LEFT JOIN session_registrations r ON r.session_id = ss.id AND r.status <> 'cancelled'
         LEFT JOIN queue_tickets t ON t.id = r.queue_ticket_id
        WHERE ss.business_id = ? AND ss.session_date = COALESCE(?, CURDATE())
          AND ss.status NOT IN ('draft','cancelled') ${branch ? 'AND ss.branch_id = ?' : ''}
        GROUP BY ss.id
        ORDER BY br.name, ss.name, ss.starts_at`,
      branch ? [businessId, isoDate(req.query.date), branch] : [businessId, isoDate(req.query.date)]
    );
    const lines = rows.map((r) => ({
      id: r.id,
      sitting_id: r.id,
      service_id: r.service_id || null,
      counter_id: null,
      room: r.name,
      line: r.name,
      shared_line: false,
      clerk: null,
      presiding: r.presiding,
      venue: r.venue_name,
      mode: r.hearing_mode,
      status: r.status,
      starts_at: r.starts_at ? String(r.starts_at).slice(0, 5) : null,
      branch_name: r.branch_name,
      listed: Number(r.listed) || 0,
      arrived: Number(r.arrived) || 0,
      waiting: Number(r.waiting) || 0,
      in_court: Number(r.in_court) || 0,
      dealt_with: Number(r.dealt_with) || 0,
      not_arrived: Math.max(0, (Number(r.listed) || 0) - (Number(r.arrived) || 0)),
      longest_wait_minutes: r.longest_wait === null ? null : Number(r.longest_wait),
      avg_wait_to_call_minutes: r.avg_wait_to_call === null ? null : Math.round(Number(r.avg_wait_to_call)),
      now_hearing: r.now_hearing || null,
    }));
    const rooms = await courtroomsOf(lines, isoDate(req.query.date));
    const sum = (k) => lines.reduce((a, r) => a + r[k], 0);
    res.json({
      date: isoDate(req.query.date),
      totals: {
        courtrooms: rooms.length, listed: sum('listed'), arrived: sum('arrived'), waiting: sum('waiting'),
        dealt_with: sum('dealt_with'), not_arrived: sum('not_arrived'),
        longest_wait_minutes: lines.reduce((a, r) => Math.max(a, r.longest_wait_minutes || 0), 0),
      },
      lines,
      rooms,
    });
  } catch (err) {
    console.error('hearings floor:', err);
    res.status(500).json({ error: 'Failed to load the courtrooms.' });
  }
});

// GET /api/hearings/stats?from=&to=&branch_id= — the numbers the Chief
// Justice's statistics report asks for, counted as they happen.
router.get('/stats', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), async (req, res) => {
  const businessId = businessFrom(req, res);
  if (!businessId) return;
  const from = isoDate(req.query.from);
  const to = isoDate(req.query.to);
  if (!from || !to) return res.status(400).json({ error: 'from and to must be YYYY-MM-DD.' });
  const branch = scopedBranchId(req, req.query.branch_id);
  const scope = branch ? 'AND ss.branch_id = ?' : '';
  const args = (...a) => (branch ? [...a, branch] : a);
  try {
    const [outcomes] = await pool.query(
      `SELECT o.outcome, o.reason, COUNT(*) AS n
         FROM hearing_outcomes o JOIN scheduled_sessions ss ON ss.id = o.session_id
        WHERE o.business_id = ? AND ss.session_date BETWEEN ? AND ? ${scope}
        GROUP BY o.outcome, o.reason`,
      args(businessId, from, to)
    );
    const [[listing]] = await pool.query(
      `SELECT COUNT(*) AS listed,
              SUM(EXISTS (SELECT 1 FROM session_registrations r WHERE r.session_id = cl.session_id
                           AND r.reference_key = cl.reference_key AND r.status = 'checked_in')) AS attended,
              SUM(ss.session_date < CURDATE() AND NOT EXISTS (SELECT 1 FROM session_registrations r WHERE r.session_id = cl.session_id
                           AND r.reference_key = cl.reference_key AND r.status = 'checked_in')) AS absent
         FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
        WHERE ss.business_id = ? AND ss.session_date BETWEEN ? AND ? AND ss.status <> 'cancelled' ${scope}`,
      args(businessId, from, to)
    );
    const [waits] = await pool.query(
      `SELECT ss.name AS room, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS day,
              SUM(TIMESTAMPDIFF(MINUTE, t.joined_at, t.called_at)) AS total_wait, COUNT(*) AS called
         FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id
         JOIN queue_tickets t ON t.id = r.queue_ticket_id
        WHERE ss.business_id = ? AND ss.session_date BETWEEN ? AND ? AND t.called_at IS NOT NULL ${scope}
        GROUP BY ss.name, ss.session_date ORDER BY ss.session_date, ss.name`,
      args(businessId, from, to)
    );

    const count = (o) => outcomes.filter((x) => x.outcome === o).reduce((a, x) => a + Number(x.n), 0);
    const adjourned = outcomes.filter((x) => x.outcome === 'adjourned');
    const reasons = adjourned.map((x) => {
      const r = reasonFor('adjourned', x.reason);
      return { reason: x.reason, label: r?.label || 'Not recorded', group: r?.group || 'parties', count: Number(x.n) };
    }).sort((a, b) => b.count - a.count);
    const groups = Object.entries(GROUPS).map(([key, label]) => ({
      group: key, label, count: reasons.filter((r) => r.group === key).reduce((a, r) => a + r.count, 0),
    }));
    const went = count('disposed') + count('continued');
    const calledTotal = waits.reduce((a, w) => a + Number(w.called), 0);
    const avgWait = calledTotal ? waits.reduce((a, w) => a + Number(w.total_wait), 0) / calledTotal : null;
    res.json({
      from, to,
      outcomes: { disposed: count('disposed'), continued: count('continued'), adjourned: count('adjourned'), stood_down: count('stood_down') },
      // The Judiciary's measure: of hearings that were due to go ahead, how many did.
      hearing_date_certainty: went + count('adjourned') ? Math.round((went / (went + count('adjourned'))) * 1000) / 10 : null,
      listed: Number(listing.listed) || 0,
      attended: Number(listing.attended) || 0,
      absent: Number(listing.absent) || 0,
      adjournment_reasons: reasons,
      adjournment_groups: groups,
      wait_to_call: {
        average_minutes: avgWait === null ? null : Math.round(avgWait),
        by_room_day: waits.map((w) => ({ room: w.room, day: w.day, total_minutes: Number(w.total_wait), called: Number(w.called) })),
      },
    });
  } catch (err) {
    console.error('hearings stats:', err);
    res.status(500).json({ error: 'Failed to load the statistics.' });
  }
});

// GET /api/hearings/matters?reference=&business_id= — one matter, every appearance
router.get('/matters', requireAuth, requireStaffRole(...COURT_STAFF), async (req, res) => {
  const key = referenceKey(req.query.reference);
  if (!key) return res.status(400).json({ error: 'Enter a case or ticket number.' });
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) return res.status(403).json({ error: 'You do not have access to this organisation.' });
  try {
    const [listings] = await pool.query(
      `SELECT ss.id AS session_id, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, ss.name AS room, ss.presiding,
              ss.status AS sitting_status, br.name AS court, cl.reference, cl.hearing_type, cl.matter_title,
              cl.appointment_time
         FROM session_cause_list cl
         JOIN scheduled_sessions ss ON ss.id = cl.session_id
         LEFT JOIN branches br ON br.id = ss.branch_id
        WHERE ss.business_id = ? AND cl.reference_key = ?`,
      [businessId, key]
    );
    const [regs] = await pool.query(
      `SELECT ss.id AS session_id, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, ss.name AS room, ss.presiding,
              ss.status AS sitting_status, br.name AS court, r.reference, r.status, r.checked_in_at, r.verified,
              r.adjourned_from_ticket_id, t.ticket_number, t.channel, t.joined_at, t.called_at, t.started_serving_at,
              t.completed_at, t.status AS ticket_status, caller.full_name AS called_by
         FROM session_registrations r
         JOIN scheduled_sessions ss ON ss.id = r.session_id
         LEFT JOIN branches br ON br.id = ss.branch_id
         LEFT JOIN queue_tickets t ON t.id = r.queue_ticket_id
         LEFT JOIN staff caller ON caller.id = t.served_by_staff_id
        WHERE ss.business_id = ? AND r.reference_key = ? AND r.status <> 'cancelled'`,
      [businessId, key]
    );
    const [outcomes] = await pool.query(
      `SELECT o.session_id, o.outcome, o.reason, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date, o.next_time, o.note,
              o.recorded_at, rec.full_name AS recorded_by
         FROM hearing_outcomes o LEFT JOIN staff rec ON rec.id = o.recorded_by
        WHERE o.business_id = ? AND o.reference_key = ? ORDER BY o.recorded_at`,
      [businessId, key]
    );
    const [[today]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d");

    const bySession = new Map();
    for (const l of listings) bySession.set(l.session_id, { ...l, listed: true });
    for (const r of regs) bySession.set(r.session_id, { ...(bySession.get(r.session_id) || {}), ...r, listed: bySession.has(r.session_id) });

    const minutes = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : null);
    const appearances = [...bySession.values()].map((a) => {
      const mine = outcomes.filter((o) => o.session_id === a.session_id);
      const final = [...mine].reverse().find((o) => o.outcome !== 'stood_down');
      const attended = Boolean(a.checked_in_at);
      let state;
      if (final) state = final.outcome;
      else if (attended) state = a.ticket_status === 'no_show' ? 'absent' : 'attended';
      else if (a.date > today.d) state = 'upcoming';
      else if (a.date === today.d && !['completed', 'cancelled'].includes(a.sitting_status)) state = 'expected_today';
      else state = 'absent';
      return {
        session_id: a.session_id,
        date: a.date,
        court: a.court,
        room: a.room,
        presiding: a.presiding,
        hearing_type: a.hearing_type || null,
        title: a.matter_title || null,
        on_list: Boolean(a.listed),
        state,
        arrived_at: a.checked_in_at || null,
        checked_in_by: a.channel || null,
        waited_minutes: minutes(a.joined_at, a.started_serving_at || a.called_at),
        heard_minutes: minutes(a.started_serving_at, a.completed_at),
        stood_down_times: mine.filter((o) => o.outcome === 'stood_down').length,
        // Who dealt with it: the clerk who recorded the outcome, else the one who called it.
        clerk: final?.recorded_by || a.called_by || null,
        outcome: final ? {
          outcome: final.outcome, reason: final.reason, reason_label: reasonLabel(final.outcome, final.reason),
          next_date: final.next_date, note: final.note,
        } : null,
      };
    }).sort((a, b) => a.date.localeCompare(b.date));

    const past = appearances.filter((a) => a.state !== 'upcoming');
    res.json({
      reference: listings[0]?.reference || regs[0]?.reference || String(req.query.reference),
      title: appearances.map((a) => a.title).find(Boolean) || null,
      summary: {
        listed: appearances.length,
        attended: past.filter((a) => a.arrived_at).length,
        absent: past.filter((a) => a.state === 'absent').length,
        adjournments: appearances.filter((a) => a.state === 'adjourned').length,
        continuances: appearances.filter((a) => a.state === 'continued').length,
        hours_waited: Math.round(past.reduce((s, a) => s + (a.waited_minutes || 0), 0) / 6) / 10,
        next: appearances.find((a) => a.state === 'upcoming' || a.state === 'expected_today') || null,
      },
      appearances,
    });
  } catch (err) {
    console.error('hearings matter:', err);
    res.status(500).json({ error: 'Failed to load the matter.' });
  }
});

// GET /api/hearings/history?business_id=&service_id=&days= — what a courtroom dealt with, newest day first
router.get('/history', requireAuth, requireStaffRole(...COURT_STAFF), async (req, res) => {
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) return res.status(403).json({ error: 'You do not have access to this organisation.' });
  const serviceId = req.query.service_id ? String(req.query.service_id) : null;
  const branchId = req.query.branch_id ? String(req.query.branch_id) : null;
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 14));
  /* The last N days counts today as one of them: 7 is today and the six before. */
  const params = [businessId, days - 1];
  if (serviceId) params.push(serviceId);
  if (branchId) params.push(branchId);
  try {
    const [rows] = await pool.query(
      `SELECT o.id, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, ss.service_id, ss.presiding, ss.name AS line,
              CASE WHEN (SELECT COUNT(lc.id) FROM counters lc WHERE lc.service_id = ss.service_id AND lc.is_active) > 1
                   THEN COALESCE(hc.label, (SELECT rc.label FROM counters rc WHERE rc.id = ${recordedAtCounter()}), ss.name)
                   ELSE ss.name END AS room,
              o.reference, o.reference_key, o.outcome, o.reason, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date,
              o.recorded_at, o.delivered_at, o.erased_at, rec.full_name AS recorded_by, caller.full_name AS called_by,
              cl.matter_title, cl.hearing_type, cl.list_flags, t.ticket_number, t.joined_at, t.called_at,
              (SELECT COUNT(*) FROM hearing_outcomes p
                WHERE p.business_id = o.business_id AND p.reference_key = o.reference_key
                  AND p.recorded_at < o.recorded_at AND p.outcome <> 'stood_down') AS earlier,
              (SELECT COUNT(*) FROM hearing_outcomes p
                WHERE p.business_id = o.business_id AND p.reference_key = o.reference_key
                  AND p.recorded_at < o.recorded_at AND p.outcome = 'adjourned') AS earlier_adjourned
         FROM hearing_outcomes o
         JOIN scheduled_sessions ss ON ss.id = o.session_id
         LEFT JOIN queue_tickets t ON t.id = o.ticket_id
         LEFT JOIN counters hc ON hc.id = t.served_at_counter_id
         LEFT JOIN session_cause_list cl ON cl.session_id = o.session_id AND cl.reference_key = o.reference_key
         LEFT JOIN staff rec ON rec.id = o.recorded_by
         LEFT JOIN staff caller ON caller.id = t.served_by_staff_id
        WHERE o.business_id = ? AND o.outcome <> 'stood_down'
          AND ss.session_date BETWEEN CURDATE() - INTERVAL ? DAY AND CURDATE()
          ${serviceId ? 'AND ss.service_id = ?' : ''}
          ${branchId ? 'AND ss.branch_id = ?' : ''}
        ORDER BY ss.session_date DESC, o.recorded_at DESC
        LIMIT ?`,
      [...params, HISTORY_ROWS]
    );
    res.json(rows.map((r) => {
      const restricted = splitFlags(r.list_flags).includes('restricted');
      return {
        id: r.id,
        date: r.date,
        room: r.room,
        line: r.line,
        service_id: r.service_id || null,
        judge: r.presiding || null,
        clerk: r.recorded_by || r.called_by || null,
        called_by: r.called_by || null,
        reference: r.reference,
        reference_key: r.reference_key,
        title: restricted ? null : r.matter_title || null,
        restricted,
        hearing_type: restricted ? null : r.hearing_type || null,
        ticket_number: r.ticket_number,
        outcome: r.outcome,
        outcome_label: OUTCOMES[r.outcome]?.label || r.outcome,
        reason: r.reason || null,
        reason_label: reasonLabel(r.outcome, r.reason),
        next_date: r.next_date,
        waited_minutes: r.joined_at && r.called_at ? Math.max(0, Math.round((new Date(r.called_at) - new Date(r.joined_at)) / 60000)) : null,
        called_at: r.called_at || null,
        recorded_at: r.recorded_at,
        // Earlier hearings of the same matter, so a matter adjourned again and again shows it.
        earlier: Number(r.earlier) || 0,
        earlier_adjourned: Number(r.earlier_adjourned) || 0,
        // Where the court's own system stands with it (routes/courtRecord.js).
        record: r.erased_at ? 'erased' : r.delivered_at ? 'filed' : 'waiting',
      };
    }));
  } catch (err) {
    console.error('hearings history:', err);
    res.status(500).json({ error: 'Failed to load the courtroom history.' });
  }
});

router.__internals = { standing, dayLabel, clock, enrolInNextSitting };

module.exports = router;
