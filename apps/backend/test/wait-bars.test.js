/**
 * wait-bars.test.js — the half-hour bars on the assignment cards.
 * All times invented, as seconds since midnight.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { waitBars } = require('../src/utils/waitBars');

const at = (h, m = 0) => h * 3600 + m * 60;

test('a line nobody calls shows a wait that keeps rising, up to now', () => {
  const bars = waitBars([
    { line: 'c11', joined_s: at(9, 10), called_s: null, status: 'waiting' },
  ], at(10, 40)).get('c11');
  assert.deepEqual(bars.map((b) => b.at), ['9:00', '9:30', '10:00', '10:30']);
  assert.deepEqual(bars.map((b) => b.minutes), [20, 50, 80, 90]);
});

test('someone called counts with the wait they had when called, and not after', () => {
  const bars = waitBars([
    { line: 'c9', joined_s: at(9, 0), called_s: at(9, 40), status: 'served' },
  ], at(10, 15)).get('c9');
  assert.deepEqual(bars.map((b) => b.minutes), [30, 40, 0]);
});

test('someone who left before being called is not counted as waiting forever', () => {
  const bars = waitBars([
    { line: 'c20', joined_s: at(9, 0), called_s: null, status: 'left' },
    { line: 'c20', joined_s: at(9, 50), called_s: at(10, 5), status: 'served' },
  ], at(10, 10)).get('c20');
  assert.deepEqual(bars.map((b) => b.at), ['9:30', '10:00']);
  assert.deepEqual(bars.map((b) => b.minutes), [10, 15]);
});

test('each line gets its own bars, and the afternoon reads in twelve-hour time', () => {
  const out = waitBars([
    { line: 'a', joined_s: at(13, 5), called_s: at(13, 20), status: 'served' },
    { line: 'b', joined_s: at(13, 35), called_s: null, status: 'waiting' },
  ], at(13, 45));
  assert.deepEqual(out.get('a'), [{ at: '1:00', minutes: 15 }, { at: '1:30', minutes: 0 }]);
  assert.deepEqual(out.get('b'), [{ at: '1:30', minutes: 10 }]);
});

test('the counters feed gives every desk its line\'s bars', async () => {
  const stub = (rel, exports) => {
    const p = require.resolve(rel);
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
  };
  stub('../src/db/pool', {
    query: async (sql) => {
      if (/FROM counters c/.test(sql)) {
        return [[
          { counter_id: 'k1', counter_label: 'MV-1', service_id: 'mv', service_waiting: 1 },
          { counter_id: 'k2', counter_label: 'MV-2', service_id: 'mv', service_waiting: 1 },
          { counter_id: 'k3', counter_label: 'FC-1', service_id: 'fc', service_waiting: 0 },
        ]];
      }
      if (/TIME_TO_SEC\(CURTIME\(\)\)/.test(sql)) return [[{ now_s: at(9, 45) }]];
      if (/AS joined_s/.test(sql)) return [[{ line: 'mv', joined_s: at(9, 5), called_s: null, status: 'waiting' }]];
      return [[]];
    },
  });
  delete require.cache[require.resolve('../src/routes/analytics')];
  const analytics = require('../src/routes/analytics');
  const layer = analytics.stack.find((l) => l.route?.path === '/counters' && l.route.methods?.get);
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await layer.route.stack[layer.route.stack.length - 1].handle(
    { query: { business_id: 'biz' }, params: {}, dbStaff: { id: 'm1', role_name: 'manager', business_id: 'biz', branch_id: 'br' } }, res);
  assert.equal(out.code, 200);
  assert.deepEqual(out.body.map((r) => r.wait_bars.map((b) => b.minutes)), [[25, 40], [25, 40], []]);
});
