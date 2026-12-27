import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
import { publishOrderEvent } from '../../redis/client.js';
import { requireRole, signToken } from '../../middleware/auth.js';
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

const orderIdSchema = z.object({ id: z.string().uuid() });
const paymentTokenSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid payment session token'),
});

function assertEvalHooksEnabled(): void {
  if (!getEnv().ENABLE_EVAL_HOOKS) {
    throw new AppError(404, 'EVAL_HOOKS_DISABLED', 'Eval hooks are disabled in this environment');
  }
}

function hashPaymentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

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
      assertEvalHooksEnabled();
      const env = getEnv();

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

  app.post(
    '/api/eval/orders/:id/payment-session',
    { preHandler: [requireRole('customer', 'admin')] },
    async (req, reply) => {
      assertEvalHooksEnabled();
      const { id: orderId } = orderIdSchema.parse(req.params);
      const token = randomBytes(32).toString('base64url');
      const tokenHash = hashPaymentToken(token);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

      const session = await withTransaction(async (client) => {
        const { rows } = await client.query<{
          id: string;
          customer_id: string;
          status: string;
          payment_status: string;
          total: string;
        }>(
          `SELECT id, customer_id, status, payment_status, total
           FROM orders WHERE id = $1 FOR UPDATE`,
          [orderId],
        );
        const order = rows[0];
        if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
        if (req.user!.role !== 'admin' && order.customer_id !== req.user!.sub) {
          throw new AppError(403, 'FORBIDDEN', 'You can only create payment sessions for your own orders');
        }
        if (order.status !== 'PLACED' || order.payment_status !== 'PENDING') {
          throw new AppError(409, 'ORDER_NOT_PAYABLE', 'Only unpaid placed orders can use demo payment');
        }

        await client.query(
          `INSERT INTO demo_payment_sessions (order_id, token_hash, expires_at)
           VALUES ($1, $2, $3)`,
          [order.id, tokenHash, expiresAt],
        );
        return { order_id: order.id, amount: Number(order.total) };
      });

      return reply.code(201).send({
        ...session,
        token,
        expires_at: expiresAt.toISOString(),
      });
    },
  );

  app.get(
    '/api/eval/payment-sessions/:token',
    async (req) => {
      assertEvalHooksEnabled();
      const { token } = paymentTokenSchema.parse(req.params);
      const { rows } = await getPool().query<{
        order_id: string;
        total: string;
        status: string;
        payment_status: string;
        expires_at: Date;
      }>(
        `SELECT o.id AS order_id, o.total, o.status, o.payment_status, s.expires_at
         FROM demo_payment_sessions s
         JOIN orders o ON o.id = s.order_id
         WHERE s.token_hash = $1`,
        [hashPaymentToken(token)],
      );
      const session = rows[0];
      if (!session) throw new AppError(404, 'PAYMENT_SESSION_NOT_FOUND', 'Payment link is invalid or expired');
      const expired = session.expires_at.getTime() <= Date.now();
      return {
        order_id: session.order_id,
        amount: Number(session.total),
        payment_status: session.payment_status,
        expired: expired && session.payment_status !== 'SUCCEEDED',
        payable:
          !expired &&
          session.status === 'PLACED' &&
          session.payment_status === 'PENDING',
      };
    },
  );

  app.post(
    '/api/eval/payment-sessions/:token/pay',
    async (req) => {
      assertEvalHooksEnabled();
      const { token } = paymentTokenSchema.parse(req.params);
      const tokenHash = hashPaymentToken(token);
      const result = await withTransaction(async (client) => {
        const { rows } = await client.query<{
          session_id: string;
          order_id: string;
          expires_at: Date;
          status: string;
          payment_status: string;
          total: string;
        }>(
          `SELECT s.id AS session_id, s.order_id, s.expires_at,
                  o.status, o.payment_status, o.total
           FROM demo_payment_sessions s
           JOIN orders o ON o.id = s.order_id
           WHERE s.token_hash = $1
           FOR UPDATE OF s, o`,
          [tokenHash],
        );
        const session = rows[0];
        if (!session) throw new AppError(404, 'PAYMENT_SESSION_NOT_FOUND', 'Payment link is invalid or expired');
        if (session.payment_status === 'SUCCEEDED') {
          return { order_id: session.order_id, payment_status: 'SUCCEEDED', event_id: null };
        }
        if (session.expires_at.getTime() <= Date.now()) {
          throw new AppError(410, 'PAYMENT_SESSION_EXPIRED', 'This demo payment link has expired');
        }
        if (session.status !== 'PLACED' || session.payment_status !== 'PENDING') {
          throw new AppError(409, 'ORDER_NOT_PAYABLE', 'This order is no longer awaiting payment');
        }

        const eventId = `demo-${randomUUID()}`;
        const amount = Number(session.total);
        const payload = {
          id: eventId,
          type: 'payment.succeeded',
          data: { order_id: session.order_id, amount },
          simulated: true,
        };
        await client.query(
          `INSERT INTO payment_events (event_id, order_id, event_type, amount, payload)
           VALUES ($1, $2, 'payment.succeeded', $3, $4::jsonb)`,
          [eventId, session.order_id, amount, JSON.stringify(payload)],
        );
        await client.query(
          `UPDATE orders SET payment_status = 'SUCCEEDED', updated_at = now()
           WHERE id = $1`,
          [session.order_id],
        );
        await client.query(
          `UPDATE demo_payment_sessions SET paid_at = now() WHERE id = $1`,
          [session.session_id],
        );
        await client.query(
          `INSERT INTO order_events (order_id, from_status, to_status, actor_role, reason, metadata)
           SELECT id, status, status, 'customer', 'DEMO_PAYMENT_SUCCEEDED', $2::jsonb
           FROM orders WHERE id = $1`,
          [session.order_id, JSON.stringify({ event_id: eventId, amount, simulated: true })],
        );
        return {
          order_id: session.order_id,
          payment_status: 'SUCCEEDED',
          event_id: eventId,
        };
      });

      if (result.event_id) {
        await publishOrderEvent(result.order_id, {
          type: 'payment',
          order_id: result.order_id,
          payment_status: result.payment_status,
          event_id: result.event_id,
          simulated: true,
          updated_at: new Date().toISOString(),
        });
      }

      return {
        order_id: result.order_id,
        payment_status: result.payment_status,
        simulated: true,
      };
    },
  );
}
