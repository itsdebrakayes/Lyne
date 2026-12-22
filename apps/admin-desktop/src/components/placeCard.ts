/** Where the tour's card goes: beside the thing it describes, always wholly inside the window. */
export type Box = { top: number; left: number; width: number; height: number };
export type Side = 'top' | 'bottom' | 'left' | 'right';
type Size = { width: number; height: number };

const GAP = 12;
const EDGE = 16;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/** `side` is null when no side has room (the target nearly fills the window): the
 *  card then sits over the target, with no pointer. `arrow` is how far along the
 *  card's edge the pointer goes to meet the target. */
export function placeCard(box: Box, card: Size, win: Size, want?: Side): { side: Side | null; top: number; left: number; arrow: number } {
  const room: Record<Side, boolean> = {
    bottom: box.top + box.height + GAP + card.height <= win.height - EDGE,
    top: box.top - GAP - card.height >= EDGE,
    right: box.left + box.width + GAP + card.width <= win.width - EDGE,
    left: box.left - GAP - card.width >= EDGE,
  };
  const order: Side[] = ['bottom', 'top', 'right', 'left'];
  const side = (want && room[want] ? want : order.find((s) => room[s])) ?? null;
  const level = side === 'left' || side === 'right';
  const top = clamp(
    side === 'bottom' ? box.top + box.height + GAP : side === 'top' ? box.top - GAP - card.height : side ? box.top : win.height,
    EDGE, win.height - card.height - EDGE,
  );
  const left = clamp(
    side === 'right' ? box.left + box.width + GAP : side === 'left' ? box.left - GAP - card.width : box.left,
    EDGE, win.width - card.width - EDGE,
  );
  const aim = level ? box.top + Math.min(box.height / 2, 40) - top : box.left + Math.min(box.width / 2, 40) - left;
  return { side, top, left, arrow: clamp(aim, 20, (level ? card.height : card.width) - 20) };
}
