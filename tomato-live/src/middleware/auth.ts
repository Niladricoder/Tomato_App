import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getEnv } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import type { Role } from '../lib/state-machine.js';

export interface AuthUser {
  sub: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

const getSecretKey = () => new TextEncoder().encode(getEnv().JWT_SECRET);

export async function signToken(user: AuthUser): Promise<string> {
  const env = getEnv();
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.sub)
    .setIssuedAt()
    .setExpirationTime(`${env.JWT_TTL_SECONDS}s`)
    .sign(getSecretKey());
}

export async function verifyToken(token: string): Promise<AuthUser> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey(), {
      algorithms: ['HS256'],
    });
    const sub = payload.sub;
    const role = payload.role;
    if (
      typeof sub !== 'string' ||
      (role !== 'customer' && role !== 'restaurant' && role !== 'rider' && role !== 'admin')
    ) {
      throw new AppError(401, 'INVALID_TOKEN', 'Token payload is missing required claims');
    }
    return { sub, role };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token');
  }
}

function extractBearerToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  // Support query token for browser EventSource SSE clients (cannot set custom headers)
  const query = req.query as Record<string, unknown> | undefined;
  if (typeof query?.token === 'string' && query.token.length > 0) {
    return query.token;
  }
  return null;
}

export async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing Authorization Bearer token');
  }
  req.user = await verifyToken(token);
}

export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(req, reply);
    if (!req.user || !roles.includes(req.user.role)) {
      throw new AppError(403, 'FORBIDDEN', `Requires one of roles: ${roles.join(', ')}`);
    }
  };
}
