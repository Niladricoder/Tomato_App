import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { withTransaction } from '../../db/pool.js';
import { signToken } from '../../middleware/auth.js';
import { AppError } from '../../lib/errors.js';

const evalActorsBodySchema = z.object({
  riders: z.number().int().min(0).max(500).default(0),
  restaurants: z.number().int().min(0).max(200).default(0),
  restaurant_names: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  customers: z.number().int().min(0).max(500).default(0),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10).optional(),
}).refine(
  (body) =>
    body.restaurant_names === undefined ||
    body.restaurant_names.length === body.restaurants,
  {
    path: ['restaurant_names'],
    message: 'restaurant_names length must match restaurants',
  },
);

/**
 * Exact automated evaluation test hook.
 * Gated by ENABLE_EVAL_HOOKS=true.
 */
export async function evalRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/eval/actors',
    {
      schema: {
        tags: ['Eval Hooks'],
        summary: 'Provision test riders, restaurants, and customers near a coordinate (env-flagged)',
        body: {
          type: 'object',
          required: ['near'],
          properties: {
            riders: { type: 'integer', example: 10 },
            restaurants: { type: 'integer', example: 2 },
            restaurant_names: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional display names for provisioned test restaurants',
            },
            customers: { type: 'integer', example: 5 },
            near: {
              type: 'object',
              required: ['lat', 'lng'],
              properties: {
                lat: { type: 'number', example: 12.9716 },
                lng: { type: 'number', example: 77.5946 },
              },
            },
            rider_capacity: { type: 'integer', example: 2 },
          },
        },
      },
    },
    async (req, reply) => {
      const env = getEnv();
      if (!env.ENABLE_EVAL_HOOKS) {
        throw new AppError(404, 'EVAL_HOOKS_DISABLED', 'Eval hooks are disabled in this environment');
      }

      const body = evalActorsBodySchema.parse(req.body);
      const capacity = body.rider_capacity ?? env.DEFAULT_RIDER_CAPACITY;

      const created = await withTransaction(async (client) => {
        const riders: { id: string; capacity: number }[] = [];
        const restaurants: { id: string; name: string }[] = [];
        const customers: { id: string }[] = [];

        for (let i = 0; i < body.riders; i++) {
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO users (role, name) VALUES ('rider', $1) RETURNING id`,
            [`eval-rider-${i + 1}`],
          );
          const id = rows[0].id;
          await client.query(
            `INSERT INTO riders (id, capacity, active_order_count, status)
             VALUES ($1, $2, 0, 'OFFLINE')`,
            [id, capacity],
          );
          riders.push({ id, capacity });
        }

        for (let i = 0; i < body.restaurants; i++) {
          const jitterLat = body.near.lat + (Math.random() - 0.5) * 0.004;
          const jitterLng = body.near.lng + (Math.random() - 0.5) * 0.004;
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO users (role, name) VALUES ('restaurant', $1) RETURNING id`,
            [`eval-restaurant-${i + 1}`],
          );
          const id = rows[0].id;
          const name = body.restaurant_names?.[i] ?? `Eval Kitchen ${i + 1}`;
          await client.query(
            `INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, $2, $3, $4)`,
            [id, name, jitterLat, jitterLng],
          );
          restaurants.push({ id, name });
        }

        for (let i = 0; i < body.customers; i++) {
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO users (role, name) VALUES ('customer', $1) RETURNING id`,
            [`eval-customer-${i + 1}`],
          );
          customers.push({ id: rows[0].id });
        }

        return { riders, restaurants, customers };
      });

      const [ridersWithTokens, restaurantsWithTokens, customersWithTokens] = await Promise.all([
        Promise.all(
          created.riders.map(async (r) => ({
            id: r.id,
            token: await signToken({ sub: r.id, role: 'rider' }),
            capacity: r.capacity,
          })),
        ),
        Promise.all(
          created.restaurants.map(async (r) => ({
            id: r.id,
            name: r.name,
            token: await signToken({ sub: r.id, role: 'restaurant' }),
          })),
        ),
        Promise.all(
          created.customers.map(async (c) => ({
            id: c.id,
            token: await signToken({ sub: c.id, role: 'customer' }),
          })),
        ),
      ]);

      return reply.code(201).send({
        riders: ridersWithTokens,
        restaurants: restaurantsWithTokens,
        customers: customersWithTokens,
      });
    },
  );
}
