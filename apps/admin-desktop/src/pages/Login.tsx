import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAdminAuth } from '../hooks/useAdminAuth';
import type { MfaGate } from '../hooks/useAdminAuth';
import MfaStep from '../components/MfaStep';
import AuthFrame, { PasswordField, SubmitButton } from '../components/AuthFrame';
import ForgottenPassword from '../components/ForgottenPassword';
import { MICROSOFT_ENABLED, signInWithMicrosoft } from '../lib/microsoftSignIn';

/* Microsoft's four-square logo, as its sign-in button guidelines ask. */
function MicrosoftLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" /><rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" /><rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

export default function LoginPage() {
  const navigate = useNavigate();
  /* authError carries a refusal from a saved session (a kiosk or customer
     login found at launch), which never went through this form. */
  const { login, logout, checkAuth, mfaGate: realGate, error: authError } = useAdminAuth();
  /* Development only: #/login?preview-2fa=verify|enroll shows the code step
     without a real account, for checking its layout. Gone from a build. */
  const [params] = useSearchParams();
  const preview = import.meta.env.DEV ? params.get('preview-2fa') : null;
  const mfaGate: MfaGate | null = realGate ?? (preview === 'verify' || preview === 'enroll' ? { mode: preview, name: 'Preview' } : null);
  const [msBusy, setMsBusy] = useState(false);

  const microsoft = async () => {
    setMsBusy(true);
    setError('');
    try {
      const outcome = await signInWithMicrosoft();
      if (outcome === 'done') { await checkAuth(); navigate('/'); }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microsoft sign-in failed.');
    } finally {
      setMsBusy(false);
    }
  };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!email || !password) {
      setError('Please complete all fields.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { error: authError } = await login(email, password);
      if (authError) throw authError;
      // With two-factor still to do, stay here: the code prompt replaces the form.
      navigate('/');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid credentials.');
    } finally {
      setLoading(false);
    }
  };

  const title = mfaGate ? (mfaGate.mode === 'enroll' ? 'Set Up Two-Factor' : 'Enter Your Code') : forgot ? 'Set A New Password' : 'Sign In';

  return (
    <AuthFrame eyebrow="Secure Admin Access" title={title} label="Admin sign in" error={mfaGate ? null : error || (forgot ? null : authError)}>
      {mfaGate ? (
        <MfaStep
          key={mfaGate.mode}
          mode={mfaGate.mode}
          onDone={() => { checkAuth().then(() => navigate('/')); }}
          onCancel={() => { logout(); }}
        />
      ) : forgot ? (
        <ForgottenPassword email={email} setEmail={setEmail} onError={setError}
          onDone={() => { setForgot(false); setPassword(''); setSaved(true); }}
          onBack={() => { setForgot(false); setError(''); }} />
      ) : (<>
        {saved ? <p className="qa-login-say" role="status">Your new password is saved. Sign in with it.</p> : null}
        <form onSubmit={handleSubmit} className="qa-login-form">
          <label>
            <span>Email</span>
            <div className="qa-login-input">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@yourorganisation.com" autoComplete="email" />
            </div>
          </label>
          <PasswordField label="Password" value={password} onChange={setPassword} placeholder="Enter password" autoComplete="current-password" />
          <SubmitButton busy={loading} busyLabel="Signing in">Open dashboard</SubmitButton>
        </form>

        {MICROSOFT_ENABLED ? (
          <>
            <div className="qa-login-or" aria-hidden="true"><span>or</span></div>
            <button type="button" className="qa-login-ms" onClick={microsoft} disabled={msBusy || loading}>
              {msBusy ? <Loader2 size={16} className="qa-spin" /> : <MicrosoftLogo />}
              <span>{msBusy ? 'Waiting for Microsoft' : 'Sign in with Microsoft'}</span>
            </button>
          </>
        ) : null}

        <p className="qa-login-help">
          <button type="button" onClick={() => { setForgot(true); setError(''); setSaved(false); }}>Forgotten your password?</button><br />
          New here? Whoever runs your office asks for your account, and a link to set it up comes to you.
        </p>
      </>)}
    </AuthFrame>
  );
}
