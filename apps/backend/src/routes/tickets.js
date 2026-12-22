/**
 * tickets.js — Core queue ticket operations
 *
 * POST /api/tickets                    — join a queue (authenticated user)
 * GET  /api/tickets/queue/:queue_id    — get all tickets for a queue (staff)
 * GET  /api/tickets/:id                — get ticket + position (public, by ticket id)
 * PUT  /api/tickets/:id/status         — update ticket status (staff only)
 * PUT  /api/tickets/:id/move-up        — move waiting ticket up one position (staff)
 * PUT  /api/tickets/:id/move-down      — move waiting ticket down one position (staff)
 * GET  /api/tickets/:id/position       — get customer position among WAITING only
 *
 * STATUS VALUES:
 *   waiting    — customer is in line
 *   called     — staff called customer forward; code still needs verification
 *   in_service — customer is currently being served at the counter
 *   served     — service completed
 *   no_show    — customer did not arrive after being called
 *   left       — customer joined but abandoned the queue
 *   cancelled  — ticket invalidated intentionally
 *
 * QUEUE COUNT RULE: Visible queue length counts WAITING tickets only.
 *   in_service tickets are being served and must NOT be included in the
 *   visible queue count shown to users.
 */
const { triageQuestionsFor, evaluateTriage } = require('../utils/triage');
const router = require('express').Router();
const { courtDetails, warnNearlyUp } = require('../utils/courtTicket');
const { randomUUID: uuidv4 } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { requireAuth } = require('../middleware/auth');
const { queueJoinLimiter } = require('../middleware/rateLimiter');
const { validate, schemas } = require('../middleware/validate');
const { requireStaffRole, requireQueueAccess, requireTicketAccess } = require('../middleware/tenantAccess');
const { sendPushToUser } = require('../utils/pushSender');
const { isTestVerificationCode } = require('../utils/testVerificationCode');

const { estimateWaitMinutes } = require('../utils/waitEstimator');
const { remoteJoinBlockedUntil, branchClosedMessage, REMOTE_JOIN_BUFFER } = require('../utils/joinWindow');
const { activeClosure, closureMessage } = require('../utils/branchClosures');
const caseAlerts = require('../utils/caseAlerts');
const { textWhenCalled, stopCode } = require('../utils/smsAlerts');
const { projectedWaitMinutes } = require('../utils/etaMath');
const { issueTicketSlot, beginSlotTransaction } = require('../utils/ticketSlot');

const DEFAULT_CALL_TIMEOUT_SECONDS = 120;
const MIN_CALL_TIMEOUT_SECONDS = 30;
const MAX_CALL_TIMEOUT_SECONDS = 30 * 60;

function validationMessage(error) {
  return error.issues?.[0]?.message || 'Invalid request data.';
}

/**
 * The wait a customer sees on their live ticket, recomputed from the CURRENT
 * line — not the value frozen at join. It shrinks as people ahead are served,
 * and is counter-aware (see utils/etaMath.js), so a passport queue that once
 * read a frozen "245m" now shows the honest, falling estimate. Requires the
 * waiting_position / active_counters / service_minutes columns to be selected.
 */
function liveTicketWait(ticket) {
  if (ticket.status !== 'waiting') return 0; // called / in service — you're up
  const ahead = Math.max(0, (Number(ticket.waiting_position) || 1) - 1);
  return projectedWaitMinutes({
    ahead,
    perServiceMinutes: ticket.service_minutes,
    counters: ticket.active_counters,
  });
}

// Lazy-load to avoid circular dependency at startup
function broadcast(queueId, ticket) {
  /* Every live ticket in this queue has a new place in line: push it to their
     lock screens (Live Activity) and Android ongoing notifications. */
  require('../utils/liveUpdates').scheduleQueueRefresh(queueId, ticket);
  try {
    const { broadcastQueueUpdate } = require('./sse');
    broadcastQueueUpdate(queueId, ticket).catch(() => {});
  } catch { /* sse module not yet loaded */ }
}

// Validation schemas
const joinQueueSchema = z.object({
  queue_id:               z.string().min(1).max(64),
  form_data:              z.record(z.unknown()).optional(),
  readiness_acknowledged: z.boolean().optional(),
  /* Healthcare triage answers. Required when the department has questions;
     they add a 'possibly urgent' tag but never change the place in line. */
  triage_answers: z.array(z.object({
    question_id: z.string().min(1).max(64),
    answer: z.boolean(),
  })).max(20).optional(),
  visit_reason: z.string().trim().max(160).optional(),
});

// A kiosk clerk adds a walk-in (someone at the branch without the app). They
// pick a service; the branch is the clerk's own. Name is required so line staff
// have someone to call; phone is optional, and a text is only sent if they chose it.
const walkInSchema = z.object({
  service_id:  z.string().min(1).max(64),
  guest_name:  z.string().trim().min(1, 'A name is required to add a walk-in.').max(120),
  guest_phone: z.string().trim().max(30).optional(),
  /** They chose "Text Me" at the kiosk. A phone number alone is not agreement. */
  sms_consent: z.boolean().optional(),
  /* Healthcare front desk: date of birth, why they came, and the department's
     triage questions asked aloud. All optional unless the department has
     triage questions, which must then be answered like in the app. */
  guest_dob:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD.').optional(),
  visit_reason:   z.string().trim().max(160).optional(),
  triage_answers: z.array(z.object({ question_id: z.string().min(1).max(64), answer: z.boolean() })).max(20).optional(),
});

const updateStatusSchema = z.object({
  new_status: z.enum(['called', 'in_service', 'served', 'left', 'cancelled', 'no_show'], {
    /* `error`, not `errorMap` — zod 4 renamed it, so the custom message was
       being dropped and callers got the library's own "Invalid option:
       expected one of ..." instead, which never names the field. On a 400 the
       field name is the only part that tells you what to fix. */
    error: 'new_status must be one of: called, in_service, served, left, cancelled, no_show',
  }),
  verification_code: z.string().max(12).optional(),
  call_timeout_seconds: z.number().int().min(MIN_CALL_TIMEOUT_SECONDS).max(MAX_CALL_TIMEOUT_SECONDS).optional(),
  notes: z.string().max(1000).optional(),
  readiness_outcome: z.enum(['ready', 'incomplete']).optional(),
  readiness_note: z.string().trim().max(255).optional(),
  /* Why a visit ended without being finished. Validated against
     INCOMPLETE_REASONS below rather than as an enum here, so the reason list
     lives in one place next to the comment explaining what it means. */
  closed_reason: z.string().trim().max(40).optional(),
});

function periodCondition(period, month) {
  if (period === 'this_week') {
    return { sql: 'YEARWEEK(COALESCE(t.completed_at, t.called_at, t.joined_at), 1) = YEARWEEK(CURDATE(), 1)', params: [] };
  }
  if (period === 'last_week') {
    return { sql: 'YEARWEEK(COALESCE(t.completed_at, t.called_at, t.joined_at), 1) = YEARWEEK(DATE_SUB(CURDATE(), INTERVAL 1 WEEK), 1)', params: [] };
  }
  if (period === 'month') {
    const safeMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
    return { sql: "DATE_FORMAT(COALESCE(t.completed_at, t.called_at, t.joined_at), '%Y-%m') = ?", params: [safeMonth] };
  }
  return { sql: 'DATE(COALESCE(t.completed_at, t.called_at, t.joined_at)) = CURDATE()', params: [] };
}

function safeCallTimeout(seconds) {
  const value = Number(seconds || DEFAULT_CALL_TIMEOUT_SECONDS);
  if (!Number.isFinite(value)) return DEFAULT_CALL_TIMEOUT_SECONDS;
  return Math.max(MIN_CALL_TIMEOUT_SECONDS, Math.min(MAX_CALL_TIMEOUT_SECONDS, Math.round(value)));
}

async function inferActiveCounter(conn, staffId, queueId) {
  if (!staffId) return null;
  const [rows] = await conn.query(
    `SELECT c.id
     FROM staff_assignments sa
     JOIN counters c ON c.id = sa.counter_id
     JOIN queues q ON q.id = ?
     WHERE sa.staff_id = ?
       AND sa.assignment_date = CURDATE()
       AND c.branch_id = q.branch_id
       AND c.service_id = q.service_id
       AND c.is_active = TRUE
     ORDER BY sa.shift_start IS NULL, sa.shift_start DESC, c.counter_number
     LIMIT 1`,
    [queueId, staffId]
  );
  return rows[0]?.id || null;
}

/* Lock-screen copy is deliberately vague. Lyne serves government agencies,
   clinics and immigration desks, so the SERVICE NAME alone — "HIV Clinic",
   "Unemployment Benefits", "Passport Renewal" — is the leak the moment it lands
   on a lock screen somebody else can read. The push used to carry the full
   detailed message, which for a call read "A-014 is being called for
   {service}."

   The detail still exists; it goes to the in-app notification row, which sits
   behind authentication. The push only says something changed. */
const PUSH_TITLES = {
  called: 'Your queue update',
  no_show: 'Your queue update',
  transferred: 'Your queue update',
};

const NEUTRAL_PUSH_BODIES = {
  called: 'It is your turn. Open Lyne for the details.',
  no_show: 'Your place in line has changed. Open Lyne for the details.',
  queue_update: 'Your queue status has changed. Open Lyne for the details.',
  transferred: 'You have been moved to another line. Open Lyne for your new ticket.',
};

/**
 * Records an in-app notification row inside the caller's transaction and
 * returns the matching push payload. The caller must deliver the push with
 * sendPushToUser AFTER the transaction commits, so a rollback never
 * produces a phantom notification on the customer's phone.
 */
async function notifyTicketUser(conn, ticket, notificationType, message) {
  if (!ticket?.user_id) return null;
  await conn.query(
    `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message)
     VALUES (?, ?, ?, ?, 'push', ?)`,
    [uuidv4(), ticket.user_id, ticket.id, notificationType, message]
  );
  return {
    userId: ticket.user_id,
    title: PUSH_TITLES[notificationType] || 'Your queue update',
    // Never `message` — that is the detailed in-app text inserted just above.
    body: NEUTRAL_PUSH_BODIES[notificationType] || NEUTRAL_PUSH_BODIES.queue_update,
    data: { ticketId: ticket.id, type: notificationType },
  };
}

