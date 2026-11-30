import { FailoverProvider, NamedProvider } from '../../src/services/llm/failoverProvider.js';
import { LLMProviderError, OpenAICompatibleAdapter } from '../../src/services/llm/openAICompatibleAdapter.js';
import { GeminiAdapter, GEMINI_OPENAI_BASE_URL } from '../../src/services/llm/geminiAdapter.js';
import { GroqAdapter } from '../../src/services/llm/groqAdapter.js';
import { buildProviderChain } from '../../src/services/llm/providerChain.js';
import { ChatCompletion } from '../../src/services/llm/llmProvider.js';

/** A provider whose outcomes are scripted per call. */
class FakeProvider implements NamedProvider {
  calls = 0;
  constructor(public readonly label: string, private outcomes: Array<string | Error>) {}
  private next(): string {
    const o = this.outcomes[Math.min(this.calls++, this.outcomes.length - 1)];
    if (o instanceof Error) throw o;
    return o;
  }
  async generateText(): Promise<string> {
    return this.next();
  }
  async chat(): Promise<ChatCompletion> {
    return { content: this.next(), toolCalls: [] };
  }
}

const rateLimited = (retryAfterSec?: number) => new LLMProviderError('HTTP 429', 'RATE_LIMITED', 429, retryAfterSec);

describe('FailoverProvider', () => {
  let logs: string[];
  let clock: number;
  const make = (providers: NamedProvider[]) =>
    new FailoverProvider(providers, { now: () => clock, log: (m) => logs.push(m), defaultCooldownSec: 20 });

  beforeEach(() => {
    logs = [];
    clock = 1_000_000;
  });

  it('uses the first provider when it works (no fallback calls)', async () => {
    const a = new FakeProvider('Groq/a', ['from a']);
    const b = new FakeProvider('Gemini/b', ['from b']);
    expect(await make([a, b]).generateText('s', 'u')).toBe('from a');
    expect(b.calls).toBe(0);
    expect(logs).toEqual([]);
  });

  it.each([
    ['rate limit', rateLimited(5)],
    ['timeout', new LLMProviderError('timeout', 'TIMEOUT')],
    ['network', new LLMProviderError('down', 'NETWORK_ERROR')],
    ['server error', new LLMProviderError('HTTP 503', 'HTTP_ERROR', 503)],
    ['bad key', new LLMProviderError('HTTP 401', 'HTTP_ERROR', 401)],
    ['unparseable tool call', new LLMProviderError('HTTP 400', 'TOOL_CALL_FAILED', 400)],
    ['missing key', new LLMProviderError('no key', 'NOT_CONFIGURED')]
  ])('fails over to the next provider on %s', async (_name, err) => {
    const a = new FakeProvider('Groq/a', [err]);
    const b = new FakeProvider('Gemini/b', ['from b']);
    const res = await make([a, b]).chat([{ role: 'user', content: 'hi' }]);
    expect(res.content).toBe('from b');
    expect(logs.join('\n')).toContain('trying Gemini/b');
    expect(logs.join('\n')).toContain('served by fallback Gemini/b');
  });

  it('skips a rate-limited provider until its retry-after has passed', async () => {
    const a = new FakeProvider('Groq/a', [rateLimited(30), 'a again']);
    const b = new FakeProvider('Gemini/b', ['b1', 'b2']);
    const chain = make([a, b]);

    expect(await chain.generateText('s', 'u')).toBe('b1');
    clock += 10_000; // 10 s later: Groq still cooling down
    expect(await chain.generateText('s', 'u')).toBe('b2');
    expect(a.calls).toBe(1);

    clock += 25_000; // 35 s after the 429: Groq is tried again
    expect(await chain.generateText('s', 'u')).toBe('a again');
  });

  it('skips a provider with a rejected key (401/403) for 5 minutes', async () => {
    const a = new FakeProvider('Groq/a', [new LLMProviderError('HTTP 401', 'HTTP_ERROR', 401), 'a fixed']);
    const b = new FakeProvider('Gemini/b', ['b1', 'b2', 'b3']);
    const chain = make([a, b]);
    expect(await chain.generateText('s', 'u')).toBe('b1');
    clock += 60_000;
    expect(await chain.generateText('s', 'u')).toBe('b2');
    expect(a.calls).toBe(1); // not retried while cooling down
    clock += 5 * 60_000;
    expect(await chain.generateText('s', 'u')).toBe('a fixed');
  });

  it('when every provider is cooling down, reports the shortest wait', async () => {
    const chain = make([new FakeProvider('a', [rateLimited(40)]), new FakeProvider('b', [rateLimited(12)])]);
    await expect(chain.generateText('s', 'u')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    const err = await chain.generateText('s', 'u').catch((e) => e);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', retryAfterSec: 12 });
  });

  it('throws the last provider error when all fail', async () => {
    const chain = make([
      new FakeProvider('a', [new LLMProviderError('x', 'TIMEOUT')]),
      new FakeProvider('b', [new LLMProviderError('HTTP 500', 'HTTP_ERROR', 500)])
    ]);
    await expect(chain.generateText('s', 'u')).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 500 });
  });

  it('does not hide programming errors behind a failover', async () => {
    const b = new FakeProvider('b', ['never']);
    const chain = make([new FakeProvider('a', [new TypeError('bug')]), b]);
    await expect(chain.generateText('s', 'u')).rejects.toThrow(TypeError);
    expect(b.calls).toBe(0);
  });
});

