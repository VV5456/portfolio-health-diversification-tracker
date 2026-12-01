import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, KeyRound, LogOut, MonitorX, Trash2, Loader2, UserRound } from 'lucide-react';
import { authApi } from '../../api/client';
import { RecoveryCodePanel } from './RecoveryCodePanel';
import { useAuth } from '../../auth/AuthContext';

/** Header menu: who is logged in, log out (here / everywhere), new recovery code, delete account. */
export const AccountMenu: React.FC = () => {
  const { user, logout, logoutEverywhere } = useAuth();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [newCode, setNewCode] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  if (!user) return null;
  const item = 'w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-slate-800 rounded-md';

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
      >
        <UserRound className="w-3.5 h-3.5" />
        <span className="max-w-[10rem] truncate">{user.username}</span>
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-2 w-60 rounded-lg border border-slate-700 bg-slate-900 p-1 shadow-xl z-40">
          <div className="px-3 py-2 text-[11px] text-slate-400 border-b border-slate-800 mb-1">
            Signed in as <span className="text-slate-200">{user.username}</span>
          </div>
          <button role="menuitem" className={`${item} text-slate-200`} onClick={() => void logout()}>
            <LogOut className="w-3.5 h-3.5" /> Log out
          </button>
          <button role="menuitem" className={`${item} text-slate-200`} onClick={() => void logoutEverywhere()}>
            <MonitorX className="w-3.5 h-3.5" /> Log out on all devices
          </button>
          <button
            role="menuitem"
            className={`${item} text-slate-200`}
            onClick={() => {
              setOpen(false);
              setNewCode(true);
            }}
          >
            <KeyRound className="w-3.5 h-3.5" /> New recovery code…
          </button>
          <button
            role="menuitem"
            className={`${item} text-rose-300`}
            onClick={() => {
              setOpen(false);
              setDeleting(true);
            }}
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete account…
          </button>
        </div>
      )}
      {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} />}
      {newCode && <NewRecoveryCodeDialog username={user.username} onClose={() => setNewCode(false)} />}
    </div>
  );
};

const DeleteAccountDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { deleteAccount } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(password); // on success the app returns to the login page
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the account.');
      setBusy(false);
    }
  };

  // Portal to <body>: the header uses backdrop-blur, and an element with a backdrop-filter becomes
  // the containing block for position:fixed descendants, which would trap this overlay inside it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-rose-900/70 bg-slate-900 p-5 space-y-4 shadow-2xl">
        <h2 id="delete-account-title" className="text-base font-bold text-white">Delete your account?</h2>
        <p className="text-xs text-slate-300">
          This permanently deletes your account, holdings, targets, weekly snapshots and AI usage. It can't be undone.
        </p>
        {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
        <label className="block">
          <span className="text-xs font-semibold text-slate-300">Enter your password to confirm</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-rose-500 focus:outline-none"
          />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Delete permanently
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
};

/** Replaces a lost recovery code (the old one stops working). Password required. */
const NewRecoveryCodeDialog: React.FC<{ username: string; onClose: () => void }> = ({ username, onClose }) => {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCode(await authApi.newRecoveryCode(password));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create a new code.');
    } finally {
      setBusy(false);
    }
  };

  // Portal to <body> for the same backdrop-filter reason as the delete dialog.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="new-code-title">
      <div className="w-full max-w-sm rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl">
        <h2 id="new-code-title" className="text-base font-bold text-white">New recovery code</h2>
        {code ? (
          <RecoveryCodePanel code={code} username={username} onDone={onClose} doneLabel="Done" />
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-xs text-slate-300">Your current recovery code will stop working. Enter your password to continue.</p>
            {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
            <input
              type="password"
              aria-label="Password"
              autoComplete="current-password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Create new code
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
};
