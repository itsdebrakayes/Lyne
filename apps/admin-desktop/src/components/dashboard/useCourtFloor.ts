/**
 * useCourtFloor — today's courtrooms, from /hearings/floor. The top bar's
 * courtroom count and End Of Day read it here, so a court never shows two
 * different numbers of courtrooms.
 */
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/apiClient';

export type CourtFloor = {
  totals: { courtrooms: number; listed: number; arrived: number; waiting: number; dealt_with: number; not_arrived: number };
  rooms: Array<{ room: string; clerk: string | null; in_court: number; avg_wait_to_call_minutes: number | null }>;
};

export function useCourtFloor(businessId: string | null | undefined, branchId?: string | null, enabled = true) {
  return useQuery({
    queryKey: ['court-floor', businessId, branchId],
    queryFn: () => api.get<CourtFloor>(`/hearings/floor?business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`),
    enabled: Boolean(businessId) && enabled,
    refetchInterval: 60_000,
  });
}
