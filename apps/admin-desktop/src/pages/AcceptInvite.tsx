/**
 * AcceptInvite — where an approved invite link lands. It says which organisation
 * and job the account is for, the person chooses a password, and they are signed
 * in. Nobody else ever sees that password.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import api from '../lib/apiClient';
import AuthFrame, { PasswordField, SubmitButton } from '../components/AuthFrame';
import { useAdminAuth } from '../hooks/useAdminAuth';

type About = { full_name: string; email: string; business: string; branch: string | null; role_title: string; expires_at: string };

export default function AcceptInvite() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const { login } = useAdminAuth();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invite = useQuery({
    queryKey: ['invite', code], retry: false, staleTime: Infinity,
    queryFn: () => api.post<About>('/staff-invite/look', { invite_code: code }, false),
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== again) { setError('The two passwords are not the same.'); return; }
    setBusy(true);
    setError('');
    try {
      await api.post('/staff-invite/redeem', { invite_code: code, password }, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set up your account. Try again.');
      setBusy(false);
      return;
    }
    // The account exists now. If signing in fails, the sign-in page is the way on.
    await login(invite.data!.email, password).catch(() => null);
    navigate('/', { replace: true });
  };

  const about = invite.data;
  return (
    <AuthFrame eyebrow="Your Lyne Account" title={about ? 'Choose Your Password' : invite.error ? 'This Link Does Not Work' : 'Opening Your Invite'} label="Set up your account" error={error}>
      {about ? (
        <>
          <p className="qa-login-say">
            <b>{about.full_name}</b><br />{about.role_title}<br />{[about.business, about.branch].filter(Boolean).join(', ')}
          </p>
          <form onSubmit={submit} className="qa-login-form">
            <label>
              <span>Email You Will Sign In With</span>
              <div className="qa-login-input"><input type="email" value={about.email} readOnly autoComplete="username" /></div>
            </label>
            <PasswordField label="Password" value={password} onChange={setPassword} placeholder="At least 8 characters" autoComplete="new-password" />
            <PasswordField label="Password Again" value={again} onChange={setAgain} placeholder="Type it once more" autoComplete="new-password" />
            <SubmitButton busy={busy} busyLabel="Setting up" disabled={password.length < 8 || !again}>Set up my account</SubmitButton>
          </form>
          <p className="qa-login-help">Nobody at {about.business} or Lyne can see your password.</p>
        </>
      ) : invite.error ? (
        <>
          <p className="qa-login-say">{(invite.error as Error).message}</p>
          <p className="qa-login-help">Already set up your account? <Link to="/login">Sign in</Link></p>
        </>
      ) : <p className="qa-login-say"><Loader2 size={16} className="qa-spin" /></p>}
    </AuthFrame>
  );
}
