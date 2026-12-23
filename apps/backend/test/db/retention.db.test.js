/**
 * jobs/retention.js against a REAL MySQL server: every statement of the sweep,
 * run on one connection inside a transaction that is rolled back, so nothing in
 * this database is erased. All data invented; ids start "ret-".
 * It holds its rows until the end, so the files here run one at a time
 * (--test-concurrency=1 in package.json).
 *
 * It also reads the database's own list of columns: a new column on a visit, or
 * a new table that names a customer or a member of staff, fails here until
 * somebody has decided how long it is kept. So does a new step that a pause
 * (lib/recordKeeping.js) would not stop.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`retention test refuses to run against ${host}: local databases only.`);

/* Columns of a visit that say nothing about who it was. */
const ABOUT_THE_VISIT = {
  queue_tickets: `id queue_id readiness_shown_at readiness_outcome channel helper_request_id intake_form_id ticket_number position status
    estimated_wait_minutes joined_at called_at call_timeout_seconds call_expires_at started_serving_at completed_at served_by_staff_id
    served_at_counter_id closed_reason appointment_at transferred_from_ticket_id transferred_to_ticket_id journey_started_at forget_asked_at`,
  session_registrations: `id session_id reference_key appointment_time verified registered_at checked_in_at queue_ticket_id
    adjourned_from_ticket_id status rescheduled_from_id reminded_at forget_asked_at`,
  ticket_ratings: 'id ticket_id business_id branch_id service_id rating wait_ok created_at forget_asked_at',
};
/* The sweep clears these itself, beside the shared list. */
const CLEARED_BY_THE_SWEEP = ['user_id', 'verification_code', 'registration_code', 'reference'];
/* Kept until the person deletes the account or takes the thing away: part of the account, not of a visit. */
/* A scrambled number that asked for no texts. Forgetting it would text them again. */
const KEPT_ON_PURPOSE = ['sms_opt_outs'];
const PART_OF_THE_ACCOUNT = ['saved_businesses', 'device_push_tokens', 'live_activity_tokens', 'iap_subscriptions', 'payment_intents', 'payment_methods'];

/* Who set up something still in use, or a sign-in. It goes with the thing, or is emptied with the staff account. */
const STAFF_ON_SOMETHING_IN_USE = `branch_settings.updated_by branch_targets.set_by_staff_id business_targets.set_by_staff_id court_record_settings.updated_by
  list_feed_keys.created_by list_feed_keys.revoked_by lobby_displays.created_by_staff_id platform_settings.updated_by staff.invited_by_staff_id
  staff_alert_prefs.staff_id staff_services.staff_id staff_services.certified_by stations.claimed_by_staff_id stations.revoked_by_staff_id
  watch_lists.created_by watch_lists.watcher_id watch_list_matters.added_by user_sessions.staff_id token_revocations.revoked_by
  holiday_openings.created_by pipeline_runs.requested_by_staff_id`.split(/\s+/);
/* Steps a pause does not stop, each because it erases nothing an investigation could ask for. */
const NOT_PAUSED = {
  'hearing_outcomes (waiting for a next list that never came)': 'a fingerprint; the case number itself is held by the step above it',
  'watch_list_matters (case numbers no longer held elsewhere)': 'only goes once the outcomes and the list, which are paused, have gone',
  'email_log (old)': 'a scrambled address and no visit',
  'staff_invites (old)': 'an invitation nobody used',
  'erasure_pauses (lifted, past the audit years)': 'the pause itself, long over',
  'token_revocations (expired)': 'a sign-in that ended',
  'user_sessions (expired)': 'a sign-in that ended',
};

