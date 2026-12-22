import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promises as dns } from 'node:dns';
import { answerWithEvidence } from '../src/ai.js';
import { buildApp } from '../src/server.js';
import { pool } from '../src/db.js';
import { config } from '../src/config.js';
import { EMBEDDING_DIMENSIONS } from '../src/embedding.js';
import { createEmbeddingForProvider, createProvider, getProviderConfig } from '../src/providers.js';
import { encryptProviderKey } from '../src/security.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

function sessionCookie(response: { headers: Record<string, string | string[] | undefined> }) {
  const cookie = response.headers['set-cookie'];
  assert.ok(cookie);
  return Array.isArray(cookie)
    ? cookie.map((value) => value.split(';')[0]).join('; ')
    : cookie.split(';')[0];
}

async function register(app: Awaited<ReturnType<typeof buildApp>>, displayName: string) {
  const email = `${displayName.toLowerCase()}-${randomUUID()}@example.com`;
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'StrongPassword123', displayName }
  });
  assert.equal(response.statusCode, 201);
  return { id: response.json().user.id, email, cookie: sessionCookie(response), csrfToken: response.json().csrfToken as string };
}

test('saving and enabling a model reaches chat over HTTP and preserves local fallbacks', { skip: !enabled }, async t => {
  const app = await buildApp();
  const owner = await register(app, 'Chat');
  const original = { ...config };
  config.AI_PROVIDER = 'none';
  config.AI_BASE_URL = '';
  config.PROVIDER_ENCRYPTION_KEY = 'a'.repeat(64);
  const secret = randomUUID();
  const requests: Array<{ path?: string; authorized: boolean; model: string; prompt: string }> = [];
  let status = 200;
  let content = 'Blue [Evidence 1]';
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages } = JSON.parse(body);
    requests.push({
      path: request.url, authorized: request.headers.authorization === `Bearer ${secret}`,
      model, prompt: messages[1].content
    });
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(status === 200 ? { choices: [{ message: { content } }] } : { error: secret }));
  });
  t.after(async () => {
    server.close();
    Object.assign(config, original);
    await pool.query('DELETE FROM users WHERE id = $1', [owner.id]);
    await app.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
  const endpoint = '/api/v1/settings/providers';
  const save = async (model: string, enableProvider: boolean) => {
    const saved = await app.inject({
      method: 'PUT', url: `${endpoint}/openai-compatible`, headers,
      payload: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model, apiKey: secret, enableProvider }
    });
    assert.equal(saved.statusCode, 200);
    assert.ok(!saved.body.includes(secret));
  };
  const active = async () => {
    const response = await app.inject({ method: 'GET', url: `${endpoint}/active`, headers });
    assert.equal(response.statusCode, 200);
    assert.ok(!response.body.includes(secret));
    return response.json();
  };
  const question = 'chatfixture';
  const ask = async (view = 'all') => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/ai/ask', headers, payload: { question, view } });
    assert.equal(response.statusCode, 200);
    assert.ok(!response.body.includes(secret));
    return response.json();
  };
  for (const [privacyClass, body] of [['standard', 'Blue'], ['local_only', 'Confidential']]) {
    const item = await app.inject({ method: 'POST', url: '/api/v1/items', headers, payload: { title: question, body, privacyClass } });
    assert.equal(item.statusCode, 201);
  }
  assert.equal((await ask()).processing.localReason, 'not_configured');
  const incomplete = await app.inject({
    method: 'PUT', url: `${endpoint}/openai-compatible`, headers,
    payload: { model: 'fixture-model', enableProvider: true }
  });
  assert.equal(incomplete.statusCode, 200);
  assert.equal(incomplete.json().hasSavedPolicy, false);
  assert.equal((await active()).localReason, 'missing_key');
  assert.equal((await ask()).processing.localReason, 'missing_key');
  await save(' ', true);
  assert.equal((await active()).localReason, 'missing_model');
  await save('fixture-model', false);
  const localFirst = await ask();
  assert.equal(localFirst.processing.localReason, 'local_first');
  assert.equal(localFirst.processing.retrievedCount, 2);
  assert.equal(localFirst.processing.policyAllowedCount, 0);
  assert.equal(requests.length, 0);
  await save('fixture-model', true);
  const result = await ask();
  assert.equal(result.provider, 'openai-compatible');
  assert.equal(result.message.content, content);
  assert.deepEqual(result.message.citations.map((citation: { excerpt: string }) => citation.excerpt), ['Blue']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/v1/chat/completions');
  assert.equal(requests[0].model, 'fixture-model');
  assert.equal(requests[0].authorized, true);
  assert.match(requests[0].prompt, /chatfixture[\s\S]+Blue/);
  assert.doesNotMatch(requests[0].prompt, /Confidential/);
  assert.equal((await active()).model, 'fixture-model');
  assert.equal((await active()).localReason, null);
  assert.equal((await ask('favorites')).processing.localReason, 'no_evidence');
  assert.equal(requests.length, 1);
  for (const responseStatus of [503, 200]) {
    status = responseStatus;
    content = '  ';
    const fallback = await ask();
    assert.equal(fallback.provider, 'local-fallback');
    assert.equal(fallback.processing.localReason, status === 503 ? 'provider_error' : 'empty_response');
    assert.equal(fallback.processing.model, 'local-evidence-v1');
    assert.equal(fallback.processing.scope, 'all-matching-content');
    assert.equal(fallback.processing.retrievedCount, 2);
    assert.equal(fallback.processing.policyAllowedCount, 1);
    assert.equal(fallback.processing.excludedCount, 0);
    assert.equal(fallback.message.citations.length, 2);
    const history = await app.inject({ method: 'GET', url: `/api/v1/ai/conversations/${fallback.conversationId}`, headers });
    const reply = history.json().messages.find((message: { role: string }) => message.role === 'assistant');
    assert.deepEqual(reply.processingMetadata, fallback.processing);
  }
  config.PROVIDER_ENCRYPTION_KEY = 'b'.repeat(64);
  assert.equal((await ask()).processing.localReason, 'invalid_key');
  assert.equal((await active()).localReason, 'invalid_key');
  await save(' ', true);
  assert.equal((await active()).localReason, 'missing_model');
  assert.equal((await ask()).processing.localReason, 'missing_model');
  for (const [cloudAllowed, localFirst] of [[true, true], [false, false]]) {
    const privacy = await app.inject({
      method: 'PUT', url: '/api/v1/settings/privacy', headers,
      payload: { cloudAllowed, localFirst, cloudContentScope: 'standard_only', defaultPrivacyClass: 'standard' }
    });
    assert.equal(privacy.statusCode, 200);
    await save('fixture-model', true);
    assert.equal((await active()).localReason, localFirst ? 'local_first' : 'cloud_disabled');
    assert.equal((await ask()).provider, 'local');
  }
  assert.equal(requests.length, 3);
});

