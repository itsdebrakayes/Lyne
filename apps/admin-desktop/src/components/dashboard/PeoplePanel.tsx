/**
 * PeoplePanel — who has a Lyne account here: ask for one, change it, switch it off.
 *
 * Nobody sets another person's password. The request goes to DKS Technologies,
 * and once approved the person gets a link to a page where they choose their own.
 * A manager looks after their own location; an executive looks after all of them.
 * (routes/staff-invite.js and routes/staff.js; the server checks every rule here.)
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, PauseCircle, Pencil, PlayCircle, UserPlus, Users, X } from 'lucide-react';
import api from '@/lib/apiClient';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { lower, useSectorTerms, type SectorTerms, type StaffRole } from '@/hooks/useSectorTerms';
import { Card, InlineSearch, Note, avatarStyle, initials } from '@/design/ui';
import { Bad, PlaceSelect, Sure, useLines, type Place } from './settingsParts';

type Role = Extract<StaffRole, 'line_staff' | 'supervisor' | 'manager' | 'executive'>;
type Person = {
  id: string; full_name: string; email: string; role_name: Role | 'kiosk_clerk' | 'platform_admin'; is_active: number | boolean;
  branch_id: string | null; branch_name: string | null; assigned_service_id: string | null; assigned_service_name: string | null;
};
type Invite = {
  id: string; full_name: string; email: string; role: Role; status: 'requested' | 'pending' | 'declined'; decline_reason: string | null;
  branch_name: string | null; service_name: string | null; expires_at: string; link: string | null; can_manage: boolean;
};

const RANK: Record<string, number> = { line_staff: 1, supervisor: 2, manager: 3, executive: 4 };
/** Who each role may invite, and move people between. */
const UNDER: Record<string, Role[]> = { manager: ['line_staff', 'supervisor'], executive: ['line_staff', 'supervisor', 'manager'] };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

/** Where someone works: their role, their location, and a clerk's line. */
function RoleFields({ t, roles, role, setRole, places, place, setPlace, line, setLine }: {
  t: SectorTerms; roles: Role[]; role: Role; setRole: (r: Role) => void;
  places?: Place[]; place: string; setPlace: (id: string) => void; line: string; setLine: (id: string) => void;
}) {
  const lines = useLines(place || undefined, role === 'line_staff' && (!places || Boolean(place)));
  const open = (lines.data?.lines ?? []).filter((l) => l.desks.some((d) => d.open));
  return (
    <>
      <label><span>What They Do</span>
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => <option key={r} value={r}>{t.roles[r]}</option>)}
        </select>
      </label>
      {places ? <PlaceSelect label={t.location.one} places={places} value={place} onChange={(id) => { setPlace(id); setLine(''); }} /> : null}
      {role === 'line_staff' ? (
        <label><span>{t.service.one}<small>Optional</small></span>
          <select value={line} onChange={(e) => setLine(e.target.value)}>
            <option value="">{`Any, Decided Each Day`}</option>
            {open.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      ) : null}
    </>
  );
}

