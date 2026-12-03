/**
 * court-privacy.test.js — a matter that names nobody stays that way.
 *
 * Children's matters and sexual offences are listed by case number only. That
 * has to survive the two ways a matter reaches a later list: the clerk moving
 * it to its next sitting, and next week's file arriving. All data invented.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const poolPath = require.resolve('../src/db/pool');
require.cache[poolPath] = {
  id: poolPath, filename: poolPath, loaded: true,
  exports: { query: async () => [[]], getConnection: async () => ({}) },
};

const { enrolInNextSitting } = require('../src/routes/hearings').__internals;
const { applySittings } = require('../src/routes/listFeed').__internals;
const { open } = require('../src/lib/fieldCrypto');

/** A connection that answers by the shape of the SQL and keeps what was written. */
function fakeConn(answers) {
  const writes = [];
  return {
    writes,
    query: async (sql, params) => {
      for (const [pattern, rows] of answers) if (pattern.test(sql)) return [typeof rows === 'function' ? rows(params) : rows];
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
      return [[]];
    },
  };
}

const causeListInsert = (conn) => conn.writes.find((w) => /INSERT INTO session_cause_list/.test(w.sql));

test('moving a restricted matter to its next sitting keeps it restricted', async () => {
  const conn = fakeConn([
    [/FROM scheduled_sessions\s+WHERE business_id/, [{ id: 'ss-next', name: 'Court No. 9' }]],
    [/FROM session_cause_list WHERE session_id = \? AND reference_key = \?/, (p) => (p[0] === 'ss-today'
      ? [{ party_surname: null, division: 'Court No. 9', hearing_type: 'Application for Custody and Access', matter_title: null, list_flags: 'restricted,minor' }]
      : [])],
  ]);
  await enrolInNextSitting(conn, {
    ticket: { id: 't1', business_id: 'b', branch_id: 'br', service_id: 'svc' },
    registration: { reference: 'SU2025FD00412', session_id: 'ss-today', user_id: null },
    nextDate: '2026-12-10', nextTime: '11:30',
  });
  const insert = causeListInsert(conn);
  const flags = insert.params[insert.params.length - 1].split(',');
  assert.ok(flags.includes('restricted'));
  assert.ok(flags.includes('minor'));
  assert.equal(open(insert.params[7]), null);
});

test('a flag already on next week\'s list is kept alongside the ones carried over', async () => {
  const conn = fakeConn([
    [/FROM scheduled_sessions\s+WHERE business_id/, [{ id: 'ss-next', name: 'Court No. 20' }]],
    [/FROM session_cause_list WHERE session_id = \? AND reference_key = \?/, (p) => (p[0] === 'ss-today'
      ? [{ list_flags: 'restricted' }]
      : [{ list_flags: 'in_custody' }])],
  ]);
  await enrolInNextSitting(conn, {
    ticket: { id: 't1', business_id: 'b', branch_id: 'br', service_id: 'svc' },
    registration: { reference: 'HCC2026CR0412', session_id: 'ss-today' },
    nextDate: '2026-12-10',
  });
  const insert = causeListInsert(conn);
  assert.deepEqual(insert.params[insert.params.length - 1].split(',').sort(), ['in_custody', 'restricted']);
});

test('next week\'s file cannot name a matter that was listed as restricted before', async () => {
  const conn = fakeConn([
    [/FOR UPDATE/, []],
    [/FIND_IN_SET\('restricted'/, [{ reference_key: 'SU2025FD00412' }]],
  ]);
  await applySittings(conn, {
    businessId: 'b', importId: 'imp', publish: false,
    sittings: [{
      external_ref: 'feed:br:2026-12-10:court9', branch_id: 'br', service_id: 'svc', room: 'Court No. 9',
      date: '2026-12-10', starts_at: '10:00', presiding: 'Mr. Justice D. Ashbourne', venue: null, mode: 'in_person',
      entries: [
        { row: 1, reference: 'SU2025FD00412', reference_key: 'SU2025FD00412', title: 'Quillfield v Quillfield', surname: 'Quillfield', flags: [] },
        { row: 2, reference: 'SU2025CV01234', reference_key: 'SU2025CV01234', title: 'Pemberton Vs Alderley Holdings Limited', surname: null, flags: [] },
      ],
    }],
  });
  const rows = causeListInsert(conn).params[0];
  const held = rows.find((r) => r[3] === 'SU2025FD00412');
  assert.equal(held[4], null);
  assert.equal(open(held[7]), null);
  assert.equal(held[9], 'restricted');
  const open_ = rows.find((r) => r[3] === 'SU2025CV01234');
  assert.equal(open(open_[7]), 'Pemberton Vs Alderley Holdings Limited');
  assert.equal(open_[9], null);
});

/* Running a courtroom is the courtroom clerk's job. The role gate is the
   second handler on each route (after requireAuth); run it as each role. */
const hearingsRouter = require('../src/routes/hearings');

function roleGate(method, path) {
  const layer = hearingsRouter.stack.find((l) => l.route?.path === path && l.route.methods?.[method]);
  assert.ok(layer, `${method.toUpperCase()} ${path} must exist`);
  return layer.route.stack[1].handle;
}

function passes(gate, role) {
  let through = false;
  const res = { status: () => res, json: () => res };
  gate({ dbStaff: { id: 's', role_name: role } }, res, () => { through = true; });
  return through;
}

for (const path of ['/tickets/:id/outcome', '/tickets/:id/in-court']) {
  test(`only the courtroom clerk can use POST ${path}`, () => {
    const gate = roleGate('post', path);
    assert.equal(passes(gate, 'line_staff'), true, 'the courtroom clerk runs the courtroom');
    for (const role of ['supervisor', 'manager', 'executive', 'kiosk_clerk']) {
      assert.equal(passes(gate, role), false, `a ${role} watches the courtroom and changes nothing in it`);
    }
  });
}
