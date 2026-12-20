import type { FastifyRequest } from 'fastify';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './errors.js';

type CurrentUser = {
  id: string;
  email: string;
  displayName: string;
};

export async function createSession(userId: string) {
  const token = randomUUID();
  await pool.query(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at)
     VALUES (crypt($1, gen_salt('bf')), $2, now() + ($3 || ' days')::interval)`,
    [token, userId, config.SESSION_TTL_DAYS]
  );
  return token;
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  await pool.query('DELETE FROM user_sessions WHERE token_hash = crypt($1, token_hash)', [token]);
}

export async function currentUser(request: FastifyRequest): Promise<CurrentUser | null> {
  const token = request.cookies[config.SESSION_COOKIE_NAME];
  if (!token) return null;
  const result = await pool.query<CurrentUser>(
    `SELECT u.id, u.email, u.display_name AS "displayName"
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = crypt($1, s.token_hash)
       AND s.expires_at > now()
       AND u.deleted_at IS NULL`,
    [token]
  );
  return result.rows[0] ?? null;
}

export async function requireUser(request: FastifyRequest) {
  const user = await currentUser(request);
  if (!user) throw new AppError('unauthorized', 'Authentication is required', 401);
  return user;
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, passwordHash: string) {
  return bcrypt.compare(password, passwordHash);
}
