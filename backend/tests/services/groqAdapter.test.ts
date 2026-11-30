import { GroqAdapter, GROQ_CHAT_URL, LLMProviderError } from '../../src/services/llm/groqAdapter.js';

/** Builds a fake fetch that returns the given JSON body and status. */
function fakeFetch(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' }
    })
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const ok = (content: unknown) => ({ choices: [{ message: { role: 'assistant', content } }] });

describe('GroqAdapter', () => {
  it('POSTs an OpenAI-compatible chat request with system + user messages and a bearer key', async () => {
    const fetchImpl = fakeFetch(ok('Line one. Line two.'));
    const adapter = new GroqAdapter({ apiKey: 'gsk_test', model: 'qwen/qwen3.8-27b', fetchImpl });

    const text = await adapter.generateText('SYSTEM', 'USER');

    expect(text).toBe('Line one. Line two.');
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe(GROQ_CHAT_URL);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer gsk_test');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      model: 'qwen/qwen3.8-27b',
      temperature: 0.2,
      reasoning_format: 'hidden',
      messages: [
        { role: 'system', content: 'SYSTEM' },
        { role: 'user', content: 'USER' }
      ]
    });
  });

  it('uses low reasoning effort for gpt-oss models', () => {
    const body = new GroqAdapter({ apiKey: 'k', model: 'openai/gpt-oss-20b' }).buildRequestBody('s', 'u');
    expect(body.reasoning_effort).toBe('low');
    expect(body).not.toHaveProperty('reasoning_format');
  });

  it('strips inline <think> reasoning blocks', async () => {
    const adapter = new GroqAdapter({ apiKey: 'k', fetchImpl: fakeFetch(ok('<think>internal</think>\nAnswer one. Answer two.')) });
    expect(await adapter.generateText('s', 'u')).toBe('Answer one. Answer two.');
  });

  it('throws NOT_CONFIGURED without calling the network when the key is missing', async () => {
    const fetchImpl = fakeFetch(ok('x'));
    const adapter = new GroqAdapter({ apiKey: '', fetchImpl });
    await expect(adapter.generateText('s', 'u')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('throws HTTP_ERROR with Groq\'s message on non-2xx (and never leaks the key)', async () => {
    const adapter = new GroqAdapter({
      apiKey: 'gsk_secret',
      fetchImpl: fakeFetch({ error: { message: 'Invalid API Key' } }, 401)
    });
    const err = await adapter.generateText('s', 'u').catch((e) => e);
    expect(err).toBeInstanceOf(LLMProviderError);
    expect(err).toMatchObject({ code: 'HTTP_ERROR', status: 401 });
    expect(err.message).toContain('Invalid API Key');
    expect(err.message).not.toContain('gsk_secret');
  });

  it.each([
    ['missing choices', {}],
    ['non-string content', ok(null)],
    ['empty content', ok('   ')]
  ])('throws MALFORMED_RESPONSE for %s', async (_label, body) => {
    const adapter = new GroqAdapter({ apiKey: 'k', fetchImpl: fakeFetch(body) });
    await expect(adapter.generateText('s', 'u')).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });

  it('throws MALFORMED_RESPONSE for a non-JSON body', async () => {
    const adapter = new GroqAdapter({ apiKey: 'k', fetchImpl: fakeFetch('<html>bad gateway</html>', 502) });
    await expect(adapter.generateText('s', 'u')).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });

  it('throws TIMEOUT when the request exceeds timeoutMs', async () => {
    const hanging = vi.fn((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      })
    ) as unknown as typeof fetch;
    const adapter = new GroqAdapter({ apiKey: 'k', timeoutMs: 20, fetchImpl: hanging });
    await expect(adapter.generateText('s', 'u')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('throws NETWORK_ERROR when fetch itself fails', async () => {
    const failing = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch;
    const adapter = new GroqAdapter({ apiKey: 'k', fetchImpl: failing });
    await expect(adapter.generateText('s', 'u')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('GroqAdapter.chat (multi-turn + tool calling)', () => {
  const tools = [
    {
      name: 'lookup_stock',
      description: 'Sector and live price for an NSE symbol',
      parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] }
    }
  ];

  it('sends tools in OpenAI format and maps our turns to the wire format', async () => {
    const fetchImpl = fakeFetch(ok('Done.'));
    const adapter = new GroqAdapter({ apiKey: 'k', model: 'qwen/qwen3.8-27b', fetchImpl });
    await adapter.chat(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'TCS?' },
        { role: 'assistant', content: null, toolCalls: [{ id: 'c1', name: 'lookup_stock', arguments: '{"symbol":"TCS"}' }] },
        { role: 'tool', toolCallId: 'c1', content: '{"sector":"IT"}' }
      ],
      tools
    );
    const body = JSON.parse((fetchImpl as any).mock.calls[0][1].body);
    expect(body.tool_choice).toBe('auto');
    expect(body.tools[0]).toEqual({ type: 'function', function: tools[0] });
    expect(body.reasoning_format).toBe('hidden');
    expect(body.messages[2]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'lookup_stock', arguments: '{"symbol":"TCS"}' } }]
    });
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"sector":"IT"}' });
  });

  it('omits tools when none are given', async () => {
    const fetchImpl = fakeFetch(ok('Hi.'));
    await new GroqAdapter({ apiKey: 'k', fetchImpl }).chat([{ role: 'user', content: 'hi' }]);
    const body = JSON.parse((fetchImpl as any).mock.calls[0][1].body);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('parses tool calls from the response', async () => {
    const fetchImpl = fakeFetch({
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'lookup_stock', arguments: '{"symbol":"INFY"}' } }]
          }
        }
      ]
    });
    const res = await new GroqAdapter({ apiKey: 'k', fetchImpl }).chat([{ role: 'user', content: 'x' }], tools);
    expect(res).toEqual({ content: null, toolCalls: [{ id: 'call_9', name: 'lookup_stock', arguments: '{"symbol":"INFY"}' }] });
  });

  it('returns final text with <think> blocks stripped', async () => {
    const fetchImpl = fakeFetch(ok('<think>plan</think>IT is 47% of your portfolio.'));
    const res = await new GroqAdapter({ apiKey: 'k', fetchImpl }).chat([{ role: 'user', content: 'x' }]);
    expect(res).toEqual({ content: 'IT is 47% of your portfolio.', toolCalls: [] });
  });

  it('throws MALFORMED_RESPONSE when there is neither text nor a tool call', async () => {
    const adapter = new GroqAdapter({ apiKey: 'k', fetchImpl: fakeFetch(ok('')) });
    await expect(adapter.chat([{ role: 'user', content: 'x' }])).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });

  it('shares error handling with generateText (missing key, HTTP errors)', async () => {
    await expect(new GroqAdapter({ apiKey: '' }).chat([{ role: 'user', content: 'x' }])).rejects.toMatchObject({
      code: 'NOT_CONFIGURED'
    });
    const adapter = new GroqAdapter({ apiKey: 'gsk_secret', fetchImpl: fakeFetch({ error: { message: 'Rate limit' } }, 429) });
    const err = await adapter.chat([{ role: 'user', content: 'x' }]).catch((e) => e);
    expect(err).toBeInstanceOf(LLMProviderError);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
    expect(err.message).not.toContain('gsk_secret');
  });
});

