/**
 * watchLists.js — named lists of matters, each with the person who watches it.
 *
 * GET    /api/watch-lists?business_id=          every list, with its watcher and size
 * GET    /api/watch-lists/people?business_id=   who can be named to watch a list
 * GET    /api/watch-lists/:id                   one list and each matter's history
 * POST   /api/watch-lists                       make a list
 * PUT    /api/watch-lists/:id                   change it, add or take off matters
 * DELETE /api/watch-lists/:id                   delete it
 *
 * A list holds case numbers only, and only of matters this organisation's
 * lists or outcomes already hold. Restricted matters show their case number
 * and nothing else. The watcher hears what happens (utils/watchAlerts.js).
 */
const router = require('express').Router();
const { randomUUID: uuidv4 } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { auditLog } = require('../middleware/auditLog');
const { requireStaffRole, assertBusinessAccess, scopedBusinessId } = require('../middleware/tenantAccess');
const { OUTCOMES, reasonLabel } = require('../utils/hearingTerms');
const { sortRows } = require('../utils/sortRows');

const KEEPERS = ['supervisor', 'manager', 'executive'];
const referenceKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const splitFlags = (v) => String(v || '').split(',').map((f) => f.trim()).filter(Boolean);

const matterSchema = z.object({ reference: z.string().trim().min(1).max(60) });
const listSchema = z.object({
  business_id: z.string().optional(),
  branch_id: z.string().nullable().optional(),
  name: z.string().trim().min(2, 'Give the watch list a name.').max(120),
  purpose: z.string().trim().max(400).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(8).optional(),
  watcher_id: z.string().nullable().optional(),
  morning_note: z.boolean().optional(),
  matters: z.array(matterSchema).max(500).optional(),
});
const changeSchema = listSchema.partial().extend({
  add: z.array(matterSchema).max(500).optional(),
  remove: z.array(z.string().max(60)).max(500).optional(),
});

const fail = (res, err, what) => {
  console.error(`watch lists ${what}:`, err);
  return res.status(500).json({ error: `Could not ${what} the watch list.` });
};

async function watcherInBusiness(businessId, staffId) {
  if (!staffId) return null;
  const [rows] = await pool.query(
    `SELECT s.id, s.full_name FROM staff s JOIN roles r ON r.id = s.role_id
      WHERE s.id = ? AND s.business_id = ? AND s.is_active = TRUE AND r.name IN (?) LIMIT 1`,
    [staffId, businessId, KEEPERS]);
  return rows[0] || null;
}

/** Only matters this organisation already holds can go on a list. */
async function knownMatters(businessId, matters) {
  const wanted = [...new Map(matters.map((m) => [referenceKey(m.reference), m.reference.trim()])).entries()].filter(([k]) => k);
  if (!wanted.length) return [];
  const keys = wanted.map(([k]) => k);
  const [held] = await pool.query(
    `SELECT reference_key FROM hearing_outcomes WHERE business_id = ? AND reference_key IN (?)
     UNION
     SELECT cl.reference_key FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
      WHERE ss.business_id = ? AND cl.reference_key IN (?)`,
    [businessId, keys, businessId, keys]);
  const ok = new Set(held.map((r) => r.reference_key));
  return wanted.filter(([k]) => ok.has(k));
}

async function addMatters(conn, listId, rows, by) {
  if (!rows.length) return;
  await conn.query(
    'INSERT IGNORE INTO watch_list_matters (watch_list_id, reference_key, reference, added_by) VALUES ?',
    [rows.map(([key, ref]) => [listId, key, ref, by])]);
}

async function loadList(req, res) {
  const [[list]] = await pool.query(
    `SELECT w.*, s.full_name AS watcher_name FROM watch_lists w LEFT JOIN staff s ON s.id = w.watcher_id WHERE w.id = ?`,
    [req.params.id]);
  if (!list || !assertBusinessAccess(req, list.business_id)) {
    res.status(404).json({ error: 'That watch list was not found.' });
    return null;
  }
  return list;
}

