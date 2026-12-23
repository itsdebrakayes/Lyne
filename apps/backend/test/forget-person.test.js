/** lib/forgetPerson.js: one list of what makes a visit somebody's, and account deletion on a database a migration behind. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { PERSONAL, clearing, holding, forget } = require('../src/lib/forgetPerson');

const fakeDb = (absent, code = 'ER_BAD_FIELD_ERROR') => {
  const ran = [];
  return { ran, query: async (sql) => {
    if (absent.some((c) => sql.includes(`${c} =`))) throw Object.assign(new Error('refused'), { code });
    ran.push(sql);
  } };
};

test('what is cleared and what is looked for are the same columns', () => {
  for (const table of Object.keys(PERSONAL)) {
    for (const column of Object.keys(PERSONAL[table])) {
      assert.ok(clearing(table, 'x').includes(`x.${column} = `) && holding(table, 'x').includes(`x.${column} `), `${table}.${column}`);
    }
  }
  assert.throws(() => clearing('users'), /no list of personal columns/);
});

test('one statement when the database is up to date', async () => {
  const db = fakeDb([]);
  await forget(db, 'session_registrations', 'user_id = ?', ['u']);
  assert.equal(db.ran.length, 1);
});

test('a column whose migration has not run yet does not stop the rest being cleared', async () => {
  const db = fakeDb(['sms_stop_code']);
  await forget(db, 'session_registrations', 'user_id = ?', ['u']);
  assert.deepEqual(db.ran.map((s) => s.match(/SET (\w+)/)[1]), ['guest_name', 'guest_phone', 'guest_email', 'sms_consent_at']);
});

test('any other error stops the deletion', async () => {
  await assert.rejects(forget(fakeDb(['guest_name'], 'ER_LOCK_DEADLOCK'), 'queue_tickets', 'user_id = ?', ['u']), /refused/);
});
