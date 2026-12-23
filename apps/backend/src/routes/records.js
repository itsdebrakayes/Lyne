/**
 * records.js — how long Lyne keeps an organisation's records, and the pause
 * that stops them being erased. Settings → Keeping Records.
 *
 *   GET  /api/records                    every period in force, and the pauses
 *   PUT  /api/records/audit-years        { years }
 *   POST /api/records/pauses             { branch_id?, from_date, to_date?, reason }
 *   POST /api/records/pauses/:id/lift
 *
 * Executive only, and always the caller's own organisation: keeping people's
 * details longer than promised, or erasing the audit record sooner, is a
 * decision about the whole organisation. Each is in the activity log.
 */
const router = require('express').Router();
const { randomUUID } = require('crypto');
const pool = require('../db/pool');
const { withTransaction } = require('../db/tx');
const { requireAuth } = require('../middleware/auth');
const { requireStaffRole } = require('../middleware/tenantAccess');
const { validate, schemas } = require('../middleware/validate');
const { auditLog, writeAudit } = require('../middleware/auditLog');
const { AUDIT_YEARS } = require('../lib/recordKeeping');
const { RETENTION_CONFIG } = require('../jobs/retention');
const { keepDays, UNCONFIRMED_KEEP_DAYS } = require('./courtRecord');

const LIFTED_SHOWN = 10;

/** An executive's own organisation; a platform administrator has none, and has no business here. */
const ofAnOrganisation = (req, res, next) => (
  req.dbStaff.business_id ? next() : res.status(403).json({ error: 'Your account is not attached to an organisation.' }));

/* How many visits, and court results still held, the pause covers: a wrong year shows as 0. */
async function covered(p) {
  const inside = (day, branch) => `${day} >= ? AND (? IS NULL OR ${day} <= ?) AND (? IS NULL OR ${branch} = ?)`;
  const params = [p.business_id, p.from_date, p.to_date, p.to_date, p.branch_id, p.branch_id];
  const [[[visits]], [[results]]] = await Promise.all([
    pool.query(`SELECT COUNT(*) AS n FROM branches br JOIN queues q ON q.branch_id = br.id JOIN queue_tickets t ON t.queue_id = q.id
                 WHERE br.business_id = ? AND ${inside('q.queue_date', 'br.id')}`, params),
    pool.query(`SELECT COUNT(*) AS n FROM scheduled_sessions ss JOIN hearing_outcomes o ON o.session_id = ss.id AND o.erased_at IS NULL
                 WHERE ss.business_id = ? AND ${inside('ss.session_date', 'ss.branch_id')}`, params),
  ]);
  return { visits: Number(visits.n), results: Number(results.n) };
}

async function pauses(businessId) {
  const [rows] = await pool.query(
    `SELECT p.id, p.business_id, p.branch_id, br.name AS branch_name, p.from_date, p.to_date, p.reason, p.placed_at, p.lifted_at,
            pb.full_name AS placed_by, lb.full_name AS lifted_by, DATEDIFF(CURDATE(), DATE(p.placed_at)) AS days_open
       FROM erasure_pauses p LEFT JOIN branches br ON br.id = p.branch_id
       LEFT JOIN staff pb ON pb.id = p.placed_by LEFT JOIN staff lb ON lb.id = p.lifted_by
      WHERE p.business_id = ? ORDER BY p.lifted_at IS NOT NULL, p.lifted_at DESC, p.placed_at DESC`, [businessId]);
  const open = rows.filter((p) => !p.lifted_at);
  const counts = await Promise.all(open.map(covered));
  return [...open.map((p, i) => ({ ...p, ...counts[i] })), ...rows.filter((p) => p.lifted_at).slice(0, LIFTED_SHOWN)];
}

router.get('/', requireAuth, requireStaffRole('executive'), ofAnOrganisation, async (req, res) => {
  const businessId = req.dbStaff.business_id;
  try {
    const [[biz]] = await pool.query('SELECT sector, audit_years FROM businesses WHERE id = ?', [businessId]);
    res.json({
      visit_months: RETENTION_CONFIG.visits,
      log_months: RETENTION_CONFIG.audit,
      audit_years: Number(biz.audit_years),
      audit_year_choices: AUDIT_YEARS,
      court: biz.sector === 'judiciary' ? { keep_days: await keepDays(businessId), unconfirmed_days: UNCONFIRMED_KEEP_DAYS } : null,
      pauses: await pauses(businessId),
    });
  } catch (err) {
    console.error('records GET:', err);
    res.status(500).json({ error: 'Failed to load how long records are kept.' });
  }
});

router.put('/audit-years', requireAuth, requireStaffRole('executive'), ofAnOrganisation, validate(schemas.auditYears), async (req, res) => {
  const businessId = req.dbStaff.business_id;
  try {
    // The number goes in the action, so the log answers "who shortened it, and to what".
    await withTransaction(async (conn) => {
      await conn.query('UPDATE businesses SET audit_years = ? WHERE id = ?', [req.body.years, businessId]);
      await writeAudit(req, `audit_record_kept_${req.body.years}_years`, 'business', businessId, { db: conn });
    });
    res.json({ audit_years: req.body.years });
  } catch (err) {
    console.error('records audit-years PUT:', err);
    res.status(500).json({ error: 'The number of years could not be saved.' });
  }
});

router.post('/pauses', requireAuth, requireStaffRole('executive'), ofAnOrganisation,
  auditLog('pause_erasing', 'erasure_pause', (req) => req.pauseId || null), validate(schemas.erasurePause), async (req, res) => {
  const { branch_id: branchId = null, from_date: from, to_date: to = null, reason } = req.body;
  try {
    if (branchId) {
      const [own] = await pool.query('SELECT id FROM branches WHERE id = ? AND business_id = ?', [branchId, req.dbStaff.business_id]);
      if (!own.length) return res.status(404).json({ error: 'That location is not one of yours.' });
    }
    const id = randomUUID();
    await pool.query('INSERT INTO erasure_pauses (id, business_id, branch_id, from_date, to_date, reason, placed_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, req.dbStaff.business_id, branchId, from, to, reason, req.dbStaff.id]);
    req.pauseId = id;
    res.status(201).json({ id });
  } catch (err) {
    console.error('records pause POST:', err);
    res.status(500).json({ error: 'Erasing could not be paused. Nothing was changed.' });
  }
});

router.post('/pauses/:id/lift', requireAuth, requireStaffRole('executive'), ofAnOrganisation, auditLog('resume_erasing', 'erasure_pause'), async (req, res) => {
  try {
    const [out] = await pool.query('UPDATE erasure_pauses SET lifted_at = NOW(), lifted_by = ? WHERE id = ? AND business_id = ? AND lifted_at IS NULL',
      [req.dbStaff.id, req.params.id, req.dbStaff.business_id]);
    if (!out.affectedRows) return res.status(404).json({ error: 'That pause has already been lifted.' });
    res.json({ lifted: true });
  } catch (err) {
    console.error('records pause lift:', err);
    res.status(500).json({ error: 'The pause could not be lifted. It is still in force.' });
  }
});

module.exports = router;
