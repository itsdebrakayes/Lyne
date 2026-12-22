/**
 * rateLimiter.js — Rate limiting middleware for LYNE backend
 *
 * Applies per-endpoint rate limits to prevent abuse of public-facing
 * and sensitive endpoints. Uses express-rate-limit.
 *
 * Limits applied ("per person" falls back to the address for nobody signed in):
 *   - General API:         1000 requests per 15 minutes per person or paired device
 *   - Queue join:          20 per 15 minutes per person
 *   - Booking a place:     20 per 15 minutes per person, 60 per address signed out
 *   - OCR scan/upload:     5 per 15 minutes per person
 *   - Public queue status: 60 per minute per address
 *   - Lobby screens:       40 per minute per screen link
 */
const cluster = require('cluster');
const rateLimit = require('express-rate-limit');
const { ClusterMemoryStoreWorker } = require('@express-rate-limit/cluster-memory-store');
const { callerKey } = require('./auth');

/* Every limit here goes through this, so it counts once across all the API's
   workers (src/cluster.js keeps the shared counts in the primary process). A
   limiter with the library's own store would count per worker, and the day a
   second worker started its limit would silently double. One process alone
   keeps the library's in-memory store. */
function limiter(name, options) {
  if (!cluster.isWorker) return rateLimit(options);
  /* Each shared store listens on the worker's channel to the primary: one listener per limiter, on purpose. */
  cluster.worker.setMaxListeners(cluster.worker.getMaxListeners() + 1);
  return rateLimit({ ...options, store: new ClusterMemoryStoreWorker({ prefix: name }) });
}

/* SCALING — see docs/SCALING.md §2 before changing any of this.
 *
 * Two known limitations, both deliberate, both fine on one machine:
 *
 *   1. These are FIXED WINDOW counters, so a caller can spend a full window in
 *      its last second and a fresh one immediately after. A TOKEN BUCKET
 *      refills continuously and removes that entirely. Worth adopting when a
 *      limit guards real money — paymentLimiter first, where the boundary turns
 *      ten card attempts an hour into twenty.
 *
 *   2. The counts are held in memory on ONE machine: shared by that machine's
 *      API workers (limiter() below), but not by a second machine. The day a
 *      second droplet serves the API, every limit here doubles; move to a
 *      store both can reach (rate-limit-redis) in the same change.
 */

/**
 * Who a limit counts against.
 *
 * The default in express-rate-limit is the client IP, and for an anonymous
 * endpoint that is the only honest answer. For an AUTHENTICATED one it is the
 * wrong answer here, and the reason is specific to where this runs.
 *
 * Jamaica's mobile networks put large numbers of subscribers behind
 * carrier-grade NAT, so thousands of Digicel or Flow customers can share one
 * public address. An agency office is the same shape: every counter, every
 * clerk and every customer on the branch wifi leaves through a single IP. Key a
 * 20-per-15-minutes join limit on that and the twenty-first person at Half Way
 * Tree is told they are doing it too often, for something twenty strangers did.
 * It reads as the app being broken, which is the worst kind of bug — nobody
 * reports it, they just stop using it.
 *
 * So: count against the signed-in person when we know who they are, and fall
 * back to the address when we do not.
 *
 * Two things keep this from being a hole. A limiter using this key is mounted
 * AFTER requireAuth, so the identity is one Supabase has already verified —
 * never a header the caller can choose. And generalLimiter still applies
 * per-IP across the whole API, so an address cannot exceed its overall ceiling
 * by signing in as several people; it only stops innocent neighbours sharing
 * one person's budget for a specific action.
 */
function actorOrIp(req) {
  const actor = req.dbUser?.id || req.dbStaff?.id || (req.station ? `station:${req.station.id}` : null);
  /* `req.ip` is what this library uses by default, so the anonymous path here
     behaves exactly as it did before this key existed. */
  return actor ? `actor:${actor}` : `ip:${req.ip}`;
}

/* One knob, and it is deliberately narrow.
   The end-to-end suite signs in far more often in fifteen minutes than any
   person would, so it exhausts the auth budget partway through a run and the
   rest of the file fails on a 429 that looks exactly like a broken login. That
   is the suite's problem to solve, not a reason to loosen what ships: the
   default below is the shipped value, and only an explicit env var in a local
   test run changes it. Nothing sets this in production. */
