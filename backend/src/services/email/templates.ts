import { EmailMessage } from './emailService.js';

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Plain, dependable HTML: one paragraph, one button, the raw link as a fallback. */
function layout(intro: string, buttonLabel: string, link: string, footer: string): string {
  const href = escapeHtml(link);
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#111;max-width:520px;margin:auto;padding:24px">
<h2 style="margin:0 0 16px">PortfolioIQ</h2>
<p>${escapeHtml(intro)}</p>
<p style="margin:24px 0"><a href="${href}" style="background:#10b981;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">${escapeHtml(buttonLabel)}</a></p>
<p style="font-size:13px;color:#555">Or paste this link into your browser:<br><span style="word-break:break-all">${href}</span></p>
<p style="font-size:13px;color:#555">${escapeHtml(footer)}</p>
</body></html>`;
}

export function verificationEmail(to: string, link: string): EmailMessage {
  const intro = 'Confirm your email address to finish setting up your PortfolioIQ account.';
  const footer = "This link expires in 24 hours. If you didn't create an account, you can ignore this email.";
  return {
    to,
    subject: 'Confirm your PortfolioIQ email',
    text: `${intro}\n\n${link}\n\n${footer}`,
    html: layout(intro, 'Confirm email', link, footer)
  };
}

export function passwordResetEmail(to: string, link: string): EmailMessage {
  const intro = 'Someone (hopefully you) asked to reset your PortfolioIQ password. Choose a new one here:';
  const footer =
    "This link expires in 1 hour and works once. Resetting signs you out on every device. If you didn't ask for this, ignore this email: your password won't change.";
  return {
    to,
    subject: 'Reset your PortfolioIQ password',
    text: `${intro}\n\n${link}\n\n${footer}`,
    html: layout(intro, 'Reset password', link, footer)
  };
}
