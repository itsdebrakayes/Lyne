/**
 * Lyne Station pairing (migration 064, routes/stations.js), against a REAL
 * MySQL server: a device shows a code, only a manager of that location can
 * claim it, the device collects its token once, a kiosk token works as the
 * location's kiosk and nothing more, a screen token only says which lobby
 * screen to show, and unpairing stops the device.
 *
 *   npm run test:db     (local Docker MySQL; creates and deletes rows "stt-*")
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
const { stubSupabase } = require('../helpers/fakeSupabase');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) {
  throw new Error(`stations test refuses to run against ${host}: local databases only.`);
}

const A = 'stt-biz-a';
const B = 'stt-biz-b';

let pool;
let server;
let baseUrl;

async function cleanup() {
  for (const biz of [A, B]) {
    await pool.query('DELETE FROM stations WHERE business_id = ? OR platform = ?', [biz, `test-${biz}`]);
    await pool.query('DELETE FROM lobby_displays WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM audit_logs WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM staff WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM branches WHERE business_id = ?', [biz]);
    await pool.query('DELETE FROM businesses WHERE id = ?', [biz]);
  }
}

async function seedOrg(biz, label) {
  await pool.query(
    `INSERT INTO businesses (id, name, slug, subscription_tier_id)
     VALUES (?, ?, ?, (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))`,
    [biz, `${label} Court`, `${biz}-slug`]
  );
  await pool.query('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?), (?, ?, ?)',
    [`${biz}-branch`, biz, `${label} Main`, `${biz}-branch2`, biz, `${label} East`]);
  const role = async (name) => (await pool.query('SELECT id FROM roles WHERE name = ?', [name]))[0][0].id;
  for (const [who, r, br] of [['exec', 'executive', 'branch'], ['mgr', 'manager', 'branch'], ['mgr2', 'manager', 'branch2'], ['clerk', 'line_staff', 'branch']]) {
    await pool.query(
      'INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [`${biz}-${who}`, biz, `${biz}-${br}`, await role(r), `${biz}-${who}-uid`, `STT-${label}-${who}`.slice(0, 20), seal(`${label} ${who}`), seal(`${biz}-${who}@example.test`), fingerprint(`${biz}-${who}@example.test`)]
    );
  }
  await pool.query(
    `INSERT INTO lobby_displays (id, business_id, branch_id, name, token, created_by_staff_id)
     VALUES (?, ?, ?, 'Main Hall', ?, ?)`,
    [`${biz}-screen`, biz, `${biz}-branch`, `${biz}-screen-token`.padEnd(43, 'x'), `${biz}-mgr`]
  );
}

async function call(auth, method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text };
}
const as = (who) => `Bearer ${who}-uid`;

test('a kiosk or lobby TV is paired by a code a manager enters, and unpaired by a manager', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://stations-test.invalid';
  process.env.SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'test-key';
  stubSupabase(module);

  pool = require('../../src/db/pool');
  const stations = require('../../src/routes/stations');
  const app = express();
  app.use(express.json());
  app.use('/api/stations', stations.device);
  app.use('/api/stations', stations.manage);
  app.use('/api/auth', require('../../src/routes/auth'));
  app.use('/api/hearings', require('../../src/routes/hearings'));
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

  // ── A new device asks for a code. Nobody has signed in on it.
  const start = (body = {}) => call(null, 'POST', '/api/stations/pair', { platform: `test-${A}`, ...body });
  const kiosk = await start();
  assert.equal(kiosk.status, 201, kiosk.text);
  assert.match(kiosk.body.code, /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/, 'six letters and numbers, no 0/O or 1/I/L');
  assert.match(kiosk.body.secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await start({ admin: true })).status, 400, 'nothing but platform and version');
  const [[stored]] = await pool.query('SELECT pairing_secret_hash, token_hash FROM stations WHERE pairing_code = ?', [kiosk.body.code.replace('-', '')]);
  assert.notEqual(stored.pairing_secret_hash, kiosk.body.secret, 'only a hash of the secret is kept');

  const collect = (secret) => call(null, 'POST', '/api/stations/pair/collect', { secret });
  assert.equal((await collect(kiosk.body.secret)).body.status, 'waiting');
  assert.equal((await collect('x'.repeat(43))).body.status, 'expired', 'a secret nobody issued');

  // ── Only a manager of that location, or an executive, may claim it.
  const claim = (who, body) => call(as(who), 'POST', '/api/stations/claim', { name: 'Ground Floor Kiosk', kind: 'kiosk', ...body });
  assert.equal((await call(null, 'POST', '/api/stations/claim', { code: kiosk.body.code, kind: 'kiosk', name: 'X' })).status, 401);
  assert.equal((await claim(`${A}-clerk`, { code: kiosk.body.code })).status, 403, 'a clerk');
  assert.equal((await claim(`${B}-mgr`, { code: kiosk.body.code, branch_id: `${A}-branch` })).status, 403, 'another organisation');
  assert.equal((await claim(`${A}-mgr2`, { code: kiosk.body.code, branch_id: `${A}-branch` })).status, 403, 'a manager of another location');
  assert.equal((await claim(`${A}-mgr`, { code: 'ABC-12' })).status, 400, 'not a code');
  assert.equal((await claim(`${A}-mgr`, { code: 'ZZZ-ZZZ' })).status, 404, 'a code no device shows');

  const claimed = await claim(`${A}-mgr`, { code: kiosk.body.code.toLowerCase().replace('-', ' ') });
  assert.equal(claimed.status, 201, claimed.text);
  assert.equal(claimed.body.kind, 'kiosk');
  assert.equal(claimed.body.waiting_for_device, true);
  assert.equal((await claim(`${A}-exec`, { code: kiosk.body.code })).status, 404, 'a code is claimed once');

  // ── The device collects its token once; the second ask gets nothing.
  const paired = await collect(kiosk.body.secret);
  assert.equal(paired.body.status, 'paired', paired.text);
  assert.match(paired.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(paired.body.station.path, '/kiosk/');
  assert.equal(paired.body.station.organisation, 'Alpha Court');
  assert.equal(paired.body.station.location, 'Alpha Main');
  assert.equal((await collect(kiosk.body.secret)).body.status, 'expired', 'the secret is spent');
  const kioskAuth = `Station ${paired.body.token}`;
  const [[row]] = await pool.query('SELECT token_hash, pairing_code, pairing_secret_hash FROM stations WHERE id = ?', [claimed.body.id]);
  assert.notEqual(row.token_hash, paired.body.token, 'only a hash of the token is kept');
  assert.equal(row.pairing_code, null);
  assert.equal(row.pairing_secret_hash, null);

  // ── A paired kiosk is the location's kiosk, and nothing more.
  const me = await call(kioskAuth, 'GET', '/api/auth/me');
  assert.equal(me.status, 200, me.text);
  assert.equal(me.body.type, 'staff');
  assert.equal(me.body.station, true);
  assert.equal(me.body.record.role_name, 'kiosk_clerk');
  assert.equal(me.body.record.branch_id, `${A}-branch`);
  assert.equal(me.body.record.business_name, 'Alpha Court');
  assert.equal(me.body.mfa.satisfied, true);
  assert.equal((await call(kioskAuth, 'GET', '/api/hearings/terms')).status, 200, 'a kiosk route');
  assert.equal((await call(kioskAuth, 'GET', `/api/stations?branch_id=${A}-branch`)).status, 403, 'not a manager');
  assert.equal((await call(`Station ${'y'.repeat(43)}`, 'GET', '/api/auth/me')).body.code, 'station_unpaired');

  // ── A lobby TV is told which screen to show, and is refused everything else.
  const tv = await start();
  assert.equal((await claim(`${A}-mgr`, { code: tv.body.code, kind: 'screen', name: 'Hall TV' })).status, 400, 'which screen');
  assert.equal((await claim(`${A}-mgr`, { code: tv.body.code, kind: 'screen', name: 'Hall TV', display_id: `${B}-screen` })).status, 400, 'a screen of another organisation');
  assert.equal((await claim(`${A}-mgr`, { code: tv.body.code, kind: 'screen', name: 'Hall TV', display_id: `${A}-screen` })).status, 201);
  const tvPaired = await collect(tv.body.secret);
  assert.equal(tvPaired.body.station.path, `/display/${`${A}-screen-token`.padEnd(43, 'x')}`);
  const tvAuth = `Station ${tvPaired.body.token}`;
  assert.equal((await call(tvAuth, 'GET', '/api/stations/me')).body.screen, 'Main Hall');
  assert.equal((await call(tvAuth, 'GET', '/api/auth/me')).status, 403, 'a screen is not a kiosk');

  // ── The manager sees both; another location's manager sees neither.
  const list = await call(as(`${A}-mgr`), 'GET', `/api/stations?branch_id=${A}-branch`);
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.stations.map((s) => [s.kind, s.name, s.online]).sort(), [['kiosk', 'Ground Floor Kiosk', true], ['screen', 'Hall TV', true]]);
  assert.equal(list.body.stations.find((s) => s.kind === 'screen').screen, 'Main Hall');
  assert.equal((await call(as(`${A}-mgr2`), 'GET', `/api/stations?branch_id=${A}-branch`)).status, 403);

  // ── Unpairing: refused to others, and the device stops at once on this server.
  assert.equal((await call(as(`${B}-mgr`), 'DELETE', `/api/stations/${claimed.body.id}`)).status, 403);
  assert.equal((await call(as(`${A}-mgr`), 'DELETE', `/api/stations/${claimed.body.id}`)).status, 200);
  const gone = await call(kioskAuth, 'GET', '/api/stations/me');
  assert.equal(gone.status, 401);
  assert.equal(gone.body.code, 'station_unpaired');
  assert.equal((await call(kioskAuth, 'GET', '/api/hearings/terms')).status, 401);

  // ── Switching the lobby screen off tells the TV so, in words.
  await pool.query('UPDATE lobby_displays SET revoked_at = NOW() WHERE id = ?', [`${A}-screen`]);
  const off = await call(tvAuth, 'GET', '/api/stations/me');
  assert.equal(off.body.path, null);
  assert.match(off.body.message, /switched off/);

  // ── A code nobody claims runs out.
  const late = await start();
  await pool.query('UPDATE stations SET pairing_expires_at = NOW() - INTERVAL 1 MINUTE WHERE pairing_code = ?', [late.body.code.replace('-', '')]);
  assert.equal((await collect(late.body.secret)).body.status, 'expired');
  assert.equal((await claim(`${A}-mgr`, { code: late.body.code })).status, 404);

  const [audit] = await pool.query('SELECT action FROM audit_logs WHERE business_id = ? AND resource_type = ? ORDER BY created_at', [A, 'station']);
  assert.deepEqual(audit.map((a) => a.action).sort(), ['station_paired_kiosk', 'station_paired_screen', 'station_unpaired']);
});
