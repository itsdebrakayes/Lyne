// node src/components/dashboard/sessionKinds.test.mjs
import {
  KIND_ORDER, KIND_COPY, kindOf, appointmentCount, clockWords, joinNames, extraHoursNotice,
  announceFrom, localStamp, parseList, listSummary,
} from './sessionKinds.ts';

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

is('every kind has its words', KIND_ORDER.every((k) => KIND_COPY[k].title && KIND_COPY[k].create), true);
is('a session from before the kinds is a day with places', kindOf({}), 'places');

is('15-minute appointments from 9 to 1', appointmentCount('09:00', '13:00', 15), 16);
is('a part-length tail is not a time', appointmentCount('09:00', '09:50', 20), 2);
is('no times when the end is not after the start', appointmentCount('13:00', '09:00', 15), 0);

is('times are said the way the public reads them', [clockWords('09:00'), clockWords('13:30'), clockWords('00:15')], ['9:00 AM', '1:30 PM', '12:15 AM']);
is('names join with commas and "and"', [joinNames(['A']), joinNames(['A', 'B']), joinNames(['A', 'B', 'C'])], ['A', 'A and B', 'A, B and C']);

is('the notice is written from the set-up',
  extraHoursNotice({ place: 'Harbour Street', date: '2026-12-05', from: '09:00', to: '13:00', services: ['Tax Payments', 'TRN Registration'], all: false }),
  'Harbour Street is open on Saturday 5 December, from 9:00 AM to 1:00 PM, for Tax Payments and TRN Registration. Come in, or join the line from the app.');
is('all services reads as every service',
  extraHoursNotice({ place: 'Harbour Street', date: '2026-12-05', from: '09:00', to: '13:00', services: [], all: true }).includes('for every service.'), true);

is('a week before, across a month end', announceFrom('2026-12-05', 'week'), '2026-11-28');
is('the day before', announceFrom('2026-12-05', 'day'), '2026-12-04');
is('straight away has no date', announceFrom('2026-12-05', 'now'), null);

is('a stamp is local wall clock', localStamp('2026-12-04', '16:00'), '2026-12-04 16:00:00');
is('half a stamp is none', localStamp('2026-12-04', ''), null);

const list = parseList('Reference, Name, Time\nPEN-20391, Ivy Lawrence, 10:00\nPEN-20412,Calvin Douglas,9:45\n\nTKT-1  Brown  Court 1');
is('the heading row is dropped and every person read', list.length, 3);
is('a time is the appointment wherever it sits', list[1], { reference: 'PEN-20412', surname: 'Calvin Douglas', division: undefined, time: '09:45' });
is('two spaces separate columns', list[2], { reference: 'TKT-1', surname: 'Brown', division: 'Court 1', time: undefined });
is('what was read, said back', listSummary(list), 'Read 3 people, 2 with a time.');
is('one person, all timed', listSummary(parseList('PEN-1, A, 10:00')), 'Read 1 person, all with a time.');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
