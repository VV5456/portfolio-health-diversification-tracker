import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, X, Send, Loader2, Sparkles, RotateCcw, ShieldCheck } from 'lucide-react';
import { api, ApiClientError } from '../../api/client';
import { ChatMessage, ChatResponse, ScenarioResult } from '../../types';
import { ChatText } from './ChatText';
import { ScenarioCard } from './ScenarioCard';

/** A message as shown in the UI. Error notes are local only and never sent to the server. */
interface UiMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  source?: ChatResponse['source'];
  scenario?: ScenarioResult;
  isError?: boolean;
}

const STARTERS = [
  'Why is my portfolio risk rated high?',
  'Explain my sector drift in simple words',
  'Show me ₹1 lakh split 40% TCS, 30% HDFCBANK, 30% ITC',
  'What if I add 20 SUNPHARMA to my portfolio?',
];

const MAX_SENT = 20; // server accepts at most 20 messages
const MAX_CHARS = 2000;
let nextId = 1;

/**
 * "Ask PortfolioIQ": a floating assistant for questions about the portfolio and what-ifs.
 * The conversation lives only in this component's state (cleared on refresh). It is
 * read-only: it can explain and simulate, never change saved holdings.
 */
export interface ChatWidgetProps {
  /** Unverified accounts can see the assistant but not use it (the server would answer 403). */
  locked?: boolean;
}

export const ChatWidget: React.FC<ChatWidgetProps> = ({ locked = false }) => {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  /** AI questions left today (from the last answer); unknown until the first one. */
  const [quotaLeft, setQuotaLeft] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const send = async (text: string) => {
    if (locked) return; // the panel explains why; the server would refuse anyway
    const content = text.trim().slice(0, MAX_CHARS);
    if (!content || sending) return;

    const userMsg: UiMessage = { id: nextId++, role: 'user', content };
    const next = [...messages, userMsg];
    setMessages(next);
    setInput('');
    setSending(true);

    // History for the server: real turns only (no local error notes), newest MAX_SENT.
    const history: ChatMessage[] = next
      .filter((m) => !m.isError)
      .map(({ role, content: c }) => ({ role, content: c }))
      .slice(-MAX_SENT);

    try {
      const res = await api.chat(history);
      if (res.quota) setQuotaLeft(res.quota.remaining);
      setMessages((prev) => [
        ...prev,
        { id: nextId++, role: 'assistant', content: res.reply, source: res.source, scenario: res.scenario },
      ]);
    } catch (err) {
      // These carry a message written for the user (wait / daily limit reached / verify your email).
      const explained = ['RATE_LIMITED', 'DAILY_LIMIT_REACHED', 'EMAIL_NOT_VERIFIED'];
      const message =
        err instanceof ApiClientError && explained.includes(err.code)
          ? err.message
          : 'Sorry, I could not reach the assistant. Please try again.';
      if (err instanceof ApiClientError && err.code === 'DAILY_LIMIT_REACHED') setQuotaLeft(0);
      setMessages((prev) => [...prev, { id: nextId++, role: 'assistant', content: message, isError: true }]);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  return (
    <>
      {/* Launcher */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-xl shadow-indigo-950/60 transition-colors hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-400"
        aria-label={open ? 'Close Ask PortfolioIQ' : 'Open Ask PortfolioIQ'}
        aria-expanded={open}
      >
        {open ? <X className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
        <span className="hidden sm:inline">{open ? 'Close' : 'Ask PortfolioIQ'}</span>
      </button>

      {open && (
        <section
          className="fixed bottom-20 right-5 z-40 flex h-[min(600px,calc(100vh-7rem))] w-[min(420px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900 shadow-2xl shadow-slate-950 animate-fadeIn"
          role="dialog"
          aria-label="Ask PortfolioIQ"
        >
          {/* Header */}
          <header className="flex items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg border border-indigo-800/60 bg-indigo-950/80 p-1.5 text-indigo-300">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-white">Ask PortfolioIQ</h2>
                <p className="text-[11px] text-slate-400">Your portfolio & what-ifs, explained</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  disabled={sending}
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
                  title="Clear conversation"
                  aria-label="Clear conversation"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          {/* Messages */}
          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            {messages.length === 0 && (
              <div className="space-y-3">
                <p className="text-sm leading-relaxed text-slate-300">
                  Ask about your portfolio, or describe one you're thinking of building and see the full picture before
                  investing.
                </p>
                <div className="flex flex-col gap-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void send(s)}
                      className="rounded-xl border border-slate-700/80 bg-slate-950/60 px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:border-indigo-600 hover:bg-slate-800"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-3.5 py-2 text-sm text-white">
                    {m.content}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="flex justify-start">
                  <div className="max-w-[92%]">
                    <div
                      className={`rounded-2xl rounded-bl-sm border px-3.5 py-2.5 text-sm leading-relaxed ${
                        m.isError
                          ? 'border-rose-800/70 bg-rose-950/50 text-rose-200'
                          : 'border-slate-700/70 bg-slate-800/80 text-slate-100'
                      }`}
                    >
                      <ChatText text={m.content} />
                    </div>
                    {m.source === 'guardrail' && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[10px] text-slate-500">
                        <ShieldCheck className="h-3 w-3" /> Advice was filtered out: information only
                      </p>
                    )}
                    {m.scenario && <ScenarioCard scenario={m.scenario} />}
                  </div>
                </div>
              )
            )}

            {sending && (
              <div className="flex items-center gap-2 text-xs text-slate-400" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                Thinking…
              </div>
            )}
          </div>

          {/* Composer */}
          {locked ? (
            <p className="border-t border-slate-800 bg-slate-900 p-4 text-xs text-amber-200" role="status">
              Confirm your email address to use the AI assistant. We sent you a link when you signed up; you can ask
              for a new one from the banner on the dashboard.
            </p>
          ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
            className="border-t border-slate-800 bg-slate-900 p-3"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                maxLength={MAX_CHARS}
                placeholder="Ask about your portfolio or a what-if…"
                aria-label="Your question"
                className="max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
                aria-label="Send"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </div>
            <p className="mt-1.5 text-[10px] text-slate-500">
              Information only, not investment advice. AI answers can be wrong; numbers come from live NSE prices.
              {quotaLeft !== null && (
                <span className={quotaLeft <= 3 ? 'text-amber-400' : undefined}>
                  {' '}
                  {quotaLeft === 1 ? '1 AI question' : `${quotaLeft} AI questions`} left today.
                </span>
              )}
            </p>
          </form>
          )}
        </section>
      )}
    </>
  );
};
