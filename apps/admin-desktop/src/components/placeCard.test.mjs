import test from 'node:test';
import assert from 'node:assert/strict';
import { placeCard } from './placeCard.ts';

const card = { width: 360, height: 190 };
const inside = (p, win) => p.top >= 0 && p.left >= 0 && p.top + card.height <= win.height && p.left + card.width <= win.width;
const overlaps = (p, b) => p.left < b.left + b.width && p.left + card.width > b.left && p.top < b.top + b.height && p.top + card.height > b.top;

test('the tall sidebar gets its card beside it, not off the bottom', () => {
  const win = { width: 1280, height: 800 }, nav = { top: 90, left: 8, width: 240, height: 640 };
  const p = placeCard(nav, card, win);
  assert.equal(p.side, 'right');
  assert.ok(inside(p, win) && !overlaps(p, nav));
});

test('the account button in the corner keeps its card in the window, pointer on the button', () => {
  const win = { width: 1280, height: 800 }, acct = { top: 14, left: 1090, width: 180, height: 56 };
  const p = placeCard(acct, card, win);
  assert.equal(p.side, 'bottom');
  assert.ok(inside(p, win));
  const aimed = p.left + p.arrow;
  assert.ok(aimed > acct.left && aimed < acct.left + acct.width);
});

test('wherever the target is, the card is wholly in the window', () => {
  for (const win of [{ width: 1024, height: 640 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }])
    for (let top = -100; top <= win.height; top += 90)
      for (let left = -100; left <= win.width; left += 90)
        for (const [width, height] of [[60, 40], [300, 260], [900, 500], [win.width, win.height]]) {
          const box = { top, left, width, height }, p = placeCard(box, card, win);
          assert.ok(inside(p, win), JSON.stringify({ win, box, p }));
          if (p.side && top >= 0 && left >= 0 && top + height <= win.height && left + width <= win.width) assert.ok(!overlaps(p, box), JSON.stringify({ win, box, p }));
        }
});
