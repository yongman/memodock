import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { pool } from '../src/db.js';
import { vectorLiteral } from '../src/embedding.js';
import { contentHash } from '../src/items.js';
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
    return { session, issue, token, ...await connect(token), userId: registration.json().user.id };
  }

  async function connect(token: { authorization: string }) {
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
      return (result.content as { text: string }[])[0].text;
    }
    return { client, call, denied };
  }

  const alice = await account();
  const bob = await account();
  const { tools } = await alice.client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'create_note', 'delete_memory', 'delete_note', 'get_memory', 'get_note', 'save_memory',
    'search_memories', 'search_notes', 'update_memory', 'update_note'
  ]);
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object');
  await t.test('concurrent note patches preserve both edits and derived data', async () => {
    const other = await connect(await alice.issue(['mcp']));
    const { id } = await alice.call('create_note', { title: 'old title', body: 'old body', contentFormat: 'markdown' });
    try {
      await Promise.all([
        alice.call('update_note', { id, title: 'new title' }),
        other.call('update_note', { id, body: 'new body' })
      ]);
      const current = await alice.call('get_note', { id });
      assert.equal(current.title, 'new title');
      assert.equal(current.body, 'new body');
      const revisions = await pool.query(
        'SELECT title, body FROM item_revisions WHERE item_id = $1 ORDER BY revision_number', [id]
      );
      assert.equal(revisions.rowCount, 3);
      assert.deepEqual(revisions.rows[2], { title: current.title, body: current.body });
      const stored = await pool.query(
        `SELECT content_hash, embedding = $2::vector AS matches FROM knowledge_items WHERE id = $1`,
        [id, vectorLiteral(`${current.title}\n${current.body}`)]
      );
      assert.equal(stored.rows[0].content_hash, contentHash(current.title, current.body));
      assert.equal(stored.rows[0].matches, true);
      const events = await pool.query(
        `SELECT payload FROM sync_events WHERE entity_id = $1 AND operation = 'update'`, [id]
      );
      assert.equal(events.rowCount, 2);
      assert.ok(events.rows.some(({ payload }) => payload.title === current.title && payload.body === current.body));
      const patch = await app.inject({
        method: 'PATCH', url: `/api/v1/items/${id}`, headers: alice.session, payload: { body: 'REST edit' }
      });
      assert.equal(patch.statusCode, 200);
      assert.equal(patch.json().item.title, current.title);
      assert.equal(patch.json().item.contentFormat, 'markdown');
      assert.equal(patch.json().item.captureMethod, 'mcp');
    } finally {
      await alice.call('delete_note', { id });
    }
  });

  await t.test('web edits preserve a note expanded beyond 1 MiB by MCP', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/v1/items', headers: alice.session, payload: { title: 'Original', body: 'Short' }
    });
    assert.equal(created.statusCode, 201);
    const { id } = created.json().item;
    const url = `/api/v1/items/${id}`;
    const body = '中文笔记内容。'.repeat(50_000);
    try {
      await alice.call('update_note', { id, body });
      for (const text of [body, body + '📚']) {
        const patch = await app.inject({
          method: 'PATCH', url, headers: alice.session,
          payload: { title: 'Renamed', body: text, contentFormat: 'plain', privacyClass: 'standard' }
        });
        assert.equal(patch.statusCode, 200);
      }
      const detail = await app.inject({ url, headers: alice.session });
      const { item, revisions } = detail.json();
      assert.equal(item.title, 'Renamed');
      assert.ok(item.body === body + '📚');
      assert.deepEqual(revisions.map(({ title }: { title: string }) => title), [
        'Renamed', 'Renamed', 'Original', 'Original'
      ]);
      assert.ok(revisions[0].body === item.body && revisions[1].body === body);
      assert.ok(revisions[2].body === body && revisions[3].body === 'Short');
      const note = await alice.call('get_note', { id });
      assert.equal(note.title, item.title);
      assert.ok(note.body === item.body);
    } finally {
      await alice.call('delete_note', { id });
    }
  });

  await t.test('multibyte notes round trip at the declared create and update limits', async () => {
    const full = '中文笔记内容。'.repeat(50_000).padEnd(999_999, '文') + '📚';
    for (const name of ['create_note', 'update_note']) {
      const schema = tools.find(tool => tool.name === name)!.inputSchema;
      assert.equal((schema.properties?.body as { maxLength: number }).maxLength, 1_000_000);
    }
    const { id } = await alice.call('create_note', { body: full });
    try {
      assert.ok((await alice.call('get_note', { id })).body === full);
      const replacement = '📚' + '新'.repeat(999_999);
      await alice.call('update_note', { id, body: replacement });
      assert.ok((await alice.call('get_note', { id })).body === replacement);
      const oversized = full + '字';
      assert.match(await alice.denied('create_note', { body: oversized }), /1000000 Unicode code points/);
      assert.match(await alice.denied('update_note', { id, body: oversized }), /1000000 Unicode code points/);
      assert.ok((await alice.call('get_note', { id })).body === replacement);
      const tooLarge = await app.inject({
        method: 'POST', url: url.pathname,
        headers: { authorization: alice.token.authorization, 'content-type': 'application/json' },
        payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { padding: 'x'.repeat(12_065_536) } })
      });
      assert.equal(tooLarge.statusCode, 413);
      assert.match(tooLarge.json().error.message, /12065536 bytes/);
    } finally {
      await alice.call('delete_note', { id });
    }
  });

  await t.test('item creation accepts a fully escaped supplementary character at the body limit', async () => {
    const escaped = '\\ud83d\\udcda'.repeat(1_000_000);
    const created = await app.inject({
      method: 'POST', url: '/api/v1/items', headers: { ...alice.session, 'content-type': 'application/json' },
      payload: `{"body":"${escaped}"}`
    });
    assert.equal(created.statusCode, 201);
    const { item } = created.json();
    try {
      assert.ok(item.body === '📚'.repeat(1_000_000));
    } finally {
      await alice.call('delete_note', { id: item.id });
    }
  });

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
