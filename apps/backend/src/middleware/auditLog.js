/**
 * auditLog.js — Audit logging for sensitive data access in LYNE
 *
 * Logs all sensitive reads and writes to the audit_logs table.
 * This middleware should be applied to any route that accesses or
 * modifies sensitive data: TRN, national ID, customer profiles,
 * OCR submissions, and staff records.
 *
 * Usage:
 *   const { auditLog } = require('../middleware/auditLog');
 *   router.get('/customers/:id', requireAuth, auditLog('read_customer'), handler);
 *
 * Log schema (audit_logs table):
 *   id, actor_id, actor_type, action, resource_type, resource_id,
 *   ip_address, user_agent, created_at
 */
const { randomUUID: uuidv4 } = require('crypto');
const pool = require('../db/pool');

/**
 * Writes one entry now, for a route that must not go on without it (a full copy
 * of the records leaving) or whose action says more than its name (which number
 * of years was chosen). Everything else uses the middleware below.
 */
async function writeAudit(req, action, resourceType, resourceId, { anonymous = false, db = pool } = {}) {
  const actorType = req.station ? 'station' : req.dbStaff ? 'staff' : (req.dbUser ? 'user' : 'anonymous');
  const businessId = req.dbStaff?.business_id || req.body?.business_id || req.query?.business_id || null;
  await db.query(
    `INSERT INTO audit_logs
       (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uuidv4(), anonymous ? null : (req.station?.id || req.dbStaff?.id || req.dbUser?.id || null), actorType, businessId, action, resourceType,
      ...(anonymous ? [null, null, null] : [resourceId, req.ip || req.connection?.remoteAddress || null, req.headers['user-agent'] || null])]
  );
}

/**
 * Create an audit log middleware for a specific action.
 *
 * @param {string} action - The action being performed (e.g., 'read_customer', 'update_staff')
 * @param {string} resourceType - The type of resource (e.g., 'customer', 'staff', 'ocr_submission')
 * @param {Function} [getResourceId] - Optional function(req) => string to extract resource ID
 * @param {{ anonymous?: boolean }} [options] - anonymous: record only that the action
 *   happened and when. Used for account deletion, where keeping the person's ID, IP
 *   address or device would defeat the deletion the record is proof of.
 * @returns {Function} Express middleware
 */
function auditLog(action, resourceType, getResourceId, { anonymous = false } = {}) {
  return async (req, res, next) => {
    /* Written once the answer is known, so a change the server refused is never
       shown as made. 'close' also fires when the person's connection drops first. */
    res.once('close', async () => {
      try {
        const resourceId = getResourceId ? getResourceId(req) : (req.params.id || null);
        await writeAudit(req, res.statusCode >= 400 ? `${action}_refused` : action, resourceType, resourceId, { anonymous });
      } catch (err) {
        // Never let audit logging break the main request
        console.error('[AuditLog] Failed to write audit log:', err.message);
      }
    });
    next();
  };
}

module.exports = { auditLog, writeAudit };
