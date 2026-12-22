/**
 * ForgottenPassword — ask for a 6-digit code by email, then use it to set a new
 * password. The server answers the first step the same way for every address, so
 * this never says whether an account exists.
 */
import { useState } from 'react';
import api from '../lib/apiClient';
import { PasswordField, SubmitButton } from './AuthFrame';

export default function ForgottenPassword({ email, setEmail, onError, onDone, onBack }: {
  email: string; setEmail: (v: string) => void; onError: (message: string) => void;
  onDone: () => void; onBack: () => void;
}) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<unknown>, then: () => void) => {
    setBusy(true);
    onError('');
    try { await work(); then(); } catch (err) { onError(err instanceof Error ? err.message : 'Could not reach Lyne. Try again.'); } finally { setBusy(false); }
  };
  const send = () => run(() => api.post('/auth/password-reset/start', { email: email.trim() }, false), () => setSent(true));
  const finish = () => run(() => api.post('/auth/password-reset/finish', { email: email.trim(), code: code.trim(), password }, false), onDone);

  return (
    <>
      <form className="qa-login-form" onSubmit={(e) => { e.preventDefault(); if (sent) finish(); else send(); }}>
        {sent ? (
          <>
            <p className="qa-login-say">If {email.trim()} has a Lyne account, a 6-digit code is on its way to it. Enter it here with your new password.</p>
            <label>
              <span>Code</span>
              <div className="qa-login-input">
                <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6 digits" autoFocus />
              </div>
            </label>
            <PasswordField label="New Password" value={password} onChange={setPassword} placeholder="At least 8 characters" autoComplete="new-password" />
            <SubmitButton busy={busy} busyLabel="Saving" disabled={code.length !== 6 || password.length < 8}>Save new password</SubmitButton>
          </>
        ) : (
          <>
            <p className="qa-login-say">Enter your work email. We will send a 6-digit code to it.</p>
            <label>
              <span>Email</span>
              <div className="qa-login-input">
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@yourorganisation.com" autoComplete="email" autoFocus />
              </div>
            </label>
            <SubmitButton busy={busy} busyLabel="Sending" disabled={!email.trim()}>Email me a code</SubmitButton>
          </>
        )}
      </form>
      <p className="qa-login-help">
        {sent ? <><button type="button" onClick={send} disabled={busy}>Send another code</button> · </> : null}
        <button type="button" onClick={onBack}>Back to sign in</button>
      </p>
    </>
  );
}
