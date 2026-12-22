/**
 * court-day.test.js — the printed List of Sittings, and what a court user's
 * phone is told on the day.
 *
 * Every name, case number and courtroom detail below is invented. Real lists
 * name real people; they never go in a fixture.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

/* courtTicket reads the database through this stand-in. Each test sets the
   answers; node:test runs each file in its own process. */
const db = { rows: {}, inserts: [] };
const poolPath = require.resolve('../src/db/pool');
require.cache[poolPath] = {
  id: poolPath,
  filename: poolPath,
  loaded: true,
  exports: {
    query: async (sql, params) => {
      if (/INSERT INTO notifications/.test(sql)) { db.inserts.push(params); return [{}]; }
      if (/FROM notifications/.test(sql)) {
        const told = db.inserts.some((p) => p[2] === params[0] && p[3] === params[1]);
        return [[told ? { id: 'n' } : undefined].filter(Boolean)];
      }
      if (/FROM hearing_outcomes/.test(sql)) return [[db.rows.outcome].filter(Boolean)];
      if (/COUNT\(\*\)/.test(sql)) return [[{ n: db.rows.ahead ?? 0 }]];
      if (/ss\.hearing_mode FROM session_registrations/.test(sql)) return [[db.rows.sitting].filter(Boolean)];
      if (/FROM queue_tickets t/.test(sql)) return [db.rows.next || []];
      if (/FROM session_registrations r/.test(sql)) return [[db.rows.court].filter(Boolean)];
      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    },
  },
};

const { readSittingsList, venueFrom, judgeName } = require('../src/utils/sittingsList');
const { roomKey, groupSittings } = require('../src/utils/courtList');
const { courtDetails, warnNearlyUp, NEARLY_UP } = require('../src/utils/courtTicket');

const LIST = `
SUPREME COURT OF JUDICATURE OF JAMAICA
CIVIL DIVISION
LIST OF SITTINGS FOR THE WEEK COMMENCING THE 7TH DECEMBER 2026
COR: THE HONOURABLE MR. JUSTICE D. ASHBOURNE
CLERK: MS. R. HALSTEAD
COURT NO. 9 (2ND FLOOR) (PUBLIC BUILDING EAST)
MONDAY, 7TH DECEMBER, 2026
10:00 A.M.
SU2025CV01234 | Pemberton Vs Alderley Holdings Limited
SU2024CV05678 | Quillfield Vs Moresby
Event: Case Management Conference
11:30 A.M.
SU2025FD00412 | In the matter of a child, Application for Custody and Access
COR: THE HONOURABLE MISS JUSTICE T. FAIRWEATHER
HYBRID HEARING: COURT NO. 18 (1ST FLOOR) (PUBLIC BUILDING WEST)
MONDAY, 7TH DECEMBER, 2026
10:00 A.M.
SU2026CD00091 | Castleton Feeds Limited Vs Trelawney Haulage Limited
Event: Pre-Trial Review
COR: THE HONOURABLE MR. JUSTICE K. OKAFOR-GRANT
COURT NO. 20 (GROUND FLOOR) (PUBLIC BUILDING WEST)
TUESDAY, 8TH DECEMBER, 2026
10:00 A.M.
HCC2026CR0412 | R v | Delroy Ambersley | Custody
Event: Plea and Case Management
COR: THE HONOURABLE MRS. JUSTICE S. THISTLEWOOD
VIDEO CONFERENCES
TUESDAY, 8TH DECEMBER, 2026
2:00 P.M.
SU2025CV03311 | Brandywine Vs Ellery
Event: Application for Court Orders
`;

test('the title block gives the court, the division and the week', () => {
  const out = readSittingsList(LIST);
  assert.equal(out.error, null);
  assert.equal(out.court, 'Supreme Court');
  assert.equal(out.division, 'Civil Division');
  assert.equal(out.week_of, '2026-12-07');
});

test('each matter knows its courtroom, where that is, who presides, the day and the time', () => {
  const [first] = readSittingsList(LIST).rows;
  assert.equal(first.reference, 'SU2025CV01234');
  assert.equal(first.title, 'Pemberton Vs Alderley Holdings Limited');
  assert.equal(first.room, 'Court No. 9');
  assert.equal(first.venue, '2nd Floor, Public Building East');
  assert.equal(first.presiding, 'Mr. Justice D. Ashbourne');
  assert.equal(first.date, '2026-12-07');
  assert.equal(first.time, '10:00');
  assert.equal(first.mode, 'in_person');
});

