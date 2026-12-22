// Run against a disposable instance whose API shares this script's loopback interface.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const context = await browser.newContext({
  baseURL: process.env.SMOKE_BASE_URL ?? 'http://localhost:3000',
  locale: 'en', viewport: { width: 1280, height: 900 }, serviceWorkers: 'block'
});
context.setDefaultTimeout(8000);
const errors = [];
context.on('page', page => {
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.text() === 'Service Worker registration blocked by Playwright') return;
    if (message.text().includes('409') && message.location().url.endsWith('/settings/providers/custom')) return;
    if (['error', 'warning'].includes(message.type())) errors.push(message.text());
  });
});
const calls = [];
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  calls.push({ path: request.url, model: JSON.parse(body).model, privateText: body.includes('Private fixture') });
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: 'Blue [Evidence 1]' } }] }));
});
const email = `provider-${randomUUID()}@example.invalid`;
const password = randomUUID();
let headers;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const registration = await context.request.post('/api/v1/auth/register', {
    data: { email, password, displayName: 'Provider test' }
  });
  assert.equal(registration.status(), 201);
  headers = { 'x-csrf-token': (await registration.json()).csrfToken };
  const question = 'providerfixture';
  for (const [privacyClass, body] of [['standard', 'Blue'], ['local_only', 'Private fixture']]) {
    const item = await context.request.post('/api/v1/items', { headers, data: { title: question, body, privacyClass } });
    assert.equal(item.status(), 201);
  }
  const navigate = (page, name) => page.locator('.nav-item:visible').getByText(name, { exact: true }).first().click();
  async function openForm(model) {
    const page = await context.newPage();
    await page.goto('/');
    assert.match(await page.title(), /MemoDock/);
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    await navigate(page, 'Settings');
    await page.locator('select:has(option[value="custom"])').selectOption('custom');
    await page.getByLabel('Endpoint URL').fill(`${endpoint}/${model}`);
    await page.getByLabel('Model name').fill(model);
    await page.getByRole('button', { name: 'Save only' }).waitFor();
    return page;
  }
  async function save(page, name, status) {
    const [response] = await Promise.all([
      page.waitForResponse('**/settings/providers/custom'),
      page.getByRole('button', { name, exact: true }).click()
    ]);
    assert.equal(response.status(), status);
  }
  const chat = await openForm('Model-A');
  const other = await openForm('Model-B');
  await save(chat, 'Save and use model', 200);
  await save(other, 'Save only', 409);
  await other.getByText(/Privacy settings changed/).waitFor();
  await navigate(chat, 'AI Q&A');
  const pill = chat.locator('.provider-pill');
  await pill.getByText(/Model-A/).waitFor();
  await chat.locator('.chat-composer textarea').fill(question);
  await chat.locator('.chat-composer button').click();
  await chat.locator('.citation-card').waitFor();
  assert.deepEqual(calls, [{ path: '/Model-A/v1/chat/completions', model: 'Model-A', privateText: false }]);

  const changeModel = async model => {
    const result = await other.request.put('/api/v1/settings/providers/custom', {
      headers, data: { baseUrl: `${endpoint}/${model}`, model, action: 'update' }
    });
    assert.equal(result.status(), 200);
  };
  await changeModel('Model-B');
  await chat.bringToFront();
  await chat.evaluate(() => window.dispatchEvent(new Event('focus')));
  await pill.getByText(/Model-B/).waitFor();

  // Hold a refresh until the next chat has already fetched the newer settings.
  const activeUrl = '**/settings/providers/active';
  const pending = Promise.withResolvers();
  await chat.route(activeUrl, route => pending.resolve(route), { times: 1 });
  const timeout = setTimeout(() => pending.reject(new Error('No visibility refresh')), 8000);
  await chat.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const route = await pending.promise;
  clearTimeout(timeout);
  const response = await route.fetch();
  await changeModel('Model-C');
  await chat.getByRole('button', { name: 'New chat' }).click();
  await pill.getByText(/Model-C/).waitFor();
  await route.fulfill({ response });

  await chat.route('**/ai/conversations/*', async route => {
    const response = await route.fetch();
    const history = await response.json();
    const reply = history.messages.find(message => message.role === 'assistant');
    reply.processingMetadata = {
      channel: 'local', provider: 'local', model: 'Legacy-model', scope: 'policy-allowed-content', excludedCount: 1
    };
    await route.fulfill({ response, json: history });
  });
  await chat.setViewportSize({ width: 375, height: 812 });
  await chat.getByRole('button', { name: /Chat history/ }).click();
  await chat.locator('.ai-history-item').first().click();
  const trace = await chat.locator('.chat-trace-meta').innerText();
  assert.match(trace, /local-evidence-v1/);
  assert.doesNotMatch(trace, /Legacy-model/);
  assert.match(trace, /Allowed by policy/);
  assert.match(trace, /Excluded for privacy: 1/);
  assert.equal(await chat.locator('.citation-card small').innerText(), 'Blue');
  assert.match(await pill.innerText(), /Model-C/);
  assert.ok(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('PASS stale save, active endpoint, focus and new chat refresh, delayed response, legacy citations');
} finally {
  server.close();
  try {
    if (headers) {
      const cleanup = await context.request.delete('/api/v1/auth/account', { headers, data: { password, confirmEmail: email } });
      assert.equal(cleanup.status(), 204);
    }
  } finally {
    await browser.close();
  }
}
