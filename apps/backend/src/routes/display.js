/**
 * display.js — "Now Serving" lobby screens (migrations 052, 063).
 *
 * Public, by link only (mounted in index.js BEFORE the general rate limiter,
 * with their own):
 *   GET /display/:token          the screen: one self-contained page
 *   GET /display/display.js      its script
 *   GET /display/lyne-logo.png   the Powered By Lyne lockup it shows
 *   GET /display/fonts/:file     its typeface
 *   GET /api/display/:token      what it shows, as JSON (lib/lobbyDisplay.js)
 *
 * Managing screens (signed in; a manager for their own branch, an executive for
 * any branch of their organisation):
 *   GET    /api/displays?branch_id=    the branch's screens, with their links
 *   POST   /api/displays               { branch_id, name, service_id?, names?, say_times? }
 *   PATCH  /api/displays/:id           { names?, say_times? } what it shows and says
 *
 * Two screens at one location that can show the same call (the same line, or
 * either shows every line) never both say it aloud, or they would talk over
 * each other across the hall: a screen given a voice sets the others to a
 * chime only, and a new screen beside one that speaks starts with a chime only.
 *   DELETE /api/displays/:id           switch a screen off; its link stops working
 *
 * The page may be framed by anyone: it exists to be put inside an
 * organisation's own signage software. That is safe because it has no controls
 * (a tap only turns its sound on) and shows only what a person standing in the
 * room can see: numbers, counters and, where the manager chose it, the names
 * being called. Nothing else on this server may be framed.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { createHash, randomBytes, randomUUID } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { requireStaffRole, assertBusinessAccess, assertBranchAccess } = require('../middleware/tenantAccess');
const { displayPayload, forget, sayTimes, SAY_TIMES_MAX, TOKEN_SHAPE } = require('../lib/lobbyDisplay');

const PAGE = fs.readFileSync(path.join(__dirname, '../display/display.html'));
const SCRIPT = fs.readFileSync(path.join(__dirname, '../display/display.js'));
const LOGO = fs.readFileSync(path.join(__dirname, '../display/lyne-logo.png'));
/* The kiosk's typeface (Manrope, SIL Open Font License, fonts/OFL.txt), cut
   down to Latin so a television fetches two small files. */
const FONTS = Object.fromEntries(['Manrope-600SemiBold.ttf', 'Manrope-800ExtraBold.ttf']
  .map((f) => [f, fs.readFileSync(path.join(__dirname, '../display/fonts', f))]));
/* A screen reloads itself when this changes, and only then: a reload in a
   browser that blocks sound until someone taps would silence it again. */
const PAGE_VERSION = createHash('sha256').update(PAGE).update(SCRIPT).digest('hex').slice(0, 12);
const MAX_PER_BRANCH = 20;
const NAMES = ['off', 'short', 'full'];

/* Replaces helmet's defaults for these responses only. No inline script, no
   third-party anything; frame-ancestors * is the point of the page. */
function displayHeaders(res) {
  res.removeHeader('X-Frame-Options');
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *",
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Cache-Control': 'no-cache',
  });
}

/* ── the public page ─────────────────────────────────────────────────────── */
const pages = express.Router();

pages.get('/display.js', (_req, res) => {
  displayHeaders(res);
  res.type('application/javascript').send(SCRIPT);
});

pages.get('/lyne-logo.png', (_req, res) => {
  displayHeaders(res);
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('image/png').send(LOGO);
});

pages.get('/fonts/:file', (req, res) => {
  const font = Object.prototype.hasOwnProperty.call(FONTS, req.params.file) ? FONTS[req.params.file] : null;
  if (!font) return res.status(404).type('text/plain').send('Not found.');
  displayHeaders(res);
  res.set('Cache-Control', 'public, max-age=604800');
  return res.type('font/ttf').send(font);
});

/* The page is the same for every link, valid or not: whether a link works is
   answered by the data feed, so this route never touches the database. */
pages.get('/:token', (req, res) => {
  displayHeaders(res);
  if (!TOKEN_SHAPE.test(req.params.token)) return res.status(404).type('text/plain').send('Not found.');
  return res.type('text/html').send(PAGE);
});

/* ── the public data feed ────────────────────────────────────────────────── */
const feed = express.Router();

feed.get('/:token', async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  try {
    const payload = await displayPayload(req.params.token);
    if (!payload) return res.status(404).json({ error: 'This screen is not set up.' });
    return res.json({ ...payload, page: PAGE_VERSION });
  } catch (err) {
    if (err && err.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ error: 'Lobby screens are not available yet.' });
    console.error('[Display] feed:', err.message);
    return res.status(500).json({ error: 'Could not load the screen.' });
  }
});

