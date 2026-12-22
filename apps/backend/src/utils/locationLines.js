/**
 * locationLines.js — the lines at one location and the desks that serve them.
 *
 * A line is a service; a desk is a counter. Two shapes, both real in a court:
 *   - a courtroom with its own list is one line with one desk, both called
 *     "Court No. 1";
 *   - a public day is one line ("Traffic Court") served by several courtrooms.
 *
 * One place for the rules, used by Settings (routes/lines.js) and by the set-up of
 * a whole organisation (scripts/setup-organisation.js). Callers pass a connection
 * inside a transaction.
 */
const { randomUUID } = require('crypto');
const { roomKey } = require('./courtList');
const { unseat } = require('./counterSittings');

/** A refusal the person can act on. */
class LineError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** The letters before a ticket number. The same rule as the admin's linePrefix
 *  (hooks/sectorExamples.ts); test/location-lines.test.js keeps the two equal. */
function linePrefix(name, taken) {
  const room = /^court(?:room)?\s*(?:no\.?\s*)?(\d{1,2})$/i.exec(name.trim());
  const letter = room && Number(room[1]) >= 1 && Number(room[1]) <= 26 ? String.fromCharCode(64 + Number(room[1])) : '';
  const base = letter || name.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || 'LN';
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}${n}`)) n += 1;
  return `${base}${n}`;
}

const clean = (s) => String(s).trim().replace(/\s+/g, ' ');
const placeholders = (n) => Array(n).fill('?').join(', ');

/** Locks the location, so two people adding at once cannot take the same number. */
async function lockLocation(conn, branchId) {
  const [[branch]] = await conn.query(
    'SELECT br.id, br.name, br.business_id, b.sector FROM branches br JOIN businesses b ON b.id = br.business_id WHERE br.id = ? FOR UPDATE', [branchId]);
  if (!branch) throw new LineError(404, 'That location does not exist.');
  return branch;
}

const desksAt = async (conn, branchId) => (await conn.query(
  `SELECT c.id, c.service_id, c.label, c.counter_number, c.is_active, s.name AS line, s.ticket_prefix
     FROM counters c LEFT JOIN services s ON s.id = c.service_id WHERE c.branch_id = ? ORDER BY c.counter_number`, [branchId]))[0];

/* A list from the court's system names a courtroom, and it must mean one room. */
function refuseSameName(desks, name, { except = [] } = {}) {
  const same = desks.find((d) => !except.includes(d.id) && [d.label, d.line].some((n) => n && roomKey(n) === roomKey(name)));
  if (!same) return;
  throw new LineError(409, same.is_active ? `There is already a ${name} here.` : `${same.label} is here already, and closed. Open it again instead.`);
}

async function insertDesk(conn, branchId, serviceId, label, desks) {
  const number = desks.reduce((n, d) => Math.max(n, d.counter_number), 0) + 1;
  const id = randomUUID();
  await conn.query(
    'INSERT INTO counters (id, branch_id, service_id, counter_number, label, is_active) VALUES (?, ?, ?, ?, ?, TRUE)',
    [id, branchId, serviceId, number, label(number)]);
  desks.push({ id, service_id: serviceId, counter_number: number, label: label(number), is_active: 1 });
  return id;
}

/**
 * A new line and its desks. `rooms` names each desk ("Court No. 1", "Court No. 2");
 * without it, one desk is named after the line in a court, and numbered elsewhere.
 * Outside a court, a service another location already offers is shared, not copied.
 */
async function addLine(conn, { branchId, name: rawName, rooms = null, desks: count = 1, minutes = 15 }) {
  const branch = await lockLocation(conn, branchId);
  const court = branch.sector === 'judiciary';
  let name = clean(rawName);
  const desks = await desksAt(conn, branchId);
  refuseSameName(desks, name);
  const labels = rooms?.length ? rooms.map(clean) : null;
  labels?.forEach((label, i) => {
    refuseSameName(desks, label);
    if (labels.findIndex((other) => roomKey(other) === roomKey(label)) !== i) throw new LineError(400, `${label} is listed twice.`);
  });

  let serviceId = null;
  if (!court) {
    const [[shared]] = await conn.query(
      'SELECT id, name FROM services WHERE business_id = ? AND is_active = TRUE AND LOWER(name) = LOWER(?) LIMIT 1', [branch.business_id, name]);
    if (shared) { serviceId = shared.id; name = shared.name; }
  }
  if (!serviceId) {
    serviceId = randomUUID();
    const taken = [...new Set(desks.map((d) => d.ticket_prefix).filter(Boolean))];
    await conn.query(
      'INSERT INTO services (id, business_id, name, ticket_prefix, base_avg_time_minutes) VALUES (?, ?, ?, ?, ?)',
      [serviceId, branch.business_id, name, linePrefix(name, taken), minutes]);
  }
  const total = labels ? labels.length : count;
  for (let i = 0; i < total; i += 1) {
    const label = (n) => labels?.[i] || (court ? (total === 1 ? name : `${name}, Desk ${i + 1}`) : `Counter ${n} - ${name}`);
    await insertDesk(conn, branchId, serviceId, label, desks);
  }
  return { id: serviceId, name };
}

/** One more desk (a courtroom, a window) on a line this location already runs. */
async function addDesk(conn, { branchId, serviceId, label }) {
  const branch = await lockLocation(conn, branchId);
  const desks = await desksAt(conn, branchId);
  const line = desks.find((d) => d.service_id === serviceId);
  if (!line) throw new LineError(404, 'That line is not at this location.');
  const named = label && clean(label);
  if (named) refuseSameName(desks, named);
  else if (branch.sector === 'judiciary') throw new LineError(400, 'Give the courtroom a name.');
  const id = await insertDesk(conn, branchId, serviceId, (n) => named || `Counter ${n} - ${line.line}`, desks);
  return { id };
}

/* Sittings still to come carry the courtroom's name, and the next list from the
   court's system finds them again by it. */
async function renameSittings(conn, { branchId, serviceId, from, to }) {
  const [sittings] = await conn.query(
    `SELECT id, name, external_ref FROM scheduled_sessions
      WHERE branch_id = ? AND service_id = ? AND session_date >= CURDATE() AND name = ?`, [branchId, serviceId, from]);
  for (const s of sittings) {
    const parts = String(s.external_ref || '').split(':');
    if (parts[0] === 'feed' && parts[3] === roomKey(from)) parts[3] = roomKey(to);
    await conn.query('UPDATE scheduled_sessions SET name = ?, external_ref = ? WHERE id = ?', [to, s.external_ref ? parts.join(':') : null, s.id]);
  }
}

async function renameLine(conn, { branchId, serviceId, name: rawName, everywhere }) {
  await lockLocation(conn, branchId);
  const name = clean(rawName);
  const desks = await desksAt(conn, branchId);
  const own = desks.filter((d) => d.service_id === serviceId);
  if (!own.length) throw new LineError(404, 'That line is not at this location.');
  const old = own[0].line;
  const [[{ elsewhere }]] = await conn.query('SELECT COUNT(DISTINCT branch_id) AS elsewhere FROM counters WHERE service_id = ? AND branch_id <> ?', [serviceId, branchId]);
  if (Number(elsewhere) && !everywhere) throw new LineError(403, `${old} is offered at other locations too, so only head office can rename it.`);
  refuseSameName(desks, name, { except: own.map((d) => d.id) });
  await conn.query('UPDATE services SET name = ? WHERE id = ?', [name, serviceId]);
  const [all] = await conn.query('SELECT id, branch_id, label FROM counters WHERE service_id = ?', [serviceId]);
  for (const desk of all) {
    /* "Court No. 1", "Court No. 1, Desk 2" and "Counter 4 - Deposits" carry the line's name; "Court No. 3" on the Traffic Court line does not. */
    const label = desk.label === old || desk.label?.startsWith(`${old}, Desk `) ? desk.label.replace(old, () => name)
      : desk.label?.endsWith(` - ${old}`) ? `${desk.label.slice(0, -old.length)}${name}` : null;
    if (!label) continue;
    await conn.query('UPDATE counters SET label = ? WHERE id = ?', [label, desk.id]);
    await renameSittings(conn, { branchId: desk.branch_id, serviceId, from: desk.label, to: label });
  }
  await renameSittings(conn, { branchId, serviceId, from: old, to: name });
}

async function renameDesk(conn, { branchId, deskId, label: rawLabel, everywhere }) {
  await lockLocation(conn, branchId);
  const label = clean(rawLabel);
  const desks = await desksAt(conn, branchId);
  const desk = desks.find((d) => d.id === deskId);
  if (!desk) throw new LineError(404, 'That is not at this location.');
  /* A courtroom with its own line is one thing with one name. */
  if (desk.label === desk.line && desks.filter((d) => d.service_id === desk.service_id).length === 1) {
    return renameLine(conn, { branchId, serviceId: desk.service_id, name: label, everywhere });
  }
  refuseSameName(desks, label, { except: [deskId] });
  await conn.query('UPDATE counters SET label = ? WHERE id = ?', [label, deskId]);
  return renameSittings(conn, { branchId, serviceId: desk.service_id, from: desk.label, to: label });
}

/** Opens or closes a desk. A line with no open desk is not offered from that moment. */
async function setDeskOpen(conn, { branchId, deskId, open }) {
  await lockLocation(conn, branchId);
  const desks = await desksAt(conn, branchId);
  const desk = desks.find((d) => d.id === deskId);
  if (!desk) throw new LineError(404, 'That is not at this location.');
  const lastOne = !desks.some((d) => d.id !== deskId && d.service_id === desk.service_id && d.is_active);
  if (!open) {
    const [[now]] = await conn.query(
      `SELECT COALESCE(SUM(t.status = 'waiting'), 0) AS waiting,
              COALESCE(SUM(t.status IN ('called', 'in_service') AND t.served_at_counter_id = ?), 0) AS here
         FROM queue_tickets t JOIN queues q ON q.id = t.queue_id
        WHERE q.branch_id = ? AND q.service_id = ? AND q.queue_date = CURDATE()`, [deskId, branchId, desk.service_id]);
    if (Number(now.here)) throw new LineError(409, `Someone is at ${desk.label} now. Close it when they have finished.`);
    if (lastOne && Number(now.waiting)) {
      throw new LineError(409, `${now.waiting} ${Number(now.waiting) === 1 ? 'person is' : 'people are'} waiting for ${desk.line}, and nowhere else serves them. Close it when they have been seen.`);
    }
    await unseat(conn, { counterId: deskId });
  }
  await conn.query('UPDATE counters SET is_active = ? WHERE id = ?', [open, deskId]);
  if (open || lastOne) {
    await conn.query('UPDATE queues SET is_active = ? WHERE branch_id = ? AND service_id = ? AND queue_date = CURDATE()', [open, branchId, desk.service_id]);
  }
  if (open) await conn.query('UPDATE services SET is_active = TRUE WHERE id = ?', [desk.service_id]);
}

/** Every line here with its desks, open and closed, and what closing one would touch. */
async function linesAt(db, branchId) {
  const [rows] = await db.query(
    `SELECT s.id, s.name, s.ticket_prefix, s.base_avg_time_minutes AS minutes,
            c.id AS desk_id, c.label, c.counter_number, c.is_active,
            EXISTS (SELECT 1 FROM counters o WHERE o.service_id = s.id AND o.branch_id <> c.branch_id) AS elsewhere,
            (SELECT COUNT(*) FROM queue_tickets t JOIN queues q ON q.id = t.queue_id
              WHERE q.branch_id = c.branch_id AND q.service_id = s.id AND q.queue_date = CURDATE() AND t.status = 'waiting') AS waiting
       FROM counters c JOIN services s ON s.id = c.service_id
      WHERE c.branch_id = ? ORDER BY c.counter_number`, [branchId]);
  const ids = [...new Set(rows.map((r) => r.id))];
  const [sittings] = ids.length ? await db.query(
    `SELECT service_id, name, COUNT(*) AS n FROM scheduled_sessions
      WHERE branch_id = ? AND service_id IN (${placeholders(ids.length)}) AND session_date >= CURDATE()
        AND status IN ('draft', 'open', 'in_progress', 'closed')
      GROUP BY service_id, name`, [branchId, ...ids]) : [[]];
  const lines = new Map();
  for (const r of rows) {
    if (!lines.has(r.id)) {
      lines.set(r.id, { id: r.id, name: r.name, ticket_prefix: r.ticket_prefix, minutes: r.minutes, elsewhere: Boolean(r.elsewhere), waiting: Number(r.waiting), desks: [] });
    }
    const to_come = sittings.filter((x) => x.service_id === r.id && (x.name === r.label || x.name === r.name)).reduce((n, x) => n + Number(x.n), 0);
    lines.get(r.id).desks.push({ id: r.desk_id, label: r.label, open: Boolean(r.is_active), sittings_to_come: to_come });
  }
  return [...lines.values()];
}

module.exports = { LineError, linePrefix, addLine, addDesk, renameLine, renameDesk, setDeskOpen, linesAt };
