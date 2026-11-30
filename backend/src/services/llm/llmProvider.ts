/** One-shot text generation (used for the dashboard summary). */
export interface LLMProvider {
  generateText(systemPrompt: string, userPrompt: string): Promise<string>;
}

/* ---------- Multi-turn chat with tool calling (OpenAI-compatible shapes) ---------- */

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON string produced by the model; parse defensively. */
  arguments: string;
}

export type ChatTurn =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** JSON-schema description of a function the model may call. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatCompletion {
  /** Final text (null/empty when the model only requested tool calls). */
  content: string | null;
  toolCalls: ToolCall[];
}

export interface ChatProvider {
  chat(messages: ChatTurn[], tools?: ToolDefinition[]): Promise<ChatCompletion>;
}
