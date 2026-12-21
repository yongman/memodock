import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { config } from './config.js';
import { registerRoutes } from './routes.js';
import { registerMemoryRoutes } from './memories.js';
import { registerMcp } from './mcp.js';
import { sendError } from './errors.js';
import { pool } from './db.js';

export async function buildApp() {
  const app = Fastify({ logger: true, requestIdHeader: 'x-request-id' });
  await app.register(cookie);
  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
  app.setErrorHandler((error, request, reply) => sendError(reply, request, error));
  await registerRoutes(app);
  registerMemoryRoutes(app);
  registerMcp(app);
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = await buildApp();
  const close = async () => {
    await app.close();
    await pool.end();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
}
