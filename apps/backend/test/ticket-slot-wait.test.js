/**
 * A new ticket's first wait is the projection every live screen shows: the
 * people waiting ahead, at today's pace, across the open counters. Never the
 * day's ticket number, and never a figure no other screen displays. On
 * 4 Dec 2026 a court check-in got T-103 with 45 ahead and read "4 h 28 min"
 * while the welcome screen said about 22 minutes for the same line.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { issueTicketSlot } = require('../src/utils/ticketSlot');
const { projectedWaitMinutes } = require('../src/utils/etaMath');

function fakeConn({ nextPosition, counters, minutes }) {
  const seen = [];
  return {
    seen,
    async query(sql, params) {
      seen.push({ sql, params });
      if (/FOR UPDATE/.test(sql)) return [[{ id: 'q1' }]];
      if (/MAX\(position\)/.test(sql)) return [[{ next_pos: nextPosition }]];
      if (/AS minutes/.test(sql)) return [[{ counters, minutes }]];
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

test('the first estimate uses the people waiting ahead and today\'s pace, not the ticket number', async () => {
  const conn = fakeConn({ nextPosition: 103, counters: 6, minutes: 3 });
  const slot = await issueTicketSlot(conn, {
    queueId: 'q1', branchId: 'b1', serviceId: 'svc-1', prefix: 'T', avgTimeMinutes: 8, waitingAhead: 45,
  });
  assert.equal(slot.ticketNumber, 'T-103');
  assert.equal(slot.estimatedWait, projectedWaitMinutes({ ahead: 45, perServiceMinutes: 3, counters: 6 }));
  assert.equal(slot.estimatedWait, 23);
});

test('a service with nothing served yet today falls back to its own typical minutes in SQL', async () => {
  const conn = fakeConn({ nextPosition: 1, counters: 1, minutes: 10 });
  const slot = await issueTicketSlot(conn, {
    queueId: 'q1', branchId: 'b1', serviceId: 'svc-1', prefix: 'R', avgTimeMinutes: 10, waitingAhead: 0,
  });
  assert.equal(slot.estimatedWait, 0, 'first in line waits for nobody');
  const paceQuery = conn.seen.find((q) => /AS minutes/.test(q.sql));
  assert.match(paceQuery.sql, /base_avg_time_minutes/);
  assert.deepEqual(paceQuery.params, ['b1', 'svc-1', 'b1', 'svc-1']);
});
