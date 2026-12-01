import React from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';

/** Centered card used by every account page (login, sign-up, reset…). */
export const AuthLayout: React.FC<{ title: string; subtitle?: string; children: React.ReactNode }> = ({
  title,
  subtitle,
  children,
}) => (
  <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center px-4 py-10 font-sans">
    <Link to="/" className="flex items-center gap-2.5 mb-6">
      <div className="w-9 h-9 rounded-xl bg-emerald-950/80 border border-emerald-800/60 flex items-center justify-center">
        <Activity className="w-5 h-5 text-emerald-400" />
      </div>
      <span className="text-lg font-bold tracking-tight text-white">
        Portfolio<span className="text-emerald-400">IQ</span>
      </span>
    </Link>
    <main className="w-full max-w-sm bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-lg">
      <h1 className="text-lg font-bold text-white">{title}</h1>
      {subtitle && <p className="text-xs text-slate-400 mt-1">{subtitle}</p>}
      <div className="mt-5">{children}</div>
    </main>
    <footer className="mt-6 text-[11px] text-slate-500 flex gap-3">
      <Link to="/privacy" className="hover:text-slate-300">Privacy</Link>
      <span>·</span>
      <Link to="/terms" className="hover:text-slate-300">Terms</Link>
      <span>·</span>
      <span>Information only, not investment advice</span>
    </footer>
  </div>
);

export const Field: React.FC<
  React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }
> = ({ label, hint, id, ...input }) => (
  <label htmlFor={id} className="block">
    <span className="text-xs font-semibold text-slate-300">{label}</span>
    <input
      id={id}
      {...input}
      className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
    />
    {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
  </label>
);

export const SubmitButton: React.FC<{ busy: boolean; children: React.ReactNode }> = ({ busy, children }) => (
  <button
    type="submit"
    disabled={busy}
    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
  >
    {busy && <Loader2 className="w-4 h-4 animate-spin" />}
    {children}
  </button>
);

export const Notice: React.FC<{ kind: 'error' | 'success'; children: React.ReactNode }> = ({ kind, children }) => (
  <div
    role={kind === 'error' ? 'alert' : 'status'}
    className={
      kind === 'error'
        ? 'flex gap-2 rounded-lg border border-rose-800/70 bg-rose-950/60 p-3 text-xs text-rose-200'
        : 'flex gap-2 rounded-lg border border-emerald-800/70 bg-emerald-950/50 p-3 text-xs text-emerald-200'
    }
  >
    {kind === 'error' ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
    <span>{children}</span>
  </div>
);

/** The message to show for a failed request. */
export const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';
