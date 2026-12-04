/**
 * courtTicket.js — what a court user's phone needs beyond an ordinary ticket.
 *
 * A ticket made by checking in to a sitting (routes/sessions.js) belongs to a
 * matter in a courtroom. The person needs three things the ticket alone cannot
 * say: where exactly to go ("Court No. 9, 2nd Floor, Public Building East"),
 * how many matters are ahead, and, once the hearing ends, their next date.
 *
 * The video link for a remote or hybrid sitting is included only for the
 * ticket's own holder, only while the matter is still to be heard, and never
 * in a push notification (it would show on a locked screen).
 */
const { randomUUID } = require('crypto');
const pool = require('../db/pool');
const { OUTCOMES, reasonLabel } = require('./hearingTerms');

function dayLabel(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

function clock(hhmm) {
  if (!hhmm) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

/**
 * The court block for a ticket, or null when the ticket is not a court one.
 * `owner` is true when the caller holds the ticket (not staff).
 */
async function courtDetails(ticket, { owner }) {
  const [[row]] = await pool.query(
    `SELECT r.reference, r.reference_key, ss.id AS session_id, ss.name AS room, ss.venue_name, ss.presiding,
            ss.hearing_mode, ss.meeting_url, b.sector,
            cl.hearing_type, cl.list_flags, c.label AS courtroom,
            (SELECT COUNT(lc.id) FROM counters lc WHERE lc.service_id = ss.service_id AND lc.is_active) AS courtrooms
       FROM session_registrations r
       JOIN scheduled_sessions ss ON ss.id = r.session_id
       JOIN businesses b ON b.id = ss.business_id
       JOIN queue_tickets t ON t.id = r.queue_ticket_id
       LEFT JOIN counters c ON c.id = t.served_at_counter_id
       LEFT JOIN session_cause_list cl ON cl.session_id = ss.id AND cl.reference_key = r.reference_key
      WHERE r.queue_ticket_id = ? LIMIT 1`,
    [ticket.id]
  );
  if (!row || row.sector !== 'judiciary') return null;

  const [[outcome]] = await pool.query(
    `SELECT o.outcome, o.reason, DATE_FORMAT(o.next_date, '%Y-%m-%d') AS next_date,
            TIME_FORMAT(o.next_time, '%H:%i') AS next_time, ns.name AS next_room, ns.venue_name AS next_venue,
            TIME_FORMAT(ns.starts_at, '%H:%i') AS next_starts_at
       FROM hearing_outcomes o LEFT JOIN scheduled_sessions ns ON ns.id = o.next_session_id
      WHERE o.ticket_id = ? AND o.outcome <> 'stood_down'
      ORDER BY o.recorded_at DESC LIMIT 1`,
    [ticket.id]
  );

  const active = ['waiting', 'called', 'in_service'].includes(ticket.status);
  const remote = ['remote', 'hybrid'].includes(row.hearing_mode);
  const restricted = String(row.list_flags || '').split(',').includes('restricted');
  let ahead = 0;
  if (ticket.status === 'waiting') {
    if (ticket.waiting_position) {
      ahead = Math.max(0, Number(ticket.waiting_position) - 1);
    } else {
      const [[count]] = await pool.query(
        "SELECT COUNT(*) AS n FROM queue_tickets WHERE queue_id = ? AND status = 'waiting' AND position < ?",
        [ticket.queue_id, ticket.position]
      );
      ahead = Number(count?.n) || 0;
    }
  }

  /* Where several courtrooms call from one line, the room is known once one
     of them calls the matter: until then the person waits in the line. */
  const calledTo = ticket.status !== 'waiting' && row.courtroom ? row.courtroom : null;
  return {
    reference: row.reference,
    line: row.room,
    room: calledTo || row.room,
    called_to: calledTo,
    shared_line: Number(row.courtrooms) > 1,
    where: calledTo || row.venue_name || row.room,
    presiding: row.presiding,
    hearing_type: restricted ? null : row.hearing_type,
    hearing_mode: row.hearing_mode,
    matters_ahead: ahead,
    meeting_url: owner && remote && active ? row.meeting_url || null : null,
    outcome: outcome ? {
      outcome: outcome.outcome,
      label: OUTCOMES[outcome.outcome]?.label || outcome.outcome,
      reason_label: reasonLabel(outcome.outcome, outcome.reason),
      next_date: outcome.next_date,
      next_date_label: dayLabel(outcome.next_date),
      next_time_label: clock(outcome.next_time || outcome.next_starts_at),
      next_where: outcome.next_venue || outcome.next_room || null,
    } : null,
  };
}

/* How many of the next people waiting are told, and what each is told. */
const NEARLY_UP = [
  { type: 'court_next', text: (room) => `You are next in ${room}. Join the video hearing now and wait to be admitted.` },
  { type: 'court_soon', text: (room) => `One matter is ahead of yours in ${room}. Get ready to join the video hearing.` },
];

/**
 * A video or hybrid sitting has just called a matter: tell the next people on
 * its list to be on the link. The push says only that they are nearly up; the
 * room and the link are in the app, behind their sign-in. Each person is told
 * each thing once, however often the clerk calls and stands matters down.
 */
async function warnNearlyUp(calledTicket) {
  const [[sitting]] = await pool.query(
    `SELECT ss.id, ss.name, ss.hearing_mode FROM session_registrations r
       JOIN scheduled_sessions ss ON ss.id = r.session_id
      WHERE r.queue_ticket_id = ? LIMIT 1`,
    [calledTicket.id]
  );
  if (!sitting || !['remote', 'hybrid'].includes(sitting.hearing_mode)) return [];

  const [next] = await pool.query(
    `SELECT t.id, t.user_id FROM queue_tickets t
       JOIN session_registrations r ON r.queue_ticket_id = t.id AND r.session_id = ?
      WHERE t.queue_id = ? AND t.status = 'waiting' AND t.user_id IS NOT NULL
      ORDER BY t.position LIMIT ?`,
    [sitting.id, calledTicket.queue_id, NEARLY_UP.length]
  );
  const told = [];
  for (const [i, t] of next.entries()) {
    const step = NEARLY_UP[i];
    const [[already]] = await pool.query(
      'SELECT id FROM notifications WHERE ticket_id = ? AND notification_type = ? LIMIT 1',
      [t.id, step.type]
    );
    if (already) continue;
    await pool.query(
      `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message)
       VALUES (?, ?, ?, ?, 'push', ?)`,
      [randomUUID(), t.user_id, t.id, step.type, step.text(sitting.name)]
    );
    told.push({
      userId: t.user_id,
      title: 'Your hearing',
      body: 'You are nearly up. Open Lyne for the details.',
      data: { ticketId: t.id, type: step.type },
    });
  }
  return told;
}

module.exports = { courtDetails, warnNearlyUp, NEARLY_UP };
