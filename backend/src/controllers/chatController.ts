import { Request, Response } from 'express';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { currentUserId } from '../middleware/auth.js';
import { ChatMessageInput, ChatService } from '../services/chat/chatService.js';
import { ChatQuota } from '../services/quota/chatQuota.js';
import { AiBudget } from '../services/quota/globalAiBudget.js';

export const MAX_CHAT_MESSAGES = 20;
export const MAX_CHAT_MESSAGE_CHARS = 2000;

export interface ChatControllerDeps {
  chatService: Pick<ChatService, 'reply'>;
  chatQuota: Pick<ChatQuota, 'consume' | 'refund'>;
  /** App-wide daily AI cap shared by everyone (sign-up needs no email, so accounts are cheap). */
  aiBudget: AiBudget;
}

export function validateChatInput(body: any): { messages: ChatMessageInput[]; details: ErrorDetail[] } {
  const details: ErrorDetail[] = [];
  const raw = body?.messages;
  if (!Array.isArray(raw) || raw.length === 0) {
    details.push({ field: 'messages', issue: 'messages must be a non-empty array.' });
    return { messages: [], details };
  }
  if (raw.length > MAX_CHAT_MESSAGES) {
    details.push({ field: 'messages', issue: `At most ${MAX_CHAT_MESSAGES} messages can be sent.` });
  }
  const messages: ChatMessageInput[] = [];
  raw.forEach((m: any, i: number) => {
    if (m?.role !== 'user' && m?.role !== 'assistant') {
      details.push({ field: `messages[${i}].role`, issue: 'role must be "user" or "assistant".' });
    }
    if (typeof m?.content !== 'string' || m.content.trim() === '') {
      details.push({ field: `messages[${i}].content`, issue: 'content must be a non-empty string.' });
    } else if (m.content.length > MAX_CHAT_MESSAGE_CHARS) {
      details.push({ field: `messages[${i}].content`, issue: `content must be at most ${MAX_CHAT_MESSAGE_CHARS} characters.` });
    }
    messages.push({ role: m?.role, content: typeof m?.content === 'string' ? m.content.trim() : '' });
  });
  if (raw[raw.length - 1]?.role !== 'user') {
    details.push({ field: 'messages', issue: 'The last message must be from the user.' });
  }
  return { messages, details };
}

export function createChatController({ chatService, chatQuota, aiBudget }: ChatControllerDeps) {
  return {
    /** POST /api/chat  { messages: [{ role, content }, ...] } -> { reply, source, scenario?, toolsUsed } */
    send: async (req: Request, res: Response) => {
      if (req.body === undefined) throw new ApiError(400, 'INVALID_INPUT', 'Request body is required.');
      const { messages, details } = validateChatInput(req.body);
      if (details.length) throw new ApiError(400, 'INVALID_INPUT', 'Invalid chat request.', details);
      const userId = currentUserId(req);

      // Only valid requests count; the turn is reserved before the (shared, limited) model is called.
      const quota = await chatQuota.consume(userId);
      if (!quota.allowed) {
        const waitSec = Math.max(1, Math.ceil((Date.parse(quota.resetsAt) - Date.now()) / 1000));
        res.setHeader('Retry-After', String(waitSec));
        throw new ApiError(
          429,
          'DAILY_LIMIT_REACHED',
          `You've used all ${quota.limit} AI questions for today. They reset at midnight (IST). Your dashboard still works as usual.`
        );
      }

      if (!(await aiBudget.tryConsume())) {
        await chatQuota.refund(userId); // not the user's fault: their own allowance is untouched
        throw new ApiError(
          429,
          'AI_DAILY_CAP_REACHED',
          "PortfolioIQ's AI assistant has reached today's limit for everyone. It's back after midnight (IST); your dashboard still works as usual."
        );
      }

      const reply = await chatService.reply(userId, messages);
      let remaining = quota.remaining;
      if (reply.source === 'fallback') {
        // The AI was unavailable: the user got no answer, so the turn doesn't count.
        await Promise.all([chatQuota.refund(userId), aiBudget.refund()]);
        remaining += 1;
      }
      res.json({ ...reply, quota: { limit: quota.limit, remaining, resetsAt: quota.resetsAt } });
    }
  };
}