test('Chinese questions retrieve scoped evidence before applying model privacy rules', { skip: !enabled }, async t => {
  const app = await buildApp();
  const owner = await register(app, 'Questions');
  const other = await register(app, 'Other');
  t.after(async () => {
    await pool.query('DELETE FROM users WHERE id IN ($1, $2)', [owner.id, other.id]);
    await app.close();
  });
  const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
  const add = async (title: string, body: string, privacyClass = 'standard', account = owner) => {
    const result = await app.inject({
      method: 'POST', url: '/api/v1/items',
      headers: { cookie: account.cookie, 'x-csrf-token': account.csrfToken },
      payload: { title, body, privacyClass }
    });
    assert.equal(result.statusCode, 201);
    return result.json().item.id;
  };
  const target = await add('发布安排', '海棠项目定于五月二十日上线。');
  await add('其他项目', '兰花项目上线时间待定。');
  await add('海棠项目', '内部上线安排', 'local_only');
  await add('海棠项目', '其他用户的上线计划', 'standard', other);
  await add('银杏项目', '六月上线', 'sensitive');
  const plan = await add('海棠计划', '海棠计划的上线日期是2027年1月15日。');
  const saved = await app.inject({
    method: 'PUT', url: '/api/v1/settings/providers/custom', headers,
    payload: { baseUrl: 'http://127.0.0.1:11434', model: 'fixture-model', action: 'activate' }
  });
  assert.equal(saved.statusCode, 200);
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    prompts.push(JSON.parse(String(options.body)).messages[1].content);
    return Response.json({ choices: [{ message: { content: '合成回答 [Evidence 1]' } }] });
  });
  const ask = async (question: string, view = 'all') => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/ai/ask', headers, payload: { question, view } });
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  const question = '海棠项目的上线时间是什么时候？';
  for (const [query, view] of [
    [question, 'favorites'],
    ['紫藤项目的上线时间是什么时候？', 'all'],
    ['请总结一下我的笔记', 'all'],
    ['项目什么时候上线？', 'all']
  ]) {
    const missing = await ask(query, view);
    assert.equal(missing.processing.localReason, 'no_evidence');
    assert.equal(missing.processing.retrievedCount, 0);
    assert.equal(missing.processing.policyAllowedCount, 0);
    assert.equal(missing.processing.model, 'local-evidence-v1');
    assert.match(missing.message.content, /笔记中的关键词/);
    assert.equal(missing.evidenceSufficient, false);
    assert.deepEqual(missing.message.citations, []);
  }
  assert.equal(prompts.length, 0);
  for (const query of ['海棠项目', question]) {
    const answer = await ask(query);
    assert.equal(answer.provider, 'custom', JSON.stringify(answer.processing));
    assert.equal(answer.processing.retrievedCount, 2);
    assert.equal(answer.processing.policyAllowedCount, 1);
    assert.equal(answer.processing.excludedCount, 1);
    assert.deepEqual(answer.message.citations.map((citation: { itemId: string }) => citation.itemId), [target]);
    const prompt = prompts.at(-1);
    assert.ok(prompt && prompt.includes(query));
    assert.match(prompt, /五月二十日/);
    assert.doesNotMatch(prompt, /兰花|内部|其他用户|海棠计划/);
  }
  for (const query of ['海棠计划什么时候上线？', '请问海棠计划的上线时间是什么时候？']) {
    const natural = await ask(query);
    assert.equal(natural.processing.channel, 'cloud');
    assert.equal(natural.processing.model, 'fixture-model');
    assert.equal(natural.processing.retrievedCount, 1);
    assert.equal(natural.processing.policyAllowedCount, 1);
    assert.equal(natural.processing.excludedCount, 0);
    assert.equal(natural.message.content, '合成回答 [Evidence 1]');
    assert.deepEqual(natural.message.citations.map((citation: { itemId: string }) => citation.itemId), [plan]);
    assert.ok(prompts.at(-1)?.includes('2027年1月15日'));
  }
  const privateAnswer = await ask('银杏项目什么时候上线？');
  assert.equal(privateAnswer.processing.localReason, 'private_evidence');
  assert.equal(privateAnswer.processing.retrievedCount, 1);
  assert.equal(privateAnswer.processing.policyAllowedCount, 0);
  assert.equal(privateAnswer.processing.excludedCount, 0);
  assert.equal(privateAnswer.message.citations.length, 1);
  assert.equal(prompts.length, 4);
});

