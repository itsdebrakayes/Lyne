/**
 * staff.js
 *
 * GET  /api/staff?business_id=&branch_id=  — list staff (manager/executive)
 * GET  /api/staff/:id                      — get one staff member
 * POST /api/staff                          — create staff (manager/executive)
 * PUT  /api/staff/:id                      — update staff (manager/executive)
 *
 * GET  /api/staff/me/shift                 — am I clocked in, and on a break?
 * POST /api/staff/me/clock-in              — self-service; nobody clocks in another person
 * POST /api/staff/me/break                 — here, but not available
 * POST /api/staff/me/resume                — back on the desk
 * POST /api/staff/me/clock-out             — gone for the day
 */

const router = require('express').Router();
const { randomUUID: uuidv4 } = require('crypto');
const pool = require('../db/pool');
const { sortRows } = require('../utils/sortRows');
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { requireAuth } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validate');
const { auditLog } = require('../middleware/auditLog');
const {
  requireStaffRole,
  requireBusinessAccess,
  requireBranchAccess,
  scopedBusinessId,
  scopedBranchId,
  assertBusinessAccess,
  assertBranchAccess,
  isPlatformAdmin,
} = require('../middleware/tenantAccess');
const { toPublicStaff } = require('../utils/publicShapes');
const { activeClosure, closureMessage } = require('../utils/branchClosures');
const { openSitting, closeSitting, unseat } = require('../utils/counterSittings');

const STAFF_AVAILABILITY_STATUSES = new Set(['active', 'on_leave', 'inactive']);

/* ── Role grant guard ──────────────────────────────────────────────────────
   role_id used to travel straight from the request body into the INSERT, and
   supabase_uid alongside it. Together those were a privilege escalation with a
   cross-tenant payoff:

     1. A manager POSTs /api/staff for their OWN business — which every guard
        here permits — with role_id 'role-platform-admin-001' and the
        supabase_uid of an account they control.
     2. platform_admin is the one role scopedBusinessId() and assertBusinessAccess()
        treat as unscoped, so it reads and writes EVERY tenant, not just theirs.
     3. They sign in as that account and the middleware resolves them as
        platform_admin.

   The tenant-isolation suite did not catch it because it proves a tenant cannot
   reach another tenant by CHANGING AN IDENTIFIER. This never changes an
   identifier; it changes what the caller is.

   Two rules close it. A caller may not grant a role ranked above their own, and
   platform_admin is not grantable through the tenant-facing API at all — it is
   an internal Lyne operator role. This matches the invite path, whose role enum
   has always been ['line_staff','manager','executive'].
   ──────────────────────────────────────────────────────────────────────── */
const ROLE_RANK = {
  line_staff: 1,
  kiosk_clerk: 1,
  supervisor: 2,
  manager: 3,
  executive: 4,
  platform_admin: 5,
};
const NEVER_GRANTABLE = new Set(['platform_admin']);

async function roleGrantError(req, roleId) {
  if (!roleId) return null; // PUT leaves the role alone when it is absent

  const [rows] = await pool.query('SELECT name FROM roles WHERE id = ? LIMIT 1', [roleId]);
  if (!rows.length) return { status: 400, error: 'Unknown role_id.' };

  const target = rows[0].name;
  if (NEVER_GRANTABLE.has(target)) {
    return { status: 403, error: 'That role cannot be assigned through this API.' };
  }

  const callerRole = req.dbStaff?.role_name;
  const callerRank = ROLE_RANK[callerRole] || 0;
  const targetRank = ROLE_RANK[target] || 0;
  if (!targetRank || targetRank > callerRank) {
    return { status: 403, error: 'You cannot assign a role above your own.' };
  }
  return null;
}

