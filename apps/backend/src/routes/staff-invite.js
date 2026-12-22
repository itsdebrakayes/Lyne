/**
 * staff-invite.js — how a person gets a staff account.
 *
 * Nobody registers themselves. A manager or executive asks for the account
 * (Settings → People), DKS Technologies approves it, and the person chooses their
 * own password on the page their link opens. What an invite is lives in
 * utils/staffInvites.js; this file decides who may do what with one.
 *
 * POST   /api/staff-invite/create       ask for an account (manager, executive)
 * GET    /api/staff-invite/pending      requests and invites not yet used
 * DELETE /api/staff-invite/:id          withdraw one
 * POST   /api/staff-invite/:id/send     email the person their link again
 * POST   /api/staff-invite/look         what this code is for (the invited person)
 * POST   /api/staff-invite/redeem       set the password and create the account
 * POST   /api/staff-invite/:id/approve  DKS only
 * POST   /api/staff-invite/:id/decline  DKS only
 */
const router  = require('express').Router();
const { z }   = require('zod');
const { randomUUID: uuidv4 } = require('crypto');
const { supabaseAdmin } = require('../lib/supabaseAdmin');
const pool    = require('../db/pool');
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { requireAuth, requireRole } = require('../middleware/auth');
const { auditLog } = require('../middleware/auditLog');
const { inviteLookupLimiter } = require('../middleware/rateLimiter');
const { assertBusinessAccess, assertBranchAccess, isPlatformAdmin, scopedBranchId } = require('../middleware/tenantAccess');
const { emailAvailable } = require('../utils/emailSender');
const {
  addressTaken, createInvite, approveInvite, declineInvite, describeInvite, emailInvite, tellDks, inviteLink,
} = require('../utils/staffInvites');

function validationMessage(error) {
  return error.issues?.[0]?.message || 'Invalid request data.';
}

const idSchema = z.string().min(1).max(64);

/* Whom each role may invite: anyone below them. An executive is never invited
   here; the first one comes with the organisation (scripts/setup-organisation.js). */
const MAY_INVITE = { manager: ['line_staff', 'supervisor'], executive: ['line_staff', 'supervisor', 'manager'] };

const createInviteSchema = z.object({
  email:       z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  full_name:   z.string().trim().min(1, 'Enter their name.').max(255),
  role:        z.enum(['line_staff', 'supervisor', 'manager'], { error: 'Choose what they do.' }),
  business_id: idSchema,
  branch_id:   idSchema.optional(),
  assigned_service_id: idSchema.optional(),
});

const lookSchema = z.object({ invite_code: z.string().min(8).max(64) });

const redeemInviteSchema = lookSchema.extend({
  full_name:   z.string().trim().min(1).max(255).optional(),
  phone:       z.string().max(50).optional(),
  password:    z.string().min(8, 'Use at least 8 characters.').max(72, 'Use 72 characters or fewer.'),
});

const NO_INVITE = 'This invite link has expired or has already been used. Ask the person who invited you for a new one.';

/** The invite named in the path, if the caller may act on it; otherwise answers for them. */
async function inviteInReach(req, res, statuses) {
  const [[invite]] = await pool.query('SELECT id, business_id, branch_id, role, status FROM staff_invites WHERE id = ?', [req.params.id]);
  if (!invite || !statuses.includes(invite.status)) {
    res.status(404).json({ error: 'That invite is no longer waiting.' });
    return null;
  }
  const below = isPlatformAdmin(req) || MAY_INVITE[req.dbStaff.role_name]?.includes(invite.role);
  if (!assertBusinessAccess(req, invite.business_id) || !assertBranchAccess(req, invite.branch_id) || !below) {
    res.status(403).json({ error: 'You do not have access to this invite.' });
    return null;
  }
  return invite;
}

