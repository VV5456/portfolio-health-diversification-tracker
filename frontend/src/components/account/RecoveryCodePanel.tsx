import React, { useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';

/**
 * Shows a recovery code exactly once and makes the user confirm they saved it.
 * There is no email: this code is the only way back in after a forgotten password.
 */
export const RecoveryCodePanel: React.FC<{
  code: string;
  username: string;
  onDone: () => void;
  doneLabel?: string;
}> = ({ code, username, onDone, doneLabel = 'Continue to my dashboard' }) => {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`PortfolioIQ recovery code for ${username}: ${code}`);
      setCopied(true);
    } catch {
      setCopied(false); // clipboard blocked: the user can still select the text
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 rounded-lg border border-amber-800/70 bg-amber-950/50 p-3 text-xs text-amber-100">
        <KeyRound className="w-4 h-4 shrink-0 text-amber-400" />
        <span>
          <strong>Save this recovery code now.</strong> It's the only way to get back into <strong>{username}</strong> if you
          forget your password, and it won't be shown again. Store it in a password manager or somewhere safe.
        </span>
      </div>
      <div
        className="select-all rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-center font-mono text-base tracking-wider text-emerald-300"
        aria-label="Recovery code"
        data-testid="recovery-code"
      >
        {code}
      </div>
      <button
        type="button"
        onClick={() => void copy()}
        className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-semibold text-slate-100"
      >
        {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
        {copied ? 'Copied' : 'Copy code'}
      </button>
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="accent-emerald-500" />
        I've saved my recovery code somewhere safe
      </label>
      <button
        type="button"
        disabled={!saved}
        onClick={onDone}
        className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-semibold text-white"
      >
        {doneLabel}
      </button>
    </div>
  );
};