function PersonRow({ person: p, t, me, places, onSaved }: { person: Person; t: SectorTerms; me: { id: string; role: string }; places?: Place[]; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.full_name);
  const [role, setRole] = useState<Role>(RANK[p.role_name] ? (p.role_name as Role) : 'line_staff');
  const [place, setPlace] = useState(p.branch_id || places?.[0]?.id || '');
  const [line, setLine] = useState(p.assigned_service_id || '');
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put(`/staff/${p.id}`, body),
    onSuccess: () => { setEditing(false); onSaved(); },
  });
  const active = Boolean(p.is_active);
  const under = (UNDER[me.role] || []).includes(p.role_name as Role);
  const title = p.role_name === 'platform_admin' ? 'DKS Technologies' : t.roles[p.role_name] || p.role_name;

  return (
    <div className={`sp-item${active ? '' : ' sp-off'}`}>
      <div className="sp-row">
        <div className="sp-who">
          <span className="qx-av" style={avatarStyle(p.full_name)}>{initials(p.full_name)}</span>
          <div>
            <b>{p.full_name}</b><span className="qx-tag">{active ? title : `${title} · Switched Off`}</span>
            <small>{[p.email, places && (p.branch_name || `Every ${lower(t.location.one)}`), p.role_name === 'line_staff' && p.assigned_service_name].filter(Boolean).join(' · ')}</small>
          </div>
        </div>
        <div className="sp-acts">
          {p.id === me.id ? <span>You</span> : !under ? null : active ? (
            <>
              <button type="button" className="qx-btn ghost" aria-expanded={editing} onClick={() => setEditing((v) => !v)}><Pencil />Change</button>
              <Sure label="Switch Off" icon={<PauseCircle />} busy={save.isPending} warning="They are signed out at once. Their records stay."
                yes="Yes, Switch It Off" no="Keep It On" onYes={() => save.mutate({ is_active: false })} />
            </>
          ) : (
            <button type="button" className="qx-btn ghost" disabled={save.isPending} onClick={() => save.mutate({ is_active: true })}><PlayCircle />Switch Back On</button>
          )}
        </div>
      </div>
      {editing ? (
        <form className="sp-form sp-edit" onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ full_name: name.trim(), role, ...(places ? { branch_id: place } : {}), ...(role === 'line_staff' && line ? { assigned_service_id: line } : {}) });
        }}>
          <div className="qx-fieldrow">
            <label><span>Name</span><input value={name} maxLength={255} onChange={(e) => setName(e.target.value)} /></label>
            <RoleFields t={t} roles={UNDER[me.role]} role={role} setRole={setRole} places={places} place={place} setPlace={setPlace} line={line} setLine={setLine} />
          </div>
          <div className="sp-end">
            <button type="submit" className="qx-btn" disabled={!name.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
            <button type="button" className="qx-btn ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
      <Bad error={save.error} />
    </div>
  );
}

function InviteRow({ invite: i, t, showPlace, onChanged }: { invite: Invite; t: SectorTerms; showPlace: boolean; onChanged: () => void }) {
  const [copied, setCopied] = useState(false);
  const send = useMutation({ mutationFn: () => api.post(`/staff-invite/${i.id}/send`, {}) });
  const withdraw = useMutation({ mutationFn: () => api.delete(`/staff-invite/${i.id}`), onSuccess: onChanged });
  const copy = async () => { await navigator.clipboard.writeText(i.link!); setCopied(true); };
  const state = i.status === 'requested' ? 'Waiting for DKS Technologies to approve it.'
    : i.status === 'declined' ? `Not approved${i.decline_reason ? `: ${i.decline_reason}` : '.'}`
      : `Approved. The link works until ${day(i.expires_at)}.`;
  return (
    <div className="sp-item">
      <div className="sp-row">
        <div className="sp-who">
          <span className="qx-av" style={avatarStyle(i.full_name)}>{initials(i.full_name)}</span>
          <div>
            <b>{i.full_name}</b><span className="qx-tag">{t.roles[i.role]}</span>
            <small>{[i.email, showPlace && i.branch_name, i.service_name].filter(Boolean).join(' · ')}</small>
            <small>{send.isSuccess ? `Emailed to ${i.email}.` : state}</small>
          </div>
        </div>
        {i.can_manage ? (
          <div className="sp-acts">
            {i.link ? (
              <>
                <button type="button" className="qx-btn" onClick={copy}><Copy />{copied ? 'Copied' : 'Copy Link'}</button>
                <button type="button" className="qx-btn ghost" disabled={send.isPending} onClick={() => send.mutate()}><Mail />{send.isPending ? 'Sending…' : 'Email It'}</button>
              </>
            ) : null}
            {i.status === 'declined'
              ? <button type="button" className="qx-btn ghost" onClick={() => withdraw.mutate()}><X />Clear</button>
              : <Sure label="Withdraw" icon={<X />} busy={withdraw.isPending} warning={i.link ? 'Their link stops working.' : 'The request is taken back.'} yes="Yes, Withdraw It" no="Keep It" onYes={() => withdraw.mutate()} />}
          </div>
        ) : null}
      </div>
      <Bad error={send.error || withdraw.error} />
    </div>
  );
}

