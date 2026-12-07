/**
 * court-floor.test.js — a traffic court's courtrooms all call from one line.
 * The floor shows each courtroom with what it is doing, and the line's waiting
 * is counted once, never once per courtroom.
 *
 * Every name and reference below is invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const db = { counters: [], calls: [], dealt: [] };
const poolPath = require.resolve('../src/db/pool');
require.cache[poolPath] = {
  id: poolPath, filename: poolPath, loaded: true,
  exports: {
    query: async (sql) => {
      if (/FROM counters c/.test(sql)) return [db.counters];
      if (/FROM hearing_outcomes o/.test(sql)) return [db.dealt];
      if (/FROM session_registrations r/.test(sql)) return [db.calls];
      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    },
  },
};
const { courtroomsOf } = require('../src/utils/courtFloor');

const line = (over = {}) => ({
  id: 'sit-1', sitting_id: 'sit-1', service_id: 'svc-traffic', counter_id: null, room: 'Traffic Court', line: 'Traffic Court',
  shared_line: false, clerk: null, listed: 150, arrived: 100, waiting: 45, in_court: 4, dealt_with: 51, not_arrived: 50,
  longest_wait_minutes: 120, avg_wait_to_call_minutes: 70, now_hearing: 'TT-0001', ...over,
});

test('a line called by several courtrooms becomes one room per courtroom', async () => {
  db.counters = [
    { id: 'ctr-1', label: 'Court No. 1', service_id: 'svc-traffic', clerk: 'Clerk One' },
    { id: 'ctr-2', label: 'Court No. 2', service_id: 'svc-traffic', clerk: null },
  ];
  db.calls = [
    { session_id: 'sit-1', counter_id: 'ctr-1', reference: 'TT-0007', status: 'in_service', called_at: '2026-12-04T10:30:00Z', joined_at: '2026-12-04T09:30:00Z' },
    { session_id: 'sit-1', counter_id: 'ctr-1', reference: 'TT-0003', status: 'served', called_at: '2026-12-04T10:00:00Z', joined_at: '2026-12-04T09:00:00Z' },
  ];
  db.dealt = [{ session_id: 'sit-1', counter_id: 'ctr-1', n: 3 }];
  const lines = [line()];
  const rooms = await courtroomsOf(lines, null);

  assert.deepEqual(rooms.map((r) => r.room), ['Court No. 1', 'Court No. 2']);
  assert.equal(lines[0].shared_line, true);
  const [one, two] = rooms;
  assert.equal(one.sitting_id, 'sit-1');
  assert.equal(one.line, 'Traffic Court');
  assert.equal(one.clerk, 'Clerk One');
  assert.equal(one.now_hearing, 'TT-0007');
  assert.equal(one.in_court, 1);
  assert.equal(one.dealt_with, 3);
  assert.equal(one.avg_wait_to_call_minutes, 60);
  assert.equal(two.now_hearing, null);
  assert.equal(two.dealt_with, 0);
  assert.equal(two.avg_wait_to_call_minutes, null);
  assert.notEqual(one.id, two.id);
  assert.equal(one.waiting, 45, 'each courtroom carries the line it calls from');
});

test('a sitting with one courtroom is its own room, unchanged', async () => {
  db.counters = [{ id: 'ctr-9', label: 'Desk', service_id: 'svc-9', clerk: 'Clerk Nine' }];
  const only = line({ id: 'sit-9', sitting_id: 'sit-9', service_id: 'svc-9', room: 'Court No. 9', line: 'Court No. 9' });
  const rooms = await courtroomsOf([only], null);
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].room, 'Court No. 9');
  assert.equal(rooms[0].shared_line, false);
});