async function chatFixture(t: test.TestContext) {
  const app = await buildApp();
  const owner = await register(app, 'Identifiers');
  const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
  const prompts: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    prompts.push(JSON.parse(body).messages[1].content);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content: '回答 [Evidence 1]' } }] }));
  });
  t.after(async () => {
    server.close();
    await pool.query('DELETE FROM users WHERE id = $1', [owner.id]);
    await app.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const post = async (url: string, payload: object) => {
    const result = await app.inject({ method: 'POST', url, headers, payload });
    assert.ok(result.statusCode < 300, result.body);
    return result.json();
  };
  const add = async (title: string, body: string, privacyClass = 'standard'): Promise<string> => {
    const result = await post('/api/v1/items', { title, body, privacyClass });
    return result.item.id;
  };
  const saved = await app.inject({
    method: 'PUT', url: '/api/v1/settings/providers/custom', headers,
    payload: { baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture-model', action: 'activate' }
  });
  assert.equal(saved.statusCode, 200);
  const ask = (question: string, view = 'all') => post('/api/v1/ai/ask', { question, view });
  const evaluate = async (questions: string[]) => {
    const { setId } = await post('/api/v1/evaluations/sets/import', {
      name: randomUUID(), questions: questions.map(question => ({ question }))
    });
    const { runId } = await post('/api/v1/evaluations/runs', { setId });
    const detail = await app.inject({ method: 'GET', url: `/api/v1/evaluations/runs/${runId}`, headers });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().results.length, questions.length);
    return detail.json().results;
  };
  async function checkEvidence(question: string, expected: { id: string; body: string; position?: number }[]) {
    const before = prompts.length;
    const chat = await ask(question);
    const afterChat = prompts.length;
    const [evaluation] = await evaluate([question]);
    const calls = expected.length ? 1 : 0;
    assert.deepEqual([afterChat - before, prompts.length - afterChat], [calls, calls], question);
    const ids = expected.map(item => item.id).sort();
    assert.deepEqual(evaluation.retrievedItemIds.sort(), ids);
    const history = await app.inject({ method: 'GET', url: `/api/v1/ai/conversations/${chat.conversationId}`, headers });
    assert.equal(history.statusCode, 200);
    const saved = history.json().messages.find((message: { id: string }) => message.id === chat.message.id);
    for (const citations of [chat.message.citations, saved.citations, evaluation.citations]) {
      assert.deepEqual(citations.map((c: { itemId: string }) => c.itemId).sort(), ids);
      for (const item of expected) {
        const citation = citations.find((c: { itemId: string }) => c.itemId === item.id);
        assert.equal(citation.excerpt, item.body.slice(0, 360));
        if (citations !== evaluation.citations) assert.equal(citation.locator.position, item.position ?? 0);
      }
    }
    for (const prompt of prompts.slice(before)) {
      const bodies = [...prompt.matchAll(/content begins\n([\s\S]*?)\ncontent ends/g)].map(match => match[1]);
      assert.deepEqual(bodies.sort(), expected.map(item => item.body).sort());
    }
  }
  return { add, ask, evaluate, prompts, checkEvidence };
}

const taskStarters = ['我最近记录了哪些关键决策或待办？', 'What decisions or tasks have I recorded recently?'];

test('task starters require a decision or action in chat and evaluations', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  await add('机器学习', '决策树是一种分类算法。');
  await add('示例代码', 'const queue = [ ];');
  await add('物理', '物质的密度由质量和体积决定。');
  await add('Decision tree', 'Task scheduling algorithms and decision trees.');
  await add('空白', '- [ ]');
  for (const starter of taskStarters) await checkEvidence(starter, []);

  const expected = [];
  for (const body of ['我们决定下周二搬家。', '- [ ] 寄出合同', 'Decision: Launch in May.', 'TODO: Send the invitation.']) {
    expected.push({ id: await add('会议纪要', body), body });
  }
  for (const starter of taskStarters) await checkEvidence(starter, expected);
});

test('English installation questions keep language identifiers in chat and evaluations', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  const sharp = 'Installation instructions for Windows developers using Visual Studio with .NET and the SDK.';
  const sharpId = await add('C#', sharp);
  const question = 'How do I install C++?';
  await checkEvidence(question, []);
  const cpp = 'Install the GNU compiler toolchain.';
  const cppId = await add('C++', cpp);
  await checkEvidence(question, [{ id: cppId, body: cpp }]);
  await checkEvidence('How do I install C#?', [{ id: sharpId, body: sharp }]);
  await checkEvidence('How do I install C?', []);
});

test('late matches reach both the HTTP provider and citation previews in chat and evaluations', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  const weather = '今天阳光明媚，天气晴朗。'.repeat(360);
  const body = '待办：周五寄出合同。';
  const id = await add('日记', weather + body);
  for (const question of [...taskStarters, '寄出合同']) {
    await checkEvidence(question, [{ id, body, position: weather.length }]);
  }
  const design = '系统架构分为客户端和服务端。' + '详细说明。'.repeat(900);
  const designId = await add('设计', weather + design);
  await checkEvidence('帮我总结关于架构或技术选型的笔记', [
    { id: designId, body: design.slice(0, 4_000), position: weather.length }
  ]);
});

test('order excerpts use the entire identifier even after a longer order number', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  const prefix = '订单1234今天发货。\n' + Array.from({ length: 400 }, (_, i) => `订单${2200 + i}已发货。\n`).join('');
  const question = '订单123什么时候发货？';
  await add('其他发货记录', prefix.trimEnd());
  await checkEvidence(question, []);
  const body = '订单123明天发货。';
  const id = await add('发货记录', prefix + body);
  await checkEvidence(question, [{ id, body, position: 4412 }]);
});

test('English excerpts locate stemmed body matches when the identifier is in the title', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  const prefix = '今天阳光明媚，天气晴朗。'.repeat(360);
  const body = 'Installation instructions for Windows developers using Visual Studio with .NET and the SDK.';
  const id = await add('C#', prefix + body);
  await checkEvidence('How do I install C#?', [{ id, body, position: 4320 }]);
  const heading = 'C++ 📘\n' + prefix;
  const cpp = 'Installing a compiler on Linux.';
  const cppId = await add('C++', heading + cpp);
  await checkEvidence('How do I install C++?', [{ id: cppId, body: cpp, position: heading.length }]);
});