const AUTH_MAX = Number(process.env.AUTH_RATE_LIMIT_MAX) || 10;

// ── Login / Signup ────────────────────────────────────────────
/* NOTHING MOUNTS THIS, and that is correct — do not "fix" it by finding
   something to attach it to. This API has no password endpoint: sign-in happens
   against Supabase from the client, so the credential-stuffing surface is
   Supabase's and is rate limited there. Every route under /api/auth sits behind
   requireAuth and has already proved a valid token.

   It is kept, exported and unused because the moment a real credential endpoint
   is added here — an organisation SSO callback, a staff PIN, a password reset
   that we own — this is the shape it needs: a tight per-ADDRESS budget, because
   before sign-in there is no actor to key on and the address is all there is.
   That is also exactly why it was wrong on sync-user. */
const authLimiter = limiter('auth', {
  windowMs:         15 * 60 * 1000, // 15 minutes
  max:              AUTH_MAX,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many authentication attempts. Please try again in 15 minutes.' },
});

// ── Profile sync ──────────────────────────────────────────────
/* /api/auth/sync-user is NOT a credential endpoint and must not be limited
   like one. It sits behind requireAuth, so reaching it already required a
   valid Supabase token — there is nothing here to brute force. It was sharing
   authLimiter's ten-per-fifteen-minutes, which is the right shape for a login
   form and the wrong shape for this: the app calls it on every launch, so the
   eleventh launch returned 429, and the mobile client treated that as the
   server refusing the identity and signed the person out.

   The client no longer draws that conclusion (see isTransient in
   apiClient.ts), but the limit was wrong on its own terms. Keyed by the
   signed-in person rather than the address, because a branch wifi is one
   address for everybody in the building — the same reason the other
   authenticated limiters moved. */
const profileSyncLimiter = limiter('profile-sync', {
  windowMs:         15 * 60 * 1000,
  max:              60,
  keyGenerator:     actorOrIp,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many profile syncs. Please try again shortly.' },
});

// ── Queue join ────────────────────────────────────────────────
const queueJoinLimiter = limiter('queue-join', {
  keyGenerator:     actorOrIp,
  windowMs:         15 * 60 * 1000,
  max:              20,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many queue join requests. Please try again in 15 minutes.' },
});

/* Each booking sends a text or an email to whatever contact it carries, so an
   unlimited one is a way to write to strangers. Mounted after optionalAuth. */
const bookingLimiter = limiter('booking', {
  keyGenerator:     actorOrIp,
  windowMs:         15 * 60 * 1000,
  max:              (req) => (req.dbUser?.id || req.dbStaff?.id ? 20 : 60),
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many bookings at once. Please try again in 15 minutes.' },
});

// ── OCR scan / upload ─────────────────────────────────────────
const ocrLimiter = limiter('ocr', {
  keyGenerator:     actorOrIp,
  windowMs:         15 * 60 * 1000,
  max:              5,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many OCR scan requests. Please try again in 15 minutes.' },
});

// ── Public queue status ───────────────────────────────────────
const publicQueueLimiter = limiter('public-queue', {
  windowMs:         60 * 1000, // 1 minute
  max:              60,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many queue status requests. Please slow down.' },
});

// ── Lobby display screens ─────────────────────────────────────
// Every television in a hall shares the branch's one public address, and each
// asks every five seconds (12 a minute). Counting them against the general
// limit would let a row of screens use up the address's budget and lock the
// staff beside them out of the admin app. So a screen is counted on its own,
// per link per address, and these routes are mounted before the general limit.
const displayLimiter = limiter('display', {
  keyGenerator:     (req) => `display:${req.ip}:${String(req.params?.token || req.path).slice(0, 64)}`,
  windowMs:         60 * 1000,
  max:              40,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'This screen is asking too often.' },
});
// Guessing links: an address that asks for many DIFFERENT screens is not a screen.
const displayProbeLimiter = limiter('display-probe', {
  windowMs:         5 * 60 * 1000,
  max:              600,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many requests.' },
});

