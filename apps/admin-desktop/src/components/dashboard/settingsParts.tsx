/** The few pieces People, Courtrooms and Courts share in Settings. */
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/apiClient';
import './settings-panels.css';

export type Place = { id: string; name: string };

/** A line at a location and the desks that serve it (GET /api/lines). */
export type Desk = { id: string; label: string; open: boolean; sittings_to_come: number };
export type Line = { id: string; name: string; ticket_prefix: string | null; minutes: number; elsewhere: boolean; waiting: number; desks: Desk[] };

export const linesKey = (branchId?: string) => ['location-lines', branchId || 'mine'];

export function useLines(branchId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: linesKey(branchId), enabled,
    queryFn: () => api.get<{ lines: Line[] }>(`/lines${branchId ? `?branch_id=${encodeURIComponent(branchId)}` : ''}`),
  });
}

export const Bad = ({ error }: { error: unknown }) => (error ? <span role="alert" className="sp-bad">{(error as Error).message}</span> : null);

/** A button that asks once more before it acts, saying what will happen. */
export function Sure({ label, icon, warning, yes, no, busy, onYes }: {
  label: string; icon?: ReactNode; warning: string; yes: string; no: string; busy?: boolean; onYes: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="qx-btn ghost" onClick={() => setAsking(true)}>{icon}{label}</button>;
  return (
    <>
      <span className="sp-ask">{warning}</span>
      <button type="button" className="qx-btn" disabled={busy} onClick={() => { onYes(); setAsking(false); }}>{busy ? 'One Moment…' : yes}</button>
      <button type="button" className="qx-btn ghost" onClick={() => setAsking(false)}>{no}</button>
    </>
  );
}

export function PlaceSelect({ label, places, value, onChange }: { label: string; places: Place[]; value: string; onChange: (id: string) => void }) {
  return (
    <label><span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  );
}

export type PlaceRow = Place & {
  address: string | null; parish: string | null; phone: string | null;
  opening_time: string | null; closing_time: string | null; open_days: string | null;
};

/** Every location there is, new ones included: the dashboards' own list only has those with visits. */
export function usePlaces(businessId: string | undefined) {
  return useQuery({
    queryKey: ['setup-branches', businessId], enabled: Boolean(businessId), staleTime: 60_000,
    queryFn: () => api.get<PlaceRow[]>(`/branches?business_id=${businessId}`),
  });
}
