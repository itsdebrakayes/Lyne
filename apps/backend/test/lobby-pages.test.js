/**
 * The lobby screen shows every line, four to a page, and turns its pages
 * (src/display/display.js). A page that never came round would hide a
 * courtroom from the people waiting for it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeClock, makeRoom, makeHall, openPage } = require('./helpers/lobbyPage');

const courts = (n) => Array.from({ length: n }, (_, i) => ({ service: `Court No. ${i + 1}`, waiting: i, next: i ? [`C-${i}`, `C-${i + 1}`] : [] }));
const plain = (text) => text.replace(/\u00a0/g, ' ');

/* What the page now shows: each card's name and number, and the page label. */
function shown(els) {
  const cards = els.lines.children.filter((c) => !c.className.includes('blank'));
  return {
    names: cards.map((c) => plain(c.children[0].children[0].textContent)),
    next: cards.map((c) => c.children[1].textContent),
    places: els.lines.children.length,
    label: els.page.textContent,
  };
}

async function open(lines) {
  const clock = makeClock();
  const hall = makeHall(clock, 1, lines);
  const { els } = openPage({ clock, room: makeRoom(clock), feed: hall.feed, owner: 'tv' });
  await clock.run(1000);
  return { clock, hall, els };
}

test('up to four lines share one page that never turns, each with only the number that is next', async () => {
  const { clock, els } = await open(courts(4));
  const first = shown(els);
  assert.deepEqual(first, { names: ['Court No. 1', 'Court No. 2', 'Court No. 3', 'Court No. 4'], next: ['No Wait', 'C-1', 'C-2', 'C-3'], places: 4, label: '' });
  await clock.run(60000);
  assert.deepEqual(shown(els), first);
});

test('more lines turn in pages of four until every line has been shown, then start again', async () => {
  const { clock, els } = await open(courts(14));
  const pages = [];
  for (let i = 0; i < 5; i++) { pages.push(shown(els)); await clock.run(6000); }
  assert.deepEqual(pages.map((p) => p.label), ['Page 1 Of 4', 'Page 2 Of 4', 'Page 3 Of 4', 'Page 4 Of 4', 'Page 1 Of 4']);
  assert.deepEqual(pages.slice(0, 4).flatMap((p) => p.names), courts(14).map((l) => l.service));
  assert.ok(pages.every((p) => p.places === 4), 'the last page keeps its four places, so its cards stay the same size');
});

test('a page is not turned while a call covers the screen, and gets the rest of its time after', async () => {
  const { clock, hall, els } = await open(courts(8));
  await clock.run(2000);
  hall.call('T-1', null, 'Court No. 2', 3500);
  let covered = 0;
  const calling = () => Boolean(els.call && els.call.className.includes('show'));
  for (let i = 0; i < 400 && (covered === 0 || calling()); i++) {
    await clock.run(100);
    if (calling()) { covered += 100; assert.equal(els.page.textContent, 'Page 1 Of 2'); }
  }
  assert.ok(covered > 5000, `the call was on screen (${covered} ms)`);
  await clock.run(500);
  assert.equal(els.page.textContent, 'Page 1 Of 2', 'not turned the moment the call ends');
  await clock.run(6000);
  assert.equal(els.page.textContent, 'Page 2 Of 2');
});

test('lines that open and close through the day leave no page out of range', async () => {
  const lines = courts(9);
  const { clock, els } = await open(lines);
  await clock.run(12000);
  assert.equal(els.page.textContent, 'Page 3 Of 3');
  lines.length = 5;
  await clock.run(3500);
  assert.match(els.page.textContent, /^Page [12] Of 2$/);
  lines.length = 0;
  await clock.run(3500);
  assert.equal(els.page.textContent, '');
  assert.equal(els.lines.children[0].children[0].textContent, 'No Lines Open');
});