/* Who may EDIT whom (12 Nov 2026). roleGrantError checks the role being handed
   out; it says nothing about the person being edited. An executive has no
   branch, and assertBranchAccess passes when there is no branch to check, so a
   branch manager could deactivate, rename, re-email or DEMOTE their own
   organisation's executive (line_staff is not "above" a manager, so the grant
   check allowed it), and could do the same to a fellow manager.

   Rule: you may edit your own row, and anyone strictly below you. Executives
   may also edit other executives, because someone in the organisation has to
   be able to. platform_admin rows are never editable here. An unknown role on
   the target fails closed. */
function editRankError(req, targetId, targetRole) {
  if (isPlatformAdmin(req)) return null;
  if (targetRole === 'platform_admin') {
    return { status: 403, error: 'That account cannot be changed through this API.' };
  }
  if (req.dbStaff?.id === targetId) return null;
  const callerRole = req.dbStaff?.role_name;
  const callerRank = ROLE_RANK[callerRole] || 0;
  const targetRank = ROLE_RANK[targetRole] || Infinity;
  if (targetRank < callerRank) return null;
  if (callerRole === 'executive' && targetRole === 'executive') return null;
  return { status: 403, error: 'You cannot change the account of someone at or above your own level.' };
}

router.get('/', requireAuth, requireStaffRole('manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    /* Settings → People also lists accounts that are switched off, to switch back on. */
    const conditions = req.query.include_inactive === '1' ? ['1 = 1'] : ['s.is_active = TRUE'];
    const params = [];
    const scopedBusiness = scopedBusinessId(req, business_id);
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBusiness) { conditions.push('s.business_id = ?'); params.push(scopedBusiness); }
    if (scopedBranch)   { conditions.push('s.branch_id = ?');   params.push(scopedBranch); }

    const [rows] = await pool.query(
      `SELECT s.*, r.name AS role_name, r.label AS role_label,
              b.name AS branch_name, svc.name AS assigned_service_name
       FROM staff s
       JOIN roles r ON s.role_id = r.id
       LEFT JOIN branches b ON s.branch_id = b.id
       LEFT JOIN services svc ON s.assigned_service_id = svc.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.name`,
      params
    );
    res.json(sortRows(rows, 'role_name', 'full_name').map(toPublicStaff));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch staff.' });
  }
});

function presenceStatus(row) {
  const lastSeen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  const now = Date.now();
  const minutesSinceSeen = lastSeen ? (now - lastSeen) / 60000 : Infinity;
  if (minutesSinceSeen <= 5) return 'online';
  if (minutesSinceSeen <= 30) return 'recent';
  if (row.assignment_id) return 'scheduled';
  return 'offline';
}

