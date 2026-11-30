import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, TEST_APP_BASE_URL, TEST_PASSWORD } from '../helpers/testApp.js';
import { UserModel } from '../../src/models/User.js';
import { hashToken } from '../../src/services/auth/oneTimeToken.js';

const EMAIL = 'asha@example.com';
const NEW_PASSWORD = 'a-brand-new-password';

describe('Email verification and password reset (/api/auth)', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(() => {
    t = buildTestApp();
  });

  describe('verification', () => {
    it('sign-up emails a verification link; only the token hash is stored', async () => {
      await signedInAgent(t.app, EMAIL);

      expect(t.email.sent).toHaveLength(1);
      const mail = t.email.sent[0];
      expect(mail.to).toBe(EMAIL);
      expect(mail.subject).toMatch(/confirm/i);
      expect(mail.text).toContain(`${TEST_APP_BASE_URL}/verify-email?token=`);
      const token = t.email.lastToken(EMAIL, '/verify-email')!;
      expect(token).toHaveLength(43);
      expect(mail.html).toContain(token);

      const stored = await UserModel.findOne({ email: EMAIL }).lean();
      expect(stored?.emailVerifyTokenHash).toBe(hashToken(token));
      expect(JSON.stringify(stored)).not.toContain(token);
    });

    it('the link verifies the email (no session needed) and works only once', async () => {
      const user = await signedInAgent(t.app, EMAIL);
      const token = t.email.lastToken(EMAIL, '/verify-email');

      const res = await request(t.app).post('/api/auth/verify-email').send({ token });
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email: EMAIL, emailVerified: true });
      expect((await user.get('/api/auth/me')).body.user.emailVerified).toBe(true); // existing session stays valid

      const again = await request(t.app).post('/api/auth/verify-email').send({ token });
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('INVALID_TOKEN');
    });

    it('rejects an expired link', async () => {
      await signedInAgent(t.app, EMAIL);
      const token = t.email.lastToken(EMAIL, '/verify-email');
      t.clock.advance(24 * 60 * 60 * 1000 + 1000);
      const res = await request(t.app).post('/api/auth/verify-email').send({ token });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it.each([[undefined], [''], ['short'], ['x'.repeat(43) + '$'], [{ $ne: null }], ['A'.repeat(43)]])(
      'rejects a missing, malformed or unknown token %#',
      async (token) => {
        await signedInAgent(t.app, EMAIL);
        const res = await request(t.app).post('/api/auth/verify-email').send({ token });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_TOKEN');
        expect((await UserModel.findOne({ email: EMAIL }).lean())?.emailVerified).toBe(false);
      }
    );

    it('sign-up still succeeds when the email service is down', async () => {
      t.email.fail = true;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const user = await signedInAgent(t.app, EMAIL);
      expect((await user.get('/api/auth/me')).status).toBe(200);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('verification email failed'));
      warn.mockRestore();
    });

    describe('resend-verification', () => {
      it('requires a session', async () => {
        expect((await request(t.app).post('/api/auth/resend-verification')).status).toBe(401);
      });

      it('sends a new link that replaces the old one, at most once a minute', async () => {
        const user = await signedInAgent(t.app, EMAIL);
        const first = t.email.lastToken(EMAIL, '/verify-email');

        const tooSoon = await user.post('/api/auth/resend-verification');
        expect(tooSoon.status).toBe(429);
        expect(t.email.sent).toHaveLength(1);

        t.clock.advance(61_000);
        expect((await user.post('/api/auth/resend-verification')).status).toBe(200);
        const second = t.email.lastToken(EMAIL, '/verify-email');
        expect(second).not.toBe(first);

        expect((await request(t.app).post('/api/auth/verify-email').send({ token: first })).status).toBe(400);
        expect((await request(t.app).post('/api/auth/verify-email').send({ token: second })).status).toBe(200);
      });

      it('says so when already verified, and sends nothing', async () => {
        const user = await signedInAgent(t.app, EMAIL);
        await request(t.app).post('/api/auth/verify-email').send({ token: t.email.lastToken(EMAIL, '/verify-email') });
        const res = await user.post('/api/auth/resend-verification');
        expect(res.body).toEqual({ status: 'ok', alreadyVerified: true });
        expect(t.email.sent).toHaveLength(1);
      });

      it('reports 503 when the email cannot be sent', async () => {
        const user = await signedInAgent(t.app, EMAIL);
        t.clock.advance(61_000);
        t.email.fail = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await user.post('/api/auth/resend-verification');
        warn.mockRestore();
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('EMAIL_UNAVAILABLE');
      });
    });
  });

  describe('password reset', () => {
    const forgot = (email: string) => request(t.app).post('/api/auth/forgot-password').send({ email });
    const resetToken = async () => {
      // The reset email is sent in the background; let it land.
      await new Promise((r) => setImmediate(r));
      return t.email.lastToken(EMAIL, '/reset-password');
    };

    it('answers identically for known and unknown emails, and only emails real accounts', async () => {
      await signedInAgent(t.app, EMAIL);
      const known = await forgot('ASHA@example.com');
      const unknown = await forgot('nobody@example.com');
      expect(known.status).toBe(200);
      expect(known.body).toEqual(unknown.body);
      await resetToken();
      expect(t.email.sent.filter((m) => m.text.includes('/reset-password')).map((m) => m.to)).toEqual([EMAIL]);
    });

    it('resets the password, signs out every other session and starts a new one', async () => {
      const laptop = await signedInAgent(t.app, EMAIL);
      await forgot(EMAIL);
      const token = await resetToken();

      const phone = request.agent(t.app);
      const res = await phone.post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.user.emailVerified).toBe(true); // the link proved inbox ownership

      expect((await laptop.get('/api/auth/me')).status).toBe(401); // old session revoked
      expect((await phone.get('/api/auth/me')).status).toBe(200); // fresh session cookie

      const oldLogin = await request(t.app).post('/api/auth/login').send({ email: EMAIL, password: TEST_PASSWORD });
      expect(oldLogin.status).toBe(401);
      const newLogin = await request(t.app).post('/api/auth/login').send({ email: EMAIL, password: NEW_PASSWORD });
      expect(newLogin.status).toBe(200);

      const again = await request(t.app).post('/api/auth/reset-password').send({ token, password: 'yet-another-password' });
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('INVALID_TOKEN');
    });

    it('rejects an expired link (1 hour)', async () => {
      await signedInAgent(t.app, EMAIL);
      await forgot(EMAIL);
      const token = await resetToken();
      t.clock.advance(60 * 60 * 1000 + 1000);
      const res = await request(t.app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD });
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('a weak new password is rejected without using up the link', async () => {
      await signedInAgent(t.app, EMAIL);
      await forgot(EMAIL);
      const token = await resetToken();
      const weak = await request(t.app).post('/api/auth/reset-password').send({ token, password: 'short' });
      expect(weak.status).toBe(400);
      expect(weak.body.error.details[0].field).toBe('password');
      expect((await request(t.app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD })).status).toBe(200);
    });

    it('sends at most one reset email a minute per account (no inbox flooding)', async () => {
      await signedInAgent(t.app, EMAIL);
      await forgot(EMAIL);
      await forgot(EMAIL);
      await resetToken();
      const resets = () => t.email.sent.filter((m) => m.text.includes('/reset-password')).length;
      expect(resets()).toBe(1);
      t.clock.advance(61_000);
      await forgot(EMAIL);
      await resetToken();
      expect(resets()).toBe(2);
    });

    it('a new reset link replaces the previous one', async () => {
      await signedInAgent(t.app, EMAIL);
      await forgot(EMAIL);
      const first = await resetToken();
      t.clock.advance(61_000);
      await forgot(EMAIL);
      const second = await resetToken();
      expect((await request(t.app).post('/api/auth/reset-password').send({ token: first, password: NEW_PASSWORD })).status).toBe(400);
      expect((await request(t.app).post('/api/auth/reset-password').send({ token: second, password: NEW_PASSWORD })).status).toBe(200);
    });

    it('rejects an invalid email address (400)', async () => {
      expect((await forgot('not-an-email')).status).toBe(400);
    });
  });
});