describe('GroqAdapter rate limits and token budget', () => {
  it('maps HTTP 429 to RATE_LIMITED with the retry-after seconds', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'retry-after': '8' }
      })
    ) as unknown as typeof fetch;
    const err = await new GroqAdapter({ apiKey: 'k', fetchImpl }).chat([{ role: 'user', content: 'x' }]).catch((e) => e);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', status: 429, retryAfterSec: 8 });
  });

  it('uses a configurable max_completion_tokens (default 1024)', () => {
    expect(new GroqAdapter({ apiKey: 'k' }).buildRequestBody('s', 'u').max_completion_tokens).toBe(1024);
    expect(new GroqAdapter({ apiKey: 'k', maxCompletionTokens: 500 }).buildChatRequestBody([]).max_completion_tokens).toBe(500);
  });

  it('maps Groq "tool_use_failed" (HTTP 400) to TOOL_CALL_FAILED', async () => {
    const fetchImpl = fakeFetch({ error: { message: 'Failed to call a function.', code: 'tool_use_failed', failed_generation: '...' } }, 400);
    const err = await new GroqAdapter({ apiKey: 'k', fetchImpl }).chat([{ role: 'user', content: 'x' }]).catch((e) => e);
    expect(err).toMatchObject({ code: 'TOOL_CALL_FAILED', status: 400 });
  });
});
