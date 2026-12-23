/**
 * Settings → Keeping Records (routes/records.js) and the auditor's copy
 * (POST /api/export/audit), against a REAL MySQL server. All data invented;
 * ids start "krt-", removed at the end. Only the sign-in service is a stand-in.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`keeping-records test refuses to run against ${host}: local databases only.`);
const { stubSupabase } = require('../helpers/fakeSupabase');

const as = (uid) => ({ Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json' });

test('how long records are kept, the pause, and the auditor\'s copy', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://records-test.invalid';
  process.env.SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'test-key';
  stubSupabase(module);
  const pool = require('../../src/db/pool');
  const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
  const q = async (sql, params) => (await pool.query(sql, params))[0];
  const app = express();
  app.use(express.json());
  app.use('/api/records', require('../../src/routes/records'));
  app.use('/api/export', require('../../src/routes/orgExport'));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const cleanup = async () => {
    await q("DELETE FROM audit_logs WHERE business_id LIKE 'krt-%'");
    await q("DELETE FROM queue_tickets WHERE id LIKE 'krt-%'");
    await q("DELETE FROM users WHERE id LIKE 'krt-%'");
    await q("DELETE FROM staff WHERE id LIKE 'krt-%'");
    await q("DELETE FROM businesses WHERE id LIKE 'krt-%'");
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyne-audit-'));
  t.after(async () => {
    fs.rmSync(dir, { recursive: true, force: true });
    await cleanup().catch(() => {});
    await new Promise((r) => server.close(r));
    await pool.end();
  });
  await cleanup();

  const role = async (name) => (await q('SELECT id FROM roles WHERE name = ?', [name]))[0].id;
  for (const [biz, sector] of [['krt-a', 'judiciary'], ['krt-b', 'government_revenue']]) {
    await q('INSERT INTO businesses (id, name, slug, sector, subscription_tier_id) VALUES (?, ?, ?, ?, (SELECT x.id FROM subscription_tiers x ORDER BY x.id LIMIT 1))', [biz, `Org ${biz}`, biz, sector]);
    await q('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [`${biz}-br`, biz, `Place ${biz}`]);
    await q('INSERT INTO services (id, business_id, name) VALUES (?, ?, ?)', [`${biz}-sv`, biz, 'Service']);
    for (const r of ['executive', 'manager']) {
      const id = `${biz}-${r}`;
      await q('INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, biz, r === 'manager' ? `${biz}-br` : null, await role(r), `${id}-uid`, id, seal(`${r} of ${biz}`), seal(`${id}@example.test`), fingerprint(`${id}@example.test`)]);
    }
  }
  const exec = as('krt-a-executive-uid');
  const call = async (method, url, body, headers = exec) => {
    const res = await fetch(`${base}${url}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  /* The activity log is written as the answer closes, a moment after it arrives. */
  const logged = async (action) => {
    for (let i = 0; i < 40; i += 1) {
      const rows = await q('SELECT * FROM audit_logs WHERE business_id = ? AND action = ?', ['krt-a', action]);
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 25));
    }
    return [];
  };

  await t.test('only an executive may see or change any of it', async () => {
    assert.equal((await call('GET', '/records', null, {})).status, 401);
    for (const [m, u, b] of [['GET', '/records'], ['PUT', '/records/audit-years', { years: 10 }], ['POST', '/records/pauses', { from_date: '2026-06-01', reason: 'A complaint' }], ['POST', '/export/audit', { from: '2026-06-01', to: '2026-06-30' }]]) {
      assert.equal((await call(m, u, b, as('krt-a-manager-uid'))).status, 403, `${m} ${u}`);
    }
  });

  await t.test('it says every period in force', async () => {
    const { body } = await call('GET', '/records');
    assert.deepEqual(body, { visit_months: 24, log_months: 12, audit_years: 7, audit_year_choices: [3, 5, 7, 10, 15], court: { keep_days: 6, unconfirmed_days: 30 }, pauses: [] });
    assert.equal((await call('GET', '/records', null, as('krt-b-executive-uid'))).body.court, null);
  });

  await t.test('the years are one of the choices, change only this organisation, and the log says to what', async () => {
    assert.equal((await call('PUT', '/records/audit-years', { years: 1 })).status, 400);
    assert.equal((await call('PUT', '/records/audit-years', { years: 10 })).status, 200);
    assert.deepEqual((await q("SELECT id, audit_years FROM businesses WHERE id LIKE 'krt-%' ORDER BY id")).map((r) => r.audit_years), [10, 7]);
    assert.equal((await logged('audit_record_kept_10_years'))[0].actor_id, 'krt-a-executive');
  });

  await q("INSERT INTO queues (id, branch_id, service_id, queue_date) VALUES ('krt-q', 'krt-a-br', 'krt-a-sv', '2026-06-10')");
  await q("INSERT INTO users (id, full_name, email, email_hash) VALUES ('krt-user', ?, ?, ?)", [seal('Secret Customer'), seal('krt@example.test'), fingerprint('krt@example.test')]);
  await q(`INSERT INTO queue_tickets (id, queue_id, user_id, ticket_number, verification_code, guest_phone, visit_reason, position, status, joined_at, served_by_staff_id)
           VALUES ('krt-t1', 'krt-q', 'krt-user', 'KR-001', 'krt-code-1', ?, 'A private reason', 1, 'served', '2026-06-10 10:00:00', 'krt-a-manager')`, [seal('+18765550100')]);

  let id;
  await t.test('a pause names a location of theirs and real days, and shows what it covers', async () => {
    for (const bad of [{ from_date: '2026-06-31', reason: 'A complaint' }, { from_date: '2026-06-10', to_date: '2026-06-09', reason: 'A complaint' }, { from_date: '2026-06-10', reason: ' ' }]) {
      assert.equal((await call('POST', '/records/pauses', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call('POST', '/records/pauses', { branch_id: 'krt-b-br', from_date: '2026-06-10', reason: 'A complaint' })).status, 404);
    const made = await call('POST', '/records/pauses', { branch_id: 'krt-a-br', from_date: '2026-06-10', to_date: '2026-06-10', reason: 'Complaint 12 of June' });
    assert.equal(made.status, 201);
    id = made.body.id;
    await call('POST', '/records/pauses', { from_date: '2016-06-10', to_date: '2016-06-10', reason: 'The wrong year' });
    const { pauses } = (await call('GET', '/records')).body;
    const mine = pauses.find((p) => p.id === id);
    assert.deepEqual([mine.branch_name, mine.from_date, mine.to_date, mine.placed_by, mine.visits, mine.results, mine.lifted_at], ['Place krt-a', '2026-06-10', '2026-06-10', 'executive of krt-a', 1, 0, null]);
    assert.equal(pauses.find((p) => p.id !== id).visits, 0);
    assert.ok((await logged('pause_erasing')).some((a) => a.resource_id === id));
  });

  await t.test('another organisation cannot see it or lift it; its own executive lifts it once', async () => {
    const other = as('krt-b-executive-uid');
    assert.deepEqual((await call('GET', '/records', null, other)).body.pauses, []);
    assert.equal((await call('POST', `/records/pauses/${id}/lift`, {}, other)).status, 404);
    assert.equal((await call('POST', `/records/pauses/${id}/lift`, {})).status, 200);
    assert.equal((await call('POST', `/records/pauses/${id}/lift`, {})).status, 404);
    const lifted = (await call('GET', '/records')).body.pauses.find((p) => p.id === id);
    assert.equal(lifted.lifted_by, 'executive of krt-a');
    assert.equal((await logged('resume_erasing'))[0].resource_id, id);
  });

  await t.test('the auditor\'s copy has who on the staff and when, and no customer anywhere', async () => {
    await q(`INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, created_at) VALUES
      ('krt-l1', 'krt-a-manager', 'staff', 'krt-a', 'add_customer_flag', 'customer', 'krt-user', '10.1.2.3', '2026-06-10 11:00:00'),
      ('krt-l2', 'krt-user', 'user', 'krt-a', 'read_ticket', 'queue_ticket', 'krt-t1', '10.1.2.4', '2026-06-10 11:00:00'),
      ('krt-l3', 'krt-a-manager', 'staff', 'krt-a', 'update_staff', 'staff', 'krt-a-manager', '10.1.2.3', '2026-07-01 00:00:00')`);
    const res = await fetch(`${base}/export/audit`, { method: 'POST', headers: exec, body: JSON.stringify({ from: '2026-06-01', to: '2026-06-30' }) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /lyne-audit-krt-a-2026-06-01-to-2026-06-30\.zip/);
    const archive = path.join(dir, 'audit.zip');
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const file = (name) => execFileSync('unzip', ['-p', archive, name], { encoding: 'utf8' });
    const names = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(names, ['actions.csv', 'visits.csv', 'results.csv', 'README.txt']);
    assert.match(file('visits.csv'), /KR-001,Place krt-a,Service,2026-06-10,.*manager of krt-a/);
    assert.match(file('actions.csv'), /manager of krt-a,.*add_customer_flag,customer,\(a member of the public\)/);
    assert.match(file('README.txt'), /keeps this record for 10 years/);
    const all = names.map(file).join('\n');
    for (const secret of ['Secret Customer', 'krt-user', '8765550100', 'A private reason', '10.1.2.3', 'krt-code-1', 'krt-l2', 'krt-l3']) assert.ok(!all.includes(secret), secret);
    assert.equal((await logged('audit_record_download')).length, 1);
  });
});