// POST /api/tickets — Join a queue
router.post('/', requireAuth, queueJoinLimiter, async (req, res) => {
  const parsed = joinQueueSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: validationMessage(parsed.error) });
  }

  const conn = await pool.getConnection();
  try {
    await beginSlotTransaction(conn);
    const { queue_id, form_data, readiness_acknowledged, triage_answers, visit_reason } = parsed.data;

    const [queues] = await conn.query(
      'SELECT * FROM queues WHERE id = ? AND is_active = TRUE FOR UPDATE',
      [queue_id]
    );
    if (!queues.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Queue not found or is closed.' });
    }
    const queue = queues[0];

    // Walk-ins first — this route is the customer app (channel 'app'), so remote
    // joining opens a few minutes after the branch does. See utils/joinWindow.js.
    const [branchRows] = await conn.query(
      'SELECT name, opening_time, closing_time, open_days FROM branches WHERE id = ?',
      [queue.branch_id]
    );
    const closure = await activeClosure(conn, queue.branch_id);
    const closedMessage = closure ? closureMessage(closure) : branchClosedMessage(branchRows[0]);
    if (closedMessage) {
      await conn.rollback();
      return res.status(409).json({ error: closedMessage });
    }
    const remoteOpensAt = remoteJoinBlockedUntil(branchRows[0]);
    if (remoteOpensAt) {
      await conn.rollback();
      return res.status(409).json({
        error: `Remote joining opens at ${remoteOpensAt.toTimeString().slice(0, 5)}. `
          + `The first ${REMOTE_JOIN_BUFFER} minutes are reserved for customers already at the branch.`,
      });
    }

    // One live ticket per customer — a person cannot hold places in several
    // lines at once, and the apps are built around a single active ticket.
    if (req.dbUser?.id) {
      const [activeRows] = await conn.query(
        `SELECT t.ticket_number, s.name AS service_name
         FROM queue_tickets t
         JOIN queues q ON q.id = t.queue_id
         LEFT JOIN services s ON s.id = q.service_id
         WHERE t.user_id = ? AND t.status IN ('waiting', 'called', 'in_service')
         LIMIT 1`,
        [req.dbUser.id]
      );
      if (activeRows.length) {
        await conn.rollback();
        return res.status(409).json({
          error: `You are already in line (${activeRows[0].ticket_number} · ${activeRows[0].service_name || 'current queue'}). Leave or finish that queue before joining another.`,
        });
      }
    }

    // Count WAITING only — in_service are being served and should not block capacity
    const [countRows] = await conn.query(
      "SELECT COUNT(*) AS cnt FROM queue_tickets WHERE queue_id = ? AND status = 'waiting'",
      [queue_id]
    );
    if (countRows[0].cnt >= queue.max_capacity) {
      await conn.rollback();
      return res.status(409).json({ error: 'Queue is at full capacity.' });
    }

    const [svcRows] = await conn.query(
      `SELECT ticket_prefix, base_avg_time_minutes,
              (SELECT COUNT(*) FROM service_readiness sr
                WHERE sr.service_id = services.id AND sr.is_active = TRUE) AS readiness_count
       FROM services WHERE id = ?`,
      [queue.service_id]
    );
    const prefix  = svcRows[0]?.ticket_prefix || 'Q';
    const avgTime = svcRows[0]?.base_avg_time_minutes || 15;
    const hasReadinessChecklist = Number(svcRows[0]?.readiness_count || 0) > 0;
    if (hasReadinessChecklist && readiness_acknowledged !== true) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Review and confirm the service checklist before joining this queue.',
      });
    }
    const triage = evaluateTriage(await triageQuestionsFor(conn, queue.service_id), triage_answers);
    if (!triage.ok) {
      await conn.rollback();
      return res.status(400).json({ error: triage.error });
    }
    const { position, ticketNumber, estimatedWait, verificationCode } = await issueTicketSlot(conn, {
      queueId: queue_id,
      branchId: queue.branch_id,
      serviceId: queue.service_id,
      prefix,
      avgTimeMinutes: avgTime,
      waitingAhead: countRows[0].cnt,
    });

    let intakeFormId = null;
    if (form_data) {
      intakeFormId = uuidv4();
      await conn.query(
        'INSERT INTO intake_forms (id, service_id, user_id, form_data) VALUES (?, ?, ?, ?)',
        [intakeFormId, queue.service_id, req.dbUser?.id || null, JSON.stringify(form_data)]
      );
    }

    const ticketId = uuidv4();
    await conn.query(
      // channel is explicit ('app' is also the column default): this route is the
      // customer app, and the walk-in buffer above depends on that distinction.
      `INSERT INTO queue_tickets
         (id, queue_id, user_id, intake_form_id, ticket_number, verification_code, position, status,
          estimated_wait_minutes, channel, readiness_shown_at, triage_answers, triage_flag, visit_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, 'app', ?, ?, ?, ?)`,
      [
        ticketId, queue_id, req.dbUser?.id || null, intakeFormId, ticketNumber,
        verificationCode, position, estimatedWait, hasReadinessChecklist ? new Date() : null,
        triage.answers ? JSON.stringify(triage.answers) : null, triage.flag, visit_reason || null,
      ]
    );

    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status)
       VALUES (?, ?, NULL, 'waiting')`,
      [uuidv4(), ticketId]
    );

    await conn.commit();
    caseAlerts.visitStarted(ticketId);
    const [ticket] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticketId]);
    broadcast(queue_id, ticket[0]);
    res.status(201).json(ticket[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to join queue.' });
  } finally {
    conn.release();
  }
});

// POST /api/tickets/walk-in — a kiosk clerk adds a walk-in customer
//
// This is the counterpart to POST / (the customer app). It exists so a branch
// can put someone WITHOUT the app into the same line, on their behalf. Key
// differences from the app join:
//   • Actor is a kiosk_clerk, and the branch is theirs — not caller-supplied.
//   • The ticket is a guest (user_id NULL, name/phone carried on the row).
//   • channel = 'kiosk', so the walk-in-vs-online analytics can tell them apart.
//   • The remote-join buffer does NOT apply — walk-ins are physically present;
//     that buffer exists to protect them, so applying it here would be backwards.
router.post('/walk-in', requireAuth, requireStaffRole('kiosk_clerk'), async (req, res) => {
  const parsed = walkInSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: validationMessage(parsed.error) });
  }
  const branchId = req.dbStaff?.branch_id;
  if (!branchId) {
    return res.status(403).json({ error: 'This kiosk account is not assigned to a branch.' });
  }
  const { service_id, guest_name, guest_phone, guest_dob, visit_reason, triage_answers, sms_consent } = parsed.data;

  const conn = await pool.getConnection();
  try {
    await beginSlotTransaction(conn);

    // The service must be one this branch actually offers (has an active counter
    // for) — this both validates the pick and enforces tenant isolation, since
    // counters are branch-scoped and the branch is the clerk's own.
    const [svcRows] = await conn.query(
      `SELECT s.id, s.ticket_prefix, s.base_avg_time_minutes
       FROM services s
       WHERE s.id = ?
         AND EXISTS (
           SELECT 1 FROM counters c
           WHERE c.service_id = s.id AND c.branch_id = ? AND c.is_active = TRUE
         )
       LIMIT 1`,
      [service_id, branchId]
    );
    if (!svcRows.length) {
      await conn.rollback();
      return res.status(400).json({ error: 'That service is not offered at this branch.' });
    }
    const prefix  = svcRows[0].ticket_prefix || 'Q';
    const avgTime = svcRows[0].base_avg_time_minutes || 15;

    // Ensure today's queue exists for this branch+service, then lock it. Mirrors
    // the queue-ensure in queues.js so a walk-in can open the day's first line.
    // CURDATE(), not the UTC date from toISOString(), which in Jamaica is
    // tomorrow from 7 p.m. and put evening walk-ins in a line nobody calls.
    await conn.query(
      `INSERT INTO queues (id, branch_id, service_id, queue_date, max_capacity)
       VALUES (?, ?, ?, CURDATE(), 50)
       ON DUPLICATE KEY UPDATE is_active = TRUE`,
      [uuidv4(), branchId, service_id]
    );
    const [queues] = await conn.query(
      'SELECT * FROM queues WHERE branch_id = ? AND service_id = ? AND queue_date = CURDATE() FOR UPDATE',
      [branchId, service_id]
    );
    const queue = queues[0];

    const closure = await activeClosure(conn, branchId);
    if (closure) {
      await conn.rollback();
      return res.status(409).json({ error: closureMessage(closure) });
    }

    const [countRows] = await conn.query(
      "SELECT COUNT(*) AS cnt FROM queue_tickets WHERE queue_id = ? AND status = 'waiting'",
      [queue.id]
    );
    if (countRows[0].cnt >= queue.max_capacity) {
      await conn.rollback();
      return res.status(409).json({ error: 'Queue is at full capacity.' });
    }

    // Identical arithmetic to the app join — same daily reset, same counter-aware
    // ETA — so a walk-in's estimate agrees with what the app would show for the
    // same spot in line.
    const triage = evaluateTriage(await triageQuestionsFor(conn, service_id), triage_answers);
    if (!triage.ok) {
      await conn.rollback();
      return res.status(400).json({ error: triage.error });
    }
    const { position, ticketNumber, estimatedWait, verificationCode } = await issueTicketSlot(conn, {
      queueId: queue.id,
      branchId,
      serviceId: service_id,
      prefix,
      avgTimeMinutes: avgTime,
      waitingAhead: countRows[0].cnt,
    });

    const ticketId = uuidv4();
    await conn.query(
      `INSERT INTO queue_tickets
         (id, queue_id, user_id, guest_name, guest_name_hash, guest_phone, guest_dob, ticket_number, verification_code, position, status,
          estimated_wait_minutes, channel, visit_reason, triage_answers, triage_flag, notify_consent_at, sms_stop_code)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, 'kiosk', ?, ?, ?, ?, ?)`,
      [ticketId, queue.id, seal(guest_name), fingerprint(guest_name), seal(guest_phone || null), seal(guest_dob || null), ticketNumber, verificationCode, position,
        estimatedWait, visit_reason || null, triage.answers ? JSON.stringify(triage.answers) : null, triage.flag,
        sms_consent && guest_phone ? new Date() : null, sms_consent && guest_phone ? stopCode() : null]
    );
    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status)
       VALUES (?, ?, NULL, 'waiting')`,
      [uuidv4(), ticketId]
    );

    await conn.commit();
    const [ticket] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticketId]);
    broadcast(queue.id, ticket[0]);
    /* 1 is next, as in every ticket read. `position` is the day's running number, not people ahead. */
    res.status(201).json({ ...ticket[0], waiting_position: Number(countRows[0].cnt) + 1 });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to add walk-in.' });
  } finally {
    conn.release();
  }
});

