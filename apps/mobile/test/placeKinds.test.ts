/**
 * The words for each kind of place Lyne serves. Run with `npm test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLACE_KINDS, searchTitles, titlesFor, wordsFor } from '../src/lib/placeKinds';

/** Every row of sector_profiles (migrations 024, 026, 038 and 041). */
const SECTORS = ['government_revenue', 'judiciary', 'healthcare', 'banking', 'financial_services', 'microfinance', 'university', 'diagnostics'];

test('every sector an organisation can be set up as has its own words, once', () => {
  const covered = PLACE_KINDS.flatMap(k => k.sectors);
  assert.deepEqual([...covered].sort(), [...SECTORS].sort());
});

test('the search title starts with agencies and goes on to courts', () => {
  assert.deepEqual(searchTitles().slice(0, 2), ['agencies & branches', 'courts & courtrooms']);
  assert.equal(new Set(searchTitles()).size, PLACE_KINDS.length);
});

test('a heading over a list names only the kinds in that list', () => {
  const near = (sectors: Array<string | null>) => titlesFor(sectors, k => `${k.many} near you`);
  assert.deepEqual(near(['judiciary', 'judiciary']), ['Courts near you']);
  assert.deepEqual(near(['judiciary', 'government_revenue']), ['Agencies near you', 'Courts near you']);
  assert.deepEqual(near([null]), ['Places near you']);
});

test('a list of one kind uses its words, a mixed list says places', () => {
  assert.equal(wordsFor(['judiciary', 'judiciary']).many, 'courts');
  assert.equal(wordsFor(['government_revenue']).one, 'agency');
  assert.equal(wordsFor(['judiciary', 'banking']).many, 'places');
  assert.equal(wordsFor(['judiciary', null]).many, 'places');
});
