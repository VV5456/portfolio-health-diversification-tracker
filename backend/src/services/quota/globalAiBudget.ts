import { IUsageRepository } from '../../repositories/usageRepository.js';
import { istDay, nextIstMidnight } from './chatQuota.js';

/** Reserved usage key for the app-wide counter. Never a user id (those are 24-hex ObjectIds). */
export const GLOBAL_USAGE_KEY = '__global_ai__';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AiBudget {
  /** Reserves one AI operation for today; false when the app-wide limit is reached. */
  tryConsume(): Promise<boolean>;
  /** Gives one back (the AI call didn't happen or failed). */
  refund(): Promise<void>;
}

/**
 * One daily cap on AI use across ALL users (chat turns + new dashboard summaries).
 * Sign-up needs no email, so anyone can make many accounts; per-user limits alone wouldn't
 * protect the shared provider quota. When the cap is hit, the AI pauses for everyone until
 * midnight IST and the app falls back to rule-based summaries; the dashboard keeps working.
 */
export class GlobalAiBudget implements AiBudget {
  private readonly now: () => number;

  constructor(
    private readonly usage: IUsageRepository,
    private readonly options: { dailyLimit: number; now?: () => number }
  ) {
    this.now = options.now ?? Date.now;
  }

  async tryConsume(): Promise<boolean> {
    const now = this.now();
    const day = istDay(now);
    // Same atomic increment-then-check as the per-user quota: race-free under parallel requests.
    const used = await this.usage.incrementChat(GLOBAL_USAGE_KEY, day, new Date(nextIstMidnight(now).getTime() + DAY_MS));
    if (used > this.options.dailyLimit) {
      await this.usage.decrementChat(GLOBAL_USAGE_KEY, day);
      return false;
    }
    return true;
  }

  async refund(): Promise<void> {
    await this.usage.decrementChat(GLOBAL_USAGE_KEY, istDay(this.now()));
  }
}
