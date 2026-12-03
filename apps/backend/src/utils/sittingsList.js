/**
 * sittingsList.js — reading the Judiciary's printed "List of Sittings".
 *
 * Registries make the weekly list in Word and publish it as a PDF. It has no
 * columns to name: it is headed blocks and entries, the same way every week.
 *
 *   Supreme Court of Judicature of Jamaica / Civil Division
 *   List of Sittings for the week commencing the 12TH JANUARY 2026
 *   COR: THE HONOURABLE MRS. JUSTICE …          ← presiding
 *   CLERK: MR. …
 *   COURT NO. 9 (2ND FLOOR) (PUBLIC BUILDING EAST)  ← courtroom, and where it is
 *   MONDAY, 12TH JANUARY, 2026                  ← the day
 *   11:30 A.M. (40 mins)                        ← the time
 *   SU2021CV04146 | Brown Vs Green              ← case number and title
 *   Event: Case Management Conference           ← what the hearing is for
 *
 * A Parish Court list is a table instead (ACCUSED | OFFENCE | STATUS) and has
 * no case numbers, so each person gets a steady reference made from the court
 * and their name: the same person on next week's list gets the same one, and
 * their history joins up.
 *
 * The input is lines of text (lib/pdfText.js, or a .txt the registry saved),
 * with table cells separated by " | " or by a wide run of spaces. The output is
 * the rows shape readCourtList produces, so everything after it is shared.
 *
 * What this deliberately does not keep: attorneys, bail conditions, the offence
 * list of a restricted matter. A sitting needs who, where and when. Custody is
 * kept only as a flag, because the bench takes custody matters first.
 */
const crypto = require('crypto');
const { parseDate } = require('./courtList');

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const CASE_NO = /^([A-Z]{0,4}\s?\d{4}\s?[A-Z]{1,4}\s?\d{3,6})\b/;
const TIME = /^(\d{1,2})[:.](\d{2})\s*([AaPp])\.?\s*[Mm]\.?/;
const DURATION = /^\(?\s*(\d+|½)\s*(hrs?|hours?|mins?|minutes?)\s*\)?$/i;
const LIST_CODES = {
  M: 'Mention', T: 'Trial', PT: 'Part Heard', R: 'Reissued', CH: 'Committal Hearing', CM: 'Committal Mention',
  S: 'Sentencing', DJ: 'Default Judgment', FO: 'For Order',
};

/* Words that begin a hearing type on these lists ("Event:" lines and the
   chambers table), so a hearing-type cell is not mistaken for a title. */
const HEARING_WORDS = /^(application|pre-?\s?trial review|pretrial|case management|first hearing|fixed date|trial|delivery of|hearing|mention|taxation|judgment summons|assessment|motion|sentenc|plea|bail application|ptr|cmc|further|re-?listed|report|appeal|chamber court|docket|status)/i;

/* A matter that must not name anyone: children, and sexual offences, where the
   law protects the complainant. Only the reference is kept. */
const RESTRICTED = /\b(child|children|minor|infant|juvenile|sexual|rape|indecent|incest|buggery|grooming)\b/i;

