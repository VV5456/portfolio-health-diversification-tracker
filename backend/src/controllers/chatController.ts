import { Request, Response } from 'express';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { currentUserId } from '../middleware/auth.js';
import { ChatMessageInput, ChatService } from '../services/chat/chatService.js';

export const MAX_CHAT_MESSAGES = 20;
export const MAX_CHAT_MESSAGE_CHARS = 2000;

export interface ChatControllerDeps {
  chatService: Pick<ChatService, 'reply'>;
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

export function createChatController({ chatService }: ChatControllerDeps) {
  return {
    /** POST /api/chat  { messages: [{ role, content }, ...] } -> { reply, source, scenario?, toolsUsed } */
    send: async (req: Request, res: Response) => {
      if (req.body === undefined) throw new ApiError(400, 'INVALID_INPUT', 'Request body is required.');
      const { messages, details } = validateChatInput(req.body);
      if (details.length) throw new ApiError(400, 'INVALID_INPUT', 'Invalid chat request.', details);
      res.json(await chatService.reply(currentUserId(req), messages));
    }
  };
}
