/**
 * cpuSpeed.js — how fast one CPU here is against one on the production droplet.
 *
 * Docker can cap how MANY CPUs a container gets, not how fast they are: on an
 * M1 Pro each is worth 4.7 of the droplet's, and a run that ignored that would
 * promise 4.7 times what production can carry. court-morning.mjs runs this
 * same small job (JSON and hashing, as the API does) in a container of its own and
 * scales the CPU caps by the answer.
 *
 * To measure the droplet again after a resize (one low-priority thread, about
 * five seconds, touches nothing), run from the repo root:
 *   ssh lyne@<droplet> 'docker exec -i lyne_api nice -n 19 node -' < tools/loadtest/lib/cpuSpeed.js
 */
const crypto = require('crypto');

const row = { id: 'x'.repeat(36), n: 1, list: Array.from({ length: 40 }, (_, i) => ({ id: i, name: `Ticket ${i}`, at: '2026-12-21T09:00:00' })) };

function once() {
  const start = process.hrtime.bigint();
  for (let i = 0; i < 12_000; i += 1) {
    const text = JSON.stringify(row);
    JSON.parse(text);
    crypto.createHash('sha256').update(text).digest();
  }
  return Number(process.hrtime.bigint() - start) / 1e6;
}

once(); // the first pass is compiled as it runs
console.log(Math.round([once(), once(), once()].sort((a, b) => a - b)[1]));
