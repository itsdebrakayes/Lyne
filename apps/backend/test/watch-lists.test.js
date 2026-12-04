/**
 * watch-lists.test.js — named lists of matters and the person who watches them.
 *
 * Only matters the organisation already holds can go on a list, a restricted
 * matter shows its case number and nothing else, the court history carries each
 * matter's earlier appearances, and the watcher hears when a matter is dealt
 * with. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const calls = [];
const pool = {
  query: async (sql, params) => {
    calls.push({ sql, params });
    if (/SELECT reference_key FROM hearing_outcomes WHERE business_id = \? AND reference_key IN/.test(sql)) {
      return [[{ reference_key: 'HCC2026CR0412' }]];
    }
    if (/FROM watch_lists w LEFT JOIN staff s ON s.id = w.watcher_id WHERE w.id = \?/.test(sql)) {
      return [[{ id: 'wl-1', business_id: 'biz', name: 'Adjourned Twice Or More', watcher_id: 'sup-1', watcher_name: 'Mike Ross', morning_note: 1, tags: 'witnesses' }]];
    }
    if (/SELECT reference_key, reference, added_at FROM watch_list_matters/.test(sql)) {
      return [[{ reference_key: 'HCC2026CR0412', reference: 'HCC2026CR0412' }, { reference_key: 'SU2026CV0101', reference: 'SU2026CV0101' }]];
    }
    if (/FROM hearing_outcomes o\s+JOIN scheduled_sessions ss ON ss.id = o.session_id\s+LEFT JOIN session_cause_list/.test(sql) && /reference_key IN/.test(sql)) {
      return [[
        { reference_key: 'HCC2026CR0412', outcome: 'adjourned', reason: 'witness_absent', next_date: null, date: '2026-11-20', room: 'Court No. 20', matter_title: 'R v. Bailey', hearing_type: 'Trial', list_flags: '' },
        { reference_key: 'HCC2026CR0412', outcome: 'adjourned', reason: 'witness_absent', next_date: '2027-01-14', date: '2026-12-03', room: 'Court No. 20', matter_title: 'R v. Bailey', hearing_type: 'Trial', list_flags: '' },
        { reference_key: 'SU2026CV0101', outcome: 'continued', reason: null, next_date: '2027-02-01', date: '2026-12-02', room: 'Chambers', matter_title: 'Grant v. Henry', hearing_type: 'Mention', list_flags: 'restricted' },
      ]];
    }
    if (/FROM watch_list_matters m JOIN watch_lists w ON w.id = m.watch_list_id/.test(sql)) {
      return [[{ name: 'Adjourned Twice Or More', watcher_id: 'sup-1' }]];
    }
    if (/FROM hearing_outcomes o\s+JOIN scheduled_sessions ss/.test(sql) && /AS earlier/.test(sql)) {
      return [[{
        id: 'o1', date: '2026-12-03', room: 'Court No. 20', service_id: 'svc-20', presiding: 'Justice P. Hartigan',
        reference: 'HCC2026CR0412', reference_key: 'HCC2026CR0412', outcome: 'adjourned', reason: 'witness_absent', next_date: '2027-01-14',
        recorded_at: '2026-12-03T17:25:00Z', delivered_at: null, erased_at: null, recorded_by: 'Jermaine Kilbride', called_by: 'Jermaine Kilbride',
        matter_title: 'R v. Bailey', hearing_type: 'Trial', list_flags: '', ticket_number: 'C20-004',
        joined_at: '2026-12-03T16:50:00Z', called_at: '2026-12-03T17:17:00Z', earlier: 2, earlier_adjourned: 1,
      }]];
    }
    return [[]];
  },
};
stub('../src/db/pool', pool);
stub('../src/utils/liveUpdates', { scheduleQueueRefresh: () => {} });

const watchLists = require('../src/routes/watchLists');
const hearings = require('../src/routes/hearings');
const watchAlerts = require('../src/utils/watchAlerts');

function handler(router, path, method = 'get') {
  const layer = router.stack.find((l) => l.route?.path === path && l.route.methods?.[method]);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function call(router, path, { method = 'get', query = {}, params = {}, body = {} } = {}) {
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  await handler(router, path, method)({ query, params, body, dbStaff: { id: 'adm-1', role_name: 'manager', business_id: 'biz', branch_id: 'br' } }, res);
  return out;
}

test('only matters this organisation already holds can go on a watch list', async () => {
  const kept = await watchLists.__internals.knownMatters('biz', [
    { reference: 'HCC 2026 CR 0412' }, { reference: 'NOT-OURS-1' }, { reference: 'hcc2026cr0412' },
  ]);
  assert.deepEqual(kept, [['HCC2026CR0412', 'hcc2026cr0412']], 'normalised, de-duplicated, and the stranger dropped');
});

test('a watch list gives each matter its appearances, adjournments and last outcome, and a restricted one only its number', async () => {
  const r = await call(watchLists, '/:id', { params: { id: 'wl-1' } });
  assert.equal(r.code, 200);
  assert.equal(r.body.watcher.name, 'Mike Ross');
  const [bailey, grant] = r.body.items;
  assert.equal(bailey.appearances, 2);
  assert.equal(bailey.adjourned, 2);
  assert.equal(bailey.last.reason_label, 'Witness absent');
  assert.equal(bailey.last.next_date, '2027-01-14');
  assert.equal(grant.restricted, true);
  assert.equal(grant.title, null);
  assert.equal(grant.hearing_type, null);
});

test('a list needs a name', async () => {
  const r = await call(watchLists, '/', { method: 'post', body: { name: ' ' } });
  assert.equal(r.code, 400);
  assert.match(r.body.error, /name/);
});

test('the court history carries each matter\'s earlier appearances, its courtroom and when it was called', async () => {
  calls.length = 0;
  const r = await call(hearings, '/history', { query: { business_id: 'biz', days: '7' } });
  assert.equal(r.code, 200);
  const sent = calls.find((c) => /AS earlier/.test(c.sql));
  assert.deepEqual(sent.params.slice(0, 2), ['biz', 6], 'the last 7 days are today and the six before, the same week /stats counts');
  const [row] = r.body;
  assert.equal(row.service_id, 'svc-20');
  assert.equal(row.earlier, 2);
  assert.equal(row.earlier_adjourned, 1);
  assert.equal(row.called_at, '2026-12-03T17:17:00Z');
  assert.equal(row.waited_minutes, 27);
});

test('the watcher hears when a matter on their list is dealt with, in plain words', async () => {
  calls.length = 0;
  await watchAlerts.matterDealtWith({
    businessId: 'biz', referenceKey: 'HCC2026CR0412', reference: 'HCC2026CR0412', room: 'Court No. 20',
    outcomeLabel: 'Adjourned', reasonLabel: 'Witness absent', nextLabel: 'Thursday 14 January', by: 'clerk-1',
  });
  const sent = calls.find((c) => /INSERT INTO notifications/.test(c.sql));
  assert.ok(sent, 'a bell notification was written');
  assert.equal(sent.params[1], 'sup-1');
  assert.equal(sent.params[3], 'HCC2026CR0412 in Court No. 20: Adjourned: Witness absent, next Thursday 14 January. On your watch list “Adjourned Twice Or More”.');
});

test('the morning note names the watched matters on today\'s lists', () => {
  assert.equal(
    watchAlerts.morningMessage('Witnesses', [{ reference: 'HCC2026CR0412', room: 'Court No. 20' }]),
    '1 matter on your watch list “Witnesses” is on today\'s lists: HCC2026CR0412 (Court No. 20).');
});
