/**
 * What the kiosk asks and in what order, what may be typed, and how the lines
 * are named, sorted and grouped.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AREA_CODE, bookedTicket, canText, courtTicket, dobText, dobToIso, isLastQuestion, kindsOf, lineIcon, lineNote, lineTicket, linesFrom, minutesText, pagesOf,
  nameCase, phoneText, readiness, sentenceCase, stepAfter, stepBefore, stepsFor, whereFrom, type Journey, type Place,
} from '../src/lib/kioskFlow';
import type { ServiceSummary } from '../src/lib/mobileData';

const svc = (name: string, waiting = 0, wait = 0): ServiceSummary => ({
  id: name, business_id: 'b', business_name: 'Org', name,
  waiting_count: waiting, avg_wait_minutes: wait, base_avg_time_minutes: 10, estimated_wait_minutes: wait,
});
const court: Place = { court: true, listOnly: false, healthcare: false, texts: true, questions: 0 };
const office: Place = { ...court, court: false };
const booked: Journey = { path: 'booked', fromKind: false, tell: '' };
const line: Journey = { path: 'line', fromKind: false, tell: '' };

test('a court date is a number, then the last name; a booking is only its code', () => {
  assert.deepEqual(stepsFor(booked, court), ['home', 'num', 'sur', 'ticket']);
  assert.deepEqual(stepsFor(booked, office), ['home', 'num', 'ticket']);
});

test('joining a line asks for a cell number only after Text Me', () => {
  assert.deepEqual(stepsFor(line, office), ['home', 'name', 'tell', 'ticket']);
  assert.deepEqual(stepsFor({ ...line, tell: 'text' }, office), ['home', 'name', 'tell', 'phone', 'ticket']);
  assert.equal(isLastQuestion('tell', { ...line, tell: 'screen' }, office), true);
  assert.equal(isLastQuestion('tell', { ...line, tell: 'text' }, office), false);
});

test('a branch that cannot text never offers to', () => {
  assert.deepEqual(stepsFor(line, { ...office, texts: false }), ['home', 'name', 'ticket']);
});

test('a hospital asks its questions before the name, then date of birth and reason', () => {
  assert.deepEqual(stepsFor(line, { ...office, healthcare: true, questions: 2 }),
    ['home', 'q0', 'q1', 'name', 'dob', 'reason', 'tell', 'ticket']);
});

test('Back goes to the kind of errand it came from, then to the first screen', () => {
  const j = { ...line, fromKind: true };
  assert.equal(stepBefore('name', j, office), 'pick');
  assert.equal(stepBefore('pick', j, office), 'home');
  assert.equal(stepAfter('pick', j, office), 'name');
});

test('a court with nothing to walk up to starts at the number', () => {
  assert.equal(stepBefore('num', booked, { ...court, listOnly: true }), 'standby');
});

test('names are written as people write them', () => {
  assert.equal(nameCase("MARY-ANN O'BRIEN"), "Mary-Ann O'Brien");
});

test('a cell number is Jamaican and whole before it can be texted', () => {
  assert.equal(phoneText(AREA_CODE), '876');
  assert.equal(phoneText('8765550142'), '876 555 0142');
  assert.equal(canText('8765550142'), true);
  assert.equal(canText('6585550142'), true);
  assert.equal(canText('3055550142'), false);
  assert.equal(readiness('phone', '876555014'), 'not yet');
});

test('a date of birth is a real past date, or skipped', () => {
  const today = new Date(2026, 11, 22);
  assert.equal(dobText('04121988'), '04 / 12 / 1988');
  assert.equal(dobToIso('04121988', today), '1988-04-12');
  assert.equal(dobToIso('02301988', today), null);
  assert.equal(dobToIso('12232026', today), null);
  assert.equal(readiness('dob', ''), 'skip');
  assert.equal(readiness('dob', '0412'), 'not yet');
});

test('waits read across a lobby', () => {
  assert.equal(minutesText(0), 'No Wait');
  assert.equal(minutesText('45'), '45 Min');
  assert.equal(minutesText(60), '1 Hr');
  assert.equal(minutesText(125), '2 Hr 5 Min');
  const [a, b] = linesFrom([svc('Loans', 3, 0), svc('Cards')]);
  assert.equal(lineNote(a), '1 Min Wait, 3 Waiting');
  assert.equal(lineNote(b), 'No Wait');
});

test('the line for somebody who is not sure comes last, and only one is', () => {
  const lines = linesFrom([svc('General Enquiries'), svc('Information Desk'), svc('Teller Services')]);
  assert.deepEqual(lines.map((l) => [l.name, l.unsure]), [['Information Desk', false], ['Teller Services', false], ['General Enquiries', true]]);
  assert.equal(linesFrom([svc('Information Desk')])[0].unsure, false);
});

test('a line’s picture follows its name', () => {
  assert.equal(lineIcon('Traffic Ticket Payments'), 'card');
  assert.equal(lineIcon('Court Records'), 'folder');
  assert.equal(lineIcon('Civil Registry'), 'file');
  assert.equal(lineIcon('GCT Registration'), 'file');
  assert.equal(lineIcon('Information Desk'), 'ask');
  assert.equal(lineIcon('Mediation Desk'), 'line');
});

const BIG = ['Traffic Tickets', 'Fines And Fees', 'Bail', 'File Papers', 'Collect Papers', 'Certified Copies', 'Court Records',
  'Civil Registry', 'Family Registry', 'Probate Registry', 'Criminal Registry', 'Mediation Desk', 'Information Desk'];

test('a big courthouse is asked what kind of errand first', () => {
  const kinds = kindsOf(linesFrom(BIG.map((n) => svc(n))), true);
  assert.deepEqual(kinds?.map((k) => [k.title, k.lines.length]),
    [['Pay Something', 3], ['File Or Collect Papers', 4], ['Speak To A Registry', 5]]);
  assert.equal(kinds?.[0].note, 'Traffic Tickets, Fines And Fees, Bail');
  assert.equal(kinds?.[2].note, 'Civil, Family, Probate, Criminal, Mediation Desk');
});

test('every line is under exactly one kind, except the one for not being sure', () => {
  const lines = linesFrom(BIG.map((n) => svc(n)));
  const under = (kindsOf(lines, true) || []).flatMap((k) => k.lines.map((l) => l.id)).sort();
  assert.deepEqual(under, lines.filter((l) => !l.unsure).map((l) => l.id).sort());
});

test('six lines or fewer, or names that do not sort, are all shown at once', () => {
  assert.equal(kindsOf(linesFrom(BIG.slice(0, 6).map((n) => svc(n))), true), null);
  assert.equal(kindsOf(linesFrom(['Loans', 'Mortgages', 'Insurance', 'Investments', 'Pensions', 'Estates', 'Complaints'].map((n) => svc(n))), false), null);
});

test('five cards stand on one screen; more turn, three or four to a page, and none is lost', () => {
  const named = (n: number) => linesFrom(Array.from({ length: n }, (_, i) => svc(`Service ${i + 1}`)));
  const sizes = (n: number) => pagesOf(named(n)).map((p) => p.length);
  assert.deepEqual(sizes(0), [0]);
  assert.deepEqual(sizes(5), [5]);
  assert.deepEqual(sizes(6), [3, 3]);
  assert.deepEqual(sizes(11), [4, 4, 3]);
  for (let n = 6; n <= 60; n += 1) {
    assert.ok(sizes(n).every((s) => s === 3 || s === 4), `${n} lines`);
    assert.deepEqual(pagesOf(named(n)).flat().map((l) => l.name), named(n).map((l) => l.name));
  }
});

test('not being sure is on the first page of many', () => {
  const pages = pagesOf(linesFrom([...['Loans', 'Mortgages', 'Insurance', 'Pensions', 'Estates', 'Complaints', 'Investments'], 'General Enquiries'].map((n) => svc(n))));
  assert.deepEqual(pages.map((p) => p.length), [4, 4]);
  assert.equal(pages[0][3].name, 'General Enquiries');
});

test('where a courtroom is, without saying its name twice', () => {
  assert.equal(whereFrom('Court No. 3', 'Court No. 3, Ground Floor, East Wing'), 'Ground Floor, East Wing');
  assert.equal(whereFrom('Court No. 3', 'Court No. 3'), '');
  assert.equal(whereFrom('Court No. 3', 'Public Building East'), 'Public Building East');
});

const ticket = { ticket_number: 'C-014', waiting_position: 5, estimated_wait_minutes: '8' };
const room = { reference: 'HT2026TC01187', room: 'Court No. 3', where: 'Court No. 3, Ground Floor', matters_ahead: 6 };

test('a courtroom ticket says where to go; a shared line keeps the number', () => {
  const own = courtTicket(ticket, room);
  assert.deepEqual([own.lead, own.big, own.wide.value], ['Go To', 'Court No. 3', 'HT2026TC01187']);
  assert.deepEqual(own.facts.map((f) => f.value), ['6', 'C-014']);
  assert.equal(own.then, 'Wait outside Court No. 3, Ground Floor. Your matter is called by its number and shown on the screens.');
  const shared = courtTicket(ticket, { ...room, shared_line: true, matters_ahead: 1 });
  assert.deepEqual([shared.lead, shared.big, shared.facts[0].label], ['Your Number Is', 'C-014', 'Matter Ahead Of You']);
});

test('people ahead is the line in front, and is left out when the API does not say', () => {
  assert.equal(lineTicket(ticket, 'Loans', null).facts[0].value, '4');
  assert.deepEqual(lineTicket({ ...ticket, waiting_position: null }, 'Loans', null).facts.map((f) => f.label), ['Wait']);
});

test('the ticket says how they will be called', () => {
  assert.equal(lineTicket(ticket, 'Loans', '8765550142').then, 'We will text 876 555 0142 when you are called, so you can wait nearby.');
  assert.match(lineTicket(ticket, 'Loans', null).then, /^Watch the screens/);
});

test('a kept appointment shows its time; a late one is told why it is not kept', () => {
  assert.equal(bookedTicket(ticket, { time: '10:30 AM', timing: 'on_time', message: 'x' }).wide.value, 'Appointment At 10:30 AM');
  const late = bookedTicket(ticket, { time: '10:30 AM', timing: 'late', message: 'You arrived late.' });
  assert.equal(late.wide.value, 'Your Booking');
  assert.match(late.then, /^You arrived late\. Watch/);
});

test('a reason reads as a sentence', () => {
  assert.equal(sentenceCase('COUGH AND FEVER'), 'Cough and fever');
});
