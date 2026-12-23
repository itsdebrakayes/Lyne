/**
 * courtRecord.js — what the courtroom clerk recorded, going back to the court
 * (migration 058).
 *
 *   POST /api/list-feed/records/collect    the connector asks for what is waiting
 *   POST /api/list-feed/records/received   the connector says which ones the court's system took
 *   GET  /api/list-feed/records/status     how the feed stands, for court staff
 *   GET  /api/list-feed/records/waiting    the same outcomes for a person, when the connector cannot take them
 *   PUT  /api/list-feed/records/settings   how long a delivered outcome keeps its case details here
 *
 * THE PROMISE. The court's own case system is the record. Lyne holds an
 * outcome until that system confirms it has it, and for the number of days
 * after the hearing that the court chooses (0 to 30, default 6: a Friday's
 * matters are gone by Thursday), so there is a week to see it handed over and
 * the clerk's History still reads. Then the retention sweep (jobs/retention.js) erases the case number, the clerk's
 * note and that sitting's list, and keeps only counts: a matter in Court 9 was
 * adjourned that day for want of a witness, after a 40-minute wait.
 *
 * THE ROUND TRIP. Nothing listens on the court's side, so the connector on the
 * court's network does all the calling, as it does for the list:
 *
 *   connector ──collect──────────────▶ Lyne
 *   connector ◀──outcomes, sealed────── Lyne
 *   connector ──▶ the court's system (a folder it imports, or its own API)
 *   connector ──received: ids, refs──▶ Lyne marks them delivered
 *
 * If the court's system is down for a week, the week waits here, and the
 * Courts screen says so. It does not wait for ever: an outcome never
 * acknowledged is erased UNCONFIRMED_KEEP_DAYS after it was recorded, or a
 * court with no connection would leave its case numbers here for good. For the
 * last week of that the Overview and Matters say which day, and whoever runs
 * the court can download what is waiting and enter it by hand.
 *
 * Stood down is not sent: the matter comes back later the same day, and the
 * outcome it ends the day with is the one the court's system needs.
 */
const express = require('express');
const { z } = require('zod');
const pool = require('../db/pool');
const { sealForKey } = require('../lib/listFeedEnvelope');
const { openFromConnector } = require('../lib/connectorDoor');
const { requireAuth } = require('../middleware/auth');
const { requireStaffRole, assertBusinessAccess, scopedBusinessId } = require('../middleware/tenantAccess');
const { auditLog } = require('../middleware/auditLog');
const { OUTCOMES, reasonLabel } = require('../utils/hearingTerms');
const { paused } = require('../lib/recordKeeping');

const router = express.Router();

/**
 * Days after the hearing that its case details are kept, when the court has
 * not chosen. Counted in calendar days and erased by the nightly sweep: with
 * 6, a matter heard on a Friday is erased early on the next Thursday, provided
 * the court's system has confirmed it by then, and the first night after if not.
 */
const DEFAULT_KEEP_DAYS = 6;
const MAX_KEEP_DAYS = 30;
/** Days after it was recorded that an outcome goes even if the court's system never confirmed it. */
const UNCONFIRMED_KEEP_DAYS = 30;
/** Days before that when the court is told, every time it looks. */
const UNCONFIRMED_WARN_DAYS = 7;
const MAX_BATCH = 500;
/** More than two busy courts record in the whole limit, so a download is never cut short. */
const MAX_DOWNLOAD = 50_000;
/** Who may take the waiting outcomes out by hand: whoever runs the court, or every court. */
const DOWNLOAD_ROLES = ['manager', 'executive'];

const iso = (t) => (t ? new Date(t).toISOString() : null);

/** What the court's system receives for one outcome. Everything it needs to file it; no matter title. */
function shapeRecord(r) {
  return {
    lyne_id: r.id,
    court: r.court || null,
    courtroom: r.courtroom || null,
    sitting_date: r.sitting_date,
    sitting_ref: r.sitting_ref || null,
    case_number: r.reference,
    hearing_type: r.hearing_type || null,
    outcome: r.outcome,
    outcome_label: OUTCOMES[r.outcome]?.label || r.outcome,
    reason: r.reason || null,
    reason_label: reasonLabel(r.outcome, r.reason),
    next_date: r.next_date || null,
    next_time: r.next_time || null,
    judge: r.presiding || null,
    clerk: r.recorded_by || null,
    called_by: r.called_by || null,
    called_at: iso(r.called_at),
    in_court_at: iso(r.started_serving_at),
    recorded_at: iso(r.recorded_at),
    note: r.note || null,
  };
}

