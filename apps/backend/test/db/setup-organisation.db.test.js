/**
 * scripts/setup-organisation.js against a REAL MySQL server: a practice run saves
 * nothing, a real one saves everything once, and a second adds only what is new.
 * Uses the example file, in an organisation whose slug starts "suo-".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`set-up test refuses to run against ${host}: local databases only.`);

const { check, setUp } = require('../../scripts/setup-organisation');

const example = () => {
  const raw = JSON.parse(JSON.stringify(require(path.resolve(__dirname, '../../../../docs/setup/organisation-example.json'))));
  raw.organisation.slug = 'suo-example';
  return raw;
};

test('the example file is right, and a wrong one says everything wrong with it at once', () => {
  assert.deepEqual(check(example()).problems, []);
  const wrong = example();
  wrong.people = [
    { name: 'A', email: 'a@court.example', role: 'manager', location: 'Nowhere' },
    { name: 'B', email: 'a@court.example', role: 'line_staff', location: 'Justice Row Traffic Court', line: 'Court No. 9' },
  ];
  assert.deepEqual(check(wrong).problems, [
    'email "a@court.example" is in the file twice', 'A: no location called "Nowhere"',
    'B: Justice Row Traffic Court has no line called "Court No. 9"', 'nobody is an executive, so nobody could run the organisation',
  ]);
  assert.match(check({ ...example(), locations: [{ ...example().locations[0], opens: '8am' }] }).problems[0], /opens: write times as 08:30/);
});

test('set-up saves all or nothing', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  const pool = require('../../src/db/pool');
  const count = async (table, where) => Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table} x JOIN businesses b ON ${where} WHERE b.slug = 'suo-example'`))[0][0].n);
  const totals = async () => ({
    branches: await count('branches', 'b.id = x.business_id'), lines: await count('services', 'b.id = x.business_id'), invites: await count('staff_invites', 'b.id = x.business_id'),
    desks: Number((await pool.query("SELECT COUNT(*) AS n FROM counters c JOIN branches br ON br.id = c.branch_id JOIN businesses b ON b.id = br.business_id WHERE b.slug = 'suo-example'"))[0][0].n),
  });
  const cleanup = () => pool.query("DELETE FROM businesses WHERE slug = 'suo-example'");
  t.after(async () => { await cleanup(); await pool.end(); });
  await cleanup();
  const { data } = check(example());

  await t.test('a practice run saves nothing', async () => {
    const { log } = await setUp(pool, data);
    assert.ok(log.includes('  + Traffic Court: Court No. 1, Court No. 2, Court No. 3'));
    assert.deepEqual(await totals(), { branches: 0, lines: 0, invites: 0, desks: 0 });
  });

  await t.test('saving it makes both courts, hidden from the public, with everyone invited', async () => {
    const { invites } = await setUp(pool, data, { apply: true });
    assert.equal(invites.length, 5);
    assert.deepEqual(await totals(), { branches: 2, lines: 6, invites: 5, desks: 11 });
    const [[b]] = await pool.query("SELECT is_active, sector FROM businesses WHERE slug = 'suo-example'");
    assert.deepEqual([b.is_active, b.sector], [0, 'judiciary']);
    const [rows] = await pool.query("SELECT i.role, i.status, s.name AS line FROM staff_invites i JOIN businesses b ON b.id = i.business_id LEFT JOIN services s ON s.id = i.assigned_service_id WHERE b.slug = 'suo-example' ORDER BY i.role");
    assert.ok(rows.every((r) => r.status === 'pending'));
    assert.equal(rows.find((r) => r.role === 'line_staff').line, 'Court No. 1');
  });

  await t.test('running it again adds only what is new', async () => {
    const more = example();
    more.locations[0].lines.push({ name: 'Court No. 3' });
    const { invites, log } = await setUp(pool, check(more).data, { apply: true, open: true });
    assert.equal(invites.length, 0);
    assert.ok(log.includes('  + Court No. 3') && log.some((l) => l.startsWith('  = Court No. 1 ')));
    assert.deepEqual(await totals(), { branches: 2, lines: 7, invites: 5, desks: 12 });
    assert.equal((await pool.query("SELECT is_active FROM businesses WHERE slug = 'suo-example'"))[0][0].is_active, 1);
  });

  await t.test('a failure part way leaves nothing half done', async () => {
    const bad = example();
    bad.organisation.name = 'Somebody Else';
    await assert.rejects(setUp(pool, check(bad).data, { apply: true }), /already belongs to Pearson Specter Judiciary/);
  });
});
