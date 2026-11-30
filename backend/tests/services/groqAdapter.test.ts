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