router.get('/presence', requireAuth, requireStaffRole('manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    const branchId = scopedBranchId(req, req.query.branch_id);
    const conditions = ['s.is_active = TRUE', 's.business_id = ?', "r.name IN ('line_staff', 'manager')"];
    const params = [businessId];
    if (branchId) {
      conditions.push('s.branch_id = ?');
      params.push(branchId);
    }

    const [rows] = await pool.query(
      `SELECT s.id, s.full_name, s.staff_code, s.email, s.phone,
              s.branch_id, b.name AS branch_name,
              r.name AS role_name, r.label AS role_label,
              sa.id AS assignment_id, sa.shift_start, sa.shift_end,
              c.id AS counter_id, c.label AS counter_label, c.counter_number,
              svc.id AS service_id, svc.name AS service_name,
              sessions.last_seen_at
       FROM staff s
       JOIN roles r ON r.id = s.role_id
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN staff_assignments sa ON sa.staff_id = s.id AND sa.assignment_date = CURDATE()
       LEFT JOIN counters c ON c.id = sa.counter_id
       LEFT JOIN services svc ON svc.id = c.service_id
       LEFT JOIN (
         SELECT staff_id, MAX(last_seen_at) AS last_seen_at
         FROM user_sessions
         WHERE session_type = 'staff' AND expires_at > NOW()
         GROUP BY staff_id
       ) sessions ON sessions.staff_id = s.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.name`,
      params
    );

    res.json(sortRows(rows, 'role_name', 'full_name').map(row => ({
      ...row,
      presence_status: presenceStatus(row),
    })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch staff presence.' });
  }
});

router.get('/on-shift-managers', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), async (req, res) => {
  try {
    const branchId = scopedBranchId(req, req.query.branch_id || req.dbStaff.branch_id);
    if (!branchId) return res.json([]);
    const [rows] = await pool.query(
      `SELECT s.id, s.full_name, s.staff_code, s.email, s.phone,
              b.name AS branch_name,
              sessions.last_seen_at
       FROM staff s
       JOIN roles r ON r.id = s.role_id AND r.name = 'manager'
       JOIN branches b ON b.id = s.branch_id
       LEFT JOIN (
         SELECT staff_id, MAX(last_seen_at) AS last_seen_at
         FROM user_sessions
         WHERE session_type = 'staff' AND expires_at > NOW()
         GROUP BY staff_id
       ) sessions ON sessions.staff_id = s.id
       WHERE s.is_active = TRUE
         AND s.business_id = ?
         AND s.branch_id = ?
       ORDER BY sessions.last_seen_at IS NULL, sessions.last_seen_at DESC`,
      [req.dbStaff.business_id, branchId]
    );
    sortRows(rows, { by: 'last_seen_at', desc: true }, 'full_name');
    res.json(rows.map(row => ({ ...row, presence_status: presenceStatus(row) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch on-shift managers.' });
  }
});

router.get('/:id', requireAuth, requireStaffRole('manager', 'executive'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT s.*, r.name AS role_name, r.label AS role_label,
              b.name AS branch_name, svc.name AS assigned_service_name
       FROM staff s
       JOIN roles r ON s.role_id = r.id
       LEFT JOIN branches b ON s.branch_id = b.id
       LEFT JOIN services svc ON s.assigned_service_id = svc.id
       WHERE s.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Staff member not found.' });
    if (!assertBusinessAccess(req, rows[0].business_id) || !assertBranchAccess(req, rows[0].branch_id)) {
      return res.status(403).json({ error: 'You do not have access to this staff member.' });
    }
    res.json(toPublicStaff(rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch staff member.' });
  }
});

router.post('/', requireAuth, requireStaffRole('manager', 'executive'), requireBusinessAccess('body'), requireBranchAccess, auditLog('create_staff', 'staff'), validate(schemas.createStaff), async (req, res) => {
  try {
    const { business_id, branch_id, role_id, full_name, email, phone, assigned_service_id, availability_status } = req.body;
    if (!business_id || !role_id || !full_name || !email) {
      return res.status(400).json({ error: 'business_id, role_id, full_name, and email are required.' });
    }

    const grantError = await roleGrantError(req, role_id);
    if (grantError) return res.status(grantError.status).json({ error: grantError.error });
    const availabilityStatus = availability_status || 'active';
    if (!STAFF_AVAILABILITY_STATUSES.has(availabilityStatus)) {
      return res.status(400).json({ error: 'Invalid availability_status.' });
    }

    // Auto-generate staff code
    const [countRows] = await pool.query(
      'SELECT COUNT(*) AS cnt FROM staff WHERE business_id = ?',
      [scopedBusinessId(req, business_id)]
    );
    const [bizRows] = await pool.query('SELECT slug FROM businesses WHERE id = ?', [scopedBusinessId(req, business_id)]);
    const prefix = (bizRows[0]?.slug || 'STF').toUpperCase().slice(0, 4);
    const staffCode = `${prefix}-${String(countRows[0].cnt + 1).padStart(4, '0')}`;

    const id = uuidv4();
    await pool.query(
      `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash, phone, assigned_service_id, availability_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      /* supabase_uid stays NULL. Binding a MySQL staff row to a Supabase
         identity happens exactly once, in POST /api/staff-invite/redeem, and
         the uid there comes from the REDEEMER'S OWN verified token — never
         from a field an administrator can type. */
      [id, scopedBusinessId(req, business_id), scopedBranchId(req, branch_id) || null, role_id, null, staffCode, seal(full_name), seal(email), fingerprint(email), seal(phone || null), assigned_service_id || null, availabilityStatus]
    );
    const [created] = await pool.query('SELECT * FROM staff WHERE id = ?', [id]);
    /* The list and detail routes above already project through toPublicStaff;
       create and update returned the raw row, so the two endpoints that hand
       back a staff record right after writing it were the two still publishing
       password_hash and supabase_uid. Same shape as everywhere else now. */
    res.status(201).json(toPublicStaff(created[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create staff member.' });
  }
});

router.put('/:id', requireAuth, requireStaffRole('manager', 'executive'), requireBranchAccess, auditLog('update_staff', 'staff'), validate(schemas.updateStaff), async (req, res) => {
  try {
    const { branch_id, full_name, email, phone, assigned_service_id, availability_status, is_active } = req.body;
    let { role_id } = req.body;
    if (availability_status && !STAFF_AVAILABILITY_STATUSES.has(availability_status)) {
      return res.status(400).json({ error: 'Invalid availability_status.' });
    }
    const [existing] = await pool.query(
      'SELECT s.business_id, s.branch_id, r.name AS role_name FROM staff s JOIN roles r ON r.id = s.role_id WHERE s.id = ? LIMIT 1',
      [req.params.id]
    );
    if (!existing.length) return res.status(404).json({ error: 'Staff member not found.' });
    if (!assertBusinessAccess(req, existing[0].business_id) || !assertBranchAccess(req, existing[0].branch_id)) {
      return res.status(403).json({ error: 'You do not have access to this staff member.' });
    }
    const rankError = editRankError(req, req.params.id, existing[0].role_name);
    if (rankError) return res.status(rankError.status).json({ error: rankError.error });

    if (req.body.role) [[{ id: role_id }]] = await pool.query('SELECT id FROM roles WHERE name = ?', [req.body.role]);
    const grantError = await roleGrantError(req, role_id);
    if (grantError) return res.status(grantError.status).json({ error: grantError.error });
    if (is_active === false && req.dbStaff?.id === req.params.id) {
      return res.status(400).json({ error: 'You cannot switch off your own account. Ask someone else to.' });
    }
    const newBranch = scopedBranchId(req, branch_id);
    const moving = Boolean(newBranch) && newBranch !== existing[0].branch_id;
    await pool.query(
      `UPDATE staff SET
         section_id          = IF(?, NULL, section_id),
         branch_id           = COALESCE(?, branch_id),
         role_id             = COALESCE(?, role_id),
         full_name           = COALESCE(?, full_name),
         email               = COALESCE(?, email),
         email_hash          = COALESCE(?, email_hash),
         phone               = COALESCE(?, phone),
         assigned_service_id = IF(?, ?, COALESCE(?, assigned_service_id)),
         availability_status = COALESCE(?, availability_status),
         is_active           = COALESCE(?, is_active),
         updated_at          = NOW()
       WHERE id = ?`,
      /* supabase_uid is deliberately NOT updatable here — see the role grant
         guard above. Rebinding an existing staff row to a different Supabase
         identity is the second half of the escalation, and it has no legitimate
         caller: the invite redemption flow owns that binding. */
      [moving, newBranch, role_id, seal(full_name ?? null), seal(email ?? null), fingerprint(email), seal(phone ?? null),
        moving, assigned_service_id ?? null, assigned_service_id, availability_status, is_active, req.params.id]
    );
    /* Someone who has moved or left is not at a desk here any more, and an
       assignment left behind would show it as staffed. */
    if (moving || is_active === false) await unseat(pool, { staffId: req.params.id });
    const [updated] = await pool.query('SELECT * FROM staff WHERE id = ?', [req.params.id]);
    res.json(toPublicStaff(updated[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update staff member.' });
  }
});


/* ── ATTENDANCE ─────────────────────────────────────────────────────────────
 *
 * Being at work, as distinct from being rostered. staff_assignments already
 * says who is SUPPOSED to be on a desk today; nothing said who turned up, so
 * "Desks Covered 4 of 25" counted the roster rather than the room.
 *
 * Every one of these acts on the CALLER and nobody else. A supervisor clocking
 * their staff in is a supervisor guessing, and the number is only worth having
 * if the person it describes is the one who pressed the button. Managers still
 * see the result; they just do not author it.
 */

/**
 * Tell the people in a line that a window just closed.
 *
 * A queue is a promise about time, and the promise changes the moment a counter
 * empties — everybody behind that window is now waiting longer than the number
 * they were shown when they joined. Until now nothing said so: the estimate
 * quietly drifted and the customer found out by standing there.
 *
 * Only the line that actually lost the window, and only people still waiting on
 * it. A branch-wide announcement would reach customers whose service was never
 * affected, and the fastest way to teach somebody to ignore notifications is to
 * send them ones that are not about them.
 *
 * Best-effort by design: a clerk's break must never fail because a notification
 * could not be written. The caller does not await this.
 */
async function notifyLineOfClosedWindow(shift, staff, reason) {
  if (!shift?.counter_id) return 0;
  try {
    const [rows] = await pool.query(
      `SELECT c.service_id, s.name AS service_name, c.label AS counter_label,
              (SELECT COUNT(*) FROM counters c2
                JOIN staff_assignments sa2 ON sa2.counter_id = c2.id AND sa2.assignment_date = CURDATE()
                JOIN staff_shifts sh2 ON sh2.staff_id = sa2.staff_id
                 AND sh2.clocked_out_at IS NULL AND sh2.on_break_since IS NULL
               WHERE c2.service_id = c.service_id AND c2.is_active = TRUE) AS windows_left
         FROM counters c
         JOIN services s ON s.id = c.service_id
        WHERE c.id = ? LIMIT 1`,
      [shift.counter_id]
    );
    if (!rows.length) return 0;
    const { service_id: serviceId, service_name: serviceName, windows_left: windowsLeft } = rows[0];

    /* Said plainly, and without a number we cannot stand behind: the new wait
       is not recomputed here, so the message says the direction of the change
       rather than inventing a figure that the next poll would contradict. */
    const message = Number(windowsLeft) > 0
      ? `A window serving ${serviceName} has just closed${reason === 'break' ? ' for a break' : ''}. ${windowsLeft} still open — your wait may be a little longer than the estimate.`
      : `The last window serving ${serviceName} has just closed${reason === 'break' ? ' for a break' : ''}. Your place is safe; we will update your wait as soon as a window reopens.`;

    const [result] = await pool.query(
      `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message)
       SELECT UUID(), t.user_id, t.id, 'queue_update', 'push', ?
         FROM queue_tickets t
         JOIN queues q ON q.id = t.queue_id
        WHERE q.service_id = ?
          AND q.queue_date = CURDATE()
          AND t.status IN ('waiting', 'called')
          AND t.user_id IS NOT NULL`,
      [message, serviceId]
    );
    return result.affectedRows || 0;
  } catch (err) {
    console.error('window-closed notification failed:', err.message);
    return 0;
  }
}

/** The caller's open shift, or null. Also used by the desk to decide its gate. */
async function openShiftFor(staffId) {
  const [rows] = await pool.query(
    `SELECT sh.id, sh.staff_id, sh.branch_id, sh.counter_id, sh.clocked_in_at, sh.on_break_since, sh.break_seconds,
            c.label AS counter_label, svc.name AS service_name
       FROM staff_shifts sh
       LEFT JOIN counters c ON c.id = sh.counter_id
       LEFT JOIN services svc ON svc.id = c.service_id
      WHERE sh.staff_id = ? AND sh.clocked_out_at IS NULL
      LIMIT 1`,
    [staffId]
  );
  return rows[0] || null;
}

function shiftView(shift) {
  if (!shift) return { on_shift: false, on_break: false, shift: null };
  return {
    on_shift: true,
    on_break: Boolean(shift.on_break_since),
    shift: {
      counter_label: shift.counter_label || null,
      service_name: shift.service_name || null,
      id: shift.id,
      clocked_in_at: shift.clocked_in_at,
      on_break_since: shift.on_break_since,
      break_seconds: Number(shift.break_seconds || 0),
      counter_id: shift.counter_id,
    },
  };
}

/**
 * A window has just gone quiet: whoever runs that part of the floor hears at once,
 * so they can put someone on it if they want to. Best-effort, like the message to
 * the line: a break must not fail because a notification could not be written.
 */
async function tellSupervisorsOfBreak(shift, staff) {
  try {
    const [[desk]] = await pool.query(
      `SELECT c.label, c.service_id,
              (SELECT COUNT(*) FROM queue_tickets t JOIN queues q ON q.id = t.queue_id
                WHERE q.service_id = c.service_id AND q.branch_id = c.branch_id AND q.queue_date = CURDATE() AND t.status = 'waiting') AS waiting
         FROM counters c WHERE c.id = ?`, [shift.counter_id || null]);
    const [supervisors] = await pool.query(
      `SELECT s.id FROM staff s JOIN roles r ON r.id = s.role_id
        WHERE r.name = 'supervisor' AND s.is_active = TRUE AND s.branch_id = ?
          AND (s.section_id IS NULL OR ? IS NULL OR EXISTS
               (SELECT 1 FROM branch_section_services x WHERE x.section_id = s.section_id AND x.service_id = ?))`,
      [staff.branch_id, desk?.service_id || null, desk?.service_id || null]);
    if (!supervisors.length) return;
    const where = desk ? ` ${desk.label} is closed until they return or you place someone on it.${Number(desk.waiting) ? ` ${desk.waiting} waiting for that service.` : ''}` : '';
    await pool.query(
      `INSERT INTO notifications (id, user_id, staff_id, sent_by_staff_id, ticket_id, notification_type, channel, message, is_read, sent_at) VALUES ?`,
      [supervisors.map((s) => [uuidv4(), null, s.id, staff.id, null, 'staffing_alert', 'in_app', `${staff.full_name} has gone on a break.${where}`, false, new Date()])]);
  } catch (err) {
    console.error('break notice to supervisors failed:', err.message);
  }
}

router.get('/me/shift', requireAuth, async (req, res) => {
  if (!req.dbStaff) return res.status(403).json({ error: 'Staff only.' });
  try {
    res.json(shiftView(await openShiftFor(req.dbStaff.id)));
  } catch (err) {
    console.error('shift read error:', err);
    res.status(500).json({ error: 'Could not read your shift.' });
  }
});

router.post('/me/clock-in', requireAuth, async (req, res) => {
  if (!req.dbStaff) return res.status(403).json({ error: 'Staff only.' });
  try {
    const existing = await openShiftFor(req.dbStaff.id);
    // Idempotent: pressing it twice is the same shift, not an error to explain.
    if (existing) return res.json(shiftView(existing));

    /* Nobody clocks in to a closed branch. Managers and executives can, because
       a closure is often exactly when they are needed. */
    if (!['manager', 'executive'].includes(req.dbStaff.role_name)) {
      const closure = await activeClosure(pool, req.dbStaff.branch_id);
      if (closure) return res.status(409).json({ error: closureMessage(closure) });
    }

    /* Record the desk they are actually on, from today's roster. Kept on the
       shift even if the roster moves them later, so the record says where they
       were rather than where they ended up. */
    const [seat] = await pool.query(
      'SELECT counter_id FROM staff_assignments WHERE staff_id = ? AND assignment_date = CURDATE() LIMIT 1',
      [req.dbStaff.id]
    );

    await pool.query(
      `INSERT INTO staff_shifts (id, staff_id, branch_id, counter_id, clocked_in_at)
       VALUES (?, ?, ?, ?, NOW())`,
      [uuidv4(), req.dbStaff.id, req.dbStaff.branch_id || null, seat[0]?.counter_id || null]
    );
    const opened = await openShiftFor(req.dbStaff.id);
    await openSitting(pool, { counterId: opened?.counter_id, staffId: req.dbStaff.id, shiftId: opened?.id });
    res.status(201).json(shiftView(opened));
  } catch (err) {
    /* uk_one_open_shift. Two presses that raced each other are still one shift,
       so this reads the winner rather than reporting a collision at somebody
       standing at a counter. */
    if (err && err.code === 'ER_DUP_ENTRY') {
      return res.json(shiftView(await openShiftFor(req.dbStaff.id)));
    }
    console.error('clock-in error:', err);
    res.status(500).json({ error: 'Could not clock you in.' });
  }
});

router.post('/me/break', requireAuth, async (req, res) => {
  if (!req.dbStaff) return res.status(403).json({ error: 'Staff only.' });
  try {
    const shift = await openShiftFor(req.dbStaff.id);
    if (!shift) return res.status(400).json({ error: 'Clock in before taking a break.' });
    if (shift.on_break_since) return res.json(shiftView(shift));

    await pool.query('UPDATE staff_shifts SET on_break_since = NOW() WHERE id = ?', [shift.id]);
    await closeSitting(pool, req.dbStaff.id, 'break');
    tellSupervisorsOfBreak(shift, req.dbStaff);
    // Not awaited: a break must not fail because a notification could not send.
    notifyLineOfClosedWindow(shift, req.dbStaff, 'break');
    res.json(shiftView(await openShiftFor(req.dbStaff.id)));
  } catch (err) {
    console.error('break error:', err);
    res.status(500).json({ error: 'Could not start your break.' });
  }
});

router.post('/me/resume', requireAuth, async (req, res) => {
  if (!req.dbStaff) return res.status(403).json({ error: 'Staff only.' });
  try {
    const shift = await openShiftFor(req.dbStaff.id);
    if (!shift) return res.status(400).json({ error: 'You are not clocked in.' });
    if (!shift.on_break_since) return res.json(shiftView(shift));

    /* Accumulate in the database, from the stored timestamp — not from a
       duration the client worked out. A phone that slept through the break, or
       a tab reopened an hour later, must not decide how long it was. */
    await pool.query(
      `UPDATE staff_shifts
          SET break_seconds  = break_seconds + TIMESTAMPDIFF(SECOND, on_break_since, NOW()),
              on_break_since = NULL
        WHERE id = ? AND on_break_since IS NOT NULL`,
      [shift.id]
    );
    await openSitting(pool, { counterId: shift.counter_id, staffId: req.dbStaff.id, shiftId: shift.id });
    res.json(shiftView(await openShiftFor(req.dbStaff.id)));
  } catch (err) {
    console.error('resume error:', err);
    res.status(500).json({ error: 'Could not end your break.' });
  }
});

router.post('/me/clock-out', requireAuth, async (req, res) => {
  if (!req.dbStaff) return res.status(403).json({ error: 'Staff only.' });
  try {
    const shift = await openShiftFor(req.dbStaff.id);
    if (!shift) return res.json({ on_shift: false, on_break: false, shift: null });

    // Close an open break in the same statement, or its minutes are lost.
    await pool.query(
      `UPDATE staff_shifts
          SET break_seconds = break_seconds
                + IF(on_break_since IS NULL, 0, TIMESTAMPDIFF(SECOND, on_break_since, NOW())),
              on_break_since = NULL,
              clocked_out_at = NOW()
        WHERE id = ? AND clocked_out_at IS NULL`,
      [shift.id]
    );
    /* Only if they were actually available. Clocking out from a break closed
       nothing new — the window was already dark, and saying so twice is how a
       useful alert becomes noise. */
    await closeSitting(pool, req.dbStaff.id, 'clock_out');
    if (!shift.on_break_since) notifyLineOfClosedWindow(shift, req.dbStaff, 'clock_out');
    res.json({ on_shift: false, on_break: false, shift: null });
  } catch (err) {
    console.error('clock-out error:', err);
    res.status(500).json({ error: 'Could not clock you out.' });
  }
});

module.exports = router;
