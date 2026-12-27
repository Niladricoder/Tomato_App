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
