/**
 * court-record.test.js — the court record going back to the court (migration 058).
 *
 * The promise under test: what the courtroom clerk records reaches the court's
 * own system, readable only on the court's computer, and Lyne lets go of the
 * case details only after that system has confirmed it took them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createToken, sealEnvelope, sealForKey, openEnvelope } = require('../src/lib/listFeedEnvelope');
const { __internals: { shapeRecord } } = require('../src/routes/courtRecord');
const { __internals: { buildSteps } } = require('../src/jobs/retention');
const {
  recordsCsv, recordDelivery, bringRecordBack, RECORD_COLUMNS,
} = require('../connector/lyne-list-connector');

const ROW = {
  id: 'out-1', reference: 'HCV 01234/2026', outcome: 'adjourned', reason: 'witness_absent',
  next_date: '2027-01-14', next_time: '10:00', note: 'Witness ill; doctor’s letter filed.',
  recorded_at: new Date('2026-12-04T15:20:00Z'), sitting_date: '2026-12-04', sitting_ref: 'JR|2026-12-04|9',
  courtroom: 'Court No. 9', presiding: 'Justice A. Example', court: 'Justice Row Courthouse',
  hearing_type: 'Case management', recorded_by: 'Rochelle Halstead', called_by: 'Rochelle Halstead',
  called_at: new Date('2026-12-04T15:01:00Z'), started_serving_at: new Date('2026-12-04T15:03:00Z'),
};

// ── The envelope carries each purpose apart ─────────────────

test('an envelope sealed for one purpose never opens as another', () => {
  const { token, secret } = createToken('key-1');
  const list = sealEnvelope(token, { content: 'x' });
  const records = sealForKey('key-1', secret, { records: [] }, 'records');
  const ask = sealEnvelope(token, { limit: 5 }, Date.now(), 'collect');
  assert.throws(() => openEnvelope(list, secret, 'records'));
  assert.throws(() => openEnvelope(records, secret, 'list'));
  assert.throws(() => openEnvelope(records, secret, 'received'));
  assert.throws(() => openEnvelope(ask, secret, 'list'));
  assert.deepEqual(openEnvelope(records, secret, 'records'), { records: [] });
  assert.deepEqual(openEnvelope(ask, secret, 'collect'), { limit: 5 });
});

test('a list sealed the original way still opens, so installed connectors keep working', () => {
  const { token, secret } = createToken('key-1');
  assert.deepEqual(openEnvelope(sealEnvelope(token, { content: 'x' }), secret), { content: 'x' });
});

// ── What the court's system receives ────────────────────────

test('a record carries what the court files, in plain words, and never the matter title', () => {
  const r = shapeRecord({ ...ROW, matter_title: 'R v Somebody' });
  assert.equal(r.lyne_id, 'out-1');
  assert.equal(r.case_number, 'HCV 01234/2026');
  assert.equal(r.outcome_label, 'Adjourned');
  assert.ok(r.reason_label && r.reason_label !== 'witness_absent', 'the reason reads in words');
  assert.equal(r.judge, 'Justice A. Example');
  assert.equal(r.clerk, 'Rochelle Halstead');
  assert.equal(r.in_court_at, '2026-12-04T15:03:00.000Z');
  assert.ok(!JSON.stringify(r).includes('Somebody'));
  assert.deepEqual(Object.keys(r).sort(), [...RECORD_COLUMNS].sort(), 'the CSV has a column for every field');
});

test('the CSV quotes what needs quoting and will not run as a formula', () => {
  const csv = recordsCsv([shapeRecord({ ...ROW, note: '=HYPERLINK("x")', recorded_by: 'Halstead, R' })]);
  const [header, line] = csv.trim().split('\r\n');
  assert.equal(header, RECORD_COLUMNS.join(','));
  assert.ok(line.includes('"Halstead, R"'));
  assert.ok(line.endsWith(`"'=HYPERLINK(""x"")"`));
});

test('a records folder gets one whole file per batch, and every record in it counts as taken', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyne-record-'));
  try {
    const deliver = recordDelivery({ records_folder: dir });
    const taken = await deliver([shapeRecord(ROW), shapeRecord({ ...ROW, id: 'out-2' })]);
    assert.deepEqual(taken, [{ id: 'out-1' }, { id: 'out-2' }]);
    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^lyne-court-record-.*\.csv$/);
    assert.equal(fs.readFileSync(path.join(dir, files[0]), 'utf8').trim().split('\r\n').length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with nowhere to put the record, the connector does not collect it', () => {
  assert.equal(recordDelivery({}), null);
});

// ── The round trip ──────────────────────────────────────────

test('the connector collects, hands over, and confirms only what the court took', async () => {
  const { token, secret } = createToken('key-7');
  const waiting = [shapeRecord(ROW), shapeRecord({ ...ROW, id: 'out-2' })];
  const confirmed = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const env = JSON.parse(init.body);
    if (url.endsWith('/records/collect')) {
      openEnvelope(env, secret, 'collect');
      return { ok: true, json: async () => ({ envelope: sealForKey('key-7', secret, { records: waiting, more: false }, 'records') }) };
    }
    const { received } = openEnvelope(env, secret, 'received');
    confirmed.push(...received);
    return { ok: true, json: async () => ({ recorded: received.length }) };
  };
  try {
    const n = await bringRecordBack(
      { token, api_url: 'http://localhost:4000/api' },
      async (records) => [{ id: records[0].lyne_id, ref: 'CASE-SYS-991' }],
    );
    assert.equal(n, 1);
    assert.deepEqual(confirmed, [{ id: 'out-1', ref: 'CASE-SYS-991' }], 'the one the court did not take stays waiting');
  } finally {
    global.fetch = realFetch;
  }
});

// ── Letting go ──────────────────────────────────────────────

test('case details wait for the court to have them, 30 days at the longest, and only for courts', () => {
  const steps = buildSteps().filter((s) => /back with the court/.test(s.label));
  assert.equal(steps.length, 3);
  const [outcomes, list, registrations] = steps;
  assert.match(outcomes.run, /o\.delivered_at IS NOT NULL OR o\.outcome = 'stood_down'/);
  assert.match(outcomes.run, /SET o\.reference = NULL, o\.reference_key = NULL, o\.note = NULL/);
  assert.match(outcomes.run, /DATE\(o\.recorded_at\) <= CURDATE\(\) - INTERVAL COALESCE\(s\.keep_days, \?\) DAY/);
  assert.match(outcomes.run, /OR DATE\(o\.recorded_at\) <= CURDATE\(\) - INTERVAL 30 DAY/, 'an outcome the court never confirms does not stay for ever');
  assert.deepEqual(outcomes.params, [6], 'a Friday hearing is erased early on the next Thursday');
  for (const s of [list, registrations]) {
    assert.match(s.run, /b\.sector = 'judiciary'/);
    assert.match(s.run, /NOT EXISTS \(SELECT 1 FROM hearing_outcomes w\s+WHERE w\.session_id = ss\.id AND w\.delivered_at IS NULL/);
  }
});
