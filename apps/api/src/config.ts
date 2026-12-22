import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  PUBLIC_APP_ORIGIN: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1).default('postgres://memodock:memodock@localhost:5432/memodock'),
  AI_PROVIDER: z.enum(['none', 'openai-compatible', 'anthropic', 'ollama']).default('none'),
  AI_BASE_URL: z.string().url().or(z.literal('')).default(''),
  AI_MODEL: z.string().default(''),
  AI_API_KEY: z.string().default(''),
  AI_REQUEST_TIMEOUT_SECONDS: z.string().regex(/^[0-9]+$/)
    .pipe(z.coerce.number<string>().int().min(1).max(600)).default(30),
  PROVIDER_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).or(z.literal('')).default(''),
  OLLAMA_ALLOWED_HOSTS: z.string().default(''),
  OPENAI_COMPATIBLE_LAN_ENDPOINTS: z.string().default(''),
  SESSION_COOKIE_NAME: z.string().min(1).default('memodock_session'),
  CSRF_COOKIE_NAME: z.string().min(1).default('memodock_csrf'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  API_TOKEN_SECRET: z.string().min(16).default('development-api-token-secret-change-me')
}).superRefine((env, ctx) => {
  if (env.AI_PROVIDER !== 'none' && !env.AI_MODEL.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['AI_MODEL'], message: 'AI_MODEL is required for an external AI provider' });
  }
  if (env.AI_PROVIDER === 'anthropic' && !env.AI_API_KEY.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['AI_API_KEY'], message: 'AI_API_KEY is required for Anthropic' });
  }
});

export const config = envSchema.parse(process.env);
