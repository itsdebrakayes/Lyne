/**
 * Lobby "Now Serving" screens (migrations 052, 063), against a REAL MySQL
 * server: who may create one, what its link shows (numbers and counters; a
 * name only when its manager turned names on, and never for a restricted court
 * matter), that two screens showing the same calls never both speak, that it
 * is embeddable, and that switching it off kills the link.
 *
 *   npm run test:db     (local Docker MySQL; creates and deletes rows "lbt-*")
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
const { stubSupabase } = require('../helpers/fakeSupabase');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) {
  throw new Error(`lobby-display test refuses to run against ${host}: local databases only.`);
}

const A = 'lbt-biz-a';
const B = 'lbt-biz-b';

let pool;
let server;
let baseUrl;

async function cleanup() {
  for (const biz of [A, B]) {
    await pool.query('DELETE FROM lobby_displays WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM session_cause_list WHERE session_id = ?', [`${biz}-sitting`]);
    await pool.query('DELETE FROM session_registrations WHERE session_id = ?', [`${biz}-sitting`]);
    await pool.query('DELETE FROM scheduled_sessions WHERE id = ?', [`${biz}-sitting`]);
    await pool.query('DELETE FROM queue_tickets WHERE queue_id LIKE ?', [`${biz}-q%`]);
    await pool.query('DELETE FROM queues WHERE id LIKE ?', [`${biz}-q%`]);
    await pool.query('DELETE FROM audit_logs WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM staff WHERE business_id = ?', [biz]);
    await pool.query('DELETE c FROM counters c JOIN branches br ON br.id = c.branch_id WHERE br.business_id = ?', [biz]);
    await pool.query('DELETE FROM services WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM branches WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM businesses WHERE id = ?', [biz]);
  }
}

async function seedOrg(biz, label) {
  await pool.query(
    `INSERT INTO businesses (id, name, slug, subscription_tier_id)
     VALUES (?, ?, ?, (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))`,
    [biz, `${label} Health`, `${biz}-slug`]
  );
  await pool.query('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [`${biz}-branch`, biz, `${label} Main`]);
  await pool.query('INSERT INTO services (id, business_id, name, ticket_prefix) VALUES (?, ?, ?, ?), (?, ?, ?, ?)',
    [`${biz}-svc1`, biz, 'Pharmacy', 'PH', `${biz}-svc2`, biz, 'Radiology', 'RD']);
  await pool.query('INSERT INTO counters (id, branch_id, service_id, counter_number, label) VALUES (?, ?, ?, 1, ?)',
    [`${biz}-ctr`, `${biz}-branch`, `${biz}-svc1`, 'Window 3']);
  await pool.query('INSERT INTO queues (id, branch_id, service_id, queue_date) VALUES (?, ?, ?, CURDATE()), (?, ?, ?, CURDATE())',
    [`${biz}-q1`, `${biz}-branch`, `${biz}-svc1`, `${biz}-q2`, `${biz}-branch`, `${biz}-svc2`]);
  const role = async (name) => (await pool.query('SELECT id FROM roles WHERE name = ?', [name]))[0][0].id;
  await pool.query(
    `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash) VALUES
       (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`${biz}-mgr`, biz, `${biz}-branch`, await role('manager'), `${biz}-mgr-uid`, `LBT-${label}-M`, seal(`${label} Manager`), seal(`${biz}-mgr@example.test`), fingerprint(`${biz}-mgr@example.test`),
      `${biz}-clerk`, biz, `${biz}-branch`, await role('line_staff'), `${biz}-clerk-uid`, `LBT-${label}-C`, seal(`${label} Clerk`), seal(`${biz}-clerk@example.test`), fingerprint(`${biz}-clerk@example.test`)]
  );
  await pool.query(
    `INSERT INTO queue_tickets (id, queue_id, ticket_number, verification_code, guest_name, guest_name_hash, guest_phone, visit_reason, position, status, called_at, served_at_counter_id) VALUES
       (?, ?, 'PH-007', 'LBT001', ?, NULL, ?, 'private reason', 1, 'called', NOW(), ?),
       (?, ?, 'PH-008', 'LBT002', ?, NULL, NULL, NULL, 2, 'waiting', NULL, NULL),
       (?, ?, 'PH-009', 'LBT003', ?, NULL, NULL, NULL, 3, 'waiting', NULL, NULL),
       (?, ?, 'RD-001', 'LBT004', ?, NULL, NULL, NULL, 1, 'waiting', NULL, NULL)`,
    [`${biz}-t1`, `${biz}-q1`, seal('Secret Person'), seal('+18765550111'), `${biz}-ctr`, `${biz}-t2`, `${biz}-q1`, seal('Another Person'), `${biz}-t3`, `${biz}-q1`, seal('Third Person'), `${biz}-t4`, `${biz}-q2`, seal('Fourth Person')]
  );
}

/* Puts a ticket on a court list as a restricted matter. */
async function restrict(biz, ticketId) {
  await pool.query(
    `INSERT INTO scheduled_sessions (id, business_id, branch_id, service_id, name, session_date, starts_at, capacity)
     VALUES (?, ?, ?, ?, 'Court 2', CURDATE(), '09:30:00', 50)`,
    [`${biz}-sitting`, biz, `${biz}-branch`, `${biz}-svc1`]
  );
  await pool.query(
    `INSERT INTO session_registrations (id, session_id, queue_ticket_id, registration_code, reference, status)
     VALUES (?, ?, ?, 'LBTREG', 'CR-2026-77', 'checked_in')`,
    [`${biz}-reg`, `${biz}-sitting`, ticketId]
  );
  await pool.query(
    `INSERT INTO session_cause_list (id, session_id, reference, reference_key, list_flags)
     VALUES (?, ?, 'CR-2026-77', 'CR202677', 'restricted')`,
    [`${biz}-cl`, `${biz}-sitting`]
  );
}