const shape = (w) => ({
  id: w.id,
  name: w.name,
  purpose: w.purpose || null,
  tags: w.tags ? String(w.tags).split(',').filter(Boolean) : [],
  branch_id: w.branch_id || null,
  watcher: w.watcher_id ? { id: w.watcher_id, name: w.watcher_name || null } : null,
  morning_note: Boolean(Number(w.morning_note)),
  matters: w.matters !== undefined ? Number(w.matters) : undefined,
  created_at: w.created_at,
});

router.get('/', requireAuth, requireStaffRole(...KEEPERS), async (req, res) => {
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) return res.status(403).json({ error: 'You do not have access to this organisation.' });
  try {
    const [rows] = await pool.query(
      `SELECT w.*, s.full_name AS watcher_name,
              (SELECT COUNT(*) FROM watch_list_matters m WHERE m.watch_list_id = w.id) AS matters
         FROM watch_lists w LEFT JOIN staff s ON s.id = w.watcher_id
        WHERE w.business_id = ?
        ORDER BY w.created_at DESC`,
      [businessId]);
    res.json(rows.map(shape));
  } catch (err) { fail(res, err, 'load'); }
});

router.get('/people', requireAuth, requireStaffRole(...KEEPERS), async (req, res) => {
  const businessId = scopedBusinessId(req, req.query.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) return res.status(403).json({ error: 'You do not have access to this organisation.' });
  try {
    const [rows] = await pool.query(
      `SELECT s.id, s.full_name AS name, r.name AS role FROM staff s JOIN roles r ON r.id = s.role_id
        WHERE s.business_id = ? AND s.is_active = TRUE AND r.name IN (?)`,
      [businessId, KEEPERS]);
    res.json(sortRows(rows, { by: (r) => KEEPERS.indexOf(r.role) }, 'name'));
  } catch (err) { fail(res, err, 'load people for'); }
});

router.get('/:id', requireAuth, requireStaffRole(...KEEPERS), async (req, res) => {
  try {
    const list = await loadList(req, res);
    if (!list) return undefined;
    const [matters] = await pool.query(
      'SELECT reference_key, reference, added_at FROM watch_list_matters WHERE watch_list_id = ? ORDER BY added_at, reference',
      [list.id]);
    const keys = matters.map((m) => m.reference_key);
    const [history] = keys.length ? await pool.query(
      `SELECT o.reference_key, o.outcome, o.reason, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date,
              DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, ss.name AS room, cl.matter_title, cl.hearing_type, cl.list_flags
         FROM hearing_outcomes o
         JOIN scheduled_sessions ss ON ss.id = o.session_id
         LEFT JOIN session_cause_list cl ON cl.session_id = o.session_id AND cl.reference_key = o.reference_key
        WHERE o.business_id = ? AND o.reference_key IN (?) AND o.outcome <> 'stood_down'
        ORDER BY ss.session_date, o.recorded_at`,
      [list.business_id, keys]) : [[]];
    res.json({
      ...shape({ ...list, matters: matters.length }),
      items: matters.map((m) => {
        const mine = history.filter((h) => h.reference_key === m.reference_key);
        const last = mine[mine.length - 1];
        const restricted = mine.some((h) => splitFlags(h.list_flags).includes('restricted'));
        return {
          reference: m.reference || m.reference_key,
          reference_key: m.reference_key,
          title: restricted ? null : last?.matter_title || null,
          hearing_type: restricted ? null : last?.hearing_type || null,
          restricted,
          room: last?.room || null,
          appearances: mine.length,
          adjourned: mine.filter((h) => h.outcome === 'adjourned').length,
          last: last ? {
            date: last.date,
            outcome: last.outcome,
            outcome_label: OUTCOMES[last.outcome]?.label || last.outcome,
            reason_label: reasonLabel(last.outcome, last.reason),
            next_date: last.next_date,
          } : null,
          history: mine.map((h) => h.outcome),
        };
      }),
    });
  } catch (err) { fail(res, err, 'load'); }
  return undefined;
});