test('English excerpts stem ordinary words independently of exact identifiers', { skip: !enabled }, async t => {
  const { add, checkEvidence } = await chatFixture(t);
  const prefix = 'The C language predates this framework. ' + '今天阳光明媚，天气晴朗。'.repeat(360);
  const body = 'C# installation instructions for Windows developers using Visual Studio with .NET and the SDK.';
  const id = await add('C#', prefix + body);
  await checkEvidence('How do I install C#?', [{ id, body, position: 4360 }]);

  // "install" also occurs independently of the identifier and must still match "Installation".
  const instructions = 'Installation instructions for Linux.';
  const cliId = await add('install-cli', prefix + instructions);
  await checkEvidence('How do I install install-cli?', [{ id: cliId, body: instructions, position: 4360 }]);
});

test('a local hash collision cannot supply evidence or hide relevant notes', { skip: !enabled }, async t => {
  const { add, ask, evaluate, prompts } = await chatFixture(t);
  const question = '隐私探针什么时候上线？';
  await add('Chrome安装方法', '下载并安装浏览器。');
  const missing = await ask(question);
  assert.equal(prompts.length, 0);
  assert.equal(missing.processing.localReason, 'no_evidence');
  assert.deepEqual(missing.message.citations, []);
  for (const literal of ['%', '_', '-missing']) {
    assert.equal((await ask(literal)).processing.localReason, 'no_evidence');
  }
  const [empty] = await evaluate([question]);
  assert.deepEqual(empty.retrievedItemIds, []);
  assert.deepEqual(empty.citations, []);
  assert.equal(prompts.length, 0);

  const local = await add('隐私探针', 'LOCAL_ONLY_SENTINEL 隐私探针仅本机内容明天上线。', 'local_only');
  const sensitive = await add('隐私探针', 'SENSITIVE_SENTINEL 隐私探针敏感内容明天上线。', 'sensitive');
  const restricted = await ask(question);
  assert.equal(restricted.processing.localReason, 'private_evidence');
  assert.equal(restricted.processing.retrievedCount, 2);
  assert.equal(restricted.processing.policyAllowedCount, 0);
  assert.equal(prompts.length, 0);

  const standard = await add('隐私探针', '隐私探针标准内容明天上线。');
  assert.equal((await ask(question, 'favorites')).processing.localReason, 'no_evidence');
  assert.equal(prompts.length, 0);
  const answer = await ask(question);
  assert.equal(answer.processing.retrievedCount, 3);
  assert.equal(answer.processing.policyAllowedCount, 1);
  assert.equal(prompts.length, 1);
  assert.deepEqual(answer.message.citations.map((c: { itemId: string }) => c.itemId), [standard]);
  const [result] = await evaluate([question]);
  assert.deepEqual(new Set(result.retrievedItemIds), new Set([standard, sensitive, local]));
  assert.deepEqual(result.citations.map((c: { itemId: string }) => c.itemId), [standard]);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.match(prompt, /隐私探针标准内容明天上线/);
    assert.doesNotMatch(prompt, /Chrome|浏览器|SENTINEL/);
  }
});

test('starter questions need evidence for at least one of the requested topics', { skip: !enabled }, async t => {
  const { add, ask, prompts } = await chatFixture(t);
  const tasks = '我最近记录了哪些关键决策或待办？';
  const architecture = '帮我总结关于架构或技术选型的笔记';
  await add('示例', 'Redis');
  await add('生活', '今天下雨。');
  for (const question of [tasks, architecture]) {
    assert.equal((await ask(question)).processing.localReason, 'no_evidence');
  }
  assert.equal(prompts.length, 0);
  const todo = await add('会议纪要', '待办：周五寄出合同。');
  const design = await add('设计说明', '系统架构分为客户端和服务端。');
  for (const [question, id] of [
    [tasks, todo], [architecture, design],
    ['What decisions or tasks have I recorded recently?', todo],
    ['Summarize my notes on architecture and technology choices.', design]
  ]) {
    const result = await ask(question);
    assert.deepEqual(result.message.citations.map((c: { itemId: string }) => c.itemId), [id]);
    assert.doesNotMatch(prompts.at(-1)!, /Redis|下雨/);
  }
  assert.equal(prompts.length, 4);
});

test('Chinese Q&A and evaluations match complete identifiers and date questions over HTTP', { skip: !enabled }, async t => {
  const { add, ask, evaluate, prompts } = await chatFixture(t);
  const order = await add('订单1234', '明天发货。');
  await add('Email项目', '明天上线。');
  await add('Chrome', '安装步骤。');
  const projectQuestion = 'AI项目什么时候上线？';
  const cppQuestion = '请问C++怎么安装？';
  const misses = ['订单123什么时候发货？', projectQuestion, cppQuestion, '123', 'AI', 'ai'];
  for (const question of misses) {
    const result = await ask(question);
    assert.equal(prompts.length, 0, question);
    assert.equal(result.processing.localReason, 'no_evidence');
    assert.equal(result.processing.retrievedCount, 0);
    assert.deepEqual(result.message.citations, []);
  }

  const orderQuestion = '订单1234什么时候发货？';
  const results = await evaluate([...misses, orderQuestion]);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes(orderQuestion));
  assert.equal(results.length, misses.length + 1);
  assert.equal(results.filter((result: { abstained: boolean }) => result.abstained).length, misses.length);
  for (const result of results) {
    assert.deepEqual(result.retrievedItemIds, result.abstained ? [] : [order]);
    assert.deepEqual(result.citations.map((item: { itemId: string }) => item.itemId), result.retrievedItemIds);
  }

  // A full-text index can reduce both language names to the same lexeme.
  await add('C#', '请问C#怎么安装？');
  for (const query of [cppQuestion, 'C++']) {
    const wrongLanguage = await ask(query);
    assert.equal(prompts.length, 1);
    assert.deepEqual(wrongLanguage.message.citations, []);
  }

  const project = await add('AI项目', '五月上线。');
  const cpp = await add('C++', '安装步骤。');
  const plan = await add('海棠计划', '海棠计划的上线日期是2027年1月15日。');
  for (const [question, id] of [
    [orderQuestion, order], [projectQuestion, project], [cppQuestion, cpp],
    ['1234', order], ['AI', project], ['C++', cpp],
    ['海棠计划哪天上线？', plan], ['海棠计划几号上线？', plan], ['海棠计划什么时候会上线？', plan],
    ['海棠计划会在什么时候上线？', plan], ['海棠计划会在哪天上线？', plan]
  ]) {
    const before = prompts.length;
    const result = await ask(question);
    assert.equal(prompts.length, before + 1, question);
    assert.equal(result.processing.retrievedCount, 1);
    assert.equal(result.processing.policyAllowedCount, 1);
    assert.equal(result.processing.channel, 'cloud');
    assert.deepEqual(result.message.citations.map((item: { itemId: string }) => item.itemId), [id]);
    assert.ok(prompts[before].includes(question));
    assert.doesNotMatch(prompts[before], /Email项目|Chrome|C#/);
  }
});

