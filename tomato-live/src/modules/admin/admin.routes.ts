import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { generateTemporaryPassword, hashPassword } from '../../lib/password.js';
import { requireRole } from '../../middleware/auth.js';

const accountFields = {
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
};

const createUserBodySchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('customer'), ...accountFields }),
  z.object({
    role: z.literal('restaurant'),
    ...accountFields,
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  z.object({
    role: z.literal('rider'),
    ...accountFields,
    capacity: z.number().int().min(1).max(10).optional(),
  }),
]);

interface AdminUserRow {
  id: string;
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
  name: string;
  email: string | null;
  created_at: Date;
  restaurant_lat: number | null;
  restaurant_lng: number | null;
  rider_capacity: number | null;
  rider_status: 'ONLINE' | 'OFFLINE' | null;
}

function mapAdminUser(row: AdminUserRow) {
  return {
    id: row.id,
    role: row.role,
    name: row.name,
    email: row.email,
    created_at: row.created_at.toISOString(),
    ...(row.restaurant_lat !== null && row.restaurant_lng !== null
      ? { restaurant: { lat: row.restaurant_lat, lng: row.restaurant_lng } }
      : {}),
    ...(row.rider_capacity !== null
      ? { rider: { capacity: row.rider_capacity, status: row.rider_status } }
      : {}),
  };
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/admin/users',
    { preHandler: [requireRole('admin')] },
    async () => {
      const { rows } = await getPool().query<AdminUserRow>(
        `SELECT u.id, u.role, u.name, u.email, u.created_at,
                r.lat AS restaurant_lat, r.lng AS restaurant_lng,
                ri.capacity AS rider_capacity, ri.status AS rider_status
         FROM users u
         LEFT JOIN restaurants r ON r.id = u.id
         LEFT JOIN riders ri ON ri.id = u.id
         ORDER BY u.created_at DESC, u.name
         LIMIT 500`,
      );
      return { users: rows.map(mapAdminUser) };
    },
  );

  app.post(
    '/api/admin/users',
    {
      preHandler: [requireRole('admin')],
      schema: {
        tags: ['Admin'],
        summary: 'Create a customer, restaurant, or rider account with a one-time temporary password',
        security: [{ bearerAuth: [] }],
      },
    },
    async (req, reply) => {
      const body = createUserBodySchema.parse(req.body);
      const email = body.email.toLowerCase();
      const temporaryPassword = generateTemporaryPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      const capacity =
        body.role === 'rider'
          ? body.capacity ?? getEnv().DEFAULT_RIDER_CAPACITY
          : getEnv().DEFAULT_RIDER_CAPACITY;

      try {
        const user = await withTransaction(async (client) => {
          const { rows } = await client.query<{
            id: string;
            role: 'customer' | 'restaurant' | 'rider';
            name: string;
            email: string;
            created_at: Date;
          }>(
            `INSERT INTO users (role, name, email, password_hash, must_change_password)
             VALUES ($1, $2, $3, $4, true)
             RETURNING id, role, name, email, created_at`,
            [body.role, body.name, email, passwordHash],
          );
          const createdUser = rows[0];

          if (body.role === 'restaurant') {
            await client.query(
              'INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, $2, $3, $4)',
              [createdUser.id, body.name, body.lat, body.lng],
            );
          } else if (body.role === 'rider') {
            await client.query(
              `INSERT INTO riders (id, capacity, active_order_count, status)
               VALUES ($1, $2, 0, 'OFFLINE')`,
              [createdUser.id, capacity],
            );
          }

          return {
            ...createdUser,
            restaurant:
              body.role === 'restaurant'
                ? { lat: body.lat, lng: body.lng }
                : undefined,
            rider:
              body.role === 'rider'
                ? { capacity, status: 'OFFLINE' as const }
                : undefined,
          };
        });

        return reply.code(201).send({ user, temporary_password: temporaryPassword });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23505'
        ) {
          throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
        }
        throw error;
      }
    },
  );
}
