/** The letters before a ticket number are worked out in two places: here, and in
 *  the admin's first-run setup (hooks/sectorExamples.ts). Same names, same letters. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { linePrefix } = require('../src/utils/locationLines');

const adminSource = fs.readFileSync(path.resolve(__dirname, '../../admin-desktop/src/hooks/sectorExamples.ts'), 'utf8');
const body = adminSource.match(/export function linePrefix\(name: string, taken: string\[\]\): string \{([\s\S]*?)\n\}/);

test('the server and first-run setup give a line the same letters', () => {
  assert.ok(body, 'linePrefix has moved out of hooks/sectorExamples.ts: point this test at it');
  const admin = new Function('name', 'taken', body[1]);
  for (const [name, taken] of [
    ['Court No. 1', []], ['Court No. 1', ['A']], ['Courtroom 12', []], ['Court 27', []], ['Registry', ['REG', 'REG2']],
    ['Deposits & Withdrawals', []], ['  ', []], ['Traffic Court', ['TRA']],
  ]) assert.equal(linePrefix(name, taken), admin(name, taken), `${name} with ${taken}`);
});
