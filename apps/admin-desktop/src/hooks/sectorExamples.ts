/**
 * sectorExamples — the worked examples in hints and placeholders.
 *
 * Terms (useSectorTerms) rename the nouns; these are the sentences around
 * them. "Bring two payslips" teaches a credit union what a good checklist item
 * looks like and teaches a hospital nothing, so each sector gets examples from
 * its own counter, or bedside. Government wording is the fallback.
 */
export interface SectorExamples {
  /** The "Keep it concrete" hint: a good item and a vague one. */
  concreteGood: string;
  concreteVague: string;
  bringPlaceholder: string;
  preparePlaceholder: string;
  /** What was missing on an incomplete visit. */
  missingPlaceholder: string;
  /** What must not be typed into that note. */
  sensitiveWarning: string;
}

const DEFAULT: SectorExamples = {
  concreteGood: 'Bring two payslips',
  concreteVague: 'bring all documents',
  bringPlaceholder: 'e.g. Two recent payslips',
  preparePlaceholder: 'e.g. Complete the loan application',
  missingPlaceholder: 'e.g. Proof of address was older than three months',
  sensitiveWarning: 'Do not enter account balances or sensitive financial details.',
};

const BY_SECTOR: Record<string, SectorExamples> = {
  healthcare: {
    concreteGood: 'Bring the imaging order from your doctor',
    concreteVague: 'bring your paperwork',
    bringPlaceholder: 'e.g. Imaging order from your doctor',
    preparePlaceholder: 'e.g. Do not eat for 8 hours before the scan',
    missingPlaceholder: 'e.g. No imaging order; sent back to the referring doctor',
    sensitiveWarning: 'Keep it to what was missing. Do not enter diagnoses or clinical notes.',
  },
};

export function sectorExamples(sector?: string | null): SectorExamples {
  return (sector && BY_SECTOR[sector]) || DEFAULT;
}

/** A line the first-run setup offers, ready to tick. */
export interface SuggestedLine {
  name: string;
  /** Printed before the number: "TRN" gives TRN-014. */
  prefix: string;
  minutes: number;
  /** Ticked before the person has touched anything. */
  usual?: boolean;
}

const ASK: SuggestedLine = { name: 'General Enquiries', prefix: 'ENQ', minutes: 8, usual: true };
const LENDER: SuggestedLine[] = [
  { name: 'Teller Services', prefix: 'TEL', minutes: 6, usual: true },
  { name: 'Loan Applications', prefix: 'LON', minutes: 25, usual: true },
  { name: 'New Accounts', prefix: 'NEW', minutes: 20, usual: true },
  { name: 'Loan Payments', prefix: 'PAY', minutes: 7 },
  { name: 'Card Services', prefix: 'CRD', minutes: 12 },
  ASK,
];

/** What each kind of organisation usually runs. A sector missing here is
 *  offered general lines only, never another sector's. */
const LINES: Record<string, SuggestedLine[]> = {
  government_revenue: [
    { name: 'TRN Registration', prefix: 'TRN', minutes: 24, usual: true },
    { name: 'Tax Payments', prefix: 'PAY', minutes: 9, usual: true },
    { name: 'Income Tax Filing', prefix: 'INC', minutes: 18, usual: true },
    { name: 'GCT Registration', prefix: 'GCT', minutes: 21, usual: true },
    { name: 'Property Tax', prefix: 'PRP', minutes: 11 },
    { ...ASK, usual: false },
  ],
  judiciary: [
    { name: 'Court No. 1', prefix: 'A', minutes: 12, usual: true },
    { name: 'Court No. 2', prefix: 'B', minutes: 12, usual: true },
    { name: 'Court No. 3', prefix: 'C', minutes: 12 },
    { name: 'Civil Registry', prefix: 'CR', minutes: 12, usual: true },
    { name: 'Traffic Ticket Payments', prefix: 'TT', minutes: 7 },
    { name: 'Information Desk', prefix: 'ID', minutes: 4, usual: true },
  ],
  healthcare: [
    { name: 'Registration', prefix: 'REG', minutes: 8, usual: true },
    { name: 'Outpatient Clinic', prefix: 'OPC', minutes: 20, usual: true },
    { name: 'Pharmacy', prefix: 'PHA', minutes: 9, usual: true },
    { name: 'Laboratory', prefix: 'LAB', minutes: 10 },
    { name: 'Medical Records', prefix: 'MED', minutes: 12 },
    ASK,
  ],
  diagnostics: [
    { name: 'Registration', prefix: 'REG', minutes: 8, usual: true },
    { name: 'X-Ray', prefix: 'XRY', minutes: 15, usual: true },
    { name: 'Ultrasound', prefix: 'ULT', minutes: 25, usual: true },
    { name: 'Blood Tests', prefix: 'BLD', minutes: 10 },
    { name: 'Results Collection', prefix: 'RES', minutes: 5 },
    ASK,
  ],
  university: [
    { name: 'Admissions', prefix: 'ADM', minutes: 15, usual: true },
    { name: 'Fee Payments', prefix: 'FEE', minutes: 8, usual: true },
    { name: 'Registration', prefix: 'REG', minutes: 12, usual: true },
    { name: 'Transcripts', prefix: 'TRA', minutes: 10 },
    { name: 'Financial Aid', prefix: 'AID', minutes: 20 },
    ASK,
  ],
  financial_services: LENDER,
  microfinance: LENDER.filter((l) => l.name !== 'Card Services'),
  banking: LENDER,
};
const GENERAL: SuggestedLine[] = [
  ASK,
  { name: 'New Applications', prefix: 'NEW', minutes: 20, usual: true },
  { name: 'Payments', prefix: 'PAY', minutes: 7 },
  { name: 'Document Pick-Up', prefix: 'DOC', minutes: 5 },
];

export const suggestedLines = (sector?: string | null): SuggestedLine[] => (sector && LINES[sector]) || GENERAL;

/** The letters before a number, for a line somebody typed in. Never one already
 *  taken: two lines printing COU-014 would call two people at once. */
export function linePrefix(name: string, taken: string[]): string {
  const room = /^court(?:room)?\s*(?:no\.?\s*)?(\d{1,2})$/i.exec(name.trim());
  const letter = room && Number(room[1]) >= 1 && Number(room[1]) <= 26 ? String.fromCharCode(64 + Number(room[1])) : '';
  const base = letter || name.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || 'LN';
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}${n}`)) n += 1;
  return `${base}${n}`;
}
