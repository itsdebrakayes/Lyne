/**
 * LinesPanel — the lines at a location and the desks that serve them: a court's
 * courtrooms, a branch's services and windows. Add, rename, close, open again.
 *
 * In a court a courtroom usually has its own line and the two share one name, so
 * it is shown as one thing. On a public day several courtrooms serve one line, and
 * that line lists them. The rules are the server's (utils/locationLines.js).
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DoorClosed, DoorOpen, LayoutList, Pencil, Plus } from 'lucide-react';
import api from '@/lib/apiClient';
import { deskIsLine, linesHeading, lower, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { Card, Note, Pills } from '@/design/ui';
import { Bad, PlaceSelect, Sure, linesKey, useLines, type Desk, type Line, type Place } from './settingsParts';

type Saved = { lines: Line[] };

/** Rename in place: the button becomes a box. */
function Rename({ name, busy, onSave }: { name: string; busy: boolean; onSave: (v: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  if (value === null) return <button type="button" className="qx-btn ghost" onClick={() => setValue(name)}><Pencil />Rename</button>;
  return (
    <form className="sp-acts qx-field" style={{ flexDirection: 'row', flex: 'none' }} onSubmit={(e) => { e.preventDefault(); if (value.trim() && value.trim() !== name) onSave(value.trim()); setValue(null); }}>
      <input aria-label={`New name for ${name}`} value={value} maxLength={80} autoFocus onChange={(e) => setValue(e.target.value)} />
      <button type="submit" className="qx-btn" disabled={busy || !value.trim()}>Save</button>
      <button type="button" className="qx-btn ghost" onClick={() => setValue(null)}>Cancel</button>
    </form>
  );
}

function DeskActions({ desk, t, busy, onChange }: { desk: Desk; t: SectorTerms; busy: boolean; onChange: (body: { label?: string; open?: boolean }) => void }) {
  if (!desk.open) return <button type="button" className="qx-btn ghost" disabled={busy} onClick={() => onChange({ open: true })}><DoorOpen />Open Again</button>;
  const coming = desk.sittings_to_come;
  return (
    <>
      <Rename name={desk.label} busy={busy} onSave={(label) => onChange({ label })} />
      <Sure label="Close" icon={<DoorClosed />} busy={busy} yes="Yes, Close It" no="Keep It Open" onYes={() => onChange({ open: false })}
        warning={coming ? `${coming} ${lower(coming === 1 ? t.session.one : t.session.many)} still to come here: move ${coming === 1 ? 'it' : 'them'} first.` : 'Nobody can join it until you open it again. Its records stay.'} />
    </>
  );
}

function LineBlock({ line, t, branchId, onSaved }: { line: Line; t: SectorTerms; branchId?: string; onSaved: (r: Saved) => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  const court = deskIsLine(t);
  /* In a court a line is served by courtrooms, or, at a registry or pay office,
     by desks: a desk's own name says so. */
  const atDesks = court && line.desks.every((d) => /\bdesk\b/i.test(d.label));
  const word = !court ? t.window : atDesks ? { one: 'Desk', many: 'Desks' } : t.counter;
  const body = (b: object) => ({ ...b, ...(branchId ? { branch_id: branchId } : {}) });
  const change = useMutation({
    mutationFn: ({ desk, ...b }: { desk?: string; label?: string; open?: boolean; name?: string }) => api.patch<Saved>(desk ? `/lines/desks/${desk}` : `/lines/${line.id}`, body(b)),
    onSuccess: onSaved,
  });
  const add = useMutation({
    mutationFn: (label: string) => api.post<Saved>(`/lines/${line.id}/desks`, body(label ? { label } : {})),
    onSuccess: (r) => { setAdding(null); onSaved(r); },
  });
  const one = line.desks.length === 1 && line.desks[0].label === line.name ? line.desks[0] : null;
  const open = line.desks.filter((d) => d.open).length;
  const busy = change.isPending;
  const facts = [
    line.ticket_prefix && `Tickets start ${line.ticket_prefix}`,
    one ? null : `${open} of ${line.desks.length} ${lower(word.many)} open`,
    line.elsewhere && `Also at other ${lower(t.location.many)}`,
    line.waiting ? `${line.waiting} waiting now` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className={`sp-item${open ? '' : ' sp-off'}`}>
      <div className="sp-row">
        <div className="sp-who"><div>
          <b>{line.name}</b>{open ? null : <span className="qx-tag">Closed</span>}
          <small>{facts}</small>
        </div></div>
        <div className="sp-acts">
          {one ? <DeskActions desk={one} t={t} busy={busy} onChange={(b) => change.mutate({ desk: one.id, ...b })} />
            : <Rename name={line.name} busy={busy} onSave={(name) => change.mutate({ name })} />}
        </div>
      </div>
      {one ? null : (
        <div className="sp-desks">
          {line.desks.map((d) => (
            <div className={`sp-row${d.open ? '' : ' sp-off'}`} key={d.id}>
              <span><b>{d.label}</b>{d.open ? null : <span className="qx-tag" style={{ marginLeft: 8 }}>Closed</span>}</span>
              <div className="sp-acts"><DeskActions desk={d} t={t} busy={busy} onChange={(b) => change.mutate({ desk: d.id, ...b })} /></div>
            </div>
          ))}
          <div className="sp-row">
            {adding === null ? (
              <button type="button" className="qx-btn ghost" onClick={() => (court ? setAdding(atDesks ? `${line.name}, Desk ${line.desks.length + 1}` : '') : add.mutate(''))}><Plus />{`Add A ${word.one}`}</button>
            ) : (
              <form className="sp-acts qx-field" style={{ flexDirection: 'row', flex: 'none' }} onSubmit={(e) => { e.preventDefault(); if (adding.trim()) add.mutate(adding.trim()); }}>
                <input aria-label={`Name of the new ${lower(word.one)}`} placeholder="Name, e.g. Court No. 7" value={adding} maxLength={80} autoFocus onChange={(e) => setAdding(e.target.value)} />
                <button type="submit" className="qx-btn" disabled={!adding.trim() || add.isPending}>Add</button>
                <button type="button" className="qx-btn ghost" onClick={() => setAdding(null)}>Cancel</button>
              </form>
            )}
          </div>
        </div>
      )}
      <Bad error={change.error || add.error} />
    </div>
  );
}

export function LinesPanel({ span = 12, branches }: { span?: number; branches?: Place[] }) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const court = deskIsLine(t);
  const [place, setPlace] = useState(branches?.[0]?.id || '');
  const [name, setName] = useState('');
  const [desks, setDesks] = useState('1');
  const [shares, setShares] = useState('own');
  const [lineId, setLineId] = useState('');
  const branchId = place || undefined;
  const list = useLines(branchId, !branches || Boolean(place));
  const lines = list.data?.lines ?? [];
  const shared = lines.find((l) => l.id === lineId) || lines[0];
  const onSaved = (r: Saved) => {
    qc.setQueryData(linesKey(branchId), { lines: r.lines });
    qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'location-lines' });
  };
  const add = useMutation({
    mutationFn: () => (court && shares === 'shared' && shared
      ? api.post<Saved>(`/lines/${shared.id}/desks`, { label: name.trim(), ...(branchId ? { branch_id: branchId } : {}) })
      : api.post<Saved>('/lines', { name: name.trim(), ...(court ? {} : { desks: Number(desks) || 1 }), ...(branchId ? { branch_id: branchId } : {}) })),
    onSuccess: (r) => { setName(''); onSaved(r); },
  });
  const where = branches?.find((b) => b.id === place)?.name || `this ${lower(t.location.one)}`;

  return (
    <Card span={span} title={linesHeading(t)}
      cap={court ? `Every courtroom and desk at ${where}. The names must match the court's own list, so each matter reaches the right room.`
        : `What ${lower(t.visitor.many)} can come to ${where} for, and the ${lower(t.window.many)} that serve each one.`}>
      <form className="sp-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
        <div className="qx-fieldrow">
          {branches ? <PlaceSelect label={t.location.one} places={branches} value={place} onChange={setPlace} /> : null}
          <label><span>{`New ${t.service.one}`}</span><input value={name} maxLength={80} placeholder={court ? 'e.g. Court No. 7' : 'e.g. New Accounts'} onChange={(e) => setName(e.target.value)} /></label>
          {court ? null : <label><span>{t.window.many}</span><input type="number" min={1} max={40} value={desks} onChange={(e) => setDesks(e.target.value)} /></label>}
          {court && shares === 'shared' && lines.length ? (
            <label><span>Which Line</span>
              <select value={shared?.id} onChange={(e) => setLineId(e.target.value)}>{lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>
          ) : null}
        </div>
        <div className="sp-end">
          {court && lines.length ? <Pills label="Its line" options={[['own', 'Has Its Own Line'], ['shared', 'Shares A Line']]} value={shares} onChange={setShares} /> : null}
          <button type="submit" className="qx-btn" disabled={!name.trim() || add.isPending || (Boolean(branches) && !place)}><Plus />{add.isPending ? 'Adding…' : `Add ${t.service.one}`}</button>
          <Bad error={add.error} />
        </div>
      </form>
      <div className="sp-list" style={{ marginTop: 16 }}>
        {list.isLoading ? <div className="sp-dim">Loading…</div>
          : list.error ? <Note icon={LayoutList} tone="bad" title="Could Not Load This List" body={(list.error as Error).message} />
            : !lines.length ? <Note icon={LayoutList} title={`No ${t.service.many} Yet`} body={`Add the first one above. ${t.visitor.many} can join a line as soon as it is here.`} />
              : lines.map((l) => <LineBlock key={l.id} line={l} t={t} branchId={branchId} onSaved={onSaved} />)}
      </div>
    </Card>
  );
}
