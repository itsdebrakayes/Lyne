require('dotenv').config();

/* Sentry goes first, before express and before any route module is required,
   so that a crash while the app is still wiring itself up is still reported.
   It reads SENTRY_DSN; with no DSN this call returns immediately and nothing
   is installed, so a box without one behaves exactly as it did before.

   Note for when a DSN IS set: @sentry/node's default integrations install
   handlers for uncaughtException and unhandledRejection, and the uncaught
   handler keeps Node's own behaviour of terminating afterwards. That is the
   right outcome — a process in an unknown state should be replaced, and both
   compose files already say `restart: unless-stopped`. */
const { initMonitoring, captureServerError } = require('./lib/monitoring');
initMonitoring({ service: 'api' });

const express     = require('express');
const cors        = require('cors');
const helmet      = require('helmet');
const compression = require('compression');
const morgan      = require('morgan');

const {
  profileSyncLimiter,
  queueJoinLimiter,
  publicQueueLimiter,
  displayLimiter,
  displayProbeLimiter,
  stationPairLimiter,
  stationCollectLimiter,
  stationMeLimiter,
  sessionLookupLimiter,
  listFeedLimiter,
  paymentLimiter,
  generalLimiter,
} = require('./middleware/rateLimiter');
const { refreshAnalyticsSummaries } = require('./jobs/refreshAnalytics');

const app = express();

/* Who is the caller, when somebody else forwarded the request?
 *
 * Every rate limit in this app counts per `req.ip`. With no trust-proxy
 * setting Express reports the socket address, which behind a reverse proxy is
 * the PROXY on every request — so the whole platform shares one bucket and the
 * first ten sign-ins of any fifteen minutes lock everybody else out. Invisible
 * locally, total on the day we host.
 *
 * The obvious fix is the dangerous one. `trust proxy: true` tells Express to
 * believe the entire X-Forwarded-For chain, including the part the client
 * wrote, so anyone can rotate a header and get an unlimited number of buckets.
 * That does not weaken the limiter, it removes it — strictly worse than the
 * bug it fixes. express-rate-limit refuses that combination for this reason.
 *
 * So it is configured, never guessed, and the default is the safe one:
 *
 *   unset        no proxy — trust the socket. Correct for local and for
 *                anything exposed directly. This is the current behaviour.
 *   a number     count that many hops back from our own server. One reverse
 *                proxy (nginx, Caddy, a load balancer) is 1. Cloudflare in
 *                front of nginx is 2. Count the hops YOU control.
 *   addresses    a comma-separated list of proxy IPs or CIDR ranges to trust,
 *                when the hop count varies.
 *
 * Getting the number too high is the same failure as `true` for those hops, so
 * when in doubt set it to 1 (a development server has /api/debug/client-ip to check).
 */
const trustProxy = (process.env.TRUST_PROXY || '').trim();
if (trustProxy) {
  if (/^\d+$/.test(trustProxy)) {
    app.set('trust proxy', Number(trustProxy));
  } else if (trustProxy === 'false') {
    app.set('trust proxy', false);
  } else if (trustProxy === 'true') {
    /* Allowed only because someone may genuinely need it on a closed network,
       and refusing outright would get it worked around less visibly. It is
       still wrong on the public internet, and it says so on every boot. */
    console.warn(
      '[security] TRUST_PROXY=true trusts a client-supplied X-Forwarded-For, '
      + 'which lets any caller pick their own rate-limit bucket. Set it to the '
      + 'number of proxies in front of this server instead.');
    app.set('trust proxy', true);
  } else {
    // A list of proxy addresses / CIDRs.
    app.set('trust proxy', trustProxy.split(',').map(s => s.trim()).filter(Boolean));
  }
}

const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

/* Falling open is gated on an EXPLICIT development declaration, never on
   "not production".

   `NODE_ENV !== 'production'` is a negative test, and it passes for every way
   the variable can be wrong in a real deployment: unset, empty string, 'prod',
   'Production', or a typo. Any one of those combined with an unset
   ALLOWED_ORIGINS served every browser origin on earth — with
   `credentials: true`, so the browser would attach the session too. The
   failure was silent, because the app it was serving worked fine.

   Requiring the positive statement means a misconfigured environment fails
   closed: unknown NODE_ENV + empty allowlist now rejects browser origins
   rather than trusting them. */
class CorsError extends Error {
  constructor(origin) {
    super('Origin not allowed by CORS.');
    this.name = 'CorsError';
    this.origin = origin;
  }
}

