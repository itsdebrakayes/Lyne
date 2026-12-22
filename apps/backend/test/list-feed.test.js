/**
 * list-feed.test.js — the court's list, sent by its connector (migration 056).
 *
 * Two promises are under test:
 *
 *   1. Only the court's own computer can send a list, unchanged and recent. A
 *      wrong key, a changed byte or an edited timestamp must each fail.
 *   2. The court's export is read as the court wrote it: their column names,
 *      day-first dates, times with a.m. and p.m., and every unusable row named
 *      with its row number rather than dropped.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createToken, parseToken, sealEnvelope, openEnvelope, freshEnough, MAX_SKEW_SECONDS,
} = require('../src/lib/listFeedEnvelope');
const {
  readCourtList, groupSittings, parseDate, parseTime, matchBranch,
} = require('../src/utils/courtList');
const { assertSafeUrl } = require('../connector/lyne-list-connector');

const FILE = { file_name: 'week-49.csv', exported_at: '2026-12-06T18:00:00Z', content: 'Case No,Date\nA1,07/12/2026\n' };

// ── The envelope ─────────────────────────────────────────────

test('a sealed list opens with the key it was sealed for', () => {
  const { token, secret } = createToken('key-1');
  const env = sealEnvelope(token, FILE);
  assert.equal(env.key_id, 'key-1');
  assert.deepEqual(openEnvelope(env, secret), FILE);
});

test('the file is not readable in the envelope', () => {
  const { token } = createToken('key-1');
  const env = sealEnvelope(token, FILE);
  assert.ok(!JSON.stringify(env).includes('07/12/2026'));
});

test('another court’s key cannot open it', () => {
  const { token } = createToken('key-1');
  const other = createToken('key-1');
  assert.throws(() => openEnvelope(sealEnvelope(token, FILE), other.secret));
});

test('a changed byte, key id or timestamp is refused', () => {
  const { token, secret } = createToken('key-1');
  const env = sealEnvelope(token, FILE);
  const data = Buffer.from(env.data, 'base64');
  data[0] ^= 1;
  assert.throws(() => openEnvelope({ ...env, data: data.toString('base64') }, secret));
  assert.throws(() => openEnvelope({ ...env, ts: env.ts + 3600 }, secret), 'an old envelope cannot be re-dated');
  assert.throws(() => openEnvelope({ ...env, key_id: 'key-2' }, secret));
});

test('only an envelope sent within the clock allowance is fresh', () => {
  const now = Date.parse('2026-12-07T09:00:00Z');
  const ts = Math.floor(now / 1000);
  assert.equal(freshEnough(ts, now), true);
  assert.equal(freshEnough(ts - MAX_SKEW_SECONDS, now), true);
  assert.equal(freshEnough(ts - MAX_SKEW_SECONDS - 1, now), false);
  assert.equal(freshEnough('not a time', now), false);
});

test('a token is recognised only in its own shape', () => {
  const { token } = createToken('abc');
  assert.equal(parseToken(token).keyId, 'abc');
  assert.equal(parseToken('lyne1.abc.short'), null);
  assert.equal(parseToken('sk_live_123'), null);
  assert.throws(() => sealEnvelope('nonsense', FILE));
});

test('the connector sends only over HTTPS, except to this computer', () => {
  assert.doesNotThrow(() => assertSafeUrl('https://api.uselyne.com/api'));
  assert.doesNotThrow(() => assertSafeUrl('http://localhost:4000/api'));
  assert.throws(() => assertSafeUrl('http://api.uselyne.com/api'));
  assert.throws(() => assertSafeUrl('ftp://example.com'));
});

// ── Reading the court's export ───────────────────────────────

test('dates are day first, in the forms court lists print them', () => {
  assert.equal(parseDate('07/12/2026'), '2026-12-07');
  assert.equal(parseDate('7-12-26'), '2026-12-07');
  assert.equal(parseDate('2026-12-07'), '2026-12-07');
  assert.equal(parseDate('7-Dec-2026'), '2026-12-07');
  assert.equal(parseDate('Monday, 7th December 2026'), '2026-12-07');
  assert.equal(parseDate('December 7, 2026'), '2026-12-07');
  assert.equal(parseDate('31/02/2026'), null, 'no such day');
  assert.equal(parseDate('soon'), null);
});

test('times read with or without a.m. and p.m.', () => {
  assert.equal(parseTime('10:30'), '10:30');
  assert.equal(parseTime('9.30 a.m.'), '09:30');
  assert.equal(parseTime('2:00pm'), '14:00');
  assert.equal(parseTime('12 noon'), null);
  assert.equal(parseTime('12:15 a.m.'), '00:15');
  assert.equal(parseTime('14:00:00'), '14:00');
  assert.equal(parseTime('10'), null, 'a bare number is not a time');
});

test('columns are found by the names courts use for them', () => {
  const csv = [
    'Suit No.,Hearing Date,Court,Court Room,Time,Defendant,Coram,Listed For',
    '"2025 HCV 01234",07/12/2026,Supreme Court,Courtroom 3,10:00 a.m.,"Brown, Michael",Hon. Justice A,Case Management Conference',
  ].join('\n');
  const { error, rows, problems } = readCourtList(csv);
  assert.equal(error, null);
  assert.equal(problems.length, 0);
  assert.deepEqual(
    { ref: rows[0].reference, date: rows[0].date, room: rows[0].room, time: rows[0].time, surname: rows[0].surname, judge: rows[0].presiding, type: rows[0].hearingType },
    { ref: '2025 HCV 01234', date: '2026-12-07', room: 'Courtroom 3', time: '10:00', surname: 'Brown', judge: 'Hon. Justice A', type: 'Case Management Conference' },
  );
});

test('tabs and semicolons work as well as commas, and quoted commas stay in the field', () => {
  const tsv = 'Ticket Number\tDate\tSurname\nTK-1\t07/12/2026\tCampbell\n';
  assert.equal(readCourtList(tsv).rows[0].surname, 'Campbell');
  const semi = 'Reference;Date;Matter\nA-1;07/12/2026;"R v Brown; and another"\n';
  assert.equal(readCourtList(semi).rows[0].title, 'R v Brown; and another');
});

test('a restricted matter keeps its number and nothing that names anyone', () => {
  const csv = 'Case No,Date,Matter,Surname,In Camera\nCC-9,07/12/2026,R v J.B. (a child),Brown,Yes\nCC-10,07/12/2026,R v Smith,Smith,\n';
  const { rows } = readCourtList(csv);
  assert.equal(rows[0].title, null);
  assert.equal(rows[0].surname, null);
  assert.equal(rows[0].restricted, true);
  assert.equal(rows[1].title, 'R v Smith');
});

test('a file without a case number or date column is refused with what to name it', () => {
  assert.match(readCourtList('Name,Date\nBrown,07/12/2026\n').error, /case or ticket number/);
  assert.match(readCourtList('Case No,Name\nA1,Brown\n').error, /sitting date/);
  assert.match(readCourtList('').error, /empty/);
});

test('unusable rows are named by their spreadsheet row number', () => {
  const csv = 'Case No,Date\nA1,07/12/2026\n,07/12/2026\nA3,someday\n';
  const { rows, problems } = readCourtList(csv);
  assert.equal(rows.length, 1);
  assert.deepEqual(problems.map((p) => p.row), [3, 4]);
  assert.match(problems[1].reason, /date not readable/);
});

// ── Placing rows into sittings ───────────────────────────────

const BRANCHES = [
  { id: 'br-sc', name: 'Supreme Court, King Street' },
  { id: 'br-tc', name: 'Traffic Court, Camp Road' },
];
const SERVICES = [{ id: 'svc-c3', name: 'Courtroom 3' }];
const COUNTERS = [
  { branch_id: 'br-tc', service_id: 'svc-plea', label: 'Courtroom 1' },
  { branch_id: 'br-sc', service_id: 'svc-c3', label: 'Desk A' },
];

test('a court is found by name, exactly or by one name containing the other', () => {
  assert.equal(matchBranch('Supreme Court', BRANCHES).id, 'br-sc');
  assert.equal(matchBranch('TRAFFIC COURT, CAMP ROAD', BRANCHES).id, 'br-tc');
  assert.equal(matchBranch('Court', BRANCHES), null, 'ambiguous is not a match');
  assert.equal(matchBranch(null, [BRANCHES[0]]).id, 'br-sc', 'one court needs no Court column');
});

test('rows group into one sitting per court, date and courtroom', () => {
  const csv = [
    'Case No,Date,Court,Courtroom,Time,Judge',
    'A1,07/12/2026,Supreme Court,Courtroom 3,11:00,Justice A',
    'A2,07/12/2026,Supreme Court,courtroom 3,10:00,',
    'A3,08/12/2026,Supreme Court,Courtroom 3,,',
    'T1,07/12/2026,Traffic Court,Courtroom 1,9:00 a.m.,',
  ].join('\n');
  const { sittings, problems } = groupSittings(readCourtList(csv).rows, { branches: BRANCHES, services: SERVICES, counters: COUNTERS });
  assert.equal(problems.length, 0);
  assert.equal(sittings.length, 3);
  const first = sittings.find((s) => s.branch_id === 'br-sc' && s.date === '2026-12-07');
  assert.equal(first.entries.length, 2);
  assert.equal(first.starts_at, '10:00', 'the sitting starts at its earliest listed time');
  assert.equal(first.presiding, 'Justice A');
  assert.equal(first.service_id, 'svc-c3');
  assert.equal(sittings.find((s) => s.date === '2026-12-08').starts_at, '09:30', 'no time listed: the default start');
  assert.equal(sittings.find((s) => s.branch_id === 'br-tc').service_id, 'svc-plea', 'a courtroom can be a counter');
});

test('a courtroom is never found at another court', () => {
  const csv = 'Case No,Date,Court,Courtroom\nT1,07/12/2026,Traffic Court,Courtroom 3\n';
  const { sittings, problems } = groupSittings(readCourtList(csv).rows, { branches: BRANCHES, services: SERVICES, counters: COUNTERS });
  assert.equal(sittings.length, 0, 'Courtroom 3 is at King Street');
  assert.deepEqual(problems.map((p) => p.reason), ['no courtroom called "Courtroom 3" at Traffic Court, Camp Road']);
});

test('the same file twice makes the same sittings, so a re-send updates instead of duplicating', () => {
  const csv = 'Case No,Date,Court,Courtroom\nA1,07/12/2026,Supreme Court,Courtroom 3\n';
  const opts = { branches: BRANCHES, services: SERVICES, counters: COUNTERS };
  const a = groupSittings(readCourtList(csv).rows, opts).sittings[0].external_ref;
  const b = groupSittings(readCourtList(csv).rows, opts).sittings[0].external_ref;
  assert.equal(a, b);
});

test('an unknown court or courtroom is reported, never guessed', () => {
  const csv = [
    'Case No,Date,Court,Courtroom',
    'A1,07/12/2026,Gun Court,Courtroom 3',
    'A2,07/12/2026,Supreme Court,Courtroom 9',
    'A3,07/12/2026,Supreme Court,',
    'A4,07/12/2026,Supreme Court,Courtroom 3',
    'A4,07/12/2026,Supreme Court,Courtroom 3',
  ].join('\n');
  const { sittings, problems } = groupSittings(readCourtList(csv).rows, { branches: BRANCHES, services: SERVICES, counters: COUNTERS });
  assert.equal(sittings.length, 1);
  assert.deepEqual(problems.map((p) => p.reason), [
    'no court called "Gun Court"',
    'no courtroom called "Courtroom 9" at Supreme Court, King Street',
    'no courtroom given',
    'listed twice in the same courtroom that day',
  ]);
});
