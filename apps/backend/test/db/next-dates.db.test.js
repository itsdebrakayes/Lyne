/**
 * utils/nextDates.js against a REAL MySQL server: a matter is adjourned, its case
 * number is erased, and months later the court's list carries it again. The
 * person is on that list, told once, and reminded the day before.
 * Rows have ids starting "nxd-". All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`next dates test refuses to run against ${host}: local databases only.`);

test('from one court date to the next', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  const pushes = [];
  const pushPath = require.resolve('../../src/utils/pushSender');
  require.cache[pushPath] = { id: pushPath, filename: pushPath, loaded: true, exports: { sendPushToUser: async (user, p) => { pushes.push({ user, ...p }); } } };
  const pool = require('../../src/db/pool');
  const { seal, open, fingerprint } = require('../../src/lib/fieldCrypto');
  const { matterMatch, runNextDates } = require('../../src/utils/nextDates');
  const { runCourtReminders } = require('../../src/utils/courtReminders');
  const q = async (sql, params) => (await pool.query(sql, params))[0];

  const cleanup = async () => {
    await q("DELETE FROM notifications WHERE user_id LIKE 'nxd-%'");
    await q("DELETE FROM hearing_outcomes WHERE business_id = 'nxd-court'");
    await q("DELETE FROM scheduled_sessions WHERE business_id = 'nxd-court'");
    await q("DELETE FROM users WHERE id LIKE 'nxd-%'");
    await q("DELETE FROM branches WHERE business_id = 'nxd-court'");
    await q("DELETE FROM businesses WHERE id = 'nxd-court'");
  };
  t.after(async () => { await cleanup(); await pool.end(); });
  await cleanup();
  await q("INSERT INTO businesses (id, name, slug, sector, subscription_tier_id) VALUES ('nxd-court', 'Test Judiciary', 'nxd-court', 'judiciary', (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))");
  for (const b of ['nxd-king', 'nxd-camp']) await q('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [b, 'nxd-court', b]);
  await q("INSERT INTO users (id, full_name, email, email_hash) VALUES ('nxd-user', ?, ?, ?)", [seal('Test Person'), seal('nxd@example.test'), fingerprint('nxd@example.test')]);

  const sitting = (id, branch, date, status) => q(
    `INSERT INTO scheduled_sessions (id, business_id, branch_id, name, session_date, starts_at, capacity, status) VALUES (?, 'nxd-court', ?, 'Court No. 3', ${date}, '09:30', 50, ?)`, [id, branch, status]);
  const list = (session, ref, time = null) => q(
    'INSERT INTO session_cause_list (id, session_id, reference, reference_key, appointment_time) VALUES (UUID(), ?, ?, ?, ?)', [session, ref, ref.replace(/[^A-Z0-9]/g, ''), time]);
  const outcome = async (id, ref, person) => {
    await q("INSERT INTO session_registrations (id, session_id, user_id, guest_name, guest_phone, sms_consent_at, reference, registration_code, status) VALUES (?, 'nxd-then', ?, ?, ?, ?, NULL, ?, 'checked_in')",
      [`${id}-r`, person.user || null, seal(person.name || null), seal(person.phone || null), person.phone ? new Date() : null, id.slice(-8)]);
    /* As it is a week after the hearing: the case number is gone, the fingerprint is not. */
    await q("INSERT INTO hearing_outcomes (id, business_id, registration_id, session_id, outcome, next_date, next_match, erased_at) VALUES (?, 'nxd-court', ?, 'nxd-then', 'adjourned', CURDATE() + INTERVAL 1 DAY, ?, NOW())",
      [id, `${id}-r`, matterMatch('nxd-king', ref.replace(/[^A-Z0-9]/g, ''))]);
  };
  await sitting('nxd-then', 'nxd-king', 'CURDATE() - INTERVAL 60 DAY', 'completed');
  await outcome('nxd-o1', 'SU2025CV00111', { user: 'nxd-user' });
  await outcome('nxd-o2', 'SU2025CV00222', { name: 'Guest Person', phone: '+18765550100' });

  const on = (session) => q('SELECT * FROM session_registrations WHERE session_id = ? ORDER BY reference', [session]);
  await sitting('nxd-next', 'nxd-king', 'CURDATE() + INTERVAL 1 DAY', 'draft');
  await sitting('nxd-other', 'nxd-camp', 'CURDATE() + INTERVAL 1 DAY', 'open');
  await list('nxd-next', 'SU2025CV00111', '11:30');
  await list('nxd-next', 'SU2025CV00222');
  await list('nxd-other', 'SU2025CV00111');

  await t.test('a draft list tells nobody, and another court with the same number is another matter', async () => {
    assert.equal((await runNextDates()).carried, 0);
    assert.equal((await on('nxd-other')).length, 0);
  });

  await t.test('once the list is published both people are on it, and the one with the app is told', async () => {
    await q("UPDATE scheduled_sessions SET status = 'open' WHERE id = 'nxd-next'");
    assert.equal((await runNextDates()).carried, 2);
    const [member, guest] = await on('nxd-next');
    assert.deepEqual([member.user_id, member.reference, member.status, String(member.appointment_time).slice(0, 5)], ['nxd-user', 'SU2025CV00111', 'registered', '11:30']);
    assert.deepEqual([open(guest.guest_name), open(guest.guest_phone), Boolean(guest.sms_consent_at)], ['Guest Person', '+18765550100', true]);
    const [note] = await q("SELECT message FROM notifications WHERE user_id = 'nxd-user'");
    assert.match(note.message, /SU2025CV00111\) is on the court's list for .* at 11:30 a\.m\., Court No\. 3, nxd-king/);
    assert.equal(pushes.length, 1);
    assert.doesNotMatch(JSON.stringify(pushes), /SU2025|Court No/);
    const [o] = await q("SELECT next_match, next_session_id, next_registration_id FROM hearing_outcomes WHERE id = 'nxd-o1'");
    assert.deepEqual([o.next_match, o.next_session_id, o.next_registration_id], [null, 'nxd-next', member.id]);
  });

  await t.test('it happens once', async () => {
    assert.equal((await runNextDates()).carried, 0);
    assert.equal((await on('nxd-next')).length, 2);
    assert.equal(pushes.length, 1);
  });

  await t.test('and the afternoon before, they are reminded with the time and the courtroom', async () => {
    const evening = new Date(); evening.setHours(17, 0, 0, 0);
    await runCourtReminders(evening);
    const notes = await q("SELECT message FROM notifications WHERE user_id = 'nxd-user' AND notification_type = 'court_reminder'");
    assert.equal(notes.length, 1);
    assert.match(notes[0].message, /listed for 11:30 a\.m\., Court No\. 3/);
  });
});
