/**
 * court-desk.test.js — the courtroom clerk's in-court step.
 *
 * A counter checks the customer's code before starting service; a courtroom
 * identifies the parties when the matter is called, so the court step takes
 * no code. It must apply to court lists only and only to a called matter.
 * All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
const pool = { query: async () => [[{ id: 't1', status: 'in_service', verification_code: 'ABC123' }]], getConnection: null };
stub('../src/db/pool', pool);
stub('../src/utils/liveUpdates', { scheduleQueueRefresh: () => {} });

const hearings = require('../src/routes/hearings');

function handler(path) {
  const layer = hearings.stack.find((l) => l.route?.path === path && l.route.methods?.post);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function connWith({ ticket, sector }) {
  const writes = [];
  const conn = {
    writes,
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql, params) => {
      if (/FROM queue_tickets t JOIN queues/.test(sql)) return [ticket ? [ticket] : []];
      if (/FROM session_registrations r/.test(sql)) return [sector ? [{ sector }] : []];
      if (/^\s*(UPDATE|INSERT)/i.test(sql)) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
      return [[]];
    },
  };
  pool.getConnection = async () => conn;
  return conn;
}

async function post(path, id) {
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await handler(path)({ params: { id }, dbStaff: { id: 'clerk-1', role_name: 'line_staff' } }, res);
  return out;
}

const called = () => ({ id: 't1', queue_id: 'q1', status: 'called', branch_id: 'br', service_id: 'svc', business_id: 'b', called_at: new Date() });

test('a called matter on a court list goes in court without a code', async () => {
  const conn = connWith({ ticket: called(), sector: 'judiciary' });
  const r = await post('/tickets/:id/in-court', 't1');
  assert.equal(r.code, 200);
  const update = conn.writes.find((w) => /UPDATE queue_tickets SET status/.test(w.sql));
  assert.equal(update.params[0], 'in_service');
  assert.match(update.sql, /started_serving_at/);
  assert.equal(r.body.ticket.verification_code, undefined, 'the code never goes back to staff');
});

test('a counter ticket cannot skip its code through the court step', async () => {
  const conn = connWith({ ticket: called(), sector: 'government_revenue' });
  const r = await post('/tickets/:id/in-court', 't1');
  assert.equal(r.code, 409);
  assert.equal(conn.writes.length, 0);
});

test('a matter has to be called before it goes in court', async () => {
  const conn = connWith({ ticket: { ...called(), status: 'waiting' }, sector: 'judiciary' });
  const r = await post('/tickets/:id/in-court', 't1');
  assert.equal(r.code, 409);
  assert.equal(r.body.error, 'Call the matter first.');
  assert.equal(conn.writes.length, 0);
});
