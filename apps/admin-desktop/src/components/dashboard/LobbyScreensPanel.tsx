/**
 * LobbyScreensPanel — "Now Serving" screens for the waiting room.
 *
 * A screen is a web page with its own private link. It runs on whatever the
 * branch already has: open the link in a smart TV's browser, a streaming stick
 * or a spare PC, or paste the embed code into existing signage software. It
 * shows ticket numbers and counters, and puts each new call over the whole
 * screen. Per screen, the manager chooses whether it names the person (no,
 * first name and initial, or the full name; never a restricted court matter)
 * and how many times it says each call. Only one screen that can show a call
 * says it aloud (the server sets the others to a chime), so screens never talk
 * over each other. A manager creates, changes and switches off screens for
 * their own branch; an executive for any branch.
 * (migrations 052, 063; GET/POST/PATCH/DELETE /api/displays)
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, MonitorPlay, Trash2, Tv } from 'lucide-react';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import api, { API_URL } from '@/lib/apiClient';
import { Card, Note, Pills } from '@/design/ui';
import { useTimeout } from '../../lib/timing';

type Names = 'off' | 'short' | 'full';
type Screen = {
  id: string; branch_id: string; service_id: string | null; service_name: string | null;
  name: string; names: Names; say_times: number;
  path: string; created_at: string; created_by: string | null; last_seen_at: string | null;
  /** Other screens the server set to a chime because this one now speaks. */
  silenced?: string[];
};

const NAME_CHOICES: Array<[Names, string]> = [['off', 'Number Only'], ['short', 'First Name And Initial'], ['full', 'Full Name']];
const SAY_CHOICES: Array<[string, string]> = [['0', 'Chime Only'], ['1', 'Said Once'], ['2', 'Said Twice'], ['3', 'Said Three Times']];

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The API lives at <origin>/api; screens are served from the same origin. */
const ORIGIN = API_URL.replace(/\/api\/?$/, '');
const linkOf = (s: Screen) => `${ORIGIN}${s.path}`;
const embedOf = (s: Screen) => `<iframe src="${linkOf(s)}" style="width:100%;height:100%;border:0" allow="autoplay"></iframe>`;

