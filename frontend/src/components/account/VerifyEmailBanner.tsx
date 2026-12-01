import React, { useState } from 'react';
import { MailWarning } from 'lucide-react';
import { authApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';

/** Shown until the email is verified: the AI assistant needs it. */
export const VerifyEmailBanner: React.FC = () => {
  const { user, refresh } = useAuth();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!user || user.emailVerified) return null;

  const resend = async () => {
    setBusy(true);
    try {
      const res = await authApi.resendVerification();
      if (res.alreadyVerified) await refresh();
      else setNote(`We sent a new link to ${user.email}.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Could not send the email.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-amber-950/60 border border-amber-800/70 text-amber-100 p-3.5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs" role="status">
      <div className="flex items-start gap-2">
        <MailWarning className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <span>
          Confirm your email to use the AI assistant: open the link we sent to <strong>{user.email}</strong>.
          {note && <span className="block text-amber-300 mt-0.5">{note}</span>}
        </span>
      </div>
      <div className="flex gap-2 shrink-0">
        <button onClick={() => void refresh()} className="rounded-md px-2.5 py-1 font-semibold text-amber-200 hover:bg-amber-900/60">
          I've confirmed it
        </button>
        <button onClick={() => void resend()} disabled={busy} className="rounded-md bg-amber-800 hover:bg-amber-700 px-2.5 py-1 font-semibold text-white disabled:opacity-60">
          Resend link
        </button>
      </div>
    </div>
  );
};