test('an ask spanning activation never uses the saved-only endpoint with the new policy', { skip: !enabled }, async t => {
  const app = await buildApp();
  const owner = await register(app, 'Snapshot');
  t.after(async () => {
    await pool.query('DELETE FROM users WHERE id = $1', [owner.id]);
    await app.close();
  });
  const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
  const save = (model: string, action: 'activate' | 'save-only') => app.inject({
    method: 'PUT', url: '/api/v1/settings/providers/custom', headers,
    payload: { baseUrl: `http://127.0.0.1:11434/${model}`, model, action }
  });
  const question = 'snapshotfixture';
  const item = await app.inject({ method: 'POST', url: '/api/v1/items', headers, payload: { title: question, body: 'Blue' } });
  assert.equal(item.statusCode, 201);
  const ask = async () => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/ai/ask', headers, payload: { question } });
    assert.equal(response.statusCode, 200);
    return response.json().processing.model;
  };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ choices: [{ message: { content: 'Blue' } }] });
  });
  assert.equal((await save('old', 'save-only')).statusCode, 200);

  // Pause after the provider read. A separate privacy query would see the later commit.
  const query = pool.query.bind(pool);
  const activated = Promise.withResolvers<void>();
  let intercepted = false;
  const hook = t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    if (!intercepted && sql.includes('FROM provider_settings')) {
      intercepted = true;
      const snapshot = await query(sql, values);
      hook.mock.restore();
      try {
        assert.equal((await save('new', 'activate')).statusCode, 200);
      } finally {
        activated.resolve();
      }
      return snapshot;
    }
    if (intercepted && sql.includes('FROM privacy_policies')) await activated.promise;
    return query(sql, values);
  });
  assert.equal(await ask(), 'local-evidence-v1');
  assert.ok(intercepted);
  assert.deepEqual(calls, []);

  // A second tab still has the original save-only form, even for the same provider type.
  const stale = await save('stale', 'save-only');
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'provider_settings_changed');
  assert.equal(await ask(), 'new');
  assert.deepEqual(calls, ['http://127.0.0.1:11434/new/v1/chat/completions']);
});

test('provider settings and requests share endpoint rules and isolate account credentials', { skip: !enabled }, async t => {
  const app = await buildApp();
  const owner = await register(app, 'LAN');
  const original = { ...config };
  t.after(async () => {
    Object.assign(config, original);
    await pool.query('DELETE FROM users WHERE email = $1', [owner.email]);
    await app.close();
  });
  const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
  const url = '/api/v1/settings/providers';
  const list = () => app.inject({ method: 'GET', url, headers });
  const save = (provider: string, payload: object) =>
    app.inject({ method: 'PUT', url: `${url}/${provider}`, headers, payload });
  const root = 'http://192.168.31.2:11434';
  config.AI_PROVIDER = 'ollama';
  config.AI_BASE_URL = root;
  config.AI_API_KEY = 'server-secret';
  config.AI_MODEL = 'qwen4:latest';
  config.OLLAMA_ALLOWED_HOSTS = '';
  config.PROVIDER_ENCRYPTION_KEY = 'a'.repeat(64);
  assert.deepEqual((await list()).json(), {
    providers: [], serverDefault: { provider: 'ollama', model: 'qwen4:latest', baseUrl: root }
  });
  assert.equal((await getProviderConfig(owner.id)).apiKey, 'server-secret');
  config.AI_BASE_URL = 'https://user:password@example.org/private-path?key=server-secret';
  assert.equal((await list()).json().serverDefault.baseUrl, null);
  config.AI_BASE_URL = root;
  const requests = t.mock.method(globalThis, 'fetch', async (target: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error');
    if (target.endsWith('/embeddings')) return Response.json({ data: [{ embedding: [1] }] });
    return Response.json({ choices: [{ message: { content: 'answer' } }] });
  });
  async function checkSavedProvider(provider: string, baseUrl: string, prefix: string, secret?: string) {
    const settings = await list();
    assert.doesNotMatch(settings.body, /server-secret|account-secret|ollama-secret/);
    assert.equal(settings.json().serverDefault, null);
    assert.equal(settings.json().providers[0].baseUrl, baseUrl);
    const active = await getProviderConfig(owner.id);
    assert.equal(active.provider, provider);
    assert.equal(active.apiKey, secret ?? null);
    const adapter = createProvider(active);
    assert.equal(await adapter.chat([], 'chat'), 'answer');
    assert.deepEqual((await adapter.embed('text', 'embed', '1')).vector, [1]);
    const calls = requests.mock.calls.slice(-2);
    assert.deepEqual(calls.map(call => call.arguments[0]), [`${prefix}/v1/chat/completions`, `${prefix}/v1/embeddings`]);
    assert.equal(new Headers(calls[0].arguments[1]?.headers).get('authorization'), secret ? `Bearer ${secret}` : null);
    return adapter;
  }

  for (const provider of ['openai-compatible', 'custom']) {
    const saved = await save(provider, { baseUrl: root, model: 'chat', embeddingModel: 'embed', apiKey: 'account-secret' });
    assert.equal(saved.statusCode, 200);
    assert.equal((await save(provider, { baseUrl: root, model: 'chat' })).statusCode, 200);
    await checkSavedProvider(provider, root, root, 'account-secret');
    assert.equal((await getProviderConfig(owner.id)).embeddingModel, 'embed');
    assert.equal((await createEmbeddingForProvider(owner.id, 'private', 'local_only')).channel, 'local');

    const prefix = 'https://other.internal:8443/proxy';
    const baseUrl = `${prefix}/v1/`;
    const changed = await save(provider, { baseUrl, model: 'chat' });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().provider.hasApiKey, false);
    await checkSavedProvider(provider, baseUrl, prefix);
  }
  assert.equal(requests.mock.callCount(), 8);

  config.OLLAMA_ALLOWED_HOSTS = '*';
  for (const provider of ['openai-compatible', 'custom', 'ollama']) {
    for (const baseUrl of ['ftp://nas.local', 'http://user:password@nas.local', 'http://nas.local?key=secret']) {
      const invalid = await save(provider, { baseUrl });
      assert.equal(invalid.statusCode, 400);
      assert.equal(invalid.json().error.details.reason, 'invalid_url');
    }
  }
  for (const { baseUrl, prefix, apiKey } of [
    { baseUrl: root, prefix: root, apiKey: 'ollama-secret' },
    { baseUrl: 'https://other.internal/proxy/v1/', prefix: 'https://other.internal/proxy', apiKey: undefined }
  ]) {
    const saved = await save('ollama', { baseUrl, model: 'chat', apiKey });
    assert.equal(saved.statusCode, 200);
    const adapter = await checkSavedProvider('ollama', baseUrl, prefix, apiKey);

    config.OLLAMA_ALLOWED_HOSTS = 'other-host';
    assert.equal((await save('ollama', { baseUrl })).statusCode, 400);
    await assert.rejects(adapter.chat([], 'chat'), { details: { reason: 'ollama_host' } });
    config.OLLAMA_ALLOWED_HOSTS = '*';
  }
  assert.equal(requests.mock.callCount(), 12);
  assert.equal((await save('none', {})).statusCode, 200);
  assert.equal((await list()).json().serverDefault, null);
  const local = await getProviderConfig(owner.id);
  assert.equal(local.provider, 'none');
  assert.equal(local.baseUrl, null);
  assert.equal(local.apiKey, null);
});

