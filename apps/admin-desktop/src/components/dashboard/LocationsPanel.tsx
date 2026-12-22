/**
 * LocationsPanel — the executive's list of locations: add one, correct its name,
 * address, hours and open days. Its lines and its people are set up in the
 * sections beside this one.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Pencil, Plus } from 'lucide-react';
import api from '@/lib/apiClient';
import { PARISHES } from '@/lib/parishes';
import { linesHeading, lower, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { Card, Note } from '@/design/ui';
import { Bad, usePlaces, type PlaceRow } from './settingsParts';

const DAYS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const WEEKDAYS = [1, 2, 3, 4, 5];
const daysOf = (v: string | null) => (v ? v.split(',').map(Number) : WEEKDAYS);
const daysText = (v: string | null) => {
  const on = daysOf(v);
  if (on.length === 5 && WEEKDAYS.every((d) => on.includes(d))) return 'Monday to Friday';
  return DAYS.filter(([n]) => on.includes(n)).map(([, l]) => l).join(', ');
};
const clock = (v: string | null) => {
  if (!v) return '';
  const [h, m] = v.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

function LocationForm({ at, businessId, t, onDone, onCancel }: { at?: PlaceRow; businessId: string; t: SectorTerms; onDone: () => void; onCancel?: () => void }) {
  const [f, setF] = useState({
    name: at?.name || '', address: at?.address || '', parish: at?.parish || PARISHES[0], phone: at?.phone || '',
    opening_time: (at?.opening_time || '08:30').slice(0, 5), closing_time: (at?.closing_time || '16:00').slice(0, 5),
  });
  const [days, setDays] = useState(daysOf(at?.open_days ?? null));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, name: f.name.trim(), address: f.address.trim(), phone: f.phone.trim(), open_days: [...days].sort().join(',') };
      return at ? api.put(`/branches/${at.id}`, body) : api.post('/branches', { ...body, business_id: businessId });
    },
    onSuccess: onDone,
  });
  const backwards = f.closing_time <= f.opening_time;
  return (
    <form className={`sp-form${at ? ' sp-edit' : ''}`} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="qx-fieldrow">
        <label><span>Name</span><input value={f.name} maxLength={255} placeholder={`How ${lower(t.visitor.many)} know it`} onChange={set('name')} /></label>
        <label><span>Address</span><input value={f.address} maxLength={500} onChange={set('address')} /></label>
        <label><span>Parish</span>
          <select value={f.parish} onChange={set('parish')}>
            {(PARISHES.includes(f.parish) ? PARISHES : [f.parish, ...PARISHES]).map((p) => <option key={p}>{p}</option>)}
          </select>
        </label>
        <label><span>Phone<small>Optional</small></span><input value={f.phone} maxLength={50} placeholder="(876) 000-0000" onChange={set('phone')} /></label>
        <label><span>Opens</span><input type="time" value={f.opening_time} onChange={set('opening_time')} /></label>
        <label><span>Closes</span><input type="time" value={f.closing_time} onChange={set('closing_time')} /></label>
      </div>
      <div className="sp-days" role="group" aria-label="Days it is open">
        {DAYS.map(([n, label]) => (
          <button key={n} type="button" aria-pressed={days.includes(n)} onClick={() => setDays((d) => (d.includes(n) ? d.filter((x) => x !== n) : [...d, n]))}>{label}</button>
        ))}
      </div>
      <div className="sp-end">
        <button type="submit" className="qx-btn" disabled={!f.name.trim() || !days.length || backwards || save.isPending}>
          {at ? null : <Plus />}{save.isPending ? 'Saving…' : at ? 'Save' : `Add ${t.location.one}`}
        </button>
        {onCancel ? <button type="button" className="qx-btn ghost" onClick={onCancel}>Cancel</button> : null}
        {backwards ? <span className="sp-bad">It has to close after it opens.</span> : null}
        <Bad error={save.error} />
      </div>
    </form>
  );
}

export function LocationsPanel({ span = 12, businessId }: { span?: number; businessId: string }) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const places = usePlaces(businessId);
  const [editing, setEditing] = useState<string | null>(null);
  const [added, setAdded] = useState(0);
  const saved = () => { setEditing(null); setAdded((n) => n + 1); qc.invalidateQueries(); };
  const rows = places.data ?? [];
  return (
    <>
      <Card span={span} title={`Add A ${t.location.one}`} cap={`Next, add its ${lower(t.service.many)} under ${linesHeading(t)}, then its people under People.`}>
        <LocationForm key={added} businessId={businessId} t={t} onDone={saved} />
      </Card>
      <Card span={span} title={t.location.many} cap={`What ${lower(t.visitor.many)} see in the Lyne app and on the kiosk. Changes show straight away.`}>
        {places.isLoading ? <div className="sp-dim">Loading…</div>
          : places.error ? <Note icon={Building2} tone="bad" title="Could Not Load This List" body={(places.error as Error).message} />
            : (
              <div className="sp-list">
                {rows.map((b) => (
                  <div className="sp-item" key={b.id}>
                    <div className="sp-row">
                      <div className="sp-who"><div>
                        <b>{b.name}</b>
                        <small>{[b.address, b.parish, b.phone].filter(Boolean).join(', ') || 'No address yet'}</small>
                        <small>{b.opening_time && b.closing_time ? `${clock(b.opening_time)} to ${clock(b.closing_time)}, ${daysText(b.open_days)}` : 'No opening hours yet'}</small>
                      </div></div>
                      <div className="sp-acts">
                        <button type="button" className="qx-btn ghost" aria-expanded={editing === b.id} onClick={() => setEditing(editing === b.id ? null : b.id)}><Pencil />Change</button>
                      </div>
                    </div>
                    {editing === b.id ? <LocationForm at={b} businessId={businessId} t={t} onDone={saved} onCancel={() => setEditing(null)} /> : null}
                  </div>
                ))}
              </div>
            )}
      </Card>
    </>
  );
}