const isDevelopment = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

if (!isDevelopment && allowedOrigins.length === 0) {
  console.warn(
    '[CORS] No ALLOWED_ORIGINS set and NODE_ENV is not development/test '
    + `(NODE_ENV=${JSON.stringify(process.env.NODE_ENV)}). Every browser origin `
    + 'will be rejected — native mobile clients still work, but the admin app '
    + 'and website will not. Set ALLOWED_ORIGINS to a comma-separated list.'
  );
}

// Security & performance middleware
app.use(helmet());
app.use(compression());
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
const corsCheck = cors({
  origin(origin, callback) {
    // Native mobile clients do not send a browser Origin header.
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (isDevelopment && allowedOrigins.length === 0) return callback(null, true);
    return callback(new CorsError(origin));
  },
  credentials: true,
  // So the admin app can read the file name of a download (the organisation export).
  exposedHeaders: ['Content-Disposition'],
});
/* The lobby screen's own files (routes/display.js: its page, script, logo and
   typeface) are public and carry no credentials. A browser fetches a typeface
   in CORS mode even from the page's own address, so this check refused a
   screen its own font. Everything else, the screen's data feed included, is
   checked as before. */
app.use((req, res, next) => (req.path.startsWith('/display/') ? next() : corsCheck(req, res, next)));

/* A rejected origin is a CLIENT error, and it has to say so.
   `cors` surfaces a refusal by handing an Error to next(), which fell through
   to the generic handler and came back 500. That is wrong twice: it reports our
   own correct security decision as a server fault, and at deploy time a missing
   ALLOWED_ORIGINS entry looks like the API is crashing rather than like the
   config problem it actually is. Registered here, immediately after the mount,
   so it catches the refusal before anything else sees it. */
