#!/usr/bin/env node
/**
 * lyne-list-connector.js — carries a court's list to Lyne, and the court
 * record back, by itself.
 *
 * Runs on a registry computer that can see the folder the case system exports
 * into. On a schedule (Windows Task Scheduler or cron) it does two things:
 *
 *   1. picks up each new list export, encrypts it with the court's connection
 *      token, and sends it;
 *   2. collects the outcomes the courtroom clerks recorded, hands them to the
 *      court's own system, and tells Lyne which ones that system took. Lyne
 *      erases its copy of the case details on the court's schedule after that,
 *      and never before (routes/courtRecord.js).
 *
 * Nothing listens on the court's side: the connector only ever calls out, over HTTPS.
 *
 *   node lyne-list-connector.js                 send new exports, then bring the record back
 *   node lyne-list-connector.js --file list.csv send one file
 *   node lyne-list-connector.js --records       only bring the record back
 *   node lyne-list-connector.js --check         read the files and say what would be sent; send nothing
 *
 * Settings, from lyne-connector.json beside this file (or --config <path>):
 *   {
 *     "api_url": "https://api.uselyne.com/api",
 *     "folder": "C:\\CourtExports\\Lyne",
 *     "archive_folder": "C:\\CourtExports\\Lyne\\sent",
 *     "records_folder": "C:\\CourtImports\\Lyne",
 *     "records_format": "csv"
 *   }
 *
 * HOW THE RECORD REACHES THE COURT'S SYSTEM. One of:
 *   records_folder  a folder the case system imports from. Each batch is one
 *                   file (csv or json), written whole under a temporary name
 *                   and then renamed, so an importer never reads half of one.
 *                   An outcome counts as taken once its file is on disk.
 *   records_module  a .js file beside the settings exporting
 *                   async deliver(records) → [{ id, ref }], for a case system
 *                   with its own interface. `id` is the record's lyne_id and
 *                   `ref` is that system's own reference, when it gives one.
 *                   Only the ids it returns are confirmed to Lyne.
 * With neither, the record is not collected and stays waiting in Lyne.
 * and the connection token in the environment, LYNE_CONNECTOR_TOKEN, so it is
 * never written in a file somebody might copy. (A "token" setting works too,
 * for a computer where setting the environment is not possible.)
 *
 * Needs Node 20 or later and nothing else. It uses the same envelope code as the
 * server (../src/lib/listFeedEnvelope.js), so the two cannot drift apart; give
 * the court the connector folder and the lib folder together.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sealEnvelope, openEnvelope, parseToken, freshEnough } = require('../src/lib/listFeedEnvelope');

const EXPORT_FILE = /\.(csv|tsv|txt|pdf)$/i;
const isPdfFile = (f) => /\.pdf$/i.test(f);

function arg(name) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}
const flag = (name) => process.argv.includes(name);

function loadSettings() {
  const file = arg('--config') || path.join(__dirname, 'lyne-connector.json');
  let settings = {};
  if (fs.existsSync(file)) settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  settings.settings_dir = path.dirname(path.resolve(file));
  settings.token = process.env.LYNE_CONNECTOR_TOKEN || settings.token;
  settings.api_url = (process.env.LYNE_API_URL || settings.api_url || '').replace(/\/+$/, '');
  settings.folder = settings.folder || __dirname;
  settings.ledger = settings.ledger || path.join(settings.folder, '.lyne-sent.json');
  return settings;
}

/** HTTPS only. Plain HTTP is allowed to this computer alone, for testing. */
function assertSafeUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('api_url is not a web address.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('api_url must start with https:// (http:// is allowed only to this computer).');
  }
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function readLedger(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { sent: {} }; }
}
function writeLedger(file, ledger) {
  fs.writeFileSync(file, JSON.stringify(ledger, null, 2));
}

function log(settings, line) {
  const stamped = `${new Date().toISOString()}  ${line}`;
  console.log(stamped);
  try { fs.appendFileSync(path.join(settings.folder, 'lyne-connector.log'), `${stamped}\n`); } catch { /* the console line is enough */ }
}

