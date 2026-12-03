/**
 * pdfText.js — the printed lines of a PDF, as a person reads them.
 *
 * A court list PDF is a Word document printed to PDF. Its text comes out as
 * scattered pieces with positions; this puts the pieces back into lines, top to
 * bottom and left to right, and marks a wide gap between two pieces (a column
 * break in a table) with " | ", so a parser can tell the columns apart.
 *
 * pdf.js runs with eval switched off and no fonts or scripts loaded: the file
 * is only read, never rendered, and nothing in it can run (CVE-2024-4367 was a
 * font-eval bug; isEvalSupported:false is the fix).
 */
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 400;

let pdfjsPromise = null;
function pdfjs() {
  pdfjsPromise = pdfjsPromise || import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const isPdf = (buf) => Buffer.isBuffer(buf) && buf.subarray(0, 5).toString('latin1') === '%PDF-';

/**
 * Group one page's text pieces into lines. Pieces whose baselines are within
 * half a line of each other are one line, so a raised "TH" after "12" joins
 * its date instead of becoming a line of its own.
 */
function pageLines(items) {
  const pieces = items
    .filter((it) => typeof it.str === 'string' && it.str.trim() !== '')
    .map((it) => ({
      text: it.str,
      x: it.transform[4],
      y: it.transform[5],
      w: it.width || 0,
      h: Math.abs(it.transform[3]) || it.height || 10,
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const rows = [];
  for (const p of pieces) {
    const row = rows.find((r) => Math.abs(r.y - p.y) <= Math.max(r.h, p.h) * 0.5);
    if (row) { row.pieces.push(p); row.h = Math.max(row.h, p.h); } else rows.push({ y: p.y, h: p.h, pieces: [p] });
  }
  rows.sort((a, b) => b.y - a.y);

  return rows.map((r) => {
    const sorted = r.pieces.sort((a, b) => a.x - b.x);
    let line = '';
    let end = null;
    for (const p of sorted) {
      if (end !== null) {
        const gap = p.x - end;
        if (gap > p.h * 2.5) line += ' | ';
        else if (gap > p.h * 0.15 && !line.endsWith(' ') && !p.text.startsWith(' ')) line += ' ';
      }
      line += p.text;
      end = p.x + p.w;
    }
    return line.replace(/\s+/g, ' ').trim();
  }).filter(Boolean);
}

/** Every line of the PDF, page after page. Throws a plain-English Error for a file that is not a readable PDF. */
async function pdfLines(buffer) {
  if (!isPdf(buffer)) throw new Error('The file is not a PDF.');
  if (buffer.length > MAX_BYTES) throw new Error(`The PDF is larger than ${MAX_BYTES / 1024 / 1024} MB.`);
  const { getDocument } = await pdfjs();
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  }).promise;
  try {
    if (doc.numPages > MAX_PAGES) throw new Error(`The PDF has ${doc.numPages} pages; send at most ${MAX_PAGES}.`);
    const lines = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      lines.push(...pageLines(content.items));
      page.cleanup();
    }
    if (!lines.length) throw new Error('The PDF has no text in it. A scanned list must be typed or exported from the case system instead.');
    return lines;
  } finally {
    await doc.destroy();
  }
}

module.exports = { pdfLines, isPdf, pageLines, MAX_BYTES };
