/**
 * Outgoing email behind one small interface, so the app never depends on a vendor:
 *  - ResendEmailService: production (https://resend.com, plain HTTPS, no SDK)
 *  - ConsoleEmailService: development, prints the email (and its link) to the server log
 * Tests use a recording fake.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailService {
  /** For startup logs, e.g. "resend" or "console". */
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

export class EmailSendError extends Error {
  constructor(
    message: string,
    public readonly status?: number
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}

/** Development: "sends" by printing. Never used in production (see createEmailService). */
export class ConsoleEmailService implements EmailService {
  readonly name = 'console';
  constructor(private readonly log: (line: string) => void = console.log) {}

  async send(message: EmailMessage): Promise<void> {
    this.log(`[email] (dev console, not sent) to=${message.to} subject="${message.subject}"\n${message.text}`);
  }
}

export const RESEND_API_URL = 'https://api.resend.com/emails';

export interface ResendOptions {
  apiKey: string;
  /** "PortfolioIQ <no-reply@yourdomain.com>"; the domain must be verified in Resend. */
  from: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class ResendEmailService implements EmailService {
  readonly name = 'resend';
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ResendOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async send(message: EmailMessage): Promise<void> {
    let res: Response;
    try {
      res = await this.fetchImpl(RESEND_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: this.options.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text
        }),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (err) {
      const reason = (err as Error)?.name === 'TimeoutError' ? `timed out after ${this.timeoutMs} ms` : (err as Error)?.message;
      throw new EmailSendError(`Resend request failed: ${reason}`);
    }
    if (!res.ok) {
      // Resend explains the problem (unverified domain, quota…) in `message`. Never include the key.
      let detail = '';
      try {
        const body: any = await res.json();
        detail = String(body?.message ?? body?.error ?? '').slice(0, 300);
      } catch {
        /* non-JSON error body */
      }
      throw new EmailSendError(`Resend HTTP ${res.status}${detail ? `: ${detail}` : ''}`, res.status);
    }
  }
}

export interface EmailConfig {
  nodeEnv: string;
  resendApiKey: string;
  emailFrom: string;
  appBaseUrl: string;
}

/**
 * Picks the email service, failing fast in production when real email isn't configured:
 * without it nobody could verify their address or reset a forgotten password.
 */
export function createEmailService(config: EmailConfig, fetchImpl?: typeof fetch): EmailService {
  if (config.resendApiKey) {
    if (!config.emailFrom) throw new Error('EMAIL_FROM must be set when RESEND_API_KEY is set.');
    return new ResendEmailService({ apiKey: config.resendApiKey, from: config.emailFrom, fetchImpl });
  }
  if (config.nodeEnv === 'production') {
    throw new Error('RESEND_API_KEY must be set in production (verification and password-reset emails).');
  }
  return new ConsoleEmailService();
}

/** The public URL of the app, used in email links. Must be explicit (and https) in production. */
export function resolveAppBaseUrl(config: Pick<EmailConfig, 'nodeEnv' | 'appBaseUrl'>): string {
  const url = config.appBaseUrl.replace(/\/+$/, '');
  if (config.nodeEnv === 'production' && !/^https:\/\//.test(url)) {
    throw new Error('APP_BASE_URL must be set to the https:// address of the app in production.');
  }
  return url || 'http://localhost:3000';
}
