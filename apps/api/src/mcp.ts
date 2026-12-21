import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bearerUser } from './auth.js';
import { config } from './config.js';
import { AppError } from './errors.js';
import { createItem, deleteItem, findItems, itemSchema, noteBodyLimit, requireItem, updateItem } from './items.js';
import {
  deleteMemory, getMemory, idInput, memoryInput, saveMemory, searchInput, searchMemories, updateMemory
} from './memories.js';

// A JSON Unicode escape can use six bytes per UTF-16 code unit. Reserve room for the RPC envelope.
const requestByteLimit = 6 * noteBodyLimit + 64 * 1024;
const noteInput = z.strictObject({
  title: z.string().trim().max(240).regex(/^[^\0]*$/).optional(),
  body: z.string().min(1).max(noteBodyLimit, `Body must be at most ${noteBodyLimit} UTF-16 code units`)
    .regex(/^[^\0]+$/).refine(value => !!value.trim(), 'Body cannot be blank')
    .describe(`Note text, up to ${noteBodyLimit} UTF-16 code units`),
  contentFormat: z.enum(['plain', 'markdown', 'code']).optional()
});
const notePatch = noteInput.partial().extend(idInput.shape).refine(
  input => Object.keys(input).length > 1, 'Supply at least one change'
);

async function toolResult(operation: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await operation()) }] };
  } catch (error) {
    const text = error instanceof AppError && error.statusCode < 500
      ? `${error.code}: ${error.message}` : 'MemoDock could not complete the operation';
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

function createServer(ownerId: string) {
  const server = new McpServer({ name: 'memodock', version: '0.1.0' });
  server.registerTool('create_note', {
    description: 'Create a note in the inbox and return its ID.', inputSchema: noteInput
  }, input => toolResult(async () => {
    const { response } = await createItem(ownerId, itemSchema.parse({ ...input, captureMethod: 'mcp' }));
    return { id: response.item.id };
  }));
  server.registerTool('get_note', {
    description: 'Read a note by ID.', inputSchema: idInput
  }, ({ id }) => toolResult(async () => {
    const { title, body, contentFormat, privacyClass, updatedAt } = await requireItem(ownerId, id, 'note');
    return { id, title, body, contentFormat, privacyClass, updatedAt };
  }));
  server.registerTool('update_note', {
    description: 'Change the supplied fields of a note. Body replaces the full text.', inputSchema: notePatch
  }, ({ id, ...patch }) => toolResult(async () => {
    await updateItem(ownerId, id, patch, 'note');
    return { id };
  }));
  server.registerTool('delete_note', {
    description: 'Delete a note by ID and remove it from search.', inputSchema: idInput
  }, ({ id }) => toolResult(async () => {
    await deleteItem(ownerId, id, 'note');
    return { id };
  }));
  server.registerTool('search_notes', {
    description: 'Hybrid search across notes including archived notes. Omit q for recent notes.', inputSchema: searchInput
  }, input => toolResult(async () => {
    const items = await findItems(ownerId, { ...input, type: 'note', view: 'all' });
    return { notes: items.map(({ id, title, snippet, updatedAt }) => ({ id, title, snippet, updatedAt })) };
  }));

  server.registerTool('save_memory', {
    description: 'Save a memory shared by agents on this account.', inputSchema: memoryInput
  }, ({ content }) => toolResult(() => saveMemory(ownerId, content)));
  server.registerTool('get_memory', {
    description: 'Read an agent memory by ID.', inputSchema: idInput
  }, ({ id }) => toolResult(() => getMemory(ownerId, id)));
  server.registerTool('update_memory', {
    description: 'Replace the full text of a memory.', inputSchema: memoryInput.extend(idInput.shape)
  }, ({ id, content }) => toolResult(() => updateMemory(ownerId, id, content)));
  server.registerTool('delete_memory', {
    description: 'Permanently delete a memory by ID.', inputSchema: idInput
  }, ({ id }) => toolResult(() => deleteMemory(ownerId, id)));
  server.registerTool('search_memories', {
    description: 'Find memories by literal substring. Omit q for recent memories.', inputSchema: searchInput
  }, input => toolResult(() => searchMemories(ownerId, input)));
  return server;
}

export function registerMcp(app: FastifyInstance) {
  const origins = [new URL(config.WEB_ORIGIN).origin, new URL(config.PUBLIC_APP_ORIGIN).origin];
  app.route({
    method: ['GET', 'POST', 'DELETE'], url: '/api/v1/mcp',
    bodyLimit: requestByteLimit,
    errorHandler(error, _request, reply) {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.code(413).send({
          jsonrpc: '2.0', id: null, error: { code: -32600, message: `MCP request exceeds ${requestByteLimit} bytes` }
        });
      }
      if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
        return reply.code(400).send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      throw error;
    },
    async handler(request, reply) {
      reply.header('Cache-Control', 'no-store');
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) throw new AppError('forbidden', 'Invalid origin', 403);
      const user = await bearerUser(request);
      if (!user) {
        reply.header('WWW-Authenticate', 'Bearer');
        throw new AppError('unauthorized', 'MCP token required', 401);
      }
      if (!user.scopes.includes('mcp')) throw new AppError('forbidden', 'MCP scope required', 403);
      if (request.method !== 'POST') return reply.code(405).header('Allow', 'POST').send();

      // Each HTTP request gets a fresh transport and its own authenticated tool closures.
      const server = createServer(user.id);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, enableJsonResponse: true
      });
      const headers = new Headers();
      for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
        const value = request.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const message = new Request(new URL('/api/v1/mcp', config.PUBLIC_APP_ORIGIN), { method: 'POST', headers });
      try {
        await server.connect(transport);
        const response = await transport.handleRequest(message, { parsedBody: request.body });
        return reply.send(response);
      } finally {
        await server.close();
      }
    }
  });
}