test('an "Event:" line names the hearing for every matter above it in its block', () => {
  const rows = readSittingsList(LIST).rows;
  const cmc = rows.filter((r) => r.room === 'Court No. 9' && r.time === '10:00');
  assert.equal(cmc.length, 2);
  for (const r of cmc) assert.equal(r.hearingType, 'Case Management Conference');
});

test('a matter about a child keeps its number and nothing that names anyone', () => {
  const r = readSittingsList(LIST).rows.find((x) => x.reference === 'SU2025FD00412');
  assert.equal(r.restricted, true);
  assert.equal(r.title, null);
  assert.equal(r.surname, null);
  assert.ok(r.flags.includes('restricted'));
});

test('a hybrid heading makes a hybrid sitting; a video section a remote one with no room', () => {
  const rows = readSittingsList(LIST).rows;
  const hybrid = rows.find((r) => r.reference === 'SU2026CD00091');
  assert.equal(hybrid.mode, 'hybrid');
  assert.equal(hybrid.room, 'Court No. 18');
  assert.equal(hybrid.venue, '1st Floor, Public Building West');
  const video = rows.find((r) => r.reference === 'SU2025CV03311');
  assert.equal(video.mode, 'remote');
  assert.equal(video.room, 'Video Conference');
  assert.equal(video.venue, null);
  assert.equal(video.time, '14:00');
});

test('a criminal entry gives "R v" and the surname, and custody only as a flag', () => {
  const r = readSittingsList(LIST).rows.find((x) => x.reference === 'HCC2026CR0412');
  assert.equal(r.title, 'R v Delroy Ambersley');
  assert.equal(r.surname, 'Ambersley');
  assert.deepEqual(r.flags, ['in_custody']);
  assert.equal(r.hearingType, 'Plea and Case Management');
});

test('a Parish Court table gets a steady reference per person, and a sexual offence names no one', () => {
  const text = `
ST. ELIZABETH PARISH COURT
LIST OF SITTINGS FOR THE WEEK COMMENCING THE 7TH DECEMBER 2026
COURT NO. 1
MONDAY, 7TH DECEMBER, 2026
ACCUSED | OFFENCE | STATUS
Orville Pennant | Unlawful Wounding | M
Garnet Lyle | Indecent Assault | T
`;
  const twice = [readSittingsList(text), readSittingsList(text)];
  const [a, b] = twice.map((o) => o.rows);
  assert.equal(a.length, 2);
  assert.equal(a[0].reference, b[0].reference);
  assert.match(a[0].reference, /^PL-[0-9A-F]{8}$/);
  assert.equal(a[0].surname, 'Pennant');
  assert.equal(a[0].hearingType, 'Mention');
  assert.equal(a[1].restricted, true);
  assert.equal(a[1].title, null);
});

test('a page with no sitting day above a matter is reported, not guessed', () => {
  const out = readSittingsList('LIST OF SITTINGS\nCOURT NO. 9\nSU2025CV01234 | Pemberton Vs Alderley');
  assert.equal(out.rows.length, 0);
  assert.match(out.error, /could be dated/);
});

test('venue and judge are printed the way a person reads them', () => {
  assert.equal(venueFrom('(3RD FLOOR) (PUBLIC BUILDING EAST)'), '3rd Floor, Public Building East');
  assert.equal(venueFrom('(11TH FLOOR)'), '11th Floor');
  assert.equal(judgeName('THE HONOURABLE MASTER P. LINDHURST (AG.)'), 'Master P. Lindhurst (Ag.)');
});

test('one courtroom has one key however a list prints it', () => {
  for (const s of ['COURT NO. 9', 'Courtroom 9', 'Court 9', 'COURT IX', 'court no 9']) assert.equal(roomKey(s), 'court9', s);
  assert.notEqual(roomKey('Gun Court 1'), roomKey('Court 1'));
});

