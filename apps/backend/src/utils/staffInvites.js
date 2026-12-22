/**
 * staffInvites.js — what an invite is, wherever it is made: Settings → People
 * (routes/staff-invite.js), DKS's approval script (scripts/staff-requests.js) and
 * the set-up of a whole organisation (scripts/setup-organisation.js).
 *
 * The person invited chooses their own password on the page the link opens. Nobody
 * who asked for the account, and nobody at DKS, ever knows it.
 */
const crypto = require('crypto');
const { randomUUID } = crypto;
const { seal, fingerprint } = require('../lib/fieldCrypto');
const { sendEmail, escapeHtml, SUPPORT } = require('./emailSender');
const { SECTOR_JOIN, SECTOR_COLUMNS, shapeTerms } = require('./sectorTerms');

/** Days a person has to use an approved invite, and days a request waits for DKS. */
const CODE_DAYS = 7;
const REQUEST_DAYS = 30;

const newCode = () => crypto.randomBytes(24).toString('base64url');

/** The page where an invited person sets up their account. */
function inviteLink(code) {
  const site = String(process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/+$/, '');
  return site ? `${site}/#/invite/${code}` : null;
}

/**
 * Why this address cannot be invited, or null. One address is one Lyne staff
 * account everywhere (uk_staff_email_hash), so a second is refused here rather
 * than after the person has chosen a password.
 */
async function addressTaken(db, email, businessId) {
  const [staff] = await db.query('SELECT business_id, is_active FROM staff WHERE email_hash = ? LIMIT 1', [fingerprint(email)]);
  if (staff.length) {
    if (staff[0].business_id !== businessId) return 'That email address cannot be invited. Use a different one, or contact Lyne support.';
    return staff[0].is_active
      ? 'Someone with that email address already has an account here.'
      : 'That person had an account here and it is switched off. Switch it back on instead.';
  }
  const [waiting] = await db.query(
    "SELECT id FROM staff_invites WHERE email_hash = ? AND business_id = ? AND status IN ('requested','pending') AND expires_at > NOW() LIMIT 1",
    [fingerprint(email), businessId]
  );
  return waiting.length ? 'That email address already has an invite waiting.' : null;
}

