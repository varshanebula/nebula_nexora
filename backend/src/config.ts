import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Browser origin(s) allowed to make state-changing requests, comma separated. */
  APP_ORIGIN: z.string().default('http://localhost:3000'),
  /** Directory for the local file storage driver. */
  STORAGE_DIR: z.string().default('./storage'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),
  EMAIL_PROVIDER: z.enum(['none', 'log']).default('none'),
  /**
   * AI is optional. With "none" every AI feature is hidden and the app works without it.
   * "mock" returns canned answers and exists only for automated tests.
   */
  AI_PROVIDER: z.enum(['none', 'gemini', 'mock']).default('none'),
  AI_API_KEY: z.string().optional(),
  /** Model id as listed by the provider. If it is not found, the first available "flash" model is used. */
  AI_MODEL: z.string().default('gemini-flash-latest'),
  /** 32 random bytes, base64. Encrypts personal details at rest. */
  DATA_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Only variable names are printed, never values.
  const names = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
  throw new Error(`Invalid environment configuration: ${names}`);
}

export const config = {
  ...parsed.data,
  appOrigins: parsed.data.APP_ORIGIN.split(',').map((s) => s.trim()),
  isProduction: parsed.data.NODE_ENV === 'production',
};