test('two judges in Chambers on one day are two sittings', () => {
  const branches = [{ id: 'b1', name: 'Supreme Court, King Street' }];
  const services = [{ id: 's-ch', name: 'Chambers' }];
  const base = { court: 'Supreme Court', room: 'Chambers', date: '2026-12-07', time: '10:00' };
  const { sittings, problems } = groupSittings([
    { ...base, row: 1, reference: 'SU2025CV00001', presiding: 'Master P. Lindhurst (Ag.)' },
    { ...base, row: 2, reference: 'SU2025CV00002', presiding: 'Mrs. Justice S. Thistlewood' },
  ], { branches, services, counters: [{ branch_id: 'b1', service_id: 's-ch', label: 'Chambers' }] });
  assert.equal(sittings.length, 2);
  assert.equal(problems.length, 1, 'they share one line, and the registry is told how to part them');
  assert.match(problems[0].reason, /2 judges sit in Chambers on 2026-12-07.*"Chambers, Lindhurst"/);
});

test('a judge with their own Chambers line gets their own people', () => {
  const branches = [{ id: 'b1', name: 'Supreme Court, King Street' }];
  const lines = ['Chambers', 'Chambers, Lindhurst', 'Chambers - Thistlewood'].map((name, i) => ({ id: `s${i}`, name }));
  const counters = lines.map((l) => ({ branch_id: 'b1', service_id: l.id, label: l.name }));
  const base = { court: 'Supreme Court', room: 'Chambers', date: '2026-12-07', time: '10:00' };
  const { sittings, problems } = groupSittings([
    { ...base, row: 1, reference: 'SU2025CV00001', presiding: 'Master P. Lindhurst (Ag.)' },
    { ...base, row: 2, reference: 'SU2025CV00002', presiding: 'Mrs. Justice S. Thistlewood' },
    { ...base, row: 3, reference: 'SU2025CV00003', presiding: 'Mr. Justice A. Nobody' },
  ], { branches, services: lines, counters });
  assert.deepEqual(problems, []);
  assert.deepEqual(sittings.map((s) => [s.presiding.split(' ').at(-1).replace(/[^A-Za-z]/g, '') || 'Ag', s.service_id]).sort(), [['Ag', 's1'], ['Nobody', 's0'], ['Thistlewood', 's2']]);
});

/* ── What the phone is told ── */

const COURT_ROW = {
  reference: 'SU2025CV01234', reference_key: 'SU2025CV01234', session_id: 'ss1', room: 'Court No. 18',
  venue_name: '1st Floor, Public Building West', presiding: 'Miss Justice T. Fairweather',
  hearing_mode: 'hybrid', meeting_url: 'https://meet.court-demo.example/abc', sector: 'judiciary',
  hearing_type: 'Pre-Trial Review', list_flags: '',
};

function reset(rows = {}) { db.rows = rows; db.inserts = []; }

test('a ticket outside the judiciary has no court block', async () => {
  reset({ court: { ...COURT_ROW, sector: 'banking' } });
  assert.equal(await courtDetails({ id: 't1', status: 'waiting' }, { owner: true }), null);
});

test('the video link goes only to the ticket holder, and only while the matter is still to be heard', async () => {
  reset({ court: COURT_ROW });
  const holder = await courtDetails({ id: 't1', status: 'waiting', waiting_position: 3 }, { owner: true });
  assert.equal(holder.meeting_url, COURT_ROW.meeting_url);
  assert.equal(holder.where, '1st Floor, Public Building West');
  assert.equal(holder.matters_ahead, 2);

  const staff = await courtDetails({ id: 't1', status: 'waiting', waiting_position: 3 }, { owner: false });
  assert.equal(staff.meeting_url, null);

  const done = await courtDetails({ id: 't1', status: 'served' }, { owner: true });
  assert.equal(done.meeting_url, null);
  assert.equal(done.matters_ahead, 0);

  reset({ court: { ...COURT_ROW, hearing_mode: 'in_person' } });
  const inRoom = await courtDetails({ id: 't1', status: 'waiting' }, { owner: true });
  assert.equal(inRoom.meeting_url, null);
});

test('a restricted matter does not show what the hearing is for', async () => {
  reset({ court: { ...COURT_ROW, list_flags: 'restricted', hearing_type: 'Application for Custody and Access' } });
  const out = await courtDetails({ id: 't1', status: 'waiting' }, { owner: true });
  assert.equal(out.hearing_type, null);
});

