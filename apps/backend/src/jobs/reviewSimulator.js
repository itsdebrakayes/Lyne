/**
 * The App Review simulator — makes the fictional review organisation behave
 * like a busy branch, so a reviewer can see a line move.
 *
 * Lyne runs in tandem with counter staff using the admin application. Before
 * any organisation is live, nobody is at a counter to call the next person, so
 * a reviewer who joins a line would watch a number that never changes. This
 * job plays the counter's part, and ONLY for:
 *
 *   - the review organisation (REVIEW_BUSINESS_ID, the fictional Blue Harbour
 *     Civic Centre seeded by database/review_tenant_seed.sql), and
 *   - tickets belonging to the review account (REVIEW_ACCOUNT_EMAIL).
 *
 * Showcase organisations (REVIEW_SHOWCASE_IDS, comma-separated: the fictional
 * Lignum Bank and Wrenfield Health from database/showcase/) get the same
 * treatment, so every example organisation in the live app has open lines
 * with people in them, and a reviewer who joins one is served like at Blue
 * Harbour.
 *
 * Demo window (DEMO_SHOWCASE_IDS, DEMO_FROM, DEMO_UNTIL): for a live
 * demonstration, a showcase organisation can be switched on for a set time
 * only, e.g. DEMO_FROM=2026-11-10T14:00:00-05:00 and DEMO_UNTIL=...T18:00:00-05:00.
 * Inside the window its lines fill with made-up walk-ins as above, and the
 * made-up people ahead of anyone who joins are served one by one so the
 * person moves up. Unlike showcase mode, a person who reaches the front is
 * NOT called by the simulator: they wait for the desk, so the presenter calls,
 * serves and transfers them in the admin app. Outside the window the
 * organisation is left alone, and the made-up walk-ins still waiting are
 * removed.
 *
 * Paced demo (DEMO_FRONT_AT, optional): instead of moving every 25 seconds,
 * each line holds DEMO_LINE_DEPTH made-up walk-ins (default 6) and the first
 * real person in it reaches the front at DEMO_FRONT_AT. One made-up walk-in
 * ahead of them is served every DEMO_STEP_MINUTES (default 4), timed so the
 * last one leaves at DEMO_FRONT_AT; someone who joins late catches up 25
 * seconds a step. Only the first real person in a line drives it: anyone
 * behind waits until the desk has called the person ahead, then moves up
 * quickly. Without DEMO_FRONT_AT the window behaves as before.
 *
 * Nothing outside those organisations is read or written. It is OFF unless the
 * server sets REVIEW_SIMULATOR=true, and turning that off stops it at once,
 * with no app release. The app runs exactly the same code for the reviewer as
 * for anyone else; only the speed of the line differs.
 *
 * Each tick (every 15 seconds):
 *   1. today's lines at every review branch are open, with a few made-up
 *      walk-in visitors waiting in each;
 *   2. the reviewer's Line Helper, if booked, joins within a minute rather
 *      than on the booked day (its times shift together, so the plan stays
 *      consistent);
 *   3. a reviewer's ticket moves: the person ahead is served every
 *      STEP_SECONDS; at the front it is called (with the real push), then put
 *      at the counter, then served — the same status changes and
 *      notifications staff would cause.
 */
const { randomUUID: uuidv4 } = require('crypto');
const pool = require('../db/pool');
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { issueTicketSlot, beginSlotTransaction } = require('../utils/ticketSlot');
const { ensureQueuesForToday } = require('../routes/queues');
const { sendPushToUser } = require('../utils/pushSender');
const { activeClosure } = require('../utils/branchClosures');

/** Marks the made-up visitors, so they are never mistaken for people. */
const { DEMO_VISITOR, DEMO_VISITOR_PRINT: VISITOR } = require('../utils/demoVisitor');
/** Visitors kept waiting in each review line. */
const MIN_WAITING = 4;
/** Seconds between each step of a reviewer's visit. */
const STEP_SECONDS = 25;
const CALLED_SECONDS = 40;
const SERVING_SECONDS = 50;

