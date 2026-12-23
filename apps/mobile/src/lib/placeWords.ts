/**
 * placeWords — what the place that serves you is called, per sector.
 *
 * Most screens browse many organisations at once and stay neutral (see
 * sectorTerms.ts). A line or a ticket belongs to ONE organisation, so it can
 * use that organisation's words: a patient is not "at the counter", they are
 * being seen, and a hospital opens rooms, not counters.
 *
 * "Rooms" and not "beds": the number is staffed rooms taking patients (the
 * counters a clinician has opened), not free beds. Lyne does not track bed
 * occupancy, and a figure labelled "beds available" would claim it did.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from './apiClient';

export interface PlaceWords {
  /** Where you show your code: "the counter". */
  desk: string;
  /** Who to ask when stuck or when a call is missed, mid-sentence: "a member of staff". */
  helpDesk: string;
  /** Map legend for the person being served now. */
  beingServed: string;
  /** Upper-case stat label. */
  desksOpen: string;
  /** Ticket banner while being served. */
  servedTitle: string;
  servedBody: string;
  /** Under "Now" on the ticket. */
  nowLabel: string;
  /** Under the expected time on the ticket. */
  etaLabel: string;
  /** Ticket field labels, upper-cased by the ticket. */
  locationLabel: string;
  locationsLabel: string;
  serviceLabel: string;
  /** "3 counters open" on the branch page. */
  desksOpenCount: (n: number) => string;
  /** The line is empty. */
  freeNow: string;
  /** Status line once called. */
  calledStatus: string;
  /** Status line while being served. */
  servedStatus: string;
  /** "Could not finish" explanation. */
  incompleteHint: string;
  incompleteBody: string;
}

const DEFAULT: PlaceWords = {
  desk: 'the counter',
  helpDesk: 'a member of staff',
  beingServed: 'At the counter',
  desksOpen: 'COUNTERS OPEN',
  servedTitle: "You're at the counter",
  servedBody: 'you are being served now.',
  nowLabel: 'at the counter',
  etaLabel: 'seen at about',
  locationLabel: 'Branch',
  locationsLabel: 'Branches',
  serviceLabel: 'Service',
  desksOpenCount: (n) => `${n} ${n === 1 ? 'counter' : 'counters'} open`,
  freeNow: 'The counter is free. Join now and you should be seen as soon as you arrive.',
  calledStatus: "It's your turn. Head to the counter",
  servedStatus: 'You are being served now',
  incompleteHint: 'For when you reached the counter but could not finish',
  incompleteBody: 'Use this if you reached the counter but could not finish. The branch will see the visit as incomplete, and you can join the line again whenever you are ready.',
};

const BY_SECTOR: Record<string, PlaceWords> = {
  healthcare: {
    desk: 'the front desk',
    helpDesk: 'the front desk',
    beingServed: 'Being seen',
    desksOpen: 'ROOMS OPEN',
    servedTitle: "You're being seen",
    servedBody: 'you are with the care team now.',
    nowLabel: 'being seen',
    etaLabel: 'seen at about',
    locationLabel: 'Hospital',
    locationsLabel: 'Hospitals',
    serviceLabel: 'Department',
    desksOpenCount: (n) => `${n} ${n === 1 ? 'room' : 'rooms'} open`,
    freeNow: 'No one is waiting. Join now and you should be seen soon after you arrive.',
    calledStatus: "It's your turn. Head to the front desk",
    servedStatus: 'You are being seen now',
    incompleteHint: 'For when you were seen but could not finish your visit',
    incompleteBody: 'Use this if you were seen but could not finish, for example because you still need a test or an order. The hospital will see the visit as incomplete, and you can join the line again whenever you are ready.',
  },
  /* A court has two kinds of line: a courtroom, which calls matters from the
     list, and walk-in offices such as the Registry. Both are run by a clerk,
     so the words are the clerk's and fit either. How a matter ended is the
     courtroom clerk's to record; the ticket hides "incomplete" for those. */
  judiciary: {
    desk: 'the clerk',
    helpDesk: 'the information desk',
    beingServed: 'With the clerk',
    desksOpen: 'DESKS OPEN',
    servedTitle: "You're with the clerk",
    servedBody: 'your matter is being dealt with now.',
    nowLabel: 'with the clerk',
    etaLabel: 'called at about',
    locationLabel: 'Court',
    locationsLabel: 'Courts',
    serviceLabel: 'Go to',
    desksOpenCount: (n) => `${n} ${n === 1 ? 'desk' : 'desks'} open`,
    freeNow: 'No one is waiting. Join now and you should be seen soon after you arrive.',
    calledStatus: "It's your turn. Go to the clerk",
    servedStatus: 'Your matter is being dealt with',
    incompleteHint: 'For when you reached the clerk but could not finish',
    incompleteBody: 'Use this if you reached the clerk but could not finish. The court will see the visit as incomplete, and you can join the line again whenever you are ready.',
  },
};

export function placeWords(sector?: string | null): PlaceWords {
  return (sector && BY_SECTOR[sector]) || DEFAULT;
}

/** "Court" or "Courts", for however many an organisation has. */
export const placesLabel = (w: PlaceWords, n: number) => (n === 1 ? w.locationLabel : w.locationsLabel);
/** "2 courts". */
export const countPlaces = (w: PlaceWords, n: number) => `${n} ${placesLabel(w, n).toLowerCase()}`;
/** The same for a list of locations from many organisations, by their sectors: "3 places" when their words differ. */
export function countLocations(sectors: Array<string | null | undefined>): string {
  const words = sectors.map(placeWords);
  const same = words.length > 0 && words.every(w => w.locationsLabel === words[0].locationsLabel);
  return same ? countPlaces(words[0], words.length) : `${words.length} ${words.length === 1 ? 'place' : 'places'}`;
}

/** Each organisation's sector, by id, from the cached public list. */
export function useSectors(enabled = true): Map<string, string> {
  const { data } = useQuery({
    queryKey: ['mobile-businesses'],
    queryFn: () => api.get<Array<{ id: string; sector?: string | null }>>('/businesses', false),
    staleTime: 5 * 60_000,
    enabled,
  });
  return useMemo(() => new Map((data || []).flatMap(b => (b.sector ? [[b.id, b.sector] as const] : []))), [data]);
}

export function useBusinessSector(businessId?: string | null): string | null {
  return useSectors(!!businessId).get(businessId || '') || null;
}

export function usePlaceWords(businessId?: string | null): PlaceWords {
  return placeWords(useBusinessSector(businessId));
}
