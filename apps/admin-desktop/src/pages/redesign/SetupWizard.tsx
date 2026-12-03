/**
 * Setting up a court (dev-only mock), laid out exactly like the reference
 * wizard: a dark panel on the left with the five steps and the mascot talking,
 * the step on the right with "Step N of 5 · about N min left", "Save & finish
 * later", and Back / Skip this step / Continue.
 */
import { useState } from 'react';
import { Check, Gavel, LogOut, MapPin, Monitor, Plug, Scale, Upload, Users, Wand2 } from 'lucide-react';
import { LyneMascot } from './LyneMascot';
import { ROOMS } from './mockCourt';

const STEPS = [
  { title: 'Your Court', sub: 'Name, kind of court and address', say: 'Hi, I\'m Lyne. I\'ll set this up with you. About 6 minutes. Skip anything; I\'ll remind you on the Overview.' },
  { title: 'Courtrooms And Hours', sub: 'Rooms, who presides and when they sit', say: 'I found 6 courtrooms on your last List of Sittings. Check the hours; I\'ll use them to tell people when to arrive.' },
  { title: 'Your People', sub: 'Clerks, supervisors and who sees what', say: 'Each person gets the screens for their job, nothing more. A clerk only ever sees their own courtroom.' },
  { title: 'Lists And Check-In', sub: 'Connect the court system or upload a list', say: 'If the court system can send me the week\'s lists, nobody has to type them. A spreadsheet works too.' },
  { title: 'Kiosks And Screens', sub: 'Where court users check in and are called', say: 'Last step. Once a kiosk is paired, court users can check in themselves tomorrow morning.' },
];
const MIN_LEFT = [6, 5, 4, 2, 1];

