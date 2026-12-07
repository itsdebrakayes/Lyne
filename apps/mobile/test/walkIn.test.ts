/**
 * Which lines a person can pick as a walk-in, on the phone and on the kiosk.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { walkInServices, type ServiceSummary } from '../src/lib/mobileData';

const svc = (id: string, listed_only: ServiceSummary['listed_only']): ServiceSummary => ({
  id, business_id: 'b', business_name: 'Court', name: id, listed_only,
  waiting_count: 0, avg_wait_minutes: 0, base_avg_time_minutes: 10,
});

test('a court hides the courtrooms that take their matters from the list', () => {
  const lines = [svc('registry', 0), svc('traffic', 1), svc('court-2', true)];
  assert.deepEqual(walkInServices(lines, true).map((s) => s.id), ['registry']);
});

test('anywhere else every line can be joined', () => {
  const lines = [svc('teller', 0), svc('loans', 1)];
  assert.deepEqual(walkInServices(lines, false).map((s) => s.id), ['teller', 'loans']);
});
