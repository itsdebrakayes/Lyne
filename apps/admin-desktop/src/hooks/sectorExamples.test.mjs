import test from 'node:test';
import assert from 'node:assert/strict';
import { linePrefix, suggestedLines } from './sectorExamples.ts';

const SECTORS = ['government_revenue', 'judiciary', 'healthcare', 'diagnostics', 'university', 'financial_services', 'microfinance', 'banking', undefined, 'a_sector_added_later'];

test('only a revenue agency is offered tax lines', () => {
  for (const s of SECTORS.slice(1)) assert.deepEqual(suggestedLines(s).filter((l) => /\btax|TRN|GCT/i.test(l.name)), [], String(s));
});

test('a court is offered courtrooms, a registry and an information desk', () => {
  const ticked = suggestedLines('judiciary').filter((l) => l.usual).map((l) => l.name);
  assert.deepEqual(ticked, ['Court No. 1', 'Court No. 2', 'Civil Registry', 'Information Desk']);
});

test('every sector starts with something ticked, and no two lines share letters', () => {
  for (const s of SECTORS) {
    const lines = suggestedLines(s), letters = lines.map((l) => l.prefix);
    assert.ok(lines.some((l) => l.usual), String(s));
    assert.equal(new Set(letters).size, letters.length, String(s));
  }
});

test('lines typed in never share the letters before their numbers', () => {
  const taken = suggestedLines('judiciary').map((l) => l.prefix);
  const made = ['Court No. 4', 'Court No. 5', 'Courtroom 6', 'Family Registry', 'Family Mediation', '!!!', '???'].map((n) => { const p = linePrefix(n, taken); taken.push(p); return p; });
  assert.deepEqual(made, ['D', 'E', 'F', 'FAM', 'FAM2', 'LN', 'LN2']);
  assert.equal(new Set(taken).size, taken.length);
});
