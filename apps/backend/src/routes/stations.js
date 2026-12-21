/**
 * stations.js — pairing and running Lyne Station devices (migration 064,
 * lib/stations.js).
 *
 * The device (no sign-in; mounted in index.js with its own limits):
 *   POST /api/stations/pair            { platform?, app_version? } → { code, secret, expires_at }
 *   POST /api/stations/pair/collect    { secret } → waiting | expired | paired { token, station }
 *   GET  /api/stations/me              Authorization: Station <token> → what to show
 * Managing devices (a manager for their own location, an executive for any of
 * their organisation's):
 *   GET    /api/stations?branch_id=    the location's paired and waiting devices
 *   POST   /api/stations/claim         { code, kind, branch_id?, display_id?, name }
 *   DELETE /api/stations/:id           unpair: the device shows a new code within 30 s
 */
const express = require('express');
const { randomUUID, randomBytes } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { requireAuth, identify } = require('../middleware/auth');
const { requireStaffRole, assertBusinessAccess, assertBranchAccess, branchInReach } = require('../middleware/tenantAccess');
const {
  PAIRING_MINUTES, COLLECT_HOURS, STATION_CACHE_MS, sha256, newToken, newCode, showCode, readCode, forgetStation, stationByToken,
} = require('../lib/stations');

const device = express.Router();
const manage = express.Router();
const MAX_PER_BRANCH = 40;

/* What a paired device is for, as it shows it: the kiosk page, or the screen's
   own link (routes/display.js). A screen whose link was switched off says so. */
async function whatToShow(station) {
  const base = { id: station.id, kind: station.kind, name: station.name, organisation: station.business_name, location: station.branch_name, recheck_seconds: Math.round(STATION_CACHE_MS / 1000) * 2 };
  if (station.kind === 'kiosk') return { ...base, path: '/kiosk/' };
  const [rows] = await pool.query('SELECT token, name, revoked_at FROM lobby_displays WHERE id = ? LIMIT 1', [station.display_id]);
  const screen = rows[0];
  if (!screen || screen.revoked_at) return { ...base, path: null, message: 'This screen was switched off in Lyne. A manager can choose another for it.' };
  return { ...base, screen: screen.name, path: `/display/${screen.token}` };
}

const pairSchema = z.object({
  platform: z.string().trim().max(40).optional(),
  app_version: z.string().trim().max(20).optional(),
}).strict();

device.post('/pair', async (req, res) => {
  const parsed = pairSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'Check the details.' });
  const secret = randomBytes(32).toString('base64url');
  try {
    /* Codes nobody claimed are of no use to anyone once they expire. */
    await pool.query('DELETE FROM stations WHERE claimed_at IS NULL AND pairing_expires_at < NOW() - INTERVAL 1 DAY');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = newCode();
      try {
        await pool.query(
          `INSERT INTO stations (id, pairing_code, pairing_secret_hash, pairing_expires_at, platform, app_version)
           VALUES (?, ?, ?, NOW() + INTERVAL ${PAIRING_MINUTES} MINUTE, ?, ?)`,
          [randomUUID(), code, sha256(secret), parsed.data.platform || null, parsed.data.app_version || null]
        );
        return res.status(201).json({ code: showCode(code), secret, expires_in_seconds: PAIRING_MINUTES * 60 });
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
      }
    }
    return res.status(503).json({ error: 'Could not make a pairing code. Try again.' });
  } catch (err) {
    console.error('[Stations] pair:', err.message);
    return res.status(500).json({ error: 'Could not start pairing.' });
  }
});

