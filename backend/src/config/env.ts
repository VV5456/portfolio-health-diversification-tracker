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
  /** Chat requests allowed per client IP per minute. */
  chatRateLimitPerMin: number;
  marketDataBaseUrl?: string;
  enableDigestCron: boolean;
  digestCron: string;
  digestTimezone: string;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    nodeEnv: env.NODE_ENV || 'development',
    port: int(env.PORT, 4000),
    mongoUri: env.MONGODB_URI || 'mongodb://localhost:27017/portfolioiq',
    corsOrigin: env.CORS_ORIGIN || 'http://localhost:3000',
    groqApiKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    groqTimeoutMs: int(env.GROQ_TIMEOUT_MS, 15000),
    // gpt-oss-120b produced clean tool-call arguments in testing; Qwen mangled numeric
    // argument names (e.g. "rupees_number"), costing extra round trips.
    groqChatModel: env.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b',
    chatRateLimitPerMin: int(env.CHAT_RATE_LIMIT_PER_MIN, 20),
    marketDataBaseUrl: env.MARKET_DATA_BASE_URL || undefined,
    enableDigestCron: bool(env.ENABLE_DIGEST_CRON, true),
    // Every Monday at 09:00 (in digestTimezone)
    digestCron: env.DIGEST_CRON || '0 9 * * 1',
    digestTimezone: env.DIGEST_TIMEZONE || 'Asia/Kolkata'
  };
}
