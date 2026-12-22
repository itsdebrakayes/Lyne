/**
 * nextDates.js — carrying a person from one court date to the next.
 *
 * When a matter is adjourned or continued, the people in it belong on the list
 * for its next date. If that sitting is already in Lyne they are put on it there
 * and then (routes/hearings.js). Usually it is not: lists come the week before,
 * months later, by which time the case number has been erased (jobs/retention.js).
 * So the outcome keeps a one-way fingerprint of the matter, and this looks for it
 * on every list that is open. The person is put on that sitting, told, and from
 * then on reminded like anybody else.
 */
const crypto = require('crypto');
const pool = require('../db/pool');
const { fingerprint, seal } = require('../lib/fieldCrypto');
const { sendPushToUser } = require('./pushSender');
const { dayLabel, clock } = require('./courtTicket');

/** The matter at one court. Two courts can use the same case number. */
const matterMatch = (branchId, referenceKey) => (branchId && referenceKey ? fingerprint(`next ${branchId} ${referenceKey}`) : null);

const CODE_ALPHABET = 'ACDEFGHJKMNPQRTWXY34679';
function registrationCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Put the people of `registration` on a sitting. Returns what is there now,
 * whether it was made here or they had already registered themselves.
 */
async function putOnSitting(conn, { registration, reference, referenceKey, sessionId, time = null, ticketId = null }) {
  const [[there]] = await conn.query(
    `SELECT id, registration_code FROM session_registrations
      WHERE session_id = ? AND reference_key = ? AND status IN ('registered','checked_in') LIMIT 1`, [sessionId, referenceKey]);
  if (there) return { registration_id: there.id, code: there.registration_code, made: false };
  const id = crypto.randomUUID();
  const code = registrationCode();
  await conn.query(
    `INSERT INTO session_registrations
       (id, session_id, user_id, guest_name, guest_phone, guest_email, reference, appointment_time,
        verified, registration_code, adjourned_from_ticket_id, sms_consent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    [id, sessionId, registration.user_id || null, seal(registration.guest_name || null), seal(registration.guest_phone || null),
      seal(registration.guest_email || null), reference, time, code, ticketId, registration.sms_consent_at || null]);
  return { registration_id: id, code, made: true };
}

/** Every open list still to come, against every matter waiting for its next one. */
async function runNextDates() {
  const [waiting] = await pool.query(
    `SELECT o.id, o.next_match, o.ticket_id, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date, ss.branch_id, r.user_id, r.guest_name, r.guest_phone, r.guest_email, r.sms_consent_at
       FROM hearing_outcomes o
       JOIN session_registrations r ON r.id = o.registration_id
       JOIN scheduled_sessions ss ON ss.id = r.session_id
      WHERE o.next_match IS NOT NULL
      ORDER BY o.recorded_at DESC`);
  if (!waiting.length) return { carried: 0 };
  const byMatch = new Map();
  for (const w of waiting) byMatch.set(w.next_match, [...(byMatch.get(w.next_match) || []), w]);

  const [listed] = await pool.query(
    `SELECT cl.reference, cl.reference_key, cl.appointment_time, ss.id AS session_id, ss.name AS room, ss.branch_id,
            DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, TIME_FORMAT(ss.starts_at, '%H:%i') AS starts, br.name AS court
       FROM session_cause_list cl
       JOIN scheduled_sessions ss ON ss.id = cl.session_id
       JOIN branches br ON br.id = ss.branch_id
      WHERE ss.status NOT IN ('draft','cancelled','completed') AND ss.session_date > CURDATE() AND ss.branch_id IN (?)
      ORDER BY ss.session_date`, [[...new Set(waiting.map((w) => w.branch_id))]]);

  let carried = 0;
  for (const l of listed) {
    const match = matterMatch(l.branch_id, l.reference_key);
    const found = byMatch.get(match);
    /* Never a sitting before the date the court gave: this week's list can still
       carry a matter that was put off this morning. */
    if (!found || (found[0].next_date && l.date < found[0].next_date)) continue;
    byMatch.delete(match);
    const conn = await pool.getConnection();
    let made = false;
    try {
      await conn.beginTransaction();
      /* Claimed first: with several copies of the API running, one does it. */
      const [claim] = await conn.query('UPDATE hearing_outcomes SET next_match = NULL, next_session_id = ? WHERE next_match = ?', [l.session_id, match]);
      if (claim.affectedRows) {
        const put = await putOnSitting(conn, {
          registration: found[0], reference: l.reference, referenceKey: l.reference_key, sessionId: l.session_id,
          time: l.appointment_time || null, ticketId: found[0].ticket_id,
        });
        await conn.query('UPDATE hearing_outcomes SET next_registration_id = ? WHERE id = ?', [put.registration_id, found[0].id]);
        made = put.made;
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      console.error('next dates:', err.message);
      continue;
    } finally {
      conn.release();
    }
    if (!made) continue;
    carried += 1;
    if (found[0].user_id) await tell(found[0].user_id, l);
  }
  return { carried };
}

/* The note in the app names the matter; the push, which shows on a locked
   screen, does not. */
async function tell(userId, l) {
  const time = l.appointment_time ? ` at ${clock(l.appointment_time)}` : '';
  const message = `Your matter (${l.reference}) is on the court's list for ${dayLabel(l.date)}${time}, ${l.room}, ${l.court}. Check in when you arrive.`;
  try {
    await pool.query(
      `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message) VALUES (?, ?, NULL, 'court_date', 'push', ?)`,
      [crypto.randomUUID(), userId, message]);
    await sendPushToUser(userId, { title: 'Your next court date', body: 'The court has listed your next date. Open Lyne for the details.', data: { type: 'court_date' } });
  } catch (err) {
    console.error('next dates, telling someone:', err.message);
  }
}

module.exports = { matterMatch, putOnSitting, runNextDates };
