/**
 * booking-code.test.js — what the check-in code message says, by text and by email.
 * The sending itself is walked in test/db/booking-codes.db.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { codeText, codeEmail } = require('../src/utils/bookingCode');
const { emailAvailable } = require('../src/utils/emailSender');
const { fitsOneSegment } = require('../src/utils/smsSender');

const BOOKING = { code: 'W7TH-JCM4', business: 'Lignum Bank', branch: 'Half Way Tree', address: '12 Example Road', date: '2026-12-30', time: '10:30 AM', opens: '9 AM' };

test('the text leads with the code and fits one segment, whatever the place is called', () => {
  assert.equal(codeText({ ...BOOKING, stop: 'AB23CD45' }),
    'Lyne: W7TH-JCM4 is your check-in code for Lignum Bank Half Way Tree on Wed 30 Dec, 10:30 AM. Use it when you arrive. Stop texts: uselyne.com/stop/AB23CD45');
  for (const place of [
    { business: 'Wrenfield Health', branch: 'The Extremely Long Named Hospital On The Northern Coast Near The Airport' },
    { business: 'A Very Long Organisation Name Indeed', branch: 'Montego Bay' },
    { business: 'Kingston — Half Way Tree', branch: null },
    { business: null, branch: null },
  ]) {
    for (const time of ['12:30 PM', null]) {
      const text = codeText({ ...BOOKING, ...place, time, stop: 'AB23CD45' });
      assert.equal(fitsOneSegment(text), true, text);
      assert.match(text, /W7TH-JCM4.*Use it when you arrive\. Stop texts: uselyne\.com\/stop\/AB23CD45$/);
    }
  }
  assert.match(codeText({ ...BOOKING, business: 'A Very Long Organisation Name Indeed', branch: 'Montego Bay', stop: 'AB23CD45' }), /for Montego Bay on/, 'the location is what someone needs, so the organisation gives way');
});

test('the email says the code, the place, the day and the time', () => {
  const { subject, text, html } = codeEmail(BOOKING);
  assert.equal(subject, 'Your check-in code: W7TH-JCM4');
  for (const part of [text, html]) {
    for (const said of ['W7TH-JCM4', 'Lignum Bank, Half Way Tree', '12 Example Road', 'Wednesday 30 December', '10:30 AM', 'customersupport@uselyne.com']) assert.ok(part.includes(said), `missing: ${said}`);
  }
  assert.match(codeEmail({ ...BOOKING, time: null }).text, /Doors open at 9 AM/);
});

test('a place name cannot put its own markup in an email', () => {
  const { html } = codeEmail({ ...BOOKING, business: '<a href="https://evil.example">Win</a>', address: '"><script>x</script>' });
  assert.doesNotMatch(html, /<a href="https:\/\/evil|<script/);
});

test('nothing is emailed without a key', () => {
  assert.equal(emailAvailable({}), false);
  assert.equal(emailAvailable({ RESEND_API_KEY: 'x' }), true);
});