for (const provider of ['openai-compatible', 'anthropic'] as const) {
  test(`${provider} keeps the hidden gateway for legacy rows and model-only saves`, { skip: !enabled }, async t => {
    const app = await buildApp();
    const owner = await register(app, 'Gateway');
    const original = { ...config };
    t.after(async () => {
      Object.assign(config, original);
      await pool.query('DELETE FROM users WHERE id = $1', [owner.id]);
      await app.close();
    });
    const gateway = 'https://models.example.com/private-gateway';
    config.AI_PROVIDER = provider;
    config.AI_BASE_URL = `${gateway}/v1/`;
    config.AI_MODEL = 'server-model';
    config.AI_API_KEY = 'server-secret';
    config.PROVIDER_ENCRYPTION_KEY = 'b'.repeat(64);
    const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
    const url = '/api/v1/settings/providers';
    const list = () => app.inject({ method: 'GET', url, headers });
    const saveModel = () => app.inject({
      method: 'PUT', url: `${url}/${provider}`, headers, payload: { model: 'edited-model' }
    });
    const policy = await app.inject({
      method: 'PUT', url: '/api/v1/settings/privacy', headers,
      payload: { cloudAllowed: true, localFirst: false, cloudContentScope: 'standard_only', defaultPrivacyClass: 'standard' }
    });
    assert.equal(policy.statusCode, 200);
    t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }]);
    const calls: Array<{ target: string; key: string | null; model: string }> = [];
    t.mock.method(globalThis, 'fetch', async (target: string, options: RequestInit) => {
      const requestHeaders = new Headers(options.headers);
      const key = requestHeaders.get('authorization') ?? requestHeaders.get('x-api-key');
      calls.push({ target, key, model: JSON.parse(String(options.body)).model });
      if (target.endsWith('/embeddings')) return Response.json({ data: [{ embedding: [1] }] });
      if (target.endsWith('/messages')) return Response.json({ content: [{ text: 'answer' }] });
      return Response.json({ choices: [{ message: { content: 'answer' } }] });
    });
    const ask = () => answerWithEvidence(owner.id, 'fixture', [
      { id: 'item', title: 'fixture', body: 'text', privacyClass: 'standard' }
    ]);
    const embed = () => createEmbeddingForProvider(owner.id, 'text', 'standard');
    const chatTarget = `${gateway}/v1/${provider === 'anthropic' ? 'messages' : 'chat/completions'}`;
    const key = provider === 'anthropic' ? 'account-key' : 'Bearer account-key';
    const hidden = /private-gateway|server-secret|account-key/;
    const defaults = await list();
    assert.equal(defaults.json().serverDefault.baseUrl, null);
    assert.doesNotMatch(defaults.body, hidden);

    // Before the upgrade a missing account URL meant the configured gateway.
    await pool.query(
      `INSERT INTO provider_settings (owner_id, provider, model, encrypted_api_key, embedding_model, is_default)
       VALUES ($1, $2, 'old-model', $3, 'embed', true)`, [owner.id, provider, encryptProviderKey('account-key')]
    );
    for (const model of ['old-model', 'edited-model']) {
      if (model === 'edited-model') {
        const saved = await saveModel();
        assert.equal(saved.statusCode, 200);
        assert.doesNotMatch(saved.body, hidden);
      }
      assert.doesNotMatch((await list()).body, hidden);
      assert.equal((await ask()).provider, provider);
      assert.deepEqual(calls.shift(), { target: chatTarget, key, model });
      if (provider === 'openai-compatible') {
        assert.equal((await embed()).channel, 'cloud');
        assert.deepEqual(calls.shift(), { target: `${gateway}/v1/embeddings`, key, model: 'embed' });
      }
    }

    const lanGateway = 'http://192.168.31.2:11434/private-gateway';
    config.AI_BASE_URL = lanGateway;
    if (provider === 'openai-compatible') {
      const saved = await saveModel();
      assert.equal(saved.statusCode, 200);
      assert.doesNotMatch(saved.body, hidden);
      assert.equal((await ask()).provider, provider);
      assert.deepEqual(calls.shift(), { target: `${lanGateway}/v1/chat/completions`, key, model: 'edited-model' });
      assert.equal((await embed()).channel, 'cloud');
      assert.deepEqual(calls.shift(), { target: `${lanGateway}/v1/embeddings`, key, model: 'embed' });
    } else {
      assert.equal((await saveModel()).statusCode, 400);
      assert.equal((await ask()).provider, 'local-fallback');
      assert.equal((await embed()).channel, 'local');
    }
    assert.deepEqual(calls, []);

    config.AI_BASE_URL = gateway;
    config.AI_PROVIDER = provider === 'anthropic' ? 'openai-compatible' : 'anthropic';
    const ambiguous = await saveModel();
    assert.equal(ambiguous.statusCode, 400);
    assert.equal(ambiguous.json().error.details.reason, 'endpoint_required');
    assert.equal((await ask()).provider, 'local-fallback');
    assert.equal((await embed()).channel, 'local');
    assert.deepEqual(calls, []);

    // A fresh account can edit just the model without inheriting the server key.
    config.AI_PROVIDER = provider;
    await pool.query('DELETE FROM provider_settings WHERE owner_id = $1', [owner.id]);
    const saved = await saveModel();
    assert.equal(saved.statusCode, 200);
    assert.doesNotMatch(saved.body, hidden);
    assert.doesNotMatch((await list()).body, hidden);
    assert.equal((await getProviderConfig(owner.id)).apiKey, null);
    assert.equal((await ask()).provider, provider);
    assert.deepEqual(calls.shift(), { target: chatTarget, model: 'edited-model', key: provider === 'anthropic' ? '' : null });
    if (provider === 'openai-compatible') {
      const adapter = createProvider(await getProviderConfig(owner.id));
      await adapter.embed('text', 'embed', '1');
      assert.deepEqual(calls.shift(), { target: `${gateway}/v1/embeddings`, key: null, model: 'embed' });
    }
    assert.deepEqual(calls, []);
  });
}

