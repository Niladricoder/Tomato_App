import type { FastifyReply, FastifyRequest } from 'fastify';
import { getEnv } from '../config/env.js';
import { getRedis, REDIS_KEYS } from '../redis/client.js';
import { AppError } from '../lib/errors.js';

const FIXED_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

export interface RateLimitOptions {
  scope: string;
  limit: number;
  windowSeconds: number;
  keyFn?: (req: FastifyRequest) => string;
}

/**
 * Bonus feature: atomic Redis rate limiter middleware returning 429 + Retry-After.
 */
export function rateLimit(options: RateLimitOptions) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!getEnv().RATE_LIMIT_ENABLED) return;

    const identifier = options.keyFn
      ? options.keyFn(req)
      : req.user?.sub ?? req.ip ?? 'anonymous';
    const nowSec = Math.floor(Date.now() / 1000);
    const windowKey = Math.floor(nowSec / options.windowSeconds);
    const key = REDIS_KEYS.rateLimit(options.scope, identifier, windowKey);
    const retryAfter = options.windowSeconds - (nowSec % options.windowSeconds);

    try {
      const count = Number(
        await getRedis().eval(FIXED_WINDOW_LUA, 1, key, String(options.windowSeconds + 1)),
      );
      reply.header('X-RateLimit-Limit', String(options.limit));
      reply.header('X-RateLimit-Remaining', String(Math.max(0, options.limit - count)));

      if (count > options.limit) {
        reply.header('Retry-After', String(retryAfter));
        throw new AppError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests, please slow down', {
          scope: options.scope,
          limit: options.limit,
          retry_after_seconds: retryAfter,
        });
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Fail open on transient Redis hiccup so rate limiter never takes down the API
      req.log.warn({ err }, 'Rate limiter check failed; failing open');
    }
  };
}
