import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getPool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { authenticateForPasswordChange, requireRole, signToken } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';

const loginBodySchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(256),
});

const changePasswordBodySchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: z.string().min(12).max(128).refine(
    (password) => password.trim().length >= 12,
    'New password must contain at least 12 non-whitespace characters',
  ),
});

interface AccountRow {
  id: string;
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
  name: string;
  email: string | null;
  password_hash: string | null;
  must_change_password: boolean;
  restaurant_lat: number | null;
  restaurant_lng: number | null;
  rider_capacity: number | null;
  rider_status: 'ONLINE' | 'OFFLINE' | null;
}

function accountQuery() {
  return `SELECT u.id, u.role, u.name, u.email, u.password_hash, u.must_change_password,
                 r.lat AS restaurant_lat, r.lng AS restaurant_lng,
                 ri.capacity AS rider_capacity, ri.status AS rider_status
          FROM users u
          LEFT JOIN restaurants r ON r.id = u.id
          LEFT JOIN riders ri ON ri.id = u.id`;
}

function publicAccount(row: AccountRow) {
  return {
    id: row.id,
    role: row.role,
    name: row.name,
    email: row.email,
    must_change_password: row.must_change_password,
    ...(row.restaurant_lat !== null && row.restaurant_lng !== null
      ? { restaurant: { lat: row.restaurant_lat, lng: row.restaurant_lng } }
      : {}),
    ...(row.rider_capacity !== null
      ? { rider: { capacity: row.rider_capacity, status: row.rider_status } }
      : {}),
  };
}

async function passwordChangePreHandler(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  await authenticateForPasswordChange(req, reply);
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/auth/login',
    {
      preHandler: [rateLimit({ scope: 'auth_login', limit: 10, windowSeconds: 60, keyFn: (req) => req.ip })],
    },
    async (req) => {
      const body = loginBodySchema.parse(req.body);
      const email = body.email.toLowerCase();
      const { rows } = await getPool().query<AccountRow>(
        `${accountQuery()} WHERE lower(u.email) = $1 LIMIT 1`,
        [email],
      );
      const account = rows[0];
      if (!account?.password_hash || !(await verifyPassword(body.password, account.password_hash))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
      }

      const user = publicAccount(account);
      return {
        token: await signToken({
          sub: account.id,
          role: account.role,
          mustChangePassword: account.must_change_password,
        }),
        user,
      };
    },
  );

  app.get(
    '/api/auth/me',
    { preHandler: [passwordChangePreHandler] },
    async (req) => {
      const { rows } = await getPool().query<AccountRow>(
        `${accountQuery()} WHERE u.id = $1`,
        [req.user!.sub],
      );
      const account = rows[0];
      if (!account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account no longer exists');
      return { user: publicAccount(account) };
    },
  );

  app.post(
    '/api/auth/password',
    { preHandler: [passwordChangePreHandler] },
    async (req) => {
      const body = changePasswordBodySchema.parse(req.body);
      const { rows } = await getPool().query<{ password_hash: string | null }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [req.user!.sub],
      );
      const storedHash = rows[0]?.password_hash;
      if (!storedHash || !(await verifyPassword(body.current_password, storedHash))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
      }
      if (await verifyPassword(body.new_password, storedHash)) {
        throw new AppError(400, 'PASSWORD_UNCHANGED', 'Choose a password different from your current password');
      }

      const nextHash = await hashPassword(body.new_password);
      const { rows: updatedRows } = await getPool().query<{ id: string }>(
        `UPDATE users
         SET password_hash = $2, must_change_password = false
         WHERE id = $1
         RETURNING id`,
        [req.user!.sub, nextHash],
      );
      if (!updatedRows[0]) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account no longer exists');
      const { rows: accountRows } = await getPool().query<AccountRow>(
        `${accountQuery()} WHERE u.id = $1`,
        [req.user!.sub],
      );
      const account = accountRows[0];
      if (!account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account no longer exists');

      const user = publicAccount(account);
      return {
        token: await signToken({ sub: account.id, role: account.role }),
        user,
      };
    },
  );

  app.get(
    '/api/restaurants',
    { preHandler: [requireRole('customer', 'admin')] },
    async () => {
      const { rows } = await getPool().query<{
        id: string;
        name: string;
        lat: number;
        lng: number;
      }>(
        `SELECT r.id, r.name, r.lat, r.lng
         FROM restaurants r
         JOIN users u ON u.id = r.id
         WHERE u.role = 'restaurant'
         ORDER BY r.name, r.id`,
      );
      return { restaurants: rows };
    },
  );
}