// GET /api/tickets/queue/:queue_id — All tickets for a queue (staff)
// MUST be declared before /:id
router.get('/queue/:queue_id', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireQueueAccess, async (req, res) => {
  try {
    const [tickets] = await pool.query(
      `SELECT t.id, t.queue_id, t.user_id, t.ticket_number, t.position, t.status,
              t.estimated_wait_minutes, t.joined_at, t.called_at, t.started_serving_at,
              t.completed_at, t.call_timeout_seconds, t.call_expires_at,
              t.served_by_staff_id, t.served_at_counter_id,
              t.readiness_shown_at, t.readiness_outcome, t.readiness_note,
              /* How they got into this line, and whether they have been called
                 before. The desk had neither: every row looked the same whether
                 the person walked up to a kiosk or joined from a bus, and a
                 clerk could not tell a first call from a third. */
              t.channel, t.guest_name,
              /* The honoured appointment slot (migration 042): why this ticket
                 sits ahead of people who arrived before it. */
              t.appointment_at,
              /* Transfers (migration 049): where this person came from, the
                 handover note for this desk, and when they first arrived. */
              t.transferred_from_ticket_id, t.transfer_note, t.journey_started_at,
              ft.ticket_number AS transferred_from_number, fs.name AS transferred_from_service,
              (SELECT COUNT(*) FROM queue_events e
                WHERE e.ticket_id = t.id AND e.new_status = 'called') AS call_count,
              (SELECT COUNT(*) FROM service_readiness sr
                WHERE sr.service_id = q.service_id AND sr.is_active = TRUE) AS readiness_item_count,
              u.full_name AS user_name, u.phone AS user_phone,
              c.label AS counter_label, c.counter_number,
              /* Healthcare. The triage tag and answers, any flag staff have
                 put on the patient, and how often they have been in lately —
                 the things the person watching the line needs to decide who
                 to bring forward. Visit counts are ended visits only. */
              t.triage_flag, t.triage_answers, t.visit_reason,
              COALESCE(t.guest_dob, u.date_of_birth) AS guest_dob,
              (SELECT GROUP_CONCAT(DISTINCT pf.flag ORDER BY pf.flag)
                 FROM patient_flags pf
                 JOIN branches pb ON pb.business_id = pf.business_id
                WHERE pf.user_id = t.user_id AND pb.id = q.branch_id AND pf.cleared_at IS NULL) AS patient_flags,
              (SELECT pf.note FROM patient_flags pf
                 JOIN branches pb ON pb.business_id = pf.business_id
                WHERE pf.user_id = t.user_id AND pb.id = q.branch_id AND pf.cleared_at IS NULL
                ORDER BY pf.created_at DESC LIMIT 1) AS patient_flag_note,
              (SELECT COUNT(*) FROM queue_tickets v
                 JOIN queues vq ON vq.id = v.queue_id
                 JOIN branches vb ON vb.id = vq.branch_id
                 JOIN branches qb ON qb.id = q.branch_id
                WHERE t.user_id IS NOT NULL AND v.user_id = t.user_id AND v.id <> t.id
                  AND vb.business_id = qb.business_id
                  AND v.status IN ('served','left','cancelled','no_show')
                  AND v.joined_at >= NOW() - INTERVAL 7 DAY) AS visits_7d,
              (SELECT COUNT(*) FROM queue_tickets v
                 JOIN queues vq ON vq.id = v.queue_id
                 JOIN branches vb ON vb.id = vq.branch_id
                 JOIN branches qb ON qb.id = q.branch_id
                WHERE t.user_id IS NOT NULL AND v.user_id = t.user_id AND v.id <> t.id
                  AND vb.business_id = qb.business_id
                  AND (v.status IN ('left','cancelled','no_show') OR (v.status = 'served' AND v.closed_reason IS NOT NULL AND v.closed_reason <> 'transferred'))
                  AND v.joined_at >= NOW() - INTERVAL 30 DAY) AS unresolved_30d
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       LEFT JOIN users u ON t.user_id = u.id
       LEFT JOIN counters c ON c.id = t.served_at_counter_id
       LEFT JOIN queue_tickets ft ON ft.id = t.transferred_from_ticket_id
       LEFT JOIN queues fq ON fq.id = ft.queue_id
       LEFT JOIN services fs ON fs.id = fq.service_id
       WHERE t.queue_id = ?
       ORDER BY t.position`,
      [req.params.queue_id]
    );
    res.json(tickets.map((t) => ({
      ...t,
      triage_answers: typeof t.triage_answers === 'string' ? JSON.parse(t.triage_answers) : t.triage_answers,
      patient_flags: t.patient_flags ? String(t.patient_flags).split(',') : [],
      frequent_visitor: Number(t.visits_7d) >= FREQUENT_VISITS_7D,
      repeat_unresolved: Number(t.unresolved_30d) >= REPEAT_UNRESOLVED_30D,
    })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch tickets.' });
  }
});

// GET /api/tickets/history?period=today|this_week|last_week|month&month=YYYY-MM
// Staff see their own served/no-show tickets; managers/executives see their scoped branch/business.
router.get('/history', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), async (req, res) => {
  try {
    const period = ['today', 'this_week', 'last_week', 'month'].includes(req.query.period)
      ? req.query.period
      : 'today';
    const dateFilter = periodCondition(period, req.query.month);
    const conditions = [
      "t.status IN ('served', 'no_show')",
      dateFilter.sql,
      'b.business_id = ?',
    ];
    const params = [...dateFilter.params, req.dbStaff.business_id];

    if (req.dbStaff.role_name === 'line_staff') {
      conditions.push('t.served_by_staff_id = ?');
      params.push(req.dbStaff.id);
    } else if (req.dbStaff.role_name === 'manager' && req.dbStaff.branch_id) {
      conditions.push('q.branch_id = ?');
      params.push(req.dbStaff.branch_id);
    } else if (req.query.branch_id) {
      conditions.push('q.branch_id = ?');
      params.push(req.query.branch_id);
    }

    if (req.query.service_id) {
      conditions.push('q.service_id = ?');
      params.push(req.query.service_id);
    }

    const [rows] = await pool.query(
      `SELECT t.id, t.ticket_number, t.status, t.position, t.joined_at, t.called_at,
              /* Without closed_reason the desk's own history could not tell a
                 finished visit from one the clerk ended unfinished — it showed
                 "Served" for both, including for visits that same clerk had
                 just marked incomplete a minute earlier. */
              t.closed_reason, t.readiness_outcome,
              t.started_serving_at, t.completed_at, t.call_timeout_seconds, t.call_expires_at,
              u.full_name AS user_name,
              q.id AS queue_id, q.queue_date,
              b.id AS branch_id, b.name AS branch_name,
              s.id AS service_id, s.name AS service_name,
              st.id AS staff_id, st.full_name AS staff_name, st.staff_code,
              c.label AS counter_label, c.counter_number,
              ROUND(TIMESTAMPDIFF(SECOND, t.joined_at, COALESCE(t.started_serving_at, t.called_at, t.completed_at)) / 60, 1) AS wait_minutes,
              ROUND(TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at) / 60, 1) AS service_minutes
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
       JOIN services s ON s.id = q.service_id
       LEFT JOIN users u ON u.id = t.user_id
       LEFT JOIN staff st ON st.id = t.served_by_staff_id
       LEFT JOIN counters c ON c.id = t.served_at_counter_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(t.completed_at, t.called_at, t.joined_at) DESC
       LIMIT 300`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch ticket history.' });
  }
});

// GET /api/tickets/active — recover the authenticated user's current ticket
router.get('/active', requireAuth, async (req, res) => {
  try {
    if (!req.dbUser?.id) return res.status(403).json({ error: 'User account required.' });

    const [rows] = await pool.query(
      `SELECT t.*,
              q.branch_id, q.service_id, q.queue_date,
              b.name AS branch_name,
              (SELECT biz.name FROM businesses biz WHERE biz.id = b.business_id) AS business_name,
              s.name AS service_name,
              (SELECT ft.ticket_number FROM queue_tickets ft WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_number,
              (SELECT fs.name FROM queue_tickets ft JOIN queues fq ON fq.id = ft.queue_id JOIN services fs ON fs.id = fq.service_id
                WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_service,
              (SELECT COUNT(*) + 1
               FROM queue_tickets t2
               WHERE t2.queue_id = t.queue_id
                 AND t2.status = 'waiting'
                 AND t2.position < t.position) AS waiting_position,
              (SELECT COUNT(*)
               FROM queue_tickets t3
               WHERE t3.queue_id = t.queue_id
                 AND t3.status = 'waiting') AS total_waiting,
              (SELECT COUNT(*) FROM counters c
                WHERE c.branch_id = q.branch_id AND c.service_id = q.service_id AND c.is_active = TRUE) AS active_counters,
              COALESCE((
                SELECT AVG(TIMESTAMPDIFF(MINUTE, COALESCE(t4.started_serving_at, t4.called_at, t4.joined_at), t4.completed_at))
                FROM queue_tickets t4
                WHERE t4.queue_id = t.queue_id AND t4.status = 'served' AND t4.completed_at IS NOT NULL
              ), s.base_avg_time_minutes) AS service_minutes
       FROM queue_tickets t
       JOIN queues   q ON t.queue_id   = q.id
       JOIN branches b ON q.branch_id  = b.id
       JOIN services s ON q.service_id = s.id
       WHERE t.user_id = ? AND t.status IN ('waiting', 'called', 'in_service')
       ORDER BY t.joined_at DESC
       LIMIT 1`,
      [req.dbUser.id]
    );

    if (!rows.length) return res.json(null);

    const ticket = rows[0];
    const isNext = ticket.status === 'waiting' && ticket.waiting_position === 1;
    /* verification_code stays: this is the caller's own ticket and the code is
       the thing they hold up at the counter. The guest token does not — see
       GET /:id. */
    delete ticket.guest_access_token;
    delete ticket.transfer_note; // for the next desk, never the patient
    res.json({
      ...ticket,
      estimated_wait_minutes: liveTicketWait(ticket),
      is_next: isNext,
      status_message: isNext ? "You're next!" : null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to recover active ticket.' });
  }
});

// GET /api/tickets/:id/position — Customer position among WAITING only
// MUST be declared before /:id
router.get('/:id/position', requireAuth, requireTicketAccess, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT t.id, t.status, t.queue_id,
              (SELECT COUNT(*) + 1
               FROM queue_tickets t2
               WHERE t2.queue_id = t.queue_id
                 AND t2.status = 'waiting'
                 AND t2.position < t.position) AS waiting_position,
              (SELECT COUNT(*)
               FROM queue_tickets t3
               WHERE t3.queue_id = t.queue_id
                 AND t3.status = 'waiting') AS total_waiting
       FROM queue_tickets t
       WHERE t.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ticket not found.' });

    const row = rows[0];
    const isNext = row.status === 'waiting' && row.waiting_position === 1;

    res.json({
      ticket_id:        row.id,
      status:           row.status,
      waiting_position: row.status === 'waiting' ? row.waiting_position : null,
      total_waiting:    row.total_waiting,
      is_next:          isNext,
      status_message:   isNext ? "You're next!" : null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch position.' });
  }
});

// GET /api/tickets/guest/:token — a guest re-opens their own ticket
//
// MUST be declared before /:id.
//
// Migration 023 added guest_access_token so somebody who joined from a browser
// could come back to their own ticket without an account — and then nothing
// ever read it. The session portal made that gap load-bearing: a motorist checks
// in from the portal, is handed a token, and until now had nowhere to spend it.
// Their only other option was GET /:id, which requires a Supabase session they
// were deliberately never asked to create.
//
// The token IS the authorisation. It is 43 random characters, unique-indexed,
// issued server-side and returned exactly once, so possession proves ownership
// of this one ticket and grants nothing else. Note what is NOT selected:
// verification_code stays server-side, because a token that leaked would
// otherwise let somebody answer for a person at the counter.
router.get('/guest/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '');
    // Cheap shape check before touching the database — this endpoint is
    // unauthenticated, so it should not turn every stray request into a query.
    if (token.length < 32 || token.length > 64) {
      return res.status(404).json({ error: 'Ticket not found.' });
    }

    const [rows] = await pool.query(
      `SELECT t.id, t.queue_id, t.ticket_number, t.status, t.position,
              t.joined_at, t.called_at, t.guest_name,
              q.branch_id, q.service_id,
              b.name AS branch_name, b.address AS branch_address,
              biz.name AS business_name,
              s.name AS service_name,
              (SELECT ft.ticket_number FROM queue_tickets ft WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_number,
              (SELECT fs.name FROM queue_tickets ft JOIN queues fq ON fq.id = ft.queue_id JOIN services fs ON fs.id = fq.service_id
                WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_service,
              (SELECT COUNT(*) + 1
                 FROM queue_tickets t2
                WHERE t2.queue_id = t.queue_id AND t2.status = 'waiting'
                  AND t2.position < t.position) AS waiting_position,
              (SELECT COUNT(*) FROM queue_tickets t3
                WHERE t3.queue_id = t.queue_id AND t3.status = 'waiting') AS total_waiting,
              (SELECT COUNT(*) FROM counters c
                WHERE c.branch_id = q.branch_id AND c.service_id = q.service_id AND c.is_active = TRUE) AS active_counters,
              COALESCE((
                SELECT AVG(TIMESTAMPDIFF(MINUTE, COALESCE(t4.started_serving_at, t4.called_at, t4.joined_at), t4.completed_at))
                  FROM queue_tickets t4
                 WHERE t4.queue_id = t.queue_id AND t4.status = 'served' AND t4.completed_at IS NOT NULL
              ), s.base_avg_time_minutes) AS service_minutes
         FROM queue_tickets t
         JOIN queues     q   ON t.queue_id    = q.id
         JOIN branches   b   ON q.branch_id   = b.id
         JOIN businesses biz ON b.business_id = biz.id
         JOIN services   s   ON q.service_id  = s.id
        WHERE t.guest_access_token = ?
        LIMIT 1`,
      [token]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ticket not found.' });

    const ticket = rows[0];
    const isNext = ticket.status === 'waiting' && ticket.waiting_position === 1;
    res.json({
      ...ticket,
      estimated_wait_minutes: liveTicketWait(ticket),
      is_next: isNext,
      status_message: isNext ? "You're next!" : null,
    });
  } catch (err) {
    console.error('tickets/guest:', err);
    res.status(500).json({ error: 'Failed to fetch ticket.' });
  }
});

// GET /api/tickets/:id — Get ticket status
router.get('/:id', requireAuth, requireTicketAccess, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT t.*,
              q.branch_id, q.service_id, q.queue_date,
              b.business_id,
              b.name AS branch_name,
              biz.name AS business_name,
              s.name AS service_name,
              (SELECT ft.ticket_number FROM queue_tickets ft WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_number,
              (SELECT fs.name FROM queue_tickets ft JOIN queues fq ON fq.id = ft.queue_id JOIN services fs ON fs.id = fq.service_id
                WHERE ft.id = t.transferred_from_ticket_id) AS transferred_from_service,
              (SELECT COUNT(*) + 1
               FROM queue_tickets t2
               WHERE t2.queue_id = t.queue_id
                 AND t2.status = 'waiting'
                 AND t2.position < t.position) AS waiting_position,
              (SELECT COUNT(*)
               FROM queue_tickets t3
               WHERE t3.queue_id = t.queue_id
                 AND t3.status = 'waiting') AS total_waiting,
              (SELECT COUNT(*) FROM counters c
                WHERE c.branch_id = q.branch_id AND c.service_id = q.service_id AND c.is_active = TRUE) AS active_counters,
              COALESCE((
                SELECT AVG(TIMESTAMPDIFF(MINUTE, COALESCE(t4.started_serving_at, t4.called_at, t4.joined_at), t4.completed_at))
                FROM queue_tickets t4
                WHERE t4.queue_id = t.queue_id AND t4.status = 'served' AND t4.completed_at IS NOT NULL
              ), s.base_avg_time_minutes) AS service_minutes
       FROM queue_tickets t
       JOIN queues     q   ON t.queue_id   = q.id
       JOIN branches   b   ON q.branch_id  = b.id
       JOIN businesses biz ON b.business_id = biz.id
       JOIN services   s   ON q.service_id = s.id
       WHERE t.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ticket not found.' });

    const ticket = rows[0];
    const isNext = ticket.status === 'waiting' && ticket.waiting_position === 1;

    if (req.dbStaff) {
      /* The clerk must be TOLD the code by the person in front of them — that
         is the whole check. Showing it on their screen would let them serve
         anybody. The customer keeps theirs; it is what they read out. */
      delete ticket.verification_code;
    }

    /* Nobody reads this from a fetch. It is a bearer credential for
       GET /tickets/guest/:token, handed to a guest once when they check in, and
       anyone holding it can open that ticket without signing in — including a
       clerk who was only supposed to see the line. */
    delete ticket.guest_access_token;
    // The handover note is for the next desk, never the patient.
    if (!req.dbStaff) delete ticket.transfer_note;

    const court = await courtDetails(ticket, { owner: !req.dbStaff && ticket.user_id === req.dbUser?.id });

    res.json({
      ...ticket,
      estimated_wait_minutes: liveTicketWait(ticket),
      is_next:       isNext,
      status_message: isNext ? "You're next!" : null,
      court,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch ticket.' });
  }
});

/**
 * PUT /api/tickets/:id/leave-reason — why somebody walked.
 *
 * Separate from /leave on purpose. Leaving a queue is the moment a person is
 * least patient with this app, and putting a form in front of the exit both
 * delays them and biases the answer toward whatever is quickest to tap. So they
 * leave first and are asked afterwards, with a skip.
 *
 * Which means this has to accept a ticket that is ALREADY closed — the ordinary
 * status guards do not apply, and the ones that matter here are different:
 *
 *   • Only a ticket that actually left. A reason on a served ticket is a
 *     different question with the same column name.
 *   • Only once. The first answer stands; a second call cannot overwrite it,
 *     so a retry or a double-tap cannot rewrite history.
 *   • Only for a day. After that the person is guessing, and a stale answer
 *     attributed to a specific visit is worse than no answer.
 *
 * requireTicketAccess still gates it, so this is the ticket holder's own answer
 * about their own visit.
 */
/**
 * Why a visit ended at the desk without being finished.
 *
 * Stored in closed_reason on a ticket whose status is 'served' — the visit
 * genuinely happened and took desk time, it just did not achieve what the
 * person came for. Status is deliberately NOT changed: every completion-rate
 * query in the product, and the ML training set behind them, counts 'served',
 * and moving these rows out of it is an analytics change with its own migration
 * that Debra has scheduled AFTER the demos.
 *
 * So the marker starts accumulating now and the counting changes later. When it
 * does, the rule is already expressible without a new column: a served ticket
 * carrying a closed_reason is one that did not complete. Service TIME still
 * counts either way — the desk was occupied, and excluding it would skew every
 * ETA in the product.
 */
const INCOMPLETE_REASONS = new Set([
  'day_ended', 'wrong_documents', 'wrong_service', 'referred_elsewhere',
  'customer_left', 'system_issue',
  /* Healthcare. A visit can end without the thing the patient came for, for
     reasons a tax office never has: they need a test or imaging first, the
     appointment had to move, or they left before a clinician saw them.
     Admission and transfer are NOT here: they are normal clinical outcomes of
     a completed visit, and counting them as incomplete would make every
     admitted patient look like a failure in Cases. */
  'needs_test_first', 'rescheduled', 'left_before_seen',
]);

/** Frequent-visitor thresholds shown in the line and in Cases. */
const FREQUENT_VISITS_7D = 3;
const REPEAT_UNRESOLVED_30D = 2;

const LEAVE_REASONS = new Set([
  'wait_too_long', 'no_longer_needed', 'wrong_line', 'came_back_later', 'served_elsewhere', 'other',
]);

router.put('/:id/leave-reason', requireAuth, requireTicketAccess, async (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (!LEAVE_REASONS.has(reason)) {
    return res.status(400).json({ error: 'Unknown reason.' });
  }
  try {
    const [rows] = await pool.query(
      'SELECT id, status, closed_reason, completed_at, joined_at FROM queue_tickets WHERE id = ? LIMIT 1',
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ticket not found.' });
    const ticket = rows[0];

    if (ticket.status !== 'left') {
      return res.status(400).json({ error: 'Only a ticket that left the queue can carry a leaving reason.' });
    }
    if (ticket.closed_reason) {
      // Not an error: the answer is already recorded and the client can stop.
      return res.json({ recorded: false, reason: ticket.closed_reason });
    }

    const [ok] = await pool.query(
      `UPDATE queue_tickets
          SET closed_reason = ?
        WHERE id = ? AND status = 'left' AND closed_reason IS NULL
          AND joined_at > NOW() - INTERVAL 1 DAY`,
      [reason, ticket.id]
    );
    if (!ok.affectedRows) {
      return res.status(409).json({ error: 'This visit is too old to add a reason to.' });
    }

    await pool.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, notes)
       VALUES (?, ?, 'left', 'left', ?)`,
      [uuidv4(), ticket.id, `Left because: ${reason}`]
    );

    res.json({ recorded: true, reason });
  } catch (err) {
    console.error('leave-reason error:', err);
    res.status(500).json({ error: 'Could not record that reason.' });
  }
});

// PUT /api/tickets/:id/status — Update ticket status
// Transitions: waiting->in_service, in_service->served, *->left, *->cancelled
/**
 * POST /api/tickets/:id/live-activity — the push token ActivityKit issued for
 * this ticket's Live Activity, so the server can update the lock screen while
 * the app is closed. DELETE removes it when the person ends the activity.
 */
const liveActivitySchema = z.object({ push_token: z.string().regex(/^[0-9a-fA-F]{32,200}$/, 'push_token must be hex.') });

router.post('/:id/live-activity', requireAuth, requireTicketAccess, async (req, res) => {
  if (!req.dbUser) return res.status(403).json({ error: 'User account required.' });
  const parsed = liveActivitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  try {
    const [rows] = await pool.query('SELECT user_id, status FROM queue_tickets WHERE id = ?', [req.params.id]);
    if (!rows.length || rows[0].user_id !== req.dbUser.id) return res.status(404).json({ error: 'Ticket not found.' });
    if (!['waiting', 'called', 'in_service'].includes(rows[0].status)) {
      return res.status(409).json({ error: 'This ticket is no longer live.' });
    }
    await require('../utils/liveUpdates').registerLiveActivityToken({
      ticketId: req.params.id, userId: req.dbUser.id, pushToken: parsed.data.push_token.toLowerCase(),
    });
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not register the Live Activity.' });
  }
});

router.delete('/:id/live-activity', requireAuth, requireTicketAccess, async (req, res) => {
  if (!req.dbUser) return res.status(403).json({ error: 'User account required.' });
  try {
    await pool.query('DELETE FROM live_activity_tokens WHERE ticket_id = ? AND user_id = ?', [req.params.id, req.dbUser.id]);
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not remove the Live Activity.' });
  }
});

router.put('/:id/leave', requireAuth, requireTicketAccess, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tickets] = await conn.query(
      'SELECT * FROM queue_tickets WHERE id = ? FOR UPDATE',
      [req.params.id]
    );
    if (!tickets.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    const ticket = tickets[0];
    if (!['waiting', 'called'].includes(ticket.status)) {
      await conn.rollback();
      return res.status(400).json({ error: 'Only waiting or called tickets can leave the queue.' });
    }
    await conn.query('UPDATE queue_tickets SET status = ? WHERE id = ?', ['left', ticket.id]);
    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, notes)
       VALUES (?, ?, ?, 'left', 'Customer left queue from mobile app')`,
      [uuidv4(), ticket.id, ticket.status]
    );
    await conn.commit();
    caseAlerts.visitEnded(ticket.id);
    const [updated] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    broadcast(ticket.queue_id, updated[0]);
    res.json(updated[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to leave queue.' });
  } finally {
    conn.release();
  }
});

/**
 * The writes every status change shares, from the staff controls and from the
 * customer's own "Mark as incomplete" alike: the analytics and visit-history
 * rows for a terminal status, the status update itself, the audit trail entry,
 * and the re-estimate of everyone still waiting behind.
 *
 * One function so that a visit the customer closes is recorded exactly the way
 * a visit staff close is. Two copies would drift, and the first sign would be a
 * report that disagrees with the line it describes.
 *
 * Runs inside the caller's transaction and does not commit.
 */
async function applyStatusChange(conn, ticket, { newStatus, prevStatus, extraFields, extraParams, staffId, notes, now }) {
  // Record analytics for terminal statuses
  if (['served', 'left', 'cancelled', 'no_show'].includes(newStatus)) {
    const joinedAt  = ticket.joined_at ? new Date(ticket.joined_at) : null;
    const startedAt = ticket.started_serving_at ? new Date(ticket.started_serving_at) : null;
    const calledAt  = ticket.called_at ? new Date(ticket.called_at) : null;
    const waitEndAt = startedAt || calledAt || now;
    const waitMin   = joinedAt && waitEndAt ? (waitEndAt - joinedAt) / 60000 : null;
    const svcMin    = newStatus === 'served' && startedAt ? (now - startedAt) / 60000 : null;

    const [qLen] = await conn.query(
      "SELECT COUNT(*) AS cnt FROM queue_tickets WHERE queue_id = ? AND status = 'waiting'",
      [ticket.queue_id]
    );
    const [staffCnt] = await conn.query(
      'SELECT COUNT(*) AS cnt FROM staff_assignments WHERE counter_id IN (SELECT id FROM counters WHERE branch_id = ?) AND assignment_date = CURDATE()',
      [ticket.branch_id]
    );
    const [activeCounters] = await conn.query(
      `SELECT COUNT(DISTINCT c.id) AS cnt
       FROM counters c
       JOIN staff_assignments sa ON sa.counter_id = c.id AND sa.assignment_date = CURDATE()
       WHERE c.branch_id = ? AND c.service_id = ? AND c.is_active = TRUE`,
      [ticket.branch_id, ticket.service_id]
    );

    await conn.query(
      `INSERT INTO wait_time_records
         (id, ticket_id, business_id, branch_id, service_id, visit_date, day_of_week, hour_of_day, month_of_year,
          wait_time_minutes, service_time_minutes, status, channel, staff_count_at_time, queue_length_at_time, active_counters_at_time)
       SELECT ?, ?, b.business_id, b.id, q.service_id, CURDATE(),
              DAYOFWEEK(NOW())-1, HOUR(NOW()), MONTH(NOW()),
              ?, ?, ?, ?, ?, ?, ?
       FROM queues q JOIN branches b ON q.branch_id = b.id WHERE q.id = ?`,
      [uuidv4(), ticket.id, waitMin, svcMin, newStatus, ticket.channel || 'app', staffCnt[0].cnt, qLen[0].cnt, activeCounters[0].cnt, ticket.queue_id]
    );

    if (ticket.user_id) {
      const [qInfo] = await conn.query(
        `SELECT br.name AS branch_name, biz.name AS business_name, biz.id AS business_id,
                s.name AS service_name, br.id AS branch_id, s.id AS service_id
         FROM queues q
         JOIN branches br ON q.branch_id = br.id
         JOIN businesses biz ON br.business_id = biz.id
         JOIN services s ON q.service_id = s.id
         WHERE q.id = ?`,
        [ticket.queue_id]
      );
      if (qInfo.length) {
        await conn.query(
          `INSERT INTO visit_history
             (id, user_id, ticket_id, business_id, branch_id, service_id,
              business_name, branch_name, service_name, ticket_number, visit_date,
              wait_time_minutes, service_time_minutes, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?, ?, ?)`,
          [uuidv4(), ticket.user_id, ticket.id, qInfo[0].business_id, qInfo[0].branch_id,
           qInfo[0].service_id, qInfo[0].business_name, qInfo[0].branch_name,
           qInfo[0].service_name, ticket.ticket_number,
           Math.round(waitMin || 0), Math.round(svcMin || 0), newStatus]
        );
      }
    }
  }

  await conn.query(
    `UPDATE queue_tickets SET status = ? ${extraFields} WHERE id = ?`,
    [newStatus, ...extraParams, ticket.id]
  );

  await conn.query(
    `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [uuidv4(), ticket.id, prevStatus, newStatus, staffId, notes || null]
  );

  // Recalculate wait times for remaining WAITING tickets after terminal events.
  // Prefer the model-based grid (same source as the join-time ETA) so the
  // number a customer sees doesn't revert to a naive formula on the next
  // queue update; fall back to position × recent-average service time.
  if (['served', 'left', 'cancelled', 'no_show'].includes(newStatus)) {
    const [avgRows] = await conn.query(
      `SELECT AVG(service_time_minutes) AS avg_svc
       FROM wait_time_records w
       JOIN queue_tickets recent_ticket ON recent_ticket.id = w.ticket_id
       WHERE recent_ticket.queue_id = ? AND w.status = 'served'
       ORDER BY w.created_at DESC LIMIT 20`,
      [ticket.queue_id]
    );
    const [qInfo] = await conn.query(
      `SELECT q.branch_id, q.service_id, s.base_avg_time_minutes
       FROM queues q JOIN services s ON q.service_id = s.id
       WHERE q.id = ?`,
      [ticket.queue_id]
    );
    const dynamicAvg = avgRows[0]?.avg_svc || qInfo[0]?.base_avg_time_minutes || 15;

    const [waiting] = await conn.query(
      `SELECT id, position FROM queue_tickets
       WHERE queue_id = ? AND status = 'waiting' ORDER BY position`,
      [ticket.queue_id]
    );
    if (waiting.length) {
      const hour = new Date().getHours();
      const updates = [];
      for (let i = 0; i < waiting.length; i++) {
        const modelWait = await estimateWaitMinutes({
          branchId: qInfo[0]?.branch_id,
          serviceId: qInfo[0]?.service_id,
          position: i + 1,          // rank among remaining waiters
          hour,
        });
        updates.push({ id: waiting[i].id, wait: modelWait ?? Math.round(i * dynamicAvg) });
      }
      const cases = updates.map(() => 'WHEN ? THEN ?').join(' ');
      const params = updates.flatMap((u) => [u.id, u.wait]);
      await conn.query(
        `UPDATE queue_tickets SET estimated_wait_minutes = CASE id ${cases} END
         WHERE id IN (${updates.map(() => '?').join(',')})`,
        [...params, ...updates.map((u) => u.id)]
      );
    }
  }
}

/**
 * PUT /api/tickets/:id/incomplete — the customer closes their own visit as
 * unfinished.
 *
 * For the person who reached the counter and could not complete what they came
 * for. Once a ticket is in_service there is no queue left to leave, so this is
 * the only honest exit the customer has, and it must land in the same place the
 * clerk's "Incomplete" control does: status served, outcome incomplete, the
 * standard "left part-way" reason, and an automatic note saying who closed it,
 * so the manager's incomplete-visit report counts it with everything else.
 */
const CUSTOMER_INCOMPLETE_NOTE = 'Marked incomplete by the customer in the app.';

router.put('/:id/incomplete', requireAuth, requireTicketAccess, async (req, res) => {
  if (!req.dbUser) {
    return res.status(403).json({ error: 'Only the customer can mark their own visit incomplete.' });
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tickets] = await conn.query(
      `SELECT t.*, q.branch_id, q.service_id, b.business_id, b.name AS branch_name, s.name AS service_name
       FROM queue_tickets t
       JOIN queues q ON t.queue_id = q.id
       JOIN branches b ON q.branch_id = b.id
       JOIN services s ON q.service_id = s.id
       WHERE t.id = ? FOR UPDATE OF t`,
      [req.params.id]
    );
    if (!tickets.length || tickets[0].user_id !== req.dbUser.id) {
      await conn.rollback();
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    const ticket = tickets[0];
    if (ticket.status !== 'in_service') {
      await conn.rollback();
      return res.status(400).json({ error: 'Only a visit that is being served can be marked incomplete.' });
    }

    const now = new Date();
    await applyStatusChange(conn, ticket, {
      newStatus: 'served',
      prevStatus: ticket.status,
      extraFields: ', completed_at = ?, readiness_outcome = ?, readiness_note = ?, closed_reason = ?',
      extraParams: [now, 'incomplete', CUSTOMER_INCOMPLETE_NOTE, 'customer_left'],
      staffId: null,
      notes: CUSTOMER_INCOMPLETE_NOTE,
      now,
    });
    await conn.commit();
    caseAlerts.visitEnded(ticket.id);

    const [updated] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    const { verification_code: _code, ...staffSafe } = updated[0];
    broadcast(ticket.queue_id, staffSafe);
    res.json(updated[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to mark the visit incomplete.' });
  } finally {
    conn.release();
  }
});

router.put('/:id/status', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const parsed = updateStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: validationMessage(parsed.error) });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const { new_status, verification_code, notes, readiness_outcome, readiness_note, closed_reason } = parsed.data;

    const [tickets] = await conn.query(
      `SELECT t.*, q.branch_id, q.service_id, b.business_id, b.name AS branch_name, s.name AS service_name,
              (SELECT COUNT(*) FROM service_readiness sr
                WHERE sr.service_id = q.service_id AND sr.is_active = TRUE) AS readiness_item_count
       FROM queue_tickets t
       JOIN queues q ON t.queue_id = q.id
       JOIN branches b ON q.branch_id = b.id
       JOIN services s ON q.service_id = s.id
       WHERE t.id = ? FOR UPDATE OF t`,
      [req.params.id]
    );
    if (!tickets.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    const ticket     = tickets[0];
    const prevStatus = ticket.status;
    const activeCounterId = await inferActiveCounter(conn, req.dbStaff?.id, ticket.queue_id);

    if (new_status === 'called' && !['waiting', 'called'].includes(prevStatus)) {
      await conn.rollback();
      return res.status(400).json({ error: 'Only waiting tickets can be called.' });
    }
    /* Calling a ticket that is already called is Recall: the person is told
       again and the call is logged, and nothing else moves. The call window and
       called_at stay as the first call set them, so a recall never puts off the
       No Show. */
    const recall = new_status === 'called' && prevStatus === 'called';
    if (new_status === 'in_service' && !['called', 'waiting'].includes(prevStatus)) {
      await conn.rollback();
      return res.status(400).json({ error: 'Only called or waiting tickets can be moved to in_service.' });
    }
    if (new_status === 'served' && prevStatus !== 'in_service') {
      await conn.rollback();
      return res.status(400).json({ error: 'Only in_service tickets can be marked served.' });
    }
    if (new_status === 'served' && Number(ticket.readiness_item_count || 0) > 0 && !readiness_outcome) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Record whether the member was ready before completing this visit.',
      });
    }
    if (closed_reason && new_status !== 'served') {
      await conn.rollback();
      return res.status(400).json({ error: 'A reason for an unfinished visit belongs on the completing step.' });
    }
    if (closed_reason && !INCOMPLETE_REASONS.has(closed_reason)) {
      await conn.rollback();
      return res.status(400).json({ error: 'Unknown reason for an unfinished visit.' });
    }
    if (readiness_outcome === 'incomplete' && (!readiness_note || readiness_note.trim().length < 3)) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Add a short note about what was missing or not completed.',
      });
    }
    if (new_status === 'no_show' && !['called', 'waiting'].includes(prevStatus)) {
      await conn.rollback();
      return res.status(400).json({ error: 'Only called or waiting tickets can be marked no_show.' });
    }
    if (new_status === 'in_service' && !verification_code) {
      await conn.rollback();
      return res.status(400).json({ error: 'Ticket verification code is required to start service.' });
    }
    if (new_status === 'in_service' && verification_code.trim().toUpperCase() !== ticket.verification_code
        && !isTestVerificationCode(verification_code)) {
      await conn.rollback();
      return res.status(403).json({ error: 'Invalid ticket verification code.' });
    }
    if (new_status === 'in_service' && isTestVerificationCode(verification_code)
        && verification_code.trim().toUpperCase() !== ticket.verification_code) {
      /* Loud on purpose. A code that skips customer verification is the kind of
         thing that gets switched on for a demo and quietly forgotten, so every
         use leaves a line in the log naming the ticket and the staff member. */
      console.warn(`[verification-bypass] ticket=${ticket.id} staff=${req.dbStaff?.id || 'unknown'} — served without the customer's code`);
    }

    const now = new Date();
    let extraFields = '';
    let extraParams = [];

    if (new_status === 'called' && !recall) {
      const callTimeout = safeCallTimeout(parsed.data.call_timeout_seconds);
      const callExpiresAt = new Date(now.getTime() + callTimeout * 1000);
      extraFields = ', called_at = ?, call_timeout_seconds = ?, call_expires_at = ?, served_by_staff_id = ?, served_at_counter_id = COALESCE(?, served_at_counter_id)';
      extraParams = [now, callTimeout, callExpiresAt, req.dbStaff?.id || null, activeCounterId];
    } else if (new_status === 'in_service') {
      extraFields = ', started_serving_at = ?, served_by_staff_id = ?, served_at_counter_id = COALESCE(?, served_at_counter_id)';
      extraParams = [now, req.dbStaff?.id || null, activeCounterId];
    } else if (new_status === 'served') {
      /* Stamp who closed it, not just when.
       *
       * served_by_staff_id was written on the call and the in_service
       * transitions only. A ticket that arrives already in_service — every
       * seeded one does — and is simply completed therefore had no staff
       * against it at all, so the record could not say who dealt with the
       * person. COALESCE keeps whoever called them if that is already set. */
      extraFields = ', completed_at = ?, served_by_staff_id = COALESCE(served_by_staff_id, ?)';
      extraParams = [now, req.dbStaff?.id || null];
      if (readiness_outcome) {
        extraFields += ', readiness_outcome = ?, readiness_note = ?';
        extraParams.push(readiness_outcome, readiness_outcome === 'incomplete' ? readiness_note.trim() : null);
      }
      /* Null on a normal completion, so "finished" stays the absence of a
         reason rather than a second value to remember to clear. */
      extraFields += ', closed_reason = ?';
      extraParams.push(closed_reason || null);
    } else if (new_status === 'no_show') {
      extraFields = ', completed_at = ?';
      extraParams = [now];
    }

    await applyStatusChange(conn, ticket, {
      newStatus: new_status, prevStatus, extraFields, extraParams,
      staffId: req.dbStaff?.id || null, notes, now,
    });

    let pendingPush = null;
    if (new_status === 'called') {
      const [[desk]] = await conn.query(
        `SELECT c.label FROM queue_tickets t JOIN counters c ON c.id = t.served_at_counter_id WHERE t.id = ?`, [ticket.id]);
      const goTo = desk?.label ? `Please go to ${desk.label}` : 'Please come to the front';
      pendingPush = await notifyTicketUser(
        conn,
        ticket,
        'called',
        recall
          ? `${ticket.ticket_number} is being called again for ${ticket.service_name}. ${goTo} now and show your verification code.`
          : `${ticket.ticket_number} is being called for ${ticket.service_name}. ${goTo} and show your verification code.`
      );
    } else if (new_status === 'no_show') {
      pendingPush = await notifyTicketUser(
        conn,
        ticket,
        'no_show',
        `${ticket.ticket_number} was marked as a no-show because the call window expired, and your place in line was released. You can rejoin the queue from the app, or speak with staff at the branch if you are on site.`
      );
    }

    await conn.commit();
    if (['served', 'left', 'cancelled', 'no_show'].includes(new_status)) caseAlerts.visitEnded(ticket.id);
    if (new_status === 'called' && !recall) {
      textWhenCalled(ticket.id);
      warnNearlyUp(ticket)
        .then((pushes) => pushes.forEach((p) => sendPushToUser(p.userId, p).catch(() => {})))
        .catch((err) => console.error('court nearly-up:', err.message));
    }

    // Deliver the push only after the transaction is durable.
    if (pendingPush) {
      sendPushToUser(pendingPush.userId, pendingPush).catch(() => {});
    }

    const [updated] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    /* SELECT * includes verification_code, and this route is staff-only.
     *
     * That code exists so the CUSTOMER can prove the ticket is theirs — they
     * read it out, the clerk types it, and the server checks it. Returning it
     * in the response to Call handed the clerk the answer to the question they
     * are supposed to be asking, so a service could be started, and a visit
     * recorded as served, with nobody standing at the counter. The list and
     * single-ticket endpoints already withhold it; this one did not, and it
     * also went out over SSE to every subscriber on the queue.
     *
     * The customer still sees their own code: it comes from /tickets/active
     * and their own ticket, both scoped to them. */
    // Renamed on the way out: `verification_code` is already bound in this
    // scope from the request body, which is the code the CLERK typed.
    const { verification_code: _customerCode, ...staffSafe } = updated[0];
    broadcast(ticket.queue_id, staffSafe);
    res.json(staffSafe);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to update ticket status.' });
  } finally {
    conn.release();
  }
});

// PUT /api/tickets/:id/move-to — put a waiting ticket at any place in the line
//
// body: { to: 'top' | 'bottom' | <1-based place among those waiting>, reason? }
//
// Healthcare staff bring a patient forward after reviewing a "possibly urgent"
// tag. Every move is recorded (who, from where, to where, why) in queue_events,
// because "who moved this patient and why" is a question a hospital will ask.
router.put('/:id/move-to', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const { to, reason } = req.body || {};
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[ticket]] = await conn.query(
      "SELECT * FROM queue_tickets WHERE id = ? AND status = 'waiting' FOR UPDATE", [req.params.id]);
    if (!ticket) { await conn.rollback(); return res.status(404).json({ error: 'Waiting ticket not found.' }); }

    const [waiting] = await conn.query(
      "SELECT id, position FROM queue_tickets WHERE queue_id = ? AND status = 'waiting' ORDER BY position ASC FOR UPDATE",
      [ticket.queue_id]);
    const order = waiting.map((w) => w.id).filter((id) => id !== ticket.id);
    const from = waiting.findIndex((w) => w.id === ticket.id) + 1;
    let index;
    if (to === 'top') index = 0;
    else if (to === 'bottom') index = order.length;
    else if (Number.isInteger(to) && to >= 1) index = Math.min(to - 1, order.length);
    else { await conn.rollback(); return res.status(400).json({ error: "to must be 'top', 'bottom' or a place number." }); }
    order.splice(index, 0, ticket.id);

    // Reuse the line's existing position numbers, in order, so nobody outside
    // the waiting set (called, in service) is disturbed.
    const slots = waiting.map((w) => w.position).sort((a, b) => a - b);
    for (let i = 0; i < order.length; i++) {
      await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [slots[i], order[i]]);
    }
    const note = `Moved from place ${from} to place ${index + 1}${reason ? `: ${String(reason).slice(0, 200)}` : ''}`;
    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
       VALUES (?, ?, 'waiting', 'waiting', ?, ?)`,
      [uuidv4(), ticket.id, req.dbStaff?.id || null, note]);
    await conn.commit();

    const [[updated]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    const { verification_code: _code, ...staffSafe } = updated;
    broadcast(ticket.queue_id, staffSafe);
    res.json(updated);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to move the ticket.' });
  } finally {
    conn.release();
  }
});

/* ── Transfers between lines ────────────────────────────────────────────────
 *
 * Someone being served is sent to another line in the same branch — triage to
 * radiology, the assessment desk to the cashier — without rejoining at the back.
 * See migration 049 for the shape. The rules:
 *
 * - Only from in service: the desk has seen them and decided where they go.
 * - Same branch only, and any active line there except the one they are in.
 * - The old ticket closes as served with closed_reason 'transferred' (service
 *   time is real) and points at the new one; the new ticket points back.
 * - The new ticket takes the new line's own number (RAD-004).
 * - Placement is by arrival: journey_started_at — when the person first walked
 *   in — is carried across every hop, and the new ticket goes in front of the
 *   first waiting person who arrived after them. As if they had joined that line
 *   the moment they arrived; never at the back, never ahead of someone earlier.
 * - A person can be transferred any number of times; each hop is one more link.
 * - The handover note is for the next desk only. It is not sent to the patient.
 */
const TRANSFER_NOTE_MAX = 200;

/** Lines in the same branch this ticket can be sent to. */
router.get('/:id/transfer-targets', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  try {
    const [[ticket]] = await pool.query(
      `SELECT t.queue_id, q.branch_id FROM queue_tickets t JOIN queues q ON q.id = t.queue_id WHERE t.id = ?`,
      [req.params.id]);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
    /* Open today's lines first, as the desk does, so a line nobody has opened
       yet today is offered rather than yesterday's. Lazy: queues.js loads
       after this file. */
    const [[biz]] = await pool.query('SELECT business_id FROM branches WHERE id = ?', [ticket.branch_id]);
    if (biz) await require('./queues').ensureQueuesForToday(biz.business_id, ticket.branch_id).catch(() => {});
    const [rows] = await pool.query(
      `SELECT q.id AS queue_id, s.id AS service_id, s.name AS service_name, s.ticket_prefix,
              (SELECT COUNT(*) FROM queue_tickets w WHERE w.queue_id = q.id AND w.status = 'waiting') AS waiting
         FROM queues q
         JOIN services s ON s.id = q.service_id
        WHERE q.branch_id = ? AND q.is_active = TRUE AND q.id <> ?
          AND q.queue_date = (SELECT MAX(q2.queue_date) FROM queues q2
                               WHERE q2.branch_id = q.branch_id AND q2.service_id = q.service_id AND q2.is_active = TRUE)
        ORDER BY s.name`,
      [ticket.branch_id, ticket.queue_id]);
    res.json(rows.map((r) => ({ ...r, waiting: Number(r.waiting) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load the lines.' });
  }
});

/** Where a ticket arriving at `arrival` goes among the line's waiting tickets. */
function arrivalIndex(waiting, arrival) {
  const at = new Date(arrival).getTime();
  const i = waiting.findIndex((w) => new Date(w.arrived_at).getTime() > at);
  return i === -1 ? waiting.length : i;
}

router.post('/:id/transfer', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const targetQueueId = String(req.body?.queue_id || '');
  const note = String(req.body?.note || '').trim().slice(0, TRANSFER_NOTE_MAX) || null;
  if (!targetQueueId) return res.status(400).json({ error: 'Choose the line to send them to.' });

  const conn = await pool.getConnection();
  try {
    await beginSlotTransaction(conn);
    const [[ticket]] = await conn.query(
      `SELECT t.*, q.branch_id, q.service_id, s.name AS service_name
         FROM queue_tickets t
         JOIN queues q ON q.id = t.queue_id
         JOIN services s ON s.id = q.service_id
        WHERE t.id = ? FOR UPDATE OF t`,
      [req.params.id]);
    if (!ticket) { await conn.rollback(); return res.status(404).json({ error: 'Ticket not found.' }); }
    if (ticket.status !== 'in_service') {
      await conn.rollback();
      return res.status(409).json({ error: 'Only someone you are serving can be transferred.' });
    }

    const [[target]] = await conn.query(
      `SELECT q.*, s.name AS service_name, s.ticket_prefix, s.base_avg_time_minutes
         FROM queues q JOIN services s ON s.id = q.service_id
        WHERE q.id = ? AND q.is_active = TRUE FOR UPDATE OF q`,
      [targetQueueId]);
    if (!target || target.branch_id !== ticket.branch_id) {
      await conn.rollback();
      return res.status(404).json({ error: 'That line is not open at this branch.' });
    }
    if (target.id === ticket.queue_id) {
      await conn.rollback();
      return res.status(400).json({ error: 'They are already in this line.' });
    }

    const arrival = ticket.journey_started_at || ticket.joined_at || new Date();
    const [waiting] = await conn.query(
      `SELECT id, position, COALESCE(journey_started_at, joined_at) AS arrived_at
         FROM queue_tickets WHERE queue_id = ? AND status = 'waiting'
        ORDER BY position ASC FOR UPDATE`,
      [target.id]);
    const index = arrivalIndex(waiting, arrival);

    const slot = await issueTicketSlot(conn, {
      queueId: target.id,
      branchId: target.branch_id,
      serviceId: target.service_id,
      prefix: target.ticket_prefix || 'Q',
      avgTimeMinutes: target.base_avg_time_minutes || 15,
      waitingAhead: index,
    });

    /* The guest link and the text-message stop code are unique and belong to
       the person, not the line: they move to the new ticket so a guest's page
       and a STOP reply keep working. Cleared on the old row first. */
    await conn.query(
      'UPDATE queue_tickets SET guest_access_token = NULL, sms_stop_code = NULL WHERE id = ?', [ticket.id]);

    const newId = uuidv4();
    await conn.query(
      `INSERT INTO queue_tickets
         (id, queue_id, user_id, guest_name, guest_name_hash, guest_phone, guest_dob, guest_access_token, notify_consent_at,
          triage_answers, triage_flag, visit_reason, channel, ticket_number, verification_code, position,
          status, estimated_wait_minutes, sms_stop_code,
          transferred_from_ticket_id, transfer_note, journey_started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
      [newId, target.id, ticket.user_id, seal(ticket.guest_name), fingerprint(ticket.guest_name), seal(ticket.guest_phone), seal(ticket.guest_dob),
       ticket.guest_access_token, ticket.notify_consent_at,
       ticket.triage_answers == null ? null
         : (typeof ticket.triage_answers === 'string' ? ticket.triage_answers : JSON.stringify(ticket.triage_answers)),
       ticket.triage_flag || 'none', ticket.visit_reason, ticket.channel || 'app',
       slot.ticketNumber, slot.verificationCode, slot.position, slot.estimatedWait, ticket.sms_stop_code,
       ticket.id, note, arrival]);

    // Seat the new ticket at its arrival place, reusing the line's own numbers.
    const order = waiting.map((w) => w.id);
    order.splice(index, 0, newId);
    const slots = [...waiting.map((w) => w.position), slot.position].sort((a, b) => a - b);
    for (let i = 0; i < order.length; i++) {
      await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [slots[i], order[i]]);
    }
    await conn.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
       VALUES (?, ?, NULL, 'waiting', ?, ?)`,
      [uuidv4(), newId, req.dbStaff?.id || null, `Transferred from ${ticket.service_name} (${ticket.ticket_number})`]);

    // Close the old visit: served, transferred, pointing forward.
    const now = new Date();
    await applyStatusChange(conn, ticket, {
      newStatus: 'served', prevStatus: ticket.status,
      extraFields: ', completed_at = ?, served_by_staff_id = COALESCE(served_by_staff_id, ?), closed_reason = ?, transferred_to_ticket_id = ?',
      extraParams: [now, req.dbStaff?.id || null, 'transferred', newId],
      staffId: req.dbStaff?.id || null,
      notes: `Transferred to ${target.service_name} as ${slot.ticketNumber}`,
      now,
    });

    const pendingPush = await notifyTicketUser(
      conn,
      { ...ticket, id: newId },
      'transferred',
      `You have been moved to ${target.service_name}. Your new ticket is ${slot.ticketNumber} (was ${ticket.ticket_number}), and you keep your place by the time you arrived.`
    );

    await conn.commit();
    caseAlerts.visitEnded(ticket.id);
    caseAlerts.visitStarted(newId);
    if (pendingPush) sendPushToUser(pendingPush.userId, pendingPush).catch(() => {});

    const [[oldRow]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    const [[newRow]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [newId]);
    const strip = ({ verification_code: _c, guest_access_token: _g, ...rest }) => rest;
    broadcast(ticket.queue_id, strip(oldRow));
    broadcast(target.id, strip(newRow));
    res.status(201).json({
      from: strip(oldRow),
      to: { ...strip(newRow), service_name: target.service_name, place: index + 1 },
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to transfer the ticket.' });
  } finally {
    conn.release();
  }
});

// PUT /api/tickets/:id/triage-flag — staff set or clear "possibly urgent"
//
// For a walk-in who answered nothing in the app, or a tag a clinician has
// reviewed and wants to clear. Recorded like a move.
router.put('/:id/triage-flag', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const flag = req.body?.flag;
  if (!['none', 'possibly_urgent'].includes(flag)) {
    return res.status(400).json({ error: "flag must be 'none' or 'possibly_urgent'." });
  }
  try {
    const [r] = await pool.query(
      "UPDATE queue_tickets SET triage_flag = ? WHERE id = ? AND status IN ('waiting','called','in_service')",
      [flag, req.params.id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Live ticket not found.' });
    await pool.query(
      `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
       SELECT ?, id, status, status, ?, ? FROM queue_tickets WHERE id = ?`,
      [uuidv4(), req.dbStaff?.id || null, flag === 'none' ? 'Possibly urgent tag cleared' : 'Tagged possibly urgent by staff', req.params.id]);
    const [[updated]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [req.params.id]);
    const { verification_code: _code, ...staffSafe } = updated;
    broadcast(updated.queue_id, staffSafe);
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update the tag.' });
  }
});

// PUT /api/tickets/:id/move-up — Move waiting ticket up one position
router.put('/:id/move-up', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [tickets] = await conn.query(
      "SELECT * FROM queue_tickets WHERE id = ? AND status = 'waiting' FOR UPDATE",
      [req.params.id]
    );
    if (!tickets.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Waiting ticket not found.' });
    }
    const ticket = tickets[0];

    const [above] = await conn.query(
      "SELECT * FROM queue_tickets WHERE queue_id = ? AND status = 'waiting' AND position < ? ORDER BY position DESC LIMIT 1 FOR UPDATE",
      [ticket.queue_id, ticket.position]
    );
    if (!above.length) {
      await conn.rollback();
      return res.status(400).json({ error: 'Ticket is already at the front of the queue.' });
    }

    await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [above[0].position, ticket.id]);
    await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [ticket.position, above[0].id]);

    await conn.commit();
    const [updated] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    res.json(updated[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to move ticket up.' });
  } finally {
    conn.release();
  }
});

// PUT /api/tickets/:id/move-down — Move waiting ticket down one position
router.put('/:id/move-down', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [tickets] = await conn.query(
      "SELECT * FROM queue_tickets WHERE id = ? AND status = 'waiting' FOR UPDATE",
      [req.params.id]
    );
    if (!tickets.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Waiting ticket not found.' });
    }
    const ticket = tickets[0];

    const [below] = await conn.query(
      "SELECT * FROM queue_tickets WHERE queue_id = ? AND status = 'waiting' AND position > ? ORDER BY position ASC LIMIT 1 FOR UPDATE",
      [ticket.queue_id, ticket.position]
    );
    if (!below.length) {
      await conn.rollback();
      return res.status(400).json({ error: 'Ticket is already at the back of the queue.' });
    }

    await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [below[0].position, ticket.id]);
    await conn.query('UPDATE queue_tickets SET position = ? WHERE id = ?', [ticket.position, below[0].id]);

    await conn.commit();
    const [updated] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    res.json(updated[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to move ticket down.' });
  } finally {
    conn.release();
  }
});

// PUT /api/tickets/:id/skip — Staff skips a waiting ticket
// disposition: 'remove' (cancel) | 'requeue' (place right after current in_service ticket)
router.put('/:id/skip', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), requireTicketAccess, validate(schemas.skipTicket), async (req, res) => {
  const { disposition = 'requeue' } = req.body;
  if (!['remove', 'requeue'].includes(disposition)) {
    return res.status(400).json({ error: "disposition must be 'remove' or 'requeue'." });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [tickets] = await conn.query(
      "SELECT * FROM queue_tickets WHERE id = ? AND status = 'waiting' FOR UPDATE",
      [req.params.id]
    );
    if (!tickets.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Waiting ticket not found.' });
    }
    const ticket = tickets[0];

    if (disposition === 'remove') {
      // Cancel the ticket outright
      await conn.query(
        "UPDATE queue_tickets SET status = 'cancelled' WHERE id = ?",
        [ticket.id]
      );
      await conn.query(
        `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
         VALUES (?, ?, 'waiting', 'cancelled', ?, 'Skipped by staff — removed from queue')`,
        [uuidv4(), ticket.id, req.dbStaff?.id || null]
      );
    } else {
      // requeue: move to position immediately after the highest in_service ticket
      // If no in_service ticket exists, move to position 1
      const [inService] = await conn.query(
        "SELECT MAX(position) AS max_pos FROM queue_tickets WHERE queue_id = ? AND status = 'in_service'",
        [ticket.queue_id]
      );
      const insertAfter = inService[0]?.max_pos ?? 0;
      const newPosition = insertAfter + 1;

      // Shift all waiting tickets at or above the target position down by 1
      await conn.query(
        `UPDATE queue_tickets
         SET position = position + 1
         WHERE queue_id = ? AND status = 'waiting' AND position >= ? AND id != ?`,
        [ticket.queue_id, newPosition, ticket.id]
      );

      await conn.query(
        'UPDATE queue_tickets SET position = ? WHERE id = ?',
        [newPosition, ticket.id]
      );

      await conn.query(
        `INSERT INTO queue_events (id, ticket_id, previous_status, new_status, triggered_by_staff_id, notes)
         VALUES (?, ?, 'waiting', 'waiting', ?, ?)`,
        [uuidv4(), ticket.id, req.dbStaff?.id || null,
          `Skipped by staff — moved to position ${newPosition}`]
      );
    }

    const pendingPush = await notifyTicketUser(
      conn,
      ticket,
      'queue_update',
      disposition === 'remove'
        ? `${ticket.ticket_number} was removed from the line by staff. Please speak with staff or rejoin the queue if you still need service.`
        : `${ticket.ticket_number} was skipped for now but kept near the front of the line. Head to the counter so you don't miss the next call.`
    );

    await conn.commit();
    if (disposition === 'remove') caseAlerts.visitEnded(ticket.id);

    if (pendingPush) {
      sendPushToUser(pendingPush.userId, pendingPush).catch(() => {});
    }

    const [updated] = await conn.query('SELECT * FROM queue_tickets WHERE id = ?', [ticket.id]);
    broadcast(ticket.queue_id, updated[0]);
    res.json(updated[0]);
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Failed to skip ticket.' });
  } finally {
    conn.release();
  }
});

