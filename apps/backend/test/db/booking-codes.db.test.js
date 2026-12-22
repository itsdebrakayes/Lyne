/**
 * Booking a place sends its check-in code, against a REAL MySQL server.
 *
 * The kiosk asks "What Is Your Check-In Code?" and says it is in the text or email
 * we sent. This walks that promise through the real routes: book, read the message
 * that would have left the building, and check in at a kiosk with the code in it.
 *
 * Nothing is sent: Twilio and Resend are caught at the edge. Runs only when asked
 * (npm run test:db), on a local database, in rows with ids starting "bkc-".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const express = require('express');
const { seal, fingerprint } = require('../../src/lib/fieldCrypto');
const { stubSupabase } = require('../helpers/fakeSupabase');

const ENABLED = process.env.LYNE_TEST_DB === '1';
const host = process.env.MYSQL_HOST || '127.0.0.1';
if (ENABLED && !/^(127\.0\.0\.1|localhost|::1)$/.test(host)) throw new Error(`booking code test refuses to run against ${host}: local databases only.`);

const ORGS = [['bank', 'financial_services'], ['court', 'judiciary']];
const PEOPLE = {
  mailed: {},
  texted: { phone: '876-555-0141', sms_opt_in: 1, verified: true },
  unproven: { phone: '876-555-0142', sms_opt_in: 1, verified: false },
};
const address = (who) => `bkc-${who}@example.test`;

const texts = [];
const emails = [];
const provider = { textFails: false, emailFails: false };

let pool;
async function cleanup() {
  const q = (sql) => pool.query(sql);
  await q("DELETE r FROM session_registrations r WHERE r.session_id LIKE 'bkc-%'");
  await q("DELETE e FROM queue_events e JOIN queue_tickets t ON t.id = e.ticket_id JOIN queues q ON q.id = t.queue_id WHERE q.branch_id LIKE 'bkc-%'");
  await q("DELETE t FROM queue_tickets t JOIN queues q ON q.id = t.queue_id WHERE q.branch_id LIKE 'bkc-%'");
  for (const table of ['scheduled_sessions', 'staff', 'users']) await q(`DELETE FROM ${table} WHERE id LIKE 'bkc-%'`);
  for (const table of ['queues', 'branch_settings']) await q(`DELETE FROM ${table} WHERE branch_id LIKE 'bkc-%'`);
  for (const table of ['services', 'branches', 'businesses']) await q(`DELETE FROM ${table} WHERE id LIKE 'bkc-%'`);
  await q("DELETE FROM email_log WHERE purpose = 'booking_code'");
  await q("DELETE FROM sms_log WHERE purpose = 'booking_code'");
  for (const n of ['+18765550141', '+18765550142', '+18765550143', '+18765550144']) await pool.query('DELETE FROM sms_opt_outs WHERE phone_hash = ?', [fingerprint(n)]);
}

async function seed() {
  for (const [org, sector] of ORGS) {
    await pool.query(
      `INSERT INTO businesses (id, name, slug, sector, subscription_tier_id) VALUES (?, ?, ?, ?, (SELECT id FROM subscription_tiers ORDER BY id LIMIT 1))`,
      [`bkc-${org}`, org === 'bank' ? 'Lignum Test' : 'Court Test', `bkc-${org}`, sector]);
    await pool.query('INSERT INTO branches (id, business_id, name, address) VALUES (?, ?, ?, ?)', [`bkc-${org}-br`, `bkc-${org}`, 'Half Way Tree', '12 Test Road']);
    await pool.query('INSERT INTO branch_settings (branch_id, text_when_called) VALUES (?, 1)', [`bkc-${org}-br`]);
    await pool.query('INSERT INTO services (id, business_id, name, ticket_prefix, base_avg_time_minutes) VALUES (?, ?, ?, ?, 10)', [`bkc-${org}-svc`, `bkc-${org}`, 'Private Matter', 'BK']);
    await pool.query(
      `INSERT INTO scheduled_sessions (id, business_id, branch_id, service_id, name, session_date, starts_at, ends_at, capacity, requires_eligibility, second_factor, status)
       VALUES (?, ?, ?, ?, 'Private Matter Morning', CURDATE(), '00:00', '23:59', 100, 0, 'none', 'open')`,
      [`bkc-${org}-ses`, `bkc-${org}`, `bkc-${org}-br`, `bkc-${org}-svc`]);
    for (const role of ['manager', 'kiosk_clerk']) {
      const email = `bkc-${org}-${role}@example.test`;
      await pool.query(
        `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash)
         VALUES (?, ?, ?, (SELECT id FROM roles WHERE name = ?), ?, ?, ?, ?, ?)`,
        [`bkc-${org}-${role}`, `bkc-${org}`, `bkc-${org}-br`, role, `bkc-${org}-${role}`, `BKC-${org}-${role[0]}`, seal('Test Staff'), seal(email), fingerprint(email)]);
    }
  }
  for (const [who, p] of Object.entries(PEOPLE)) {
    await pool.query(
      'INSERT INTO users (id, supabase_uid, email, email_hash, full_name, phone, sms_opt_in, phone_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [`bkc-${who}`, `bkc-${who}`, seal(address(who)), fingerprint(address(who)), seal('App Person'), seal(p.phone || null), p.sms_opt_in || 0, p.verified ? new Date() : null]);
  }
}

test('a booking sends its check-in code, and the code checks in', { skip: !ENABLED && 'set LYNE_TEST_DB=1 (npm run test:db)' }, async (t) => {
  Object.assign(process.env, {
    SUPABASE_URL: process.env.SUPABASE_URL || 'https://booking-test.invalid', SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || 'test-key',
    SMS_ENABLED: 'true', TWILIO_ACCOUNT_SID: 'x', TWILIO_AUTH_TOKEN: 'x', TWILIO_MESSAGING_SERVICE_SID: 'x', SMS_DAILY_CAP: '100000',
    RESEND_API_KEY: 'test-not-a-key', EMAIL_FROM: '', EMAIL_DAILY_CAP: '100000', EMAIL_PER_ADDRESS_PER_HOUR: '3',
  });
  stubSupabase(module);
  const twilioPath = Module._resolveFilename('twilio', module);
  require.cache[twilioPath] = { id: twilioPath, filename: twilioPath, loaded: true, children: [], paths: [], exports: () => ({ messages: { create: async (m) => {
    if (provider.textFails) throw new Error('carrier down');
    texts.push(m); return { sid: 'SMtest' };
  } } }) };
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.resend.com/')) return realFetch(url, init);
    if (provider.emailFails) return new Response(JSON.stringify({ name: 'internal_server_error' }), { status: 500 });
    emails.push({ ...JSON.parse(init.body), key: init.headers['Idempotency-Key'] });
    return new Response(JSON.stringify({ id: 'em_test' }), { status: 200 });
  };

  pool = require('../../src/db/pool');
  const app = express();
  app.use(express.json());
  app.use('/sessions', require('../../src/routes/sessions'));
  app.use('/sms', require('../../src/routes/sms'));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (token, path, body) => {
    const res = await realFetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const book = (who, body = {}, org = 'bank') => post(`bkc-${who}`, `/sessions/public/bkc-${org}-ses/register`, body);
  const atDesk = (body, org = 'bank') => post(`bkc-${org}-manager`, `/sessions/bkc-${org}-ses/registrations`, body);

  t.after(async () => {
    global.fetch = realFetch;
    await cleanup();
    await new Promise((r) => server.close(r));
    await pool.end();
  });
  await cleanup();
  await seed();
  t.beforeEach(() => { texts.length = 0; emails.length = 0; Object.assign(provider, { textFails: false, emailFails: false }); });

  let emailed;
  await t.test('someone in the app who gets no texts is emailed', async () => {
    const { status, body } = await book('mailed', { name: 'Visit evil.example now' });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.code_sent, 'email');
    assert.equal(texts.length, 0);
    const [mail] = emails;
    assert.deepEqual(mail.to, [address('mailed')]);
    assert.equal(mail.from, 'Lyne <bookings@uselyne.com>');
    for (const part of [mail.html, mail.text]) {
      assert.match(part, new RegExp(body.registration_code));
      assert.match(part, /Lignum Test, Half Way Tree/);
      assert.doesNotMatch(part, /Private Matter/, 'the message never says what the visit is for');
      assert.doesNotMatch(part, /evil/, 'words typed on the form are never sent out in Lyne\'s name');
    }
    emailed = mail.text.match(/code is ([A-Z0-9-]+)\./)[1];
  });

  await t.test('someone who gets texts on a proven number is texted, once, and not emailed as well', async () => {
    const { status, body } = await book('texted');
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.code_sent, 'text');
    assert.equal(emails.length, 0);
    assert.equal(texts.length, 1);
    assert.equal(texts[0].to, '+18765550141');
    assert.match(texts[0].body, new RegExp(`^Lyne: ${body.registration_code} is your check-in code for Lignum Test Half Way Tree on `));
    assert.ok(texts[0].body.length <= 160);
  });

  await t.test('a number nobody proved is never texted', async () => {
    const { status, body } = await book('unproven');
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.code_sent, 'email');
    assert.equal(texts.length, 0);
  });

  await t.test('booked at the desk: texted if they agreed, with a link that stops it', async () => {
    const { body } = await atDesk({ reference: 'D-1', phone: '876 555 0143', sms_consent: true, appointment_time: '10:30' });
    assert.equal(body.code_sent, 'text');
    assert.match(texts[0].body, /10:30 AM\. Use it when you arrive\./);
    const stop = texts[0].body.match(/uselyne\.com\/stop\/([A-Z0-9]{8})$/)[1];
    assert.equal((await post(null, '/sms/stop', { code: stop })).status, 200);
    texts.length = 0;
    const again = await atDesk({ reference: 'D-2', phone: '876 555 0143', sms_consent: true, email: 'bkc-desk@example.test' });
    assert.equal(texts.length, 0, 'someone who said stop is not texted again');
    assert.equal(again.body.code_sent, 'email');
  });

  await t.test('booked at the desk with a number but no yes: not texted, and the desk is told', async () => {
    const { status, body } = await atDesk({ reference: 'D-3', phone: '876 555 0144' });
    assert.equal(status, 201);
    assert.equal(body.code_sent, null);
    assert.equal(texts.length + emails.length, 0);
  });

  await t.test('a text that cannot go is emailed instead; if nothing can go the booking still stands', async () => {
    provider.textFails = true;
    const a = await atDesk({ reference: 'D-4', phone: '876 555 0144', sms_consent: true, email: 'bkc-two@example.test' });
    assert.equal(a.body.code_sent, 'email');
    provider.emailFails = true;
    const b = await atDesk({ reference: 'D-5', phone: '876 555 0144', sms_consent: true, email: 'bkc-two@example.test' });
    assert.equal(b.status, 201);
    assert.equal(b.body.code_sent, null);
    assert.ok(b.body.registration_code);
  });

  await t.test('one address is not written to over and over', async () => {
    const sent = [];
    for (let i = 0; i < 5; i += 1) sent.push((await atDesk({ reference: `F-${i}`, email: 'bkc-flood@example.test' })).body.code_sent);
    assert.deepEqual(sent, ['email', 'email', 'email', null, null]);
  });

  await t.test('a court sends no code: its kiosk asks for the case number', async () => {
    const { status, body } = await atDesk({ reference: 'PS-1', phone: '876 555 0144', sms_consent: true, email: 'bkc-court@example.test' }, 'court');
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.code_sent, null);
    assert.equal(texts.length + emails.length, 0);
  });

  /* Last: the first check-in of the day closes public booking. */
  await t.test('the code from the email, typed at the kiosk, gives a ticket', async () => {
    const { status, body } = await post('bkc-bank-kiosk_clerk', '/sessions/check-in-by-code', { code: emailed.toLowerCase().replace('-', ' ') });
    assert.ok([200, 201].includes(status), JSON.stringify(body));
    assert.ok(body.ticket?.ticket_number);
  });
});
