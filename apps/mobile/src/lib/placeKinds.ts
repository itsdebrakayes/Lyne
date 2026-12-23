/**
 * placeKinds — the kinds of organisation Lyne serves, in the words people use
 * for them. The one list behind every title that changes from "agencies" to
 * "courts" to "hospitals" (components/ChangingText).
 *
 * placeWords.ts is the other half: the words of ONE organisation, once a person
 * is inside it.
 */
export interface PlaceKind {
  one: string;
  many: string;
  /** What you choose inside one: "courts & courtrooms". */
  inside: string;
  /** sector_profiles keys that are this kind. */
  sectors: string[];
}

export const PLACE_KINDS: PlaceKind[] = [
  { one: 'agency', many: 'agencies', inside: 'branches', sectors: ['government_revenue'] },
  { one: 'court', many: 'courts', inside: 'courtrooms', sectors: ['judiciary'] },
  { one: 'hospital', many: 'hospitals', inside: 'departments', sectors: ['healthcare'] },
  { one: 'bank', many: 'banks', inside: 'branches', sectors: ['banking'] },
  { one: 'credit union', many: 'credit unions', inside: 'branches', sectors: ['financial_services', 'microfinance'] },
  { one: 'university', many: 'universities', inside: 'campus offices', sectors: ['university'] },
  { one: 'lab', many: 'labs', inside: 'imaging centres', sectors: ['diagnostics'] },
];

/** What fits every kind at once, for a line that does not change. */
const ANY = { one: 'place', many: 'places' };

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The kinds in a list, in the order above. A sector nobody has named yet adds nothing. */
export function kindsOf(sectors: Array<string | null | undefined>): PlaceKind[] {
  return PLACE_KINDS.filter(k => sectors.some(s => !!s && k.sectors.includes(s)));
}

/** Every kind Lyne serves: "agencies & branches", "courts & courtrooms", … */
export const searchTitles = (): string[] => PLACE_KINDS.map(k => `${k.many} & ${k.inside}`);

/**
 * One title per kind that is in the list under it, and never one that is not:
 * "Hospitals near you" over a list with no hospital would be untrue.
 *   titlesFor(sectors, k => `${k.many} near you`) → ["Agencies near you", "Courts near you"]
 */
export function titlesFor(
  sectors: Array<string | null | undefined>,
  title: (words: { one: string; many: string }) => string,
): string[] {
  const kinds = kindsOf(sectors);
  return (kinds.length ? kinds : [ANY]).map(k => capital(title(k)));
}

/** One kind's words when a list of organisations is all that kind, else "place / places". */
export function wordsFor(sectors: Array<string | null | undefined>): { one: string; many: string } {
  const kinds = kindsOf(sectors);
  return kinds.length === 1 && sectors.every(s => !!s && kinds[0].sectors.includes(s)) ? kinds[0] : ANY;
}