async function call(token, method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

test('a lobby screen shows numbers and counters by private link, and nothing else', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://lobby-display-test.invalid';
  process.env.SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'test-key';
  stubSupabase(module);

  pool = require('../../src/db/pool');
  const display = require('../../src/routes/display');
  const { forget } = require('../../src/lib/lobbyDisplay');
  const app = express();
  app.use(express.json());
  app.use('/display', display.pages);
  app.use('/api/display', display.feed);
  app.use('/api/displays', display.manage);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await cleanup().catch(() => {});
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  await cleanup();
  await seedOrg(A, 'Alpha');
  await seedOrg(B, 'Bravo');

  // ── Who may create one: a manager for their own branch. Not a clerk, not next door.
  const create = (uid, body) => call(uid, 'POST', '/api/displays', body);
  assert.equal((await create(null, { branch_id: `${A}-branch`, name: 'Hall' })).status, 401);
  assert.equal((await create(`${A}-clerk-uid`, { branch_id: `${A}-branch`, name: 'Hall' })).status, 403);
  assert.equal((await create(`${B}-mgr-uid`, { branch_id: `${A}-branch`, name: 'Hall' })).status, 403, 'another organisation');
  assert.equal((await create(`${A}-mgr-uid`, { branch_id: `${A}-branch`, name: '' })).status, 400);
  assert.equal((await create(`${A}-mgr-uid`, { branch_id: `${A}-branch`, name: 'Hall', service_id: `${B}-svc1` })).status, 400, 'a service from another organisation');

  const made = await create(`${A}-mgr-uid`, { branch_id: `${A}-branch`, name: 'Main Hall' });
  assert.equal(made.status, 201, made.text);
  assert.match(made.body.path, /^\/display\/[A-Za-z0-9_-]{43}$/);
  const token = made.body.path.split('/').pop();

  // ── The feed: numbers, counters, counts. No names, phones, reasons or codes.
  const feed = await call(null, 'GET', `/api/display/${token}`);
  assert.equal(feed.status, 200, feed.text);
  assert.equal(feed.body.organisation, 'Alpha Health');
  assert.equal(feed.body.branch, 'Alpha Main');
  assert.deepEqual(feed.body.serving.map((s) => [s.ticket, s.counter, s.state]), [['PH-007', 'Window 3', 'called']]);
  const pharmacy = feed.body.lines.find((l) => l.service === 'Pharmacy');
  assert.equal(pharmacy.waiting, 2);
  assert.deepEqual(pharmacy.next, ['PH-008', 'PH-009']);
  assert.equal(feed.body.lines.find((l) => l.service === 'Radiology').waiting, 1);
  for (const secret of ['Secret Person', 'Secret P', 'Another Person', '8765550111', 'private reason', 'LBT001', 'Bravo', A]) {
    assert.ok(!feed.text.includes(secret), `the feed must not contain ${secret}`);
  }
  assert.equal(made.body.names, 'off', 'a new screen shows no names');
  assert.equal(feed.body.say_times, 2, 'and says each call twice');
  assert.match(feed.body.page, /^[0-9a-f]{12}$/, 'the page version, so a screen reloads only on a new version');

  // ── Names: only a manager of the branch turns them on, and it is audit-logged.
  const patch = (uid, body) => call(uid, 'PATCH', `/api/displays/${made.body.id}`, body);
  assert.equal((await patch(`${A}-clerk-uid`, { names: 'short' })).status, 403);
  assert.equal((await patch(`${B}-mgr-uid`, { names: 'short' })).status, 403, 'another organisation');
  assert.equal((await patch(`${A}-mgr-uid`, { names: 'everyone' })).status, 400);
  assert.equal((await patch(`${A}-mgr-uid`, {})).status, 400);
  assert.equal((await patch(`${A}-mgr-uid`, { say_times: 4 })).status, 400);
  const named = await patch(`${A}-mgr-uid`, { names: 'short', say_times: 0 });
  assert.equal(named.status, 200, named.text);
  assert.equal(named.body.names, 'short');
  assert.equal(named.body.say_times, 0);
  const shortFeed = await call(null, 'GET', `/api/display/${token}`);
  assert.equal(shortFeed.body.serving[0].name, 'Secret P.');
  assert.equal(shortFeed.body.say_times, 0);
  for (const secret of ['Secret Person', '8765550111', 'private reason', 'LBT001', 'Another Person']) {
    assert.ok(!shortFeed.text.includes(secret), `a screen with names must still not contain ${secret}`);
  }
  assert.equal((await patch(`${A}-mgr-uid`, { names: 'full' })).status, 200);
  assert.equal((await call(null, 'GET', `/api/display/${token}`)).body.serving[0].name, 'Secret Person');

  // ── A restricted matter on a court list is never named, whatever the screen says.
  await restrict(A, `${A}-t1`);
  forget(token);
  const sealedFeed = await call(null, 'GET', `/api/display/${token}`);
  assert.equal(sealedFeed.body.serving[0].ticket, 'PH-007');
  assert.equal(sealedFeed.body.serving[0].name, undefined);
  assert.ok(!sealedFeed.text.includes('Secret'), 'no part of a restricted name');

  // ── Lines come in the order people count them, not letter by letter.
  const rename = (first, second) => pool.query(
    'UPDATE services SET name = CASE id WHEN ? THEN ? ELSE ? END WHERE id IN (?, ?)',
    [`${A}-svc1`, first, second, `${A}-svc1`, `${A}-svc2`]
  );
  await rename('Court No. 10', 'Court No. 2');
  forget(token);
  const counted = await call(null, 'GET', `/api/display/${token}`);
  assert.deepEqual(counted.body.lines.map((l) => l.service), ['Court No. 2', 'Court No. 10']);
  await rename('Pharmacy', 'Radiology');
  forget(token);

  // ── A screen for one line shows that line only.
  const one = await create(`${A}-mgr-uid`, { branch_id: `${A}-branch`, name: 'Radiology Door', service_id: `${A}-svc2` });
  const oneFeed = await call(null, 'GET', `/api/display/${one.body.path.split('/').pop()}`);
  assert.deepEqual(oneFeed.body.lines.map((l) => l.service), ['Radiology']);
  assert.deepEqual(oneFeed.body.serving, []);

  // ── Two screens that can show the same call never both speak.
  assert.equal(one.body.say_times, 2, 'nothing else at the branch speaks, so it does');
  const voice = (id, say) => call(`${A}-mgr-uid`, 'PATCH', `/api/displays/${id}`, { say_times: say });
  const hallVoice = await voice(made.body.id, 3);
  assert.equal(hallVoice.status, 200, hallVoice.text);
  assert.deepEqual(hallVoice.body.silenced, ['Radiology Door'], 'the hall shows every line, so the door goes quiet');
  assert.equal((await call(null, 'GET', `/api/display/${one.body.path.split('/').pop()}`)).body.say_times, 0, 'and its link says so at once');
  const pharmacyDoor = await create(`${A}-mgr-uid`, { branch_id: `${A}-branch`, name: 'Pharmacy Door', service_id: `${A}-svc1` });
  assert.equal(pharmacyDoor.body.say_times, 0, 'a new screen beside one that speaks starts with a chime');
  assert.deepEqual((await voice(one.body.id, 1)).body.silenced, ['Main Hall']);
  assert.deepEqual((await voice(pharmacyDoor.body.id, 2)).body.silenced, [], 'two doors for two different lines may both speak');
  const voices = Object.fromEntries((await call(`${A}-mgr-uid`, 'GET', `/api/displays?branch_id=${A}-branch`)).body.displays.map((d) => [d.name, d.say_times]));
  assert.deepEqual(voices, { 'Main Hall': 0, 'Radiology Door': 1, 'Pharmacy Door': 2 });

  // ── The page: served for a well-formed link, embeddable, no inline script.
  const page = await call(null, 'GET', `/display/${token}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors \*/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-frame-options'), null);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(page.text), 'no inline script');
  assert.equal((await call(null, 'GET', '/display/not-a-token')).status, 404);
  assert.equal((await call(null, 'GET', '/display/display.js')).status, 200);
  assert.match(page.headers.get('content-security-policy'), /font-src 'self'/);
  assert.equal((await call(null, 'GET', '/display/lyne-logo.png')).status, 200);
  assert.equal((await call(null, 'GET', '/display/fonts/Manrope-800ExtraBold.ttf')).status, 200);
  assert.equal((await call(null, 'GET', '/display/fonts/..%2Fdisplay.js')).status, 404);

  // ── Unknown link: 404, and the same for a made-up one of the right shape.
  assert.equal((await call(null, 'GET', `/api/display/${'x'.repeat(43)}`)).status, 404);

  // ── Listing: the branch's own screens only.
  const list = await call(`${A}-mgr-uid`, 'GET', `/api/displays?branch_id=${A}-branch`);
  assert.equal(list.body.displays.length, 3);
  assert.equal((await call(`${B}-mgr-uid`, 'GET', `/api/displays?branch_id=${A}-branch`)).status, 403);

  // ── Switched off: next door cannot, the manager can, and the link dies at once.
  assert.equal((await call(`${B}-mgr-uid`, 'DELETE', `/api/displays/${made.body.id}`)).status, 403);
  assert.equal((await call(`${A}-mgr-uid`, 'DELETE', `/api/displays/${made.body.id}`)).status, 200);
  assert.equal((await call(null, 'GET', `/api/display/${token}`)).status, 404);
  forget();

  const [audit] = await pool.query("SELECT action FROM audit_logs WHERE business_id = ? AND action LIKE 'lobby_display_%' ORDER BY created_at, action", [A]);
  assert.deepEqual(audit.map((a) => a.action).sort(), [
    'lobby_display_created', 'lobby_display_created', 'lobby_display_created',
    'lobby_display_names_full', 'lobby_display_names_short', 'lobby_display_revoked',
    'lobby_display_say_times_0', 'lobby_display_say_times_0', 'lobby_display_say_times_0',
    'lobby_display_say_times_1', 'lobby_display_say_times_2', 'lobby_display_say_times_3',
  ]);
});