app.use((err, req, res, next) => {
  if (err instanceof CorsError) {
    console.warn(`[CORS] rejected origin ${err.origin}`);
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  return next(err);
});

// Stripe webhook needs the RAW body for signature verification — mount it
// before express.json() so the parser doesn't consume the body.
const { router: paymentsRouter, webhookHandler } = require('./routes/payments');
/* Purchases are switched off for the free release (lib/premium.js
   PAYMENTS_ENABLED). requirePayments answers 404 { available: false } before
   any database, store or billing credential is touched — on the webhook, on
   /api/iap and on every /api/payments route. */
const { requirePayments } = require('./lib/premium');
app.post('/api/payments/webhook', requirePayments, express.raw({ type: 'application/json' }), webhookHandler);

/* A court's list, sent by its own connector or dropped in by a registrar
   (migration 056). A week's list is bigger than any ordinary request, so these
   two routes have their own body limits, parsed here before the general parser. */
const listFeed = require('./routes/listFeed');
app.post('/api/list-feed/lists', listFeedLimiter, express.json({ limit: '12mb' }), listFeed.receive);
app.post('/api/list-feed/upload', listFeedLimiter, ...listFeed.upload);
/* And what the courtroom clerks recorded, collected by the same connector and
   confirmed once the court's own system has it (migration 058). */
const courtRecord = require('./routes/courtRecord');
app.post('/api/list-feed/records/collect', listFeedLimiter, express.json({ limit: '16kb' }), courtRecord.collect);
app.post('/api/list-feed/records/received', listFeedLimiter, express.json({ limit: '256kb' }), courtRecord.received);

// Body parsing
app.use(express.json({ limit: '1mb' }));

/* Lobby "Now Serving" screens (migration 052): a page and a data feed reached
   by a private link, mounted BEFORE the general limiter because a hall full of
   televisions shares one address with the staff (see displayLimiter). */
const display = require('./routes/display');
app.use('/display',     displayProbeLimiter, display.pages);
app.get('/api/display/:token', displayProbeLimiter, displayLimiter);
app.use('/api/display', display.feed);

/* Lyne Station devices before they are paired, and asking what to show once
   they are (routes/stations.js). Their own limits, like the screens above. */
const stations = require('./routes/stations');
app.post('/api/stations/pair',         stationPairLimiter);
app.post('/api/stations/pair/collect', stationCollectLimiter);
app.get('/api/stations/me',            stationMeLimiter);
app.use('/api/stations',               stations.device);

// Global rate limiter
app.use(generalLimiter);

// Routes with per-endpoint rate limits
/* sync-user is limited inside routes/auth.js now, after requireAuth, so the
   budget is per person rather than per address — see profileSyncLimiter. */
app.use('/api/auth/mfa',       require('./routes/mfa'));
app.use('/api/auth',           require('./routes/auth'));
app.use('/api/app',            require('./routes/appVersion'));

app.use('/api/businesses',     require('./routes/businesses'));
app.use('/api/branches',       require('./routes/branches'));
app.use('/api/services',       require('./routes/services'));

// Public queue status — higher rate limit for polling
app.use('/api/queues/live',    publicQueueLimiter);
app.use('/api/queues',         require('./routes/queues'));

// Queue join — stricter rate limit on joining only. Staff serve operations
// (status updates, reorder, skip) run on the same router and must not be
// throttled by the customer join limit.
/* queueJoinLimiter now sits inside routes/tickets.js, after requireAuth —
   see actorOrIp in middleware/rateLimiter.js for why it has to. */
app.use('/api/tickets',        require('./routes/tickets'));

// Scheduled sessions — a queue you had to be entitled to join. The /public
// half takes no token at all (a motorist under a court deadline will not create
// an account first), so the two write paths that an anonymous caller can reach
// carry their own limiter: eligibility because it answers "does this reference
// exist", register because it consumes a capped place.
app.post('/api/sessions/public/:id/eligibility', sessionLookupLimiter);
app.post('/api/sessions/public/:id/register',    sessionLookupLimiter);
app.use('/api/sessions',       require('./routes/sessions'));
app.use('/api/list-feed/records', courtRecord.router);
app.use('/api/list-feed',      listFeed);
app.use('/api/hearings',       require('./routes/hearings'));

app.use('/api/staff',          require('./routes/staff'));
app.use('/api/assignments',    require('./routes/assignments'));
app.use('/api/counters',       require('./routes/counters'));
app.use('/api/lines',          require('./routes/lines'));
app.use('/api/analytics',      require('./routes/analytics'));
app.use('/api/targets',        require('./routes/targets'));
app.use('/api/settings',       require('./routes/settings'));
app.use('/api/predictions',    require('./routes/predictions'));
app.use('/api/pipeline',       require('./routes/pipeline'));
app.use('/api/notifications',  require('./routes/notifications'));
app.use('/api/closures',       require('./routes/closures'));
app.use('/api/case-watch',     require('./routes/caseWatch'));
app.use('/api/watch-lists',    require('./routes/watchLists'));
app.use('/api/sms',            require('./routes/sms'));
app.use('/api/history',        require('./routes/history'));
app.use('/api/iap',            requirePayments, require('./routes/iap'));
app.use('/api/saved',          require('./routes/saved'));
app.use('/api/travel',         require('./routes/travel'));
/* Premium, and gated inside the router — a branch can also refuse it. */
app.use('/api/line-helper',    require('./routes/line-helper'));
/* Card testing goes straight at create-intent, so the limiter is mounted on
   the write path only — the webhook above is Stripe calling us and is verified
   by signature, and GET /methods is a customer reading their own cards. */
/* Public and unauthenticated by necessity — the website has no session yet when
   it asks. That makes it an oracle worth capping: without a limit it is a place
   to grind forged handoff tokens. */
app.post('/api/payments/portal/verify', sessionLookupLimiter);
/* paymentLimiter likewise moved into routes/payments.js, after requireAuth. */
app.use('/api/payments',       requirePayments, paymentsRouter);

/* /api/ocr was removed on 11 November 2026. It stored every scanned
   document's TRN, national ID and passport number on the server, unmasked,
   while the apps already read documents on the phone and keep the numbers
   there. Migration 050 drops the table it wrote to. Do not bring it back:
   identification numbers do not leave the customer's device. */

// Audit log — internal read access for managers/executives
app.use('/api/audit',          require('./routes/audit'));
/* An executive's full copy of their own organisation's records (CSV in a zip). */
app.use('/api/export',         require('./routes/orgExport'));
app.use('/api/records',        require('./routes/records'));
app.use('/api/displays',       display.manage);
app.use('/api/stations',       stations.manage);

// Staff invite — invite-code-based staff onboarding (no self-registration)
app.use('/api/staff-invite',   require('./routes/staff-invite'));

// SSE — live queue updates (no auth for public stream; staff stream auth handled in route)
/* /api/sse is gone. GET /api/sse/queue/:queue_id took no token at all and
   streamed every ticket in a queue plus the queue's service and branch names to
   anyone who could guess or observe a queue id. Its own docblock claimed
   "ticket_id is used as a lightweight access token"; no ticket_id appeared
   anywhere in the handler. Nothing in this repo consumed it, or the
   authenticated staff stream beside it — "unused" only ever described OUR
   clients, not an attacker's. */

// Health check
app.get('/health', (_req, res) => res.json({
  status:    'ok',
  service:   'lyne-backend',
  timestamp: new Date().toISOString(),
  uptime:    Math.round(process.uptime()),
}));

/* Is TRUST_PROXY set correctly? Ask from outside, on a development server only.
 *
 * A wrong hop count fails silently in both directions, so this returns the
 * address the rate limiters count against. It is never mounted where
 * NODE_ENV=production: a public address that echoes the caller's IP is noise
 * in a security review and tells an attacker how the proxy is set up. On
 * production, the IP column of a fresh audit_logs row answers the same question. */
if (isDevelopment) {
  app.get('/api/debug/client-ip', (req, res) => res.json({
    client_ip: req.ip,
    trust_proxy: app.get('trust proxy') ?? false,
  }));
}

// 404 handler
app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }));

