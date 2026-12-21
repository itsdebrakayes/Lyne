/**
 * A fictional court for the load test, built in the load test's own database
 * only. The organisation, its courtrooms and the people's accounts go in by
 * SQL; the court's list goes in the way a registrar sends it (the upload, then
 * check and publish), and people are checked in at the kiosk, so the run
 * starts from the same rows a real court day makes.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const backend = createRequire(new URL('../../../apps/backend/package.json', import.meta.url));

export const ORG = 'loadtest-court';
const BRANCH = `${ORG}-branch`;

export function jamaicaToday() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Jamaica', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
  return { iso: `${parts.year}-${parts.month}-${parts.day}`, court: `${parts.day}/${parts.month}/${parts.year}` };
}

export async function connect({ host, port, password }) {
  const mysql = backend('mysql2/promise');
  return mysql.createPool({ host, port, user: 'root', password, database: 'lyne', connectionLimit: 4 });
}

/** The organisation, its courtrooms and everyone who signs in. */
export async function seedPeople(db, { rooms, clerks, kiosks, phones, managers }) {
  const { seal, fingerprint } = backend('./src/lib/fieldCrypto');
  const role = async (name) => (await db.query('SELECT id FROM roles WHERE name = ?', [name]))[0][0].id;
  await db.query(
    `INSERT INTO businesses (id, name, slug, sector, subscription_tier_id)
     VALUES (?, 'Load Test Court', ?, 'judiciary', (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))`,
    [ORG, `${ORG}-slug`]
  );
  await db.query('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [BRANCH, ORG, 'Load Test Court House']);
  const roomIds = [];
  for (let i = 1; i <= rooms; i += 1) {
    const id = `${ORG}-room-${i}`;
    roomIds.push(id);
    await db.query('INSERT INTO services (id, business_id, name, ticket_prefix) VALUES (?, ?, ?, ?)', [id, ORG, `Courtroom ${i}`, `C${i}`]);
    await db.query('INSERT INTO counters (id, branch_id, service_id, counter_number, label) VALUES (?, ?, ?, ?, ?)',
      [`${ORG}-ctr-${i}`, BRANCH, id, i, `Courtroom ${i}`]);
  }
  const staff = [];
  const addStaff = async (uid, roleName, name, serviceId = null) => {
    const email = `${uid}@loadtest.invalid`;
    await db.query(
      `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash, assigned_service_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), ORG, BRANCH, await role(roleName), uid, uid.toUpperCase(), seal(name), seal(email), fingerprint(email), serviceId]
    );
    staff.push(uid);
  };
  for (let i = 1; i <= managers; i += 1) await addStaff(`lt-manager-${i}`, 'manager', `Court Administrator ${i}`);
  for (let i = 1; i <= clerks; i += 1) await addStaff(`lt-clerk-${i}`, 'line_staff', `Courtroom Clerk ${i}`, roomIds[(i - 1) % rooms]);
  for (let i = 1; i <= kiosks; i += 1) await addStaff(`lt-kiosk-${i}`, 'kiosk_clerk', `Kiosk ${i}`);
  const rows = [];
  for (let i = 1; i <= phones; i += 1) {
    const email = `lt-user-${i}@loadtest.invalid`;
    rows.push([randomUUID(), `lt-user-${i}`, seal(email), fingerprint(email), seal(`Court User ${i}`)]);
  }
  for (let i = 0; i < rows.length; i += 500) {
    await db.query('INSERT INTO users (id, supabase_uid, email, email_hash, full_name) VALUES ?', [rows.slice(i, i + 500)]);
  }
  const displays = [];
  for (let i = 1; i <= 6; i += 1) {
    const token = `${'loadtestdisplaytoken'.padEnd(40, 'x')}${String(i).padStart(3, '0')}`;
    await db.query('INSERT INTO lobby_displays (id, business_id, branch_id, name, token) VALUES (?, ?, ?, ?, ?)',
      [`${ORG}-screen-${i}`, ORG, BRANCH, `Waiting Hall ${i}`, token]);
    displays.push(token);
  }
  return { branchId: BRANCH, roomIds, displays };
}

/** The day's list, sent the way a registrar sends it, then checked and published. */
export async function loadList(api, { rooms, matters, startsAt }) {
  const { court, iso } = jamaicaToday();
  const lines = ['Case No,Date,Courtroom,Time,Surname'];
  for (let i = 1; i <= matters; i += 1) {
    lines.push(`LT-${String(i).padStart(5, '0')},${court},Courtroom ${((i - 1) % rooms) + 1},${startsAt},Surname${i}`);
  }
  const upload = await api('lt-manager-1', 'POST', '/api/list-feed/upload', {
    business_id: ORG, file_name: 'loadtest.csv', content_base64: Buffer.from(lines.join('\n')).toString('base64'),
  });
  if (upload.status >= 300) throw new Error(`list upload: ${upload.status} ${JSON.stringify(upload.body).slice(0, 300)}`);
  const sittings = await api('lt-manager-1', 'GET', `/api/sessions?business_id=${ORG}&from=${iso}&to=${iso}`);
  const list = Array.isArray(sittings.body) ? sittings.body : sittings.body?.sessions || [];
  for (const s of list) {
    const r = await api('lt-manager-1', 'PATCH', `/api/sessions/${s.id}/check`, { checked: true });
    if (r.status >= 300) throw new Error(`check sitting: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  const pub = await api('lt-manager-1', 'POST', '/api/list-feed/publish', { business_id: ORG, from: iso, to: iso });
  if (pub.status >= 300) throw new Error(`publish: ${pub.status} ${JSON.stringify(pub.body).slice(0, 200)}`);
  return list.map((s) => s.id);
}

/** People checked in at the kiosks, each then holding the ticket on a phone. */
export async function checkIn(api, db, { phones, kiosks, concurrency = 8 }) {
  const tickets = [];
  let next = 1;
  const errors = {};
  async function worker(w) {
    while (next <= phones) {
      const i = next;
      next += 1;
      let r;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        r = await api(`lt-kiosk-${(w % kiosks) + 1}`, 'POST', '/api/sessions/check-in-by-reference',
          { reference: `LT-${String(i).padStart(5, '0')}`, surname: `Surname${i}` });
        if (r.status !== 500) break;
        errors.retried = (errors.retried || 0) + 1;
      }
      const ticket = r.body?.ticket;
      if (r.status >= 300 || !ticket?.id) {
        const k = `${r.status} ${String(r.body?.error || '').slice(0, 80)}`;
        errors[k] = (errors[k] || 0) + 1;
        continue;
      }
      await db.query('UPDATE queue_tickets SET user_id = (SELECT id FROM users WHERE supabase_uid = ?) WHERE id = ?', [`lt-user-${i}`, ticket.id]);
      tickets.push({ phone: i, id: ticket.id });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, w) => worker(w)));
  return { tickets, errors };
}
