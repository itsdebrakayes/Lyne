/** The two halves every signed-out screen shares: the Lyne panel, and the card. */
import { useState, type ReactNode } from 'react';
import { AlertCircle, BarChart3, Eye, EyeOff, Loader2, ShieldCheck, Timer, Users } from 'lucide-react';
import '../styles/admin-kit.css';

export default function AuthFrame({ eyebrow, title, label, error, children }: {
  eyebrow: string; title: string; label: string; error?: string | null; children: ReactNode;
}) {
  return (
    <div className="qa-app qa-login" data-theme="light">
      <section className="qa-login-hero">
        <div className="qa-login-brand">
          {/* The brand symbol. The login hero is the dark navy panel, so
              this is the white-reversed mark; the rail uses the gradient one. */}
          <img src="/lyne-symbol-white.svg" alt="" aria-hidden="true" className="qx-mark" />
          <span><b className="lyne-mark">Lyne</b><small>Admin Operations</small></span>
        </div>
        <div className="qa-login-copy">
          <div className="eyebrow">Dashboard Console</div>
          <h1>Run queues, staff, and branch performance from one place.</h1>
          <p>Sign in to access the workspace for your assigned role.</p>
          {/* These were "Wait times / Accurate" and "Insights / Fresh" — claims
              nobody can check, on a screen the same staff open every morning.
              What they need is which workspace they are about to land in. */}
          <div className="qa-login-metrics" aria-hidden="true">
            <div className="qa-login-metric"><Users size={18} /><span>Front desk</span><b>Run the line</b></div>
            <div className="qa-login-metric"><Timer size={18} /><span>Branch manager</span><b>Staff the floor</b></div>
            <div className="qa-login-metric"><BarChart3 size={18} /><span>Executive</span><b>See every branch</b></div>
          </div>
        </div>
      </section>

      <section className="qa-login-panel" aria-label={label}>
        <div className="qa-login-card">
          <div className="qa-login-cardhead">
            <span className="shield"><ShieldCheck size={22} /></span>
            <span><small>{eyebrow}</small><h2>{title}</h2></span>
          </div>
          {error ? <div className="qa-login-error" role="alert"><AlertCircle size={16} /><span>{error}</span></div> : null}
          {children}
        </div>
      </section>
    </div>
  );
}

export function PasswordField({ label, value, onChange, placeholder, autoComplete }: {
  label: string; value: string; onChange: (v: string) => void; placeholder: string; autoComplete: 'current-password' | 'new-password';
}) {
  const [shown, setShown] = useState(false);
  return (
    <label>
      <span>{label}</span>
      <div className="qa-login-input">
        <input type={shown ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete={autoComplete} />
        <button type="button" className="eye" onClick={() => setShown((v) => !v)} aria-label={shown ? 'Hide password' : 'Show password'}>
          {shown ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
    </label>
  );
}

export function SubmitButton({ busy, busyLabel, children, disabled }: { busy: boolean; busyLabel: string; children: ReactNode; disabled?: boolean }) {
  return (
    <button className="qa-login-submit" type="submit" disabled={busy || disabled}>
      {busy ? <Loader2 size={16} className="qa-spin" /> : null}
      {busy ? busyLabel : children}
    </button>
  );
}
