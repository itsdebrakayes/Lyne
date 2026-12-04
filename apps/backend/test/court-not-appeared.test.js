/**
 * court-not-appeared.test.js — a matter called with nobody there.
 *
 * The person never checked in, so there is no ticket; the adjournment and the
 * warrant are still recorded against the matter on today's list. A matter
 * someone did check in for is recorded at the desk instead. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
const pool = { query: async () => [[]], getConnection: null };
stub('../src/db/pool', pool);
stub('../src/utils/liveUpdates', { scheduleQueueRefresh: () => {} });
stub('../src/utils/watchAlerts', { matterDealtWith: () => {} });

const hearings = require('../src/routes/hearings');

function handler(path) {
  const layer = hearings.stack.find((l) => l.route?.path === path && l.route.methods?.post);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

const today = '2026-12-04';
function connWith({ sitting = {}, listed = { reference: 'TT-2026-0042' }, registration = null, done = null } = {}) {
  const writes = [];
  const conn = {
    writes,
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql, params) => {
      if (/FROM scheduled_sessions/.test(sql)) {
        return [[{ id: 'sit-1', business_id: 'biz', branch_id: 'br', name: 'Traffic Court', session_date: today, today, next_is_future: 1, ...sitting }]];
      }
      if (/FROM session_cause_list/.test(sql)) return [listed ? [listed] : []];
      if (/FROM session_registrations/.test(sql)) return [registration ? [registration] : []];
      if (/FROM hearing_outcomes/.test(sql)) return [done ? [done] : []];
      if (/^\s*INSERT/i.test(sql)) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
  pool.getConnection = async () => conn;
  return conn;
}

async function post(body) {
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await handler('/sittings/:id/not-appeared')({
    params: { id: 'sit-1' }, body,
    dbStaff: { id: 'clerk-1', role_name: 'line_staff', business_id: 'biz', branch_id: 'br' },
  }, res);
  return out;
}

const warrant = { reference_key: 'TT20260042', reason: 'dna_warrant', next_date: '2026-12-18' };

test('a listed matter nobody checked in for is adjourned with the warrant, and no ticket', async () => {
  const conn = connWith();
  const r = await post(warrant);
  assert.equal(r.code, 201);
  assert.equal(r.body.reason_label, 'Not appearing, warrant issued');
  const insert = conn.writes.find((w) => /INSERT INTO hearing_outcomes/.test(w.sql));
  assert.match(insert.sql, /VALUES \(\?, \?, NULL,/, 'no ticket');
  assert.match(insert.sql, /'adjourned'/);
  assert.equal(insert.params.includes('dna_warrant'), true);
  assert.equal(insert.params.includes('2026-12-18'), true);
});

test('a matter someone checked in for is recorded at the desk, not here', async () => {
  const conn = connWith({ registration: { id: 'reg-1', status: 'checked_in', queue_ticket_id: 't-1' } });
  const r = await post(warrant);
  assert.equal(r.code, 409);
  assert.equal(conn.writes.length, 0);
});

test('only a reason that means the person never came is accepted', async () => {
  connWith();
  const r = await post({ ...warrant, reason: 'officer_absent' });
  assert.equal(r.code, 400);
});

test('a matter already dealt with today is not recorded twice', async () => {
  const conn = connWith({ done: { id: 'o-1' } });
  const r = await post(warrant);
  assert.equal(r.code, 409);
  assert.equal(conn.writes.length, 0);
});

test('a matter not on the list, or a list from another day, is refused', async () => {
  let conn = connWith({ listed: null });
  assert.equal((await post(warrant)).code, 404);
  conn = connWith({ sitting: { session_date: '2026-12-03' } });
  assert.equal((await post(warrant)).code, 409);
  assert.equal(conn.writes.length, 0);
});
