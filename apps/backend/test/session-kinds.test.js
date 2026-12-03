/**
 * session-kinds.test.js — the four kinds of session (migration 056) and the
 * promise each makes: when people may join, which times exist, and who gets in
 * at the door.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const poolPath = require.resolve('../src/db/pool');
require.cache[poolPath] = {
  id: poolPath,
  filename: poolPath,
  loaded: true,
  exports: { query: async () => [[]], getConnection: async () => ({}) },
};

const {
  rulesFor, slotTimes, setupProblem, capacityFor, extraHoursBranch,
} = require('../src/utils/sessionKinds');
const { branchClosedMessage, remoteJoinBlockedUntil } = require('../src/utils/joinWindow');
const { freeTimes, listRegistration, registrationWindow } = require('../src/routes/sessions').__internals;

// Mon–Fri, 8 to 4. 2026-12-05 is a Saturday.
const BRANCH = { name: 'Harbour Street', opening_time: '08:00:00', closing_time: '16:00:00', open_days: '1,2,3,4,5' };
const SATURDAY = { starts_at: '09:00:00', ends_at: '13:00:00' };
const sat = (h, m) => new Date(2026, 11, 5, h, m, 0, 0);

// ── Extra hours ──────────────────────────────────────────────

test('on a Saturday the branch alone reads as closed', () => {
  assert.match(branchClosedMessage(BRANCH, sat(10, 0)), /closed today/);
});

test('extra hours open the branch for those hours, and an early join holds a place as on any day', () => {
  const hours = extraHoursBranch(BRANCH, SATURDAY);
  assert.equal(branchClosedMessage(hours, sat(8, 30)), null, 'before the doors, a place for the day ahead');
  assert.equal(branchClosedMessage(hours, sat(12, 59)), null);
});

test('extra hours end when the session does, with the usual sentence', () => {
  assert.match(branchClosedMessage(extraHoursBranch(BRANCH, SATURDAY), sat(13, 0)), /closed at 1 PM today/);
});

test('the walk-ins-first minutes follow the extra hours, not the weekday opening', () => {
  const hours = extraHoursBranch(BRANCH, SATURDAY);
  assert.ok(remoteJoinBlockedUntil(hours, sat(9, 2)), 'people at the door go first at 9:00');
  assert.equal(remoteJoinBlockedUntil(hours, sat(9, 5)), null);
});

test('nobody says they are coming to extra hours', () => {
  const w = registrationWindow({ kind: 'extra_hours', status: 'open' });
  assert.equal(w.open, false);
  assert.match(w.reason, /Join the line/);
});

// ── Times for appointments people book ───────────────────────

test('times run from the start, one per appointment length, while one still fits', () => {
  const times = slotTimes('09:00:00', '13:00:00', 15);
  assert.equal(times.length, 16);
  assert.equal(times[0], '09:00');
  assert.equal(times[15], '12:45');
  assert.deepEqual(slotTimes('09:00', '09:50', 20), ['09:00', '09:20'], 'a part-length tail is not a time');
});

test('the cap for appointments is made from the times', () => {
  assert.equal(capacityFor({ kind: 'appointments', starts_at: '09:00', ends_at: '13:00', slot_minutes: 15, per_slot: 2 }), 32);
  assert.equal(capacityFor({ kind: 'places', capacity: 120 }), 120);
});

test('each time says how much room it has left', async () => {
  const db = { query: async () => [[{ t: '09:00', n: 2 }, { t: '09:15', n: 1 }]] };
  const times = await freeTimes(db, { id: 's', starts_at: '09:00:00', ends_at: '10:00:00', slot_minutes: 15, per_slot: 2 });
  assert.deepEqual(times.map((t) => [t.time, t.left]), [['09:00', 0], ['09:15', 1], ['09:30', 2], ['09:45', 2]]);
});

// ── Setting one up ───────────────────────────────────────────

test('each kind asks for what it needs, and only that', () => {
  const base = { session_date: '2026-12-05', starts_at: '09:00', ends_at: '13:00' };
  assert.match(setupProblem({ ...base, kind: 'extra_hours' }), /at least one service/);
  assert.equal(setupProblem({ ...base, kind: 'extra_hours', all_services: true }), null);
  assert.equal(setupProblem({ ...base, kind: 'extra_hours', service_ids: ['a', 'b'] }), null);
  assert.match(setupProblem({ ...base, kind: 'appointments', service_id: 'a' }), /how long each appointment/);
  assert.match(setupProblem({ ...base, kind: 'appointments', service_id: 'a', slot_minutes: 300, per_slot: 1 }), /No appointment fits/);
  assert.equal(setupProblem({ ...base, kind: 'own_appointments', service_id: 'a' }), null, 'the list is the cap');
  assert.match(setupProblem({ ...base, kind: 'places', service_id: 'a' }), /how many places/);
  assert.match(setupProblem({ ...base, ends_at: '08:00', kind: 'places', service_id: 'a', capacity: 5 }), /after the start/);
});

test('only places and booked times are capped; only extra hours covers several services', () => {
  assert.deepEqual(['places', 'own_appointments', 'appointments', 'extra_hours'].map((k) => rulesFor(k).capped), [true, false, true, false]);
  assert.deepEqual(['places', 'own_appointments', 'appointments', 'extra_hours'].map((k) => rulesFor(k).manyServices), [false, false, false, true]);
  assert.equal(rulesFor(undefined).capped, true, 'a session from before 056 is `places`');
});

// ── Appointments the organisation booked ─────────────────────

test('a reference on the list is enough at the door, and makes a verified registration with the list time', async () => {
  const inserted = [];
  const conn = {
    query: async (sql, params) => {
      if (/FROM session_cause_list/.test(sql)) return [[{ reference: 'PEN-20391', surname: 'Ivy Lawrence', appointment_time: '10:30:00' }]];
      if (/FROM session_registrations\s+WHERE session_id = \? AND UPPER\(REGEXP/.test(sql)) return [[]];
      if (/^INSERT INTO session_registrations/.test(sql.trim())) { inserted.push(params); return [{}]; }
      if (/WHERE id = \? FOR UPDATE/.test(sql)) return [[{ id: params[0], reference: 'PEN-20391', appointment_time: '10:30:00', verified: 1 }]];
      return [[]];
    },
  };
  const reg = await listRegistration(conn, { id: 's' }, 'pen 20391');
  assert.equal(reg.reference, 'PEN-20391');
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0][3], '10:30:00', 'the time comes from the list');
  assert.equal(inserted[0][5], 'Ivy Lawrence', 'and so does the name staff see on the board');
});

test('a reference that is not on the list gets nobody in', async () => {
  const conn = { query: async () => [[]] };
  assert.equal(await listRegistration(conn, { id: 's' }, 'PEN-99999'), null);
});
