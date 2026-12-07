/**
 * Every INSERT in the API names columns that exist.
 *
 * The court's Stand Down wrote to queue_events.changed_by_staff_id, a column
 * that never existed, and no test touched a real database on that path, so
 * every Stand Down failed. This reads the tables and columns from
 * database/schema.sql and the migrations, and each `INSERT INTO table (…)`
 * column list from src/, and fails on any name the database does not have.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');

function knownColumns() {
  const dir = path.join(ROOT, 'database/migrations');
  const files = [path.join(ROOT, 'database/schema.sql'),
    ...fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => path.join(dir, f))];
  const tables = {};
  const table = (name) => (tables[name] = tables[name] || new Set());
  for (const file of files) {
    const sql = fs.readFileSync(file, 'utf8').replace(/--[^\n]*/g, '');
    for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+`?(\w+)`?\s*\(([\s\S]*?)\n\)\s*(?:ENGINE|;)/gi)) {
      const cols = table(m[1]);
      for (const line of m[2].split('\n')) {
        const c = line.trim().match(/^`?(\w+)`?\s+/);
        if (c && !/^(PRIMARY|FOREIGN|UNIQUE|KEY|INDEX|CONSTRAINT|CHECK|FULLTEXT)$/i.test(c[1])) cols.add(c[1]);
      }
    }
    for (const m of sql.matchAll(/ALTER TABLE\s+`?(\w+)`?([\s\S]*?);/gi)) {
      const cols = table(m[1]);
      for (const a of m[2].matchAll(/ADD COLUMN(?: IF NOT EXISTS)?\s+`?(\w+)`?/gi)) cols.add(a[1]);
      for (const a of m[2].matchAll(/CHANGE(?: COLUMN)?\s+`?\w+`?\s+`?(\w+)`?/gi)) cols.add(a[1]);
      for (const a of m[2].matchAll(/RENAME COLUMN\s+`?\w+`?\s+TO\s+`?(\w+)`?/gi)) cols.add(a[1]);
    }
    /* Migrations that add a column only when it is missing keep the statement in a string. */
    for (const m of sql.matchAll(/'ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/gi)) table(m[1]).add(m[2]);
  }
  return tables;
}

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return e.name.endsWith('.js') ? [full] : [];
  });
}

test('every INSERT in src/ names only columns the database has', () => {
  const tables = knownColumns();
  const wrong = [];
  for (const file of sourceFiles(path.join(ROOT, 'apps/backend/src'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/INSERT\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?\s*\(([^)]*)\)/gi)) {
      const where = `${path.relative(ROOT, file)}:${text.slice(0, m.index).split('\n').length}`;
      const cols = tables[m[1]];
      if (!cols) { wrong.push(`${where} inserts into ${m[1]}, which no schema or migration creates`); continue; }
      for (const raw of m[2].split(',')) {
        const col = raw.trim().replace(/`/g, '');
        if (/^\w+$/.test(col) && !cols.has(col)) wrong.push(`${where} inserts ${m[1]}.${col}, which the database does not have`);
      }
    }
  }
  assert.deepEqual(wrong, [], 'Use the column the table has (database/schema.sql and the migrations), or add the column in a new migration.');
});
