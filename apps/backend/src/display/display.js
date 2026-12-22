/* The lobby display. Written in ES5 with XMLHttpRequest on purpose: the browsers
   built into televisions and signage players are often years old, and this
   page has to run on whatever the organisation already owns.

   Every value from the server is written with textContent, never as HTML.

   A new call (or a Call Again from the desk) takes over the whole screen: the
   number, the name if this screen shows names, and where to go, said aloud as
   many times as the screen is set to (say_times; 0 is a chime only).

   Calls never talk over each other. They wait in one line, in the order they
   were made (to the millisecond), and each one is shown, chimed and said in
   full before the next begins, however many desks call at once. Two copies of
   this page on one device take turns as well (see withVoice).

   Options in the page address:
     ?sound=0     no chime and no voice
     ?lines=0     hide the Waiting column (a screen that only calls numbers) */
(function () {
  'use strict';

  var parts = window.location.pathname.split('/');
  var token = parts[parts.length - 1] || '';
  var query = window.location.search || '';
  var soundOn = !/[?&]sound=0\b/.test(query);
  var showLines = !/[?&]lines=0\b/.test(query);

  var CALL_MS = 9000;          // how long a call stays up when it is not spoken
  var AFTER_SPEECH_MS = 1800;  // and how long after its last saying ends
  var CHIME_MS = 900;          // the chime finishes before the voice starts
  var BETWEEN_SAYINGS_MS = 700;
  var GAP_MS = 450;            // the screen is clear this long between two calls
  var STALE_MS = 5 * 60 * 1000;   // a call this old when its turn comes is not said

  var el = function (id) { return document.getElementById(id); };
  var make = function (tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  var clear = function (node) { while (node.firstChild) node.removeChild(node.firstChild); };

  var known = {};          // calls already announced: ticket|called_at
  var firstLoad = true;
  var failures = 0;
  var refreshMs = 5000;
  var pageVersion = null;
  var sayTimes = 2;
  var audio = null;
  var unlocked = false;
  var hushed = false;
  var calls = [];          // not yet started, in the order they were made
  var busy = false;        // a call is on screen; no other starts until it ends
  var skew = 0;            // the server's clock minus this one
  var startedAt = Date.now();

  if (!showLines) {
    var linesSection = document.querySelector('.lines');
    if (linesSection) linesSection.style.display = 'none';
  }

  /* ── clock ─────────────────────────────────────────────────────────── */
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function tick() {
    var d = new Date();
    var h = d.getHours(); var m = d.getMinutes();
    var suffix = h >= 12 ? 'PM' : 'AM';
    h = h % 12; if (h === 0) h = 12;
    el('clock').textContent = h + ':' + (m < 10 ? '0' : '') + m + ' ' + suffix;
    el('date').textContent = DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
    /* A television left on for days reloads once a night, at 3 a.m., when
       nobody is waiting, rather than on a timer in the middle of the day. */
    if (d.getHours() === 3 && Date.now() - startedAt > 20 * 60 * 60 * 1000) window.location.reload();
  }

  /* ── sound ─────────────────────────────────────────────────────────── */
  function audioContext() {
    if (audio) return audio;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audio = new Ctx(); } catch (e) { audio = null; }
    return audio;
  }

  /* Most browsers keep a page silent until someone touches it. A signage
     player set to allow sound never shows the prompt; a plain browser shows it
     until somebody taps the screen or presses OK on the remote once. */
  function checkSound() {
    var ctx = soundOn ? audioContext() : null;
    unlocked = Boolean(ctx && ctx.state === 'running');
    el('sound').className = 'sound' + (soundOn && ctx && !unlocked ? ' show' : '');
  }

  function unlock() {
    if (!soundOn) return;
    var ctx = audioContext();
    if (ctx && ctx.state === 'suspended' && ctx.resume) {
      try { ctx.resume().then(checkSound, checkSound); } catch (e) { /* older: resume() returns nothing */ }
    }
    if (!hushed && window.speechSynthesis && window.SpeechSynthesisUtterance) {
      hushed = true;
      try {
        var hush = new window.SpeechSynthesisUtterance(' ');
        hush.volume = 0;
        window.speechSynthesis.speak(hush);
      } catch (e) { /* a screen that cannot speak still chimes and shows the call */ }
    }
    window.setTimeout(checkSound, 300);
  }

  function chime() {
    var ctx = soundOn ? audioContext() : null;
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      var now = ctx.currentTime;
      [[660, 0], [880, 0.22]].forEach(function (note) {
        var osc = ctx.createOscillator(); var gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = note[0];
        gain.gain.setValueAtTime(0.0001, now + note[1]);
        gain.gain.exponentialRampToValueAtTime(0.25, now + note[1] + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note[1] + 0.5);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(now + note[1]); osc.stop(now + note[1] + 0.55);
      });
    } catch (e) { /* the number is still on the screen */ }
  }

  var DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  /* "T-005" is said "T, zero zero five": letter by letter, digit by digit, so
     nobody mistakes fifteen for fifty across a hall. */
  function sayTicket(ticket) {
    var out = [];
    var s = String(ticket).toUpperCase();
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c >= '0' && c <= '9') out.push(DIGITS[+c]);
      else if (c >= 'A' && c <= 'Z') out.push(c);
    }
    return out.join(' ');
  }
  function sayPlace(place) {
    return String(place).replace(/\bNo\.\s*/g, 'Number ').replace(/#\s*/g, 'Number ');
  }
  function sentence(call) {
    var words = 'Number ' + sayTicket(call.ticket) + '.';
    if (call.name) words += ' ' + call.name.replace(/\.$/, '') + '.';
    words += ' Please go to ' + sayPlace(call.where) + '.';
    return words;
  }

  function pickVoice() {
    var voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    var prefer = ['en-JM', 'en-GB', 'en-US', 'en'];
    for (var p = 0; p < prefer.length; p++) {
      for (var v = 0; v < voices.length; v++) {
        if (String(voices[v].lang || '').replace('_', '-').indexOf(prefer[p]) === 0) return voices[v];
      }
    }
    return null;
  }

  /* One voice per device: two copies of this page in one browser (two tabs,
     or a page and its preview) take turns through a lock the browser holds
     for them. fn(release) runs once the turn is this page's; a browser
     without locks has one copy of the page and runs it at once. */
  function withVoice(fn) {
    var locks = window.navigator && window.navigator.locks;
    var ran = false;
    var run = function (release) { if (!ran) { ran = true; fn(release); } };
    if (!locks || !locks.request || !window.Promise) { run(function () {}); return; }
    try {
      locks.request('lyne-lobby-voice', function () {
        return new window.Promise(function (resolve) { run(resolve); });
      }).then(null, function () { run(function () {}); });
    } catch (e) { run(function () {}); }
  }

  /* Waits until the speech engine has nothing left to say. */
  function whenQuiet(synth, fn) {
    var waited = 0;
    (function check() {
      if (!synth.speaking && !synth.pending) { fn(); return; }
      if (waited >= 5000) { synth.cancel(); fn(); return; }
      waited += 200;
      window.setTimeout(check, 200);
    }());
  }

  /* Says one sentence and calls done() once the engine has finished it: from
     its end event, or from the engine no longer speaking. Never from a clock
     alone, so the next call cannot start over this one. An engine that never
     reports an end is stopped (cancel) after far longer than the sentence
     takes, before anything else is said. */
  function sayOnce(synth, text, done) {
    var finished = false;
    var started = false;
    var waited = 0;
    var limit = Math.max(20000, text.split(' ').length * 1500);
    var watch = null;
    var end = function () {
      if (finished) return;
      finished = true;
      if (watch) window.clearInterval(watch);
      done();
    };
    var u = new window.SpeechSynthesisUtterance(text);
    var voice = pickVoice();
    u.rate = 0.9;
    if (voice) { u.voice = voice; u.lang = voice.lang; } else { u.lang = 'en-GB'; }
    u.onstart = function () { started = true; };
    u.onend = end;
    u.onerror = end;
    watch = window.setInterval(function () {
      waited += 250;
      if (synth.speaking || synth.pending) started = true;
      else if (started || waited >= 3000) { end(); return; }
      if (waited >= limit) { synth.cancel(); end(); }
    }, 250);
    try { synth.speak(u); } catch (e) { end(); }
  }

  /* Says the call as many times as the screen is set to, one saying after the
     other, then done(true); done(false) at once when it cannot or may not. */
  function sayCall(call, done) {
    var synth = window.speechSynthesis;
    if (!soundOn || sayTimes < 1 || !synth || !window.SpeechSynthesisUtterance) { done(false); return; }
    var text = sentence(call);
    var said = 0;
    var again = function () {
      said++;
      sayOnce(synth, text, function () {
        if (said >= sayTimes) done(true);
        else window.setTimeout(again, BETWEEN_SAYINGS_MS);
      });
    };
    whenQuiet(synth, again);
  }

  /* ── the call over the whole screen ────────────────────────────────── */
  function present(call, done) {
    el('call-label').textContent = call.again ? 'Calling Again' : 'Now Calling';
    el('call-no').textContent = call.ticket;
    el('call-name').textContent = call.name || '';
    el('call-name').style.display = call.name ? '' : 'none';
    el('call-to').textContent = 'Please Go To ' + call.where;
    el('call').className = 'call show';
    withVoice(function (release) {
      chime();
      window.setTimeout(function () {
        sayCall(call, function (spoke) {
          release();
          window.setTimeout(done, spoke ? AFTER_SPEECH_MS : CALL_MS);
        });
      }, soundOn ? CHIME_MS : 0);
    });
  }

  /* Starts the oldest waiting call, unless one is already on screen. */
  function pump() {
    if (busy) return;
    var call = calls.shift();
    while (call && call.at && Date.now() + skew - call.at > STALE_MS) call = calls.shift();
    if (!call) { el('call').className = 'call'; return; }
    busy = true;
    present(call, function () {
      el('call').className = 'call';
      window.setTimeout(function () { busy = false; pump(); }, GAP_MS);
    });
  }

  /* Puts each new call in its place in the line: after every call made
     before it, and after one made at the same moment that arrived first. */
  function announce(list) {
    for (var i = 0; i < list.length; i++) {
      var call = list[i];
      var at = calls.length;
      while (at > 0 && calls[at - 1].at > call.at) at--;
      calls.splice(at, 0, call);
    }
    pump();
  }

  /* ── the board ─────────────────────────────────────────────────────── */
  function quiet(title, text) {
    var box = make('div', 'quiet');
    box.appendChild(make('b', null, title));
    if (text) box.appendChild(make('p', null, text));
    return box;
  }

  /* The call panel and the earlier numbers are drawn at full size, then made
     smaller only where the panel they are in is too small for them. */
  var ROOM = 0.9;   // the share of the call panel its words may fill
  var drawn = [];
  function oneRow(cls, words) {
    var box = make('div', cls);
    box.appendChild(make('span', null, words));
    drawn.push(box);
    return box;
  }
  function fitCall() {
    var hero = el('hero');
    var size = 1;
    hero.style.fontSize = '';
    while (size > 0.5 && hero.lastChild && hero.lastChild.offsetTop + hero.lastChild.offsetHeight - hero.firstChild.offsetTop > hero.clientHeight * ROOM) {
      size -= 0.04;
      hero.style.fontSize = size + 'vmin';
    }
    for (var i = 0; i < drawn.length; i++) {
      var text = drawn[i].firstChild;
      var percent = 100;
      text.style.fontSize = '';
      while (text.offsetWidth > drawn[i].clientWidth && percent > 40) { percent -= 4; text.style.fontSize = percent + '%'; }
    }
  }

  /* "Court No. 10" and "Window 2" never break before the number. */
  function whole(name) { return String(name).replace(/ (?=\d+$)/, '\u00a0').replace(/\bNo\. /g, 'No.\u00a0'); }

  function whereOf(t) { return t.counter || t.service; }

  function renderHero(t, fresh) {
    var hero = el('hero'); clear(hero);
    if (!t) {
      hero.className = 'hero wait';
      hero.appendChild(make('div', 'no', 'Please Wait'));
      hero.appendChild(make('p', null, 'Your number shows here when it is your turn.'));
      return;
    }
    hero.className = 'hero' + (fresh ? ' fresh' : '');
    hero.appendChild(make('div', 'label', t.state === 'called' ? 'Now Calling' : 'Now Serving'));
    hero.appendChild(oneRow('no', t.ticket));
    if (t.name) hero.appendChild(make('div', 'name', t.name));
    var to = make('div', 'to');
    if (t.counter) {
      to.appendChild(make('span', null, 'Please Go To'));
      to.appendChild(document.createTextNode(whole(t.counter)));
    } else {
      to.appendChild(make('span', null, t.service));
      to.appendChild(document.createTextNode(t.state === 'called' ? 'Called' : 'Being Served'));
    }
    hero.appendChild(to);
  }

  function render(data) {
    document.title = 'Now Calling · ' + data.organisation;
    el('org').textContent = data.organisation;
    el('branch').textContent = data.branch;
    sayTimes = typeof data.say_times === 'number' ? data.say_times : 2;
    if (data.server_time) skew = (Date.parse(data.server_time) || Date.now()) - Date.now();

    var fresh = [];
    var seen = {};
    for (var i = data.serving.length - 1; i >= 0; i--) {
      var t = data.serving[i];
      var key = t.ticket + '|' + (t.called_at || '');
      seen[key] = true;
      if (!known[key] && t.state === 'called' && !firstLoad) {
        var before = false;
        for (var k in known) { if (known.hasOwnProperty(k) && k.indexOf(t.ticket + '|') === 0) before = true; }
        fresh.push({ ticket: t.ticket, name: t.name || null, where: whereOf(t), again: before, at: Date.parse(t.called_at || '') || 0 });
      }
    }
    known = seen;

    drawn = [];
    renderHero(data.serving[0], fresh.length > 0);
    var serving = el('serving'); clear(serving);
    var earlier = data.serving.slice(1, 4);
    el('earlier-title').style.display = earlier.length ? '' : 'none';
    for (var j = 0; j < earlier.length; j++) {
      var e = earlier[j];
      var row = make('div', 'card row');
      row.appendChild(oneRow('no', e.ticket));
      if (e.name || !e.counter) row.appendChild(oneRow('sub', e.name || e.service));
      row.appendChild(make('div', 'to', e.counter ? whole(e.counter) : (e.state === 'called' ? 'Called' : 'Being Served')));
      serving.appendChild(row);
    }

    fitCall();
    if (showLines) setLines(data.lines);
    firstLoad = false;
    if (fresh.length) announce(fresh);
  }

  /* ── who is next in each line ──────────────────────────────────────── */
  /* Four lines to a page, so a name and its number read from across a room.
     With more, the pages turn, and each is given its full time in view: the
     time a call covers the screen does not count. */
  var PER_PAGE = 4;
  var PAGE_MS = 6000;
  var TURN_CHECK_MS = 500;
  /* A name is drawn at the largest of these (vmin) at which all of it fits:
     on two rows beside the full-size number, or on three beside a smaller one. */
  var NAME_SIZES = [5.4, 5, 4.6, 4.2];
  var TALL_NAME_SIZES = [8, 7, 6.2, 5.4, 4.6];
  var LONG_NAME_SIZES = [5, 4.6, 4.2, 3.8, 3.4, 3, 2.6, 2.2];
  var lines = [];
  var linesDrawn = '';
  var page = 0;
  var inView = 0;

  function pageCount() { return Math.max(1, Math.ceil(lines.length / PER_PAGE)); }

  function lineCard(line, tall) {
    var card = make('div', 'card line' + (tall ? ' tall' : '') + (line ? '' : ' blank'));
    var name = make('div', 'name');
    name.appendChild(make('span', null, line ? whole(line.service) : ''));
    card.appendChild(name);
    if (line) card.appendChild(line.next.length ? make('div', 'next', line.next[0]) : make('div', 'none', 'No Wait'));
    return card;
  }

  function anyFits(card, sizes, rows) {
    var name = card.firstChild;
    var text = name.firstChild;
    for (var i = 0; i < sizes.length; i++) {
      name.style.fontSize = sizes[i] + 'vmin';
      var fits = !(card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1 || text.offsetWidth > name.clientWidth + 1);
      if (fits && !(text.getClientRects && text.getClientRects().length > rows)) return true;
    }
    return false;
  }

  function fitName(card, tall) {
    if (anyFits(card, tall ? TALL_NAME_SIZES : NAME_SIZES, 2)) return;
    card.className += ' long';
    anyFits(card, LONG_NAME_SIZES, 3);
  }

  function drawPage() {
    var box = el('lines'); clear(box);
    var pages = pageCount();
    if (page >= pages) page = 0;
    el('page').textContent = pages > 1 ? 'Page ' + (page + 1) + ' Of ' + pages : '';
    if (!lines.length) { box.appendChild(quiet('No Lines Open', '')); return; }
    /* The last page keeps four places, so its cards are the size of the rest. */
    var places = pages > 1 ? PER_PAGE : lines.length;
    var cards = [];
    for (var i = 0; i < places; i++) {
      var card = lineCard(lines[page * PER_PAGE + i], places <= 2);
      box.appendChild(card);
      cards.push(card);
    }
    for (var c = 0; c < cards.length; c++) fitName(cards[c], places <= 2);
  }

  /* Drawn again only when something changed: an old television is slow to
     measure, and the feed answers every few seconds. */
  function setLines(now) {
    var key = '';
    for (var i = 0; i < now.length; i++) key += now[i].service + '\n' + (now[i].next[0] || '') + '\n';
    if (!now.length) key = 'none';
    if (key === linesDrawn) return;
    linesDrawn = key;
    lines = now;
    drawPage();
  }

  function turnPage() {
    if (busy || pageCount() === 1) return;
    inView += TURN_CHECK_MS;
    if (inView < PAGE_MS) return;
    inView = 0;
    page = (page + 1) % pageCount();
    drawPage();
  }

  function measureAgain() {
    fitCall();
    if (showLines && lines.length) drawPage();
  }

  function status(ok, text) {
    el('dot').className = 'dot' + (ok ? '' : ' off');
    el('status').textContent = text;
  }

  function notSetUp() {
    var hero = el('hero'); clear(hero);
    hero.className = 'hero wait';
    hero.appendChild(make('div', 'no', 'Not Set Up'));
    hero.appendChild(make('p', null, 'This screen’s link has been switched off or is incomplete. Ask your manager for a new link from Lyne Admin.'));
    clear(el('serving'));
    lines = []; linesDrawn = ''; page = 0;
    clear(el('lines')); el('page').textContent = '';
    status(false, 'Not connected');
  }

  function load() {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/display/' + encodeURIComponent(token), true);
    xhr.timeout = 8000;
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var next = refreshMs;
      if (xhr.status === 200) {
        try {
          var data = JSON.parse(xhr.responseText);
          failures = 0;
          if (data.refresh_seconds) refreshMs = Math.max(3, Math.min(60, data.refresh_seconds)) * 1000;
          /* A new version of this page: load it, unless a call is on screen. */
          if (data.page && pageVersion && data.page !== pageVersion && !busy && !calls.length) { window.location.reload(); return; }
          pageVersion = pageVersion || data.page || null;
          render(data);
          status(true, 'Live');
        } catch (e) { failures++; }
      } else if (xhr.status === 404) {
        notSetUp();
        next = 60000;
      } else {
        failures++;
        // Keep the last numbers on screen; say so only once it has really gone.
        if (failures >= 3) status(false, 'Reconnecting…');
        next = Math.min(30000, refreshMs * Math.max(1, failures));
      }
      window.setTimeout(load, next);
    };
    xhr.send();
  }

  ['click', 'touchstart', 'keydown'].forEach(function (type) {
    document.addEventListener(type, unlock, false);
  });
  tick(); window.setInterval(tick, 10000);
  if (showLines) window.setInterval(turnPage, TURN_CHECK_MS);
  /* The typeface arrives after the first drawing and is wider than its stand-in. */
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureAgain);
  window.addEventListener('resize', measureAgain, false);
  checkSound();
  load();
}());
