/**
 * A DATE reaches the API's JSON as the same "YYYY-MM-DD" in every time zone,
 * against a REAL MySQL server through the shared pool. No tables are touched.
 *
 *   npm run test:db
 *
 * Each zone runs in its own process, because a process reads TZ once. Before
 * the pool set dateStrings, Athens (UTC+2) turned 3 December into
 * "2026-12-02T22:00:00.000Z" and every summary chart read the day before.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) {
  throw new Error(`date-columns test refuses to run against ${host}: local databases only.`);
}

const POOL = path.join(__dirname, '..', '..', 'src', 'db', 'pool.js');
const PROBE = `
  const pool = require(${JSON.stringify(POOL)});
  (async () => {
    const [[q]] = await pool.query("SELECT DATE('2026-12-03') AS day, TIMESTAMP('2026-12-03 10:00:00') AS at");
    const [[e]] = await pool.execute('SELECT DATE(?) AS day', ['2026-12-03']);
    process.stdout.write(JSON.stringify({ query: q.day, execute: e.day, json: JSON.parse(JSON.stringify(q)).day, atIsDate: q.at instanceof Date }));
    await pool.end();
  })().catch((err) => { console.error(err.message); process.exit(1); });
`;

for (const zone of ['America/Jamaica', 'UTC', 'Europe/Athens', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  test(`a DATE is "2026-12-03" from ${zone}`, { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, () => {
    const out = JSON.parse(execFileSync(process.execPath, ['-e', PROBE], { env: { ...process.env, TZ: zone }, encoding: 'utf8' }));
    assert.equal(out.query, '2026-12-03');
    assert.equal(out.execute, '2026-12-03');
    assert.equal(out.json, '2026-12-03');
    assert.equal(out.atIsDate, true, 'a TIMESTAMP is an instant and stays a Date');
  });
}