/* ── managing screens ────────────────────────────────────────────────────── */
const manage = express.Router();
const createSchema = z.object({
  // Optional for a manager: it is their own branch. An executive names one.
  branch_id: z.string().trim().min(1).max(36).optional(),
  name: z.string().trim().min(1, 'Give the screen a name.').max(80),
  service_id: z.string().trim().min(1).max(36).nullable().optional(),
  names: z.enum(NAMES).optional(),
  say_times: z.number().int().min(0).max(SAY_TIMES_MAX).optional(),
}).strict();
const updateSchema = z.object({
  names: z.enum(NAMES).optional(),
  say_times: z.number().int().min(0).max(SAY_TIMES_MAX).optional(),
}).strict().refine((v) => v.names !== undefined || v.say_times !== undefined, 'Nothing to change.');

const shape = (row) => ({
  id: row.id,
  branch_id: row.branch_id,
  service_id: row.service_id,
  service_name: row.service_name || null,
  name: row.name,
  names: row.names || 'off',
  say_times: sayTimes(row.say_times),
  path: `/display/${row.token}`,
  created_at: row.created_at,
  created_by: row.created_by || null,
  last_seen_at: row.last_seen_at,
});

/* The branch's screens, locked until the transaction ends, so two managers
   giving two screens a voice at the same moment cannot both win. */
async function lockScreens(conn, branchId) {
  const [rows] = await conn.query(
    'SELECT id, name, token, service_id, say_times FROM lobby_displays WHERE branch_id = ? AND revoked_at IS NULL FOR UPDATE',
    [branchId]
  );
  return rows;
}
/* Service ids; null is a screen that shows every line. */
const overlap = (a, b) => !a || !b || a === b;
const speakingBeside = (screens, id, serviceId) =>
  screens.filter((s) => s.id !== id && Number(s.say_times) > 0 && overlap(s.service_id, serviceId));

function audit(conn, req, businessId, action, screenId) {
  return conn.query(
    `INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent)
     VALUES (?, ?, 'staff', ?, ?, 'lobby_display', ?, ?, ?)`,
    [randomUUID(), req.dbStaff.id, businessId, action, screenId, req.ip || null, req.headers['user-agent'] || null]
  );
}

/* Sets the screens that would talk over this one to a chime only. */
async function silence(conn, req, businessId, screens) {
  if (!screens.length) return;
  await conn.query('UPDATE lobby_displays SET say_times = 0 WHERE id IN (?)', [screens.map((s) => s.id)]);
  for (const s of screens) await audit(conn, req, businessId, 'lobby_display_say_times_0', s.id);
}

async function branchAllowed(req, branchId) {
  const [rows] = await pool.query('SELECT business_id FROM branches WHERE id = ? AND is_active = TRUE LIMIT 1', [branchId]);
  if (!rows.length) return null;
  if (!assertBusinessAccess(req, rows[0].business_id) || !assertBranchAccess(req, branchId)) return null;
  return rows[0].business_id;
}

manage.get('/', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  try {
    const branchId = String(req.query.branch_id || req.dbStaff.branch_id || '');
    if (!branchId) return res.status(400).json({ error: 'branch_id is required.' });
    if (!await branchAllowed(req, branchId)) return res.status(403).json({ error: 'You do not have access to this branch.' });
    const [rows] = await pool.query(
      `SELECT d.*, s.name AS service_name, st.full_name AS created_by
         FROM lobby_displays d
         LEFT JOIN services s ON s.id = d.service_id
         LEFT JOIN staff st ON st.id = d.created_by_staff_id
        WHERE d.branch_id = ? AND d.revoked_at IS NULL
        ORDER BY d.created_at`,
      [branchId]
    );
    return res.json({ displays: rows.map(shape) });
  } catch (err) {
    console.error('[Display] list:', err.message);
    return res.status(500).json({ error: 'Could not load the lobby screens.' });
  }
});

