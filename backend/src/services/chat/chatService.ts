import { computeAnalysis } from '../../engine/computeAnalysis.js';
import { createProductionPriceFetcher, MarketDataService } from '../marketDataService.js';
import { ChatProvider, ChatTurn, ToolDefinition } from '../llm/llmProvider.js';
import { LLMProviderError } from '../llm/groqAdapter.js';
import { IHoldingsRepository, ITargetsRepository } from '../../types/index.js';
import { buildChatSystemPrompt, buildPortfolioContext } from './chatPrompt.js';
import { CHAT_TOOLS, executeChatTool } from './chatTools.js';
import { ADVICE_REFUSAL, validateChatReply } from './chatGuardrail.js';
import { ScenarioResult } from './scenario.js';

export interface ChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export type ChatReplySource = 'llm' | 'guardrail' | 'fallback';

export interface ChatReply {
  reply: string;
  /** 'llm' = model answer that passed the guardrail; 'guardrail' = replaced (advice); 'fallback' = AI unavailable. */
  source: ChatReplySource;
  /** The most recent what-if computed in this turn, for the UI's scenario card. */
  scenario?: ScenarioResult;
  toolsUsed: string[];
}

export interface ChatServiceDeps {
  provider: ChatProvider;
  holdingsRepo: IHoldingsRepository;
  targetsRepo: ITargetsRepository;
  marketData: MarketDataService;
  /** Max model↔tool round trips per user message. */
  maxToolRounds?: number;
  /** Injected in tests so retries don't actually wait. */
  sleep?: (ms: number) => Promise<void>;
}

export const CHAT_UNAVAILABLE =
  "The AI assistant isn't available right now, so I can't answer questions at the moment. " +
  'Your dashboard still shows all your numbers, and you can try again in a little while.';

export const chatBusyMessage = (seconds?: number) =>
  `I'm getting a lot of questions right now (the free AI tier allows only a few per minute). ` +
  `Please try again in ${seconds ? `about ${Math.ceil(seconds)} seconds` : 'a minute'}.`;

/** Only the most recent turns are sent to the model: every token counts against the per-minute limit. */
export const MAX_HISTORY_MESSAGES = 10;
const MAX_ASSISTANT_CHARS = 1200;
/** Auto-retry a rate-limited call once if Groq asks us to wait at most this long. */
const MAX_AUTO_RETRY_WAIT_SEC = 12;

const isRateLimit = (err: unknown): err is LLMProviderError =>
  err instanceof LLMProviderError && err.code === 'RATE_LIMITED';

/**
 * One chat turn:
 *   current portfolio (real engine, no LLM) -> system prompt + history
 *   -> model ⇄ tools (max N rounds) -> advice guardrail -> reply
 * Stateless: the browser sends the conversation each time.
 */
export class ChatService {
  private readonly maxToolRounds: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: ChatServiceDeps) {
    this.maxToolRounds = deps.maxToolRounds ?? 3;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * One model call, retried once when it is worth it:
   *  - Groq rejected a malformed tool call (TOOL_CALL_FAILED): models are non-deterministic, retry now.
   *  - Rate limited with retry-after ≤ 12 s: wait, then retry.
   */
  private async callModel(messages: ChatTurn[], tools?: ToolDefinition[]) {
    try {
      return await this.deps.provider.chat(messages, tools);
    } catch (err) {
      if (err instanceof LLMProviderError && err.code === 'TOOL_CALL_FAILED') {
        console.warn('[chat] model produced an unparseable tool call; retrying once');
        return this.deps.provider.chat(messages, tools);
      }
      if (isRateLimit(err) && err.retryAfterSec !== undefined && err.retryAfterSec <= MAX_AUTO_RETRY_WAIT_SEC) {
        console.warn(`[chat] rate limited; retrying in ${err.retryAfterSec}s`);
        await this.sleep(Math.ceil(err.retryAfterSec * 1000) + 250);
        return this.deps.provider.chat(messages, tools);
      }
      throw err;
    }
  }

  /**
   * @param userId the AUTHENTICATED user (from the session). Tools receive this id from the server;
   *               nothing the model writes can point them at another user's data.
   */
  async reply(userId: string, history: ChatMessageInput[]): Promise<ChatReply> {
    const { holdingsRepo, targetsRepo, marketData } = this.deps;

    // Ground the conversation in the CURRENT portfolio, computed by the same engine as the dashboard.
    const analysis = await computeAnalysis(
      userId,
      holdingsRepo,
      targetsRepo,
      createProductionPriceFetcher(marketData, holdingsRepo, userId)
    );

    const messages: ChatTurn[] = [
      { role: 'system', content: buildChatSystemPrompt(buildPortfolioContext(analysis)) },
      ...history.slice(-MAX_HISTORY_MESSAGES).map(
        (m) =>
          ({
            role: m.role,
            content:
              m.role === 'assistant' && m.content.length > MAX_ASSISTANT_CHARS
                ? `${m.content.slice(0, MAX_ASSISTANT_CHARS)}…`
                : m.content
          }) as ChatTurn
      )
    ];
    const toolsUsed: string[] = [];
    let scenario: ScenarioResult | undefined;
    const toolDeps = { userId, holdingsRepo, targetsRepo, marketData };

    try {
      let answer: string | null = null;
      for (let round = 0; round <= this.maxToolRounds && answer === null; round++) {
        // On the last allowed round, withhold tools so the model must answer in text.
        const tools = round < this.maxToolRounds ? CHAT_TOOLS : undefined;
        const completion = await this.callModel(messages, tools);

        if (completion.toolCalls.length && tools) {
          messages.push({ role: 'assistant', content: completion.content, toolCalls: completion.toolCalls });
          for (const call of completion.toolCalls) {
            toolsUsed.push(call.name);
            const result = await executeChatTool(call, toolDeps);
            if (!result.ok) console.warn(`[chat] tool ${call.name} returned an error to the model: ${result.content} (args: ${call.arguments.slice(0, 300)})`);
            if (result.scenario) scenario = result.scenario;
            messages.push({ role: 'tool', toolCallId: call.id, content: result.content });
          }
          continue;
        }
        answer = completion.content ?? '';
      }

      if (!answer || !answer.trim()) {
        console.warn('[chat] model produced no final answer; returning fallback');
        return { reply: CHAT_UNAVAILABLE, source: 'fallback', scenario, toolsUsed };
      }

      const check = validateChatReply(answer);
      if (!check.ok) {
        console.warn(`[chat] reply blocked by guardrail (${check.reason})`);
        return { reply: ADVICE_REFUSAL, source: 'guardrail', scenario, toolsUsed };
      }
      return { reply: answer.trim(), source: 'llm', scenario, toolsUsed };
    } catch (err) {
      console.warn(`[chat] provider error (${(err as Error)?.message}); returning fallback`);
      const reply = isRateLimit(err) ? chatBusyMessage(err.retryAfterSec) : CHAT_UNAVAILABLE;
      return { reply, source: 'fallback', scenario, toolsUsed };
    }
  }
}