describe('OpenAICompatibleAdapter presets', () => {
  const okFetch = () =>
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'One. Two.' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    ) as unknown as typeof fetch;

  it('Gemini posts to its OpenAI-compatible endpoint with a bearer key', async () => {
    const fetchImpl = okFetch();
    await new GeminiAdapter({ apiKey: 'AIza-test', model: 'gemini-3.5-flash-lite', fetchImpl }).generateText('s', 'u');
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe(`${GEMINI_OPENAI_BASE_URL}/chat/completions`);
    expect(init.headers.Authorization).toBe('Bearer AIza-test');
    expect(JSON.parse(init.body)).toMatchObject({ model: 'gemini-3.5-flash-lite' });
  });

  it('names the provider in errors, never the key', async () => {
    const err = await new GeminiAdapter({ apiKey: '' }).generateText('s', 'u').catch((e) => e);
    expect(err).toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(err.message).toContain('Gemini');
  });

  it('merges per-provider extra body fields and trims trailing slashes in the base URL', async () => {
    const fetchImpl = okFetch();
    const a = new OpenAICompatibleAdapter({
      name: 'X', baseUrl: 'https://example.test/v1/', apiKey: 'k', model: 'm', extraBody: { reasoning_effort: 'none' }, fetchImpl
    });
    expect(a.label).toBe('X/m');
    await a.generateText('s', 'u');
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe('https://example.test/v1/chat/completions');
    expect(JSON.parse(init.body).reasoning_effort).toBe('none');
  });
});