// Error handler
app.use((err, req, res, _next) => {
  console.error('[ERROR]', err.message || err);
  const status = err.status || 500;

  /* Only 5xx reaches Sentry — captureServerError enforces that, and the CORS
     refusal above never gets here anyway because it answers 403 itself. A 4xx
     is the system correctly saying no, and alerting on it buries the one real
     500 in a feed nobody reads. */
  captureServerError(err, req);

  res.status(status).json({
    error: process.env.NODE_ENV === 'production'
      ? 'Internal server error.'
      : (err.message || 'Internal server error.'),
  });
});

require('./lib/fieldCrypto').assertReady();

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`LYNE backend running on port ${PORT} [${process.env.NODE_ENV || 'development'}]`);
  /* With several workers (src/cluster.js) the primary names the one that runs
     the timed jobs; a single process runs them itself. */
  if (require('cluster').isWorker) {
    process.once('message', (m) => { if (m === 'lyne:run-jobs') startJobs(); });
  } else {
    startJobs();
  }
});

function startJobs() {
  // Analytics summaries refresh EVERY 2 HOURS. The dashboards tell users
  // "numbers recalculate automatically every 2 hours", so this must actually be
  // true — it previously ran once daily at 01:00, making that claim false.
  const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

  const runRefresh = (why) =>
    refreshAnalyticsSummaries()
      .then(() => console.log(`[Analytics] Refresh complete (${why}).`))
      .catch(err => console.error(`[Analytics] Refresh failed (${why}):`, err.message));

  // ── Demo boxes only: keep the seeded demo day current ─────────────────────
  // Queues are per-day BY DESIGN (the app looks for queue_date = CURDATE()), so
  // demo data seeded yesterday leaves every live screen closed and empty today —
  // customers cannot join and the line-staff board reads 0. Re-seed just after
  // midnight so a demo box is always showing "today".
  //
  // Double-gated: an explicit opt-in flag AND a hard refusal in production,
  // because this writes demo businesses, branches, staff and tickets.
  const demoRefreshEnabled =
    process.env.ALLOW_DEMO_DATA_REFRESH === 'true' && process.env.NODE_ENV !== 'production';

  // The re-seed script ships on the demo branch only — production builds strip
  // it. Loading it lazily AND tolerating its absence means a production box
  // that somehow has the flag set logs a line and carries on serving, instead
  // of dying at boot on MODULE_NOT_FOUND.
  const runDemoSeed = (why) => {
    let refreshDemoData;
    try {
      ({ refreshDemoData } = require('../scripts/refresh-demo-data'));
    } catch {
      console.warn('[Demo] Re-seed requested but this build has no demo data. Skipping.');
      return Promise.resolve();
    }
    return refreshDemoData()
      .then((n) => console.log(`[Demo] Re-seeded the demo day (${why}) — ${n} statements.`))
      .catch((err) => console.error(`[Demo] Re-seed failed (${why}):`, err.message));
  };

  // Re-seed BEFORE analytics, never alongside it: the two touch the same tables,
  // and running them concurrently deadlocks. Sequencing is also the correct
  // order — the summaries should be built from the freshly re-dated day.
  const bootstrap = (why) =>
    (demoRefreshEnabled ? runDemoSeed(why) : Promise.resolve()).then(() => runRefresh(why));

  // Refresh once on boot so a freshly started/deployed server is never stale.
  bootstrap('startup');

  // Then align to the next even hour so runs land at predictable clock times
  // (00:00, 02:00, 04:00 …) instead of drifting from whenever the process began.
  const now = new Date();
  const nextEvenHour = new Date(now);
  nextEvenHour.setMinutes(0, 0, 0);
  nextEvenHour.setHours(nextEvenHour.getHours() + 1);
  if (nextEvenHour.getHours() % 2 !== 0) nextEvenHour.setHours(nextEvenHour.getHours() + 1);
  const msUntilAligned = nextEvenHour - now;

  /* bootstrap, not runRefresh — on a demo box the tickets must be re-dated on
     this cadence too, not only at 00:05.
     The seeds stamp joined_at as NOW() minus a few minutes, so a box that came
     up at 11am was, by 20:46, showing a line whose oldest arrival had been
     "waiting" for ten hours: 604-minute waits on the manager screen and "9h
     32m since the last call" on the counter. The data was not corrupt — it was
     just old, and nothing re-dated it between midnights. bootstrap() already
     sequences seed-then-analytics (they deadlock if run together) and degrades
     to runRefresh alone when demo refresh is off, so production is unchanged. */
  setTimeout(() => {
    bootstrap('scheduled');
    setInterval(() => bootstrap('scheduled'), TWO_HOURS_MS);
  }, msUntilAligned);

  console.log(
    `[Analytics] Refreshing every 2 hours; next aligned run at ${nextEvenHour.toTimeString().slice(0, 5)} `
    + `(in ${Math.round(msUntilAligned / 60000)} minutes).`
  );

  if (demoRefreshEnabled) {
    // Roll the demo day over just after midnight, then rebuild the summaries so
    // the dashboards open on the new day already populated.
    const justAfterMidnight = new Date();
    justAfterMidnight.setHours(24, 5, 0, 0); // 00:05 tomorrow
    const msUntilMidnight = justAfterMidnight - new Date();

    setTimeout(() => {
      bootstrap('daily');
      setInterval(() => bootstrap('daily'), 24 * 60 * 60 * 1000);
    }, msUntilMidnight);

    console.log(`[Demo] Daily re-seed scheduled for 00:05 (in ${Math.round(msUntilMidnight / 60000)} minutes).`);
  } else if (process.env.NODE_ENV !== 'production') {
    console.log('[Demo] Daily re-seed is OFF (set ALLOW_DEMO_DATA_REFRESH=true on a demo box to enable).');
  }

  // ── Close off the lines after each branch shuts ───────────────────────────
  // Runs every 15 minutes rather than nightly: branches close at their own
  // local times, and each should be tidied shortly after its own grace window
  // instead of waiting for some global small-hours pass. Cheap query, indexed.
  const { runTicketExpiry, GRACE_MINUTES } = require('./jobs/expireStaleTickets');
  const expire = (why) =>
    runTicketExpiry()
      .then((out) => {
        if (!out.enabled) return;
        if (out.cancelled || out.noShow || out.unfinished) {
          console.log(
            `[TicketExpiry] Closed out (${why}) — ${out.cancelled} never called, `
            + `${out.noShow} called but absent, ${out.unfinished} left unfinished at a counter.`
          );
        }
        // Still surfaced by name: a clerk repeatedly leaving people open at a
        // counter is a floor problem, and the sweep closing the tickets does
        // not make it stop happening. Reported AND closed, rather than reported
        // and left to pile up across days.
        if (out.stuckInService) {
          console.warn(
            `[TicketExpiry] ${out.stuckInService} ticket(s) were still IN SERVICE past closing at: `
            + `${out.stuckBranches.join(', ')} — a clerk did not finish them.`
          );
        }
      })
      .catch((err) => console.error(`[TicketExpiry] Failed (${why}):`, err.message));

  expire('startup');
  setInterval(() => expire('interval'), 15 * 60 * 1000);

  /* A watch list's morning note, once per list per sitting day after 8:00 AM
     (utils/watchAlerts.js). The list remembers the day it was sent. */
  const { runMorningNotes } = require('./utils/watchAlerts');
  setInterval(() => runMorningNotes(), 10 * 60 * 1000);

  /* A matter that was adjourned, now on a published list: its people go on that
     sitting and are told (utils/nextDates.js). Each is claimed once. */
  const { runNextDates } = require('./utils/nextDates');
  setInterval(() => runNextDates().catch((err) => console.error('next dates:', err.message)), 5 * 60 * 1000);

  /* The day-before reminder for a court date, from 4 PM, once per registration
     (utils/courtReminders.js, reminded_at). */
  const { runCourtReminders } = require('./utils/courtReminders');
  setInterval(() => runCourtReminders().catch((err) => console.error('court reminders:', err.message)), 10 * 60 * 1000);

  /* ── Line Helper ──
     A MINUTE tick, not fifteen. The whole promise of the feature is joining at
     the moment that was agreed, and a quarter-hour of slack would put somebody
     in the line fifteen minutes late for a slot they planned their morning
     around. Both halves of the tick are idempotent and claim their rows with a
     conditional UPDATE, so overlapping runs cannot double-join anybody. */
  const { runLineHelperTick } = require('./jobs/lineHelper');
  const helperTick = () => runLineHelperTick()
    .catch((err) => console.error('[LineHelper] tick failed:', err.message));
  helperTick();
  setInterval(helperTick, 60 * 1000);
  console.log('[LineHelper] Active; joining on the minute and yielding called-but-absent places.');

  /* ── App Review simulator ──
     OFF unless REVIEW_SIMULATOR=true. Plays the counter's part for the
     fictional review organisation only, so a reviewer sees a line move before
     any real organisation is live. See jobs/reviewSimulator.js. */
  // Also runs for the showcase organisations alone (REVIEW_SHOWCASE_IDS), so
  // turning App Review mode off after approval leaves the examples moving.
  const { runReviewSimulatorTick, settings: reviewSimSettings, organisations: simOrganisations, configured: simConfigured } = require('./jobs/reviewSimulator');
  if (simConfigured(reviewSimSettings())) {
    const simTick = () => runReviewSimulatorTick()
      .catch((err) => console.error('[ReviewSimulator] tick failed:', err.message));
    simTick();
    setInterval(simTick, 15 * 1000);
    const sim = reviewSimSettings();
    console.log(`[ReviewSimulator] ACTIVE for ${simOrganisations(sim).join(', ')}${sim.enabled ? ` (review account ${sim.email})` : ' (showcase only)'}.`);
    if (sim.demoIds.length) {
      console.log(`[ReviewSimulator] Demo window for ${sim.demoIds.join(', ')}: ${sim.demoFrom && sim.demoUntil ? `${new Date(sim.demoFrom).toISOString()} to ${new Date(sim.demoUntil).toISOString()}` : 'NOT SET (DEMO_FROM and DEMO_UNTIL are both needed), so it stays off'}${sim.demoFrontAt ? `; first in line at the front ${new Date(sim.demoFrontAt).toISOString()}, ${sim.demoDepth} ahead, one every ${sim.demoStepMinutes} min` : ''}.`);
    }
  }
  console.log(
    `[TicketExpiry] ${process.env.TICKET_EXPIRY_ENABLED === 'false' ? 'DISABLED' : 'Active'}; `
    + `tickets close ${GRACE_MINUTES} min after each branch's closing time.`
  );

  // ── Retention sweep ───────────────────────────────────────────────────────
  // The Privacy Policy publishes retention periods; this is what makes them
  // true. Runs at 03:00, away from the midnight demo re-seed and the even-hour
  // analytics runs so three jobs never contend for the same tables.
  //
  // Defaults to DRY RUN: a fresh deployment reports what it would remove and
  // removes nothing until RETENTION_ENABLED=true is set deliberately.
  const { runRetentionSweep } = require('./jobs/retention');
  const sweep = (why) =>
    runRetentionSweep()
      .then((out) => {
        if (out.dryRun) return;
        const total = out.results.reduce((sum, r) => sum + r.rows, 0);
        console.log(`[Retention] Enforced (${why}) — ${total} rows.`);
      })
      .catch((err) => console.error(`[Retention] Sweep failed (${why}):`, err.message));

  // Once on boot so the first log line tells you where you stand.
  sweep('startup');

  const nextThreeAM = new Date();
  nextThreeAM.setHours(3, 0, 0, 0);
  if (nextThreeAM <= new Date()) nextThreeAM.setDate(nextThreeAM.getDate() + 1);
  const msUntilThree = nextThreeAM - new Date();

  setTimeout(() => {
    sweep('daily');
    setInterval(() => sweep('daily'), 24 * 60 * 60 * 1000);
  }, msUntilThree);

  console.log(
    `[Retention] ${process.env.RETENTION_ENABLED === 'true' ? 'ENFORCING' : 'Dry run'}; `
    + `next sweep at 03:00 (in ${Math.round(msUntilThree / 60000)} minutes).`
  );
}