async function send(settings, filePath) {
  const bytes = fs.readFileSync(filePath);
  const envelope = sealEnvelope(settings.token, {
    file_name: path.basename(filePath),
    exported_at: fs.statSync(filePath).mtime.toISOString(),
    ...(isPdfFile(filePath) ? { content_base64: bytes.toString('base64') } : { content: bytes.toString('utf8') }),
  });
  const res = await fetch(`${settings.api_url}/list-feed/lists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'lyne-list-connector/1' },
    body: JSON.stringify(envelope),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body, sha: sha256(bytes) };
}

// ── The court record, going back ─────────────────────────────

const RECORD_COLUMNS = [
  'lyne_id', 'court', 'courtroom', 'sitting_date', 'sitting_ref', 'case_number', 'hearing_type',
  'outcome', 'outcome_label', 'reason', 'reason_label', 'next_date', 'next_time',
  'judge', 'clerk', 'called_by', 'called_at', 'in_court_at', 'recorded_at', 'note',
];

/**
 * One CSV field. Quoted when it must be; and a field a spreadsheet would run
 * as a formula (=, +, -, @) is led with an apostrophe, because a clerk's note
 * is typed by a person and this file may well be opened in Excel.
 */
function csvField(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function recordsCsv(records) {
  const lines = [RECORD_COLUMNS.join(',')];
  for (const r of records) lines.push(RECORD_COLUMNS.map((c) => csvField(r[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Write a whole file under a temporary name, flush it to disk, then give it its real name. */
function writeWhole(file, text) {
  const temp = `${file}.part`;
  const fd = fs.openSync(temp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
}

/** How this court's system takes the record: a function from records to [{ id, ref }], or null. */
function recordDelivery(settings) {
  if (settings.records_module) {
    const mod = require(path.resolve(settings.settings_dir || __dirname, settings.records_module));
    if (typeof mod.deliver !== 'function') throw new Error('records_module must export deliver(records).');
    return async (records) => (await mod.deliver(records)) || [];
  }
  if (settings.records_folder) {
    const json = String(settings.records_format || 'csv').toLowerCase() === 'json';
    return async (records) => {
      fs.mkdirSync(settings.records_folder, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = path.join(settings.records_folder, `lyne-court-record-${stamp}.${json ? 'json' : 'csv'}`);
      writeWhole(file, json ? `${JSON.stringify(records, null, 2)}\n` : recordsCsv(records));
      return records.map((r) => ({ id: r.lyne_id }));
    };
  }
  return null;
}

async function call(settings, route, envelope) {
  const res = await fetch(`${settings.api_url}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'lyne-list-connector/1' },
    body: JSON.stringify(envelope),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${route} answered ${res.status}. ${body.error || ''}`.trim());
  return body;
}

/**
 * Collect what is waiting, hand it to the court's system, confirm what it
 * took. Batches until Lyne says there is no more. Returns how many Lyne
 * recorded as delivered.
 */
async function bringRecordBack(settings, deliver) {
  const { secret } = parseToken(settings.token);
  let confirmed = 0;
  for (let round = 0; round < 50; round += 1) {
    const answer = await call(settings, '/list-feed/records/collect', sealEnvelope(settings.token, { limit: 500 }, Date.now(), 'collect'));
    if (!answer.envelope || !freshEnough(answer.envelope.ts)) throw new Error('Lyne’s answer was not recent. Check this computer’s date and time.');
    const { records, more } = openEnvelope(answer.envelope, secret, 'records');
    if (!records.length) break;
    const taken = await deliver(records);
    if (!taken.length) break;
    const ack = await call(settings, '/list-feed/records/received', sealEnvelope(settings.token, { received: taken }, Date.now(), 'received'));
    confirmed += Number(ack.recorded || 0);
    if (!more) break;
  }
  return confirmed;
}

function describe(imp) {
  if (!imp) return '';
  const days = imp.first_date === imp.last_date ? imp.first_date : `${imp.first_date} to ${imp.last_date}`;
  const parts = [`${imp.rows_loaded} matters`, `${imp.sittings_created} new and ${imp.sittings_updated} updated sittings`, days];
  if (imp.problems?.length) parts.push(`${imp.problems.length} rows need attention (see the Sessions screen in Lyne)`);
  return parts.filter(Boolean).join(', ');
}

async function main() {
  const settings = loadSettings();
  const check = flag('--check');
  const single = arg('--file');

  const files = single
    ? [path.resolve(single)]
    : fs.readdirSync(settings.folder)
      .filter((f) => EXPORT_FILE.test(f))
      .map((f) => path.join(settings.folder, f))
      .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);

  if (check) {
    const { readCourtList } = require('../src/utils/courtList');
    const { readSittingsList, looksLikeSittingsList } = require('../src/utils/sittingsList');
    for (const f of files) {
      let read;
      let where = 'row';
      if (isPdfFile(f)) {
        where = 'line';
        try {
          const { pdfLines } = require('../src/lib/pdfText');
          read = readSittingsList(await pdfLines(fs.readFileSync(f)));
        } catch (err) {
          console.log(`${path.basename(f)}: ${err.code === 'ERR_MODULE_NOT_FOUND' || /pdfjs/.test(err.message) ? 'a PDF; Lyne reads it when it arrives' : err.message}`);
          continue;
        }
      } else {
        const text = fs.readFileSync(f, 'utf8');
        const lines = text.split(/\r?\n/);
        if (looksLikeSittingsList(lines)) { read = readSittingsList(lines); where = 'line'; } else read = readCourtList(text);
      }
      console.log(`${path.basename(f)}: ${read.error || `${read.rows.length} matters readable, ${read.problems.length} not`}`);
      for (const p of read.problems.slice(0, 10)) console.log(`   ${where} ${p.row}: ${p.reason}`);
    }
    return 0;
  }

  if (!parseToken(settings.token)) {
    log(settings, 'No connection token. Set LYNE_CONNECTOR_TOKEN to the token from Lyne (Sessions → Court List Feed).');
    return 2;
  }
  assertSafeUrl(settings.api_url);

  const ledger = readLedger(settings.ledger);
  let failed = 0;
  let sent = 0;
  for (const f of flag('--records') ? [] : files) {
    const hash = sha256(fs.readFileSync(f));
    if (!single && ledger.sent[hash]) continue;
    try {
      const result = await send(settings, f);
      if (result.ok) {
        sent += 1;
        ledger.sent[hash] = { file: path.basename(f), at: new Date().toISOString() };
        writeLedger(settings.ledger, ledger);
        log(settings, `${path.basename(f)}: ${result.body.duplicate ? 'already received earlier' : 'received'}. ${describe(result.body.import)}`);
        if (settings.archive_folder) {
          fs.mkdirSync(settings.archive_folder, { recursive: true });
          fs.renameSync(f, path.join(settings.archive_folder, path.basename(f)));
        }
      } else {
        failed += 1;
        log(settings, `${path.basename(f)}: not accepted (${result.status}). ${result.body.error || ''}`);
      }
    } catch (err) {
      failed += 1;
      log(settings, `${path.basename(f)}: could not reach Lyne (${err.message}). It will be tried again next run.`);
    }
  }
  if (!flag('--records') && !sent && !failed) log(settings, 'No new exports to send.');

  if (!single) {
    const deliver = recordDelivery(settings);
    if (!deliver) {
      if (flag('--records')) log(settings, 'No records_folder or records_module in the settings, so the court record was not collected.');
    } else {
      try {
        const n = await bringRecordBack(settings, deliver);
        log(settings, n ? `Court record: ${n} outcomes handed to the court's system and confirmed to Lyne.` : 'Court record: nothing waiting.');
      } catch (err) {
        failed += 1;
        log(settings, `Court record: not collected (${err.message}). It waits in Lyne and will be tried again next run.`);
      }
    }
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  assertSafeUrl, describe, recordsCsv, csvField, recordDelivery, bringRecordBack, RECORD_COLUMNS,
};