function settings(env = process.env) {
  return {
    enabled: String(env.REVIEW_SIMULATOR || '').toLowerCase() === 'true',
    businessId: env.REVIEW_BUSINESS_ID || 'biz-review-demo-0001',
    email: (env.REVIEW_ACCOUNT_EMAIL || 'appreview@uselyne.com').toLowerCase(),
    /** Showcase organisations have their own switch (the list itself), so App
        Review mode can be turned off after approval while the example
        organisations keep moving. */
    showcaseIds: String(env.REVIEW_SHOWCASE_IDS || '').split(',').map((x) => x.trim()).filter(Boolean),
    demoIds: String(env.DEMO_SHOWCASE_IDS || '').split(',').map((x) => x.trim()).filter(Boolean),
    demoFrom: Date.parse(env.DEMO_FROM || '') || null,
    demoUntil: Date.parse(env.DEMO_UNTIL || '') || null,
    demoFrontAt: Date.parse(env.DEMO_FRONT_AT || '') || null,
    demoStepMinutes: Number(env.DEMO_STEP_MINUTES) > 0 ? Number(env.DEMO_STEP_MINUTES) : 4,
    demoDepth: Number(env.DEMO_LINE_DEPTH) > 0 ? Math.min(20, Math.floor(Number(env.DEMO_LINE_DEPTH))) : 6,
  };
}

/** Inside the demo window. Both ends are required, so a half-set window is off. */
function demoActive(s, now = new Date()) {
  return Boolean(s.demoIds.length && s.demoFrom && s.demoUntil
    && now.getTime() >= s.demoFrom && now.getTime() < s.demoUntil);
}

/** Anything for the job to do now or later: decides whether the timer runs at all. */
function configured(s) {
  return organisations(s).length > 0 || s.demoIds.length > 0;
}

/** Every organisation a tick looks after, the review one first, no repeats. */
function organisations(s) {
  return [...(s.enabled ? [s.businessId] : []), ...s.showcaseIds]
    .filter((id, i, all) => all.indexOf(id) === i);
}

/** Seconds from SQL TIMESTAMPDIFF; NULL (never happened) counts as long ago. */
const age = (secs) => (secs === null || secs === undefined ? Infinity : Number(secs));

/* Late-bound: routes/tickets.js loads the whole router, which this job must
   not pull in at module load (it would form a cycle through index.js). */
const ticketsRoute = () => require('../routes/tickets');

/** 1 — every review line open today, with people in it. */
async function keepLinesBusy(businessId, minWaiting = MIN_WAITING) {
  const [branches] = await pool.query(
    `SELECT id FROM branches WHERE business_id = ? AND is_active = 1`, [businessId]);
  for (const b of branches) {
    if (await activeClosure(pool, b.id)) continue; // a closed branch has no line
    await ensureQueuesForToday(businessId, b.id);
    const [queues] = await pool.query(
      `SELECT q.id, q.branch_id, q.service_id, s.ticket_prefix, s.base_avg_time_minutes,
              (SELECT COUNT(*) FROM queue_tickets t WHERE t.queue_id = q.id AND t.status = 'waiting') AS waiting
         FROM queues q JOIN services s ON s.id = q.service_id
        WHERE q.branch_id = ? AND q.queue_date = CURDATE() AND q.is_active = 1`, [b.id]);
    for (const q of queues) {
      for (let n = Number(q.waiting); n < minWaiting; n++) {
        const conn = await pool.getConnection();
        try {
          await beginSlotTransaction(conn);
          const slot = await issueTicketSlot(conn, {
            queueId: q.id, branchId: q.branch_id, serviceId: q.service_id,
            prefix: q.ticket_prefix, avgTimeMinutes: Number(q.base_avg_time_minutes) || 8, waitingAhead: n,
          });
          await conn.query(
            `INSERT INTO queue_tickets
               (id, queue_id, guest_name, guest_name_hash, channel, ticket_number, verification_code, position, status,
                estimated_wait_minutes, joined_at)
             VALUES (?, ?, ?, ?, 'walk_in', ?, ?, ?, 'waiting', ?, NOW())`,
            [uuidv4(), q.id, seal(DEMO_VISITOR), fingerprint(DEMO_VISITOR), slot.ticketNumber, slot.verificationCode, slot.position, slot.estimatedWait]);
          await conn.commit();
        } catch (err) {
          await conn.rollback().catch(() => {});
          throw err;
        } finally {
          conn.release();
        }
      }
    }
  }
}