async function waitingRecords(businessId, limit, branchId = null, db = pool) {
  const [rows] = await db.query(
    `SELECT o.id, o.reference, o.outcome, o.reason, o.note, o.recorded_at,
            DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date, TIME_FORMAT(o.next_time, '%H:%i') AS next_time,
            DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS sitting_date, ss.external_ref AS sitting_ref,
            ss.name AS courtroom, ss.presiding, br.name AS court,
            (SELECT cl.hearing_type FROM session_cause_list cl
              WHERE cl.session_id = o.session_id AND cl.reference_key = o.reference_key LIMIT 1) AS hearing_type,
            rec.full_name AS recorded_by, caller.full_name AS called_by,
            t.called_at, t.started_serving_at
       FROM hearing_outcomes o
       JOIN scheduled_sessions ss ON ss.id = o.session_id
       LEFT JOIN queue_tickets t ON t.id = o.ticket_id
       LEFT JOIN branches br ON br.id = ss.branch_id
       LEFT JOIN staff rec ON rec.id = o.recorded_by
       LEFT JOIN staff caller ON caller.id = t.served_by_staff_id
      WHERE o.business_id = ? AND o.delivered_at IS NULL AND o.erased_at IS NULL
        AND o.outcome <> 'stood_down'
        ${branchId ? 'AND ss.branch_id = ?' : ''}
      ORDER BY o.recorded_at, o.id
      LIMIT ?`,
    [businessId, ...(branchId ? [branchId] : []), limit]
  );
  return rows.map(shapeRecord);
}

// POST /api/list-feed/records/collect — no sign-in: the envelope is the
// credential. The answer is sealed with the same key, so the outcomes are
// readable only on the court's own computer.
async function collect(req, res) {
  const door = await openFromConnector(req.body, 'collect');
  if (door.error) return res.status(door.status).json({ error: door.error });
  const { key, payload } = door;
  const limit = Math.min(MAX_BATCH, Math.max(1, Number(payload?.limit) || MAX_BATCH));
  try {
    const rows = await waitingRecords(key.business_id, limit + 1);
    const records = rows.slice(0, limit);
    res.json({ envelope: sealForKey(key.id, key.secret_sealed, { records, more: rows.length > limit }, 'records') });
  } catch (err) {
    console.error('court record collect:', err);
    res.status(500).json({ error: 'The court record could not be collected. Try again shortly.' });
  }
}

const receivedSchema = z.object({
  received: z.array(z.object({
    id: z.string().min(1).max(36),
    ref: z.string().trim().max(80).nullish(),
  })).max(MAX_BATCH * 2),
});

// POST /api/list-feed/records/received — only an outcome of this court that is
// still waiting can be marked, so a repeat is harmless and changes nothing.
async function received(req, res) {
  const door = await openFromConnector(req.body, 'received');
  if (door.error) return res.status(door.status).json({ error: door.error });
  const parsed = receivedSchema.safeParse(door.payload);
  if (!parsed.success) return res.status(400).json({ error: 'The list of received outcomes was not readable.' });
  try {
    let recorded = 0;
    for (const r of parsed.data.received) {
      const [out] = await pool.query(
        `UPDATE hearing_outcomes SET delivered_at = NOW(), delivery_ref = ?
          WHERE id = ? AND business_id = ? AND delivered_at IS NULL`,
        [r.ref || null, r.id, door.key.business_id]
      );
      recorded += Number(out.affectedRows || 0);
    }
    res.json({ recorded });
  } catch (err) {
    console.error('court record received:', err);
    res.status(500).json({ error: 'The confirmation could not be saved. Send it again; a repeat is harmless.' });
  }
}

function businessFrom(req, res, value) {
  const businessId = scopedBusinessId(req, value);
  if (!businessId || !assertBusinessAccess(req, businessId)) {
    res.status(403).json({ error: 'You do not have access to this organisation.' });
    return null;
  }
  return businessId;
}

async function keepDays(businessId) {
  const [rows] = await pool.query('SELECT keep_days FROM court_record_settings WHERE business_id = ? LIMIT 1', [businessId]);
  return rows[0] ? Number(rows[0].keep_days) : DEFAULT_KEEP_DAYS;
}

/** An outcome the sweep will erase in its turn: no pause covers the sitting. */
const GOING = `(NOT ${paused('o.business_id', 'ss.branch_id', 'ss.session_date')})`;

