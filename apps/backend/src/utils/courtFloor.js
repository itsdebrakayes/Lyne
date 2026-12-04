/**
 * courtFloor.js — the courtrooms sitting today, as the floor shows them.
 */
const pool = require('../db/pool');

/**
 * SQL for the counter (courtroom) where the clerk who recorded outcome `o`
 * sat on the sitting `ss`'s day. A matter nobody checked in for has no ticket
 * to say which courtroom dealt with it; it belongs to the recording clerk's.
 */
const recordedAtCounter = (o = 'o', ss = 'ss') =>
  `(SELECT ra.counter_id FROM staff_assignments ra
     WHERE ra.staff_id = ${o}.recorded_by AND ra.assignment_date = ${ss}.session_date LIMIT 1)`;

/**
 * The courtrooms on the floor. A sitting whose line is called by several
 * courtrooms (a traffic court: one line, every courtroom calling from it)
 * becomes one room per courtroom. Each carries its own clerk, who it is
 * hearing and what it has dealt with, and the line's waiting figures, which
 * belong to the line and are the same on every one of its courtrooms. A
 * sitting with one courtroom is its own room.
 */
async function courtroomsOf(lines, date) {
  const services = [...new Set(lines.map((l) => l.service_id).filter(Boolean))];
  if (!services.length) return lines;
  const [counters] = await pool.query(
    `SELECT c.id, c.label, c.service_id, s.full_name AS clerk
       FROM counters c
       LEFT JOIN staff_assignments sa ON sa.counter_id = c.id AND sa.assignment_date = COALESCE(?, CURDATE())
       LEFT JOIN staff s ON s.id = sa.staff_id
      WHERE c.service_id IN (?) AND c.is_active
      ORDER BY c.service_id, LENGTH(c.label), c.label`,
    [date, services]
  );
  const byService = new Map();
  for (const c of counters) byService.set(c.service_id, [...(byService.get(c.service_id) || []), c]);
  const shared = lines.filter((l) => (byService.get(l.service_id) || []).length > 1);
  if (!shared.length) return lines;
  for (const l of shared) l.shared_line = true;
  const ids = shared.map((l) => l.id);
  const [calls] = await pool.query(
    `SELECT r.session_id, t.served_at_counter_id AS counter_id, r.reference, t.status, t.called_at, t.joined_at
       FROM session_registrations r JOIN queue_tickets t ON t.id = r.queue_ticket_id
      WHERE r.session_id IN (?) AND r.status <> 'cancelled' AND t.served_at_counter_id IS NOT NULL AND t.called_at IS NOT NULL`,
    [ids]
  );
  const [dealt] = await pool.query(
    `SELECT o.session_id, COALESCE(t.served_at_counter_id, ${recordedAtCounter()}) AS counter_id,
            COUNT(DISTINCT o.reference_key) AS n
       FROM hearing_outcomes o
       JOIN scheduled_sessions ss ON ss.id = o.session_id
       LEFT JOIN queue_tickets t ON t.id = o.ticket_id
      WHERE o.session_id IN (?) AND o.outcome <> 'stood_down'
      GROUP BY o.session_id, counter_id`,
    [ids]
  );
  const key = (sessionId, counterId) => `${sessionId}:${counterId}`;
  const dealtAt = new Map(dealt.map((d) => [key(d.session_id, d.counter_id), Number(d.n) || 0]));
  return lines.flatMap((l) => {
    const rooms = byService.get(l.service_id) || [];
    if (rooms.length < 2) return [l];
    return rooms.map((c) => {
      const here = calls.filter((x) => x.session_id === l.id && x.counter_id === c.id);
      const now = here.filter((x) => ['called', 'in_service'].includes(x.status))
        .sort((a, b) => new Date(b.called_at) - new Date(a.called_at))[0];
      const waits = here.map((x) => (new Date(x.called_at) - new Date(x.joined_at)) / 60000).filter((m) => m >= 0);
      return {
        ...l,
        id: key(l.id, c.id),
        counter_id: c.id,
        room: c.label,
        shared_line: true,
        clerk: c.clerk || null,
        in_court: here.filter((x) => ['called', 'in_service'].includes(x.status)).length,
        dealt_with: dealtAt.get(key(l.id, c.id)) || 0,
        avg_wait_to_call_minutes: waits.length ? Math.round(waits.reduce((a, m) => a + m, 0) / waits.length) : null,
        now_hearing: now ? now.reference : null,
      };
    });
  });
}

module.exports = { courtroomsOf, recordedAtCounter };
