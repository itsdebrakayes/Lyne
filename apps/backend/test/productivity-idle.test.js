/**
 * productivity-idle.test.js — who the live board calls idle.
 *
 * "Idle with people waiting" is for a staffed desk that has called nobody for
 * a long stretch while a line builds. A clerk whose matter has been in court
 * for three hours, or a teller in a long transaction, is working: the flag must
 * never fire for someone with a person called or being served. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
const minsAgo = (m) => new Date(Date.now() - m * 60000);
const pool = {
  query: async (sql) => {
    if (/FROM staff_assignments sa/.test(sql) && /AS serving_now/.test(sql)) {
      return [[
        { staff_id: 's1', staff_name: 'Ada Clerk', counter_label: 'Court No. 9', service_name: 'Court No. 9',
          shift_start: null, last_activity: minsAgo(200), serving_now: 1, waiting: 6 },
        { staff_id: 's2', staff_name: 'Ben Clerk', counter_label: 'Court No. 11', service_name: 'Court No. 11',
          shift_start: null, last_activity: minsAgo(60), serving_now: 0, waiting: 5 },
      ]];
    }
    return [[]];
  },
};
stub('../src/db/pool', pool);

const analytics = require('../src/routes/analytics');

function handler(path) {
  const layer = analytics.stack.find((l) => l.route?.path === path && l.route.methods?.get);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

test('someone with a person in front of them is never idle, however long the visit has run', async () => {
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await handler('/productivity')({ query: { business_id: 'biz' }, params: {}, dbStaff: { id: 'm1', role_name: 'manager', business_id: 'biz', branch_id: 'br' } }, res);
  assert.equal(out.code, 200);
  assert.deepEqual(out.body.idle.map((r) => r.staff_name), ['Ben Clerk']);
});
