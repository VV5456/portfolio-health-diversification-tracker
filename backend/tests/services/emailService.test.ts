import {
  ConsoleEmailService,
  createEmailService,
  EmailSendError,
  RESEND_API_URL,
  ResendEmailService,
  resolveAppBaseUrl
} from '../../src/services/email/emailService.js';
import { passwordResetEmail, verificationEmail } from '../../src/services/email/templates.js';

const KEY = 're_test_key_never_logged';
const msg = { to: 'a@example.com', subject: 'Hi', text: 'plain', html: '<p>html</p>' };

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('ResendEmailService', () => {
  it('POSTs the message to the Resend API with a Bearer key', async () => {
    const f = fakeFetch(200, { id: 'abc' });
    await new ResendEmailService({ apiKey: KEY, from: 'PortfolioIQ <no-reply@example.com>', fetchImpl: f.impl }).send(msg);

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(RESEND_API_URL);
    expect(f.calls[0].init.method).toBe('POST');
    expect((f.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({
      from: 'PortfolioIQ <no-reply@example.com>',
      to: ['a@example.com'],
      subject: 'Hi',
      html: '<p>html</p>',
      text: 'plain'
    });
  });

  it("throws EmailSendError with Resend's reason (and never the key)", async () => {
    const f = fakeFetch(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified.' });
    const err = await new ResendEmailService({ apiKey: KEY, from: 'x@example.com', fetchImpl: f.impl }).send(msg).catch((e) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect(err.status).toBe(403);
    expect(err.message).toBe('Resend HTTP 403: The example.com domain is not verified.');
    expect(err.message).not.toContain(KEY);
  });

  it('wraps network failures', async () => {
    const impl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const err = await new ResendEmailService({ apiKey: KEY, from: 'x@example.com', fetchImpl: impl }).send(msg).catch((e) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect(err.message).toContain('fetch failed');
  });
});

describe('createEmailService / resolveAppBaseUrl', () => {
  const base = { nodeEnv: 'development', resendApiKey: '', emailFrom: '', appBaseUrl: '' };

  it('uses the console in development when no key is set', () => {
    expect(createEmailService(base)).toBeInstanceOf(ConsoleEmailService);
  });
  it('uses Resend when a key is set, and then needs EMAIL_FROM', () => {
    expect(createEmailService({ ...base, resendApiKey: KEY, emailFrom: 'a@b.co' })).toBeInstanceOf(ResendEmailService);
    expect(() => createEmailService({ ...base, resendApiKey: KEY })).toThrow(/EMAIL_FROM/);
  });
  it('refuses to start in production without Resend', () => {
    expect(() => createEmailService({ ...base, nodeEnv: 'production' })).toThrow(/RESEND_API_KEY/);
  });
  it('needs an https APP_BASE_URL in production', () => {
    expect(() => resolveAppBaseUrl({ nodeEnv: 'production', appBaseUrl: '' })).toThrow(/APP_BASE_URL/);
    expect(() => resolveAppBaseUrl({ nodeEnv: 'production', appBaseUrl: 'http://x.com' })).toThrow(/https/);
    expect(resolveAppBaseUrl({ nodeEnv: 'production', appBaseUrl: 'https://piq.example.com/' })).toBe('https://piq.example.com');
    expect(resolveAppBaseUrl({ nodeEnv: 'development', appBaseUrl: '' })).toBe('http://localhost:3000');
  });
});

describe('email templates', () => {
  it('put the link in both the text and HTML versions', () => {
    const link = 'https://app.example.com/verify-email?token=abc';
    for (const m of [verificationEmail('a@b.co', link), passwordResetEmail('a@b.co', link)]) {
      expect(m.text).toContain(link);
      expect(m.html).toContain(`href="${link}"`);
    }
  });
  it('escape HTML in the link', () => {
    const m = verificationEmail('a@b.co', 'https://x.com/?a="><script>');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&quot;&gt;&lt;script&gt;');
  });
});
