/**
 * CourtClerks — which clerk is in which courtroom, for the Court Administrator
 * and the Registry Supervisor.
 *
 * A courtroom is not a counter: its clerk waits on the bench between matters,
 * and a long hearing is not a clerk standing idle. So a clerk's state here comes
 * from their courtroom on the live floor (/hearings/floor), the same feed as
 * Courtrooms and the Overview, and the problem worth flagging is a courtroom
 * sitting with nobody at its desk. Who sits where comes from the dashboard's own
 * desk assignments, passed in.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Gavel, Users } from 'lucide-react';
import api from '@/lib/apiClient';
import { Card, InlineSearch, Note, Row, Stat, Status, Table, avatarStyle, initials } from '@/design/ui';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';

export type Clerk = {
  id: string; name: string;
  /** The courtroom whose desk they are on today, or null. */
  room: string | null;
  since: string; dealt: number;
  present: 'on' | 'break' | 'off';
};

export type ClerkRoom = { id: string; sitting_id: string; room: string; line: string; shared_line: boolean; listed: number; waiting: number; dealt_with: number; now_hearing: string | null; longest_wait_minutes: number | null };

const GRID = 'minmax(0,1.6fr) minmax(0,1.2fr) minmax(0,1.4fr) 92px 132px';

export function CourtClerks({ role, clerks, businessId, branchId }: {
  role: 'manager' | 'supervisor'; clerks: Clerk[]; businessId?: string | null; branchId?: string | null;
}) {
  const t = useSectorTerms();
  const floor = useQuery({
    queryKey: ['court-floor', businessId, branchId],
    queryFn: () => api.get<{ rooms: ClerkRoom[] }>(`/hearings/floor?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId),
    refetchInterval: 15_000,
  });
  const rooms = floor.data?.rooms || [];

  const seated = clerks.filter((c) => c.present !== 'off' && c.room);
  const covered = new Set(seated.map((c) => c.room));
  const uncovered = rooms.filter((r) => !covered.has(r.room));
  const dealt = rooms.reduce((n, r) => n + r.dealt_with, 0);
  const listed = [...new Map(rooms.map((r) => [r.sitting_id, r.listed])).values()].reduce((n, v) => n + v, 0);

  if (!clerks.length) {
    return <div className="qx-empty">No {lower(t.staff.many)} are attached to this {lower(t.location.one)} yet.</div>;
  }

  return (
    <div className="qx-grid">
      <Stat span={3} icon={Users} label={`${t.staff.many} In Court`} value={seated.length}
        foot={`${clerks.filter((c) => c.present !== 'off').length} of ${clerks.length} in today.`} />
      <Stat span={3} icon={Gavel} label={`${t.counter.many} Covered`} value={`${rooms.length - uncovered.length} of ${rooms.length}`}
        tone={uncovered.length ? 'warn' : 'primary'}
        foot={uncovered.length ? `${uncovered.length} sitting with no ${lower(t.staff.one)}.` : `Every ${lower(t.counter.one)} sitting has a ${lower(t.staff.one)}.`} />
      <Stat span={3} icon={AlertTriangle} label={`${t.counter.many} With No ${t.staff.one}`} value={uncovered.length}
        tone={uncovered.some((r) => r.waiting) ? 'bad' : 'primary'}
        foot={uncovered.length ? uncovered.map((r) => r.room).join(', ') : 'None.'} />
      <Stat span={3} icon={CheckCircle2} label={t.served} value={dealt} foot={`Of ${listed} matters listed today.`} />

      {uncovered.filter((r) => r.waiting).map((r) => (
        <div key={r.id} style={{ gridColumn: '1 / -1' }}>
          <Note icon={AlertTriangle} tone="bad" title={`${r.room} Has No ${t.staff.one}`}
            body={`${r.waiting} ${r.waiting === 1 ? lower(t.visitor.one) : lower(t.visitor.many)} waiting${r.shared_line ? ` on the ${r.line} line` : ''}, and nobody at its desk to call them. ${role === 'supervisor' ? `Put a ${lower(t.staff.one)} in it` : `The ${t.roles.supervisor} puts a ${lower(t.staff.one)} in it`} from ${t.staff.one} Assignment.`} />
        </div>
      ))}

      <ClerksCard clerks={clerks} rooms={rooms} title={`Every ${t.staff.one} Today`}
        cap={`Each ${lower(t.staff.one)}'s ${lower(t.counter.one)}, and what it is hearing now. ${t.served} counts the matters each ${lower(t.counter.one)} has finished today.`} />
    </div>
  );
}

/** A clerk's state, read from their courtroom on the live floor. */
function clerkStatus(c: Clerk, room: ClerkRoom | undefined, counter: string, gap: boolean): { kind: 'open' | 'soon' | 'busy' | 'closed' | 'free'; text: string } {
  if (c.present === 'off') return { kind: 'closed', text: c.since && c.since !== '—' ? 'Signed Out' : 'Not In Today' };
  if (c.present === 'break') return { kind: 'soon', text: 'On A Break' };
  if (!c.room) return gap ? { kind: 'busy', text: `No ${counter}` } : { kind: 'free', text: 'Available' };
  return room?.now_hearing ? { kind: 'open', text: 'In Court' } : { kind: 'soon', text: 'Between Matters' };
}

/** Every clerk, their courtroom and what it is hearing: on Clerks and on the Overview. */
export function ClerksCard({ clerks, rooms, title, cap, onOpen }: {
  clerks: Clerk[]; rooms: ClerkRoom[]; title: string; cap: string; onOpen?: () => void;
}) {
  const t = useSectorTerms();
  const [q, setQ] = useState('');
  const roomOf = useMemo(() => new Map(rooms.map((r) => [r.room, r])), [rooms]);
  const seated = new Set(clerks.filter((c) => c.present !== 'off' && c.room).map((c) => c.room));
  const gap = rooms.some((r) => !seated.has(r.room));
  const shown = clerks.filter((c) => !q.trim() || `${c.name} ${c.room || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Card span={12} title={<>{title}<span className="qx-count">{shown.length}</span></>} cap={cap}
      tools={<InlineSearch value={q} onChange={setQ} placeholder={`Search ${t.staff.one} Or ${t.counter.one}…`} />}>
      <Table grid={GRID} columns={[t.staff.one, t.counter.one, 'Before The Court', t.served, 'Status']}
        items={shown} empty={q ? `Nobody matches “${q}”.` : `No ${lower(t.staff.many)} yet.`}
        renderRow={(c) => {
          const r = c.room ? roomOf.get(c.room) : undefined;
          const s = clerkStatus(c, r, t.counter.one, gap);
          return (
            <Row key={c.id} grid={GRID} onClick={onOpen}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(c.name)}>{initials(c.name)}</span>
                <div className="qx-clip"><b>{c.name}</b>{c.since && c.since !== '—' ? <small>Since {c.since}</small> : null}</div>
              </div>
              <div className="qx-clip" style={{ fontSize: 12.5, fontWeight: 700 }}>{c.room || '—'}</div>
              <div className="qx-clip" style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }}>
                {!r ? '—' : r.now_hearing ? `Hearing ${r.now_hearing}` : r.waiting ? `${r.waiting} waiting to be called` : 'Nobody waiting'}
              </div>
              <div className="qx-num">{r ? r.dealt_with : '—'}{r && !r.shared_line ? <u> of {r.listed}</u> : null}</div>
              <div><Status kind={s.kind}>{s.text}</Status></div>
            </Row>
          );
        }} />
    </Card>
  );
}
