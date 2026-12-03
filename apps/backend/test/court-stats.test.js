/**
 * court-stats.test.js — what the court's Statistics and Overview screens read.
 *
 * The wait heatmap needs each courtroom's waits day by day, as totals and
 * counts so a week or a month can be averaged honestly; the Overview needs the
 * Judiciary's published standard for date certainty from the one list of
 * hearing terms. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
const pool = {
  query: async (sql) => {
    if (/FROM hearing_outcomes o JOIN scheduled_sessions/.test(sql)) {
      return [[{ outcome: 'disposed', reason: null, n: 6 }, { outcome: 'adjourned', reason: 'defendant_absent', n: 2 }]];
    }
    if (/FROM session_cause_list cl JOIN scheduled_sessions/.test(sql)) return [[{ listed: 10, attended: 8, absent: 2 }]];
    if (/TIMESTAMPDIFF\(MINUTE, t\.joined_at, t\.called_at\)/.test(sql)) {
      return [[
        { room: 'Court No. 9', day: '2026-12-01', total_wait: 120, called: 4 },
        { room: 'Court No. 9', day: '2026-12-02', total_wait: 30, called: 1 },
        { room: 'Court No. 18', day: '2026-12-01', total_wait: 50, called: 5 },
      ]];
    }
    return [[]];
  },
};
stub('../src/db/pool', pool);
stub('../src/utils/liveUpdates', { scheduleQueueRefresh: () => {} });

const hearings = require('../src/routes/hearings');

function handler(path) {
  const layer = hearings.stack.find((l) => l.route?.path === path && l.route.methods?.get);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function get(path, query) {
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await handler(path)({ query, params: {}, dbStaff: { id: 'adm-1', role_name: 'manager', business_id: 'biz', branch_id: 'br' } }, res);
  return out;
}

test('statistics give each courtroom its waits day by day, and an average weighted by matters called', async () => {
  const r = await get('/stats', { business_id: 'biz', from: '2026-11-27', to: '2026-12-03' });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.wait_to_call.by_room_day[0], { room: 'Court No. 9', day: '2026-12-01', total_minutes: 120, called: 4 });
  assert.equal(r.body.wait_to_call.by_room_day.length, 3);
  assert.equal(r.body.wait_to_call.average_minutes, 20, '200 minutes over 10 matters called');
  assert.equal(r.body.hearing_date_certainty, 75, '6 went ahead of 8 due');
});

test('the hearing terms carry the Judiciary\'s published standard for date certainty', async () => {
  const r = await get('/terms', {});
  assert.equal(r.body.standards.hearing_date_certainty.minimum, 85);
  assert.equal(r.body.standards.hearing_date_certainty.target, 95);
});
