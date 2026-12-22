/**
 * The lobby screen never says two calls at once (src/display/display.js).
 *
 * The real page script runs against a fake clock, a fake speech engine and a
 * "room" that hears every chime and every saying. Several desks call in the
 * same instant; the room must hear each call chimed and said in full, as many
 * times as the screen is set to, in the order the calls were made, before the
 * next one starts. Two copies of the page on one device must take turns.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeClock, makeRoom, makeLocks, makeHall, openPage } = require('./helpers/lobbyPage');

const said = (room, owner) => room.heard.filter((s) => s.kind === 'voice' && (!owner || s.owner === owner)).map((s) => s.text);

test('calls made at the same moment are said one after another, each in full, in the order they were made', async () => {
  const clock = makeClock();
  const room = makeRoom(clock);
  const hall = makeHall(clock, 2);
  openPage({ clock, room, feed: hall.feed, owner: 'tv' });
  await clock.run(4000);   // the first load announces nothing

  hall.call('T-2', 'Simone Reid', 'Court No. 4', 5002);
  hall.call('T-1', 'Marcus Hall', 'Court No. 2', 5001);
  hall.call('T-3', 'Keisha Brown', 'Court No. 1', 5003);
  await clock.run(3500);
  /* Made a moment before T-2 and T-3, but it reaches the screen later. */
  hall.call('T-0', 'Damion Grant', 'Court No. 5', 5000);
  await clock.run(120000);

  assert.deepEqual(room.overlaps, [], 'nothing is ever said or chimed over anything else');
  const sentence = (n, name, court) => `Number T ${n}. ${name}. Please go to Court Number ${court}.`;
  assert.deepEqual(said(room), [
    sentence('one', 'Marcus Hall', 2), sentence('one', 'Marcus Hall', 2),
    sentence('zero', 'Damion Grant', 5), sentence('zero', 'Damion Grant', 5),
    sentence('two', 'Simone Reid', 4), sentence('two', 'Simone Reid', 4),
    sentence('three', 'Keisha Brown', 1), sentence('three', 'Keisha Brown', 1),
  ]);

  /* Each call's chime comes after the call before it has finished being said. */
  const chimes = room.heard.filter((s) => s.kind === 'chime');
  const voices = room.heard.filter((s) => s.kind === 'voice');
  for (let call = 1; call < 4; call++) {
    const lastOfPrevious = voices[call * 2 - 1];
    const firstChimeNote = chimes[call * 2];
    assert.ok(firstChimeNote.start >= lastOfPrevious.end, `call ${call + 1} waits for call ${call}`);
  }
});

test('a call is said as many times as the screen is set to', async () => {
  const clock = makeClock();
  const room = makeRoom(clock);
  const hall = makeHall(clock, 3);
  openPage({ clock, room, feed: hall.feed, owner: 'tv' });
  await clock.run(4000);
  hall.call('T-1', null, 'Court No. 2', 5001);
  hall.call('T-3', null, 'Court No. 1', 5003);
  await clock.run(120000);
  assert.deepEqual(room.overlaps, []);
  assert.deepEqual(said(room), [
    ...Array(3).fill('Number T one. Please go to Court Number 2.'),
    ...Array(3).fill('Number T three. Please go to Court Number 1.'),
  ]);
});

test('a speech engine that never reports an end is stopped before the next call is said', async () => {
  const clock = makeClock();
  const room = makeRoom(clock);
  const hall = makeHall(clock, 2);
  const page = openPage({ clock, room, feed: hall.feed, owner: 'tv' });
  await clock.run(4000);
  page.synth.stuckOnce = true;
  hall.call('T-1', 'Marcus Hall', 'Court No. 2', 5001);
  hall.call('T-3', 'Keisha Brown', 'Court No. 1', 5003);
  await clock.run(180000);
  assert.deepEqual(room.overlaps, []);
  assert.equal(said(room).filter((t) => t.includes('Keisha')).length, 2, 'the next call is still said in full');
});

test('two copies of the screen on one device take turns', async () => {
  const clock = makeClock();
  const room = makeRoom(clock);
  const hall = makeHall(clock, 2);
  const locks = makeLocks();
  openPage({ clock, room, feed: hall.feed, owner: 'tab-a', locks });
  await clock.run(1300);   // the second copy polls on a different beat
  openPage({ clock, room, feed: hall.feed, owner: 'tab-b', locks });
  await clock.run(4000);
  hall.call('T-1', 'Marcus Hall', 'Court No. 2', 9001);
  hall.call('T-3', 'Keisha Brown', 'Court No. 1', 9003);
  await clock.run(180000);
  assert.deepEqual(room.overlaps, []);
  assert.equal(said(room, 'tab-a').length, 4);
  assert.equal(said(room, 'tab-b').length, 4);
});

test('the room really does hear an overlap when two copies do not take turns (the check can fail)', async () => {
  const clock = makeClock();
  const room = makeRoom(clock);
  const hall = makeHall(clock, 2);
  openPage({ clock, room, feed: hall.feed, owner: 'tab-a' });
  await clock.run(1300);
  openPage({ clock, room, feed: hall.feed, owner: 'tab-b' });
  await clock.run(4000);
  hall.call('T-1', 'Marcus Hall', 'Court No. 2', 9001);
  await clock.run(60000);
  assert.ok(room.overlaps.length > 0);
});