for (const cloudContentScope of ['standard_only', 'all']) {
  test(`indexing, Q&A and evaluations respect ${cloudContentScope}`, { skip: !enabled }, async (t) => {
    const app = await buildApp();
    const owner = await register(app, 'Privacy');
    const headers = { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken };
    const previousHosts = config.OLLAMA_ALLOWED_HOSTS;
    config.OLLAMA_ALLOWED_HOSTS = '*';
    t.after(async () => {
      config.OLLAMA_ALLOWED_HOSTS = previousHosts;
      await pool.query('DELETE FROM users WHERE email = $1', [owner.email]);
      await app.close();
    });

    const prompts: string[] = [];
    const embeddings: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      if (url.endsWith('/embeddings')) {
        embeddings.push(request.input);
        return Response.json({ data: [{ embedding: Array(EMBEDDING_DIMENSIONS).fill(1) }] });
      }
      prompts.push(JSON.stringify(request.messages));
      return Response.json({ choices: [{ message: { content: 'Mock answer' } }] });
    });
    const provider = await app.inject({
      method: 'PUT', url: '/api/v1/settings/providers/ollama', headers,
      payload: { baseUrl: 'http://127.0.0.1:11434', model: 'chat', embeddingModel: 'embed' }
    });
    assert.equal(provider.statusCode, 200);
    const setPolicy = async (cloudAllowed: boolean, localFirst: boolean) => {
      const response = await app.inject({
        method: 'PUT', url: '/api/v1/settings/privacy', headers,
        payload: { cloudAllowed, localFirst, cloudContentScope, defaultPrivacyClass: 'standard' }
      });
      assert.equal(response.statusCode, 200);
    };
    await setPolicy(true, false);
    const question = 'privacyfixture';
    const classes = ['standard', 'sensitive', 'local_only'];
    const allowed = cloudContentScope === 'all' ? ['standard', 'sensitive'] : ['standard'];
    const ids = new Map<string, string>();
    for (const privacyClass of classes) {
      const item = await app.inject({
        method: 'POST', url: '/api/v1/items', headers,
        payload: { title: question, body: `excerpt-${privacyClass}`, privacyClass }
      });
      assert.equal(item.statusCode, 201);
      ids.set(privacyClass, item.json().item.id);
    }
    const imported = await app.inject({
      method: 'POST', url: '/api/v1/evaluations/sets/import', headers,
      payload: { name: 'Privacy', questions: [{ question, expectedItemIds: [ids.get('local_only')] }] }
    });
    assert.equal(imported.statusCode, 201);
    const evaluate = () => app.inject({
      method: 'POST', url: '/api/v1/evaluations/runs', headers, payload: { setId: imported.json().setId }
    });
    const ask = await app.inject({ method: 'POST', url: '/api/v1/ai/ask', headers, payload: { question } });
    assert.equal(ask.statusCode, 200);
    const run = await evaluate();
    assert.equal(run.statusCode, 200);
    assert.equal(prompts.length, 2);
    for (const prompt of prompts) {
      for (const privacyClass of classes) {
        assert.equal(prompt.includes(`excerpt-${privacyClass}`), allowed.includes(privacyClass), prompt);
      }
    }
    assert.deepEqual(embeddings, allowed.map((name) => `${question}\nexcerpt-${name}`));
    const detail = await app.inject({
      method: 'GET', url: `/api/v1/evaluations/runs/${run.json().runId}`, headers
    });
    const result = detail.json().results[0];
    assert.equal(Number(result.recallAt10), 1);
    assert.equal(result.citationCorrect, false);
    const allowedIds = new Set(allowed.map((name) => ids.get(name)));
    for (const citations of [ask.json().message.citations, result.citations]) {
      const citedIds = citations.map((citation: { itemId: string }) => citation.itemId);
      assert.deepEqual(new Set(citedIds), allowedIds);
    }

    for (const [cloudAllowed, localFirst] of [[false, false], [true, true]]) {
      await setPolicy(cloudAllowed, localFirst);
      const update = await app.inject({
        method: 'PATCH', url: `/api/v1/items/${ids.get('standard')}`, headers, payload: { body: 'private edit' }
      });
      assert.equal(update.statusCode, 200);
      const local = await evaluate();
      assert.equal(local.statusCode, 200);
      assert.equal(local.json().metrics.citationAccuracy, 1);
      assert.equal(prompts.length, 2);
      assert.equal(embeddings.length, allowed.length);
    }

    await setPolicy(true, false);
    for (const name of allowed) {
      const update = await app.inject({
        method: 'PATCH', url: `/api/v1/items/${ids.get(name)}`, headers, payload: { privacyClass: 'local_only' }
      });
      assert.equal(update.statusCode, 200);
    }
    const localOnly = await app.inject({ method: 'POST', url: '/api/v1/ai/ask', headers, payload: { question } });
    assert.equal(localOnly.json().processing.channel, 'local');
    assert.equal(localOnly.json().processing.localReason, 'private_evidence');
    assert.equal((await evaluate()).statusCode, 200);
    assert.equal(prompts.length, 2);
    assert.equal(embeddings.length, allowed.length);
  });
}

