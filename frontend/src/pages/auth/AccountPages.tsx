import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { authApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { User } from '../../types';
import { RecoveryCodePanel } from '../../components/account/RecoveryCodePanel';
import { AuthLayout, errorText, Field, Notice, SubmitButton } from './AuthLayout';

const linkClass = 'text-emerald-400 hover:text-emerald-300 font-semibold';
const USERNAME_HINT = '3–20 characters: letters, digits or underscores.';

/** Only same-site paths are allowed as a post-login destination (no open redirect). */
const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') ? next : '/');

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Log in" subtitle="Track your NSE portfolio's value, risk and drift.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <Field id="username" label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <SubmitButton busy={busy}>Log in</SubmitButton>
        <div className="flex justify-between text-xs text-slate-400">
          <Link to="/recover" className={linkClass}>Forgot password?</Link>
          <span>
            New here? <Link to="/signup" className={linkClass}>Create an account</Link>
          </span>
        </div>
      </form>
    </AuthLayout>
  );
};

export const SignupPage: React.FC = () => {
  const { signup, setUser } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ user: User; recoveryCode: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCreated(await signup(username, password));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <AuthLayout title="Your account is ready" subtitle="One last step before your dashboard.">
        <RecoveryCodePanel
          code={created.recoveryCode}
          username={created.user.username}
          onDone={() => {
            setUser(created.user);
            navigate('/', { replace: true });
          }}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Create your account" subtitle="Free. Just a username and password, no email needed.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <Field id="username" label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" hint={USERNAME_HINT} value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          hint="At least 10 characters. A short phrase is easy to remember and hard to guess."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p className="text-[11px] text-slate-500">
          By creating an account you agree to the <Link to="/terms" className={linkClass}>Terms</Link> and{' '}
          <Link to="/privacy" className={linkClass}>Privacy policy</Link>.
        </p>
        <SubmitButton busy={busy}>Create account</SubmitButton>
        <p className="text-xs text-slate-400 text-center">
          Already have an account? <Link to="/login" className={linkClass}>Log in</Link>
        </p>
      </form>
    </AuthLayout>
  );
};

/** Forgot password: username + the saved recovery code -> new password (and a new code). */
export const RecoverPage: React.FC = () => {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ user: User; recoveryCode: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    setError(null);
    try {
      setDone(await authApi.recover(username, code, password));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthLayout title="Password changed" subtitle="You're signed out everywhere else. Your old recovery code no longer works.">
        <RecoveryCodePanel
          code={done.recoveryCode}
          username={done.user.username}
          onDone={() => {
            setUser(done.user);
            navigate('/', { replace: true });
          }}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Forgot your password?" subtitle="Use the recovery code you saved when you created your account.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <Field id="username" label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field id="code" label="Recovery code" autoComplete="off" autoCapitalize="characters" spellCheck={false} required placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value={code} onChange={(e) => setCode(e.target.value)} />
        <Field id="password" label="New password" type="password" autoComplete="new-password" required minLength={10} hint="At least 10 characters." value={password} onChange={(e) => setPassword(e.target.value)} />
        <Field id="confirm" label="Repeat the new password" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <SubmitButton busy={busy}>Set new password</SubmitButton>
        <p className="text-[11px] text-slate-500">
          Lost the code too? Without email there's no other way to prove the account is yours, so it can't be recovered. You can
          create a new one.
        </p>
        <Link to="/login" className={`${linkClass} text-xs`}>Back to log in</Link>
      </form>
    </AuthLayout>
  );
};