manage.post('/', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the details.' });
  const { name, service_id: serviceId, names = 'off' } = parsed.data;
  const branchId = parsed.data.branch_id || req.dbStaff.branch_id;
  if (!branchId) return res.status(400).json({ error: 'Choose a branch for this screen.' });
  try {
    const businessId = await branchAllowed(req, branchId);
    if (!businessId) return res.status(403).json({ error: 'You do not have access to this branch.' });
    if (serviceId) {
      const [svc] = await pool.query('SELECT 1 FROM services WHERE id = ? AND business_id = ? LIMIT 1', [serviceId, businessId]);
      if (!svc.length) return res.status(400).json({ error: 'That service does not belong to this organisation.' });
    }
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');   // 43 characters, 256 bits
    let silenced = [];
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const screens = await lockScreens(conn, branchId);
      if (screens.length >= MAX_PER_BRANCH) {
        await conn.rollback();
        return res.status(409).json({ error: `A branch can have ${MAX_PER_BRANCH} screens. Switch one off first.` });
      }
      const beside = speakingBeside(screens, id, serviceId || null);
      const say = parsed.data.say_times ?? (beside.length ? 0 : 2);
      if (say > 0) silenced = beside;
      await conn.query(
        'INSERT INTO lobby_displays (id, business_id, branch_id, service_id, names, say_times, name, token, created_by_staff_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, businessId, branchId, serviceId || null, names, say, name, token, req.dbStaff.id]
      );
      await audit(conn, req, businessId, 'lobby_display_created', id);
      await silence(conn, req, businessId, silenced);
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
    silenced.forEach((s) => forget(s.token));
    const [rows] = await pool.query(
      'SELECT d.*, s.name AS service_name FROM lobby_displays d LEFT JOIN services s ON s.id = d.service_id WHERE d.id = ?', [id]
    );
    return res.status(201).json({ ...shape({ ...rows[0], created_by: req.dbStaff.full_name }), silenced: silenced.map((s) => s.name) });
  } catch (err) {
    console.error('[Display] create:', err.message);
    return res.status(500).json({ error: 'Could not create the screen.' });
  }
});

/* Whether a screen names the people it calls, and how often it says each call.
   Audit-logged with the new values, because turning names on publishes them
   to the waiting room. */
manage.patch('/:id', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the details.' });
  try {
    const [rows] = await pool.query('SELECT id, business_id, branch_id, service_id, token FROM lobby_displays WHERE id = ? AND revoked_at IS NULL LIMIT 1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Screen not found.' });
    const screen = rows[0];
    if (!assertBusinessAccess(req, screen.business_id) || !assertBranchAccess(req, screen.branch_id)) {
      return res.status(403).json({ error: 'You do not have access to this screen.' });
    }
    const { names, say_times: say } = parsed.data;
    let silenced = [];
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const screens = await lockScreens(conn, screen.branch_id);
      const sets = [];
      const values = [];
      if (names !== undefined) { sets.push('names = ?'); values.push(names); }
      if (say !== undefined) { sets.push('say_times = ?'); values.push(say); }
      await conn.query(`UPDATE lobby_displays SET ${sets.join(', ')} WHERE id = ?`, [...values, screen.id]);
      /* The action carries the value, as public_insights_set_<level> does, so
         the trail answers "who turned names on, and when". */
      if (names !== undefined) await audit(conn, req, screen.business_id, `lobby_display_names_${names}`, screen.id);
      if (say !== undefined) {
        await audit(conn, req, screen.business_id, `lobby_display_say_times_${say}`, screen.id);
        if (say > 0) silenced = speakingBeside(screens, screen.id, screen.service_id);
        await silence(conn, req, screen.business_id, silenced);
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
    forget(screen.token);
    silenced.forEach((s) => forget(s.token));
    const [after] = await pool.query(
      `SELECT d.*, s.name AS service_name, st.full_name AS created_by
         FROM lobby_displays d
         LEFT JOIN services s ON s.id = d.service_id
         LEFT JOIN staff st ON st.id = d.created_by_staff_id
        WHERE d.id = ?`,
      [screen.id]
    );
    return res.json({ ...shape(after[0]), silenced: silenced.map((s) => s.name) });
  } catch (err) {
    console.error('[Display] update:', err.message);
    return res.status(500).json({ error: 'Could not change the screen.' });
  }
});

manage.delete('/:id', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, business_id, branch_id, token FROM lobby_displays WHERE id = ? AND revoked_at IS NULL LIMIT 1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Screen not found.' });
    if (!assertBusinessAccess(req, rows[0].business_id) || !assertBranchAccess(req, rows[0].branch_id)) {
      return res.status(403).json({ error: 'You do not have access to this screen.' });
    }
    await pool.query('UPDATE lobby_displays SET revoked_at = NOW() WHERE id = ?', [rows[0].id]);
    forget(rows[0].token);
    await pool.query(
      `INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent)
       VALUES (?, ?, 'staff', ?, 'lobby_display_revoked', 'lobby_display', ?, ?, ?)`,
      [randomUUID(), req.dbStaff.id, rows[0].business_id, rows[0].id, req.ip || null, req.headers['user-agent'] || null]
    );
    return res.json({ revoked: true });
  } catch (err) {
    console.error('[Display] revoke:', err.message);
    return res.status(500).json({ error: 'Could not switch the screen off.' });
  }
});

module.exports = { pages, feed, manage };
