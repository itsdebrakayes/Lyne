/**
 * The longest wait to be called in each half hour of today, per line.
 *
 * Feeds the bars on the supervisor's Clerk / Desk Assignment cards. A half hour
 * counts everyone who was waiting at some point in it: someone called in it
 * counts with the wait they had when called, someone still waiting at its end
 * counts with the wait they had then. So a line nobody is calling shows a bar
 * that keeps rising, which is the thing the supervisor needs to see.
 *
 * Times are seconds since midnight, read from the database in its own time zone
 * (TIME_TO_SEC(TIME(x))), so no date or time zone conversion happens here.
 */
const SLOT = 1800;

const label = (s) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`;
};

/**
 * @param {Array<{ line: string, joined_s: number, called_s: number|null, status: string }>} tickets
 * @param {number} nowS  seconds since midnight now
 * @returns {Map<string, Array<{ at: string, minutes: number }>>} one entry per half hour,
 *   from the half hour the line's first person joined up to the current one
 */
function waitBars(tickets, nowS) {
  const byLine = new Map();
  for (const t of tickets) {
    const joined = Number(t.joined_s);
    if (!Number.isFinite(joined) || joined > nowS) continue;
    const called = t.called_s === null || t.called_s === undefined ? null : Number(t.called_s);
    /* Someone who left or was cancelled before being called has no end time we
       can trust, so they are not counted rather than counted as waiting forever. */
    if (called === null && t.status !== 'waiting') continue;
    if (!byLine.has(t.line)) byLine.set(t.line, []);
    byLine.get(t.line).push({ joined, called });
  }

  const out = new Map();
  const last = Math.floor(nowS / SLOT);
  for (const [line, list] of byLine) {
    const first = Math.floor(Math.min(...list.map((t) => t.joined)) / SLOT);
    const bars = [];
    for (let slot = first; slot <= last; slot += 1) {
      const start = slot * SLOT;
      const end = Math.min(start + SLOT, nowS);
      let longest = 0;
      for (const t of list) {
        if (t.joined >= end) continue;
        if (t.called !== null && t.called < start) continue;
        const until = t.called !== null && t.called < end ? t.called : end;
        longest = Math.max(longest, until - t.joined);
      }
      bars.push({ at: label(start), minutes: Math.round(longest / 60) });
    }
    out.set(line, bars);
  }
  return out;
}

module.exports = { waitBars, SLOT };
