import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { Agent } from 'undici';
import type { ProviderConfig } from '../src/providers.js';

test('provider requests use the configured deadline and a fresh signal per call', async (t) => {
  // Load the provider with the same environment the API receives at startup.
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, AI_REQUEST_TIMEOUT_SECONDS: '600', OLLAMA_ALLOWED_HOSTS: '127.0.0.1' };
  const { createProvider } = await import('../src/providers.js');
  const setting: ProviderConfig = {
    provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: null,
    chatModel: 'chat', embeddingModel: 'embed', embeddingVersion: '1', embeddingDimensions: 1,
    rerankerModel: null, ocrModel: null, transcribeModel: null
  };
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/embeddings')) return Response.json({ data: [{ embedding: [1] }] });
    if (url.endsWith('/messages')) return Response.json({ content: [{ text: 'answer' }] });
    return Response.json({ choices: [{ message: { content: 'answer' } }] });
  });

  const ollama = createProvider(setting);
  assert.equal(await ollama.chat([], 'chat'), 'answer');
  assert.deepEqual((await ollama.embed('text', 'embed', '1')).vector, [1]);
  const anthropic = createProvider({ ...setting, provider: 'anthropic', baseUrl: 'https://1.1.1.1/v1/' });
  assert.equal(await anthropic.chat([], 'chat'), 'answer');

  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]), [
    'http://127.0.0.1:11434/v1/chat/completions',
    'http://127.0.0.1:11434/v1/embeddings',
    'https://1.1.1.1/v1/messages'
  ]);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [600_000, 600_000, 600_000]);
  for (const [index, call] of requests.mock.calls.entries()) {
    const options = call.arguments[1];
    assert.ok(options && 'dispatcher' in options && options.dispatcher instanceof Agent);
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, timeout.mock.calls[index].result);
  }
});

test('compatible providers and wildcard Ollama reject redirects with a prompt or key', async t => {
  const { createProvider } = await import('../src/providers.js');
  const { config } = await import('../src/config.js');
  const previous = config.OLLAMA_ALLOWED_HOSTS;
  config.OLLAMA_ALLOWED_HOSTS = '*';
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    if (request.url !== '/redirected') {
      response.writeHead(307, { location: '/redirected' });
    }
    response.end('{}');
  });
  t.after(() => {
    config.OLLAMA_ALLOWED_HOSTS = previous;
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  for (const provider of ['ollama', 'openai-compatible', 'custom'] as const) {
    const adapter = createProvider({
      provider, baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test-key',
      chatModel: 'chat', embeddingModel: 'embed', embeddingVersion: '1', embeddingDimensions: 1,
      rerankerModel: null, ocrModel: null, transcribeModel: null
    });
    await assert.rejects(adapter.chat([{ role: 'user', content: 'test' }], 'chat'), TypeError);
    await assert.rejects(adapter.embed('text', 'embed', '1'), TypeError);
    assert.deepEqual(paths.splice(0), ['/v1/chat/completions', '/v1/embeddings']);
  }
});
