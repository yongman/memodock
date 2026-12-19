import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './errors.js';
import { createSession, destroySession, hashPassword, requireUser, verifyPassword } from './auth.js';

const credentialsSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(80).optional()
});

const itemSchema = z.object({
  title: z.string().trim().max(240).default(''),
  body: z.string().max(1_000_000),
  type: z.enum(['note', 'link', 'clip']).default('note'),
  sourceUrl: z.string().url().max(2_048).optional(),
  idempotencyKey: z.string().trim().min(8).max(200).optional()
});

function setSessionCookie(reply: Parameters<FastifyInstance['post']>[1] extends never ? never : any, token: string) {
  reply.setCookie(config.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60
  });
}

export async function registerRoutes(app: FastifyInstance) {
  app.get('/healthz', async (_request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ok', service: 'memodock-api', database: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'degraded', service: 'memodock-api', database: 'unavailable' });
    }
  });

  app.post('/api/v1/auth/register', async (request, reply) => {
    const input = credentialsSchema.parse(request.body);
    const passwordHash = await hashPassword(input.password);
    try {
      const result = await pool.query<{ id: string; email: string; displayName: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3)
         RETURNING id, email, display_name AS "displayName"`,
        [input.email, passwordHash, input.displayName ?? input.email.split('@')[0]]
      );
      const user = result.rows[0];
      const token = await createSession(user.id);
      setSessionCookie(reply, token);
      return reply.status(201).send({ user });
    } catch (error: any) {
      if (error?.code === '23505') throw new AppError('email_taken', 'An account with this email already exists', 409);
      throw error;
    }
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const input = credentialsSchema.pick({ email: true, password: true }).parse(request.body);
    const result = await pool.query<{ id: string; email: string; displayName: string; passwordHash: string }>(
      `SELECT id, email, display_name AS "displayName", password_hash AS "passwordHash"
       FROM users WHERE email = $1 AND deleted_at IS NULL`,
      [input.email]
    );
    const user = result.rows[0];
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new AppError('invalid_credentials', 'Email or password is incorrect', 401);
    }
    const token = await createSession(user.id);
    setSessionCookie(reply, token);
    return { user: { id: user.id, email: user.email, displayName: user.displayName } };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await destroySession(request.cookies[config.SESSION_COOKIE_NAME]);
    reply.clearCookie(config.SESSION_COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', async (request) => ({ user: await requireUser(request) }));

  app.get('/api/v1/items', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT id, title, body, type, source_url AS "sourceUrl", status, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM knowledge_items
       WHERE owner_id = $1 AND deleted_at IS NULL
       ORDER BY updated_at DESC
       LIMIT 100`,
      [user.id]
    );
    return { items: result.rows };
  });

  app.post('/api/v1/items', async (request, reply) => {
    const user = await requireUser(request);
    const input = itemSchema.parse(request.body);
    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey = input.idempotencyKey ?? (Array.isArray(headerKey) ? headerKey[0] : headerKey);

    if (idempotencyKey) {
      const existing = await pool.query<{ response: unknown }>(
        `SELECT response FROM idempotency_keys WHERE owner_id = $1 AND key = $2 AND expires_at > now()`,
        [user.id, idempotencyKey]
      );
      if (existing.rows[0]) return reply.status(200).send(existing.rows[0].response);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        `INSERT INTO knowledge_items (owner_id, title, body, type, source_url, capture_status, index_status)
         VALUES ($1, $2, $3, $4, $5, 'captured', 'pending')
         RETURNING id, title, body, type, source_url AS "sourceUrl", status,
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [user.id, input.title, input.body, input.type, input.sourceUrl ?? null]
      );
      const response = { item: itemResult.rows[0] };
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, 1)`,
        [itemResult.rows[0].id, user.id, input.title, input.body]
      );
      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (owner_id, key, response)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (owner_id, key) DO NOTHING`,
          [user.id, idempotencyKey, JSON.stringify(response)]
        );
      }
      await client.query('COMMIT');
      return reply.status(201).send(response);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });
}