test('after an adjournment the phone shows the reason and the next date in words', async () => {
  reset({
    court: COURT_ROW,
    outcome: { outcome: 'adjourned', reason: 'witness_absent', next_date: '2027-02-15', next_time: '10:00', next_room: 'Court No. 18', next_venue: null },
  });
  const out = await courtDetails({ id: 't1', status: 'served' }, { owner: true });
  assert.equal(out.outcome.label, 'Adjourned');
  assert.equal(out.outcome.reason_label, 'Witness absent');
  assert.equal(out.outcome.next_date_label, 'Monday, 15 February 2027');
  assert.equal(out.outcome.next_time_label, '10:00 a.m.');
  assert.equal(out.outcome.next_where, 'Court No. 18');
});

test('where several courtrooms call from one line, the phone names the courtroom only once one calls the matter', async () => {
  reset({ court: { ...COURT_ROW, room: 'Traffic Court', venue_name: null, courtroom: null, courtrooms: 6 }, ahead: 9 });
  const waiting = await courtDetails({ id: 't1', status: 'waiting', position: 10, queue_id: 'q1' }, { owner: true });
  assert.equal(waiting.shared_line, true);
  assert.equal(waiting.room, 'Traffic Court');
  assert.equal(waiting.called_to, null);

  reset({ court: { ...COURT_ROW, room: 'Traffic Court', venue_name: null, courtroom: 'Court No. 3', courtrooms: 6 } });
  const called = await courtDetails({ id: 't1', status: 'called' }, { owner: true });
  assert.equal(called.room, 'Court No. 3');
  assert.equal(called.where, 'Court No. 3');
  assert.equal(called.line, 'Traffic Court');
});

test('calling a matter in a video sitting tells the next two people, once each, with nothing on the lock screen', async () => {
  reset({
    sitting: { id: 'ss1', name: 'Court No. 18', hearing_mode: 'hybrid' },
    next: [{ id: 't2', user_id: 'u2' }, { id: 't3', user_id: 'u3' }],
  });
  const pushes = await warnNearlyUp({ id: 't1', queue_id: 'q1' });
  assert.deepEqual(pushes.map((p) => p.userId), ['u2', 'u3']);
  assert.deepEqual(db.inserts.map((p) => p[3]), NEARLY_UP.map((s) => s.type));
  for (const p of pushes) {
    assert.doesNotMatch(`${p.title} ${p.body}`, /Court No|https?:|meet\./i);
  }

  const again = await warnNearlyUp({ id: 't1', queue_id: 'q1' });
  assert.deepEqual(again, []);
  assert.equal(db.inserts.length, 2);
});

test('a courtroom with its own list sends no nearly-up message: people sit in it and hear their name', async () => {
  reset({ sitting: { id: 'ss1', name: 'Court No. 9', hearing_mode: 'in_person', courtrooms: 1 }, next: [{ id: 't2', user_id: 'u2' }] });
  assert.deepEqual(await warnNearlyUp({ id: 't1', queue_id: 'q1' }), []);
  assert.equal(db.inserts.length, 0);
});

test('on a line several courtrooms call from, the next two are told to stay close, in the order the desk calls', async () => {
  reset({
    sitting: { id: 'ss1', name: 'Traffic Court', hearing_mode: 'in_person', courtrooms: 6 },
    next: [
      { id: 't2', user_id: 'u2', position: 2, list_flags: null, priority_flags: null },
      { id: 't3', user_id: 'u3', position: 3, list_flags: null, priority_flags: 'aged_70_plus' },
      { id: 't4', user_id: 'u4', position: 4, list_flags: null, priority_flags: null },
    ],
  });
  const pushes = await warnNearlyUp({ id: 't1', queue_id: 'q1' });
  assert.deepEqual(pushes.map((p) => p.userId), ['u3', 'u2'], 'aged 70 and over is called first, so told first');
  assert.match(db.inserts[0][5], /You are next\. Stay close to the courtrooms/);
  assert.match(db.inserts[1][5], /One person is ahead of you/);
  for (const p of pushes) assert.doesNotMatch(`${p.title} ${p.body}`, /Traffic|Court No/);
});
