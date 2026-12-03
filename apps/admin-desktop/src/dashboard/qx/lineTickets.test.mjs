import { buildLineTickets } from './lineTickets.ts';
let pass = 0, fail = 0;
const is = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const now = new Date('2026-12-03T10:42:00').getTime();
const at = (hm) => `2026-12-03T${hm}:00`;
const queues = [{ id: 'q1', service_id: 's-pay', service_name: 'Tax Payments' }, { id: 'q2', service_id: 's-trn', service_name: 'TRN Registration' }];
const lists = [
  [
    { id: 'a', ticket_number: 'PAY-021', status: 'in_service', joined_at: at('09:58'), called_at: at('10:39'), started_serving_at: at('10:40'), counter_label: 'W3', channel: 'app', user_name: 'Keisha Morgan' },
    { id: 'b', ticket_number: 'PAY-023', status: 'waiting', position: 4, joined_at: at('10:05'), channel: 'app', user_name: 'Marcia Bailey' },
    { id: 'c', ticket_number: 'PAY-024', status: 'waiting', position: 3, joined_at: at('10:12'), channel: 'kiosk', guest_name: 'Tamara Ellis', transferred_from_ticket_id: 'x', transferred_from_number: 'ENQ-007' },
    { id: 'd', ticket_number: 'PAY-001', status: 'served', joined_at: at('08:01'), called_at: at('08:10'), completed_at: at('08:18'), channel: 'walk_in', user_name: 'Owen Clarke' },
  ],
  [
    { id: 'e', ticket_number: 'TRN-015', status: 'called', call_count: 2, joined_at: at('10:20'), called_at: at('10:41'), counter_number: 5, channel: 'kiosk', user_name: 'Sasha-Kay Pinnock' },
  ],
  undefined,
];
const rows = buildLineTickets(queues, lists, now);
const by = (id) => rows.find((r) => r.id === id);

is('one row per ticket across every line', rows.length, 5);
is('being served waited until called', [by('a').state, by('a').waited, by('a').where], ['serving', 41, 'W3']);
is('the first person waiting is next up', [by('c').where, by('b').where], ['Next up', 'Second']);
is('a transfer keeps where it came from', [by('c').state, by('c').from], ['transferred', 'From ENQ-007']);
is('called twice reads as no answer', [by('e').state, by('e').how, by('e').where], ['noanswer', 'Kiosk · called 2 times', 'W5']);
is('waiting counts up to now', by('b').waited, 37);
is('finished tickets are not live and carry their end time', [by('d').live, by('d').waited, Boolean(by('d').doneAt)], [false, 9, true]);
is('front desk joins are named as such', by('d').how.startsWith('Front desk'), true);
is('the line id matches the service id', by('e').lineId, 's-trn');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
