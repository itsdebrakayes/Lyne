/**
 * StationsPanel — pairing the kiosks and lobby TVs that run Lyne Station.
 *
 * Lyne Station (apps/station, docs/STATION_INSTALL.md) is installed from a
 * thumb drive on the kiosk's computer or the small PC behind a TV. On first
 * start it shows a six-character code. The manager types the code here and
 * says what the device is: the location's kiosk, or one of its lobby screens
 * (LobbyScreensPanel). The device then runs on a token of its own; nobody signs
 * in on it, and Unpair here sends it back to showing a code.
 * (migration 064; GET/POST/DELETE /api/stations)
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, MonitorSmartphone, Trash2 } from 'lucide-react';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import api from '@/lib/apiClient';
import { Card, Note, Pills } from '@/design/ui';
import { lastSeen } from './LobbyScreensPanel';

type Kind = 'kiosk' | 'screen';
type Station = {
  id: string; kind: Kind; name: string; screen: string | null; screen_switched_off: boolean;
  platform: string | null; app_version: string | null; waiting_for_device: boolean;
  paired_at: string | null; last_seen_at: string | null; online: boolean; claimed_by: string | null;
};
type LobbyScreen = { id: string; name: string };

const KINDS: Array<[Kind, string]> = [['kiosk', 'Kiosk'], ['screen', 'Lobby Screen']];

function status(s: Station) {
  if (s.waiting_for_device) return 'Waiting for the device to finish pairing';
  if (s.screen_switched_off) return 'Its lobby screen was switched off';
  return lastSeen(s.last_seen_at);
}

export function StationsPanel({ span = 12, branches }: {
  span?: number;
  /** Executives choose a location; a manager's own is used when absent. */
  branches?: Array<{ id: string; name: string }>;
}) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const [branchId, setBranchId] = useState(branches?.[0]?.id || '');
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<Kind>('kiosk');
  const [displayId, setDisplayId] = useState('');
  const [name, setName] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const needsBranch = Boolean(branches);
  const ready = !needsBranch || Boolean(branchId);
  const q = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : '';
  const key = ['stations', branchId];

  const list = useQuery({
    queryKey: key,
    enabled: ready,
    queryFn: () => api.get<{ stations: Station[] }>(`/stations${q}`),
    /* A device collects its token a few seconds after its code is entered. */
    refetchInterval: (query) => (query.state.data?.stations.some((s) => s.waiting_for_device) ? 4000 : 60_000),
  });
  const screens = useQuery({
    queryKey: ['lobby-screens', branchId],
    enabled: ready && kind === 'screen',
    queryFn: () => api.get<{ displays: LobbyScreen[] }>(`/displays${q}`),
  });
  const pair = useMutation({
    mutationFn: () => api.post<Station>('/stations/claim', {
      code: code.trim(), kind, name: name.trim(),
      ...(branchId ? { branch_id: branchId } : {}),
      ...(kind === 'screen' && displayId ? { display_id: displayId } : {}),
    }),
    onSuccess: () => { setCode(''); setName(''); setDisplayId(''); qc.invalidateQueries({ queryKey: key }); },
  });
  const unpair = useMutation({
    mutationFn: (id: string) => api.delete<{ unpaired: boolean }>(`/stations/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const devices = list.data?.stations ?? [];
  const lobby = screens.data?.displays ?? [];
  const canPair = ready && code.trim() && name.trim() && (kind === 'kiosk' || displayId) && !pair.isPending;
  const field = { padding: '9px 11px', borderRadius: 11, border: '1px solid var(--c-line)', background: 'var(--c-surface)', color: 'var(--c-text)', fontSize: 13 } as const;

  return (
    <Card span={span} title="Kiosks And Screens"
      cap={`A kiosk computer, or the small PC behind a lobby TV, runs Lyne Station. Turn it on and it shows a code. Enter the code here, say what the device is for, and it starts within a few seconds. Nobody signs in on the device, and you can unpair it here at any time.`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
          onSubmit={(e) => { e.preventDefault(); if (canPair) pair.mutate(); }}>
          {branches ? (
            <select aria-label={t.location.one} value={branchId} onChange={(e) => setBranchId(e.target.value)} style={field}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          ) : null}
          <input aria-label="Code on the device" placeholder="Code, e.g. K7Q-4MZ" value={code} maxLength={12} autoCapitalize="characters" spellCheck={false}
            onChange={(e) => setCode(e.target.value.toUpperCase())} style={{ ...field, width: 200, letterSpacing: '0.08em', fontWeight: 600 }} />
          <Pills label="What the device is" options={KINDS} value={kind} onChange={(v) => setKind(v as Kind)} />
          {kind === 'screen' ? (
            <select aria-label="Which lobby screen" value={displayId} onChange={(e) => setDisplayId(e.target.value)} style={field}>
              <option value="">Which lobby screen?</option>
              {lobby.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : null}
          <input aria-label="Device name" placeholder={kind === 'kiosk' ? 'Name it, e.g. Ground Floor Kiosk' : 'Name it, e.g. Main Hall TV'} value={name} maxLength={80}
            onChange={(e) => setName(e.target.value)} style={{ ...field, flex: '1 1 200px' }} />
          <button type="submit" className="qx-btn" disabled={!canPair}>
            <Link2 size={14} />{pair.isPending ? 'Pairing…' : 'Pair Device'}
          </button>
          {pair.error ? <span role="alert" style={{ color: 'var(--c-bad)', fontSize: 12 }}>{(pair.error as Error).message}</span> : null}
        </form>
        {kind === 'screen' && screens.isSuccess && !lobby.length ? (
          <Note icon={MonitorSmartphone} title="Create A Lobby Screen First"
            body="A TV shows one of this location's lobby screens. Create one under Lobby Screens, then pair the TV to it here." />
        ) : null}

        {list.isLoading ? (
          <div style={{ color: 'var(--c-dim)', fontSize: 12.5 }}>Loading devices…</div>
        ) : list.error ? (
          <Note icon={MonitorSmartphone} tone="bad" title="Could not load the devices" body={(list.error as Error).message} />
        ) : !devices.length ? (
          <Note icon={MonitorSmartphone} title="No Kiosks Or Screens Yet"
            body={`Install Lyne Station on the device, turn it on, and enter the code it shows. A kiosk lets people check in and take a ticket at this ${lower(t.location.one)}; a lobby screen shows the calls.`} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {devices.map((s) => (
              <div key={s.id} style={{ border: '1px solid var(--c-line)', borderRadius: 14, padding: '12px 14px', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div>
                    <b style={{ fontSize: 13.5 }}>{s.name}</b>
                    <span className="qx-tag" style={{ marginLeft: 8 }}>{s.kind === 'kiosk' ? 'Kiosk' : `Lobby Screen · ${s.screen || 'Switched Off'}`}</span>
                  </div>
                  <span style={{ color: s.online ? 'var(--c-text)' : 'var(--c-dim)', fontSize: 12 }}>
                    {[status(s), s.platform, s.app_version && `Lyne Station ${s.app_version}`, s.claimed_by && `Paired by ${s.claimed_by}`].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {confirming === s.id ? (
                    <>
                      <span style={{ color: 'var(--c-dim)', fontSize: 12 }}>It goes back to showing a code within a minute.</span>
                      <button type="button" className="qx-btn" disabled={unpair.isPending}
                        onClick={() => unpair.mutate(s.id, { onSettled: () => setConfirming(null) })}>
                        {unpair.isPending ? 'Unpairing…' : 'Yes, Unpair It'}
                      </button>
                      <button type="button" className="qx-btn ghost" onClick={() => setConfirming(null)}>Keep It</button>
                    </>
                  ) : (
                    <button type="button" className="qx-btn ghost" onClick={() => setConfirming(s.id)}><Trash2 size={14} />Unpair</button>
                  )}
                </div>
              </div>
            ))}
            {unpair.error ? <span role="alert" style={{ color: 'var(--c-bad)', fontSize: 12 }}>{(unpair.error as Error).message}</span> : null}
          </div>
        )}
      </div>
    </Card>
  );
}
