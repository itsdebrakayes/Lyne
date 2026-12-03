/**
 * sessionKinds.js — what each kind of session promises, decided once (migration 056).
 *
 *   places            People say they are coming and get a place in the order
 *                     on the day. Capped. Can be limited to a list.
 *   own_appointments  The organisation booked each person a time in its own
 *                     tool and loads that list. People check in with their
 *                     reference or code; nobody else can take a place.
 *   appointments      People pick a free time in the app. The times are made
 *                     from the session's hours, slot_minutes and per_slot.
 *   extra_hours       The branch opens outside its normal hours. Nobody signs
 *                     up: the chosen lines open and the app shows a notice.
 *
 * The route, the join gate, the tests and the admin text all read from here, so
 * a kind cannot mean one thing in one place and another somewhere else.
 */

const KINDS = ['places', 'own_appointments', 'appointments', 'extra_hours'];

const RULES = {
  places:           { saysComing: true,  capped: true,  times: false, needsList: false, manyServices: false },
  own_appointments: { saysComing: true,  capped: false, times: false, needsList: true,  manyServices: false },
  appointments:     { saysComing: true,  capped: true,  times: true,  needsList: false, manyServices: false },
  extra_hours:      { saysComing: false, capped: false, times: false, needsList: false, manyServices: true },
};

const rulesFor = (kind) => RULES[kind] || RULES.places;

function toMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : null;
}

const hhmm = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;

/**
 * Every appointment time in a session: from the start, one every slotMinutes,
 * while a whole appointment still fits before the end. "09:00".."12:45" for a
 * 9-to-1 session of 15-minute appointments.
 */
function slotTimes(startsAt, endsAt, slotMinutes) {
  const start = toMinutes(startsAt);
  const end = toMinutes(endsAt);
  const step = Number(slotMinutes);
  if (start == null || end == null || !Number.isFinite(step) || step <= 0) return [];
  const out = [];
  for (let t = start; t + step <= end; t += step) out.push(hhmm(t));
  return out;
}

/**
 * What is wrong with a new session of this kind, in words for the person
 * setting it up, or null when it can be created.
 */
function setupProblem(data) {
  const kind = data.kind || 'places';
  if (!KINDS.includes(kind)) return 'Choose what kind of session this is.';
  const rules = rulesFor(kind);
  const start = toMinutes(data.starts_at);
  const end = toMinutes(data.ends_at);
  if ((kind === 'appointments' || kind === 'extra_hours') && end == null) {
    return 'Give the time it ends.';
  }
  if (end != null && start != null && end <= start) return 'The end time must be after the start time.';
  if (rules.manyServices) {
    if (!data.all_services && !(data.service_ids || []).length) return 'Choose at least one service to open.';
  } else if (!data.service_id && !(data.service_ids || []).length) {
    return 'Choose the service this is for.';
  }
  if (rules.times) {
    if (!data.slot_minutes) return 'Say how long each appointment takes.';
    if (!data.per_slot) return 'Say how many people can be seen at each time.';
    if (!slotTimes(data.starts_at, data.ends_at, data.slot_minutes).length) {
      return 'No appointment fits between the start and end times. Make the session longer or the appointments shorter.';
    }
  }
  if (kind === 'places' && !data.capacity) return 'Say how many places there are.';
  return null;
}

/** The cap stored on the row. For appointments it is made from the times. */
function capacityFor(data) {
  if ((data.kind || 'places') === 'appointments') {
    return slotTimes(data.starts_at, data.ends_at, data.slot_minutes).length * Number(data.per_slot || 0);
  }
  return Number(data.capacity) || 0;
}

/**
 * The branch as it stands during extra hours: open that day, from the
 * session's start to its end. Handed to the same two rules an ordinary day uses
 * (joinWindow.js), so "closed", "after closing" and the walk-ins-first minutes
 * read the same on a Saturday opening as on a Tuesday.
 */
function extraHoursBranch(branch, session) {
  return {
    name: branch?.name,
    opening_time: session.starts_at,
    closing_time: session.ends_at,
    open_days: '0,1,2,3,4,5,6',
  };
}

/**
 * Today's extra hours at this branch that cover this service, or null. A
 * business-wide one (no branch) covers every branch of that business.
 */
async function extraHoursToday(db, branchId, serviceId) {
  const [rows] = await db.query(
    `SELECT ss.id, ss.name, ss.starts_at, ss.ends_at
       FROM scheduled_sessions ss
       JOIN branches br ON br.id = ?
      WHERE ss.kind = 'extra_hours' AND ss.status IN ('open','in_progress')
        AND ss.session_date = CURDATE() AND ss.business_id = br.business_id
        AND (ss.branch_id = br.id OR ss.branch_id IS NULL)
        AND (ss.all_services = 1 OR EXISTS (
              SELECT 1 FROM scheduled_session_services x WHERE x.session_id = ss.id AND x.service_id = ?))
      ORDER BY ss.starts_at LIMIT 1`,
    [branchId, serviceId]
  );
  return rows[0] || null;
}

/**
 * For a SELECT over branches aliased `br`: today's extra hours, as a column,
 * so the app reads "open" from the same hours the join gate above allows.
 */
const extraHoursColumns = `
  (SELECT JSON_OBJECT('name', ss.name,
            'starts_at', TIME_FORMAT(ss.starts_at, '%H:%i'), 'ends_at', TIME_FORMAT(ss.ends_at, '%H:%i'),
            'all_services', ss.all_services = 1,
            'service_ids', (SELECT JSON_ARRAYAGG(x.service_id) FROM scheduled_session_services x WHERE x.session_id = ss.id))
     FROM scheduled_sessions ss
    WHERE ss.kind = 'extra_hours' AND ss.status IN ('open','in_progress') AND ss.session_date = CURDATE()
      AND ss.business_id = br.business_id AND (ss.branch_id IS NULL OR ss.branch_id = br.id)
    ORDER BY ss.starts_at LIMIT 1) AS extra_hours`;

module.exports = {
  KINDS, RULES, rulesFor, slotTimes, setupProblem, capacityFor, extraHoursBranch, extraHoursToday, extraHoursColumns, toMinutes,
};