export function SetupWizard({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [done, setDone] = useState<Set<number>>(new Set());
  const [kind, setKind] = useState('parish');
  const [checked, setChecked] = useState(false);
  const next = () => { setDone((d) => new Set(d).add(step)); if (step < 4) setStep(step + 1); else onClose(); };

  return (
    <div className="rd-wiz">
      <aside className="rd-wizleft">
        <div className="rd-wizbrand"><img src="/lyne-symbol-white.svg" alt="" /><b>Lyne</b></div>
        <h1>Let's get Justice Row Courthouse ready</h1>
        <p>Five short steps. Each one is checked as you go, and you can skip and come back.</p>
        <ol className="rd-wizsteps">
          {STEPS.map((s, i) => (
            <li key={s.title} className={`${i === step ? 'on' : ''}${done.has(i) ? ' done' : ''}`}>
              <button type="button" onClick={() => setStep(i)}>
                <span className="rd-wiznum">{done.has(i) ? <Check /> : i + 1}</span>
                <span><b>{s.title}</b><small>{s.sub}</small></span>
              </button>
            </li>
          ))}
        </ol>
        <div className="rd-wizguide">
          <LyneMascot size={140} wave />
          <div className="rd-bubble"><b>{step === 0 ? 'Hi, I\'m Lyne' : `Step ${step + 1}`}</b><p>{STEPS[step].say.replace('Hi, I\'m Lyne. ', '')}</p></div>
        </div>
      </aside>

      <main className="rd-wizright">
        <div className="rd-wizbody">
          <div className="rd-wiztop">
            <span className="rd-stepchip">Step {step + 1} of 5</span><span className="rd-dim">· about {MIN_LEFT[step]} min left</span>
            <span className="rd-grow" />
            <button type="button" className="rd-linkbtn" onClick={onClose}><LogOut />Save & Finish Later</button>
          </div>

          {step === 0 ? (
            <>
              <h2>What kind of court is this?</h2>
              <p className="rd-dim">We'll use it to name the screens the way your court does.</p>
              <div className="rd-options">
                {[['parish', 'Parish Court', 'Criminal, civil and traffic lists', Gavel], ['supreme', 'Supreme Court', 'Divisions and their registries', Scale], ['traffic', 'Traffic Court', 'Tickets and public days', MapPin]].map(([k, t, s, I]) => {
                  const Icon = I as typeof Gavel;
                  return (
                    <button key={k as string} type="button" className={`rd-option${kind === k ? ' on' : ''}`} onClick={() => setKind(k as string)}>
                      <Icon /><b>{t as string}</b><small>{s as string}</small>
                    </button>
                  );
                })}
              </div>
              <label className="rd-wizfield"><span>Court Name</span><input defaultValue="Justice Row Courthouse" /><small>What court users see on the kiosk and on their phone.</small></label>
              <label className="rd-wizfield"><span>Address</span>
                <span className="rd-inline"><input defaultValue="14 Justice Row, Kingston" /><button type="button" className="qx-btn ghost" onClick={() => setChecked(true)}><MapPin />{checked ? 'Found' : 'Check'}</button></span>
                <small>{checked ? 'Found on the map. Court users get directions from here.' : 'We\'ll check it can be found on a map before you continue.'}</small>
              </label>
            </>
          ) : step === 1 ? (
            <>
              <h2>Which courtrooms sit here?</h2>
              <p className="rd-dim">From the last List of Sittings. Untick any that don't use Lyne yet.</p>
              <div className="rd-wizlist">
                {ROOMS.map((r) => (
                  <label key={r.key} className="rd-wizrow"><input type="checkbox" defaultChecked /><b>{r.name}</b><small>{r.judge}</small><span className="rd-pill">10:00 AM – 4:00 PM</span></label>
                ))}
              </div>
            </>
          ) : step === 2 ? (
            <>
              <h2>Who works here?</h2>
              <p className="rd-dim">Invite them now or later. Each gets the screens for their job.</p>
              <div className="rd-wizlist">
                {[['Rachel Zane', 'Court Administrator'], ['Mike Ross', 'Registry Supervisor'], ...ROOMS.slice(0, 4).map((r) => [r.clerk, `Courtroom Clerk · ${r.name}`])].map(([n, role]) => (
                  <div key={n} className="rd-wizrow"><Users /><b>{n}</b><small>{role}</small><span className="rd-pill ok"><Check />Invited</span></div>
                ))}
              </div>
            </>
          ) : step === 3 ? (
            <>
              <h2>Where do the lists come from?</h2>
              <p className="rd-dim">Lyne reads the week's List of Sittings so court users can check in against it.</p>
              <div className="rd-options">
                <button type="button" className="rd-option on"><Plug /><b>The court system</b><small>Lists arrive by themselves</small></button>
                <button type="button" className="rd-option"><Upload /><b>Upload a list</b><small>A spreadsheet or the printed list</small></button>
                <button type="button" className="rd-option"><Wand2 /><b>Type them in</b><small>For a court with a few matters</small></button>
              </div>
            </>
          ) : (
            <>
              <div className="rd-wizready">
                <LyneMascot size={64} />
                <div>
                  <div className="rd-eb">Lyne Checked Everything · {done.size} Of 5 Steps Done</div>
                  <b>Ready For Tomorrow's Lists</b>
                  <p>6 courtrooms, 6 clerks and Monday's List of Sittings. Nothing goes live until you press Finish.</p>
                  <span><Check />Every courtroom has a clerk</span><span><Check />Hours match the List of Sittings</span>
                </div>
              </div>
              <h2>Pair A Kiosk</h2>
              <p className="rd-dim">Open Lyne on the kiosk and enter this code. It pairs in a few seconds.</p>
              <div className="rd-paircode">{['7', 'K', '4', 'Q', '2', 'M'].map((c, i) => <span key={i}>{c}</span>)}</div>
              <div className="rd-wizrow"><Monitor /><b>Main Lobby</b><small>Waiting for the kiosk…</small><span className="rd-pill">Not Paired Yet</span></div>
            </>
          )}

          <div className="rd-wizfoot">
            <button type="button" className="qx-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>Back</button>
            <span className="rd-grow" />
            {step < 4 ? <button type="button" className="rd-linkbtn" onClick={() => setStep(step + 1)}>Skip This Step</button> : null}
            <button type="button" className="qx-btn rd-primary" onClick={next}>{step < 4 ? 'Continue' : 'Finish'}</button>
          </div>
        </div>
      </main>
    </div>
  );
}
