/**
 * CourtOverview — the first screen for the Court Administration Division, a
 * Court Administrator and a Registry Supervisor.
 *
 * Built only from what the court screens themselves read: the live floor
 * (/hearings/floor) and the week's statistics (/hearings/stats), with the
 * Judiciary's published standard for date certainty (/hearings/terms). The
 * Division sees every court; the others see their own.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Building2, CalendarCheck, CheckCircle2, Clock, Gavel, Timer, Users } from 'lucide-react';
import api from '@/lib/apiClient';
import { Card, Focus, Row, Stat, Table } from '@/design/ui';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';

type Room = {
  id: string; room: string; presiding: string | null; branch_name: string | null; listed: number; arrived: number;
  waiting: number; in_court: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number | null;
  now_hearing: string | null;
};
type Floor = { totals: { courtrooms: number; listed: number; arrived: number; waiting: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number }; rooms: Room[] };
type Week = { hearing_date_certainty: number | null; listed: number; absent: number; outcomes: { adjourned: number; disposed: number; continued: number }; wait_to_call: { average_minutes: number | null } };
type Standards = { hearing_date_certainty: { minimum: number; target: number; source: string } };

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function weekSoFar() {
  const to = new Date();
  const from = new Date(to);
  from.setDate(to.getDate() - ((to.getDay() + 6) % 7));
  return { from: iso(from), to: iso(to) };
}
const mins = (n: number | null | undefined) => (n == null ? '—' : n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${n % 60} min`);

const ROOM_GRID = 'minmax(0,1.6fr) minmax(0,1.6fr) 64px 64px 72px 104px 92px';
const COURT_GRID = 'minmax(0,2fr) 100px 70px 96px 80px 104px 92px';

export function CourtOverview({ role, businessId, branchId, onNav }: {
  role: 'executive' | 'manager' | 'supervisor';
  businessId?: string | null;
  branchId?: string | null;
  onNav: (key: string) => void;
}) {
  const terms = useSectorTerms();
  const scope = `business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`;
  const week = weekSoFar();
  const floor = useQuery({
    queryKey: ['court-floor', businessId, branchId],
    queryFn: () => api.get<Floor>(`/hearings/floor?${scope}`),
    enabled: Boolean(businessId),
    refetchInterval: 15_000,
  });
  const stats = useQuery({
    queryKey: ['court-stats', businessId, branchId, week.from, week.to],
    queryFn: () => api.get<Week>(`/hearings/stats?${scope}&from=${week.from}&to=${week.to}`),
    enabled: Boolean(businessId),
  });
  const standards = useQuery({
    queryKey: ['hearing-standards'],
    queryFn: () => api.get<{ standards: Standards }>('/hearings/terms').then((r) => r.standards),
    staleTime: Infinity,
  });

  const t = floor.data?.totals;
  const rooms = floor.data?.rooms || [];
  const w = stats.data;
  const std = standards.data?.hearing_date_certainty;
  const certainty = w?.hearing_date_certainty ?? null;
  const certaintyChip = certainty === null || !std ? undefined
    : certainty >= std.target ? { dir: 'good' as const, text: 'At The Target' }
      : certainty >= std.minimum ? { dir: 'flat' as const, text: 'Above The Minimum' }
        : { dir: 'bad' as const, text: 'Below The Minimum' };
  const didNotAttend = w && w.listed ? Math.round((w.absent / w.listed) * 1000) / 10 : null;

  const courts = useMemo(() => {
    const by = new Map<string, { name: string; rooms: number; listed: number; arrived: number; waiting: number; dealt: number; longest: number }>();
    for (const r of rooms) {
      const name = r.branch_name || terms.location.one;
      const c = by.get(name) || { name, rooms: 0, listed: 0, arrived: 0, waiting: 0, dealt: 0, longest: 0 };
      c.rooms += 1; c.listed += r.listed; c.arrived += r.arrived; c.waiting += r.waiting; c.dealt += r.dealt_with;
      c.longest = Math.max(c.longest, r.longest_wait_minutes || 0);
      by.set(name, c);
    }
    return [...by.values()].sort((a, b) => b.longest - a.longest);
  }, [rooms, terms.location.one]);

  const worst = [...rooms].filter((r) => r.waiting > 0).sort((a, b) => (b.longest_wait_minutes || 0) - (a.longest_wait_minutes || 0))[0];
  const people = lower(terms.visitor.many);

  return (
    <div className="qx-grid">
      {role === 'executive' ? (
        <Stat span={3} icon={Building2} label={`${terms.location.many} Sitting`} value={floor.data ? courts.length : '—'}
          foot={`${t?.courtrooms ?? 0} courtrooms sitting today.`} />
      ) : (
        <Stat span={3} icon={Gavel} label="Courtrooms Sitting" value={t?.courtrooms ?? '—'} foot={`${t?.listed ?? 0} matters listed today.`} />
      )}
      <Stat span={3} icon={Users} label="Checked In" value={t?.arrived ?? '—'}
        foot={t ? `${t.waiting} waiting to be called, ${t.not_arrived} not arrived.` : ''} />
      <Stat span={3} icon={CheckCircle2} label={terms.served} value={t?.dealt_with ?? '—'} foot={t ? `Of ${t.listed} matters listed today.` : ''} />
      <Stat span={3} icon={CalendarCheck} label="Hearing Date Certainty" value={certainty ?? '—'} unit={certainty !== null ? '%' : undefined}
        chip={certaintyChip}
        foot={std ? `This week. The Judiciary's minimum is ${std.minimum}%; the Chief Justice's target is ${std.target}%.` : 'This week.'} />

      {role === 'executive' ? (
        <Card span={8} title={`Every ${terms.location.one} Today`} cap={`Who is sitting, who came, and how long they waited`}>
          <Table grid={COURT_GRID} columns={[terms.location.one, 'Courtrooms', 'Listed', 'Checked In', 'Waiting', 'Longest Wait', terms.served]}
            items={courts} empty="Nothing is published for today."
            renderRow={(c) => (
              <Row key={c.name} grid={COURT_GRID} onClick={() => onNav('courtrooms')}>
                <div className="qx-cellmain"><div className="qx-clip"><b>{c.name}</b><small>{c.listed - c.arrived} not arrived</small></div></div>
                <div className="qx-num">{c.rooms}</div>
                <div className="qx-num">{c.listed}</div>
                <div className="qx-num">{c.arrived}</div>
                <div className="qx-num">{c.waiting}</div>
                <div className="qx-num">{mins(c.longest || null)}</div>
                <div className="qx-num">{c.dealt}<u> of {c.listed}</u></div>
              </Row>
            )} />
        </Card>
      ) : (
        <Card span={8} title="Every Courtroom Right Now" cap="Longest wait first. Open one for its running order.">
          <Table grid={ROOM_GRID} columns={['Courtroom', 'Before The Court', 'Listed', 'Here', 'Waiting', 'Longest Wait', terms.served]}
            items={[...rooms].sort((a, b) => (b.longest_wait_minutes || 0) - (a.longest_wait_minutes || 0))}
            empty="Nothing is published for today."
            renderRow={(r) => (
              <Row key={r.id} grid={ROOM_GRID} onClick={() => onNav('courtrooms')}>
                <div className="qx-cellmain"><div className="qx-clip"><b>{r.room}</b><small>{r.now_hearing ? `Hearing ${r.now_hearing}` : 'Between Matters'}</small></div></div>
                <div className="qx-clip" style={{ fontSize: 12, color: 'var(--c-dim)', fontWeight: 600 }} title={r.presiding || undefined}>{r.presiding || '—'}</div>
                <div className="qx-num">{r.listed}</div>
                <div className="qx-num">{r.arrived}</div>
                <div className="qx-num">{r.waiting}</div>
                <div className="qx-num">{mins(r.longest_wait_minutes)}</div>
                <div className="qx-num">{r.dealt_with}<u> of {r.listed}</u></div>
              </Row>
            )} />
        </Card>
      )}

      <div className="qx-stack s4">
        {worst ? (
          <Focus eyebrow="Look Here First"
            title={`${worst.room}${role === 'executive' && worst.branch_name ? `, ${worst.branch_name}` : ''} Has The Longest Wait`}
            body={`${worst.waiting} ${worst.waiting === 1 ? lower(terms.visitor.one) : people} waiting to be called; the longest has been in the building ${mins(worst.longest_wait_minutes)}.${worst.presiding ? ` Before ${worst.presiding}.` : ''}`}
            stats={[{ label: 'Waiting', value: String(worst.waiting), dir: 'bad' }, { label: 'Not Arrived', value: String(worst.not_arrived) }]}
            action={{ label: role === 'executive' ? 'Open Courtrooms Now' : 'Open Its List', onClick: () => onNav('courtrooms') }} />
        ) : (
          <Focus eyebrow="Right Now" title="Nobody Is Waiting"
            body={rooms.length ? `Every ${lower(terms.visitor.one)} who has checked in has been called.` : 'No courtroom is sitting yet today.'} />
        )}
      </div>

      <Stat span={4} icon={Users} label="Did Not Attend" value={didNotAttend ?? '—'} unit={didNotAttend !== null ? '%' : undefined}
        foot={w ? `This week, ${w.absent} of ${w.listed} listed matters had nobody check in.` : ''} />
      <Stat span={4} icon={Timer} label="Check-In To Called" value={mins(w?.wait_to_call.average_minutes ?? null)}
        foot={`This week, the average wait in the building before a matter was called.`} />
      <Stat span={4} icon={Clock} label="Adjourned" value={w?.outcomes.adjourned ?? '—'}
        foot={w ? `This week. ${w.outcomes.disposed} disposed of, ${w.outcomes.continued} to their next stage.` : ''} />
    </div>
  );
}
