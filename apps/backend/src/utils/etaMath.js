/**
 * etaMath.js — the ONE way Lyne turns "people ahead" into "minutes to wait".
 *
 * Every customer-facing wait — the pre-join Branch and Join screens, and the
 * live ticket — must agree, or the app contradicts itself one tap apart. They
 * used to disagree badly: one screen showed the historical average experience
 * (~15m), the next multiplied the whole queue by the per-person time as if a
 * single clerk served everyone in turn (10 ahead x 15m = 150m; a passport queue
 * read 245m). A branch does not serve one person at a time — it runs several
 * counters in parallel, so the honest estimate divides the line across them.
 *
 *   wait ≈ (people ahead ÷ open counters) × typical minutes per person
 *
 * Inputs come straight from the live queue (how many are waiting, how many
 * counters are open for that service) so the number shrinks as the line moves.
 */

/**
 * @param {object}  args
 * @param {number}  args.ahead           people in line ahead of this customer
 * @param {number}  args.perServiceMinutes typical minutes to serve one person
 * @param {number}  args.counters        counters open for this service (>=1 enforced)
 * @returns {number} whole minutes, never negative
 */
/** Shortest believable time to serve one person. */
const MIN_SERVICE_MINUTES = 2;

function projectedWaitMinutes({ ahead, perServiceMinutes, counters }) {
  const inLine = Math.max(0, Number(ahead) || 0);
  /* Floored at MIN_SERVICE_MINUTES. The per-person figure is today's observed
     average, and a run of visits closed seconds after they started (a clerk
     clearing the screen, a test) drags it to zero — after which four people
     ahead projected to "0 min" and the ticket said "you are next". Nobody is
     served in under a couple of minutes. */
  const perPerson = Math.max(MIN_SERVICE_MINUTES, Number(perServiceMinutes) || 0);
  // A queue with no counter open still has to be served by at least one, and
  // dividing by zero would blow the estimate up to Infinity.
  const lanes = Math.max(1, Math.floor(Number(counters) || 0));
  return Math.round((inLine / lanes) * perPerson);
}

/**
 * Today's minutes per person at one service in one branch, as an SQL
 * expression: the figure the live screens project with (the branch list, the
 * join screen, the board). A new ticket's first estimate uses it too, so the
 * number on the ticket is the number the person then sees on every screen.
 * `service`, `branch` and `base` are SQL expressions for the service id, the
 * branch id and the service's own typical minutes.
 */
function serviceMinutesTodaySql(service, branch, base) {
  return `COALESCE((
    SELECT AVG(TIMESTAMPDIFF(MINUTE, COALESCE(qt.started_serving_at, qt.called_at, qt.joined_at), qt.completed_at))
      FROM queue_tickets qt
      JOIN queues qm ON qm.id = qt.queue_id
     WHERE qm.service_id = ${service} AND qm.branch_id = ${branch}
       AND qm.queue_date = CURDATE()
       AND qt.status = 'served' AND qt.completed_at IS NOT NULL
  ), ${base})`;
}

module.exports = { projectedWaitMinutes, serviceMinutesTodaySql, MIN_SERVICE_MINUTES };
