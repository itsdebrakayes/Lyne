#!/usr/bin/env node
/**
 * staff-requests.js — DKS approves or declines the staff accounts organisations
 * ask for in Settings → People. Run it on the server through the wrapper:
 *
 *   bash deploy/staff-requests.sh list
 *   bash deploy/staff-requests.sh approve <request id>
 *   bash deploy/staff-requests.sh decline <request id> "why"
 *
 * Approving emails the person their link when the server can send email. When it
 * cannot, their manager copies the link from Settings → People. The link is never
 * printed here: it opens the account until it is used.
 */
const pool = require('../src/db/pool');
const { approveInvite, declineInvite, emailInvite } = require('../src/utils/staffInvites');



const [action, id, reason] = process.argv.slice(2);
const USAGE = 'Use: list | approve <request id> | decline <request id> "why"';

async function list() {
  const [rows] = await pool.query(
    `SELECT i.id, i.full_name, i.email, i.role, i.created_at, b.name AS business, br.name AS branch, s.full_name AS asked_by
       FROM staff_invites i JOIN businesses b ON b.id = i.business_id
       LEFT JOIN branches br ON br.id = i.branch_id LEFT JOIN staff s ON s.id = i.invited_by_staff_id
      WHERE i.status = 'requested' AND i.expires_at > NOW() ORDER BY i.created_at`);
  if (!rows.length) { console.log('No staff accounts are waiting for approval.'); return; }
  for (const r of rows) {
    console.log(`\n${r.id}\n  ${r.full_name} <${r.email}>, ${r.role}\n  ${[r.business, r.branch].filter(Boolean).join(', ')}\n  asked for by ${r.asked_by || 'someone no longer on staff'}, ${new Date(r.created_at).toLocaleString('en-GB', { timeZone: 'America/Jamaica' })}`);
  }
}

async function main() {
  if (action === 'list') return list();
  if (action === 'approve' && id) {
    const invite = await approveInvite(pool, id, 'DKS Technologies');
    if (!invite) throw new Error('No request is waiting with that id.');
    const sent = await emailInvite(pool, id);
    return console.log(sent ? `Approved. The link was emailed to ${invite.email}.` : 'Approved. It was not emailed: their manager can copy the link from Settings, People.');
  }
  if (action === 'decline' && id) {
    if (!(await declineInvite(pool, id, (reason || '').slice(0, 500) || null))) throw new Error('No request is waiting with that id.');
    return console.log('Declined. Whoever asked can see it, with the reason.');
  }
  throw new Error(USAGE);
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; }).finally(() => pool.end());
