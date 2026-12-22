/**
 * courtList.js — reading a court's own list export (migration 056).
 *
 * The file is whatever the court's case system exports: we did not design the
 * format and cannot ask for a new one. So this reads a CSV (comma, tab or
 * semicolon) with a heading row and recognises each column by the names courts
 * actually use for it: "Suit No.", "Claim Number" and "Ticket #" are all the
 * reference; "Coram" and "Before" are both the judge.
 *
 * Pure functions only, so they are tested directly (test/list-feed.test.js).
 * What happens to the rows afterwards is in routes/listFeed.js.
 */

/** Heading text → field. Compared after lower-casing and dropping everything but letters and digits. */
const COLUMN_NAMES = {
  date: ['date', 'sittingdate', 'hearingdate', 'courtdate', 'listeddate', 'datelisted', 'listingdate', 'listdate', 'nextdate', 'day'],
  court: ['court', 'courthouse', 'location', 'venue', 'station', 'building', 'courtlocation', 'parishcourt'],
  room: ['courtroom', 'room', 'courtno', 'courtroomno', 'courtroomnumber', 'courtnumber', 'chamber', 'chambers', 'division'],
  time: ['time', 'starttime', 'listedtime', 'hearingtime', 'appointmenttime'],
  reference: [
    'reference', 'ref', 'refno', 'referenceno', 'referencenumber',
    'casenumber', 'caseno', 'case', 'suitnumber', 'suitno', 'suit', 'claimnumber', 'claimno', 'claim',
    'ticketnumber', 'ticketno', 'ticket', 'filenumber', 'fileno', 'matternumber', 'matterno',
    'informationnumber', 'informationno', 'indictmentnumber', 'indictmentno',
  ],
  surname: ['surname', 'lastname', 'familyname', 'defendantsurname', 'partysurname', 'accusedsurname', 'motoristsurname'],
  fullName: ['defendant', 'accused', 'party', 'name', 'fullname', 'defendantname', 'motorist', 'motoristname'],
  title: ['matter', 'title', 'casetitle', 'parties', 'caption', 'casename', 'style', 'styleofcause'],
  presiding: ['judge', 'before', 'presiding', 'coram', 'judicialofficer', 'justice', 'magistrate', 'master', 'judgeofparishcourt'],
  hearingType: ['hearingtype', 'hearing', 'type', 'listedfor', 'stage', 'nature', 'natureofhearing', 'purpose', 'event', 'casestage'],
  restricted: ['restricted', 'private', 'incamera', 'sensitive', 'confidential', 'reportingrestriction', 'closed'],
};

/* The status codes a Parish Court list prints in place of the hearing type. */
const LIST_CODES = {
  M: 'Mention', T: 'Trial', PT: 'Part Heard', R: 'Reissued', CH: 'Committal Hearing', CM: 'Committal Mention',
  S: 'Sentencing', DJ: 'Default Judgment', FO: 'For Order',
};

/* A matter the law says must not identify anyone (a child, a complainant in a
   sexual offence) keeps only its number: no title and no surname are stored. */
const RESTRICTED_VALUES = new Set(['y', 'yes', 'true', '1', 'x', 'private', 'restricted', 'incamera', 'closed', 'confidential', 'sensitive']);

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const MAX_ROWS = 20000;

const headingKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Which separator the heading row uses. */
function detectSeparator(line) {
  const counts = { '\t': 0, ',': 0, ';': 0 };
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c in counts) counts[c] += 1;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ',';
}

/** RFC 4180 rows: quoted fields may hold separators, doubled quotes and line breaks. */
function splitRows(text, sep) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some((f) => f !== ''));
}

/** Map each field to the column index that holds it. A field may be missing. */
function mapColumns(headings) {
  const keys = headings.map(headingKey);
  const map = {};
  for (const [field, names] of Object.entries(COLUMN_NAMES)) {
    const at = keys.findIndex((k) => names.includes(k));
    if (at >= 0) map[field] = at;
  }
  return map;
}

const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * A calendar date as YYYY-MM-DD, or null. Jamaican lists put the day first, so
 * 07/12/2026 is the seventh of December, never July the twelfth.
 */
function parseDate(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return validDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    const [d, mo] = [Number(m[1]), Number(m[2])];
    return validDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  // "Monday, 7 December 2026", "7-Dec-2026", "7 Dec 26", "December 7, 2026"
  const words = s.toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/[,]/g, ' ').split(/[\s/.-]+/).filter(Boolean);
  const monthAt = words.findIndex((w) => MONTHS[w.slice(0, 4)] || MONTHS[w.slice(0, 3)]);
  const nums = words.filter((w) => /^\d+$/.test(w)).map(Number);
  if (monthAt >= 0 && nums.length >= 2) {
    const mo = MONTHS[words[monthAt].slice(0, 4)] || MONTHS[words[monthAt].slice(0, 3)];
    const yRaw = nums.find((n) => n > 31) ?? nums[nums.length - 1];
    const d = nums.find((n) => n !== yRaw && n >= 1 && n <= 31);
    const y = yRaw < 100 ? 2000 + yRaw : yRaw;
    if (d && validDate(y, mo, d)) return `${y}-${pad(mo)}-${pad(d)}`;
  }
  return null;
}

