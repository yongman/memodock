import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireSessionUser } from './auth.js';
import { pool } from './db.js';
import { AppError } from './errors.js';

export const memoryInput = z.strictObject({
  content: z.string().trim().min(1).max(8000).regex(/^[^\0]+$/)
});
export const idInput = z.strictObject({ id: z.uuid() });
export const searchInput = z.strictObject({
  q: z.string().trim().max(500).regex(/^[^\0]*$/).default(''),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(10_000).default(0)
});

const columns = 'id, content, created_at AS "createdAt", updated_at AS "updatedAt"';

export async function searchMemories(ownerId: string, { q, limit, offset }: z.infer<typeof searchInput>) {
  const result = await pool.query(
    `SELECT ${columns} FROM agent_memories
     WHERE owner_id = $1 AND strpos(lower(content), lower($2)) > 0
     ORDER BY updated_at DESC, id DESC LIMIT $3 OFFSET $4`,
    [ownerId, q, limit + 1, offset]
  );
  return { memories: result.rows.slice(0, limit), hasMore: result.rows.length > limit && offset + limit <= 10_000 };
}

export async function saveMemory(ownerId: string, content: string) {
  const result = await pool.query(
    `INSERT INTO agent_memories (owner_id, content) VALUES ($1, $2) RETURNING ${columns}`,
    [ownerId, content]
  );
  return result.rows[0];
}

function requireMemory(rows: Record<string, unknown>[]) {
  if (!rows.length) throw new AppError('memory_not_found', 'Memory was not found', 404);
  return rows[0];
}

export async function getMemory(ownerId: string, id: string) {
  const result = await pool.query(`SELECT ${columns} FROM agent_memories WHERE owner_id = $1 AND id = $2`, [ownerId, id]);
  return requireMemory(result.rows);
}

export async function updateMemory(ownerId: string, id: string, content: string) {
  const result = await pool.query(
    `UPDATE agent_memories SET content = $3 WHERE owner_id = $1 AND id = $2 RETURNING ${columns}`,
    [ownerId, id, content]
  );
  return requireMemory(result.rows);
}

export async function deleteMemory(ownerId: string, id: string) {
  const result = await pool.query('DELETE FROM agent_memories WHERE owner_id = $1 AND id = $2 RETURNING id', [ownerId, id]);
  return requireMemory(result.rows);
}

export function registerMemoryRoutes(app: FastifyInstance) {
  // Keep private search terms out of URLs, request logs and the offline GET cache.
  app.post('/api/v1/memories/search', async (request) => {
    const user = await requireSessionUser(request);
    return searchMemories(user.id, searchInput.parse(request.body));
  });
  app.post('/api/v1/memories', async (request, reply) => {
    const user = await requireSessionUser(request);
    const { content } = memoryInput.parse(request.body);
    return reply.code(201).send({ memory: await saveMemory(user.id, content) });
  });
  app.patch('/api/v1/memories/:id', async (request) => {
    const user = await requireSessionUser(request);
    const { id } = idInput.parse(request.params);
    const { content } = memoryInput.parse(request.body);
    return { memory: await updateMemory(user.id, id, content) };
  });
  app.delete('/api/v1/memories/:id', async (request, reply) => {
    const user = await requireSessionUser(request);
    await deleteMemory(user.id, idInput.parse(request.params).id);
    return reply.code(204).send();
  });
}