device.post('/pair/collect', async (req, res) => {
  const secret = String(req.body?.secret || '');
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return res.status(400).json({ error: 'Check the details.' });
  try {
    const [rows] = await pool.query(
      `SELECT id, claimed_at, pairing_expires_at < NOW() AS expired, claimed_at < NOW() - INTERVAL ${COLLECT_HOURS} HOUR AS stale, revoked_at
         FROM stations WHERE pairing_secret_hash = ? LIMIT 1`,
      [sha256(secret)]
    );
    const row = rows[0];
    if (!row || row.revoked_at) return res.json({ status: 'expired' });
    if (!row.claimed_at) return res.json({ status: row.expired ? 'expired' : 'waiting' });
    if (row.stale) return res.json({ status: 'expired' });
    const token = newToken();
    /* Conditional, so the token is issued once even if the device asks twice at once. */
    const [done] = await pool.query(
      `UPDATE stations SET token_hash = ?, pairing_code = NULL, pairing_secret_hash = NULL, paired_at = NOW(), last_seen_at = NOW()
        WHERE id = ? AND token_hash IS NULL AND revoked_at IS NULL`,
      [sha256(token), row.id]
    );
    if (!done.affectedRows) return res.json({ status: 'expired' });
    const station = await stationByToken(token);
    if (!station) return res.status(500).json({ error: 'Paired, but the device could not be read back. Unpair it in Admin and try again.' });
    return res.json({ status: 'paired', token, station: await whatToShow(station) });
  } catch (err) {
    console.error('[Stations] collect:', err.message);
    return res.status(500).json({ error: 'Could not finish pairing.' });
  }
});

device.get('/me', async (req, res) => {
  try {
    const caller = await identify(req);
    if (caller?.kind !== 'station') {
      return res.status(401).json({ error: 'This device is no longer paired. A manager can pair it again.', code: 'station_unpaired' });
    }
    return res.json(await whatToShow(caller.station));
  } catch (err) {
    console.error('[Stations] me:', err.message);
    return res.status(503).json({ error: 'Could not check this device. It will try again.' });
  }
});

// ── Managing devices ────────────────────────────────────────────────────────

function audit(req, businessId, action, stationId) {
  return pool.query(
    `INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent)
     VALUES (?, ?, 'staff', ?, ?, 'station', ?, ?, ?)`,
    [randomUUID(), req.dbStaff.id, businessId, action, stationId, req.ip || null, req.headers['user-agent'] || null]
  );
}

const shape = (r) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  screen: r.screen_name || null,
  screen_switched_off: Boolean(r.display_id && (!r.screen_name || r.screen_revoked_at)),
  platform: r.platform,
  app_version: r.app_version,
  waiting_for_device: !r.paired_at,
  paired_at: r.paired_at,
  last_seen_at: r.last_seen_at,
  online: Boolean(r.last_seen_at && Date.now() - new Date(r.last_seen_at).getTime() < 3 * 60_000),
  claimed_by: r.claimed_by || null,
});

manage.get('/', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  try {
    const branchId = String(req.query.branch_id || req.dbStaff.branch_id || '');
    if (!branchId) return res.status(400).json({ error: 'branch_id is required.' });
    if (!await branchInReach(req, branchId)) return res.status(403).json({ error: 'You do not have access to this branch.' });
    const [rows] = await pool.query(
      `SELECT st.*, d.name AS screen_name, d.revoked_at AS screen_revoked_at, s.full_name AS claimed_by
         FROM stations st
         LEFT JOIN lobby_displays d ON d.id = st.display_id
         LEFT JOIN staff s ON s.id = st.claimed_by_staff_id
        WHERE st.branch_id = ? AND st.revoked_at IS NULL
          AND (st.paired_at IS NOT NULL OR st.claimed_at > NOW() - INTERVAL ${COLLECT_HOURS} HOUR)
        ORDER BY st.kind, st.name`,
      [branchId]
    );
    return res.json({ stations: rows.map(shape) });
  } catch (err) {
    console.error('[Stations] list:', err.message);
    return res.status(500).json({ error: 'Could not load the devices.' });
  }
});

const claimSchema = z.object({
  code: z.string().trim().min(1, 'Enter the code the device shows.').max(12),
  kind: z.enum(['kiosk', 'screen']),
  branch_id: z.string().trim().max(36).optional(),
  display_id: z.string().trim().max(36).optional(),
  name: z.string().trim().min(1, 'Name the device, for example Ground Floor Kiosk.').max(80),
}).strict();