router.post('/create', requireAuth, requireRole('manager', 'executive'), auditLog('create_staff_invite', 'staff_invite'), async (req, res) => {
  const parsed = createInviteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const { email, full_name, role, business_id, assigned_service_id } = parsed.data;

  try {
    if (!assertBusinessAccess(req, business_id)) {
      return res.status(403).json({ error: 'You do not have permission to invite staff for this business.' });
    }
    if (!MAY_INVITE[req.dbStaff.role_name].includes(role)) {
      return res.status(403).json({ error: 'You can only invite someone who will work under you.' });
    }

    /* Everyone invited here works at one location, and a manager's is their own. */
    if (parsed.data.branch_id && !assertBranchAccess(req, parsed.data.branch_id)) {
      return res.status(403).json({ error: 'You do not have permission to invite staff for this branch.' });
    }
    const branchId = scopedBranchId(req, parsed.data.branch_id);
    if (!branchId) return res.status(400).json({ error: 'Choose where they will work.' });
    const [branches] = await pool.query('SELECT business_id FROM branches WHERE id = ? AND is_active = TRUE LIMIT 1', [branchId]);
    if (branches[0]?.business_id !== business_id) return res.status(400).json({ error: 'Branch does not belong to this business.' });

    const serviceId = role === 'line_staff' ? assigned_service_id || null : null;
    if (serviceId) {
      const [offered] = await pool.query('SELECT id FROM counters WHERE branch_id = ? AND service_id = ? AND is_active = TRUE LIMIT 1', [branchId, serviceId]);
      if (!offered.length) return res.status(400).json({ error: 'That line is not open at that location.' });
    }

    const taken = await addressTaken(pool, email, business_id);
    if (taken) return res.status(409).json({ error: taken });

    const invite = await createInvite(pool, { businessId: business_id, branchId, email, fullName: full_name, role, serviceId, invitedBy: req.dbStaff.id });
    await tellDks(pool, { businessId: business_id, id: invite.id });
    /* No code yet: DKS has not approved it, and one that will be refused is worse than none. */
    return res.status(201).json({ invite_id: invite.id, status: 'requested', invite_code: null, message: 'Request sent to DKS Technologies.' });
  } catch (err) {
    console.error('[StaffInvite] Create error:', err.message);
    return res.status(500).json({ error: 'Failed to create staff invite.' });
  }
});

router.get('/pending', requireAuth, requireRole('manager', 'executive'), async (req, res) => {
  const { business_id } = req.query;
  if (!business_id) return res.status(400).json({ error: 'business_id query parameter is required.' });
  if (!assertBusinessAccess(req, business_id)) return res.status(403).json({ error: 'You do not have access to this business.' });
  try {
    const branchId = scopedBranchId(req, req.query.branch_id);
    const [rows] = await pool.query(
      `SELECT si.id, si.email, si.full_name, si.role, si.status, si.decline_reason, si.invite_code, si.expires_at, si.created_at,
              si.branch_id, br.name AS branch_name, svc.name AS service_name, s.full_name AS invited_by_name
         FROM staff_invites si
         LEFT JOIN staff s ON si.invited_by_staff_id = s.id
         LEFT JOIN branches br ON br.id = si.branch_id
         LEFT JOIN services svc ON svc.id = si.assigned_service_id
        WHERE si.business_id = ? AND si.status IN ('requested','pending','declined') AND si.expires_at > NOW()
          ${branchId ? 'AND si.branch_id = ?' : ''}
        ORDER BY si.created_at DESC`,
      branchId ? [business_id, branchId] : [business_id]
    );
    /* The link IS the account until it is used, so it is shown only to someone
       who could have asked for it: never a manager's link to another manager. */
    const mine = MAY_INVITE[req.dbStaff.role_name] || [];
    return res.json(rows.map(({ invite_code, ...r }) => ({
      ...r, link: r.status === 'pending' && mine.includes(r.role) ? inviteLink(invite_code) : null, can_manage: mine.includes(r.role),
    })));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to fetch pending invites.' });
  }
});

router.delete('/:id', requireAuth, requireRole('manager', 'executive'), auditLog('revoke_staff_invite', 'staff_invite'), async (req, res) => {
  try {
    const invite = await inviteInReach(req, res, ['requested', 'pending', 'declined']);
    if (!invite) return undefined;
    await pool.query("UPDATE staff_invites SET status = 'revoked', revoked_at = NOW() WHERE id = ? AND business_id = ?", [invite.id, invite.business_id]);
    return res.json({ success: true, message: 'Invite revoked.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to revoke invite.' });
  }
});

router.post('/:id/send', requireAuth, requireRole('manager', 'executive'), auditLog('send_staff_invite', 'staff_invite'), async (req, res) => {
  try {
    const invite = await inviteInReach(req, res, ['pending']);
    if (!invite) return undefined;
    if (!emailAvailable()) return res.status(503).json({ error: 'Lyne cannot send email yet. Copy the link and give it to them.' });
    const sent = await emailInvite(pool, invite.id);
    return sent ? res.json({ sent }) : res.status(502).json({ error: 'The email did not go. Copy the link and give it to them.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to send the invite.' });
  }
});

router.post('/look', inviteLookupLimiter, async (req, res) => {
  const parsed = lookSchema.safeParse(req.body);
  if (!parsed.success) return res.status(404).json({ error: NO_INVITE });
  try {
    const about = await describeInvite(pool, { code: parsed.data.invite_code });
    if (!about) return res.status(404).json({ error: NO_INVITE });
    const { id: _id, code: _code, ...shown } = about;
    return res.json(shown);
  } catch (err) {
    console.error('[StaffInvite] Look error:', err.message);
    return res.status(500).json({ error: 'Could not open the invite. Try again.' });
  }
});

