import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { pool } from '../src/db.js';
import { buildApp } from '../src/server.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

test('memory migration preserves existing notes and cascades on account deletion', { skip: !enabled }, async () => {
  const migrations = new URL('../../../db/migrations/', import.meta.url);
  const schema = `upgrade_${randomUUID().replaceAll('-', '')}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path TO ${schema}, public`);
    const files = (await readdir(migrations)).filter(name => /^00[1-4]_.*\.sql$/.test(name)).sort();
    for (const file of files) await client.query(await readFile(new URL(file, migrations), 'utf8'));
    const owner = await client.query(`INSERT INTO users(email, password_hash, display_name)
      VALUES ('upgrade@example.invalid', 'test', 'Upgrade') RETURNING id`);
    const params = [owner.rows[0].id];
    await client.query(`INSERT INTO knowledge_items(owner_id, body) VALUES ($1, 'existing')`, params);
    await client.query(await readFile(new URL('005_agent_memories.sql', migrations), 'utf8'));
    assert.deepEqual((await client.query('SELECT body FROM knowledge_items')).rows, [{ body: 'existing' }]);
    assert.equal((await client.query('SELECT id FROM agent_memories')).rowCount, 0);
    await client.query(`INSERT INTO agent_memories(owner_id, content) VALUES ($1, 'example')`, params);
    await client.query('DELETE FROM users WHERE id = $1', params);
    assert.equal((await client.query('SELECT id FROM agent_memories')).rowCount, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('Streamable HTTP MCP tools enforce account, storage and token boundaries', { skip: !enabled }, async t => {
  const app = await buildApp();
  const url = new URL('/api/v1/mcp', await app.listen({ host: '127.0.0.1', port: 0 }));
  const emails: string[] = [];
  const clients: Client[] = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    await app.close();
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [emails]);
    await pool.end();
  });

  async function account() {
    const email = `mcp-${randomUUID()}@example.com`;
    emails.push(email);
    const registration = await app.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: { email, password: 'password1234' }
    });
    assert.equal(registration.statusCode, 201);
    const cookie = registration.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const session = { cookie, 'x-csrf-token': registration.json().csrfToken };
    async function issue(scopes: string[]) {
      const result = await app.inject({
        method: 'POST', url: '/api/v1/settings/api-tokens', headers: session, payload: { name: 'Test', scopes }
      });
      assert.equal(result.statusCode, 201);
      return { id: result.json().apiToken.id, authorization: `Bearer ${result.json().token}` };
    }
    const token = await issue(['mcp']);
    const client = new Client({ name: 'test', version: '1.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: token.authorization } }
    }));
    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const [{ text }] = result.content as { text: string }[];
      assert.ok(!result.isError, text);
      return JSON.parse(text);
    }
    async function denied(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true, name);
    }
    return { session, issue, token, client, call, denied, userId: registration.json().user.id };
  }

  const alice = await account();
  const bob = await account();
  const { tools } = await alice.client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'create_note', 'delete_memory', 'delete_note', 'get_memory', 'get_note', 'save_memory',
    'search_memories', 'search_notes', 'update_memory', 'update_note'
  ]);
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object');
  const regular = await alice.issue(['items:read', 'items:write', 'search:read']);
  const probe = (headers: Record<string, string>) => app.inject({
    method: 'POST', url: url.pathname, headers, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
  });
  assert.equal((await probe({})).statusCode, 401);
  assert.equal((await probe(alice.session)).statusCode, 401);
  assert.equal((await probe({ authorization: regular.authorization })).statusCode, 403);
  const authorization = alice.token.authorization;
  assert.equal((await probe({ authorization, origin: 'https://unrelated.example' })).statusCode, 403);
  const invalid = await app.inject({
    method: 'POST', url: url.pathname, headers: { authorization, accept: 'application/json, text/event-stream' },
    payload: { jsonrpc: '2.0', id: 1, method: 'unknown/method' }
  });
  assert.equal(invalid.json().error.code, -32601);
  const malformed = await app.inject({
    method: 'POST', url: url.pathname, headers: { authorization, 'content-type': 'application/json' }, payload: '{'
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().error.code, -32700);
  assert.equal((await app.inject({ url: url.pathname, headers: { authorization } })).statusCode, 405);
  assert.equal((await app.inject({ url: '/api/v1/items', headers: { authorization } })).statusCode, 401);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/v1/memories/search', headers: { authorization: regular.authorization }, payload: {}
  })).statusCode, 403);
  await alice.denied('save_memory', { content: '  ' });
  await alice.denied('save_memory', { content: 'data', ownerId: bob.userId });
  await alice.denied('search_notes', { limit: 51 });
  await alice.denied('search_memories', { offset: -1 });
  await alice.denied('get_note', { id: 'bad' });
  await alice.denied('unknown_tool', {});

  const link = await app.inject({
    method: 'POST', url: '/api/v1/items', headers: alice.session,
    payload: { type: 'link', body: 'link', sourceUrl: 'https://example.org' }
  });
  const linkId = { id: link.json().item.id };
  await alice.denied('get_note', linkId);
  await alice.denied('update_note', { ...linkId, body: 'not a note' });
  await alice.denied('delete_note', linkId);
  assert.deepEqual((await alice.call('search_notes')).notes, []);
  assert.equal((await app.inject({
    method: 'DELETE', url: `/api/v1/items/${linkId.id}`, headers: alice.session
  })).statusCode, 204);

  const note = await alice.call('create_note', { title: 'Original', body: 'noteMarker', contentFormat: 'markdown' });
  const memory = await alice.call('save_memory', { content: 'memoryMarker' });
  await alice.denied('update_note', note);
  await alice.call('update_note', { ...note, body: 'changed noteMarker' });
  const read = await alice.call('get_note', note);
  assert.equal(read.title, 'Original');
  assert.equal(read.body, 'changed noteMarker');
  assert.equal(read.contentFormat, 'markdown');
  const detail = await app.inject({ url: `/api/v1/items/${note.id}`, headers: alice.session });
  assert.equal(detail.json().revisions.length, 2);
  assert.equal(detail.json().item.indexStatus, 'indexed');
  const id = memory.id;
  await alice.call('update_memory', { id, content: 'changed memoryMarker 中文 %_' });
  assert.equal((await alice.call('get_memory', { id })).content, 'changed memoryMarker 中文 %_');
  assert.equal((await alice.call('search_memories', { q: 'MEMORYMarker 中文 %_' })).memories[0].id, id);
  assert.equal((await alice.call('search_notes', { q: 'noteMarker' })).notes[0].id, note.id);
  assert.deepEqual((await alice.call('search_memories', { q: 'noteMarker' })).memories, []);
  assert.deepEqual((await alice.call('search_notes')).notes.map((row: { id: string }) => row.id), [note.id]);
  await alice.denied('get_note', { id });
  await alice.denied('get_memory', note);
  const second = await alice.call('save_memory', { content: 'second' });
  const firstPage = await alice.call('search_memories', { limit: 1 });
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.memories[0].id, second.id);
  const nextPage = await alice.call('search_memories', { limit: 1, offset: 1 });
  assert.equal(nextPage.hasMore, false);
  assert.equal(nextPage.memories[0].id, id);
  await alice.call('delete_memory', { id: second.id });
  for (const operation of ['get', 'update', 'delete']) {
    await bob.denied(`${operation}_note`, operation === 'update' ? { ...note, body: 'other' } : note);
    await bob.denied(`${operation}_memory`, operation === 'update' ? { id, content: 'other' } : { id });
  }
  assert.deepEqual((await bob.call('search_notes')).notes, []);
  assert.deepEqual((await bob.call('search_memories')).memories, []);
  const webSearch = (headers: typeof alice.session) => app.inject({
    method: 'POST', url: '/api/v1/memories/search', headers, payload: {}
  });
  assert.equal((await webSearch(alice.session)).json().memories[0].id, id);
  assert.deepEqual((await webSearch(bob.session)).json().memories, []);
  assert.equal((await app.inject({
    method: 'DELETE', url: `/api/v1/memories/${id}`, headers: bob.session
  })).statusCode, 404);
  await alice.call('delete_note', note);
  await alice.denied('get_note', note);
  assert.deepEqual((await alice.call('search_notes', { q: 'noteMarker' })).notes, []);
  for (const path of ['/items?view=all', '/search?view=all&q=memoryMarker']) {
    const response = await app.inject({ url: `/api/v1${path}`, headers: alice.session });
    assert.deepEqual(response.json().items, []);
  }
  const answer = await app.inject({
    method: 'POST', url: '/api/v1/ai/ask', headers: alice.session, payload: { question: 'memoryMarker', view: 'all' }
  });
  assert.equal(answer.statusCode, 200, answer.body);
  assert.deepEqual(answer.json().message.citations, []);
  await alice.call('delete_memory', { id });
  await alice.denied('get_memory', { id });
  assert.deepEqual((await alice.call('search_memories', { q: 'memoryMarker' })).memories, []);
  const revoked = await app.inject({
    method: 'DELETE', url: `/api/v1/settings/api-tokens/${alice.token.id}`, headers: alice.session
  });
  assert.equal(revoked.statusCode, 204);
  assert.equal((await probe({ authorization })).statusCode, 401);
  await assert.rejects(alice.client.listTools());
});
