/**
 * notifications.js
 *
 * GET  /api/notifications          — get notifications for current user
 * POST /api/notifications          — send a notification (staff/system)
 * PUT  /api/notifications/:id/read — mark as read
 * PUT  /api/notifications/read-all — mark all as read
 */

const router = require('express').Router();
const { randomUUID: uuidv4 } = require('crypto');
const pool = require('../db/pool');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { auditLog } = require('../middleware/auditLog');
const { validate, schemas } = require('../middleware/validate');
const { requireStaffRole, requireTicketAccess } = require('../middleware/tenantAccess');
const { authLimiter } = require('../middleware/rateLimiter');

router.get('/', requireAuth, async (req, res) => {
  try {
    const userId  = req.dbUser?.id || null;
    const staffId = req.dbStaff?.id || null;
    if (!userId && !staffId) return res.status(403).json({ error: 'User account required.' });

    // Addressed to me as a customer OR as a member of staff. Staff-addressed
    // rows are how a manager asks a supervisor to staff a counter.
    const [rows] = await pool.query(
      `SELECT n.*, t.ticket_number, sender.full_name AS sent_by_name
       FROM notifications n
       LEFT JOIN queue_tickets t ON n.ticket_id = t.id
       LEFT JOIN staff sender    ON n.sent_by_staff_id = sender.id
       WHERE (? IS NOT NULL AND n.user_id  = ?)
          OR (? IS NOT NULL AND n.staff_id = ?)
       ORDER BY n.sent_at DESC
       LIMIT 50`,
      [userId, userId, staffId, staffId]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch notifications.' });
  }
});

/* Signing out must stop this phone getting the account's alerts: before this,
   a signed-out phone kept receiving "you're being called" for the last person
   until somebody else signed in. The token alone identifies the device, so no
   sign-in is needed: the app calls this after the session is gone, or on the
   next launch if it was offline at the time. */
router.post('/unregister-device', authLimiter, optionalAuth, async (req, res) => {
  const token = typeof req.body?.expo_push_token === 'string' ? req.body.expo_push_token.trim() : '';
  if (!token || token.length > 255) return res.status(400).json({ error: 'expo_push_token is required.' });
  try {
    /* Pre-auth by design so sign-out can clear the token with no session. But
       when a session IS present, scope the delete to the caller's own tokens, so
       one account cannot unregister another device by its token value alone. */
    if (req.dbUser?.id) {
      await pool.query('DELETE FROM device_push_tokens WHERE expo_push_token = ? AND user_id = ?', [token, req.dbUser.id]);
    } else {
      await pool.query('DELETE FROM device_push_tokens WHERE expo_push_token = ?', [token]);
    }
    res.json({ removed: true });
  } catch (err) {
    console.error('unregister-device:', err.message);
    res.status(500).json({ error: 'Failed to unregister device.' });
  }
});

router.post('/register-device', requireAuth, validate(schemas.registerDevice), async (req, res) => {
  try {
    const userId = req.dbUser?.id;
    if (!userId) return res.status(403).json({ error: 'User account required.' });
    const { expo_push_token, platform, device_name } = req.body;
    if (!expo_push_token) return res.status(400).json({ error: 'expo_push_token is required.' });
    const id = uuidv4();
    await pool.query(
      `INSERT INTO device_push_tokens
         (id, user_id, expo_push_token, platform, device_name, is_active, last_seen_at)
       VALUES (?, ?, ?, ?, ?, TRUE, NOW())
       ON DUPLICATE KEY UPDATE
         user_id = VALUES(user_id),
         platform = VALUES(platform),
         device_name = VALUES(device_name),
         is_active = TRUE,
         last_seen_at = NOW()`,
      [id, userId, expo_push_token, platform || null, device_name || null]
    );
    const [rows] = await pool.query('SELECT * FROM device_push_tokens WHERE expo_push_token = ?', [expo_push_token]);
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to register device.' });
  }
});

router.post('/', requireAuth, requireStaffRole('line_staff', 'manager', 'executive', 'platform_admin'), requireTicketAccess, validate(schemas.sendNotification), async (req, res) => {
  try {
    const { user_id, ticket_id, notification_type, channel, message } = req.body;
    if (!user_id || !ticket_id || !notification_type || !message) {
      return res.status(400).json({ error: 'user_id, ticket_id, notification_type, and message are required.' });
    }
    const [ticketRows] = await pool.query('SELECT user_id FROM queue_tickets WHERE id = ? LIMIT 1', [ticket_id]);
    if (!ticketRows.length || ticketRows[0].user_id !== user_id) {
      return res.status(403).json({ error: 'Notification recipient must own the authorized ticket.' });
    }
    const id = uuidv4();
    await pool.query(
      `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, user_id, ticket_id, notification_type, channel || 'push', message]
    );
    const [created] = await pool.query('SELECT * FROM notifications WHERE id = ?', [id]);
    res.status(201).json(created[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to send notification.' });
  }
});


/**
 * POST /api/notifications/staff-request
 *
 * A manager asking the supervisor of a branch to do something that is the
 * supervisor's job — staffing a counter, principally. Managers deliberately
 * cannot move people onto desks themselves; the section board belongs to the
 * supervisor, and two people rearranging the same floor is how a queue stalls.
 *
 * Addressed to every active supervisor at the branch, because "the supervisor"
 * is a shift, not a person.
 */
router.post('/staff-request', requireAuth, requireStaffRole('manager', 'executive'), auditLog('message_staff', 'staff'), validate(schemas.staffRequest), async (req, res) => {
  try {
    const { branch_id: branchId, message, request_type: requestType } = req.body || {};
    const from = req.dbStaff;
    if (!from) return res.status(403).json({ error: 'Staff account required.' });

    const targetBranch = branchId || from.branch_id;
    if (!targetBranch) return res.status(400).json({ error: 'branch_id is required.' });
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'message is required.' });
    }

    // Scoped to the sender's own business — a manager cannot page another
    // organisation's floor.
    const [supervisors] = await pool.query(
      `SELECT s.id
         FROM staff s
         JOIN roles r ON s.role_id = r.id
         JOIN branches b ON s.branch_id = b.id
        WHERE r.name = 'supervisor'
          AND s.is_active = TRUE
          AND s.branch_id = ?
          AND b.business_id = ?`,
      [targetBranch, from.business_id]
    );

    if (!supervisors.length) {
      // Say so plainly rather than reporting a send that reached nobody.
      return res.status(404).json({ error: 'No active supervisor is assigned to this branch.' });
    }

    const type = requestType === 'staffing' ? 'staffing_alert' : 'assignment_request';
    const values = supervisors.map((sup) => [
      uuidv4(), null, sup.id, from.id, null, type, 'in_app', String(message).trim(), false, new Date(),
    ]);

    await pool.query(
      `INSERT INTO notifications
         (id, user_id, staff_id, sent_by_staff_id, ticket_id, notification_type, channel, message, is_read, sent_at)
       VALUES ?`,
      [values]
    );

    res.status(201).json({ message: 'Request sent.', recipients: supervisors.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to send the request.' });
  }
});

/**
 * POST /api/notifications/staff-message — a note from one member of staff to
 * another, and the reply to it.
 *
 * The Help & Support panels on the manager and executive dashboards each
 * carried a "Message Your Executive" / "Start A Conversation" button with no
 * onClick. They rendered, they highlighted on hover, and they did nothing —
 * which is worse than their absence, because somebody with a real question
 * spends their one attempt on them and concludes the product ignores them.
 *
 * ADDRESSED BY ROLE, NOT BY PERSON, for the same reason /staff-request is: an
 * executive is a post, not an individual, and a manager asking "can we raise
 * the counter target" wants whoever holds that post today — not a name they
 * picked from a list who may be on leave. Every active holder of the role in
 * the sender's own business receives it.
 *
 * A REPLY is the one case that is addressed to a person: it goes back to
 * whoever sent the message being replied to, and only the actual recipient of
 * that message may send it. Without that check, any member of staff who could
 * guess a notification id could inject a message into a conversation they were
 * never part of.
 */
router.post('/staff-message', requireAuth, validate(schemas.staffMessage), async (req, res) => {
  try {
    const from = req.dbStaff;
    if (!from) return res.status(403).json({ error: 'Staff account required.' });

    const { to, branch_id: branchId, subject, message, in_reply_to: inReplyTo } = req.body || {};
    const body = String(message || '').trim();
    if (!body) return res.status(400).json({ error: 'message is required.' });

    let recipients = [];
    let type = 'staff_message';

    if (inReplyTo) {
      /* Only the person the original was addressed to may reply to it, and the
         reply goes to its sender. Both halves are checked in one query so a
         forged id cannot reach anybody. */
      const [[original]] = await pool.query(
        `SELECT n.sent_by_staff_id, s.business_id
           FROM notifications n
           JOIN staff s ON s.id = n.sent_by_staff_id
          WHERE n.id = ? AND n.staff_id = ?
          LIMIT 1`,
        [inReplyTo, from.id]
      );
      if (!original || !original.sent_by_staff_id) {
        return res.status(404).json({ error: 'That message is not one you can reply to.' });
      }
      if (String(original.business_id) !== String(from.business_id)) {
        return res.status(403).json({ error: 'That message is not one you can reply to.' });
      }
      recipients = [{ id: original.sent_by_staff_id }];
      type = 'staff_reply';
    } else {
      /* Scoped to the sender's own business, always. For a role that belongs to
         a branch, scoped to a branch as well — otherwise "message the manager"
         from one branch pages every manager in the company. An executive is
         company-wide and has no branch. */
      const branchScoped = to === 'manager' || to === 'supervisor' || to === 'line_staff';
      const targetBranch = branchId || from.branch_id;
      if (branchScoped && !targetBranch) {
        return res.status(400).json({ error: 'branch_id is required for that recipient.' });
      }

      const params = [to, from.business_id];
      let sql = `SELECT s.id
                   FROM staff s
                   JOIN roles r ON r.id = s.role_id
                  WHERE r.name = ? AND s.is_active = TRUE AND s.business_id = ?`;
      if (branchScoped) { sql += ' AND s.branch_id = ?'; params.push(targetBranch); }
      sql += ' AND s.id <> ?'; params.push(from.id);

      const [rows] = await pool.query(sql, params);
      recipients = rows;

      if (!recipients.length) {
        /* Say so rather than reporting a send that reached nobody — the old
           button at least failed silently in a way nobody could misread as
           success. */
        return res.status(404).json({
          error: `No active ${String(to).replace('_', ' ')} is set up to receive this yet.`,
        });
      }
    }

    const text = subject ? `${String(subject).trim()}: ${body}` : body;
    const values = recipients.map((r) => [
      uuidv4(), null, r.id, from.id, null, type, 'in_app', text, false, new Date(),
    ]);
    await pool.query(
      `INSERT INTO notifications
         (id, user_id, staff_id, sent_by_staff_id, ticket_id, notification_type, channel, message, is_read, sent_at)
       VALUES ?`,
      [values]
    );

    res.status(201).json({ message: 'Sent.', recipients: recipients.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to send the message.' });
  }
});

router.put('/:id/read', requireAuth, async (req, res) => {
  try {
    await pool.query(
      `UPDATE notifications SET is_read = TRUE
        WHERE id = ?
          AND ((? IS NOT NULL AND user_id = ?) OR (? IS NOT NULL AND staff_id = ?))`,
      [req.params.id, req.dbUser?.id || null, req.dbUser?.id || null,
       req.dbStaff?.id || null, req.dbStaff?.id || null]
    );
    res.json({ message: 'Marked as read.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to mark notification as read.' });
  }
});

router.put('/read-all', requireAuth, async (req, res) => {
  try {
    await pool.query(
      `UPDATE notifications SET is_read = TRUE
        WHERE (? IS NOT NULL AND user_id = ?) OR (? IS NOT NULL AND staff_id = ?)`,
      [req.dbUser?.id || null, req.dbUser?.id || null,
       req.dbStaff?.id || null, req.dbStaff?.id || null]
    );
    res.json({ message: 'All notifications marked as read.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to mark all as read.' });
  }
});

module.exports = router;
