/** The places a guided tour can point at. A screen marks one with {...spot('people')},
 *  and a step names it, so a step can only ever land on the thing it was written for. */
export type TourSpot =
  | 'nav' | 'period' | 'next' | 'account' | 'line-now' | 'ask'
  | 'people' | 'desks' | 'clock-in' | 'ticket' | 'timers' | 'code' | 'actions'
  | `tab-${string}`;

export const spot = (name: TourSpot) => ({ 'data-tour': name });
export const findSpot = (name: TourSpot) => document.querySelector(`[data-tour="${name}"]`);
