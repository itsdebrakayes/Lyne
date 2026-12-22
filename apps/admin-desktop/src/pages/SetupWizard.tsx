/**
 * First-run setup.
 *
 * A brand-new business has no branches, no services and no counters, so every
 * screen in the admin app is legitimately empty and there is nothing to click
 * that would fix it. This is the one flow that turns an empty database into a
 * working branch, and it runs once.
 *
 * Design rules specific to this screen:
 *  • It asks for the MINIMUM needed to open a queue tomorrow morning. Anything
 *    that can be edited later in Settings is not asked for here.
 *  • Every step says why it is being asked, because the person doing this is
 *    usually setting the system up for other people to use.
 *  • Nothing is written until the final step. A half-finished setup that
 *    created three of five things would be worse than one that did nothing.
 *  • Lines come pre-filled with what this kind of organisation usually runs
 *    (hooks/sectorExamples), so the common path is confirming, not typing.
 *  • If saving stops part way, pressing Create again carries on from there: what
 *    was already made is kept, never made twice.
 *  • "Save & Finish Later" keeps what was typed on this computer (nothing is
 *    written to Lyne), and the Overview offers to finish until a location exists.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, LogOut, Users } from 'lucide-react';
import api from '@/lib/apiClient';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { deskIsLine, linesHeading, lower, servingDesk, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { linePrefix, suggestedLines, type SuggestedLine } from '@/hooks/sectorExamples';
import { Card, Note, avatarStyle } from '@/design/ui';
import '@/design/qx.css';
import './setup-wizard.css';

type Step = 'branch' | 'services' | 'counters' | 'targets' | 'review';

/** The five steps: their names, the line under each, Lyne's tip, and whether
 *  the defaults are good enough to skip it. Words follow the sector. */
function stepsFor(t: SectorTerms): Array<{ key: Step; title: string; sub: string; say: string; optional?: boolean }> {
  const desk = servingDesk(t);
  return [
    { key: 'branch', title: `Your First ${t.location.one}`, sub: 'Name, parish and opening hours',
      say: `About 5 minutes. Nothing is saved to Lyne until the last step, and Save & Finish Later keeps what you have typed on this computer.` },
    { key: 'services', title: linesHeading(t), sub: `What ${lower(t.visitor.many)} come in for`,
      say: `${deskIsLine(t) ? `Each ${lower(t.service.one)} or desk` : `Each ${lower(t.service.one)}`} becomes its own line. The common ones are ticked; add anything missing.` },
    { key: 'counters', title: deskIsLine(t) ? `${desk.many} At Each One` : desk.many, sub: 'How many serve each line', optional: true,
      say: `This is the physical count, not who is in today. A quiet ${lower(desk.one)} costs nothing: the boards only flag one when people are waiting for it.` },
    { key: 'targets', title: 'Targets', sub: 'What everyone works to', optional: true,
      say: 'Every score and report is judged against these. Sensible starting points are filled in; change them any time under Targets.' },
    { key: 'review', title: 'Review', sub: 'Check it over, then create',
      say: 'Last step. Nothing goes live until you press Create And Finish.' },
  ];
}
const MIN_LEFT = [5, 4, 2, 1, 1];

/** Kept on this computer only, so a half-finished setup survives closing the app. */
const DRAFT_KEY = (businessId?: string) => `lyne.setup.draft.${businessId || 'none'}`;
export const SETUP_LATER_KEY = 'lyne.setup.later';
function readDraft(businessId?: string) {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY(businessId)) || 'null'); } catch { return null; }
}

const PARISHES = [
  'Kingston', 'St. Andrew', 'St. Catherine', 'Clarendon', 'Manchester',
  'St. Elizabeth', 'Westmoreland', 'Hanover', 'St. James', 'Trelawny',
  'St. Ann', 'St. Mary', 'Portland', 'St. Thomas',
];

