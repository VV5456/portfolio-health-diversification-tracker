import { IUsageRepository } from '../../repositories/usageRepository.js';

/** India Standard Time is UTC+05:30 all year (no daylight saving), so a fixed offset is exact. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The IST calendar day of an instant, "YYYY-MM-DD". */
export function istDay(now: number): string {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The next IST midnight after `now`, as an instant. */
export function nextIstMidnight(now: number): Date {
  const istMidnightToday = Date.parse(`${istDay(now)}T00:00:00.000Z`) - IST_OFFSET_MS;
  return new Date(istMidnightToday + DAY_MS);
}

export interface QuotaStatus {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  /** When today's allowance starts again (next midnight IST), ISO. */
  resetsAt: string;
}

export interface ChatQuotaOptions {
  dailyLimit: number;
  now?: () => number;
}

/**
 * Daily AI-chat allowance per user. Every user shares the same provider quotas (Groq/Gemini),
 * so one person mustn't be able to use them all up.
 */
export class ChatQuota {
  private readonly now: () => number;

  constructor(
    private readonly usage: IUsageRepository,
    private readonly options: ChatQuotaOptions
  ) {
    this.now = options.now ?? Date.now;
  }

  get dailyLimit() {
    return this.options.dailyLimit;
  }

  /** Reserves one chat turn. When the limit is already reached, nothing is reserved. */
  async consume(userId: string): Promise<QuotaStatus> {
    const now = this.now();
    const day = istDay(now);
    const resetsAt = nextIstMidnight(now);
    const limit = this.options.dailyLimit;

    // Increment first, then check: atomic, so parallel requests can't all slip under the limit.
    const used = await this.usage.incrementChat(userId, day, new Date(resetsAt.getTime() + DAY_MS));
    if (used > limit) {
      await this.usage.decrementChat(userId, day);
      return { allowed: false, limit, used: limit, remaining: 0, resetsAt: resetsAt.toISOString() };
    }
    return { allowed: true, limit, used, remaining: limit - used, resetsAt: resetsAt.toISOString() };
  }

  /** Gives a turn back (the AI was unavailable, so the user got nothing for it). */
  async refund(userId: string): Promise<void> {
    await this.usage.decrementChat(userId, istDay(this.now()));
  }
}
