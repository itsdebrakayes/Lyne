/**
 * lobbyDisplay.js — what a "Now Serving" screen shows (migrations 052, 063).
 *
 * Ticket numbers, counters and how many are waiting. A name only when the
 * screen's manager chose to show names (lobby_displays.names, 'off' unless
 * changed), and then never for a restricted matter or a minor on a court list.
 * NEVER a phone number, a reason for the visit or a code: the link to a screen
 * is its only protection, and a screen hangs in a public room. Anything added
 * here is published to the waiting room.
 *
 * The same answer is served for CACHE_MS, so ten screens in one hall cost the
 * database one read every few seconds between them, not ten.
 */
const pool = require('../db/pool');
const { sortRows } = require('../utils/sortRows');

const CACHE_MS = 3000;
const SERVING_SHOWN = 10;
const NEXT_SHOWN = 6;
const NAME_SHOWN = 40;
/* Flags on a court list entry that mean the person is not named in public. */
const UNNAMED_FLAGS = ['restricted', 'minor'];
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const cache = new Map();

async function findDisplay(token, db = pool) {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) return null;
  const [rows] = await db.query(
    `SELECT d.id, d.business_id, d.branch_id, d.service_id, d.name, d.names, d.say_times,
            b.name AS organisation,
            br.name AS branch
       FROM lobby_displays d
       JOIN businesses b ON b.id = d.business_id AND b.is_active = TRUE
       JOIN branches br ON br.id = d.branch_id AND br.is_active = TRUE
      WHERE d.token = ? AND d.revoked_at IS NULL
      LIMIT 1`,
    [token]
  );
  return rows[0] || null;
}

/**
 * The name a screen may show for a person, in the form its manager chose.
 * Control characters are dropped and the length is capped, because the name
 * was typed by a member of the public at a kiosk.
 */
function nameFor(setting, fullName) {
  if (setting !== 'short' && setting !== 'full') return null;
  const clean = String(fullName || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  /* Typed all in small letters at a kiosk, a name is still shown as a name. */
  const words = clean.split(' ').map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  if (setting === 'full') return words.join(' ').slice(0, NAME_SHOWN);
  const first = words[0].slice(0, NAME_SHOWN - 3);
  return words.length > 1 ? `${first} ${words[words.length - 1].charAt(0).toUpperCase()}.` : first;
}

/* How many times the screen says each call; 0 is a chime only. */
const SAY_TIMES_MAX = 3;
const sayTimes = (n) => (n === undefined || n === null ? 2 : Math.max(0, Math.min(SAY_TIMES_MAX, Number(n) || 0)));

const unnamed = (flags) => String(flags || '').split(',').map((f) => f.trim()).some((f) => UNNAMED_FLAGS.includes(f));

async function buildPayload(display, db = pool) {
  const scope = display.service_id ? 'AND q.service_id = ?' : '';
  const params = display.service_id ? [display.branch_id, display.service_id] : [display.branch_id];
  const naming = display.names === 'short' || display.names === 'full';

  /* last_called_at moves on a Call Again as well as on the first call (both
     write a queue_events row, timed to the millisecond), so the screen says
     the name again when the desk calls again, and says calls in the order
     they were made. The person's name and the court list's flags are read
     only when this screen shows names. */
  const [serving] = await db.query(
    `SELECT t.ticket_number, t.status, t.called_at, s.name AS service, c.label AS counter,
            (SELECT MAX(e.event_timestamp) FROM queue_events e
              WHERE e.ticket_id = t.id AND e.new_status = 'called') AS last_called_at
            ${naming ? `, COALESCE(t.guest_name, u.full_name) AS person,
            (SELECT cl.list_flags FROM session_registrations r
               JOIN session_cause_list cl ON cl.session_id = r.session_id AND cl.reference_key = r.reference_key
              WHERE r.queue_ticket_id = t.id LIMIT 1) AS list_flags` : ''}
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN services s ON s.id = q.service_id
       LEFT JOIN counters c ON c.id = t.served_at_counter_id
       ${naming ? 'LEFT JOIN users u ON u.id = t.user_id' : ''}
      WHERE q.branch_id = ? ${scope} AND q.queue_date = CURDATE() AND q.is_active = TRUE
        AND t.status IN ('called', 'in_service')
      ORDER BY COALESCE(last_called_at, t.called_at) DESC
      LIMIT ${SERVING_SHOWN}`,
    params
  );

  const [waiting] = await db.query(
    `SELECT s.id AS service_id, s.name AS service, t.ticket_number
       FROM queues q
       JOIN services s ON s.id = q.service_id
       LEFT JOIN queue_tickets t ON t.queue_id = q.id AND t.status = 'waiting'
      WHERE q.branch_id = ? ${scope} AND q.queue_date = CURDATE() AND q.is_active = TRUE
      ORDER BY t.position`,
    params
  );
  const lines = new Map();
  for (const row of waiting) {
    if (!lines.has(row.service_id)) lines.set(row.service_id, { service: row.service, waiting: 0, next: [] });
    if (!row.ticket_number) continue;
    const line = lines.get(row.service_id);
    line.waiting += 1;
    if (line.next.length < NEXT_SHOWN) line.next.push(row.ticket_number);
  }

  return {
    /* The full name, as the kiosk beside it shows it: a short form such as
       initials reads as nobody in particular across a waiting room. */
    organisation: display.organisation,
    branch: display.branch,
    screen: display.name,
    say_times: sayTimes(display.say_times),
    serving: serving.map((t) => {
      const called = t.last_called_at || t.called_at;
      const name = naming && !unnamed(t.list_flags) ? nameFor(display.names, t.person) : null;
      return {
        ticket: t.ticket_number,
        ...(name ? { name } : {}),
        service: t.service,
        counter: t.counter || null,
        state: t.status === 'called' ? 'called' : 'serving',
        called_at: called ? new Date(called).toISOString() : null,
      };
    }),
    /* In the order people count: Court No. 2 before Court No. 10. */
    lines: sortRows([...lines.values()], 'service'),
    server_time: new Date().toISOString(),
    refresh_seconds: 5,
  };
}

/** The payload for a screen's link, or null when the link is unknown or switched off. */
async function displayPayload(token, db = pool) {
  const hit = cache.get(token);
  if (hit && hit.expires > Date.now()) return hit.payload;
  const display = await findDisplay(token, db);
  if (!display) {
    cache.set(token, { payload: null, expires: Date.now() + CACHE_MS });
    return null;
  }
  const payload = await buildPayload(display, db);
  cache.set(token, { payload, expires: Date.now() + CACHE_MS });
  // Roughly when the screen was last on; never fatal, never awaited.
  db.query('UPDATE lobby_displays SET last_seen_at = NOW() WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL 1 MINUTE)', [display.id])
    .catch(() => {});
  if (cache.size > 2000) for (const [k, v] of cache) if (v.expires < Date.now()) cache.delete(k);
  return payload;
}

function forget(token) {
  if (token) cache.delete(token); else cache.clear();
}

module.exports = { displayPayload, findDisplay, buildPayload, forget, nameFor, sayTimes, SAY_TIMES_MAX, TOKEN_SHAPE, CACHE_MS };
