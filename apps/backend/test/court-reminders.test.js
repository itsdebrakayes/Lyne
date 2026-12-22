/**
 * court-reminders.test.js — the afternoon before a court date. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const db = { rows: [], writes: [] };
const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub('../src/db/pool', {
  query: async (sql, params) => {
    if (/FROM session_registrations r/.test(sql)) return [db.rows];
    if (/^\s*(UPDATE|INSERT)/i.test(sql)) { db.writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  },
});
const pushes = [];
stub('../src/utils/pushSender', { sendPushToUser: async (u, p) => { pushes.push({ u, p }); } });

const { runCourtReminders, reminderNote } = require('../src/utils/courtReminders');
const { reminderMessage } = require('../src/utils/smsAlerts');
const { fitsOneSegment } = require('../src/utils/smsSender');

const member = { id: 'reg-1', user_id: 'u1', reference: 'TT-2026-0042', date: '2026-12-07', opens: '08:30', court: 'Justice Row Traffic Court' };

test('nothing goes out before four in the afternoon', async () => {
  db.rows = [member]; db.writes = [];
  assert.deepEqual(await runCourtReminders(new Date(2026, 11, 6, 15, 59)), { reminded: 0 });
  assert.equal(db.writes.length, 0);
});

test('an account on tomorrow\'s list is reminded once, in the app, with a push that names nothing', async () => {
  db.rows = [member]; db.writes = []; pushes.length = 0;
  const r = await runCourtReminders(new Date(2026, 11, 6, 16, 5));
  assert.equal(r.reminded, 1);
  assert.match(db.writes[0].sql, /SET reminded_at = NOW\(\) WHERE id = \? AND reminded_at IS NULL/);
  const note = db.writes.find((w) => /INSERT INTO notifications/.test(w.sql));
  assert.match(note.params[2], /tomorrow, Monday,? 7 December 2026, at Justice Row Traffic Court/);
  assert.match(note.params[2], /opens at 8:30 a\.m\. There is/);
  assert.match(note.params[2], /no set time/);
  assert.doesNotMatch(`${pushes[0].p.title} ${pushes[0].p.body}`, /TT-|Justice Row/);
});

test('a matter with a listed time is told that time and its courtroom, in the app and by text', () => {
  const note = reminderNote({ ...member, time: '11:30', room: 'Court No. 9' });
  assert.match(note, /listed for 11:30 a\.m\., Court No\. 9\. Come early/);
  assert.doesNotMatch(note, /no set time|opens at/);
  const text = reminderMessage({ day: 'Mon 7 Dec', branch: 'A'.repeat(200), opens: '8:30 a.m.', time: '11:30 a.m.', stop: 'AB23CD45' });
  assert.equal(fitsOneSegment(text), true, text);
  assert.match(text, /listed for 11:30 a\.m\. Check in/);
});

test('the reminder text fits one segment, names Lyne, says how to stop and carries no case number', () => {
  for (const branch of ['Justice Row Traffic Court', 'A'.repeat(200)]) {
    const text = reminderMessage({ day: 'Mon 7 Dec', branch, opens: '8:30 a.m.', stop: 'AB23CD45' });
    assert.equal(fitsOneSegment(text), true, text);
    assert.match(text, /^Lyne: /);
    assert.match(text, /Stop texts/);
    assert.doesNotMatch(text, /\.\./, 'a time ending in "a.m." closes the sentence once');
  }
  assert.doesNotMatch(reminderNote({ ...member, reference: null }), /case number/);
});
