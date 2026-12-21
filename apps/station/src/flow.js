/**
 * What a Lyne Station device shows, and when. No Electron in here, so it can be
 * tested on its own (test/flow.test.js); main.js gives it the network, the
 * token store and the window.
 *
 *   ui(state)       one of this app's own screens (screens/station.js):
 *                   starting | pairing { code, expiresAt, offline } |
 *                   reconnecting { retryAt } | message { title, body }
 *   open(target)    a page from Lyne: { kind: 'kiosk' | 'screen', url }
 *
 * Unpaired, it asks the API for a code (POST /stations/pair) and shows it
 * until a manager enters it in Lyne Admin, checking every few seconds whether
 * the token is ready to collect (POST /stations/pair/collect). Paired, it asks
 * what to show (GET /stations/me) and asks again every minute, so unpairing in
 * Admin sends it back to a code, and two missed answers in a row put up the
 * reconnecting screen until the server answers again.
 */
const COLLECT_EVERY_MS = 3000;
const RETRY_FIRST_MS = 5000;
const RETRY_MAX_MS = 30_000;
const MISSES_BEFORE_RECONNECTING = 2;
const CHECK_EVERY_MS = 60_000;

function createFlow({ config, http, store, ui, open, log = () => {}, version, platform, timers = globalThis, now = Date.now }) {
  let gen = 0;
  let token = store.load(config.api);
  let current = null;
  let name = null;

  /* Every change of course bumps gen; a loop that wakes to a newer gen stops. */
  const sleep = (ms, g) => new Promise((resolve) => timers.setTimeout(resolve, ms)).then(() => g === gen);
  const backoff = (misses) => Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, misses - 1), RETRY_MAX_MS);
  const call = (method, path, body, auth) => http(method, `${config.api}${path}`, { body, token: auth ? token : null });
  const show = (state) => ui({ ...state, name, version });

  function target(station) {
    name = station.name || null;
    if (!station.path) {
      current = null;
      show({ screen: 'message', title: station.kind === 'screen' ? 'This Screen Is Switched Off' : 'Nothing To Show', body: station.message || 'A manager can choose what this device shows in Lyne Admin.' });
      return;
    }
    const url = `${station.kind === 'kiosk' ? config.siteOrigin : config.apiOrigin}${station.path}`;
    if (current?.url === url) return;
    current = { kind: station.kind, url };
    log(`showing ${station.kind} ${station.name || ''}`.trim());
    open(current);
  }

  async function pair() {
    const g = ++gen;
    token = null;
    current = null;
    name = null;
    store.clear();
    show({ screen: 'starting' });
    let misses = 0;
    while (g === gen) {
      const started = await call('POST', '/stations/pair', { platform, app_version: version });
      if (g !== gen) return;
      if (started.status !== 201 || !started.body?.code) {
        misses += 1;
        const wait = backoff(misses);
        show({ screen: 'reconnecting', retryAt: now() + wait, pairing: true });
        if (!await sleep(wait, g)) return;
        continue;
      }
      misses = 0;
      const { code, secret, expires_in_seconds: seconds } = started.body;
      const expiresAt = now() + seconds * 1000;
      let offline = false;
      show({ screen: 'pairing', code, expiresAt });
      while (now() < expiresAt) {
        if (!await sleep(COLLECT_EVERY_MS, g)) return;
        const asked = await call('POST', '/stations/pair/collect', { secret });
        if (g !== gen) return;
        const reached = asked.status > 0 && asked.status < 500;
        if (reached === offline) {
          offline = !reached;
          show({ screen: 'pairing', code, expiresAt, offline });
        }
        if (asked.body?.status === 'expired') break;
        if (asked.body?.status === 'paired' && asked.body.token) {
          token = asked.body.token;
          store.save(config.api, token);
          log('paired');
          target(asked.body.station);
          return watch(g, CHECK_EVERY_MS);
        }
      }
    }
  }

  /* Paired: what to show, now (or after firstDelay) and every minute after. */
  async function watch(g, firstDelay = 0) {
    let misses = 0;
    let delay = firstDelay;
    while (g === gen) {
      if (delay && !await sleep(delay, g)) return;
      const me = await call('GET', '/stations/me', null, true);
      if (g !== gen) return;
      if (me.status === 401) { log('unpaired in Lyne Admin'); pair(); return; }
      if (me.status === 200 && me.body) {
        misses = 0;
        target(me.body);
        delay = CHECK_EVERY_MS;
        continue;
      }
      misses += 1;
      if (misses >= MISSES_BEFORE_RECONNECTING || !current) {
        delay = backoff(misses);
        current = null;
        show({ screen: 'reconnecting', retryAt: now() + delay });
      } else {
        delay = RETRY_FIRST_MS;
      }
    }
  }

  return {
    start() { if (token) watch(++gen); else pair(); },
    /** The page did not load, or its process died: show reconnecting, then try again. */
    pageFailed(reason) {
      log(`page failed: ${reason}`);
      const g = ++gen;
      current = null;
      const retryAt = now() + RETRY_FIRST_MS;
      show({ screen: 'reconnecting', retryAt });
      sleep(RETRY_FIRST_MS, g).then((still) => { if (still) watch(g); });
    },
    /** The kiosk page was told it is no longer paired: ask now rather than in a minute. */
    checkNow() { if (token) watch(++gen); },
    isPaired: () => Boolean(token),
    token: () => token,
    current: () => current,
  };
}

module.exports = { createFlow, COLLECT_EVERY_MS, RETRY_FIRST_MS, CHECK_EVERY_MS };
