// node src/components/dashboard/customerCases.test.mjs
import {
  whyText, whyChips, matchesWhy, caseState, visitOutcome, dayWords, onDayWords, spanWords, visitLine,
  servedWords, watchWords, watchOptions, canRelease, watchHistory,
} from './customerCases.ts';

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const now = new Date(2026, 11, 3, 11, 0);
const base = {
  user_id: 'u1', full_name: 'Paul Wynter', email: null, phone: null, visits: 4, resolved: 1, unresolved: 3,
  services_tried: 1, services: ['TRN Registration'], pattern: 'same_service', reasons: ['repeat_unresolved'],
  visits_7d: 1, flags: [], watched_by: null, outcomes: ['no_show', 'served', 'wrong_documents'],
  first_visit: '2026-11-22', last_visit: '2026-12-03',
};

is('the same service, how long, and how it ended',
  whyText(base),
  '3 visits for TRN Registration ended unfinished over 12 days. How they ended: no answer and wrong documents.');
is('several services are counted, not named',
  whyText({ ...base, pattern: 'multiple_services', services_tried: 3, services: ['A', 'B', 'C'], outcomes: ['left'] }),
  '3 visits ended unfinished over 12 days, across 3 services. How they ended: left the line.');
is('one unfinished visit has no span',
  whyText({ ...base, unresolved: 1, outcomes: ['cancelled'], reasons: ['frequent_this_week'], visits_7d: 5 }),
  '1 visit for TRN Registration ended unfinished. How they ended: cancelled. Came in 5 times this week.');
is('a flag alone is said as a flag',
  whyText({ ...base, unresolved: 0, outcomes: ['served'], reasons: [], flags: ['priority'] }),
  'Flagged Priority by staff.');
is('a cluster on one day', spanWords('2026-12-03', '2026-12-03'), 'in one day');

const list = [
  base,
  { ...base, user_id: 'u2', pattern: 'multiple_services', outcomes: ['left_before_seen'], watched_by: 'Joy Bennett' },
  { ...base, user_id: 'u3', unresolved: 1, outcomes: ['served'], reasons: ['frequent_this_week'], flags: ['watch'], watched_by: 'Joy Bennett' },
];
is('only reasons somebody has become chips',
  whyChips(list).map((c) => `${c.key}:${c.n}`),
  ['all:3', 'same:1', 'often:1', 'no_answer:1', 'documents:1', 'left:1', 'flagged:1', 'unwatched:1']);
is('a chip filters by its reason', list.filter((c) => matchesWhy(c, 'left')).map((c) => c.user_id), ['u2']);

is('nobody watching needs a look', caseState(base), { word: 'Needs a look', tone: 'bad', watch: 'Nobody watching' });
is('watched', caseState({ watched_by: 'Joy Bennett' }), { word: 'Being watched', tone: 'blue', watch: 'Watched by Joy Bennett' });
is('priority comes first', caseState({ flags: ['priority'], watched_by: 'Joy Bennett' }).word, 'Priority');

is('a transfer still finished the visit', visitOutcome({ status: 'served', closed_reason: 'transferred' }), { word: 'Served', tone: 'ok' });
is('served with a reason did not', visitOutcome({ status: 'served', closed_reason: 'wrong_documents' }), { word: 'Wrong documents', tone: 'bad' });
is('somebody in the line now', visitOutcome({ status: 'waiting', closed_reason: null }).tone, 'live');

is('days read as people say them',
  [dayWords('2026-12-03', now), dayWords('2026-12-02', now), dayWords('2026-11-26', now), dayWords('2025-11-26', now)],
  ['Today', 'Yesterday', '26 Nov', '26 Nov 2025']);
is('inside a sentence', [onDayWords('2026-12-03', now), onDayWords('2026-11-26', now)], ['today', 'on 26 Nov']);
is('a visit in one line',
  visitLine({ queue_date: '2026-11-26', channel: 'app', waited_minutes: 12, served_by: 'Devon Clarke', counter_label: 'W4' }, now),
  '26 Nov · joined from the app · waited 12 min · Devon Clarke at W4');

is('who served them, most first',
  servedWords([
    { served_by: 'Natalie Francis', counter_label: 'W5' },
    { served_by: 'Devon Clarke', counter_label: 'W4' },
    { served_by: 'Devon Clarke', counter_label: 'W4' },
    { served_by: null },
  ]),
  'Devon Clarke (W4) twice, Natalie Francis (W5) once.');
is('nobody recorded', servedWords([{ served_by: null }]), '');

const sups = [{ id: 's1', full_name: 'Marcus Reid', branch_name: 'Harbour Street' }, { id: 's2', full_name: 'Joy Bennett', branch_name: 'Harbour Street' }];
const w = (o) => ({ current: null, history: [], supervisors: sups, me: 'm1', role: 'manager', ...o });

is('a manager assigns an unwatched case', watchOptions(w({})).map((o) => o.action), ['assign', 'assign']);
is('a manager moves a watched one',
  watchOptions(w({ current: { supervisor_id: 's2', supervisor_name: 'Joy Bennett' } })).map((o) => `${o.tag}:${o.action}`),
  ['Move here:transfer', 'Watching:null']);
is('a supervisor takes an unwatched case for themself only',
  watchOptions(w({ me: 's1', role: 'supervisor' })).map((o) => o.action), ['take', null]);
is('a supervisor passes on their own case',
  watchOptions(w({ me: 's2', role: 'supervisor', current: { supervisor_id: 's2', supervisor_name: 'Joy Bennett' } })).map((o) => `${o.tag}:${o.action}`),
  ['Pass on:transfer', 'You:null']);
is('another supervisor’s case cannot be moved by a supervisor',
  watchOptions(w({ me: 's1', role: 'supervisor', current: { supervisor_id: 's2', supervisor_name: 'Joy Bennett' } })).every((o) => !o.action), true);
is('the watcher or a manager can let it go',
  [canRelease(w({ current: { supervisor_id: 's2', supervisor_name: 'J' } })), canRelease(w({ me: 's1', role: 'supervisor', current: { supervisor_id: 's2', supervisor_name: 'J' } }))],
  [true, false]);
is('what watching means, for this person',
  watchWords({ supervisor_id: 's2', supervisor_name: 'Joy Bennett' }, 'Paul Wynter', 'm1'),
  'Joy hears when Paul joins a line, when each visit ends, and when a flag changes.');
is('an ended watch',
  watchHistory([{ supervisor_name: 'Leon Gordon', assigned_by_name: null, started_at: '2026-11-02', ended_at: '2026-11-20', end_reason: 'transferred' },
    { supervisor_name: 'Joy Bennett', assigned_by_name: null, started_at: '2026-11-20', ended_at: null, end_reason: null }], now),
  ['Leon Gordon, 2 Nov to 20 Nov, passed on']);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