test('what the retention sweep forgets', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  const pool = require('../../src/db/pool');
  const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
  const { PERSONAL, forget } = require('../../src/lib/forgetPerson');
  const { pausedVisits, keepWithoutAccount } = require('../../src/lib/recordKeeping');
  const { __internals: { buildSteps } } = require('../../src/jobs/retention');
  const { __internals: { waitingRecords, waitingState } } = require('../../src/routes/courtRecord');
  const db = await pool.getConnection();
  const q = async (sql, params) => (await db.query(sql, params))[0];
  t.after(async () => { await db.rollback(); db.release(); await pool.end(); });

  await t.test('every column of a visit is either cleared or known to say nothing about the person', async () => {
    for (const [table, kept] of Object.entries(ABOUT_THE_VISIT)) {
      const columns = (await q('SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?', [table])).map((r) => r.c);
      const known = new Set([...kept.split(/\s+/), ...Object.keys(PERSONAL[table]), ...CLEARED_BY_THE_SWEEP]);
      assert.deepEqual(columns.filter((c) => !known.has(c)), [],
        `${table} has a new column. If it holds anything a person said or that says who they are, add it to lib/forgetPerson.js; if not, to ABOUT_THE_VISIT here.`);
    }
  });

  await t.test('every table that names a person is swept, or belongs to the account', async () => {
    const swept = buildSteps().map((s) => s.run).join('\n');
    const tables = (await q("SELECT DISTINCT table_name AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name IN ('user_id', 'guest_name', 'phone_hash', 'address_hash', 'party_surname')")).map((r) => r.t);
    assert.deepEqual(tables.filter((name) => !new RegExp(`\\b${name}\\b`).test(swept) && ![...PART_OF_THE_ACCOUNT, ...KEPT_ON_PURPOSE].includes(name)), [],
      'This table names a person and nothing ever erases it. Add a step to jobs/retention.js.');
  });

  await t.test('every column that names a member of staff has an end, or belongs to something in use', async () => {
    const steps = buildSteps();
    const columns = await q(`SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
        JOIN information_schema.tables b ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
       WHERE c.table_schema = DATABASE() AND c.extra NOT LIKE '%GENERATED' AND c.column_type <> 'timestamp'
         AND (c.column_name LIKE '%staff\\_id' OR c.column_name LIKE '%\\_by' OR c.column_name IN ('actor_id', 'watcher_id', 'supervisor_id'))`);
    assert.ok(columns.length > 30);
    const ends = ({ t, c }) => steps.some(({ run }) => new RegExp(`^\\s*DELETE (\\w+ )?FROM ${t}\\b`).test(run) || new RegExp(`^\\s*UPDATE ${t}\\b[^]*\\b${c} = NULL`).test(run));
    assert.deepEqual(columns.filter((x) => !ends(x) && !STAFF_ON_SOMETHING_IN_USE.includes(`${x.t}.${x.c}`)).map((x) => `${x.t}.${x.c}`), [],
      'This names a member of staff for ever. If it is a record of their work, add it to STAFF_WORK in jobs/retention.js; if it is who set up something still in use, to the list here.');
  });

  await t.test('every step that erases an organisation\'s records can be paused', async () => {
    assert.deepEqual(buildSteps().filter((s) => !(/erasure_pauses p\b/.test(s.run) && /erasure_pauses p\b/.test(s.count)) && !NOT_PAUSED[s.label]).map((s) => s.label), [],
      'A complaint or a court case can need these. Add paused(), ticketPaused() or anyPause() from lib/recordKeeping.js to the step, or say here why it never could.');
  });

  await db.beginTransaction();
  for (const [id, sector] of [['ret-biz', 'government_revenue'], ['ret-court', 'judiciary']]) {
    await q('INSERT INTO businesses (id, name, slug, sector, subscription_tier_id) VALUES (?, ?, ?, ?, (SELECT x.id FROM subscription_tiers x ORDER BY x.id LIMIT 1))', [id, id, id, sector]);
    await q('INSERT INTO branches (id, business_id, name) VALUES (?, ?, ?)', [`${id}-br`, id, id]);
    await q('INSERT INTO services (id, business_id, name) VALUES (?, ?, ?)', [`${id}-sv`, id, 'Service']);
  }
  await q("INSERT INTO queues (id, branch_id, service_id, queue_date) VALUES ('ret-q', 'ret-biz-br', 'ret-biz-sv', CURDATE())");
  await q("INSERT INTO users (id, full_name, email, email_hash) VALUES ('ret-user', ?, ?, ?)", [seal('Test Person'), seal('ret@example.test'), fingerprint('ret@example.test')]);

  await q("INSERT INTO users (id, full_name, email, email_hash) VALUES ('ret-user-2', ?, ?, ?)", [seal('Second Person'), seal('ret2@example.test'), fingerprint('ret2@example.test')]);

  const ticket = (id, months, user) => q(
    `INSERT INTO queue_tickets (id, queue_id, user_id, guest_name, guest_name_hash, guest_phone, guest_dob, guest_access_token, triage_answers, triage_flag,
       visit_reason, readiness_note, transfer_note, sms_stop_code, ticket_number, verification_code, position, status, joined_at, closed_reason)
     VALUES (?, 'ret-q', ?, ?, ?, ?, ?, ?, '{"a":"chest pain"}', 'possibly_urgent', 'A private reason', 'a note', 'a note', ?, ?, ?, 1, 'served', NOW() - INTERVAL ? MONTH, 'served')`,
    [id, user, seal('Guest Person'), fingerprint('Guest Person'), seal('+18765550100'), seal('1980-01-02'), `${id}-token`, id.slice(-8), id, id.slice(-12), months]);
  await ticket('ret-t-old1', 25, 'ret-user');
  await ticket('ret-t-old2', 25, null);
  await ticket('ret-t-new1', 23, 'ret-user');
  await ticket('ret-t-mine', 1, 'ret-user-2');
  await q("INSERT INTO queue_events (id, ticket_id, new_status, event_timestamp, notes) VALUES ('ret-e-old', 'ret-t-old1', 'left', NOW() - INTERVAL 25 MONTH, 'Left because: ill'), ('ret-e-new', 'ret-t-new1', 'left', NOW(), 'Left because: ill')");
  for (const [id, months] of [['ret-t-old1', 25], ['ret-t-new1', 23]]) {
    await q("INSERT INTO ticket_ratings (id, ticket_id, user_id, business_id, branch_id, service_id, rating, comment, created_at) VALUES (?, ?, 'ret-user', 'ret-biz', 'ret-biz-br', 'ret-biz-sv', 4, 'My own words', NOW() - INTERVAL ? MONTH)", [`${id}-r`, id, months]);
    await q("INSERT INTO notifications (id, user_id, notification_type, channel, message, sent_at) VALUES (?, 'ret-user', 'called', 'push', 'You were called', NOW() - INTERVAL ? MONTH)", [`${id}-n`, months]);
  }
  await q("INSERT INTO sms_log (id, phone_hash, purpose, status, created_at) VALUES ('ret-s-old', REPEAT('a', 64), 'called', 'sent', NOW() - INTERVAL 13 MONTH), ('ret-s-new', REPEAT('a', 64), 'called', 'sent', NOW() - INTERVAL 11 MONTH)");

  const sitting = (id, biz, day) => q(`INSERT INTO scheduled_sessions (id, business_id, branch_id, name, session_date, starts_at, capacity, status) VALUES (?, ?, ?, 'Court No. 3', ${day}, '09:30', 50, 'completed')`, [id, biz, `${biz}-br`]);
  const booking = (id, session) => q("INSERT INTO session_registrations (id, session_id, user_id, guest_name, guest_phone, guest_email, reference, registration_code) VALUES (?, ?, NULL, ?, ?, ?, 'AB123', ?)",
    [id, session, seal('Guest Person'), seal('+18765550100'), seal('guest@example.test'), id.slice(-12)]);
  const onList = (id, session) => q("INSERT INTO session_cause_list (id, session_id, reference, reference_key, party_surname) VALUES (?, ?, 'AB123', 'AB123', 'Person')", [id, session]);
  await sitting('ret-s-old', 'ret-biz', 'CURDATE() - INTERVAL 25 MONTH');
  await sitting('ret-s-new', 'ret-biz', 'CURDATE() - INTERVAL 23 MONTH');
  for (const s of ['ret-s-old', 'ret-s-new']) { await booking(`${s}-b`, s); await onList(`${s}-l`, s); }

  /* The court: nothing here was ever confirmed by its own system, except 'told'. */
  const hearing = async (id, daysAgo, confirmed = false) => {
    await sitting(id, 'ret-court', `CURDATE() - INTERVAL ${daysAgo} DAY`);
    await onList(`${id}-l`, id); await booking(`${id}-b`, id);
    await q("INSERT INTO hearing_outcomes (id, business_id, session_id, reference, reference_key, outcome, note, recorded_at, delivered_at) VALUES (?, 'ret-court', ?, 'AB123', 'AB123', 'adjourned', 'A note', NOW() - INTERVAL ? DAY, ?)",
      [`${id}-o`, id, daysAgo, confirmed ? new Date() : null]);
  };
  await hearing('ret-h-31', 31);
  await hearing('ret-h-30', 30);
  await hearing('ret-h-29', 29);
  await hearing('ret-h-10', 10);
  await hearing('ret-h-told', 7, true);

  await t.test('before the sweep, the court is told what goes within a week and on which day, and can take a copy', async () => {
    const [[{ day }]] = [await q("SELECT DATE_FORMAT(CURDATE() - INTERVAL 1 DAY, '%Y-%m-%d') AS day")];
    assert.deepEqual({ ...(await waitingState('ret-court', null, db)), oldest: null }, { n: 4, oldest: null, erasing_soon: 3, erased_on: day });
    assert.equal((await waitingState('ret-court', 'another-branch', db)).n, 0);
    const copy = await waitingRecords('ret-court', 100, 'ret-court-br', db);
    assert.deepEqual(copy.map((r) => [r.case_number, r.outcome_label, r.note]), Array(4).fill(['AB123', 'Adjourned', 'A note']));
    assert.equal(copy[0].lyne_id, 'ret-h-31-o', 'the ones that go first are first');
    assert.equal((await waitingRecords('ret-court', 100, 'another-branch', db)).length, 0);
  });

  /* The audit record: 'ret-biz' keeps the usual seven years, 'ret-court' has chosen ten. */
  await q("UPDATE businesses SET audit_years = 10 WHERE id = 'ret-court'");
  const role = (await q("SELECT id FROM roles WHERE name = 'line_staff'"))[0].id;
  const clerk = (id, biz, { active = 1, years = 0 } = {}) => q(
    `INSERT INTO staff (id, business_id, branch_id, role_id, staff_code, full_name, email, email_hash, phone, date_of_birth, address, is_active, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW() - INTERVAL ? YEAR)`,
    [id, biz, `${biz}-br`, role, id, seal(`Clerk ${id}`), seal(`${id}@example.test`), fingerprint(`${id}@example.test`), seal('+18765550111'), seal('1990-01-01'), seal('1 Test Road'), active, years]);
  await clerk('ret-c-now', 'ret-biz');
  await clerk('ret-c-left3', 'ret-biz', { active: 0, years: 3 });
  await clerk('ret-c-left8', 'ret-biz', { active: 0, years: 8 });
  await clerk('ret-c-court', 'ret-court', { active: 0, years: 8 });
  const act = (id, months, { type = 'staff', actor = 'ret-c-now', biz = 'ret-biz', action = 'update_staff', on = 'something' } = {}) => q(
    `INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, 'thing', ?, '10.0.0.1', 'A phone', NOW() - INTERVAL ? MONTH)`, [id, actor, type, biz, action, on, months]);
  await act('ret-a-11', 11);
  await act('ret-a-13', 13);
  await act('ret-a-13-customer', 13, { on: 'ret-user' });
  await act('ret-a-83', 83);
  await act('ret-a-85', 85);
  await act('ret-a-85-court', 85, { biz: 'ret-court', actor: 'ret-c-court' });
  await act('ret-a-121-court', 121, { biz: 'ret-court', actor: 'ret-c-court' });
  await act('ret-a-13-own', 13, { type: 'user', actor: 'ret-user', action: 'read_ticket' });
  await act('ret-a-13-gone', 13, { type: 'user', actor: null, biz: null, action: 'delete_account', on: null });
  await act('ret-a-85-gone', 85, { type: 'user', actor: null, biz: null, action: 'delete_account', on: null });
  for (const [id, months] of [['ret-t-84m', 85], ['ret-t-82m', 83]]) {
    await ticket(id, months, null);
    await q("UPDATE queue_tickets SET served_by_staff_id = 'ret-c-now' WHERE id = ?", [id]);
    await q("INSERT INTO queue_events (id, ticket_id, new_status, event_timestamp, triggered_by_staff_id) VALUES (?, ?, 'served', NOW() - INTERVAL ? MONTH, 'ret-c-now')", [`${id}-e`, id, months]);
    await q("INSERT INTO staff_shifts (id, staff_id, branch_id, clocked_in_at, clocked_out_at) VALUES (?, 'ret-c-now', 'ret-biz-br', NOW() - INTERVAL ? MONTH, NOW() - INTERVAL ? MONTH)", [`${id}-s`, months, months]);
  }

  /* Paused: one day two and a half years ago at one location; a court's day last month; and a day of the audit record itself. */
  await q("INSERT INTO branches (id, business_id, name) VALUES ('ret-biz-br2', 'ret-biz', 'Second')");
  await q("INSERT INTO queues (id, branch_id, service_id, queue_date) VALUES ('ret-q2', 'ret-biz-br2', 'ret-biz-sv', CURDATE())");
  const pause = (id, biz, branch, from, to) => q(`INSERT INTO erasure_pauses (id, business_id, branch_id, from_date, to_date, reason) VALUES (?, ?, ?, ${from}, ${to}, 'A complaint')`, [id, biz, branch]);
  await pause('ret-p-visit', 'ret-biz', 'ret-biz-br', 'CURDATE() - INTERVAL 30 MONTH', 'CURDATE() - INTERVAL 30 MONTH');
  await pause('ret-p-audit', 'ret-biz', null, 'CURDATE() - INTERVAL 90 MONTH', 'CURDATE() - INTERVAL 90 MONTH');
  await pause('ret-p-court', 'ret-court', 'ret-court-br', 'CURDATE() - INTERVAL 40 DAY', 'CURDATE() - INTERVAL 40 DAY');
  await ticket('ret-t-held', 30, 'ret-user');
  await ticket('ret-t-day2', 31, null);
  await ticket('ret-t-br2', 30, null);
  await q("UPDATE queue_tickets SET queue_id = 'ret-q2' WHERE id = 'ret-t-br2'");
  await q("INSERT INTO ticket_ratings (id, ticket_id, user_id, business_id, branch_id, service_id, rating, comment, created_at) VALUES ('ret-r-held', 'ret-t-held', 'ret-user', 'ret-biz', 'ret-biz-br', 'ret-biz-sv', 1, 'My complaint', NOW() - INTERVAL 29 MONTH)");
  await q("INSERT INTO queue_events (id, ticket_id, new_status, event_timestamp, notes) VALUES ('ret-e-held', 'ret-t-held', 'left', NOW() - INTERVAL 30 MONTH, 'What the clerk wrote')");
  await act('ret-a-90', 90);
  await hearing('ret-h-40', 40);

  await t.test('a paused hearing is not on its way out, so nobody is warned about it', async () => {
    const state = await waitingState('ret-court', null, db);
    assert.deepEqual([state.n, state.erasing_soon], [5, 3]);
    assert.equal(state.erased_on, (await q("SELECT DATE_FORMAT(CURDATE() - INTERVAL 1 DAY, '%Y-%m-%d') AS day"))[0].day);
  });

  const sweep = async () => { for (const step of buildSteps()) await q(step.run, step.batch ? [...step.params, step.batch] : step.params); };

  await t.test('every step of the sweep runs, and finds what it said it would', async () => {
    for (const step of buildSteps()) {
      const [{ n }] = await q(step.count, step.params);
      const done = await q(step.run, step.batch ? [...step.params, step.batch] : step.params);
      if (!step.batch) assert.equal(done.affectedRows, Number(n), step.label);
      const [{ n: left }] = await q(step.count, step.params);
      if (!step.batch) assert.equal(Number(left), 0, `${step.label} finds the same rows again every night`);
    }
  });

  const one = async (table, id) => (await q(`SELECT * FROM ${table} WHERE id = ?`, [id]))[0];

  await t.test('a ticket past 24 months keeps the visit and nobody in it', async () => {
    const codes = [];
    for (const id of ['ret-t-old1', 'ret-t-old2']) {
      const old = await one('queue_tickets', id);
      for (const c of Object.keys(PERSONAL.queue_tickets).filter((x) => x !== 'triage_flag')) assert.equal(old[c], null, c);
      assert.deepEqual([old.user_id, old.triage_flag, old.status, old.ticket_number], [null, 'none', 'served', id]);
      assert.notEqual(old.verification_code, id.slice(-12));
      codes.push(old.verification_code);
    }
    assert.notEqual(codes[0], codes[1]);
    const recent = await one('queue_tickets', 'ret-t-new1');
    assert.deepEqual([recent.user_id, recent.visit_reason, recent.guest_name], ['ret-user', 'A private reason', 'Guest Person']);
  });

  await t.test('deleting an account clears the same things from a visit of any age', async () => {
    for (const table of Object.keys(PERSONAL)) await forget(db, table, 'user_id = ?', ['ret-user-2']);
    const mine = await one('queue_tickets', 'ret-t-mine');
    for (const c of Object.keys(PERSONAL.queue_tickets).filter((x) => x !== 'triage_flag')) assert.equal(mine[c], null, c);
  });

  await t.test('so do its rating, its notes and its messages', async () => {
    const rating = await one('ticket_ratings', 'ret-t-old1-r');
    assert.deepEqual([rating.user_id, rating.comment, rating.rating], [null, null, 4]);
    assert.equal((await one('ticket_ratings', 'ret-t-new1-r')).comment, 'My own words');
    assert.equal((await one('queue_events', 'ret-e-old')).notes, null);
    assert.equal((await one('queue_events', 'ret-e-new')).notes, 'Left because: ill');
    assert.equal(await one('notifications', 'ret-t-old1-n'), undefined);
    assert.ok(await one('notifications', 'ret-t-new1-n'));
    assert.equal(await one('sms_log', 'ret-s-old'), undefined);
    assert.ok(await one('sms_log', 'ret-s-new'));
  });

  await t.test('a booking past 24 months has no name, phone, email or reference, and its list is gone', async () => {
    const old = await one('session_registrations', 'ret-s-old-b');
    assert.deepEqual([old.guest_name, old.guest_phone, old.guest_email, old.reference, old.reference_key], [null, null, null, null, '']);
    assert.notEqual(old.registration_code, 'ret-s-old-b');
    assert.equal(await one('session_cause_list', 'ret-s-old-l'), undefined);
    assert.equal((await one('session_registrations', 'ret-s-new-b')).guest_name, 'Guest Person');
    assert.ok(await one('session_cause_list', 'ret-s-new-l'));
  });

  await t.test('a court that never confirms: 30 days and it goes, 29 and it stays', async () => {
    for (const id of ['ret-h-31', 'ret-h-30', 'ret-h-told']) {
      const o = await one('hearing_outcomes', `${id}-o`);
      assert.deepEqual([o.reference, o.reference_key, o.note, o.outcome], [null, null, null, 'adjourned'], id);
      assert.ok(o.erased_at, id);
      assert.equal(await one('session_cause_list', `${id}-l`), undefined, id);
      assert.equal((await one('session_registrations', `${id}-b`)).reference, null, id);
    }
    for (const id of ['ret-h-29', 'ret-h-10']) {
      assert.equal((await one('hearing_outcomes', `${id}-o`)).reference, 'AB123', id);
      assert.ok(await one('session_cause_list', `${id}-l`), id);
    }
  });

  await t.test('after a year an action keeps who on the staff, what and when; after its years it goes', async () => {
    const recent = await one('audit_logs', 'ret-a-11');
    assert.deepEqual([recent.ip_address, recent.user_agent], ['10.0.0.1', 'A phone']);
    for (const id of ['ret-a-13', 'ret-a-83', 'ret-a-85-court']) {
      const a = await one('audit_logs', id);
      assert.deepEqual([a.ip_address, a.user_agent, a.action, a.resource_id], [null, null, 'update_staff', 'something'], id);
      assert.ok(a.actor_id, id);
    }
    assert.equal((await one('audit_logs', 'ret-a-13-customer')).resource_id, null, 'which customer it was about goes');
    for (const id of ['ret-a-85', 'ret-a-121-court', 'ret-a-13-own', 'ret-a-85-gone']) assert.equal(await one('audit_logs', id), undefined, id);
    assert.ok(await one('audit_logs', 'ret-a-13-gone'), 'the proof that an account was deleted');
  });

  await t.test('a visit forgets which member of staff it was when the audit record ends', async () => {
    assert.deepEqual([(await one('queue_tickets', 'ret-t-84m')).served_by_staff_id, (await one('queue_events', 'ret-t-84m-e')).triggered_by_staff_id, await one('staff_shifts', 'ret-t-84m-s')], [null, null, undefined]);
    assert.deepEqual([(await one('queue_tickets', 'ret-t-82m')).served_by_staff_id, (await one('queue_events', 'ret-t-82m-e')).triggered_by_staff_id], ['ret-c-now', 'ret-c-now']);
    assert.ok(await one('staff_shifts', 'ret-t-82m-s'));
  });

  await t.test('nothing on a paused day is erased, at that location and no other', async () => {
    const held = await one('queue_tickets', 'ret-t-held');
    assert.deepEqual([held.user_id, held.guest_name, held.visit_reason, held.verification_code], ['ret-user', 'Guest Person', 'A private reason', 'ret-t-held']);
    assert.equal((await one('ticket_ratings', 'ret-r-held')).comment, 'My complaint');
    assert.equal((await one('queue_events', 'ret-e-held')).notes, 'What the clerk wrote');
    for (const id of ['ret-t-day2', 'ret-t-br2']) assert.equal((await one('queue_tickets', id)).guest_name, null, id);
    assert.equal((await one('audit_logs', 'ret-a-90')).ip_address, '10.0.0.1');
    assert.deepEqual([(await one('hearing_outcomes', 'ret-h-40-o')).reference, Boolean(await one('session_cause_list', 'ret-h-40-l')), (await one('session_registrations', 'ret-h-40-b')).reference], ['AB123', true, 'AB123']);
  });

  await t.test('while anything is paused, nobody who left is forgotten', async () => {
    for (const id of ['ret-c-left3', 'ret-c-left8']) assert.equal((await one('staff', id)).phone, '+18765550111', id);
  });

  await t.test('an account deleted during a pause leaves the paused visit whole, and marked', async () => {
    const held = await pausedVisits(db, 'ret-user');
    assert.deepEqual(held, { ids: { queue_tickets: ['ret-t-held'], session_registrations: [], ticket_ratings: ['ret-r-held'] }, organisations: ['ret-biz'] });
    await q("UPDATE queue_tickets SET guest_name = NULL, guest_name_hash = NULL WHERE id = 'ret-t-held'");
    for (const [table, ids] of Object.entries(held.ids)) await forget(db, table, ids.length ? 'user_id = ? AND id NOT IN (?)' : 'user_id = ?', ids.length ? ['ret-user', ids] : ['ret-user']);
    await keepWithoutAccount(db, held.ids, 'Test Person');
    await q("DELETE FROM users WHERE id = 'ret-user'");
    const kept = await one('queue_tickets', 'ret-t-held');
    assert.deepEqual([kept.user_id, kept.guest_name, kept.visit_reason, Boolean(kept.forget_asked_at)], [null, 'Test Person', 'A private reason', true]);
    assert.equal((await one('queue_tickets', 'ret-t-new1')).visit_reason, null, 'a visit nobody paused is cleared at once');
    await sweep();
    assert.equal((await one('queue_tickets', 'ret-t-held')).guest_name, 'Test Person');
  });

  await t.test('the night after a pause ends, all of it goes, and those who left long ago too', async () => {
    await q("UPDATE queue_tickets SET joined_at = NOW() - INTERVAL 1 MONTH WHERE id = 'ret-t-held'");
    await q("UPDATE erasure_pauses SET lifted_at = NOW() WHERE id LIKE 'ret-p-%'");
    await sweep();
    const gone = await one('queue_tickets', 'ret-t-held');
    assert.deepEqual([gone.guest_name, gone.visit_reason, gone.forget_asked_at], [null, null, null], 'the person had asked, so it does not wait for its 24 months');
    assert.equal((await one('ticket_ratings', 'ret-r-held')).comment, null);
    assert.equal((await one('hearing_outcomes', 'ret-h-40-o')).reference, null);
    assert.equal(await one('audit_logs', 'ret-a-90'), undefined);
    const left = await one('staff', 'ret-c-left3');
    assert.deepEqual([left.phone, left.date_of_birth, left.address, left.full_name], [null, null, null, 'Clerk ret-c-left3']);
    assert.equal(await one('staff', 'ret-c-left8'), undefined);
    assert.ok(await one('staff', 'ret-c-court'), 'a court that keeps ten years still knows who it was');
    assert.equal((await one('staff', 'ret-c-now')).phone, '+18765550111');
  });
});
