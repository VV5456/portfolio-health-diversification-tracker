import React from 'react';
import { Link } from 'react-router-dom';
import { Activity } from 'lucide-react';

const Page: React.FC<{ title: string; updated: string; children: React.ReactNode }> = ({ title, updated, children }) => (
  <div className="min-h-screen bg-slate-950 text-slate-200 font-sans">
    <div className="max-w-2xl mx-auto px-5 py-10">
      <Link to="/" className="inline-flex items-center gap-2 mb-8">
        <Activity className="w-5 h-5 text-emerald-400" />
        <span className="font-bold text-white">Portfolio<span className="text-emerald-400">IQ</span></span>
      </Link>
      <h1 className="text-2xl font-bold text-white">{title}</h1>
      <p className="text-xs text-slate-500 mt-1">Last updated {updated}</p>
      <div className="mt-6 space-y-4 text-sm leading-relaxed [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-white [&_h2]:pt-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1">
        {children}
      </div>
    </div>
  </div>
);

export const PrivacyPage: React.FC = () => (
  <Page title="Privacy policy" updated="1 December 2026">
    <p>PortfolioIQ is a portfolio information tool. This page explains what we store and who sees it.</p>
    <h2>What we store</h2>
    <ul>
      <li>Your username and a salted bcrypt hash of your password (never the password itself). No email address or other contact details are collected.</li>
      <li>A hash of your recovery code (never the code itself).</li>
      <li>The holdings, target allocations and weekly snapshots you create.</li>
      <li>A count of AI questions you asked today, and your latest AI dashboard summary (both deleted automatically).</li>
    </ul>
    <p>We do not store your chat conversations: they live only in your browser tab until you close or refresh it.</p>
    <h2>Who receives your data</h2>
    <ul>
      <li>
        <strong>AI providers.</strong> To write summaries and answer questions, computed figures about your portfolio
        (values, weights, sectors) and your chat messages are sent to Groq, and as a fallback to Google Gemini. Google's
        free API tier may use submitted content to improve its products, so please don't put personal details in chat
        messages.
      </li>
      <li><strong>Yahoo Finance</strong> receives the stock symbols whose prices we look up (not who owns them).</li>
      <li>Hosting and database providers store the data above on our behalf.</li>
    </ul>
    <p>We don't sell your data or show ads.</p>
    <h2>Security</h2>
    <p>
      Sessions are kept in an httpOnly cookie that page scripts can't read. Recovery codes work once and are replaced after
      use. Each account can only ever see its own data.
    </p>
    <h2>Deleting your data</h2>
    <p>
      Use <em>Delete account</em> in the account menu. It permanently removes your account and everything listed above,
      immediately.
    </p>
  </Page>
);

export const TermsPage: React.FC = () => (
  <Page title="Terms of use" updated="1 December 2026">
    <h2>Information only, not investment advice</h2>
    <p>
      PortfolioIQ shows calculations about holdings you enter and plain-language explanations of them. It does not tell
      you what to buy, sell or hold, and nothing in it is a recommendation. PortfolioIQ is not a SEBI-registered
      investment adviser. Make your own decisions or consult a registered adviser.
    </p>
    <h2>Accuracy</h2>
    <p>
      Prices come from Yahoo Finance and may be delayed or missing. AI-written text can be wrong; the numbers on the
      dashboard are the reference. The service is provided as is, without guarantees of availability or accuracy.
    </p>
    <h2>Fair use</h2>
    <p>
      The AI features have per-minute and daily limits per account, plus a daily limit for the whole app, so they stay
      available for everyone. When the app-wide limit is reached, AI answers pause until midnight IST (the dashboard keeps
      working). Don't attempt to bypass limits, access other users' data, or disrupt the service; accounts doing so may be
      removed.
    </p>
    <h2>Your account</h2>
    <p>
      Keep your password and recovery code private. Without email, the recovery code is the only way to regain access after a
      forgotten password; if both are lost, the account can't be recovered. You can delete your account at any time from the
      account menu.
    </p>
  </Page>
);