/** "10:30", "9.30 a.m.", "2:00pm", "14:00:00" → "HH:MM", or null. */
function parseTime(value) {
  const s = String(value || '').trim().toLowerCase();
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?(?:[:.]\d{2})?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const half = m[3]?.[0];
  if (half === 'p' && h < 12) h += 12;
  if (half === 'a' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** The surname from a surname column, or the last word of a full-name column. */
function surnameFrom(row, map) {
  if (map.surname !== undefined && row[map.surname]) return row[map.surname];
  if (map.fullName === undefined) return null;
  const name = String(row[map.fullName] || '').replace(/\(.*?\)/g, '').trim();
  if (!name) return null;
  // "BROWN, John" puts the surname first.
  if (name.includes(',')) return name.split(',')[0].trim() || null;
  const words = name.split(/\s+/);
  return words[words.length - 1] || null;
}

const cell = (row, map, field, max) => {
  if (map[field] === undefined) return null;
  const v = String(row[map[field]] || '').trim();
  return v ? v.slice(0, max) : null;
};

/**
 * Read a whole export. Returns the usable rows, the rows that could not be used
 * (with the row number as the court will see it in their spreadsheet, and why),
 * and the columns found, so a refusal can say exactly what was missing.
 */
function readCourtList(text) {
  const clean = String(text || '').replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim()) || '';
  const sep = detectSeparator(firstLine);
  const all = splitRows(clean, sep);
  if (!all.length) return { error: 'The file is empty.', rows: [], problems: [], columns: {} };

  const columns = mapColumns(all[0]);
  if (columns.reference === undefined) {
    return {
      error: 'No column for the case or ticket number was found. Name it Case Number, Suit No., Claim Number, Ticket Number or Reference.',
      rows: [], problems: [], columns,
    };
  }
  if (columns.date === undefined) {
    return { error: 'No column for the sitting date was found. Name it Date, Hearing Date or Sitting Date.', rows: [], problems: [], columns };
  }
  if (all.length - 1 > MAX_ROWS) {
    return { error: `The file has ${all.length - 1} rows; send at most ${MAX_ROWS} at a time (one week is plenty).`, rows: [], problems: [], columns };
  }

  const rows = [];
  const problems = [];
  for (let i = 1; i < all.length; i += 1) {
    const r = all[i];
    const rowNo = i + 1;
    const reference = cell(r, columns, 'reference', 60);
    if (!reference) { problems.push({ row: rowNo, reference: null, reason: 'no case or ticket number' }); continue; }
    const date = parseDate(r[columns.date]);
    if (!date) { problems.push({ row: rowNo, reference, reason: `date not readable: "${String(r[columns.date] || '').slice(0, 30)}"` }); continue; }
    const rawTime = cell(r, columns, 'time', 20);
    const restricted = RESTRICTED_VALUES.has(headingKey(cell(r, columns, 'restricted', 30)));
    rows.push({
      row: rowNo,
      reference,
      date,
      court: cell(r, columns, 'court', 120),
      room: cell(r, columns, 'room', 80),
      time: rawTime ? parseTime(rawTime) : null,
      restricted,
      surname: restricted ? null : (surnameFrom(r, columns) || '').slice(0, 120) || null,
      title: restricted ? null : cell(r, columns, 'title', 200),
      presiding: cell(r, columns, 'presiding', 160),
      hearingType: LIST_CODES[String(cell(r, columns, 'hearingType', 60) || '').toUpperCase()] || cell(r, columns, 'hearingType', 60),
      flags: restricted ? ['restricted'] : [],
    });
  }
  return { error: null, rows, problems, columns };
}

const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Which of the organisation's courts a row's "Court" names. Exact first, then
 * one name containing the other ("Supreme Court" finds "Supreme Court, King
 * Street"). With one court and no Court column, every row is that court.
 */
function matchBranch(courtText, branches) {
  if (!courtText) return branches.length === 1 ? branches[0] : null;
  const k = nameKey(courtText);
  const exact = branches.find((b) => nameKey(b.name) === k);
  if (exact) return exact;
  const partial = branches.filter((b) => nameKey(b.name).includes(k) || k.includes(nameKey(b.name)));
  return partial.length === 1 ? partial[0] : null;
}

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20 };

/**
 * A courtroom's name, reduced to what identifies it. Lists print the same room
 * as "COURT NO. 9", "Courtroom 9", "Court 9" and "COURT IX"; all are "court9".
 * "Gun Court 1" stays distinct from "Court 1".
 */
function roomKey(s) {
  const words = String(s || '').toLowerCase().replace(/courtroom/g, 'court').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .filter((w) => !['no', 'number', 'num', 'room'].includes(w));
  return words.map((w, k) => (k > 0 && ROMAN[w] && /court/.test(words[k - 1]) ? String(ROMAN[w]) : w)).join('');
}

/* Chambers and video hearings print no room: each judge's list is its own sitting. */
const SHARED_ROOMS = new Set(['chambers', 'chamber', 'videoconference', 'video', 'virtual', 'online']);

/** "Mrs. Justice S. Thistlewood" and "Master P. Lindhurst (Ag.)" → the surname. */
const judgeSurname = (s) => nameKey(String(s || '').replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).pop());

