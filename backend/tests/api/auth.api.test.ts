import request from 'supertest';
import jwt from 'jsonwebtoken';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, TEST_JWT_SECRET } from '../helpers/testApp.js';
import { UserModel } from '../../src/models/User.js';
import { SESSION_COOKIE } from '../../src/services/auth/session.js';
import { resolveJwtSecret } from '../../src/config/env.js';

const creds = { email: 'Asha@Example.com', password: 'correct-horse-battery' };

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
    it('creates the account, logs the user in with a secure-flagged cookie and hides the hash', async () => {
      const res = await request(t.app).post('/api/auth/signup').send(creds);

      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ email: 'asha@example.com', emailVerified: false });
      expect(res.body.user).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain(creds.password);

      const cookie = ([] as string[]).concat(res.headers['set-cookie']).join(';');
      expect(cookie).toContain(`${SESSION_COOKIE}=`);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);

      const stored = await UserModel.findOne({ email: 'asha@example.com' }).lean();
      expect(stored?.passwordHash).toMatch(/^\$2[aby]\$/); // bcrypt, not plain text
      expect(stored?.passwordHash).not.toContain(creds.password);
    });

    it('rejects a duplicate email regardless of case (409)', async () => {
      await request(t.app).post('/api/auth/signup').send(creds).expect(201);
      const res = await request(t.app).post('/api/auth/signup').send({ ...creds, email: 'ASHA@example.COM' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    });

    it.each([
      [{ email: 'not-an-email', password: 'long-enough-pass' }, 'email'],
      [{ email: 'a@b.co', password: 'short' }, 'password'],
      [{ email: 'a@b.co', password: 'é'.repeat(40) }, 'password'], // 80 bytes > bcrypt's 72
      [{ password: 'long-enough-pass' }, 'email'],
      [{ email: 'a@b.co' }, 'password']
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

    it('logs in (email case-insensitive) and /me returns the user', async () => {
      const login = await request(t.app).post('/api/auth/login').send({ email: 'asha@EXAMPLE.com', password: creds.password });
      expect(login.status).toBe(200);
      const me = await request(t.app).get('/api/auth/me').set('Cookie', sessionCookie(login)!);
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe('asha@example.com');
    });

    it('uses one generic error for a wrong password and an unknown email', async () => {
      const wrong = await request(t.app).post('/api/auth/login').send({ email: creds.email, password: 'wrong-password-123' });
      const unknown = await request(t.app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'whatever-123' });
      for (const res of [wrong, unknown]) {
        expect(res.status).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password.' });
        expect(sessionCookie(res)).toBeUndefined();
      }
    });

    it('/me without a cookie, or with a tampered/foreign/expired token, is 401', async () => {
      const login = await request(t.app).post('/api/auth/login').send(creds);
      const good = sessionCookie(login)!;
      const token = good.split('=')[1];
      const user = await UserModel.findOne({ email: 'asha@example.com' }).lean();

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
      // logging in again works
      const fresh = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      expect((await request(t.app).get('/api/auth/me').set('Cookie', fresh)).status).toBe(200);
    });

    it('a deleted account can no longer use its session', async () => {
      const cookie = sessionCookie(await request(t.app).post('/api/auth/login').send(creds))!;
      await UserModel.deleteMany({});
      expect((await request(t.app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    });
  });

  it('rate-limits sign-up/login attempts per client (brute-force protection)', async () => {
    const limited = buildTestApp({ authRateLimitPerMin: 3 });
    for (let i = 0; i < 3; i++) {
      await request(limited.app).post('/api/auth/login').send({ email: 'x@y.co', password: 'guess-number-' + i }).expect(401);
    }
    const res = await request(limited.app).post('/api/auth/login').send({ email: 'x@y.co', password: 'guess-4' });
    expect(res.status).toBe(429);
    expect(res.body.error.message).toMatch(/^Too many account requests/);
    expect(res.body.error.message).not.toMatch(/chat/i);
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