export function PeoplePanel({ span = 12, branches }: { span?: number; /** An executive looks after every location; a manager their own. */ branches?: Place[] }) {
  const t = useSectorTerms();
  const { admin } = useAdminAuth();
  const qc = useQueryClient();
  const businessId = admin?.staffRecord.business_id;
  const me = { id: admin?.staffRecord.id || '', role: admin?.role || '' };
  const roles = UNDER[me.role] || [];
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('line_staff');
  const [place, setPlace] = useState(branches?.[0]?.id || '');
  const [line, setLine] = useState('');
  const [find, setFind] = useState('');

  const people = useQuery({ queryKey: ['people', businessId], enabled: Boolean(businessId), queryFn: () => api.get<Person[]>(`/staff?business_id=${businessId}&include_inactive=1`) });
  const invites = useQuery({ queryKey: ['staff-invites', businessId], enabled: Boolean(businessId), queryFn: () => api.get<Invite[]>(`/staff-invite/pending?business_id=${businessId}`) });
  const refresh = () => qc.invalidateQueries();
  const ask = useMutation({
    mutationFn: () => api.post('/staff-invite/create', {
      business_id: businessId, full_name: name.trim(), email: email.trim(), role,
      ...(place ? { branch_id: place } : {}), ...(role === 'line_staff' && line ? { assigned_service_id: line } : {}),
    }),
    onSuccess: () => { setName(''); setEmail(''); refresh(); },
  });

  const needle = find.trim().toLowerCase();
  const shown = (people.data ?? [])
    .filter((p) => p.role_name !== 'kiosk_clerk' && p.role_name !== 'platform_admin')
    .filter((p) => !needle || `${p.full_name} ${p.email} ${p.branch_name || ''} ${p.assigned_service_name || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(b.is_active)) - Number(Boolean(a.is_active)) || (RANK[b.role_name] || 0) - (RANK[a.role_name] || 0) || a.full_name.localeCompare(b.full_name));
  const waiting = invites.data ?? [];
  const here = branches ? `any ${lower(t.location.one)}` : `this ${lower(t.location.one)}`;

  return (
    <>
      <Card span={span} title="Add Someone"
        cap="DKS Technologies approves each new account. Then the person gets a link, chooses their own password, and signs in. Nobody else ever knows it.">
        <form className="sp-form" onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
          <div className="qx-fieldrow">
            <label><span>Name</span><input value={name} maxLength={255} autoComplete="off" onChange={(e) => { setName(e.target.value); if (ask.isSuccess) ask.reset(); }} /></label>
            <label><span>Work Email</span><input type="email" value={email} maxLength={254} autoComplete="off" onChange={(e) => setEmail(e.target.value)} /></label>
            <RoleFields t={t} roles={roles} role={role} setRole={setRole} places={branches} place={place} setPlace={setPlace} line={line} setLine={setLine} />
          </div>
          <div className="sp-end">
            <button type="submit" className="qx-btn" disabled={!name.trim() || !email.trim() || (Boolean(branches) && !place) || ask.isPending}><UserPlus />{ask.isPending ? 'Sending…' : 'Ask For This Account'}</button>
            {ask.isSuccess ? <span className="sp-dim" role="status">Sent to DKS Technologies. You will see here when it is approved.</span> : null}
            <Bad error={ask.error} />
          </div>
        </form>
        {waiting.length ? (
          <>
            <div className="sp-head">Not Set Up Yet</div>
            <div className="sp-list">{waiting.map((i) => <InviteRow key={i.id} invite={i} t={t} showPlace={Boolean(branches)} onChanged={refresh} />)}</div>
          </>
        ) : null}
      </Card>

      <Card span={span} title="People" cap={`Everyone with a Lyne account at ${here}.`}
        tools={<InlineSearch value={find} onChange={setFind} placeholder="Find a person" />}>
        {people.isLoading ? <div className="sp-dim">Loading people…</div>
          : people.error ? <Note icon={Users} tone="bad" title="Could Not Load People" body={(people.error as Error).message} />
            : !shown.length ? <Note icon={Users} title={needle ? 'Nobody Matches' : 'Nobody Yet'} body={needle ? `No name, email or ${lower(t.location.one)} matches “${find}”.` : 'Ask for the first account above.'} />
              : <div className="sp-list">{shown.map((p) => <PersonRow key={`${p.id}-${p.role_name}-${p.branch_id}-${p.assigned_service_id}`} person={p} t={t} me={me} places={branches} onSaved={refresh} />)}</div>}
      </Card>
    </>
  );
}