/** 2 — the reviewer's helper joins within a minute. */
async function hurryReviewerHelper(businessId, email) {
  await pool.query(
    `UPDATE line_helper_requests h JOIN users u ON u.id = h.user_id
        SET h.leave_home_at    = NOW() + INTERVAL 5 MINUTE,
            h.target_served_at = NOW() + INTERVAL 30 MINUTE,
            h.scheduled_join_at = NOW()
      WHERE h.status = 'scheduled' AND h.business_id = ? AND u.email_hash = ?
        AND h.created_at <= NOW() - INTERVAL 30 SECOND
        AND h.scheduled_join_at > NOW()`,
    [businessId, fingerprint(email)]);
}

/** One status change on the reviewer's ticket, through the same code staff use. */
async function moveReviewerTicket(ticketId, newStatus, now) {
  const { applyStatusChange, notifyTicketUser, broadcast } = ticketsRoute();
  const conn = await pool.getConnection();
  let push = null;
  let ticket;
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query(
      `SELECT t.*, q.branch_id, q.service_id FROM queue_tickets t JOIN queues q ON q.id = t.queue_id
        WHERE t.id = ? FOR UPDATE OF t`, [ticketId]);
    if (!row) { await conn.rollback(); return; }
    ticket = row;
    const fields = {
      called:     [', called_at = ?, call_timeout_seconds = ?, call_expires_at = ?', [now, 300, new Date(now.getTime() + 300000)]],
      in_service: [', started_serving_at = ?', [now]],
      served:     [', completed_at = ?, readiness_outcome = ?', [now, 'ready']],
    }[newStatus];
    await applyStatusChange(conn, ticket, {
      newStatus, prevStatus: ticket.status, extraFields: fields[0], extraParams: fields[1],
      staffId: null, notes: 'App Review simulator', now,
    });
    if (newStatus === 'called') {
      push = await notifyTicketUser(conn, ticket, 'called',
        `It is your turn. ${ticket.ticket_number}, please go to the counter and show your code.`);
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  const [[updated]] = await pool.query('SELECT * FROM queue_tickets WHERE id = ?', [ticketId]);
  if (updated) {
    const { verification_code: _c, ...safe } = updated;
    broadcast(ticket.queue_id, safe);
  }
  if (push) sendPushToUser(push.userId, push).catch(() => {});
}

/** 3 — the reviewer's line moves. */
async function moveReviewerLines(businessId, email, now = new Date(), { anyone = false, holdAtFront = false, paceTo = null } = {}) {
  const { broadcast } = ticketsRoute();
  const [tickets] = await pool.query(
    /* Ages are computed by the database against its own NOW(): the stored
       timestamps are in the database's zone, and comparing them with the
       Node clock put every ticket "in the future" so nothing ever moved. */
    `SELECT t.id, t.queue_id, t.position, t.status,
            TIMESTAMPDIFF(SECOND, t.joined_at, NOW()) AS since_joined,
            TIMESTAMPDIFF(SECOND, t.called_at, NOW()) AS since_called,
            TIMESTAMPDIFF(SECOND, t.started_serving_at, NOW()) AS since_serving,
            TIMESTAMPDIFF(SECOND, (SELECT MAX(x.completed_at) FROM queue_tickets x
              WHERE x.queue_id = t.queue_id AND x.guest_name_hash = ? AND x.completed_at IS NOT NULL), NOW()) AS since_step
       FROM queue_tickets t
       LEFT JOIN users u ON u.id = t.user_id
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
      WHERE b.business_id = ?
        AND t.status IN ('waiting','called','in_service')
        /* In a showcase organisation anyone who joins is served, so the
           example works for whoever tries it; elsewhere only the reviewer.
           Made-up visitors are never moved as if they were a person. */
        AND ${anyone ? "(t.guest_name_hash IS NULL OR t.guest_name_hash <> ?)" : 'u.email_hash = ?'}`,
    [VISITOR, businessId, anyone ? VISITOR : fingerprint(email)]);

  let moved = 0;
  for (const t of tickets) {
    if (t.status === 'waiting') {
      const lastMove = Math.min(age(t.since_step), age(t.since_joined));
      if (lastMove < STEP_SECONDS) continue;
      if (paceTo) {
        /* Paced demo: only the first real person in the line moves it, one
           made-up walk-in per step, so they reach the front at frontAt. */
        const [[c]] = await pool.query(
          `SELECT SUM(guest_name_hash IS NULL OR guest_name_hash <> ?) AS people, SUM(guest_name_hash = ?) AS visitors
             FROM queue_tickets WHERE queue_id = ? AND status = 'waiting' AND position < ?`,
          [VISITOR, VISITOR, t.queue_id, t.position]);
        if (Number(c.people) > 0) continue;
        if (paceTo.frontAt - now.getTime() >= (Number(c.visitors) - 1) * paceTo.stepMs) continue;
      }
      const [[ahead]] = await pool.query(
        `SELECT id FROM queue_tickets
          WHERE queue_id = ? AND status = 'waiting' AND position < ? ORDER BY position ASC LIMIT 1`,
        [t.queue_id, t.position]);
      if (ahead) {
        /* Only made-up visitors are ever served on the reviewer's behalf; a
           real person ahead (another tester) is left for real staff. */
        const [res] = await pool.query(
          `UPDATE queue_tickets
              SET status = 'served', started_serving_at = NOW() - INTERVAL 6 MINUTE, completed_at = NOW()
            WHERE id = ? AND guest_name_hash = ? AND status = 'waiting'`,
          [ahead.id, VISITOR]);
        if (res.affectedRows) {
          moved += 1;
          broadcast(t.queue_id, { id: ahead.id, status: 'served' });
        }
      } else if (!holdAtFront) {
        await moveReviewerTicket(t.id, 'called', now);
        moved += 1;
      }
    } else if (holdAtFront) {
      /* Demo window: the desk calls, serves and transfers; the simulator never does. */
    } else if (t.status === 'called' && age(t.since_called) >= CALLED_SECONDS) {
      await moveReviewerTicket(t.id, 'in_service', now);
      moved += 1;
    } else if (t.status === 'in_service' && age(t.since_serving) >= SERVING_SECONDS) {
      await moveReviewerTicket(t.id, 'served', now);
      moved += 1;
    }
  }
  return moved;
}

/** Yesterday's made-up visitors are removed; they are not people. */
async function clearOldVisitors(businessId) {
  await pool.query(
    `DELETE t FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id JOIN branches b ON b.id = q.branch_id
      WHERE b.business_id = ? AND t.guest_name_hash = ? AND t.joined_at < CURDATE()`,
    [businessId, VISITOR]);
}

/** After the demo window: made-up walk-ins still waiting today are removed. */
async function clearWaitingVisitors(businessId) {
  await pool.query(
    `DELETE t FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id JOIN branches b ON b.id = q.branch_id
      WHERE b.business_id = ? AND t.guest_name_hash = ? AND t.status = 'waiting'`,
    [businessId, VISITOR]);
}

async function runReviewSimulatorTick(env = process.env, now = new Date()) {
  const s = settings(env);
  if (!configured(s)) return { enabled: false };
  let moved = 0;
  const regular = organisations(s);
  for (const id of s.demoIds.filter((x) => !regular.includes(x))) {
    if (!demoActive(s, now)) { await clearWaitingVisitors(id); continue; }
    await clearOldVisitors(id);
    const paceTo = s.demoFrontAt ? { frontAt: s.demoFrontAt, stepMs: s.demoStepMinutes * 60000 } : null;
    await keepLinesBusy(id, paceTo ? s.demoDepth : MIN_WAITING);
    moved += Number(await moveReviewerLines(id, s.email, now, { anyone: true, holdAtFront: true, paceTo })) || 0;
  }
  for (const id of organisations(s)) {
    const showcase = id !== s.businessId || !s.enabled;
    await clearOldVisitors(id);
    await keepLinesBusy(id);
    if (s.enabled) await hurryReviewerHelper(id, s.email);
    moved += Number(await moveReviewerLines(id, s.email, new Date(), { anyone: showcase })) || 0;
  }
  return { enabled: true, moved };
}

module.exports = {
  runReviewSimulatorTick, settings, organisations, demoActive, configured, DEMO_VISITOR,
  STEP_SECONDS, CALLED_SECONDS, SERVING_SECONDS,
};
