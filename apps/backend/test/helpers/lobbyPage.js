/**
 * The lobby screen's own page script (src/display/display.js), run against a
 * fake clock, a fake speech engine and a "room" that hears every sound, so a
 * test can move hours of a waiting hall by in a moment.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SCRIPT = fs.readFileSync(path.join(__dirname, '../../src/display/display.js'), 'utf8');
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
    addEventListener() {},
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);
  return { synth, els };
}

/* A court's waiting hall: calls are added with the millisecond they were made,
   and `lines` is the live list of its lines. */
function makeHall(clock, sayTimes = 2, lines = []) {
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
      lines,
      server_time: new Date(BASE + clock.now).toISOString(),
      refresh_seconds: 3,
      page: 'v1',
    }),
  };
}

module.exports = { BASE, makeClock, makeRoom, makeLocks, makeHall, openPage };