export default function SetupWizard({ onDone }: { onDone?: () => void }) {
  const { admin } = useAdminAuth();
  const businessId = admin?.staffRecord.business_id;
  const terms = useSectorTerms();
  const STEPS = stepsFor(terms);
  const desk = servingDesk(terms);
  const offered = suggestedLines(terms.sector);
  const draft = useMemo(() => readDraft(businessId), [businessId]);

  const [step, setStep] = useState<Step>(draft?.step || 'branch');
  const [reached, setReached] = useState<number>(draft?.reached || 0);
  const [branch, setBranch] = useState(draft?.branch || {
    name: '', parish: 'Kingston', address: '', phone: '',
    opening_time: '08:30', closing_time: '16:00',
  });
  const [picked, setPicked] = useState<string[]>(draft?.picked || offered.filter((s) => s.usual).map((s) => s.name));
  const [custom, setCustom] = useState('');
  const [windows, setWindows] = useState<Record<string, number>>(draft?.windows || {});
  const [targets, setTargets] = useState<{ wait: number; completion: number; noShow: number }>(draft?.targets || { wait: 20, completion: 85, noShow: 10 });
  const [error, setError] = useState('');

  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY(businessId), JSON.stringify({ step, reached, branch, picked, windows, targets })); } catch { /* storage refused: the draft lives only in this window */ }
  }, [businessId, step, reached, branch, picked, windows, targets]);

  const services = useMemo(() => {
    const ticked = offered.filter((s) => picked.includes(s.name));
    const taken = offered.map((s) => s.prefix);
    const typed = picked.filter((n) => !offered.some((s) => s.name === n)).map((n): SuggestedLine => {
      const prefix = linePrefix(n, taken);
      taken.push(prefix);
      return { name: n, prefix, minutes: 15 };
    });
    return [...ticked, ...typed];
  }, [picked, offered]);
  const windowsFor = (name: string) => windows[name] ?? (deskIsLine(terms) ? 1 : 2);
  /* A court's desk goes by its own name, on the lobby screen and in the list a
     clerk picks from: "Court No. 1", never "Counter 1 - Court No. 1". */
  const deskLabel = (name: string, n: number) => (!deskIsLine(terms) ? undefined : windowsFor(name) === 1 ? name : `${name}, Desk ${n + 1}`);
  const totalWindows = services.reduce((t, s) => t + windowsFor(s.name), 0);

  const idx = STEPS.findIndex((s) => s.key === step);
  const canNext =
    step === 'branch' ? branch.name.trim().length > 1
      : step === 'services' ? services.length > 0
      : true;

  /* Everything is written here, in order, and only here. `made` is what has been
     saved so far, so a second press after a dropped connection adds the rest. */
  const made = useRef<{ branchId?: string; services: Record<string, string>; desks: Record<string, number> }>({ services: {}, desks: {} });
  const create = useMutation({
    mutationFn: async () => {
      if (!businessId) throw new Error('No business is attached to your account.');
      const done = made.current;

      if (!done.branchId) {
        const created = await api.post<{ id: string }>('/branches', {
          business_id: businessId,
          name: branch.name.trim(),
          parish: branch.parish,
          address: branch.address.trim() || null,
          phone: branch.phone.trim() || null,
          opening_time: branch.opening_time,
          closing_time: branch.closing_time,
          is_main_branch: true,
        });
        done.branchId = created.id;
      }

      for (const s of services) {
        if (!done.services[s.name]) {
          const created = await api.post<{ id: string }>('/services', {
            business_id: businessId,
            name: s.name,
            ticket_prefix: s.prefix,
            base_avg_time_minutes: s.minutes,
          });
          done.services[s.name] = created.id;
        }
        for (let n = done.desks[s.name] || 0; n < windowsFor(s.name); n += 1) {
          await api.post('/counters', { branch_id: done.branchId, service_id: done.services[s.name], label: deskLabel(s.name, n) });
          done.desks[s.name] = n + 1;
        }
      }

      await api.put('/targets', {
        business_id: businessId,
        target_wait_minutes: targets.wait,
        target_completion_rate: targets.completion,
        target_no_show_rate: targets.noShow,
      });
    },
    onSuccess: () => {
      try { localStorage.removeItem(DRAFT_KEY(businessId)); sessionStorage.removeItem(SETUP_LATER_KEY); } catch { /* nothing kept to clear */ }
      onDone?.();
    },
    onError: (e: Error) => setError([
      e.message || 'Something went wrong.',
      made.current.branchId ? 'What was saved so far is kept. Press Create And Finish to carry on from there.' : 'Nothing was saved.',
    ].join(' ')),
  });

  const goTo = (i: number) => {
    setError('');
    setStep(STEPS[i].key);
    setReached((r) => Math.max(r, i));
  };
  const finishLater = () => {
    try { sessionStorage.setItem(SETUP_LATER_KEY, '1'); } catch { /* the Overview still offers to finish */ }
    window.location.hash = '#/executive';
  };
  const place = terms.location.one;

  return (
    <div className="qx sw-root">
      <div className="sw-shell">
        <aside className="sw-rail">
          <div className="sw-brand"><img src="/lyne-symbol-white.svg" alt="" aria-hidden="true" /><b className="lyne-mark">Lyne</b></div>
          <h1>Let's get {admin?.staffRecord.business_name || 'your organisation'} ready</h1>
          <p>Your account is ready, but nothing is set up yet, which is why every screen is empty. Five short steps set up enough to open a line tomorrow morning.</p>
          <ol className="sw-steps">
            {STEPS.map((s, i) => {
              const state = i === idx ? 'on' : i < reached || i < idx ? 'done' : 'todo';
              return (
                <li key={s.key} className={state}>
                  <button type="button" disabled={i > reached || create.isPending} onClick={() => goTo(i)} aria-current={i === idx ? 'step' : undefined}>
                    <span className="sw-num">{state === 'done' ? <Check size={14} /> : i + 1}</span>
                    <span><b>{s.title}</b><small>{s.sub}</small></span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="sw-tip"><b>{STEPS[idx].title}</b><p>{STEPS[idx].say}</p></div>
        </aside>

        <main className="sw-main">
          <div className="sw-top">
            <span className="sw-stepchip">Step {idx + 1} of {STEPS.length}</span>
            <span className="sw-left">· about {MIN_LEFT[idx]} min left</span>
            <span className="sw-grow" />
            <button type="button" className="sw-link" onClick={finishLater} disabled={create.isPending}><LogOut size={14} />Save & Finish Later</button>
          </div>
          <header className="sw-head">
            <h2>{STEPS[idx].title}</h2>
          </header>

              <div className="sw-body">
                {step === 'branch' ? (
                  <Card title="Where People Will Queue" cap={`You can add more ${lower(terms.location.many)} later; this is the first one.`}>
                    <div className="sw-form">
                      <label className="sw-field wide">
                        <span>{place} Name</span>
                        <input value={branch.name} placeholder="e.g. Kingston — Half Way Tree"
                          onChange={(e) => setBranch({ ...branch, name: e.target.value })} />
                        <small>How {lower(terms.visitor.many)} see it when choosing where to go.</small>
                      </label>
                      <label className="sw-field">
                        <span>Parish</span>
                        <select value={branch.parish} onChange={(e) => setBranch({ ...branch, parish: e.target.value })}>
                          {PARISHES.map((p) => <option key={p}>{p}</option>)}
                        </select>
                      </label>
                      <label className="sw-field">
                        <span>Phone</span>
                        <input value={branch.phone} placeholder="(876) 000-0000"
                          onChange={(e) => setBranch({ ...branch, phone: e.target.value })} />
                      </label>
                      <label className="sw-field wide">
                        <span>Address</span>
                        <input value={branch.address} placeholder="2 Constant Spring Road, Kingston 10"
                          onChange={(e) => setBranch({ ...branch, address: e.target.value })} />
                      </label>
                      <label className="sw-field">
                        <span>Opens</span>
                        <input type="time" value={branch.opening_time}
                          onChange={(e) => setBranch({ ...branch, opening_time: e.target.value })} />
                      </label>
                      <label className="sw-field">
                        <span>Closes</span>
                        <input type="time" value={branch.closing_time}
                          onChange={(e) => setBranch({ ...branch, closing_time: e.target.value })} />
                        <small>Remote joining opens five minutes before the doors.</small>
                      </label>
                    </div>
                  </Card>
                ) : null}

                {step === 'services' ? (
                  <Card title="What People Come In For"
                    cap={`Each one becomes its own line. Tick what this ${lower(place)} handles; add anything missing.`}>
                    <div className="sw-picks">
                      {offered.map((s) => {
                        const on = picked.includes(s.name);
                        return (
                          <button key={s.name} type="button" className="sw-pick" aria-pressed={on}
                            onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.name) : [...p, s.name]))}>
                            <span className="qx-av" style={avatarStyle(s.name)}>{s.prefix}</span>
                            <span className="t"><b>{s.name}</b><small>About {s.minutes} min a visit</small></span>
                            {on ? <Check size={16} /> : null}
                          </button>
                        );
                      })}
                      {services.filter((s) => !offered.includes(s)).map((s) => (
                        <button key={s.name} type="button" className="sw-pick" aria-pressed
                          onClick={() => setPicked((p) => p.filter((x) => x !== s.name))}>
                          <span className="qx-av" style={avatarStyle(s.name)}>{s.prefix}</span>
                          <span className="t"><b>{s.name}</b><small>Added by you</small></span>
                          <Check size={16} />
                        </button>
                      ))}
                    </div>
                    <div className="sw-add">
                      <input value={custom} placeholder={deskIsLine(terms) ? 'Add another, like Court No. 4…' : `Add another ${lower(terms.service.one)}…`}
                        onChange={(e) => setCustom(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && custom.trim()) {
                            setPicked((p) => [...new Set([...p, custom.trim()])]); setCustom('');
                          }
                        }} />
                      <button type="button" className="sw-btn ghost" disabled={!custom.trim()}
                        onClick={() => { setPicked((p) => [...new Set([...p, custom.trim()])]); setCustom(''); }}>
                        Add
                      </button>
                    </div>
                  </Card>
                ) : null}

                {step === 'counters' ? (
                  <Card title={`How Many ${desk.many} Serve Each Line`}
                    cap={`This is the physical desk count, not who is rostered on. ${terms.staff.many} get assigned day to day.`}>
                    <div className="sw-counters">
                      {services.map((s) => (
                        <div className="sw-counter" key={s.name}>
                          <span className="qx-av" style={avatarStyle(s.name)}>{s.prefix}</span>
                          <div className="t"><b>{s.name}</b><small>{windowsFor(s.name)} {lower(windowsFor(s.name) === 1 ? desk.one : desk.many)}</small></div>
                          <div className="n">
                            <button type="button" aria-label={`Fewer ${lower(desk.many)} for ${s.name}`}
                              onClick={() => setWindows((w) => ({ ...w, [s.name]: Math.max(1, windowsFor(s.name) - 1) }))}>−</button>
                            <b>{windowsFor(s.name)}</b>
                            <button type="button" aria-label={`More ${lower(desk.many)} for ${s.name}`}
                              onClick={() => setWindows((w) => ({ ...w, [s.name]: Math.min(20, windowsFor(s.name) + 1) }))}>+</button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <Note icon={Users} title={`${totalWindows} ${totalWindows === 1 ? desk.one : desk.many} In Total`}
                      body={`A ${lower(desk.one)} can sit empty on a quiet line without costing anything: the boards only flag one when people are actually waiting for it.`} />
                  </Card>
                ) : null}

                {step === 'targets' ? (
                  <Card title="What Everyone Works To"
                    cap="These drive every score and report in the system. Sensible starting points are filled in.">
                    <div className="sw-targets">
                      {[
                        { k: 'wait' as const, label: 'Average Wait', unit: 'min', help: 'From joining the line to being called.' },
                        { k: 'completion' as const, label: 'Completed Visits', unit: '%', help: 'Share of people who join and are served.' },
                        { k: 'noShow' as const, label: 'No-Show Rate', unit: '%', help: 'People who take a ticket and never answer.' },
                      ].map((t) => (
                        <div className="sw-target" key={t.k}>
                          <div className="t"><b>{t.label}</b><small>{t.help}</small></div>
                          <div className="n">
                            <button type="button" aria-label={`Lower ${t.label}`}
                              onClick={() => setTargets((v) => ({ ...v, [t.k]: Math.max(1, v[t.k] - 1) }))}>−</button>
                            <b>{targets[t.k]}<u>{t.unit}</u></b>
                            <button type="button" aria-label={`Raise ${t.label}`}
                              onClick={() => setTargets((v) => ({ ...v, [t.k]: v[t.k] + 1 }))}>+</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Card>
                ) : null}

                {step === 'review' ? (
                  <Card title="Ready To Create" cap={made.current.branchId ? 'Part of this is saved already. Press Create And Finish for the rest.' : 'Nothing has been saved yet. Check it over, then create.'}>
                    <div className="sw-review">
                      <div><span>{place}</span><b>{branch.name || '—'}</b><small>{branch.parish} · {branch.opening_time}–{branch.closing_time}</small></div>
                      <div><span>{linesHeading(terms)}</span><b>{services.length}</b><small>{services.map((s) => s.name).join(', ') || '—'}</small></div>
                      <div><span>{desk.many}</span><b>{totalWindows}</b><small>Across every line</small></div>
                      <div><span>Targets</span><b>{targets.wait} min</b><small>{targets.completion}% completed · {targets.noShow}% no-show</small></div>
                    </div>
                    {error ? (
                      <div style={{ marginTop: 14 }}>
                        <Note icon={AlertTriangle} tone="bad" title="That Did Not Go Through" body={error} />
                      </div>
                    ) : null}
                  </Card>
                ) : null}
              </div>

              <footer className="sw-foot">
                <button type="button" className="sw-btn ghost" onClick={() => goTo(Math.max(0, idx - 1))} disabled={create.isPending || idx === 0}>
                  <ChevronLeft size={17} />Back
                </button>
                <span className="sw-grow" />
                {STEPS[idx].optional ? <button type="button" className="sw-link" onClick={() => goTo(idx + 1)}>Skip This Step</button> : null}
                {step === 'review' ? (
                  <button type="button" className="sw-btn primary" disabled={create.isPending}
                    onClick={() => { setError(''); create.mutate(); }}>
                    {create.isPending ? 'Creating…' : 'Create And Finish'}<Check size={18} />
                  </button>
                ) : (
                  <button type="button" className="sw-btn primary" disabled={!canNext} onClick={() => goTo(idx + 1)}>
                    Continue<ChevronRight size={18} />
                  </button>
                )}
              </footer>
        </main>
      </div>
    </div>
  );
}
