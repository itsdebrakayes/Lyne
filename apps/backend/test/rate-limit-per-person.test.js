/**
 * The general limit counts per signed-in person or paired device, not per
 * address (middleware/rateLimiter.js).
 *
 * It counted per address until 21 December 2026. A courthouse puts its staff,
 * kiosks, lobby screens and every court user on its Wi-Fi behind one address,
 * so a court morning spent the building's whole allowance in minutes: in the
 * load test (tools/loadtest) half of all requests at 150 phones were refused,
 * every kiosk check-in among them. Anyone not signed in, and any credential
 * that proves nothing, is still counted by address.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Module = require('module');
const { stubSupabase } = require('./helpers/fakeSupabase');

function stubModule(request, exports) {
  const resolved = Module._resolveFilename(request, module);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
}

const KIOSK_TOKEN = 'k'.repeat(43);

test('people and devices on one address each have their own allowance', async (t) => {
  process.env.RATE_LIMIT_MAX = '3';
  process.env.SUPABASE_URL = 'https://rate-limit-test.invalid';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'test-key';
  stubSupabase(module, { userFor: (token) => (token.startsWith('person-') ? { id: token } : null) });
  stubModule('../src/db/pool', { query: async () => [[]] });
  stubModule('../src/lib/stations', {
    stationByToken: async (token) => (token === KIOSK_TOKEN ? { id: 'kiosk-1', kind: 'kiosk' } : null),
    kioskActor: () => ({}),
    forgetStation: () => {},
  });

  const { generalLimiter } = require('../src/middleware/rateLimiter');
  const app = express();
  app.set('trust proxy', 1);
  app.use(generalLimiter);
  app.get('/x', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}/x`;

  const hit = (auth, ip = '203.0.113.10') => fetch(url, { headers: { 'x-forwarded-for': ip, ...(auth ? { authorization: auth } : {}) } }).then((r) => r.status);
  const burst = async (auth, n, ip) => { const out = []; for (let i = 0; i < n; i += 1) out.push(await hit(auth, ip)); return out; };

  assert.deepEqual(await burst('Bearer person-a', 4), [200, 200, 200, 429], 'a person has their own three');
  assert.deepEqual(await burst('Bearer person-b', 3), [200, 200, 200], 'the next person on the same Wi-Fi is not refused for the first one');
  assert.deepEqual(await burst(`Station ${KIOSK_TOKEN}`, 4), [200, 200, 200, 429], 'a paired kiosk has its own');

  assert.deepEqual(await burst(null, 4), [200, 200, 200, 429], 'nobody signed in: counted by address');
  assert.equal(await hit('Bearer forged'), 429, 'a token that proves nothing is counted by its address');
  assert.equal(await hit(`Station ${'z'.repeat(43)}`), 429, 'and so is an unpaired device');
  assert.equal(await hit(null, '198.51.100.7'), 200, 'another address has its own');
});