// POST /api/tickets/:id/rating — customer rates a completed visit.
// The only place customer-experience data is captured; feeds CX reporting and
// future satisfaction modelling (see migration 014 / apps/model).
const ratingSchema = z.object({
  rating: z.number().int().min(1).max(5),
  wait_ok: z.boolean().optional(),
  comment: z.string().max(500).optional(),
});

router.post('/:id/rating', requireAuth, async (req, res) => {
  const parsed = ratingSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: validationMessage(parsed.error) });
  }
  const { rating, wait_ok, comment } = parsed.data;
  try {
    const [rows] = await pool.query(
      `SELECT t.id, t.user_id, t.status, q.service_id, b.id AS branch_id, b.business_id
         FROM queue_tickets t
         JOIN queues q   ON q.id = t.queue_id
         JOIN branches b ON b.id = q.branch_id
        WHERE t.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ticket not found.' });
    const ticket = rows[0];
    if (req.dbUser?.id && ticket.user_id && ticket.user_id !== req.dbUser.id) {
      return res.status(403).json({ error: 'You can only rate your own visit.' });
    }
    if (!['served', 'no_show', 'left', 'cancelled'].includes(ticket.status)) {
      return res.status(409).json({ error: 'You can rate a visit once it is complete.' });
    }
    await pool.query(
      `INSERT INTO ticket_ratings
         (id, ticket_id, user_id, business_id, branch_id, service_id, rating, wait_ok, comment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rating = VALUES(rating), wait_ok = VALUES(wait_ok), comment = VALUES(comment)`,
      [uuidv4(), ticket.id, req.dbUser?.id || null, ticket.business_id, ticket.branch_id,
       ticket.service_id, rating, wait_ok ?? null, comment ?? null]
    );
    res.status(201).json({ message: 'Thanks for your feedback.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save rating.' });
  }
});

module.exports = router;
/* For jobs/reviewSimulator.js, which moves the review account's ticket through
   the same status changes and notifications staff would cause. */
module.exports.applyStatusChange = applyStatusChange;
module.exports.notifyTicketUser = notifyTicketUser;
module.exports.broadcast = broadcast;
