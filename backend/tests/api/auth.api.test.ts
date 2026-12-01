import request from 'supertest';
import jwt from 'jsonwebtoken';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, TEST_JWT_SECRET, TEST_PASSWORD } from '../helpers/testApp.js';
import { UserModel } from '../../src/models/User.js';
import { SESSION_COOKIE } from '../../src/services/auth/session.js';
import { resolveJwtSecret } from '../../src/config/env.js';
import { generateRecoveryCode, hashRecoveryCode, RECOVERY_ALPHABET } from '../../src/services/auth/recoveryCode.js';

const creds = { username: 'Asha_92', password: 'correct-horse-battery' };
const NEW_PASSWORD = 'a-brand-new-password';

/** The session cookie value from a response's Set-Cookie header. */
const sessionCookie = (res: request.Response) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return raw?.split(';')[0];
};

describe('Auth API (/api/auth)', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(() => {
    t = buildTestApp();
  });

  describe('signup', () => {
    it('creates the account, logs in with a secure-flagged cookie, and shows the recovery code once', async () => {
      const res = await request(t.app).post('/api/auth/signup').send(creds);

      expect(res.status).toBe(201);
      expect(res.body.user).toEqual({ id: expect.any(String), username: 'asha_92', createdAt: expect.any(String) });
      expect(res.body.recoveryCode).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
      expect(JSON.stringify(res.body)).not.toContain(creds.password);

      const cookie = ([] as string[]).concat(res.headers['set-cookie']).join(';');
      expect(cookie).toContain(`${SESSION_COOKIE}=`);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);

      const stored = await UserModel.findOne({ username: 'asha_92' }).lean();
      expect(stored?.passwordHash).toMatch(/^\$2[aby]\$/); // bcrypt, not plain text
      expect(stored?.recoveryCodeHash).toBe(hashRecoveryCode(res.body.recoveryCode)); // only the hash
      expect(JSON.stringify(stored)).not.toContain(res.body.recoveryCode);
    });

    it('rejects a taken username regardless of case (409)', async () => {
      await request(t.app).post('/api/auth/signup').send(creds).expect(201);
      const res = await request(t.app).post('/api/auth/signup').send({ ...creds, username: 'ASHA_92' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('USERNAME_TAKEN');
    });

    it.each([
      [{ username: 'ab', password: 'long-enough-pass' }, 'username'],
      [{ username: 'a'.repeat(21), password: 'long-enough-pass' }, 'username'],
      [{ username: 'has space', password: 'long-enough-pass' }, 'username'],
      [{ username: 'me@site.com', password: 'long-enough-pass' }, 'username'],
      [{ username: { $ne: null }, password: 'long-enough-pass' }, 'username'],
      [{ username: 'valid_name', password: 'short' }, 'password'],
      [{ username: 'valid_name', password: 'é'.repeat(40) }, 'password'], // 80 bytes > bcrypt's 72
      [{ password: 'long-enough-pass' }, 'username'],
      [{ username: 'valid_name' }, 'password']
    ])('rejects invalid details %j', async (body, field) => {
      const res = await request(t.app).post('/api/auth/signup').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.details.map((d: any) => d.field)).toContain(field);
    });
  });

  describe('login, me, logout', () => {
    beforeEach(async () => {
      await request(t.app).post('/api/auth/signup').send(creds).expect(201);
    });

    it('logs in (username case-insensitive) and /me returns the user', async () => {
      const login = await request(t.app).post('/api/auth/login').send({ username: 'ASHA_92', password: creds.password });
      expect(login.status).toBe(200);
      const me = await request(t.app).get('/api/auth/me').set('Cookie', sessionCookie(login)!);
      expect(me.status).toBe(200);
      expect(me.body.user.username).toBe('asha_92');
    });

    it('uses one generic error for a wrong password and an unknown username', async () => {
      const wrong = await request(t.app).post('/api/auth/login').send({ username: creds.username, password: 'wrong-password-123' });
      const unknown = await request(t.app).post('/api/auth/login').send({ username: 'nobody', password: 'whatever-123' });
      for (const res of [wrong, unknown]) {
        expect(res.status).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Incorrect username or password.' });
        expect(sessionCookie(res)).toBeUndefined();
      }
    });

    it('/me without a cookie, or with a tampered/foreign/expired/alg:none token, is 401', async () => {
      const login = await request(t.app).post('/api/auth/login').send(creds);
      const token = sessionCookie(login)!.split('=')[1];
      const user = await UserModel.findOne({ username: 'asha_92' }).lean();

      const forged = jwt.sign({ v: 0 }, 'some-other-secret-that-is-32-chars-long!!', { subject: String(user!._id) });
      const expired = jwt.sign({ v: 0 }, TEST_JWT_SECRET, { subject: String(user!._id), expiresIn: -10 });
      const noneAlg = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(
        JSON.stringify({ sub: String(user!._id), v: 0 })
      ).toString('base64url')}.`;

      for (const cookie of [undefined, `${SESSION_COOKIE}=${token}x`, `${SESSION_COOKIE}=${forged}`, `${SESSION_COOKIE}=${expired}`, `${SESSION_COOKIE}=${noneAlg}`]) {
        const req = request(t.app).get('/api/auth/me');
        const res = await (cookie ? req.set('Cookie', cookie) : req);
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHENTICATED');
      }
    });

    it('logout clears the cookie', async () => {
      const res = await request(t.app).post('/api/auth/logout');
      expect(res.status).toBe(200);
      expect(([] as string[]).concat(res.headers['set-cookie']).join(';')).toMatch(new RegExp(`${SESSION_COOKIE}=;`));
    });

    it('logout-all invalidates sessions on every device', async () => {
      const deviceA = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      const deviceB = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      await request(t.app).post('/api/auth/logout-all').set('Cookie', deviceA).expect(200);
      expect((await request(t.app).get('/api/auth/me').set('Cookie', deviceA)).status).toBe(401);
      expect((await request(t.app).get('/api/auth/me').set('Cookie', deviceB)).status).toBe(401);
      const fresh = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      expect((await request(t.app).get('/api/auth/me').set('Cookie', fresh)).status).toBe(200);
    });

    it('a deleted account can no longer use its session', async () => {
      const cookie = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      await UserModel.deleteMany({});
      expect((await request(t.app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    });
  });

  describe('account recovery with the recovery code (no email)', () => {
    const recover = (body: object) => request(t.app).post('/api/auth/recover').send(body);

    it('resets the password, signs out every other session, logs this browser in and issues a NEW code', async () => {
      const laptop = await signedInAgent(t.app, 'asha');
      const phone = request.agent(t.app);

      const res = await phone
        .post('/api/auth/recover')
        .send({ username: 'ASHA', recoveryCode: laptop.recoveryCode.toLowerCase().replace(/-/g, ' '), newPassword: NEW_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.user.username).toBe('asha');
      expect(res.body.recoveryCode).not.toBe(laptop.recoveryCode);

      expect((await laptop.get('/api/auth/me')).status).toBe(401); // old sessions revoked
      expect((await phone.get('/api/auth/me')).status).toBe(200); // fresh session cookie
      expect((await request(t.app).post('/api/auth/login').send({ username: 'asha', password: TEST_PASSWORD })).status).toBe(401);
      expect((await request(t.app).post('/api/auth/login').send({ username: 'asha', password: NEW_PASSWORD })).status).toBe(200);

      // The used code is dead; the new one works.
      expect((await recover({ username: 'asha', recoveryCode: laptop.recoveryCode, newPassword: 'third-password-x' })).status).toBe(400);
      expect((await recover({ username: 'asha', recoveryCode: res.body.recoveryCode, newPassword: 'third-password-x' })).status).toBe(200);
    });

    it("one user's code can't recover another account; wrong codes get one generic error", async () => {
      const asha = await signedInAgent(t.app, 'asha');
      await signedInAgent(t.app, 'ravi');
      for (const body of [
        { username: 'ravi', recoveryCode: asha.recoveryCode, newPassword: NEW_PASSWORD },
        { username: 'asha', recoveryCode: generateRecoveryCode(), newPassword: NEW_PASSWORD },
        { username: 'nobody', recoveryCode: asha.recoveryCode, newPassword: NEW_PASSWORD },
        { username: 'asha', recoveryCode: 'short', newPassword: NEW_PASSWORD },
        { username: 'asha', recoveryCode: { $ne: null }, newPassword: NEW_PASSWORD }
      ]) {
        const res = await recover(body);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_RECOVERY');
      }
      expect((await request(t.app).post('/api/auth/login').send({ username: 'ravi', password: TEST_PASSWORD })).status).toBe(200);
    });

    it('a weak new password is rejected without using up the code', async () => {
      const asha = await signedInAgent(t.app, 'asha');
      const weak = await recover({ username: 'asha', recoveryCode: asha.recoveryCode, newPassword: 'short' });
      expect(weak.status).toBe(400);
      expect(weak.body.error.details[0].field).toBe('newPassword');
      expect((await recover({ username: 'asha', recoveryCode: asha.recoveryCode, newPassword: NEW_PASSWORD })).status).toBe(200);
    });

    it('a logged-in user can replace a lost code (password required); the old code stops working', async () => {
      const asha = await signedInAgent(t.app, 'asha');
      expect((await request(t.app).post('/api/auth/recovery-code').send({ password: TEST_PASSWORD })).status).toBe(401);
      const wrong = await asha.post('/api/auth/recovery-code').send({ password: 'wrong-password-123' });
      expect(wrong.status).toBe(403);
      expect(wrong.body.error.code).toBe('INVALID_PASSWORD');

      const res = await asha.post('/api/auth/recovery-code').send({ password: TEST_PASSWORD });
      expect(res.status).toBe(200);
      expect((await recover({ username: 'asha', recoveryCode: asha.recoveryCode, newPassword: NEW_PASSWORD })).status).toBe(400);
      expect((await recover({ username: 'asha', recoveryCode: res.body.recoveryCode, newPassword: NEW_PASSWORD })).status).toBe(200);
    });

    it('codes are random, well-formed and avoid look-alike characters', () => {
      const codes = new Set(Array.from({ length: 200 }, generateRecoveryCode));
      expect(codes.size).toBe(200);
      for (const c of codes) expect(c).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
      for (const lookAlike of ['0', 'O', '1', 'I', 'L']) expect(RECOVERY_ALPHABET).not.toContain(lookAlike);
    });
  });

  it('rate-limits sign-up/login/recovery attempts per client (brute-force protection)', async () => {
    const limited = buildTestApp({ authRateLimitPerMin: 3 });
    for (let i = 0; i < 3; i++) {
      await request(limited.app).post('/api/auth/login').send({ username: 'xyz', password: 'guess-number-' + i }).expect(401);
    }
    const res = await request(limited.app).post('/api/auth/recover').send({ username: 'xyz', recoveryCode: generateRecoveryCode(), newPassword: NEW_PASSWORD });
    expect(res.status).toBe(429);
    expect(res.body.error.message).toMatch(/^Too many account requests/);
  });

  it('sends security headers (helmet)', async () => {
    const res = await request(t.app).get('/api/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });
});

describe('resolveJwtSecret', () => {
  const strong = 'x'.repeat(32);
  it('uses a strong configured secret', () => {
    expect(resolveJwtSecret({ jwtSecret: strong, nodeEnv: 'production' }, () => 'random')).toBe(strong);
  });
  it('refuses to start in production without a strong secret', () => {
    expect(() => resolveJwtSecret({ jwtSecret: '', nodeEnv: 'production' }, () => 'r')).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret({ jwtSecret: 'short', nodeEnv: 'production' }, () => 'r')).toThrow(/at least 32/);
  });
  it('falls back to a random secret in development', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveJwtSecret({ jwtSecret: '', nodeEnv: 'development' }, () => 'random-dev-secret')).toBe('random-dev-secret');
    warn.mockRestore();
  });
});
