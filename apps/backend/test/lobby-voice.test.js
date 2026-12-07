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
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SCRIPT = fs.readFileSync(path.join(__dirname, '../src/display/display.js'), 'utf8');
const BASE = Date.UTC(2026, 11, 5, 15, 0, 0);
const MS_PER_WORD = 400;

function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const add = (fn, ms, every) => {
    const id = ++seq;
    timers.set(id, { id, at: now + Math.max(0, Number(ms) || 0), fn, every });
    return id;
  };
  return {
    get now() { return now; },
    setTimeout: (fn, ms) => add(fn, ms, 0),
    setInterval: (fn, ms) => add(fn, ms, Math.max(1, Number(ms) || 1)),
    clear: (id) => { timers.delete(id); },
    /* Moves time on, firing timers in order and letting promises settle
       between them (the page's device lock is a promise). */
    async run(ms) {
      const until = now + ms;
      for (;;) {
        let next = null;
        for (const t of timers.values()) {
          if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
        }
        if (!next) break;
        now = next.at;
        if (next.every) next.at = now + next.every; else timers.delete(next.id);
        next.fn();
        await new Promise((r) => setImmediate(r));
      }
      now = until;
    },
  };
}

/* Everything that makes a sound, as heard in the room. */
function makeRoom(clock) {
  const room = { active: new Set(), heard: [], overlaps: [] };
  room.start = (owner, kind, text) => {
    for (const other of room.active) {
      const sameChime = other.kind === 'chime' && kind === 'chime' && other.owner === owner;
      if (!sameChime) room.overlaps.push(`${owner} ${kind} "${text}" over ${other.owner} ${other.kind} "${other.text}"`);
    }
    const sound = { owner, kind, text, start: clock.now, end: null };
    room.active.add(sound);
    room.heard.push(sound);
    return sound;
  };
  room.stop = (sound) => { if (sound && room.active.delete(sound)) sound.end = clock.now; };
  return room;
}

function makeSynth(clock, room, owner) {
  const queue = [];
  let current = null;
  const synth = {
    stuckOnce: false,
    get speaking() { return Boolean(current); },
    get pending() { return queue.length > 0; },
    getVoices: () => [{ lang: 'en-GB', name: 'Test' }],
    speak(u) { queue.push(u); if (!current) clock.setTimeout(next, 30); },
    cancel() {
      queue.length = 0;
      if (current) { clock.clear(current.timer); room.stop(current.sound); current = null; }
    },
  };
  function next() {
    if (current) return;
    const u = queue.shift();
    if (!u) return;
    current = u;
    u.sound = u.volume === 0 ? null : room.start(owner, 'voice', u.text);
    if (u.onstart) u.onstart();
    if (synth.stuckOnce && u.volume !== 0) { synth.stuckOnce = false; return; }
    u.timer = clock.setTimeout(() => {
      room.stop(u.sound);
      current = null;
      if (u.onend) u.onend();
      next();
    }, u.text.split(' ').length * MS_PER_WORD);
  }
  return synth;
}

function makeAudio(clock, room, owner) {
  return function AudioContext() {
    this.state = 'running';
    Object.defineProperty(this, 'currentTime', { get: () => clock.now / 1000 });
    this.destination = {};
    this.resume = () => Promise.resolve();
    this.createGain = () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} });
    this.createOscillator = () => {
      const osc = { frequency: {}, connect() {} };
      osc.start = (at) => clock.setTimeout(() => { osc.sound = room.start(owner, 'chime', 'chime'); }, at * 1000 - clock.now);
      osc.stop = (at) => clock.setTimeout(() => room.stop(osc.sound), at * 1000 - clock.now);
      return osc;
    };
  };
}

/* The browser's Web Locks: one holder at a time, the rest in turn. */
function makeLocks() {
  let held = false;
  const waiting = [];
  const grant = () => {
    if (held || !waiting.length) return;
    held = true;
    const { cb, resolve } = waiting.shift();
    Promise.resolve(cb()).then(() => { held = false; resolve(); grant(); });
  };
  return { request: (_name, cb) => new Promise((resolve) => { waiting.push({ cb, resolve }); grant(); }) };
}

function makeNode() {
  return {
    textContent: '', className: '', style: {}, children: [],
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; },
  };
}

function openPage({ clock, room, feed, owner, locks }) {
  const els = {};
  const document = {
    title: '',
    getElementById: (id) => els[id] || (els[id] = makeNode()),
    querySelector: () => makeNode(),
    createElement: () => makeNode(),
    createTextNode: (text) => ({ textContent: text }),
    addEventListener() {},
  };
  function XMLHttpRequest() {
    this.readyState = 0;
    this.open = () => {};
    this.send = () => clock.setTimeout(() => {
      this.readyState = 4;
      this.status = 200;
      this.responseText = JSON.stringify(feed());
      this.onreadystatechange();
    }, 20);
  }
  const synth = makeSynth(clock, room, owner);
  const ctx = {
    document,
    XMLHttpRequest,
    Date: class extends Date {
      constructor(...a) { if (a.length) super(...a); else super(BASE + clock.now); }
      static now() { return BASE + clock.now; }
    },
    location: { pathname: `/display/${'x'.repeat(43)}`, search: '', reload() {} },
    navigator: locks ? { locks } : {},
    setTimeout: clock.setTimeout,
    setInterval: clock.setInterval,
    clearTimeout: clock.clear,
    clearInterval: clock.clear,
    speechSynthesis: synth,
    SpeechSynthesisUtterance: function SpeechSynthesisUtterance(text) { this.text = text; this.volume = 1; },
    AudioContext: makeAudio(clock, room, owner),
    Promise,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);
  return { synth, els };
}

/* A court's waiting hall: calls are added with the millisecond they were made. */
function makeHall(clock, sayTimes = 2) {
  const serving = [];
  return {
    call(ticket, name, where, msAfterBase) {
      serving.push({ ticket, name, service: 'Traffic Court', counter: where, state: 'called', called_at: new Date(BASE + msAfterBase).toISOString() });
    },
    feed: () => ({
      organisation: 'Test Court', branch: 'Waiting Hall', screen: 'Hall', say_times: sayTimes,
      /* Newest first, as the server sends them, but shuffled within a moment:
         the page must order by the time each call was made. */
      serving: serving.slice().sort((a, b) => (a.ticket === 'T-2' ? -1 : b.ticket === 'T-2' ? 1 : b.called_at.localeCompare(a.called_at))),
      lines: [],
      server_time: new Date(BASE + clock.now).toISOString(),
      refresh_seconds: 3,
      page: 'v1',
    }),
  };
}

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
