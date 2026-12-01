import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { authApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { AuthLayout, errorText, Field, Notice, SubmitButton } from './AuthLayout';

const linkClass = 'text-emerald-400 hover:text-emerald-300 font-semibold';

/** Only same-site paths are allowed as a post-login destination (no open redirect). */
const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') ? next : '/');

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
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
        <Field id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <SubmitButton busy={busy}>Log in</SubmitButton>
        <div className="flex justify-between text-xs text-slate-400">
          <Link to="/forgot-password" className={linkClass}>Forgot password?</Link>
          <span>
            New here? <Link to="/signup" className={linkClass}>Create an account</Link>
          </span>
        </div>
      </form>
    </AuthLayout>
  );
};

export const SignupPage: React.FC = () => {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signup(email, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Create your account" subtitle="Free. We'll email you a link to confirm your address.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <Field id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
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

/** Opened from the emailed link: /verify-email?token=… */
export const VerifyEmailPage: React.FC = () => {
  const { user, setUser } = useAuth();
  const [params] = useSearchParams();
  const [state, setState] = useState<'working' | 'done' | 'failed'>('working');
  const [error, setError] = useState('');
  const started = useRef(false); // React StrictMode runs effects twice in dev; a token works once.

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = params.get('token') ?? '';
    authApi
      .verifyEmail(token)
      .then((u) => {
        setState('done');
        if (user && user.id === u.id) setUser(u);
      })
      .catch((err) => {
        setError(errorText(err));
        setState('failed');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AuthLayout title="Confirm your email">
      {state === 'working' && <p className="text-sm text-slate-300">Checking your link…</p>}
      {state === 'done' && (
        <div className="space-y-4">
          <Notice kind="success">Your email is confirmed. The AI assistant is now available.</Notice>
          <Link to="/" className={linkClass}>Go to your dashboard →</Link>
        </div>
      )}
      {state === 'failed' && (
        <div className="space-y-4">
          <Notice kind="error">{error}</Notice>
          <p className="text-xs text-slate-400">
            {user ? 'You can ask for a new link from the banner on your dashboard.' : 'Log in to ask for a new link.'}
          </p>
          <Link to={user ? '/' : '/login'} className={linkClass}>{user ? 'Go to your dashboard →' : 'Log in →'}</Link>
        </div>
      )}
    </AuthLayout>
  );
};

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSent((await authApi.forgotPassword(email)).message);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Reset your password" subtitle="We'll email you a link that works for 1 hour.">
      {sent ? (
        <div className="space-y-4">
          <Notice kind="success">{sent}</Notice>
          <Link to="/login" className={linkClass}>Back to log in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <Notice kind="error">{error}</Notice>}
          <Field id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <SubmitButton busy={busy}>Send reset link</SubmitButton>
          <Link to="/login" className={`${linkClass} text-xs`}>Back to log in</Link>
        </form>
      )}
    </AuthLayout>
  );
};

/** Opened from the emailed link: /reset-password?token=… */
export const ResetPasswordPage: React.FC = () => {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    setError(null);
    try {
      setUser(await authApi.resetPassword(params.get('token') ?? '', password));
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Choose a new password" subtitle="This also signs you out on every other device.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <Field id="password" label="New password" type="password" autoComplete="new-password" required minLength={10} hint="At least 10 characters." value={password} onChange={(e) => setPassword(e.target.value)} />
        <Field id="confirm" label="Repeat the new password" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <SubmitButton busy={busy}>Set new password</SubmitButton>
        <Link to="/forgot-password" className={`${linkClass} text-xs`}>Need a new link?</Link>
      </form>
    </AuthLayout>
  );
};