manage.post('/claim', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  const parsed = claimSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the details.' });
  const { kind, name } = parsed.data;
  const code = readCode(parsed.data.code);
  if (!code) return res.status(400).json({ error: 'That is not a pairing code. It is six letters and numbers, like K7Q-4MZ.' });
  const branchId = parsed.data.branch_id || req.dbStaff.branch_id;
  if (!branchId) return res.status(400).json({ error: 'Choose a location for this device.' });
  try {
    const businessId = await branchInReach(req, branchId);
    if (!businessId) return res.status(403).json({ error: 'You do not have access to this branch.' });
    let displayId = null;
    if (kind === 'screen') {
      if (!parsed.data.display_id) return res.status(400).json({ error: 'Choose which lobby screen this TV shows.' });
      const [screens] = await pool.query('SELECT id FROM lobby_displays WHERE id = ? AND branch_id = ? AND revoked_at IS NULL LIMIT 1', [parsed.data.display_id, branchId]);
      if (!screens.length) return res.status(400).json({ error: 'That lobby screen is not at this location, or was switched off.' });
      displayId = screens[0].id;
    }
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM stations WHERE branch_id = ? AND revoked_at IS NULL AND paired_at IS NOT NULL', [branchId]);
    if (n >= MAX_PER_BRANCH) return res.status(409).json({ error: `A location can have ${MAX_PER_BRANCH} devices. Unpair one first.` });
    const notShowing = () => res.status(404).json({ error: 'No device is showing that code. Check it on the screen; a code changes every 15 minutes.' });
    const [pending] = await pool.query('SELECT id FROM stations WHERE pairing_code = ? LIMIT 1', [code]);
    if (!pending.length) return notShowing();
    /* Conditional on the row still being unclaimed and unexpired, so two
       managers typing the same code cannot both have it. */
    const [done] = await pool.query(
      `UPDATE stations SET claimed_at = NOW(), claimed_by_staff_id = ?, kind = ?, business_id = ?, branch_id = ?, display_id = ?, name = ?
        WHERE id = ? AND claimed_at IS NULL AND revoked_at IS NULL AND pairing_expires_at > NOW()`,
      [req.dbStaff.id, kind, businessId, branchId, displayId, name, pending[0].id]
    );
    if (!done.affectedRows) return notShowing();
    const [rows] = await pool.query(
      `SELECT st.*, d.name AS screen_name, d.revoked_at AS screen_revoked_at
         FROM stations st LEFT JOIN lobby_displays d ON d.id = st.display_id
        WHERE st.id = ? LIMIT 1`,
      [pending[0].id]
    );
    await audit(req, businessId, `station_paired_${kind}`, rows[0].id);
    return res.status(201).json(shape({ ...rows[0], claimed_by: req.dbStaff.full_name }));
  } catch (err) {
    console.error('[Stations] claim:', err.message);
    return res.status(500).json({ error: 'Could not pair the device.' });
  }
});

manage.delete('/:id', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, business_id, branch_id FROM stations WHERE id = ? AND revoked_at IS NULL LIMIT 1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Device not found.' });
    if (!assertBusinessAccess(req, rows[0].business_id) || !assertBranchAccess(req, rows[0].branch_id)) {
      return res.status(403).json({ error: 'You do not have access to this device.' });
    }
    await pool.query('UPDATE stations SET revoked_at = NOW(), revoked_by_staff_id = ?, pairing_code = NULL, pairing_secret_hash = NULL WHERE id = ?', [req.dbStaff.id, rows[0].id]);
    forgetStation(rows[0].id);
    await audit(req, rows[0].business_id, 'station_unpaired', rows[0].id);
    return res.json({ unpaired: true });
  } catch (err) {
    console.error('[Stations] unpair:', err.message);
    return res.status(500).json({ error: 'Could not unpair the device.' });
  }
});

module.exports = { device, manage };