const BOILERPLATE = [
  /^page \d+ of \d+/i, /listing (\(.*\) )?for the week/i, /^\(?to view the weekly/i, /^kindly contact/i,
  /^nb\b/i, /^\*/, /^possible changes/i, /^minutes before/i, /^need to contact/i, /^\(?876\)?/,
  /registry@|@jamaicajudiciary|@supremecourt/i, /^counsel for\s+the crown/i,
];

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/* "12 TH" and "12TH" → "12"; the raised letters of an ordinal date. */
const dropOrdinals = (s) => s.replace(/(\d+)\s*(st|nd|rd|th)\b/gi, '$1');

/** Cells of a line: " | " from the PDF reader, or three or more spaces in a saved .txt. */
function cells(line) {
  const parts = String(line).split(/\s+\|\s+|\s{3,}|\t/).map(tidy).filter(Boolean);
  // "Simpson | V Wolener" is one title printed across two cells.
  const out = [];
  for (const p of parts) {
    if (out.length && /^(vs?\.?|v\.)\s/i.test(p) && !CASE_NO.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 };

/** "COURT NO. 9" → "Court No. 9"; "GUN COURT 1" → "Gun Court 1"; roman numerals stay upper case. */
function titleCase(s) {
  return tidy(s).split(' ').map((w) => {
    const bare = w.replace(/[^A-Za-z]/g, '').toUpperCase();
    if (ROMAN[bare] && bare.length === w.replace(/[^A-Za-z]/g, '').length && /^[IVX]+$/i.test(bare)) return w.toUpperCase();
    if (/^(of|and|for|the|at|in|on)$/i.test(w)) return w.toLowerCase();
    if (/^no\.?$/i.test(w)) return 'No.';
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ').replace(/^./, (c) => c.toUpperCase());
}

/** "THE HONOURABLE MRS. JUSTICE S. WINT-BLAIR" → "Mrs. Justice S. Wint-Blair". */
function judgeName(s) {
  const t = titleCase(tidy(s).replace(/^the\s+honou?rable\s+/i, '').replace(/\s*\|.*$/, ''));
  return t.replace(/-(\w)/g, (m, c) => `-${c.toUpperCase()}`).replace(/\(ag\.?\)/i, '(Ag.)').slice(0, 160);
}

/* Where the room is, from the brackets after it: "(2ND FLOOR) (PUBLIC BUILDING EAST)". */
function venueFrom(brackets) {
  const parts = [...String(brackets).matchAll(/\(([^)]*)\)/g)]
    .map((m) => tidy(m[1]))
    .filter((p) => /floor|building|street|road|wing|annex|block|house|centre|center/i.test(p))
    .map((p) => {
      const floor = p.match(/^(\d+)\s*(st|nd|rd|th)?\s+floor$/i);
      if (floor) {
        const n = Number(floor[1]);
        const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
        return `${n}${suffix} Floor`;
      }
      return titleCase(p);
    });
  return parts.length ? parts.join(', ').slice(0, 160) : null;
}

/* A courtroom heading: "COURT NO. 9 (…)", "CIVIL: COURT NO. 18 (…)", "COURT III",
   "GUN COURT 1", "REGIONAL GUN COURT", "HYBRID HEARING: COURTROOM NO. 16 (…)", "Court 1". */
const ROOM_LINE = /^(?:([A-Z][A-Z ]{1,30}):\s*)?((?:regional\s+)?(?:gun\s+)?court(?:room)?\b(?:\s+no\.?)?(?:\s+(?:\d+|[ivx]+)\b)?(?:\s+gun\s+court)?)\s*(.*)$/i;

function parseTimeCell(cell) {
  const m = String(cell).match(TIME);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (m[3].toLowerCase() === 'p' && h < 12) h += 12;
  if (m[3].toLowerCase() === 'a' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function durationMinutes(cell) {
  const m = String(cell).match(DURATION);
  if (!m) return null;
  const n = m[1] === '½' ? 0.5 : Number(m[1]);
  return /^h/i.test(m[2]) ? Math.round(n * 60) : n;
}

const isTitle = (c) => /\bvs?\.?\s|\sv\.?\s|^re\s?:|in the (estate|matter)|^r\s?v\b|^rex\b|^the queen|^the king/i.test(c);
const isHearing = (c) => HEARING_WORDS.test(c);
/* "Mowatt & Mowatt: Miguel C. Palmer", "… & Company", "Director of State Proceedings": attorneys, not titles. */
const isAttorneys = (c) => /:\s*$|:\s|&\s*(co|company)\b|\blaw\b|chambers\b|attorneys?\b|director of (state|public)|legal aid|in-person/i.test(c) && !isTitle(c);

/** A steady reference for a list that prints none: the court and the person, hashed. */
function listReference(court, name) {
  const h = crypto.createHash('sha256').update(`${tidy(court).toLowerCase()}|${tidy(name).toLowerCase()}`).digest('hex');
  return `PL-${h.slice(0, 8).toUpperCase()}`;
}

function surnameOf(name) {
  const words = tidy(String(name).replace(/\(.*?\)|\*/g, '')).split(' ').filter((w) => /[a-z]/i.test(w));
  return words.length ? words[words.length - 1].slice(0, 120) : null;
}

/** Does this text look like a printed list of sittings at all? */
function looksLikeSittingsList(lines) {
  const head = lines.slice(0, 40).join('\n');
  return /list of sittings|cause list|court list/i.test(head) || (/\bCOR\s*:/.test(head) && CASE_NO.test(head));
}

/**
 * Read a printed list. `lines` is an array of strings (or one string).
 * Returns { error, rows, problems, court, division, week_of, on_paper }.
 */
function readSittingsList(input) {
  const lines = (Array.isArray(input) ? input : String(input || '').split(/\r?\n/)).map((l) => dropOrdinals(String(l)));

  const st = {
    court: null, division: null, weekOf: null,
    date: null, presiding: null, room: null, venue: null, mode: 'in_person',
    time: null, hearing: null, pendingTitle: null, onPaper: false, table: null,
  };
  const rows = [];
  const problems = [];
  let entry = null;
  let group = [];
  let onPaper = 0;
  let headerDone = false;

  const close = () => { entry = null; };
  const resetBlock = () => { close(); group = []; st.time = null; st.hearing = null; st.pendingTitle = null; };

  const yearFor = (month) => {
    if (!st.weekOf) return new Date().getUTCFullYear();
    const [y, m] = st.weekOf.split('-').map(Number);
    return month < m ? y + 1 : y;
  };

  const roomLabel = () => {
    if (st.room) return st.room;
    return st.mode === 'remote' ? 'Video Conference' : 'Chambers';
  };

  const startEntry = (lineNo, reference, extra = {}) => {
    const e = {
      row: lineNo, reference: reference.replace(/\s+/g, '').slice(0, 60), date: st.date, court: st.court,
      room: roomLabel(), venue: st.room ? st.venue : null, mode: st.mode, time: st.time,
      presiding: st.presiding, hearingType: st.hearing, title: st.pendingTitle, surname: null, restricted: false,
      duration_minutes: null, generated_reference: false, flags: [], ...extra,
    };
    st.hearing = null;
    st.pendingTitle = null;
    if (!e.date) {
      problems.push({ row: lineNo, reference: e.reference, reason: 'no sitting day printed above it' });
      return null;
    }
    if (st.onPaper) { onPaper += 1; return null; }
    rows.push(e);
    group.push(e);
    return e;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = tidy(lines[i]);
    if (!raw) continue;
    const lineNo = i + 1;
    const cs = cells(lines[i]);
    const first = cs[0] || '';

    if (BOILERPLATE.some((re) => re.test(raw))) continue;
    if (/\b(R|M|T|PT|CH|S|CM|DJ|FO)\s*[–-]\s*(Reissued|Mention|Trial|Part Heard|Committal|Sentencing|Default|For Order)/i.test(raw)) continue;

    // ── The title block ──
    if (/supreme court of judicature/i.test(raw)) { st.court = st.court || 'Supreme Court'; continue; }
    if (/^court of appeal$/i.test(raw)) { st.court = st.court || 'Court of Appeal'; continue; }
    if (/^[\w &,]+ divisions?$/i.test(raw) && !ROOM_LINE.test(raw)) { st.division = st.division || titleCase(raw); headerDone = true; continue; }
    const week = raw.match(/week commencing(?: the)?\s+(.*)$/i);
    if (week) {
      if (!st.weekOf) st.weekOf = parseDate(week[1].replace(/^(monday|tuesday|wednesday|thursday|friday)\s*,?\s*/i, ''));
      headerDone = true;
      continue;
    }
    if (!headerDone && !st.court && cs.length === 1 && raw.length <= 40 && !/[0-9:]/.test(raw)) { st.court = titleCase(raw); continue; }
    if (st.court && cs.length === 1 && raw.toLowerCase() === st.court.toLowerCase()) continue; // repeated page header
    if (/^home circuits? to continue|^other circuits/i.test(raw)) continue;

    // ── Day headings: "MONDAY, 12TH JANUARY, 2026", "TUESDAY 14TH JULY," + "2026" ──
    const dayWord = first.toLowerCase().match(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/);
    if (dayWord) {
      let text = first;
      if (!/\d{4}/.test(text) && /^\d{4}$/.test(tidy(lines[i + 1]))) { text += ` ${tidy(lines[i + 1])}`; i += 1; }
      let date = parseDate(text.replace(/^\w+\s*,?\s*/, ''));
      if (!date) {
        const m = text.toLowerCase().match(/(\d{1,2})\s+([a-z]{3,})/) || text.toLowerCase().match(/([a-z]{3,})\s+(\d{1,2})/);
        if (m) {
          const guess = parseDate(`${text.replace(/^\w+\s*,?\s*/, '')} ${yearFor(new Date(`${m[2] || m[1]} 1, 2000`).getMonth() + 1)}`);
          date = guess;
        }
      }
      if (date) { st.date = date; resetBlock(); continue; }
    }

    // ── Who presides ──
    const cor = raw.match(/^COR\s*:\s*(.+)$/i);
    if (cor) { st.presiding = judgeName(cor[1]); resetBlock(); continue; }
    if (/^CLERKS?\s*:/i.test(raw)) { close(); continue; }

    // ── Sections ──
    if (/^applications? to be considered on paper/i.test(raw)) { st.onPaper = true; resetBlock(); continue; }
    if (/^(chambers?) matters?\b/i.test(raw)) {
      if (!/cont/i.test(raw)) { st.room = null; st.venue = null; st.mode = 'in_person'; }
      st.onPaper = false; resetBlock(); continue;
    }
    if (/^video conferences?\b/i.test(raw)) { st.room = null; st.venue = null; st.mode = 'remote'; st.onPaper = false; resetBlock(); continue; }
    if (/^(action matters|motions|assessment of damages|docket review|case management conference|pre-?trial reviews?)\b/i.test(raw) && cs.length === 1) {
      st.onPaper = false;
      if (/^action matters$/i.test(raw)) st.mode = 'in_person';
      resetBlock(); continue;
    }

    // ── A courtroom heading ──
    const roomMatch = cs.length === 1 ? raw.match(ROOM_LINE) : null;
    if (roomMatch && !/supreme court|court of appeal|listing/i.test(raw)) {
      const prefix = (roomMatch[1] || '').toLowerCase();
      st.room = titleCase(roomMatch[2]);
      st.venue = venueFrom(roomMatch[3]);
      st.mode = prefix.startsWith('hybrid') ? 'hybrid' : 'in_person';
      st.onPaper = false;
      resetBlock();
      continue;
    }

    // ── A Parish Court table ──
    if (/^accused\b/i.test(first) && cs.some((c) => /^offen[cs]e/i.test(c))) { st.table = 'criminal'; close(); continue; }
    if (/^(plaintiff|claimant)\b/i.test(first) && cs.some((c) => /^defendant/i.test(c))) { st.table = 'civil'; close(); continue; }
    const code = cs.length >= 2 ? cs[cs.length - 1].toUpperCase().replace(/[^A-Z]/g, '') : '';
    if (st.table && cs.length >= 2 && LIST_CODES[code] && !CASE_NO.test(first)) {
      const [a, b] = cs;
      const restricted = st.table === 'criminal' && RESTRICTED.test(b);
      const name = st.table === 'criminal' ? a : `${a} v ${cs.length >= 3 ? b : ''}`.trim();
      const reference = listReference(`${st.court}|${st.table}`, name);
      const existing = rows.find((r) => r.reference === reference && r.date === st.date && r.room === roomLabel());
      if (existing) {
        if (!existing.restricted && restricted) { existing.restricted = true; existing.title = null; existing.surname = null; }
        if (!existing.restricted && st.table === 'criminal') existing.title = `${existing.title}; ${b}`.slice(0, 200);
        continue;
      }
      const e = startEntry(lineNo, reference, { generated_reference: true, hearingType: LIST_CODES[code] });
      if (e) {
        e.restricted = restricted;
        e.title = restricted ? null : (st.table === 'criminal' ? `R v ${a}: ${b}` : name).slice(0, 200);
        e.surname = restricted || st.table !== 'criminal' ? null : surnameOf(a);
      }
      close();
      continue;
    }

    // ── "Event: …" ──
    const event = raw.match(/^event\s*:\s*(.+)$/i);
    if (event) {
      const type = tidy(event[1].split(/\s+\|\s+|\s{3,}/)[0]).slice(0, 60);
      for (const g of group) if (!g.hearingType) g.hearingType = type;
      group = [];
      close();
      continue;
    }

    // ── A time, perhaps with a duration and the hearing type beside it ──
    const time = parseTimeCell(first);
    if (time) {
      const forDay = raw.match(/-\s*(monday|tuesday|wednesday|thursday|friday|saturday)/i);
      const today = st.date ? WEEKDAYS[new Date(`${st.date}T12:00:00Z`).getUTCDay()] : null;
      if (!forDay || forDay[1].toLowerCase() === today) st.time = time;
      for (const c of cs.slice(1)) {
        if (durationMinutes(c) && entry) entry.duration_minutes = durationMinutes(c);
        else if (isHearing(c) && !st.hearing) st.hearing = c.slice(0, 60);
      }
      close();
      continue;
    }

    // ── An entry: a case number at the start of a cell ──
    const at = cs.findIndex((c) => CASE_NO.test(c));
    if (at >= 0) {
      const reference = cs[at].match(CASE_NO)[1];
      const e = startEntry(lineNo, reference);
      entry = e;
      if (e) {
        const rest = [...cs.slice(0, at), cs[at].slice(cs[at].match(CASE_NO)[0].length).trim(), ...cs.slice(at + 1)].filter(Boolean);
        let rv = rest.findIndex((c) => /^(r|rex|regina)\s*v\.?$/i.test(c));
        if (rv < 0) {
          const crown = rest.findIndex((c, k) => /^(r|rex|regina)$/i.test(c) && /^vs?\.?$/i.test(rest[k + 1] || ''));
          if (crown >= 0) rv = crown + 1;
        }
        if (rv >= 0 && rest[rv + 1]) {
          e.title = `R v ${rest[rv + 1]}`.slice(0, 200);
          e.surname = surnameOf(rest[rv + 1]);
        } else if (!e.title) {
          const t = rest.find((c) => isTitle(c));
          if (t) e.title = t.slice(0, 200);
          if (e.title && /^r\s?v\.?\s+/i.test(e.title)) e.surname = surnameOf(e.title.replace(/^r\s?v\.?\s+/i, ''));
        }
        const h = rest.find((c) => isHearing(c) && !isTitle(c));
        if (h && !e.hearingType) e.hearingType = h.slice(0, 60);
        for (const c of rest) if (durationMinutes(c)) e.duration_minutes = durationMinutes(c);
        if (rest.some((c) => /^custody$/i.test(c))) e.flags.push('in_custody');
      }
      continue;
    }

    // ── Lines inside an entry ──
    if (entry) {
      const courtHere = first.match(/^court\s+(\d+|[ivx]+)$/i);
      if (courtHere) entry.room = `Court ${courtHere[1].toUpperCase()}`;
      if (cs.some((c) => /^custody$/i.test(c)) && !entry.flags.includes('in_custody')) entry.flags.push('in_custody');
      for (const c of cs) {
        if (durationMinutes(c)) { entry.duration_minutes = durationMinutes(c); continue; }
        if (!entry.title && isTitle(c)) { entry.title = c.slice(0, 200); continue; }
        if (!entry.hearingType && isHearing(c) && !isTitle(c)) { entry.hearingType = c.slice(0, 60); continue; }
      }
      // A title printed on the line under the number, without "Vs": "Re: …", a company name.
      if (!entry.title && !courtHere && i === entry.row && !isAttorneys(first) && !isHearing(first)
        && !durationMinutes(first) && !parseTimeCell(first) && !/^\(/.test(first)) entry.title = first.slice(0, 200);
    } else if (cs.length >= 1) {
      // Before an entry (the chambers table prints the hearing type above the number).
      for (const c of cs) {
        if (isTitle(c) && !st.pendingTitle) st.pendingTitle = c.slice(0, 200);
        else if (isHearing(c) && !st.hearing) st.hearing = c.slice(0, 60);
      }
    }
  }

  for (const r of rows) {
    if (!r.restricted && RESTRICTED.test(`${r.title || ''}`)) r.restricted = true;
    if (/\b(child|children|minor|infant|juvenile)\b/i.test(`${r.title || ''}`) && !r.flags.includes('minor')) r.flags.push('minor');
    if (r.restricted) { r.title = null; r.surname = null; if (!r.flags.includes('restricted')) r.flags.push('restricted'); }
    if (r.title && /^r\s?v\.?\s/i.test(r.title) && !r.surname) r.surname = surnameOf(r.title.replace(/^r\s?v\.?\s+/i, '').split(/[:;&]/)[0]);
  }

  if (!rows.length) {
    return {
      error: problems.length
        ? `No matter could be dated. Line ${problems[0].row}: ${problems[0].reason}.`
        : 'No matters were found. Lyne reads the Judiciary’s weekly "List of Sittings" and CSV exports from the case system; this file looks like neither.',
      rows: [], problems, court: st.court, division: st.division, week_of: st.weekOf, on_paper: onPaper,
    };
  }
  return { error: null, rows, problems, court: st.court, division: st.division, week_of: st.weekOf, on_paper: onPaper };
}

module.exports = { readSittingsList, looksLikeSittingsList, cells, judgeName, venueFrom, titleCase, listReference, CASE_NO };
