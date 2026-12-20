import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  PUBLIC_APP_ORIGIN: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1).default('postgres://memodock:memodock@localhost:5432/memodock'),
  SESSION_COOKIE_NAME: z.string().min(1).default('memodock_session'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  PROVIDER_ENCRYPTION_KEY: z.string().min(16).default('development-provider-secret-change-me'),
  API_TOKEN_SECRET: z.string().min(16).default('development-api-token-secret-change-me')
});

export const config = envSchema.parse(process.env);
