/**
 * What a Lyne Station device shows (src/flow.js): a code until a manager
 * pairs it, then the kiosk or the lobby screen; reconnecting when Lyne cannot
 * be reached; a new code once it is unpaired in Lyne Admin.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFlow, COLLECT_EVERY_MS, RETRY_FIRST_MS, CHECK_EVERY_MS } = require('../src/flow');

const config = { api: 'https://api.test/api', apiOrigin: 'https://api.test', siteOrigin: 'https://admin.test' };
const TOKEN = 'a'.repeat(43);

function rig({ saved = null } = {}) {
  let clock = 0;
  let timers = [];
  const shown = [];
  const opened = [];
  const calls = [];
  const store = { token: saved, load: () => store.token, save: (_api, t) => { store.token = t; }, clear: () => { store.token = null; } };
  const server = { answer: () => ({ status: 0, body: null }) };
  const flow = createFlow({
    config,
    store,
    version: '1.0.0',
    platform: 'Windows 11',
    now: () => clock,
    timers: { setTimeout: (fn, ms) => timers.push({ at: clock + ms, fn }) },
    http: async (method, url, opts) => { calls.push({ method, path: url.replace(config.api, ''), ...opts }); return server.answer(method, url.replace(config.api, ''), opts); },
    ui: (state) => shown.push(state),
    open: (target) => opened.push(target),
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  async function advance(ms) {
    const until = clock + ms;
    for (;;) {
      await settle();
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > until) break;
      timers = timers.slice(1);
      clock = next.at;
      next.fn();
    }
    clock = until;
    await settle();
  }
  return { flow, store, server, shown, opened, calls, advance, last: () => shown[shown.length - 1] };
}

test('an unpaired device shows a code, then the kiosk once a manager pairs it', async () => {
  const r = rig();
  let claimed = false;
  r.server.answer = (method, path, opts) => {
    if (path === '/stations/pair') return { status: 201, body: { code: 'ABC-DEF', secret: 's1', expires_in_seconds: 900 } };
    if (path === '/stations/pair/collect') {
      return claimed
        ? { status: 200, body: { status: 'paired', token: TOKEN, station: { kind: 'kiosk', name: 'Front Hall', path: '/kiosk/' } } }
        : { status: 200, body: { status: 'waiting' } };
    }
    if (path === '/stations/me') return opts.token === TOKEN ? { status: 200, body: { kind: 'kiosk', name: 'Front Hall', path: '/kiosk/' } } : { status: 401 };
    return { status: 404 };
  };
  r.flow.start();
  await r.advance(0);
  assert.equal(r.last().screen, 'pairing');
  assert.equal(r.last().code, 'ABC-DEF');
  assert.deepEqual(r.calls[0].body, { platform: 'Windows 11', app_version: '1.0.0' });

  await r.advance(COLLECT_EVERY_MS * 3);
  assert.equal(r.opened.length, 0, 'nothing opens before a manager pairs it');

  claimed = true;
  await r.advance(COLLECT_EVERY_MS);
  assert.deepEqual(r.opened, [{ kind: 'kiosk', url: 'https://admin.test/kiosk/' }]);
  assert.equal(r.store.token, TOKEN, 'the token is kept for the next start');
  assert.equal(r.calls.filter((c) => c.path === '/stations/pair/collect').every((c) => c.token === null), true, 'collecting never sends a token');

  await r.advance(CHECK_EVERY_MS);
  assert.equal(r.calls.at(-1).path, '/stations/me', 'it asks again after a minute');
  assert.equal(r.calls.at(-1).token, TOKEN);
  assert.equal(r.opened.length, 1, 'the same answer does not reload the page');
});

test('a lobby screen opens from the API, and a switched-off screen says so', async () => {
  const r = rig({ saved: TOKEN });
  let on = true;
  r.server.answer = () => ({ status: 200, body: on ? { kind: 'screen', name: 'Hall TV', path: '/display/xyz' } : { kind: 'screen', name: 'Hall TV', path: null, message: 'This screen was switched off in Lyne.' } });
  r.flow.start();
  await r.advance(0);
  assert.deepEqual(r.opened, [{ kind: 'screen', url: 'https://api.test/display/xyz' }]);
  on = false;
  await r.advance(CHECK_EVERY_MS);
  assert.equal(r.last().screen, 'message');
  assert.equal(r.last().title, 'This Screen Is Switched Off');
  assert.equal(r.last().name, 'Hall TV');
  on = true;
  await r.advance(CHECK_EVERY_MS);
  assert.equal(r.opened.length, 2, 'switched back on, it opens again');
});

test('unpaired in Lyne Admin, the device forgets its token and shows a new code', async () => {
  const r = rig({ saved: TOKEN });
  let paired = true;
  r.server.answer = (_m, path) => {
    if (path === '/stations/me') return paired ? { status: 200, body: { kind: 'kiosk', path: '/kiosk/' } } : { status: 401, body: { code: 'station_unpaired' } };
    if (path === '/stations/pair') return { status: 201, body: { code: 'NEW-ONE', secret: 's2', expires_in_seconds: 900 } };
    return { status: 200, body: { status: 'waiting' } };
  };
  r.flow.start();
  await r.advance(0);
  paired = false;
  r.flow.checkNow();
  await r.advance(0);
  assert.equal(r.store.token, null);
  assert.equal(r.last().screen, 'pairing');
  assert.equal(r.last().code, 'NEW-ONE');
});

test('one missed answer keeps the page; two show reconnecting until Lyne answers', async () => {
  const r = rig({ saved: TOKEN });
  let up = true;
  r.server.answer = () => (up ? { status: 200, body: { kind: 'kiosk', path: '/kiosk/' } } : { status: 0, body: null });
  r.flow.start();
  await r.advance(0);
  up = false;
  await r.advance(CHECK_EVERY_MS);
  assert.equal(r.shown.length, 0, 'one miss changes nothing on screen');
  await r.advance(RETRY_FIRST_MS);
  assert.equal(r.last().screen, 'reconnecting');
  up = true;
  await r.advance(RETRY_FIRST_MS * 2);
  assert.equal(r.opened.length, 2, 'back on the network, the kiosk opens again');
});

test('a page that fails to load shows reconnecting, then is opened again', async () => {
  const r = rig({ saved: TOKEN });
  r.server.answer = () => ({ status: 200, body: { kind: 'kiosk', path: '/kiosk/' } });
  r.flow.start();
  await r.advance(0);
  r.flow.pageFailed('ERR_INTERNET_DISCONNECTED (-106)');
  assert.equal(r.last().screen, 'reconnecting');
  await r.advance(RETRY_FIRST_MS);
  assert.equal(r.opened.length, 2);
});

test('an expired code is replaced, and the server being down while pairing is shown', async () => {
  const r = rig();
  let n = 0;
  let down = false;
  r.server.answer = (_m, path) => {
    if (path === '/stations/pair') return down ? { status: 0 } : { status: 201, body: { code: `CODE-${++n}`, secret: 's', expires_in_seconds: 900 } };
    return down ? { status: 0 } : { status: 200, body: { status: 'expired' } };
  };
  r.flow.start();
  await r.advance(0);
  assert.equal(r.last().code, 'CODE-1');
  await r.advance(COLLECT_EVERY_MS);
  assert.equal(r.last().code, 'CODE-2', 'an expired code is replaced at once');
  down = true;
  await r.advance(COLLECT_EVERY_MS);
  assert.equal(r.last().screen, 'pairing');
  assert.equal(r.last().offline, true);
});