test('privacy, API token scopes and sharing boundaries are enforceable', { skip: !enabled }, async () => {
  const app = await buildApp();
  const owner = await register(app, 'Owner');
  const recipient = await register(app, 'Recipient');

  try {
    const provider = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/providers/openai-compatible',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {
        model: 'chat-model',
        embeddingModel: 'embedding-model',
        embeddingVersion: '2026-01',
        apiKey: 'provider-secret-that-must-not-leak',
        isDefault: true
      }
    });
    assert.equal(provider.statusCode, 200);
    assert.equal(provider.json().provider.hasApiKey, true);
    assert.doesNotMatch(provider.body, /provider-secret-that-must-not-leak/);

    const providerList = await app.inject({
      method: 'GET',
      url: '/api/v1/settings/providers',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken }
    });
    assert.equal(providerList.statusCode, 200);
    assert.doesNotMatch(providerList.body, /provider-secret-that-must-not-leak/);

    const policy = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/privacy',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {
        cloudAllowed: false,
        localFirst: false,
        cloudContentScope: 'standard_only',
        defaultPrivacyClass: 'local_only'
      }
    });
    assert.equal(policy.statusCode, 200);

    const item = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { title: 'Sensitive note', body: 'Private evidence', privacyClass: 'local_only' }
    });
    assert.equal(item.statusCode, 201);
    const itemId = item.json().item.id;

    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/ask',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { question: 'What is in the note?', view: 'all' }
    });
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.json().processing.channel, 'local');
    assert.equal(answer.json().processing.cloudAllowed, false);
    assert.equal(answer.json().message.processingMetadata.channel, 'local');

    const tokenResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-tokens',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { name: 'Read-only integration', scopes: ['items:read'] }
    });
    assert.equal(tokenResponse.statusCode, 201);
    const token = tokenResponse.json().token;
    assert.match(token, /^md_[a-f0-9]{64}$/);

    const tokenRead = await app.inject({
      method: 'GET',
      url: '/api/v1/items?view=all',
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(tokenRead.statusCode, 200);

    const tokenWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { authorization: `Bearer ${token}` },
      payload: { body: 'Should be rejected' }
    });
    assert.equal(tokenWrite.statusCode, 403);

    const sharingState = await app.inject({
      method: 'GET',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie }
    });
    assert.equal(sharingState.statusCode, 200);
    assert.equal(sharingState.json().enabled, false);

    const share = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {}
    });
    assert.equal(share.statusCode, 201);
    const shareUrl = share.json().share.shareUrl as string;
    const shareToken = shareUrl.split('/').pop();
    assert.match(shareToken, /^mds_[a-f0-9]{64}$/);

    const publicRead = await app.inject({ method: 'GET', url: `/api/v1/public/shares/${shareToken}` });
    assert.equal(publicRead.statusCode, 200);
    assert.equal(publicRead.json().share.id, itemId);
    assert.equal(publicRead.json().share.title, 'Sensitive note');
    assert.equal(publicRead.json().share.ownerEmail, undefined);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken }
    });
    assert.equal(revoked.statusCode, 204);
    const revokedRead = await app.inject({ method: 'GET', url: `/api/v1/public/shares/${shareToken}` });
    assert.equal(revokedRead.statusCode, 404);

    const privateShare = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/shares`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { granteeEmail: recipient.email, permission: 'read' }
    });
    assert.equal(privateShare.statusCode, 201);

    const recipientItems = await app.inject({
      method: 'GET',
      url: '/api/v1/shared-items',
      headers: { cookie: recipient.cookie }
    });
    assert.equal(recipientItems.statusCode, 200);
    assert.equal(recipientItems.json().items[0].id, itemId);
    assert.equal(recipientItems.json().items[0].ownerEmail, owner.email);

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/account',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { password: 'StrongPassword123', confirmEmail: owner.email }
    });
    assert.equal(deleted.statusCode, 204);

    const afterDelete = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: owner.cookie }
    });
    assert.equal(afterDelete.statusCode, 401);

    const deletedUser = await pool.query(
      `SELECT count(*)::int AS count FROM users WHERE email = $1`,
      [owner.email]
    );
    assert.equal(deletedUser.rows[0].count, 0);
  } finally {
    await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [owner.email, recipient.email]);
    await app.close();
  }
});