/** Records the invite. `approved` makes its code usable at once; otherwise it waits for DKS. */
async function createInvite(db, { businessId, branchId = null, email, fullName, role, serviceId = null, invitedBy = null, approved = false, approvedBy = null, days }) {
  const id = randomUUID();
  const code = newCode();
  const expiresAt = new Date(Date.now() + (days || (approved ? CODE_DAYS : REQUEST_DAYS)) * 86_400_000);
  await db.query(
    `INSERT INTO staff_invites
       (id, business_id, branch_id, email, email_hash, full_name, role, assigned_service_id, invite_code,
        invited_by_staff_id, expires_at, status, approved_at, approved_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, businessId, branchId, seal(email), fingerprint(email), seal(fullName), role, serviceId, code,
      invitedBy, expiresAt, approved ? 'pending' : 'requested', approved ? new Date() : null, approved ? approvedBy : null]
  );
  return { id, code, expiresAt };
}

/** DKS's answer, in the Activity Log of the organisation that asked. */
const logAnswer = (db, id, action) => db.query(
  `INSERT INTO audit_logs (id, actor_type, business_id, action, resource_type, resource_id)
   SELECT ?, 'system', business_id, ?, 'staff_invite', id FROM staff_invites WHERE id = ?`, [randomUUID(), action, id]);

/** Turns a request into a usable invite. The person's days to use it start now. */
async function approveInvite(db, id, by) {
  const [rows] = await db.query(
    "SELECT id, invite_code, email, full_name, role FROM staff_invites WHERE id = ? AND status = 'requested' LIMIT 1", [id]);
  if (!rows.length) return null;
  await db.query(
    `UPDATE staff_invites SET status = 'pending', approved_at = NOW(), expires_at = NOW() + INTERVAL ${CODE_DAYS} DAY, approved_by = ? WHERE id = ?`,
    [by, id]);
  await logAnswer(db, id, 'account_approved');
  return rows[0];
}

async function declineInvite(db, id, reason) {
  const [result] = await db.query(
    "UPDATE staff_invites SET status = 'declined', decline_reason = ? WHERE id = ? AND status = 'requested'", [reason, id]);
  if (!result.affectedRows) return false;
  await logAnswer(db, id, 'account_declined');
  return true;
}

/** Who invited this person, to what, in the organisation's own words. */
async function describeInvite(db, { id = null, code = null }) {
  const [[row]] = await db.query(
    `SELECT i.id, i.email, i.full_name, i.role, i.invite_code, i.expires_at, b.name AS business, b.sector, br.name AS branch,
            ${SECTOR_COLUMNS}
       FROM staff_invites i
       JOIN businesses b ON b.id = i.business_id
       ${SECTOR_JOIN}
       LEFT JOIN branches br ON br.id = i.branch_id
      WHERE ${id ? 'i.id = ?' : 'i.invite_code = ?'} AND i.status = 'pending' AND i.expires_at > NOW()`,
    [id || code]);
  if (!row) return null;
  return {
    id: row.id, email: row.email, full_name: row.full_name, business: row.business, branch: row.branch || null,
    role: row.role, role_title: shapeTerms(row).roles[row.role], code: row.invite_code, expires_at: row.expires_at,
  };
}

const SANS = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function inviteEmail(about, link) {
  const place = [about.business, about.branch].filter(Boolean).join(', ');
  const until = new Date(about.expires_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Jamaica' });
  const how = 'Open the link, choose your own password, and sign in. Lyne never sends or asks for a password by email.';
  const row = (label, value) => (value ? `<tr><td style="padding:9px 0;border-top:1px solid #E6EBF4;${SANS};font-size:14px;line-height:21px;color:#6B7690;width:76px;vertical-align:top;">${label}</td><td style="padding:9px 0;border-top:1px solid #E6EBF4;${SANS};font-size:15px;line-height:21px;color:#0B1B3F;font-weight:600;">${escapeHtml(value)}</td></tr>` : '');
  return {
    subject: `Set up your Lyne account for ${about.business}`,
    text: [`You have been invited to use Lyne at ${place}, as ${about.role_title}.`, how, link, `The link works until ${until}.`, `Questions? ${SUPPORT}`].join('\n\n'),
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>Lyne</title></head>
<body style="margin:0;padding:0;background:#F4F6FA;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4F6FA" style="background:#F4F6FA;"><tr><td align="center" style="padding:40px 16px 44px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td height="3" bgcolor="#1A4BD8" style="height:3px;line-height:3px;font-size:0;border-radius:18px 18px 0 0;background:#1A4BD8;background:linear-gradient(90deg,#1237B3,#5CC4F8);">&nbsp;</td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #E6EBF4;border-top:0;border-radius:0 0 18px 18px;padding:40px 32px 40px;">
<img src="https://uselyne.com/lyne-logo-dark.png" width="132" alt="Lyne" style="display:block;width:132px;height:auto;border:0;font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:34px;color:#0B1B3F;">
<h1 style="margin:36px 0 14px;font-family:Georgia,'Times New Roman',serif;font-weight:600;font-size:32px;line-height:38px;color:#0B1B3F;">Set up your account</h1>
<p style="margin:0 0 22px;${SANS};font-size:16px;line-height:26px;color:#3B4763;">${how}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#1A4BD8" style="background:#1A4BD8;border-radius:12px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:14px 26px;${SANS};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">Set Up My Account</a></td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:28px;">${row('Where', place)}${row('Role', about.role_title)}${row('Works until', until)}</table>
</td></tr>
<tr><td align="center" style="padding:28px 24px 0;">
<p style="margin:0 0 10px;${SANS};font-size:12.5px;line-height:19px;color:#6B7690;">You're getting this because someone at ${escapeHtml(about.business)} asked for a Lyne account for you. If that wasn't expected, ignore this email.</p>
<p style="margin:0;${SANS};font-size:12.5px;line-height:19px;color:#6B7690;"><a href="mailto:${SUPPORT}" style="color:#1A4BD8;text-decoration:none;">${SUPPORT}</a> &nbsp;&middot;&nbsp; <a href="https://uselyne.com" style="color:#1A4BD8;text-decoration:none;">uselyne.com</a></p>
</td></tr></table></td></tr></table></body></html>`,
  };
}

/** Emails the person their link. Says whether it went; never throws. */
async function emailInvite(db, id) {
  try {
    const about = await describeInvite(db, { id });
    const link = about && inviteLink(about.code);
    if (!link) return false;
    const { sent } = await sendEmail({ to: about.email, purpose: 'staff_invite', key: `staff-invite-${id}-${new Date(about.expires_at).getTime()}`, ...inviteEmail(about, link) });
    return sent;
  } catch (err) {
    console.error('[StaffInvite] email:', err.message);
    return false;
  }
}

/** Tells DKS a request is waiting. Names nobody: the details stay in the system. */
async function tellDks(db, { businessId, id }) {
  try {
    const [[b]] = await db.query('SELECT name FROM businesses WHERE id = ?', [businessId]);
    if (!b) return;
    const line = `${b.name} has asked for a new staff account. Request ${id}.`;
    const how = 'On the server: bash deploy/staff-requests.sh list';
    await sendEmail({
      to: SUPPORT, purpose: 'staff_request', key: `staff-request-${id}`, subject: `Staff account to approve: ${b.name}`,
      text: `${line}\n\n${how}`, html: `<p>${escapeHtml(line)}</p><p>${escapeHtml(how)}</p>`,
    });
  } catch (err) {
    console.error('[StaffInvite] notice:', err.message);
  }
}

module.exports = {
  addressTaken, createInvite, approveInvite, declineInvite, describeInvite, emailInvite, tellDks, inviteLink, inviteEmail, CODE_DAYS, REQUEST_DAYS,
};