router.post('/', requireAuth, requireStaffRole(...KEEPERS), auditLog('watch_list_create', 'watch_list'), async (req, res) => {
  const parsed = listSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
  const businessId = scopedBusinessId(req, parsed.data.business_id);
  if (!businessId || !assertBusinessAccess(req, businessId)) return res.status(403).json({ error: 'You do not have access to this organisation.' });
  const d = parsed.data;
  const conn = await pool.getConnection();
  try {
    const watcher = d.watcher_id ? await watcherInBusiness(businessId, d.watcher_id) : null;
    if (d.watcher_id && !watcher) return res.status(400).json({ error: 'That person cannot watch a list here.' });
    const rows = await knownMatters(businessId, d.matters || []);
    const id = uuidv4();
    await conn.beginTransaction();
    await conn.query(
      `INSERT INTO watch_lists (id, business_id, branch_id, name, purpose, tags, watcher_id, morning_note, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, businessId, d.branch_id || null, d.name, d.purpose || null, (d.tags || []).join(',') || null,
        watcher?.id || null, d.morning_note === false ? 0 : 1, req.dbStaff?.id || null]);
    await addMatters(conn, id, rows, req.dbStaff?.id || null);
    await conn.commit();
    if (watcher && watcher.id !== req.dbStaff?.id) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, staff_id, sent_by_staff_id, ticket_id, notification_type, channel, message, is_read, sent_at)
         VALUES (?, NULL, ?, ?, NULL, 'case_update', 'in_app', ?, FALSE, NOW())`,
        [uuidv4(), watcher.id, req.dbStaff?.id || null,
          `You are watching the list “${d.name}” (${rows.length} ${rows.length === 1 ? 'matter' : 'matters'}). You will hear when one is dealt with.`]);
    }
    res.status(201).json({ id, matters: rows.length, skipped: (d.matters || []).length - rows.length });
  } catch (err) {
    await conn.rollback().catch(() => {});
    fail(res, err, 'make');
  } finally {
    conn.release();
  }
  return undefined;
});

router.put('/:id', requireAuth, requireStaffRole(...KEEPERS), auditLog('watch_list_update', 'watch_list'), async (req, res) => {
  const parsed = changeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
  const d = parsed.data;
  const conn = await pool.getConnection();
  try {
    const list = await loadList(req, res);
    if (!list) return undefined;
    if (d.watcher_id && !(await watcherInBusiness(list.business_id, d.watcher_id))) {
      return res.status(400).json({ error: 'That person cannot watch a list here.' });
    }
    const add = await knownMatters(list.business_id, d.add || []);
    await conn.beginTransaction();
    const sets = [];
    const params = [];
    if (d.name !== undefined) { sets.push('name = ?'); params.push(d.name); }
    if (d.purpose !== undefined) { sets.push('purpose = ?'); params.push(d.purpose || null); }
    if (d.tags !== undefined) { sets.push('tags = ?'); params.push(d.tags.join(',') || null); }
    if (d.watcher_id !== undefined) { sets.push('watcher_id = ?'); params.push(d.watcher_id || null); }
    if (d.morning_note !== undefined) { sets.push('morning_note = ?'); params.push(d.morning_note ? 1 : 0); }
    if (sets.length) await conn.query(`UPDATE watch_lists SET ${sets.join(', ')} WHERE id = ?`, [...params, list.id]);
    await addMatters(conn, list.id, add, req.dbStaff?.id || null);
    const remove = (d.remove || []).map(referenceKey).filter(Boolean);
    if (remove.length) await conn.query('DELETE FROM watch_list_matters WHERE watch_list_id = ? AND reference_key IN (?)', [list.id, remove]);
    await conn.commit();
    res.json({ id: list.id, added: add.length, removed: remove.length });
  } catch (err) {
    await conn.rollback().catch(() => {});
    fail(res, err, 'change');
  } finally {
    conn.release();
  }
  return undefined;
});

router.delete('/:id', requireAuth, requireStaffRole(...KEEPERS), auditLog('watch_list_delete', 'watch_list'), async (req, res) => {
  try {
    const list = await loadList(req, res);
    if (!list) return undefined;
    await pool.query('DELETE FROM watch_lists WHERE id = ?', [list.id]);
    res.json({ id: list.id, deleted: true });
  } catch (err) { fail(res, err, 'delete'); }
  return undefined;
});

router.__internals = { referenceKey, knownMatters };

module.exports = router;
