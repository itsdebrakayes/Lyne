/**
 * Customer Cases in the design preview: the live screen and panel, fed by
 * invented people, with watching and flags held in local state so every button
 * can be pressed.
 */
import { useState } from 'react';
import { CasePanel, CasesScreen } from './CustomerCasesWorkspace';
import type { CaseDetailData, CaseRow, FlagRow, Visit, WatchData } from './customerCases';

const ago = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const SUPERVISORS: WatchData['supervisors'] = [
  { id: 'sup-jb', full_name: 'Joy Bennett', branch_name: 'Harbour Street' },
  { id: 'sup-lg', full_name: 'Leon Gordon', branch_name: 'Harbour Street' },
  { id: 'sup-mr', full_name: 'Marcus Reid', branch_name: 'Harbour Street' },
];

/** `contact` is what the detail shows in full; the row carries it masked, as the server sends it. */
type Fixture = {
  row: CaseRow; contact: { phone?: string; email?: string }; visits: Array<Omit<Visit, 'branch_name'>>;
  since: string; watcher?: string; flags?: FlagRow[];
};

const v = (id: string, days: number, service: string, status: string, closed: string | null, extra: Partial<Visit> = {}): Omit<Visit, 'branch_name'> => ({
  id, queue_date: ago(days), service_name: service, ticket_number: id, status, closed_reason: closed,
  channel: 'app', waited_minutes: null, served_by: null, counter_label: null, ...extra,
});

const FIXTURES: Fixture[] = [
  {
    row: {
      user_id: 'pw', full_name: 'Paul Wynter', phone: '876-•••-0168', email: null, visits: 4, resolved: 1, unresolved: 3,
      services_tried: 2, services: ['TRN Registration'], pattern: 'same_service', reasons: ['repeat_unresolved'],
      visits_7d: 2, flags: [], watched_by: 'Joy Bennett', outcomes: ['no_show', 'served', 'wrong_documents'],
      first_visit: ago(21), last_visit: ago(0),
    },
    contact: { phone: '876-555-0168' },
    since: ago(400),
    watcher: 'sup-jb',
    visits: [
      v('TRN-012', 0, 'TRN Registration', 'no_show', null, { waited_minutes: 4 }),
      v('TRN-009', 7, 'TRN Registration', 'no_show', null, { waited_minutes: 3 }),
      v('TRN-031', 14, 'TRN Registration', 'served', 'wrong_documents', { waited_minutes: 26, served_by: 'Devon Clarke', counter_label: 'W4', note: 'Proof of address older than three months.' }),
      v('PAY-031', 21, 'Tax Payments', 'served', null, { channel: 'kiosk', waited_minutes: 9, served_by: 'Natalie Francis', counter_label: 'W5' }),
    ],
  },
  {
    row: {
      user_id: 'ga', full_name: 'Grace Allen', phone: null, email: 'g•••@example.com', visits: 3, resolved: 0, unresolved: 3,
      services_tried: 1, services: ['Income Tax Filing'], pattern: 'same_service', reasons: ['repeat_unresolved'],
      visits_7d: 1, flags: [], watched_by: null, outcomes: ['wrong_documents'], first_visit: ago(30), last_visit: ago(0),
    },
    contact: { email: 'grace.allen@example.com' },
    since: ago(90),
    visits: [
      v('INC-007', 0, 'Income Tax Filing', 'served', 'wrong_documents', { waited_minutes: 21, served_by: 'Simone Henry', counter_label: 'W6' }),
      v('INC-022', 14, 'Income Tax Filing', 'served', 'wrong_documents', { waited_minutes: 17, served_by: 'Simone Henry', counter_label: 'W6' }),
      v('INC-040', 30, 'Income Tax Filing', 'served', 'wrong_documents', { waited_minutes: 33, served_by: 'Kemar Williams', counter_label: 'W2' }),
    ],
  },
  {
    row: {
      user_id: 'as', full_name: 'Andre Spence', phone: '876-•••-0109', email: null, visits: 5, resolved: 2, unresolved: 3,
      services_tried: 3, services: ['General Enquiries', 'Tax Payments', 'TRN Registration'], pattern: 'multiple_services',
      reasons: ['repeat_unresolved', 'frequent_this_week'], visits_7d: 4, flags: ['priority'], watched_by: 'Marcus Reid',
      outcomes: ['left', 'served', 'wait_too_long'], first_visit: ago(6), last_visit: ago(1),
    },
    contact: { phone: '876-555-0109' },
    since: ago(700),
    watcher: 'sup-mr',
    flags: [{ id: 'f-as', flag: 'priority', note: 'Uses a wheelchair; the ramp door is at the side.', created_at: ago(5), cleared_at: null, set_by: 'Joy Bennett' }],
    visits: [
      v('PAY-022', 1, 'Tax Payments', 'left', null, { channel: 'kiosk', waited_minutes: 64 }),
      v('ENQ-014', 2, 'General Enquiries', 'served', null, { waited_minutes: 8, served_by: 'Orville Thompson', counter_label: 'W1' }),
      v('PAY-047', 4, 'Tax Payments', 'left', 'wait_too_long', { channel: 'kiosk', waited_minutes: 52 }),
      v('TRN-055', 5, 'TRN Registration', 'served', null, { waited_minutes: 19, served_by: 'Devon Clarke', counter_label: 'W4' }),
      v('PAY-061', 6, 'Tax Payments', 'cancelled', null, { waited_minutes: 12 }),
    ],
  },
  {
    row: {
      user_id: 'hm', full_name: 'Hyacinth Morris', phone: '876-•••-0150', email: null, visits: 5, resolved: 2, unresolved: 2,
      services_tried: 1, services: ['Tax Payments'], pattern: 'same_service', reasons: ['frequent_this_week'],
      visits_7d: 3, flags: [], watched_by: null, outcomes: ['left_before_seen', 'served'], first_visit: ago(9), last_visit: ago(3),
    },
    contact: { phone: '876-555-0150' },
    since: ago(200),
    visits: [
      v('PAY-012', 3, 'Tax Payments', 'left', 'left_before_seen', { waited_minutes: 34 }),
      v('PAY-019', 4, 'Tax Payments', 'served', null, { waited_minutes: 11, served_by: 'Natalie Francis', counter_label: 'W5' }),
      v('PAY-058', 5, 'Tax Payments', 'left', 'left_before_seen', { waited_minutes: 31 }),
      v('PAY-070', 9, 'Tax Payments', 'served', null, { waited_minutes: 14, served_by: 'Natalie Francis', counter_label: 'W5' }),
    ],
  },
];