describe('buildProviderChain', () => {
  const quiet = { log: () => {} };

  it('builds providers in order', () => {
    const chain = buildProviderChain('groq:openai/gpt-oss-120b, groq:openai/gpt-oss-20b ,gemini:gemini-3.5-flash-lite', {
      groq: 'g', gemini: 'm'
    }, quiet);
    expect(chain.labels).toEqual(['Groq/openai/gpt-oss-120b', 'Groq/openai/gpt-oss-20b', 'Gemini/gemini-3.5-flash-lite']);
  });

  it('skips providers without a key, with a warning', () => {
    const logs: string[] = [];
    const chain = buildProviderChain('groq:qwen/qwen3.8-27b,gemini:gemini-3.5-flash-lite', { groq: 'g' }, { log: (m) => logs.push(m) });
    expect(chain.labels).toEqual(['Groq/qwen/qwen3.8-27b']);
    expect(logs[0]).toContain('GEMINI_API_KEY is not set');
  });

  it('uses the separate chat key for chat chains, and the main key otherwise', () => {
    const keys = { groq: 'summary-key', groqChat: 'chat-key' };
    const keyOf = (chain: unknown) => (chain as any).providers[0].apiKey;
    expect(keyOf(buildProviderChain('groq:m', keys, { ...quiet, purpose: 'chat' }))).toBe('chat-key');
    expect(keyOf(buildProviderChain('groq:m', keys, { ...quiet, purpose: 'summary' }))).toBe('summary-key');
    expect(keyOf(buildProviderChain('groq:m', { groq: 'only' }, { ...quiet, purpose: 'chat' }))).toBe('only');
  });

  it('keeps working with no keys at all (requests fail fast -> rule-based fallback)', async () => {
    const chain = buildProviderChain('groq:a,gemini:b', {}, quiet);
    await expect(chain.generateText('s', 'u')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });

  it.each([['openai:gpt-4o', 'Unknown LLM provider'], ['groq', 'Invalid LLM chain entry'], ['groq:', 'Invalid LLM chain entry']])(
    'rejects a bad spec %j',
    (spec, msg) => {
      expect(() => buildProviderChain(spec, { groq: 'g' }, quiet)).toThrow(msg);
    }
  );

  it('GroqAdapter keeps its per-model reasoning settings', () => {
    expect(new GroqAdapter({ apiKey: 'k', model: 'qwen/qwen3.8-27b' }).buildRequestBody('s', 'u')).toMatchObject({ reasoning_format: 'hidden' });
    expect(new GroqAdapter({ apiKey: 'k', model: 'openai/gpt-oss-120b' }).buildRequestBody('s', 'u')).toMatchObject({ reasoning_effort: 'low' });
  });
});

describe('provider-specific tool-call fields (Gemini thought_signature)', () => {
  const signature = { extra_content: { google: { thought_signature: 'sig-abc' } } };
  const geminiReply = {
    choices: [
      {
        message: {
          content: null,
          tool_calls: [{ id: 'g1', type: 'function', function: { name: 'lookup_stock', arguments: '{"symbol":"INFY"}' }, ...signature }]
        }
      }
    ]
  };
  const respond = (body: unknown) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

  it('keeps unknown tool-call fields from the response', async () => {
    const res = await new GeminiAdapter({ apiKey: 'k', fetchImpl: respond(geminiReply) }).chat([{ role: 'user', content: 'x' }]);
    expect(res.toolCalls).toEqual([{ id: 'g1', name: 'lookup_stock', arguments: '{"symbol":"INFY"}', providerExtras: signature }]);
  });

  const history = [
    { role: 'user' as const, content: 'INFY?' },
    {
      role: 'assistant' as const,
      content: null,
      toolCalls: [{ id: 'g1', name: 'lookup_stock', arguments: '{"symbol":"INFY"}', providerExtras: signature }]
    },
    { role: 'tool' as const, toolCallId: 'g1', content: '{"exists":true}' }
  ];

  it('Gemini sends the signature back with the tool result', () => {
    const body: any = new GeminiAdapter({ apiKey: 'k' }).buildChatRequestBody(history);
    expect(body.messages[1].tool_calls[0]).toEqual({
      extra_content: { google: { thought_signature: 'sig-abc' } },
      id: 'g1',
      type: 'function',
      function: { name: 'lookup_stock', arguments: '{"symbol":"INFY"}' }
    });
  });

  it('Groq never receives Gemini-only fields (safe when failover switches provider mid-conversation)', () => {
    const body: any = new GroqAdapter({ apiKey: 'k' }).buildChatRequestBody(history);
    expect(body.messages[1].tool_calls[0]).toEqual({
      id: 'g1',
      type: 'function',
      function: { name: 'lookup_stock', arguments: '{"symbol":"INFY"}' }
    });
  });
});
