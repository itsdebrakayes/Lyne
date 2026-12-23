/**
 * recordKeeping.js — how long an organisation's audit record lasts, and what
 * pauses erasing while a complaint or a case is open. Migration 068; Settings →
 * Keeping Records (routes/records.js) sets both; jobs/retention.js enforces them.
 *
 * The audit record is which member of staff did what, and when, with no
 * customer in it. A pause covers some days, at one location or every one: a
 * complaint, an investigation or a court case about them is still open, so
 * nothing Lyne holds about them is erased, however old it gets.
 */
const { seal, fingerprint } = require('./fieldCrypto');

/** Years an organisation may choose; every one is longer than a customer's own details are kept. */
const AUDIT_YEARS = [3, 5, 7, 10, 15];
/** For a record of Lyne's own that belongs to no organisation; the same as the column's default. */
const DEFAULT_AUDIT_YEARS = 7;

/**
 * SQL, true while an open pause covers a row: its organisation, its location
 * (one that is not known counts as covered) and its day (a date or a time).
 */
const paused = (business, branch, day) => `EXISTS (
    SELECT 1 FROM erasure_pauses p
     WHERE p.business_id = ${business} AND p.lifted_at IS NULL
       AND (p.branch_id IS NULL OR ${branch} IS NULL OR p.branch_id = ${branch})
       AND ${day} >= p.from_date AND (p.to_date IS NULL OR ${day} < p.to_date + INTERVAL 1 DAY))`;

/** The same for something that belongs to a ticket. No ticket, no pause. */
const ticketPaused = (ticketId) => `EXISTS (
    SELECT 1 FROM queue_tickets pt JOIN queues pq ON pq.id = pt.queue_id JOIN branches pb ON pb.id = pq.branch_id
     WHERE pt.id = ${ticketId} AND ${paused('pb.business_id', 'pb.id', 'pt.joined_at')})`;

/** The same for something with no day of its own: any open pause keeps it. */
const anyPause = (business) => `EXISTS (SELECT 1 FROM erasure_pauses p WHERE p.business_id = ${business} AND p.lifted_at IS NULL)`;

/** SQL, true once `day` is past the years its organisation keeps its audit record. */
const pastAuditRecord = (business, day) => `(${day} < NOW() - INTERVAL ${Math.min(...AUDIT_YEARS)} YEAR
    AND ${day} < NOW() - INTERVAL COALESCE((SELECT ay.audit_years FROM businesses ay WHERE ay.id = ${business}), ${DEFAULT_AUDIT_YEARS}) YEAR)`;

/** The visits a pause keeps when their person deletes the account: ids per table, and whose they are. */
async function pausedVisits(conn, userId) {
  const queries = {
    queue_tickets: `SELECT t.id, b.name FROM queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches br ON br.id = q.branch_id
        JOIN businesses b ON b.id = br.business_id WHERE t.user_id = ? AND ${paused('br.business_id', 'br.id', 't.joined_at')}`,
    session_registrations: `SELECT r.id, b.name FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id
        JOIN businesses b ON b.id = ss.business_id WHERE r.user_id = ? AND ${paused('ss.business_id', 'ss.branch_id', 'ss.session_date')}`,
    ticket_ratings: `SELECT r.id, b.name FROM ticket_ratings r JOIN businesses b ON b.id = r.business_id
        WHERE r.user_id = ? AND ${ticketPaused('r.ticket_id')}`,
  };
  const held = { ids: {}, organisations: [] };
  const names = new Set();
  for (const [table, sql] of Object.entries(queries)) {
    /* Before migration 068 there is nowhere to record a pause, so there are none. */
    const [rows] = await conn.query(sql, [userId]).catch((err) => {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
      return [[]];
    });
    held.ids[table] = rows.map((r) => r.id);
    rows.forEach((r) => names.add(r.name));
  }
  held.organisations = [...names];
  return held;
}

/**
 * Leaves those visits complete without the account: the name was only on the
 * account, so it goes onto the visit, and each is marked to be cleared of the
 * person by the first sweep after the pause ends.
 */
async function keepWithoutAccount(conn, ids, fullName) {
  if (ids.queue_tickets.length) {
    await conn.query(
      `UPDATE queue_tickets SET guest_name = COALESCE(guest_name, ?), guest_name_hash = COALESCE(guest_name_hash, ?), forget_asked_at = NOW() WHERE id IN (?)`,
      [seal(fullName), fingerprint(fullName), ids.queue_tickets]);
  }
  if (ids.session_registrations.length) {
    await conn.query('UPDATE session_registrations SET guest_name = COALESCE(guest_name, ?), forget_asked_at = NOW() WHERE id IN (?)',
      [seal(fullName), ids.session_registrations]);
  }
  if (ids.ticket_ratings.length) {
    await conn.query('UPDATE ticket_ratings SET forget_asked_at = NOW() WHERE id IN (?)', [ids.ticket_ratings]);
  }
}

module.exports = { AUDIT_YEARS, DEFAULT_AUDIT_YEARS, paused, ticketPaused, anyPause, pastAuditRecord, pausedVisits, keepWithoutAccount };
