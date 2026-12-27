import 'dotenv/config';
import { z } from 'zod';

const boolFromEnv = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return fallback;
      return v.toLowerCase() === 'true' || v === '1';
    });

const numFromEnv = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return fallback;
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    });

const envSchema = z.object({
  PORT: numFromEnv(3000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  RUN_WORKER: boolFromEnv(true),

  DATABASE_URL: z.string().default('postgres://tomato:tomato@localhost:5432/tomato_live'),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(16).default('dev-tomato-live-jwt-secret-change-in-prod'),
  JWT_TTL_SECONDS: numFromEnv(86400),
  WEBHOOK_SECRET: z.string().min(1).default('whsec_aiopen_r2_test'),
  WEBHOOK_TOLERANCE_SECONDS: numFromEnv(300),
  ADMIN_BOOTSTRAP_EMAIL: z.string().default(''),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().default(''),

  ENABLE_EVAL_HOOKS: boolFromEnv(false),

  OFFER_TIMEOUT_SECONDS: numFromEnv(30),
  RIDER_OFFLINE_SECONDS: numFromEnv(60),
  DEFAULT_RIDER_CAPACITY: numFromEnv(2),
  DISPATCH_RADII_KM: z
    .string()
    .default('2,5,10,20')
    .transform((s) =>
      s
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    ),
  DISPATCH_RETRY_DELAY_MS: numFromEnv(10000),
  DISPATCH_MAX_ATTEMPTS: numFromEnv(12),

  RATE_LIMIT_ENABLED: boolFromEnv(true),

  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
}).superRefine((env, ctx) => {
  if (Boolean(env.ADMIN_BOOTSTRAP_EMAIL.trim()) !== Boolean(env.ADMIN_BOOTSTRAP_PASSWORD)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ADMIN_BOOTSTRAP_PASSWORD'],
      message: 'Set both ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD, or leave both empty',
    });
  }
  if (
    env.ADMIN_BOOTSTRAP_EMAIL.trim() &&
    !z.string().email().safeParse(env.ADMIN_BOOTSTRAP_EMAIL.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ADMIN_BOOTSTRAP_EMAIL'],
      message: 'ADMIN_BOOTSTRAP_EMAIL must be a valid email address',
    });
  }

  if (env.NODE_ENV !== 'production') return;

  if (
    !process.env.JWT_SECRET?.trim() ||
    env.JWT_SECRET === 'dev-tomato-live-jwt-secret-change-in-prod' ||
    env.JWT_SECRET === 'change-me-to-a-long-random-secret-in-production' ||
    env.JWT_SECRET.length < 32
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['JWT_SECRET'],
      message: 'JWT_SECRET must be explicitly configured with at least 32 characters in production',
    });
  }
  if (
    !process.env.WEBHOOK_SECRET?.trim() ||
    env.WEBHOOK_SECRET === 'whsec_aiopen_r2_test'
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['WEBHOOK_SECRET'],
      message: 'WEBHOOK_SECRET must be explicitly configured with a production secret',
    });
  }
  if (/localhost|127\.0\.0\.1/i.test(env.DATABASE_URL)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DATABASE_URL'],
      message: 'DATABASE_URL must point to the deployed database in production',
    });
  }
  if (/localhost|127\.0\.0\.1/i.test(env.REDIS_URL)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['REDIS_URL'],
      message: 'REDIS_URL must point to the deployed Redis service in production',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = envSchema.parse(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