/** What the court's system has not confirmed: how many, since when, how many go within a week, and the day the first does. */
async function waitingState(businessId, branchId = null, db = pool) {
  const [[row]] = await db.query(
    `SELECT COUNT(*) AS n, MIN(o.recorded_at) AS oldest,
            SUM(${GOING} AND DATE(o.recorded_at) <= CURDATE() - INTERVAL ? DAY) AS erasing_soon,
            DATE_FORMAT(MIN(IF(${GOING}, DATE(o.recorded_at), NULL)) + INTERVAL ? DAY, '%Y-%m-%d') AS erased_on
       FROM hearing_outcomes o JOIN scheduled_sessions ss ON ss.id = o.session_id
      WHERE o.business_id = ? AND o.delivered_at IS NULL AND o.erased_at IS NULL AND o.outcome <> 'stood_down'
        ${branchId ? 'AND ss.branch_id = ?' : ''}`,
    [UNCONFIRMED_KEEP_DAYS - UNCONFIRMED_WARN_DAYS, UNCONFIRMED_KEEP_DAYS, businessId, ...(branchId ? [branchId] : [])]
  );
  return { n: Number(row.n || 0), oldest: row.oldest, erasing_soon: Number(row.erasing_soon || 0), erased_on: row.erased_on || null };
}

// GET /api/list-feed/records/status — what is waiting to go, and whether the
// court's computer has been in touch.
router.get('/status', requireAuth, requireStaffRole('line_staff', 'supervisor', 'manager', 'executive'), async (req, res) => {
  const businessId = businessFrom(req, res, req.query.business_id);
  if (!businessId) return;
  try {
    const waiting = await waitingState(businessId, req.query.branch_id ? String(req.query.branch_id) : null);
    const [[sent]] = await pool.query('SELECT MAX(delivered_at) AS last FROM hearing_outcomes WHERE business_id = ?', [businessId]);
    const [[keys]] = await pool.query(
      'SELECT COUNT(*) AS n, MAX(last_used_at) AS seen FROM list_feed_keys WHERE business_id = ? AND revoked_at IS NULL',
      [businessId]
    );
    res.json({
      waiting: waiting.n,
      oldest_waiting_at: iso(waiting.oldest),
      last_delivered_at: iso(sent.last),
      connected: Number(keys.n || 0) > 0,
      connector_last_seen_at: iso(keys.seen),
      keep_days: await keepDays(businessId),
      unconfirmed_days: UNCONFIRMED_KEEP_DAYS,
      erasing_soon: waiting.erasing_soon,
      erased_on: waiting.erased_on,
      can_download: DOWNLOAD_ROLES.includes(req.dbStaff?.role_name),
    });
  } catch (err) {
    console.error('court record status:', err);
    res.status(500).json({ error: 'Failed to load the court record feed.' });
  }
});

// GET /api/list-feed/records/waiting — what the connector would collect, for a
// person to enter by hand. A Court Administrator gets their own court's only.
// Taking a copy confirms nothing: it stays waiting until the court's system has it.
router.get('/waiting', requireAuth, requireStaffRole(...DOWNLOAD_ROLES),
  auditLog('court_record_download', 'business', () => null), async (req, res) => {
  const businessId = businessFrom(req, res, req.query.business_id);
  if (!businessId) return;
  const oneCourt = req.dbStaff?.role_name === 'manager';
  const branchId = oneCourt ? req.dbStaff.branch_id : req.query.branch_id ? String(req.query.branch_id) : null;
  if (oneCourt && !branchId) return res.status(403).json({ error: 'You do not have access to this court.' });
  try {
    res.json({ records: await waitingRecords(businessId, MAX_DOWNLOAD, branchId) });
  } catch (err) {
    console.error('court record download:', err);
    res.status(500).json({ error: 'The waiting outcomes could not be loaded. Try again shortly.' });
  }
});

const settingsSchema = z.object({
  business_id: z.string().max(64).optional(),
  keep_days: z.number().int().min(0).max(MAX_KEEP_DAYS),
});

// PUT /api/list-feed/records/settings — the Court Administration Division
// decides how long Lyne keeps case details after the court's system has them.
router.put('/settings', requireAuth, requireStaffRole('executive'),
  auditLog('court_record_keep_days', 'business', () => null), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: `Choose between 0 and ${MAX_KEEP_DAYS} days.` });
  const businessId = businessFrom(req, res, parsed.data.business_id);
  if (!businessId) return;
  try {
    await pool.query(
      `INSERT INTO court_record_settings (business_id, keep_days, updated_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE keep_days = VALUES(keep_days), updated_by = VALUES(updated_by)`,
      [businessId, parsed.data.keep_days, req.dbStaff?.id || null]
    );
    res.json({ keep_days: parsed.data.keep_days });
  } catch (err) {
    console.error('court record settings:', err);
    res.status(500).json({ error: 'The setting could not be saved.' });
  }
});

module.exports = { router, collect, received, keepDays, DEFAULT_KEEP_DAYS, UNCONFIRMED_KEEP_DAYS, __internals: { shapeRecord, waitingRecords, waitingState } };
