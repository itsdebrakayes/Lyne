/**
 * First-run setup sends these exact messages. Two of them used to be refused:
 * a location with no phone or address (sent as null), and a window with no
 * name. So Create And Finish stopped after the location and its services had
 * been saved. Installed copies of the desktop app still send them this way.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { callAs, start, stop } = require('./helpers/tenantHarness');
const { schemas } = require('../src/middleware/validate');

test.before(start);
test.after(stop);

test('a location with no phone or address is accepted', async () => {
  const sent = {
    business_id: 'biz-a', name: 'Kingston Waterfront', parish: 'Kingston', address: null, phone: null,
    opening_time: '08:30', closing_time: '16:00', is_main_branch: true,
  };
  assert.equal(schemas.createBranch.safeParse(sent).success, true);
  const res = await callAs('exec-a', '/api/branches', { method: 'POST', body: sent });
  assert.equal(res.status, 201);
});

test('a window with no name is named after its number and service', async () => {
  const res = await callAs('exec-a', '/api/counters', { method: 'POST', body: { branch_id: 'branch-a1', service_id: 'svc-a' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.label, 'Counter 1 - General Enquiries');
});

test('a courtroom keeps the name it is sent with', async () => {
  const res = await callAs('exec-a', '/api/counters', { method: 'POST', body: { branch_id: 'branch-a1', service_id: 'svc-a', label: 'Court No. 1' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.label, 'Court No. 1');
});

test('another organisation still cannot add a window here', async () => {
  const res = await callAs('mgr-b', '/api/counters', { method: 'POST', body: { branch_id: 'branch-a1', service_id: 'svc-a' } });
  assert.equal(res.status, 403);
});
