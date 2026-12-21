import type { FastifyRequest } from 'fastify';
import bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './errors.js';

type CurrentUser = {
  id: string;
  email: string;
  displayName: string;
  authMethod: 'session' | 'api_token';
  scopes: string[];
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
  if (token) {
    const result = await pool.query<Omit<CurrentUser, 'authMethod' | 'scopes'>>(
      `SELECT u.id, u.email, u.display_name AS "displayName"
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = crypt($1, s.token_hash)
       AND s.expires_at > now()
       AND u.deleted_at IS NULL`,
      [token]
    );
    if (result.rows[0]) return { ...result.rows[0], authMethod: 'session', scopes: ['*'] };
  }

  const user = await bearerUser(request);
  return user?.scopes.includes('mcp') ? null : user;
}

export async function bearerUser(request: FastifyRequest): Promise<CurrentUser | null> {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) return null;
  const rawToken = authorization.slice('Bearer '.length).trim();
  if (!rawToken) return null;
  const tokenHash = createHash('sha256').update(`${config.API_TOKEN_SECRET}:${rawToken}`).digest('hex');
  const result = await pool.query<Omit<CurrentUser, 'authMethod'> & { tokenId: string; scopes: string[] }>(
    `SELECT u.id, u.email, u.display_name AS "displayName", t.id AS "tokenId", t.scopes
     FROM api_tokens t
     JOIN users u ON u.id = t.owner_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL
       AND u.deleted_at IS NULL`,
    [tokenHash]
  );
  const user = result.rows[0];
  if (!user) return null;
  await pool.query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [user.tokenId]);
  return { id: user.id, email: user.email, displayName: user.displayName, authMethod: 'api_token', scopes: user.scopes };
}

export async function requireUser(request: FastifyRequest, requiredScope?: string) {
  const user = await currentUser(request);
  if (!user) throw new AppError('unauthorized', 'Authentication is required', 401);
  if (requiredScope && user.authMethod === 'api_token' && !user.scopes.includes('*') && !user.scopes.includes(requiredScope)) {
    throw new AppError('forbidden', `API token lacks ${requiredScope} scope`, 403);
  }
  return user;
}

export async function requireSessionUser(request: FastifyRequest) {
  const user = await requireUser(request);
  if (user.authMethod !== 'session') throw new AppError('session_required', 'This action requires the signed-in session', 403);
  return user;
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, passwordHash: string) {
  return bcrypt.compare(password, passwordHash);
}