router.post('/redeem', inviteLookupLimiter, async (req, res) => {
  const parsed = redeemInviteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const { invite_code, full_name, phone, password } = parsed.data;

  const admin = supabaseAdmin();
  if (!admin) return res.status(503).json({ error: 'Staff sign-up is unavailable right now. Try again later.' });

  const conn = await pool.getConnection();
  let login = null;
  try {
    await conn.beginTransaction();
    const [[invite]] = await conn.query(
      "SELECT * FROM staff_invites WHERE invite_code = ? AND status = 'pending' AND expires_at > NOW() FOR UPDATE", [invite_code]);
    if (!invite) {
      await conn.rollback();
      return res.status(400).json({ error: NO_INVITE });
    }
    const [existing] = await conn.query('SELECT id FROM staff WHERE email_hash = ?', [fingerprint(invite.email)]);
    if (existing.length) {
      await conn.rollback();
      return res.status(409).json({ error: 'A staff account already exists for this email. Sign in, or ask for your password to be reset.' });
    }
    const [[role]] = await conn.query('SELECT id FROM roles WHERE name = ?', [invite.role]);

    const { data, error } = await admin.auth.admin.createUser({
      email: invite.email, password, email_confirm: true,
      user_metadata: { full_name: full_name || invite.full_name, role: invite.role, is_staff: true },
    });
    if (error) {
      await conn.rollback();
      if (error.code === 'email_exists' || /already (been )?registered/i.test(error.message || '')) {
        return res.status(409).json({ error: 'This email already has a Lyne account, for example from the phone app. Ask for an invite to your work email instead.' });
      }
      if (error.code === 'weak_password') return res.status(400).json({ error: error.message });
      console.error('[StaffInvite] Supabase createUser error:', error.message);
      return res.status(502).json({ error: 'Your account could not be created just now. Try again.' });
    }
    login = data.user.id;

    const staffId = uuidv4();
    const staffCode = `STF-${staffId.slice(0, 8).toUpperCase()}`;
    await conn.query(
      `INSERT INTO staff
         (id, business_id, branch_id, role_id, full_name, email, email_hash, phone, assigned_service_id,
          staff_code, supabase_uid, is_active, invited_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?)`,
      [staffId, invite.business_id, invite.branch_id || null, role.id, seal(full_name || invite.full_name), seal(invite.email),
        fingerprint(invite.email), seal(phone || null), invite.assigned_service_id || null, staffCode, login, invite.invited_by_staff_id]
    );
    await conn.query(
      "UPDATE staff_invites SET status = 'redeemed', redeemed_at = NOW(), redeemed_by_staff_id = ? WHERE id = ?", [staffId, invite.id]);
    await conn.commit();
    return res.status(201).json({ success: true, email: invite.email, role: invite.role, message: 'Your account is ready. Sign in with your email and password.' });
  } catch (err) {
    await conn.rollback().catch(() => {});
    /* A sign-in with no staff record behind it would block this address for good. */
    if (login) await admin.auth.admin.deleteUser(login).catch((e) => console.error('[StaffInvite] left a sign-in behind:', e.message));
    console.error('[StaffInvite] Redeem error:', err.message);
    return res.status(500).json({ error: 'Your account could not be created just now. Try again.' });
  } finally {
    conn.release();
  }
});

/* A manager cannot approve their own request: that is the whole point of the
   gate, and requireRole would let an executive through, so this checks platform
   admin explicitly. DKS normally approves with scripts/staff-requests.js. */
router.post('/:id/approve', requireAuth, auditLog('staff_invite_approve', 'staff_invite'), async (req, res) => {
  if (!isPlatformAdmin(req)) return res.status(403).json({ error: 'Only DKS Technologies can approve staff requests.' });
  try {
    const invite = await approveInvite(pool, req.params.id, req.dbStaff?.email || 'platform_admin');
    if (!invite) return res.status(404).json({ error: 'No pending request with that id.' });
    const emailed = await emailInvite(pool, invite.id);
    return res.json({
      invite_id: invite.id, invite_code: invite.invite_code, email: invite.email, full_name: invite.full_name, role: invite.role, emailed,
      message: emailed ? 'Approved. The link was emailed to them.' : 'Approved. The manager can now share the link with them.',
    });
  } catch (err) {
    console.error('approve staff request error:', err);
    return res.status(500).json({ error: 'Failed to approve the request.' });
  }
});

router.post('/:id/decline', requireAuth, auditLog('staff_invite_decline', 'staff_invite'), async (req, res) => {
  if (!isPlatformAdmin(req)) return res.status(403).json({ error: 'Only DKS Technologies can decline staff requests.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null;
  try {
    if (!(await declineInvite(pool, req.params.id, reason))) return res.status(404).json({ error: 'No pending request with that id.' });
    return res.json({ message: 'Request declined.', reason });
  } catch (err) {
    console.error('decline staff request error:', err);
    return res.status(500).json({ error: 'Failed to decline the request.' });
  }
});

module.exports = router;
