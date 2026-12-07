/**
 * ticketSlot.js — the four facts every new queue ticket needs, computed once.
 *
 * There are now three doors into the same line: the customer app (POST /tickets),
 * a kiosk clerk adding a walk-in (POST /tickets/walk-in), and checking in against
 * a scheduled session (POST /sessions/:id/check-in). They differ in who is
 * allowed through and what is recorded — but the moment somebody is through,
 * they must all produce IDENTICAL arithmetic: the same daily numbering, the same
 * counter-aware estimate, the same kind of verification code.
 *
 * Two of those doors already existed as copy-and-paste of each other, and a
 * third would have made drift inevitable. When the daily-reset rule was fixed
 * (PAY-904 → TRN-006) it had to be fixed twice; the next such fix would have
 * been missed in one place and nobody would have noticed until a customer was
 * holding a ticket whose number disagreed with the board.
 *
 * So: the rules live here, and callers own only their own admission policy.
 */
const crypto = require('crypto');
const { projectedWaitMinutes, serviceMinutesTodaySql } = require('./etaMath');

/**
 * A six-character code, read off a phone or a printed ticket and typed at the
 * counter.
 *
 * This was six digits, and the reasoning for digits was that a code gets read
 * aloud across a desk and should never have to survive "is that a B or an 8".
 * That argument is answered by the alphabet rather than by dropping letters:
 * 0/O, 1/I/L, 2/Z, 5/S and 8/B are simply not in it, so no two characters in
 * the set look or sound alike. What is left is 25 characters.
 *
 * The reason to change was the other side of it. Six digits is 900,000 values
 * and a generator walks that in seconds; 25^6 is 244 million — about 270 times
 * the work, for the same six boxes on screen and the same effort for the person
 * reading it out. The code is the only thing standing between a queue position
 * and whoever claims it, so a free 270-fold is worth taking.
 *
 * Still not unique across every ticket a branch will ever issue — uniqueness is
 * scoped to the queue (one service, one day) by migration 019, and collisions
 * inside that window are retried at insert.
 *
 * randomInt, not Math.random: this is a credential, and it is drawn without
 * modulo bias because the alphabet size is passed to the generator itself.
 */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';
const CODE_LENGTH = 6;

function createVerificationCode() {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * Position, number, ETA and verification code for the next ticket in a queue.
 *
 * `conn` must be the caller's transaction connection, not the pool — the
 * position read has to see the caller's own uncommitted work and be serialised
 * against a concurrent join by the row lock the caller already holds.
 *
 * `waitingAhead` is how many people are actually WAITING, which the caller has
 * usually just counted for its capacity check. It is not the same as `position`
 * (which counts served and abandoned tickets too), and using position here was
 * the bug that produced frozen 245-minute estimates.
 */
/**
 * Start a transaction that will hand out a place in line.
 *
 * Every caller of issueTicketSlot MUST open its transaction with this, not
 * conn.beginTransaction(). Found 11 November 2026 by
 * test/db/walkin-concurrency.db.test.js against a real MySQL: under InnoDB's
 * default REPEATABLE READ, a transaction's snapshot is fixed by its FIRST plain
 * SELECT. The walk-in route reads the service before it locks the line, so a
 * clerk who then waited for the lock still read the line as it was before the
 * other clerks' walk-ins committed — and eleven people in one burst were all
 * given place 2.
 *
 * READ COMMITTED makes every read see what has been committed at that moment.
 * Together with the line's row lock (taken below, and by the callers), the
 * next place is always computed from the true end of the line. It adds no
 * extra locks, so it cannot add deadlocks. SET TRANSACTION applies to the next
 * transaction on this connection only, so the pool's other work is unchanged.
 */
async function beginSlotTransaction(conn) {
  await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
  await conn.beginTransaction();
}

async function issueTicketSlot(conn, { queueId, branchId, serviceId, prefix, avgTimeMinutes, waitingAhead }) {
  /* Hold the line's row lock while the place is computed and written. Callers
     that already locked it get it again at no cost (same transaction); callers
     that did not — the review simulator did not — are now serialised with
     every other join to the same line instead of racing them. */
  await conn.query('SELECT id FROM queues WHERE id = ? FOR UPDATE', [queueId]);

  /* Ticket numbers restart each day. Scoping by queue_id ALONE assumed one queue
     row per day, which production guarantees (ensureQueuesForToday creates a
     fresh row) but the demo does not — it re-dates a fixed row, so MAX(position)
     kept climbing and a customer seventh in line was handed ticket PAY-904.
     Daily numbering is also just the universal convention: A-001 each morning.

     The second clause is what keeps that restart honest. Scoping to CURDATE()
     alone means the count of live tickets is irrelevant to the number handed
     out, so a queue that still holds anyone from yesterday restarts at 1 ON TOP
     of them: two tickets share position 1, both are told "you're next", and
     whoever just walked in is ranked ahead of someone who waited overnight.
     waiting_position counts every waiting ticket regardless of date, so the
     allocator has to respect the same set the consumer reads.

     Nothing guarantees the queue is empty at rollover. expireStaleTickets
     clears it, but only for branches that have a closing_time recorded, only
     when TICKET_EXPIRY_ENABLED is not false, and only if the job actually ran.
     A person's place in line should not depend on a cleanup job having
     succeeded, so the ordering is made self-enforcing here instead: never issue
     a position at or below one that is still live. On a queue that WAS tidied,
     no live tickets remain, nothing matches the second clause, and numbering
     restarts at 1 exactly as before. */
  const [posRows] = await conn.query(
    `SELECT COALESCE(MAX(position), 0) + 1 AS next_pos
       FROM queue_tickets
      WHERE queue_id = ?
        AND (DATE(joined_at) = CURDATE()
             OR status IN ('waiting', 'called', 'in_service'))`,
    [queueId]
  );
  const position = posRows[0].next_pos;

  /* The first estimate is the same projection every live screen shows from
     here on: the people waiting ahead, at today's pace, across the counters
     open. A model figure here would disagree with the screen beside the kiosk. */
  const [[live]] = await conn.query(
    `SELECT (SELECT COUNT(*) FROM counters c
              WHERE c.branch_id = ? AND c.service_id = ? AND c.is_active = TRUE) AS counters,
            ${serviceMinutesTodaySql('s.id', '?', 's.base_avg_time_minutes')} AS minutes
       FROM services s WHERE s.id = ?`,
    [branchId, serviceId, branchId, serviceId]
  );
  const estimatedWait = projectedWaitMinutes({
    ahead: waitingAhead,
    perServiceMinutes: live?.minutes ?? avgTimeMinutes ?? 15,
    counters: live?.counters ?? 1,
  });

  return {
    position,
    ticketNumber: `${prefix || 'Q'}-${String(position).padStart(3, '0')}`,
    estimatedWait,
    verificationCode: createVerificationCode(),
  };
}

module.exports = {
  CODE_ALPHABET,
  CODE_LENGTH, issueTicketSlot, beginSlotTransaction, createVerificationCode };
