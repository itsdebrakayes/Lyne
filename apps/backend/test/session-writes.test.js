/**
 * A signed-in session's row is written once a minute, not on every request
 * (middleware/sessionLimiter.js, SESSION_WRITE_MS).
 *
 * The write on every request was the database's largest cost on a court
 * morning: 64% of its time at 400 phones each polling every few seconds
 * (tools/loadtest, 21 Dec 2026). Revocation is still checked every time.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

function stubModule(request, exports) {
  const resolved = Module._resolveFilename(request, module);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
}

const queries = [];
let revoked = false;
stubModule('../src/db/pool', {
  query: async (sql) => {
    queries.push(sql.trim().split(/\s+/)[0].toUpperCase() + (/token_revocations/.test(sql) ? ' revocation' : /user_sessions/.test(sql) ? ' session' : ''));
    if (/token_revocations/.test(sql)) return [revoked ? [{ id: 'r' }] : []];
    if (/^\s*SELECT id FROM user_sessions/.test(sql)) return [[{ id: 'a' }]];
    return [{ affectedRows: 1 }];
  },
});
const { sessionLimiter } = require('../src/middleware/sessionLimiter');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sessionId) => `${b64({ alg: 'none' })}.${b64({ sub: 'u1', session_id: sessionId, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

function run(token) {
  return new Promise((resolve) => {
    const req = { supabaseUser: { id: 'u1' }, dbUser: { id: 'user-1' }, headers: { authorization: `Bearer ${token}` }, ip: '203.0.113.10' };
    const res = { status: (code) => ({ json: () => resolve(code) }) };
    sessionLimiter(req, res, () => resolve('next'));
  });
}

test('a session is written once a minute and checked for revocation every time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 21, 14, 0, 0) });
  const token = tokenFor('session-a');

  queries.length = 0;
  assert.equal(await run(token), 'next');
  assert.deepEqual(queries, ['SELECT revocation', 'INSERT session', 'SELECT session'], 'the first request records the session');

  queries.length = 0;
  for (let i = 0; i < 12; i += 1) assert.equal(await run(token), 'next');
  assert.deepEqual(queries, Array(12).fill('SELECT revocation'), 'the next minute of polling only checks revocation');

  t.mock.timers.tick(61_000);
  queries.length = 0;
  await run(token);
  assert.deepEqual(queries, ['SELECT revocation', 'INSERT session', 'SELECT session'], 'a minute on, it is written again');

  queries.length = 0;
  await run(tokenFor('session-b'));
  assert.ok(queries.includes('INSERT session'), 'a new session is recorded at once, so the cap sees it');

  revoked = true;
  assert.equal(await run(token), 401, 'a revoked session is refused within the minute');
});
