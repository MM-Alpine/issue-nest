import 'dotenv/config';
import { z } from 'zod';

/**
 * Environment contract. Parsed once at import time so the process fails fast and
 * loudly instead of throwing deep inside a request. See docs/02 §13.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  TEST_DATABASE_URL: z.string().optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('1d'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  // --- Email notifications (docs/02 §17) -------------------------------------------------
  /**
   * Absolute origin the SPA is served from. Email deep links are built from this and
   * nothing else, so it must never be hardcoded. http(s) only, trailing slash trimmed;
   * production must be https so a link never downgrades a session.
   */
  APP_BASE_URL: z
    .string()
    .url('APP_BASE_URL must be an absolute http(s) URL')
    .transform((value) => value.replace(/\/+$/, ''))
    .refine((value) => /^https?:\/\//.test(value), {
      message: 'APP_BASE_URL must use http or https',
    })
    .default('http://localhost:5173'),
  /**
   * `console` prints the rendered email to the server log, `noop` discards it. Both are
   * local/CI providers: neither opens a network connection, so tests and development can
   * never send real mail. A real provider would be added here as a new variant with its
   * credentials supplied only through the environment.
   */
  EMAIL_PROVIDER: z.enum(['console', 'noop']).default('console'),
  EMAIL_FROM: z.string().min(1).default('IssueHub <no-reply@issuehub.local>'),
  /** Attempts per notification before it is parked as FAILED. Bounded, deliberately small. */
  NOTIFICATIONS_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  /** Batch size for one processor pass. */
  NOTIFICATIONS_BATCH_SIZE: z.coerce.number().int().min(1).max(200).default(20),
  /** In-process drain interval in ms. `0` disables the interval (tests, or an external scheduler). */
  NOTIFICATIONS_POLL_INTERVAL_MS: z.coerce.number().int().min(0).default(15_000),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    console.error(
      `Invalid environment configuration:\n${lines.join(
        '\n',
      )}\n\nCopy the example env files from the README and fill them in.`,
    );
    process.exit(1);
  }
  return parsed.data;
}

export const env = loadEnv();

export const isTest = env.NODE_ENV === 'test';
export const isProduction = env.NODE_ENV === 'production';