export function lastSeen(iso: string | null) {
  if (!iso) return 'Not opened yet';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 3) return 'On now';
  if (minutes < 90) return `Last on ${minutes} min ago`;
  return `Last on ${new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useTimeout(() => setCopied(false), copied ? 1800 : null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* clipboard refused: the link is still shown */ }
  };
  return (
    <button type="button" className="qx-btn ghost" onClick={copy}>
      {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : label}
    </button>
  );
}

export function LobbyScreensPanel({ span = 12, branches, services }: {
  span?: number;
  /** Executives choose a branch; a manager's own branch is used when absent. */
  branches?: Array<{ id: string; name: string }>;
  services?: Array<{ id: string; name: string }>;
}) {
  const t = useSectorTerms();
  const qc = useQueryClient();
  const [branchId, setBranchId] = useState(branches?.[0]?.id || '');
  const [name, setName] = useState('');
  const [serviceId, setServiceId] = useState('');
  const key = ['lobby-screens', branchId];
  const needsBranch = Boolean(branches);
  const list = useQuery({
    queryKey: key,
    enabled: !needsBranch || Boolean(branchId),
    queryFn: () => api.get<{ displays: Screen[] }>(`/displays${branchId ? `?branch_id=${encodeURIComponent(branchId)}` : ''}`),
  });
  const create = useMutation({
    mutationFn: () => api.post<Screen>('/displays', {
      ...(branchId ? { branch_id: branchId } : {}), name: name.trim(), ...(serviceId ? { service_id: serviceId } : {}),
    }),
    onSuccess: () => { setName(''); setServiceId(''); qc.invalidateQueries({ queryKey: key }); },
  });
  const update = useMutation({
    mutationFn: ({ id, ...change }: { id: string; names?: Names; say_times?: number }) => api.patch<Screen>(`/displays/${id}`, change),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  /* The latest change that set other screens to a chime, said once under the list. */
  const quieted = [update.data, create.data].find((s) => s?.silenced?.length);
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete<{ revoked: boolean }>(`/displays/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const [confirming, setConfirming] = useState<string | null>(null);

  const screens = list.data?.displays ?? [];
  const field = { padding: '9px 11px', borderRadius: 11, border: '1px solid var(--c-line)', background: 'var(--c-surface)', color: 'var(--c-text)', fontSize: 13 } as const;

  return (
    <Card span={span} title="Lobby Screens" cap={`A Now Calling screen for the waiting room. It runs on a TV or signage player you already have: open its link in the browser, or paste the embed code into your signage software. Each new call fills the screen with the number and the ${lower(t.counter.one)} to go to, and is said aloud, one call at a time and never over another. Names show only on a screen you turn them on for, and never for a restricted matter.`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
          onSubmit={(e) => { e.preventDefault(); if (name.trim() && !create.isPending) create.mutate(); }}>
          {branches ? (
            <select aria-label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} style={field}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          ) : null}
          <input aria-label="Screen name" placeholder="Name this screen, e.g. Main Hall" value={name} maxLength={80}
            onChange={(e) => setName(e.target.value)} style={{ ...field, flex: '1 1 220px' }} />
          {services?.length ? (
            <select aria-label="What it shows" value={serviceId} onChange={(e) => setServiceId(e.target.value)} style={field}>
              <option value="">Every line at the {lower(t.location.one)}</option>
              {services.map((s) => <option key={s.id} value={s.id}>Only {s.name}</option>)}
            </select>
          ) : null}
          <button type="submit" className="qx-btn" disabled={!name.trim() || create.isPending || (needsBranch && !branchId)}>
            <Tv size={14} />{create.isPending ? 'Creating…' : 'Create Screen'}
          </button>
          {create.error ? <span role="alert" style={{ color: 'var(--c-bad)', fontSize: 12 }}>{(create.error as Error).message}</span> : null}
        </form>

        {list.isLoading ? (
          <div style={{ color: 'var(--c-dim)', fontSize: 12.5 }}>Loading screens…</div>
        ) : list.error ? (
          <Note icon={MonitorPlay} tone="bad" title="Could not load the lobby screens" body={(list.error as Error).message} />
        ) : !screens.length ? (
          <Note icon={MonitorPlay} title="No Screens Yet"
            body="Name one above and create it. You will get a link to open on the TV, and an embed code for signage software." />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {screens.map((s) => (
              <div key={s.id} style={{ border: '1px solid var(--c-line)', borderRadius: 14, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
                  <div style={{ minWidth: 0 }}>
                    <b style={{ fontSize: 13.5 }}>{s.name}</b>
                    <span style={{ color: 'var(--c-dim)', fontSize: 12, marginLeft: 8 }}>{s.service_name ? `Only ${s.service_name}` : 'Every line'} · {lastSeen(s.last_seen_at)}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ color: 'var(--c-dim)', fontSize: 12 }}>With Each Number</span>
                    <Pills label={`Names on ${s.name}`} options={NAME_CHOICES} value={s.names}
                      onChange={(v) => update.mutate({ id: s.id, names: v as Names })} />
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ color: 'var(--c-dim)', fontSize: 12 }}>Each Call</span>
                    <Pills label={`Sound on ${s.name}`} options={SAY_CHOICES} value={String(s.say_times)}
                      onChange={(v) => update.mutate({ id: s.id, say_times: Number(v) })} />
                  </div>
                  {update.error && update.variables?.id === s.id ? (
                    <span role="alert" style={{ color: 'var(--c-bad)', fontSize: 12 }}>{(update.error as Error).message}</span>
                  ) : null}
                </div>
                <input readOnly aria-label={`Link for ${s.name}`} value={linkOf(s)} onFocus={(e) => e.currentTarget.select()}
                  style={{ ...field, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5, width: '100%' }} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <CopyButton text={linkOf(s)} label="Copy Link" />
                  <CopyButton text={embedOf(s)} label="Copy Embed Code" />
                  <a className="qx-btn ghost" href={linkOf(s)} target="_blank" rel="noreferrer"><ExternalLink size={14} />Preview</a>
                  {confirming === s.id ? (
                    <>
                      <button type="button" className="qx-btn" disabled={revoke.isPending}
                        onClick={() => revoke.mutate(s.id, { onSettled: () => setConfirming(null) })}>
                        {revoke.isPending ? 'Switching Off…' : 'Yes, Switch It Off'}
                      </button>
                      <button type="button" className="qx-btn ghost" onClick={() => setConfirming(null)}>Keep It</button>
                      <span style={{ color: 'var(--c-dim)', fontSize: 12 }}>The link stops working on every TV using it.</span>
                    </>
                  ) : (
                    <button type="button" className="qx-btn ghost" onClick={() => setConfirming(s.id)}><Trash2 size={14} />Switch Off</button>
                  )}
                </div>
              </div>
            ))}
            {quieted ? (
              <Note icon={MonitorPlay} title={`${listed(quieted.silenced ?? [])} ${quieted.silenced?.length === 1 ? 'Is' : 'Are'} Now Chime Only`}
                body={`${quieted.name} now says the calls aloud. Only one screen that shows a call says it, so two screens in the same room never talk over each other.`} />
            ) : null}
            <div style={{ color: 'var(--c-dim)', fontSize: 12 }}>
              Calls are said one at a time, in the order they were made: each is said in full before the next begins. Only one screen that can show a call says it aloud; giving a screen a voice sets the others showing the same {lower(t.service.many)} to Chime Only. Anyone with a screen's link can see what it shows, names included, so treat it like the screen itself. Most TV browsers stay silent until someone touches the screen or presses OK on the remote once; the screen says so until then. Add <code>?sound=0</code> to the link for no sound at all, or <code>?lines=0</code> to show only the numbers being called.
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
