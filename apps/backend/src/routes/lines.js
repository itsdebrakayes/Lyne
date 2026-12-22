/**
 * lines.js — Settings → a location's lines and desks (a court's courtrooms).
 * The rules are in utils/locationLines.js; this says who may use them: an executive
 * at any location of their organisation, a manager at their own.
 *
 * GET   /api/lines?branch_id=         every line, its desks, open and closed
 * POST  /api/lines                    a new line { branch_id, name, desks?, minutes? }
 * PATCH /api/lines/:id                rename a line { branch_id, name }
 * POST  /api/lines/:id/desks          one more desk on it { branch_id, label? }
 * PATCH /api/lines/desks/:id          { branch_id, label?, open? }
 */
const router = require('express').Router();
const { z } = require('zod');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { auditLog } = require('../middleware/auditLog');
const { requireStaffRole, scopedBranchId, branchInReach } = require('../middleware/tenantAccess');
const { LineError, addLine, addDesk, renameLine, renameDesk, setDeskOpen, linesAt } = require('../utils/locationLines');

const id = z.string().min(1).max(64);
const name = z.string().trim().min(1, 'Give it a name.').max(80, 'Use 80 characters or fewer.');
const bodies = {
  add: z.object({ branch_id: id.optional(), name, desks: z.number().int().min(1).max(40).optional(), minutes: z.number().int().min(1).max(480).optional() }),
  rename: z.object({ branch_id: id.optional(), name }),
  addDesk: z.object({ branch_id: id.optional(), label: name.optional() }),
  desk: z.object({ branch_id: id.optional(), label: name.optional(), open: z.boolean().optional() })
    .refine((b) => b.label !== undefined || b.open !== undefined, 'Nothing to change.'),
};

const staff = [requireAuth, requireStaffRole('manager', 'executive')];

/** The location this request is about, if the caller may manage it. */
async function location(req, res, asked) {
  const branchId = scopedBranchId(req, asked);
  if (!branchId) { res.status(400).json({ error: 'Choose a location.' }); return null; }
  if (!(await branchInReach(req, branchId))) { res.status(403).json({ error: 'You do not have access to this location.' }); return null; }
  return branchId;
}

const change = (work) => async (req, res) => {
  let conn;
  try {
    const branchId = await location(req, res, req.body.branch_id);
    if (!branchId) return undefined;
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const made = await work(conn, branchId, req);
    await conn.commit();
    return res.status(req.method === 'POST' ? 201 : 200).json({ ...made, lines: await linesAt(pool, branchId) });
  } catch (err) {
    await conn?.rollback().catch(() => {});
    if (err instanceof LineError) return res.status(err.status).json({ error: err.message });
    console.error('[Lines]', err.message);
    return res.status(500).json({ error: 'That could not be saved. Try again.' });
  } finally {
    conn?.release();
  }
};

const everywhere = (req) => req.dbStaff.role_name === 'executive';

router.get('/', ...staff, async (req, res) => {
  try {
    const branchId = await location(req, res, req.query.branch_id);
    if (!branchId) return undefined;
    return res.json({ lines: await linesAt(pool, branchId) });
  } catch (err) {
    console.error('[Lines]', err.message);
    return res.status(500).json({ error: 'Could not load this list. Try again.' });
  }
});

router.post('/', ...staff, auditLog('add_line', 'service'), validate(bodies.add),
  change(async (conn, branchId, req) => ({ made: await addLine(conn, { branchId, ...req.body }) })));

router.patch('/desks/:id', ...staff, auditLog('change_desk', 'counter'), validate(bodies.desk),
  change(async (conn, branchId, req) => {
    const { label, open } = req.body;
    if (label !== undefined) await renameDesk(conn, { branchId, deskId: req.params.id, label, everywhere: everywhere(req) });
    if (open !== undefined) await setDeskOpen(conn, { branchId, deskId: req.params.id, open });
    return {};
  }));

router.patch('/:id', ...staff, auditLog('rename_line', 'service'), validate(bodies.rename),
  change(async (conn, branchId, req) => {
    await renameLine(conn, { branchId, serviceId: req.params.id, name: req.body.name, everywhere: everywhere(req) });
    return {};
  }));

router.post('/:id/desks', ...staff, auditLog('add_desk', 'counter'), validate(bodies.addDesk),
  change(async (conn, branchId, req) => ({ made: await addDesk(conn, { branchId, serviceId: req.params.id, label: req.body.label }) })));

module.exports = router;