// ── General API fallback ──────────────────────────────────────
// The admin dashboards legitimately poll ~15 analytics endpoints on a 60s
// refresh cycle (~15 req/min at idle, more while navigating), so the ceiling
// must clear that comfortably while still stopping real abuse/scraping.
// ── Payment intents ───────────────────────────────────────────────────────
// POST /api/payments/create-intent used to sit behind nothing but the global
// 1000-per-15-minutes ceiling, which is a card-testing budget, not a limit: a
// script can validate stolen cards against a real Stripe account all day inside
// it. The cost lands on us as failed-payment fees and, eventually, as Stripe
// questioning the account.
//
// A person subscribes once. Ten attempts an hour is already generous for
// somebody genuinely fighting a declined card, and it takes card testing from
// "free" to "pointless".
const paymentLimiter = limiter('payment', {
  keyGenerator:     actorOrIp,
  windowMs:        60 * 60 * 1000,
  max:             10,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many payment attempts. Please try again later.' },
});

/* Per signed-in person or paired device, and per address only for callers who
   are neither. It was per address alone, and one phone watching its ticket asks
   about 470 times in fifteen minutes, so three people on a courthouse wifi or
   one carrier's NAT used up the whole address and everyone behind it was
   refused (load test, 21 Dec 2026). The identity is proven before it is used
   (identify() in middleware/auth.js checks the token's signature), so a caller
   cannot choose their own bucket by sending a made-up header. */
const GENERAL_MAX = Number(process.env.RATE_LIMIT_MAX) || 1000;
const generalLimiter = limiter('general', {
  windowMs:         15 * 60 * 1000,
  max:              GENERAL_MAX,
  keyGenerator:     async (req) => (await callerKey(req)) || `ip:${req.ip}`,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many requests. Please try again later.' },
});

// ── Session eligibility portal ────────────────────────────────
// POST /api/sessions/public/:id/eligibility answers "is this reference listed
// today", from an UNAUTHENTICATED browser. That is an enumeration oracle by
// nature: given enough attempts it confirms which ticket numbers exist. The
// second factor raises the cost per guess; this caps the number of guesses.
//
// 15 in 15 minutes is deliberately tight. The honest user checks once, maybe
// mistypes twice, then registers. Nobody legitimately needs a sixteenth attempt,
// and a court's own staff use the authenticated staff route, not this one.
const sessionLookupLimiter = limiter('session-lookup', {
  windowMs:         15 * 60 * 1000,
  max:              15,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many lookup attempts. Please wait 15 minutes, or contact the office directly.' },
});

/* Opening an invite link and setting a password. A whole registry may do it on one
   morning from one office address, so this is roomy; the code itself is 192 random
   bits, which no number of guesses reaches. */
const inviteLookupLimiter = limiter('invite-lookup', {
  windowMs:         15 * 60 * 1000,
  max:              150,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many attempts from this network. Wait a few minutes and try again.' },
});

/* The court's list connector (migration 056). A registry sends a few files a
   day at most; anything more is somebody guessing at keys. */
const listFeedLimiter = limiter('list-feed', {
  windowMs:         15 * 60 * 1000,
  max:              30,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many lists sent. Wait 15 minutes, then send again.' },
});

/* Lyne Station (routes/stations.js). A new device asks for a code once per
   15 minutes and then checks every few seconds whether a manager has entered
   it; both are anonymous, so they count by address, generously, because a
   building may set up many devices on one connection. A paired device checks
   what it should show once a minute. */
const stationPairLimiter = limiter('station-pair', {
  windowMs:         15 * 60 * 1000,
  max:              60,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Too many pairing codes from this connection. Wait 15 minutes.' },
});
const stationCollectLimiter = limiter('station-collect', {
  windowMs:         60 * 1000,
  max:              600,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Checking too often. The device will try again.' },
});
const stationMeLimiter = limiter('station-me', {
  windowMs:         60 * 1000,
  max:              30,
  standardHeaders:  true,
  legacyHeaders:    false,
  keyGenerator:     async (req) => (await callerKey(req)) || `ip:${req.ip}`,
  message: { error: 'Checking too often. The device will try again.' },
});

module.exports = {
  actorOrIp,
  stationPairLimiter,
  stationCollectLimiter,
  stationMeLimiter,
  authLimiter,
  profileSyncLimiter,
  queueJoinLimiter,
  bookingLimiter,
  ocrLimiter,
  publicQueueLimiter,
  displayLimiter,
  displayProbeLimiter,
  sessionLookupLimiter,
  inviteLookupLimiter,
  listFeedLimiter,
  paymentLimiter,
  generalLimiter,
};