/**
 * Which line a courtroom's matters wait in: a counter at that court labelled
 * with it, else a service that court runs, named for the room. Nothing is
 * invented: an unknown courtroom is reported, because guessing would put people
 * in the wrong room.
 *
 * Several judges sit in Chambers at once, and one line between them would have
 * each clerk calling the other's people. So a line named for the judge as well
 * ("Chambers, Lindhurst") is that judge's.
 */
function matchLine(roomText, branchId, services, counters, presiding = null) {
  const k = roomKey(roomText);
  if (!k) return null;
  const judge = SHARED_ROOMS.has(k) ? judgeSurname(presiding) : '';
  if (judge) {
    const own = counters.find((c) => c.branch_id === branchId && c.service_id && nameKey(c.label).startsWith(k) && nameKey(c.label).endsWith(judge));
    if (own) return { service_id: own.service_id, label: own.label };
  }
  const ctr = counters.find((c) => c.branch_id === branchId && roomKey(c.label) === k && c.service_id);
  if (ctr) return { service_id: ctr.service_id, label: ctr.label };
  /* Only a line this court runs: another court's "Court No. 1" is a different room. */
  const svc = services.find((s) => roomKey(s.name) === k && counters.some((c) => c.branch_id === branchId && c.service_id === s.id));
  if (svc) return { service_id: svc.id, label: svc.name };
  return null;
}

/**
 * Group rows into sittings: one per court, date and courtroom. A row that
 * cannot be placed goes to problems with the reason. The sitting starts at its
 * earliest listed time, or `defaultStart`.
 */
function groupSittings(rows, { branches, services, counters, defaultStart = '09:30' }) {
  const sittings = new Map();
  const problems = [];
  const sharing = new Map();
  for (const r of rows) {
    const branch = matchBranch(r.court, branches);
    if (!branch) {
      problems.push({ row: r.row, reference: r.reference, reason: r.court ? `no court called "${r.court}"` : 'no court named, and there is more than one' });
      continue;
    }
    const line = r.room ? matchLine(r.room, branch.id, services, counters, r.presiding) : null;
    if (r.room && !line) {
      problems.push({ row: r.row, reference: r.reference, reason: `no courtroom called "${r.room}" at ${branch.name}` });
      continue;
    }
    if (!r.room) {
      problems.push({ row: r.row, reference: r.reference, reason: 'no courtroom given' });
      continue;
    }
    const shared = SHARED_ROOMS.has(roomKey(line.label));
    if (shared && r.presiding) {
      const key = `${line.service_id} ${r.date}`;
      const judges = sharing.get(key) || new Map();
      sharing.set(key, judges.set(judgeSurname(r.presiding), { row: r.row, line: line.label, date: r.date, judge: r.presiding }));
    }
    const ref = `feed:${branch.id}:${r.date}:${roomKey(line.label)}${shared ? `:${nameKey(r.presiding).slice(0, 40)}` : ''}`;
    if (!sittings.has(ref)) {
      sittings.set(ref, {
        external_ref: ref, branch_id: branch.id, branch_name: branch.name,
        service_id: line.service_id, room: line.label, date: r.date,
        presiding: null, starts_at: null, venue: null, mode: 'in_person', entries: new Map(),
      });
    }
    const s = sittings.get(ref);
    if (!s.presiding && r.presiding) s.presiding = r.presiding;
    if (!s.venue && r.venue) s.venue = r.venue;
    if (r.mode && r.mode !== 'in_person') s.mode = r.mode;
    if (r.time && (!s.starts_at || r.time < s.starts_at)) s.starts_at = r.time;
    const key = String(r.reference).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!key) { problems.push({ row: r.row, reference: r.reference, reason: 'no usable case or ticket number' }); continue; }
    if (s.entries.has(key)) { problems.push({ row: r.row, reference: r.reference, reason: 'listed twice in the same courtroom that day' }); continue; }
    s.entries.set(key, { ...r, reference_key: key });
  }
  for (const judges of sharing.values()) {
    if (judges.size < 2) continue;
    const [first] = judges.values();
    problems.push({ row: first.row, reference: null,
      reason: `${judges.size} judges sit in ${first.line} on ${first.date} and share one line, so their clerks would call each other's people. In Settings, add a line for each, named like "${first.line}, ${String(first.judge).replace(/\([^)]*\)/g, '').trim().split(/\s+/).pop()}"` });
  }
  const list = [...sittings.values()].map((s) => ({
    ...s,
    starts_at: s.starts_at || defaultStart,
    entries: [...s.entries.values()],
  }));
  list.sort((a, b) => (a.date + a.branch_name + a.room).localeCompare(b.date + b.branch_name + b.room));
  return { sittings: list, problems };
}

module.exports = {
  readCourtList, groupSittings, parseDate, parseTime, matchBranch, matchLine, roomKey, mapColumns, splitRows, MAX_ROWS,
};
