/**
 * Settings → People and Settings → Courtrooms, against a REAL MySQL server.
 *
 * A court asks for a clerk, DKS approves, the clerk sets a password and is staff.
 * A courtroom is added, renamed and closed, and the next court list still finds it.
 *
 * Supabase and Resend are caught at the edge. Runs only when asked (npm run
 * test:db), on a local database, in rows with ids starting "pnr-".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
const { stubSupabase } = require('../helpers/fakeSupabase');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`people and rooms test refuses to run against ${host}: local databases only.`);

const emails = [];
const logins = { made: [], deleted: [], next: null };
let pool;

async function cleanup() {
  const q = (sql) => pool.query(sql);
  await q("DELETE FROM scheduled_sessions WHERE business_id LIKE 'pnr-%'");
  await q("DELETE t FROM queue_tickets t JOIN queues q ON q.id = t.queue_id WHERE q.branch_id LIKE 'pnr-%'");
  await q("DELETE FROM queues WHERE branch_id LIKE 'pnr-%'");
  await q("DELETE FROM staff_invites WHERE business_id LIKE 'pnr-%'");
  await q("DELETE FROM audit_logs WHERE business_id LIKE 'pnr-%'");
  await q("DELETE FROM staff WHERE business_id LIKE 'pnr-%'");
  await q("DELETE c FROM counters c JOIN branches b ON b.id = c.branch_id WHERE b.business_id LIKE 'pnr-%'");
  for (const table of ['services', 'branches']) await q(`DELETE FROM ${table} WHERE business_id LIKE 'pnr-%'`);
  await q("DELETE FROM businesses WHERE id LIKE 'pnr-%'");
  await q("DELETE FROM email_log WHERE purpose IN ('staff_invite', 'staff_request')");
}

async function seed() {
  for (const [id, name, sector] of [['pnr-court', 'Test Judiciary', 'judiciary'], ['pnr-bank', 'Test Bank', 'banking']]) {
    await pool.query('INSERT INTO businesses (id, name, slug, sector, subscription_tier_id) VALUES (?, ?, ?, ?, (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))', [id, name, id, sector]);
  }
  for (const [id, business, name] of [['pnr-king', 'pnr-court', 'King Street'], ['pnr-camp', 'pnr-court', 'Camp Road'], ['pnr-b1', 'pnr-bank', 'Half Way Tree'], ['pnr-b2', 'pnr-bank', 'New Kingston']]) {
    await pool.query('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [id, business, name]);
  }
  const people = [['exec', 'pnr-court', null, 'executive'], ['king', 'pnr-court', 'pnr-king', 'manager'], ['camp', 'pnr-court', 'pnr-camp', 'manager'], ['clerk', 'pnr-court', 'pnr-king', 'line_staff'],
    ['bank', 'pnr-bank', 'pnr-b1', 'manager'], ['bankexec', 'pnr-bank', null, 'executive'], ['dks', 'pnr-court', null, 'platform_admin']];
  for (const [who, business, branch, role] of people) {
    const email = `pnr-${who}@example.test`;
    await pool.query(
      `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash)
       VALUES (?, ?, ?, (SELECT id FROM roles WHERE name = ?), ?, ?, ?, ?, ?)`,
      [`pnr-${who}`, business, branch, role, `pnr-${who}`, `PNR-${who}`, seal('Test Person'), seal(email), fingerprint(email)]);
  }
}

test('people and rooms, from Settings', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  Object.assign(process.env, {
    SUPABASE_URL: 'https://people-test.invalid', SUPABASE_PUBLISHABLE_KEY: 'test-key', SUPABASE_SERVICE_KEY: 'test-service-key',
    RESEND_API_KEY: 'test-not-a-key', EMAIL_FROM: '', EMAIL_DAILY_CAP: '100000', EMAIL_PER_ADDRESS_PER_HOUR: '100', FRONTEND_URL: 'https://admin.example.test',
  });
  stubSupabase(module, { admin: {
    createUser: async (u) => {
      if (logins.next) return logins.next;
      const id = `pnr-login-${logins.made.length + 1}`;
      logins.made.push({ ...u, id });
      return { data: { user: { id } }, error: null };
    },
    deleteUser: async (id) => { logins.deleted.push(id); return { error: null }; },
  } });
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.resend.com/')) return realFetch(url, init);
    emails.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'em_test' }), { status: 200 });
  };

  pool = require('../../src/db/pool');
  const app = express();
  app.use(express.json());
  app.use('/staff-invite', require('../../src/routes/staff-invite'));
  app.use('/staff', require('../../src/routes/staff'));
  app.use('/lines', require('../../src/routes/lines'));
  app.use('/services', require('../../src/routes/services'));
  app.use('/assignments', require('../../src/routes/assignments'));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const call = async (who, method, path, body) => {
    const res = await realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer pnr-${who}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  t.after(async () => {
    global.fetch = realFetch;
    await new Promise((r) => { setTimeout(r, 200); });
    await cleanup();
    await new Promise((r) => server.close(r));
    await pool.end();
  });
  await cleanup();
  await seed();
  t.beforeEach(() => { emails.length = 0; logins.next = null; });

  const invite = (who, over = {}) => call(who, 'POST', '/staff-invite/create', { business_id: 'pnr-court', email: 'pnr-new@example.test', full_name: 'New Clerk', role: 'line_staff', ...over });
  const pending = async (who) => (await call(who, 'GET', '/staff-invite/pending?business_id=pnr-court')).body;
  const lines = async (who, branch) => (await call(who, 'GET', `/lines?branch_id=${branch}`)).body.lines;

  let code; let court1;
  await t.test('a courtroom with its own list is one line and one desk with one name', async () => {
    const { status, body } = await call('king', 'POST', '/lines', { name: 'Court No. 1' });
    assert.equal(status, 201, JSON.stringify(body));
    [court1] = body.lines;
    assert.deepEqual([court1.name, court1.ticket_prefix, court1.desks.map((d) => d.label), court1.desks[0].open], ['Court No. 1', 'A', ['Court No. 1'], true]);
    assert.equal((await call('king', 'POST', '/lines', { name: 'Courtroom 1' })).status, 409, 'the same room under another spelling');
    const other = await call('camp', 'POST', '/lines', { name: 'Court No. 1' });
    assert.equal(other.status, 201, 'another court has its own Court No. 1');
    assert.notEqual(other.body.lines[0].id, court1.id);
  });

  await t.test('asking for a clerk makes a request, not a usable code, and DKS is told without a name', async () => {
    const { status, body } = await invite('king', { assigned_service_id: court1.id });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.status, 'requested');
    assert.equal(body.invite_code, null);
    assert.deepEqual(emails.map((m) => m.to[0]), ['customersupport@uselyne.com']);
    assert.doesNotMatch(JSON.stringify(emails), /New Clerk|pnr-new/);
    const [row] = await pending('king');
    assert.deepEqual([row.status, row.link, row.service_name, row.email], ['requested', null, 'Court No. 1', 'pnr-new@example.test']);
    assert.equal((await invite('king')).status, 409, 'one invite per address');
    assert.deepEqual(await pending('camp'), [], 'another court\'s administrator does not see it');
  });

  await t.test('who may invite whom', async () => {
    assert.equal((await invite('king', { email: 'pnr-m@example.test', role: 'manager' })).status, 403);
    assert.equal((await invite('king', { email: 'pnr-m@example.test', branch_id: 'pnr-camp' })).status, 403);
    assert.equal((await invite('bank', { email: 'pnr-m@example.test' })).status, 403);
    assert.equal((await invite('clerk', { email: 'pnr-m@example.test' })).status, 403);
    assert.equal((await invite('exec', { email: 'pnr-m@example.test', role: 'manager' })).status, 400, 'an executive says where');
    assert.equal((await invite('king', { email: 'pnr-s@example.test', role: 'supervisor' })).status, 201);
    assert.equal((await invite('exec', { email: 'pnr-m@example.test', role: 'manager', branch_id: 'pnr-king' })).status, 201);
    assert.equal((await invite('king', { email: 'pnr-camp@example.test' })).status, 409, 'an address that already has an account');
  });

  await t.test('DKS approves: the person is emailed a link, and their manager can copy it', async () => {
    const list = await pending('king');
    const mine = list.find((r) => r.email === 'pnr-new@example.test');
    assert.equal((await call('king', 'POST', `/staff-invite/${mine.id}/approve`)).status, 403);
    const { status, body } = await call('dks', 'POST', `/staff-invite/${mine.id}/approve`);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.emailed, true);
    code = body.invite_code;
    assert.deepEqual(emails[0].to, ['pnr-new@example.test']);
    assert.match(emails[0].text, /Test Judiciary, King Street, as Courtroom Clerk/);
    assert.ok(emails[0].html.includes(`https://admin.example.test/#/invite/${code}`));
    assert.equal((await pending('king')).find((r) => r.id === mine.id).link, `https://admin.example.test/#/invite/${code}`);

    const boss = (await pending('exec')).find((r) => r.role === 'manager');
    await call('dks', 'POST', `/staff-invite/${boss.id}/approve`);
    const seen = (await pending('king')).find((r) => r.id === boss.id);
    assert.deepEqual([seen.link, seen.can_manage], [null, false], 'a manager never holds a manager\'s link');
    assert.equal((await call('king', 'DELETE', `/staff-invite/${boss.id}`)).status, 403);
    assert.equal((await call('camp', 'DELETE', `/staff-invite/${mine.id}`)).status, 403);
  });

  await t.test('the Activity Log says what was made, what was refused, and what DKS answered', async () => {
    await new Promise((r) => { setTimeout(r, 150); });
    const [rows] = await pool.query("SELECT action, actor_type FROM audit_logs WHERE business_id = 'pnr-court'");
    const has = (action, actor) => rows.some((r) => r.action === action && r.actor_type === actor);
    assert.ok(has('create_staff_invite', 'staff') && has('create_staff_invite_refused', 'staff'), JSON.stringify(rows));
    assert.ok(has('account_approved', 'system'));
  });

  await t.test('the invited person sees what it is, sets a password, and is a clerk in that courtroom', async () => {
    const look = await call(null, 'POST', '/staff-invite/look', { invite_code: code });
    assert.deepEqual([look.body.business, look.body.branch, look.body.role_title, look.body.full_name], ['Test Judiciary', 'King Street', 'Courtroom Clerk', 'New Clerk']);
    assert.equal((await call(null, 'POST', '/staff-invite/look', { invite_code: 'not-a-real-code' })).status, 404);

    assert.equal((await call(null, 'POST', '/staff-invite/redeem', { invite_code: code, password: 'short' })).status, 400);
    logins.next = { data: null, error: { code: 'email_exists', message: 'A user with this email address has already been registered' } };
    assert.equal((await call(null, 'POST', '/staff-invite/redeem', { invite_code: code, password: 'a-long-password' })).status, 409);
    logins.next = null;
    const done = await call(null, 'POST', '/staff-invite/redeem', { invite_code: code, password: 'a-long-password' });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const [[staff]] = await pool.query("SELECT s.*, r.name AS role FROM staff s JOIN roles r ON r.id = s.role_id WHERE s.email_hash = ?", [fingerprint('pnr-new@example.test')]);
    assert.deepEqual([staff.role, staff.branch_id, staff.assigned_service_id, staff.supabase_uid, staff.full_name], ['line_staff', 'pnr-king', court1.id, logins.made.at(-1).id, 'New Clerk']);
    assert.equal((await call(null, 'POST', '/staff-invite/redeem', { invite_code: code, password: 'a-long-password' })).status, 400, 'once only');
  });

  await t.test('if saving the person fails, their sign-in is taken back', async () => {
    const id = (await pending('king')).find((r) => r.email === 'pnr-s@example.test').id;
    const { body } = await call('dks', 'POST', `/staff-invite/${id}/approve`);
    logins.next = { data: { user: { id: 'pnr-king' } }, error: null };
    const { status } = await call(null, 'POST', '/staff-invite/redeem', { invite_code: body.invite_code, password: 'a-long-password' });
    assert.equal(status, 500, 'that sign-in already belongs to somebody');
    assert.equal(logins.deleted.at(-1), 'pnr-king');
    logins.next = null;
    assert.equal((await call(null, 'POST', '/staff-invite/redeem', { invite_code: body.invite_code, password: 'a-long-password' })).status, 201, 'and the invite still works');
  });

  await t.test('moving and switching off a clerk takes them off the desk they had', async () => {
    const [[clerk]] = await pool.query('SELECT id FROM staff WHERE email_hash = ?', [fingerprint('pnr-new@example.test')]);
    await pool.query('INSERT INTO staff_assignments (id, staff_id, counter_id, assignment_date) VALUES (UUID(), ?, ?, CURDATE())', [clerk.id, court1.desks[0].id]);
    assert.equal((await call('camp', 'PUT', `/staff/${clerk.id}`, { is_active: false })).status, 403);
    assert.equal((await call('exec', 'PUT', `/staff/${clerk.id}`, { branch_id: 'pnr-camp' })).status, 200);
    const [[moved]] = await pool.query('SELECT branch_id, assigned_service_id, (SELECT COUNT(*) FROM staff_assignments WHERE staff_id = s.id) AS desks FROM staff s WHERE id = ?', [clerk.id]);
    assert.deepEqual([moved.branch_id, moved.assigned_service_id, moved.desks], ['pnr-camp', null, 0]);
    assert.equal((await call('camp', 'PUT', `/staff/${clerk.id}`, { is_active: false })).status, 200);
    const shown = (await call('camp', 'GET', '/staff?business_id=pnr-court')).body;
    assert.ok(!shown.some((s) => s.id === clerk.id));
    const all = (await call('camp', 'GET', '/staff?business_id=pnr-court&include_inactive=1')).body;
    assert.ok(all.some((s) => s.id === clerk.id && !s.is_active));
    assert.equal((await call('camp', 'PUT', `/staff/${clerk.id}`, { is_active: true, role: 'supervisor' })).body.is_active, 1);
    assert.equal((await call('camp', 'PUT', `/staff/${clerk.id}`, { role: 'executive' })).status, 400);
    assert.equal((await call('king', 'PUT', '/staff/pnr-clerk', { role: 'manager' })).status, 200, 'the same rule as role_id: up to your own level');
    assert.equal((await call('camp', 'PUT', '/staff/pnr-camp', { is_active: false })).status, 400, 'not your own account');
  });

  await t.test('renaming a courtroom takes its coming sittings with it', async () => {
    await pool.query(
      `INSERT INTO scheduled_sessions (id, business_id, branch_id, service_id, external_ref, name, session_date, starts_at, ends_at, capacity, status)
       VALUES ('pnr-ses', 'pnr-court', 'pnr-king', ?, 'feed:pnr-king:2099-01-05:court1', 'Court No. 1', '2099-01-05', '10:00', '16:00', 20, 'open')`, [court1.id]);
    assert.equal((await lines('king', 'pnr-king'))[0].desks[0].sittings_to_come, 1);
    assert.equal((await call('camp', 'PATCH', `/lines/desks/${court1.desks[0].id}`, { label: 'Court No. 9' })).status, 404);
    const { status, body } = await call('king', 'PATCH', `/lines/desks/${court1.desks[0].id}`, { label: 'Court No. 7' });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual([body.lines[0].name, body.lines[0].desks[0].label], ['Court No. 7', 'Court No. 7']);
    const [[s]] = await pool.query("SELECT name, external_ref FROM scheduled_sessions WHERE id = 'pnr-ses'");
    assert.deepEqual([s.name, s.external_ref], ['Court No. 7', 'feed:pnr-king:2099-01-05:court7']);
  });

  await t.test('several courtrooms can share one line', async () => {
    const made = await call('exec', 'POST', '/lines', { branch_id: 'pnr-camp', name: 'Traffic Court' });
    const traffic = made.body.lines.find((l) => l.name === 'Traffic Court');
    const more = await call('camp', 'POST', `/lines/${traffic.id}/desks`, { label: 'Court No. 2' });
    assert.equal(more.status, 201, JSON.stringify(more.body));
    assert.equal((await call('camp', 'POST', `/lines/${traffic.id}/desks`, { label: 'Court 2' })).status, 409);
    assert.equal((await call('camp', 'POST', `/lines/${traffic.id}/desks`, {})).status, 400);
    const room = more.body.lines.find((l) => l.id === traffic.id).desks.find((d) => d.label === 'Court No. 2');
    const renamed = await call('camp', 'PATCH', `/lines/desks/${room.id}`, { label: 'Court No. 3' });
    const line = renamed.body.lines.find((l) => l.id === traffic.id);
    assert.deepEqual([line.name, line.desks.map((d) => d.label)], ['Traffic Court', ['Traffic Court', 'Court No. 3']], 'renaming one courtroom leaves the line alone');
  });

  await t.test('a courtroom people are waiting for cannot be closed under them', async () => {
    const desk = court1.desks[0].id;
    await pool.query("INSERT INTO queues (id, branch_id, service_id, queue_date) VALUES ('pnr-q', 'pnr-king', ?, CURDATE())", [court1.id]);
    await pool.query("INSERT INTO queue_tickets (id, queue_id, ticket_number, position, status, verification_code) VALUES ('pnr-t', 'pnr-q', 'A-001', 1, 'waiting', '000000')");
    const no = await call('king', 'PATCH', `/lines/desks/${desk}`, { open: false });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /1 person is waiting for Court No\. 7/);
    await pool.query("UPDATE queue_tickets SET status = 'served' WHERE id = 'pnr-t'");
    assert.equal((await call('king', 'PATCH', `/lines/desks/${desk}`, { open: false })).status, 200);
    let [[q]] = await pool.query("SELECT is_active FROM queues WHERE id = 'pnr-q'");
    assert.equal(q.is_active, 0, 'its line is not offered any more today');
    assert.match((await call('king', 'POST', '/lines', { name: 'Court No. 7' })).body.error, /closed\. Open it again/);
    const seat = () => call('king', 'POST', '/assignments', { staff_id: 'pnr-clerk', counter_id: desk });
    const shut = await seat();
    assert.deepEqual([shut.status, shut.body.error], [409, 'Court No. 7 is closed. Open it again in Settings first.']);
    assert.equal((await call('king', 'PATCH', `/lines/desks/${desk}`, { open: true })).status, 200);
    [[q]] = await pool.query("SELECT is_active FROM queues WHERE id = 'pnr-q'");
    assert.equal(q.is_active, 1);
    assert.equal((await seat()).status, 201, 'open again, it can have a clerk');
  });

  await t.test('a service two branches offer is shared, and only head office renames it', async () => {
    const first = (await call('bankexec', 'POST', '/lines', { branch_id: 'pnr-b1', name: 'Deposits', desks: 2 })).body.lines[0];
    assert.deepEqual(first.desks.map((d) => d.label), ['Counter 1 - Deposits', 'Counter 2 - Deposits']);
    const second = (await call('bankexec', 'POST', '/lines', { branch_id: 'pnr-b2', name: 'deposits' })).body.lines[0];
    assert.equal(second.id, first.id);
    assert.equal((await call('bank', 'PATCH', `/lines/${first.id}`, { name: 'Cash' })).status, 403);
    assert.equal((await call('bank', 'PUT', `/services/${first.id}`, { name: 'Cash' })).status, 403, 'nor by the older route');
    assert.equal((await call('bankexec', 'PATCH', `/lines/${first.id}`, { branch_id: 'pnr-b1', name: 'Cash' })).status, 200);
    assert.deepEqual((await lines('bankexec', 'pnr-b2'))[0].desks.map((d) => d.label), ['Counter 1 - Cash'], 'typed as "deposits", it kept the shared name');
  });
});
