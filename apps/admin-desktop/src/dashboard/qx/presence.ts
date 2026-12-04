/**
 * presence — whether someone is in today, from what they told the system: a
 * shift they clocked into, or the live presence feed. The manager's and the
 * supervisor's screens both read people through this, so nobody is "Not In
 * Today" on one and "Between Matters" on the other.
 */
import type { StaffInsight } from '@/hooks/useDashboardData';

export type Presence = { staff_id: string; on_break: boolean };

export function presenceOf(
  presence: Presence[] | undefined,
  s: Pick<StaffInsight, 'staff_id' | 'clocked_in_at' | 'on_break_since'>,
): 'off' | 'break' | 'on' {
  const live = (presence ?? []).find((p) => String(p.staff_id) === String(s.staff_id));
  if (!live && !s.clocked_in_at) return 'off';
  return (live ? live.on_break : Boolean(s.on_break_since)) ? 'break' : 'on';
}