export function CasesPreview({ empty = false }: { empty?: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [minVisits, setMinVisits] = useState(3);
  const [watchers, setWatchers] = useState<Record<string, string | null>>(
    () => Object.fromEntries(FIXTURES.map((f) => [f.row.user_id, f.watcher ?? null])));
  const [flags, setFlags] = useState<Record<string, FlagRow[]>>(
    () => Object.fromEntries(FIXTURES.map((f) => [f.row.user_id, f.flags ?? []])));

  const nameOf = (id: string | null) => SUPERVISORS.find((s) => s.id === id)?.full_name ?? null;
  const cases = empty ? [] : FIXTURES.map((f) => ({
    ...f.row,
    watched_by: nameOf(watchers[f.row.user_id]),
    flags: (flags[f.row.user_id] ?? []).filter((x) => !x.cleared_at).map((x) => x.flag),
  }));

  return (
    <CasesScreen
      cases={cases}
      loading={false}
      failed={false}
      onRetry={() => undefined}
      minVisits={minVisits}
      onMinVisits={setMinVisits}
      days={30}
      selected={selected}
      onSelect={setSelected}
      panel={(row) => {
        const f = FIXTURES.find((x) => x.row.user_id === row.user_id) as Fixture;
        const id = row.user_id;
        const watcher = watchers[id];
        const visits = f.visits.map((x) => ({ ...x, branch_name: 'Harbour Street' }));
        const detail: CaseDetailData = {
          customer: { id, full_name: row.full_name, email: f.contact.email ?? null, phone: f.contact.phone ?? null, member_since: f.since },
          summary: { visits: row.visits, resolved: row.resolved, unresolved: row.unresolved, services_tried: row.services_tried, branches: 1 },
          visits,
        };
        const watch: WatchData = {
          current: watcher ? { supervisor_id: watcher, supervisor_name: nameOf(watcher) as string } : null,
          history: id === 'pw' ? [{ supervisor_name: 'Leon Gordon', assigned_by_name: 'Andrea Campbell', started_at: ago(20), ended_at: ago(8), end_reason: 'transferred' }] : [],
          supervisors: SUPERVISORS, me: 'mgr', role: 'manager',
        };
        return (
          <CasePanel
            key={id}
            row={row}
            detail={detail}
            watch={watch}
            flags={flags[id] ?? []}
            onWatch={async (move, to) => setWatchers((w) => ({ ...w, [id]: move === 'release' ? null : to ?? null }))}
            onFlag={async (flag, note) => setFlags((all) => ({
              ...all,
              [id]: [...(all[id] ?? []), { id: `${id}-${flag}-${Date.now()}`, flag, note: note.trim() || null, created_at: ago(0), cleared_at: null, set_by: 'You' }],
            }))}
            onClearFlag={async (fid) => setFlags((all) => ({
              ...all,
              [id]: (all[id] ?? []).map((x) => (x.id === fid ? { ...x, cleared_at: ago(0) } : x)),
            }))}
            busy={false}
            error={null}
          />
        );
      }}
    />
  );
}
