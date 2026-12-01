import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Central, typed access to configuration.
 *
 * `loadEnv()` is called ONLY by entry points (server.ts, scripts/*), never on import,
 * so unit tests are not affected by a developer's local .env file.
 */
export function loadEnv(): void {
  // backend/.env  (works from both src/config and dist/config)
  dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  mongoUri: string;
  corsOrigin: string;
  groqApiKey: string;
  groqModel: string;
  groqTimeoutMs: number;
  /** Model for the chatbot (needs reliable tool calling). */
  groqChatModel: string;
  /** Chat requests allowed per user per minute. */
  chatRateLimitPerMin: number;
  /** AI chat questions per user per day (IST). */
  chatDailyLimit: number;
  /** How long a validated AI summary is reused while the portfolio is unchanged. */
  summaryCacheTtlMinutes: number;
  /** Optional separate Groq key for the chatbot (isolation/rotation; limits are per account). */
  groqChatApiKey: string;
  geminiApiKey: string;
  geminiModel: string;
  /** Ordered failover chains, "provider:model,provider:model". */
  llmSummaryChain: string;
  llmChatChain: string;
  /** HMAC secret for session JWTs. Required (≥32 chars) in production. */
  jwtSecret: string;
  sessionTtlDays: number;
  /** bcrypt cost factor (each +1 doubles hashing time). */
  bcryptRounds: number;
  /** Sign-up/login attempts per client IP per minute. */
  authRateLimitPerMin: number;
  /** Resend (https://resend.com) API key. Unset in development = emails printed to the console. */
  resendApiKey: string;
  /** Sender, e.g. "PortfolioIQ <no-reply@yourdomain.com>" (domain verified in Resend). */
  emailFrom: string;
  /** Public URL of the app, used in email links (https in production). */
  appBaseUrl: string;
  marketDataBaseUrl?: string;
  enableDigestCron: boolean;
  digestCron: string;
  digestTimezone: string;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const groqModel = env.GROQ_MODEL || 'qwen/qwen3.8-27b';
  const groqChatModel = env.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';
  const geminiModel = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  return {
    nodeEnv: env.NODE_ENV || 'development',
    port: int(env.PORT, 4000),
    mongoUri: env.MONGODB_URI || 'mongodb://localhost:27017/portfolioiq',
    corsOrigin: env.CORS_ORIGIN || 'http://localhost:3000',
    groqApiKey: env.GROQ_API_KEY || '',
    groqModel,
    groqTimeoutMs: int(env.GROQ_TIMEOUT_MS, 15000),
    // gpt-oss-120b produced clean tool-call arguments in testing; Qwen mangled numeric
    // argument names (e.g. "rupees_number"), costing extra round trips.
    groqChatModel,
    chatRateLimitPerMin: int(env.CHAT_RATE_LIMIT_PER_MIN, 20),
    chatDailyLimit: int(env.CHAT_DAILY_LIMIT, 30),
    summaryCacheTtlMinutes: int(env.SUMMARY_CACHE_TTL_MINUTES, 30),
    groqChatApiKey: env.GROQ_CHAT_API_KEY || '',
    geminiApiKey: env.GEMINI_API_KEY || '',
    geminiModel,
    // Each model has its own per-minute/per-day limit, so chaining models adds real capacity.
    llmSummaryChain: env.LLM_SUMMARY_CHAIN || `groq:${groqModel},gemini:${geminiModel}`,
    llmChatChain: env.LLM_CHAT_CHAIN || `groq:${groqChatModel},groq:openai/gpt-oss-20b,gemini:${geminiModel}`,
    jwtSecret: env.JWT_SECRET || '',
    sessionTtlDays: int(env.SESSION_TTL_DAYS, 7),
    bcryptRounds: int(env.BCRYPT_ROUNDS, 12),
    authRateLimitPerMin: int(env.AUTH_RATE_LIMIT_PER_MIN, 10),
    resendApiKey: env.RESEND_API_KEY || '',
    emailFrom: env.EMAIL_FROM || '',
    appBaseUrl: env.APP_BASE_URL || '',
    marketDataBaseUrl: env.MARKET_DATA_BASE_URL || undefined,
    enableDigestCron: bool(env.ENABLE_DIGEST_CRON, true),
    // Every Monday at 09:00 (in digestTimezone)
    digestCron: env.DIGEST_CRON || '0 9 * * 1',
    digestTimezone: env.DIGEST_TIMEZONE || 'Asia/Kolkata'
  };
}

export const MIN_JWT_SECRET_LENGTH = 32;

/**
 * Returns the session secret to use, failing fast in production if it is missing or weak.
 * In development a random per-process secret keeps things working (sessions reset on restart).
 */
export function resolveJwtSecret(config: Pick<AppConfig, 'jwtSecret' | 'nodeEnv'>, randomSecret: () => string): string {
  if (config.jwtSecret.length >= MIN_JWT_SECRET_LENGTH) return config.jwtSecret;
  if (config.nodeEnv === 'production') {
    throw new Error(`JWT_SECRET must be set to at least ${MIN_JWT_SECRET_LENGTH} characters in production.`);
  }
  console.warn('[auth] JWT_SECRET not set (or too short): using a random development secret; sessions reset on restart.');
  return randomSecret();
}
