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
  /**
   * Opaque provider-specific fields on the tool call (e.g. Gemini's
   * `extra_content.google.thought_signature`), which some providers require to be sent back
   * unchanged with the tool result.
   */
  providerExtras?: Record<string, unknown>;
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
