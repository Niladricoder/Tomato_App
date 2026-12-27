import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { AppError } from '../../lib/errors.js';
import {
  assertCanViewOrder,
  createOrder,
  getOrderById,
  listOrdersForActor,
  transitionOrderStatus,
} from './orders.service.js';

const orderItemSchema = z.object({
  name: z.string().min(1),
  qty: z.number().int().positive(),
  price: z.number().nonnegative(),
});

const createOrderBodySchema = z
  .object({
    restaurant_id: z.string().uuid(),
    items: z.array(orderItemSchema).optional(),
    total: z.number().nonnegative().optional(),
    delivery_lat: z.number().min(-90).max(90).optional(),
    delivery_lng: z.number().min(-180).max(180).optional(),
    delivery_location: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .optional(),
  })
  .refine(
    (d) =>
      (d.delivery_lat !== undefined && d.delivery_lng !== undefined) ||
      d.delivery_location !== undefined,
    { message: 'Provide delivery_lat/delivery_lng or delivery_location { lat, lng }' },
  );

const updateStatusBodySchema = z.object({
  status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
  reason: z.string().max(300).optional(),
});

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/orders',
    { preHandler: [authenticate] },
    async (req) => listOrdersForActor(req.user!.sub, req.user!.role),
  );

  app.post(
    '/api/orders',
    {
      preHandler: [
        requireRole('customer', 'admin'),
        rateLimit({ scope: 'orders_create', limit: 60, windowSeconds: 60 }),
      ],
      schema: {
        tags: ['Orders'],
        summary: 'Create a new order (idempotent via Idempotency-Key header)',
        security: [{ bearerAuth: [] }],
        headers: {
          type: 'object',
          properties: {
            'idempotency-key': { type: 'string', description: 'Unique key preventing duplicate order creation' },
          },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['restaurant_id'],
          properties: {
            restaurant_id: { type: 'string', format: 'uuid' },
            total: { type: 'number', example: 24.5 },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  qty: { type: 'integer' },
                  price: { type: 'number' },
                },
              },
            },
            delivery_lat: { type: 'number', example: 12.9716 },
            delivery_lng: { type: 'number', example: 77.5946 },
            delivery_location: {
              type: 'object',
              properties: {
                lat: { type: 'number' },
                lng: { type: 'number' },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const idempotencyKey = req.headers['idempotency-key'];
      if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
        throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Header Idempotency-Key is required');
      }

      const parsed = createOrderBodySchema.parse(req.body);
      const deliveryLat = parsed.delivery_lat ?? parsed.delivery_location!.lat;
      const deliveryLng = parsed.delivery_lng ?? parsed.delivery_location!.lng;

      const result = await createOrder({
        customerId: req.user!.sub,
        idempotencyKey: idempotencyKey.trim(),
        restaurantId: parsed.restaurant_id,
        items: parsed.items,
        total: parsed.total,
        deliveryLat,
        deliveryLng,
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replay', 'true');
      }
      return reply.code(result.statusCode).send(result.order);
    },
  );

  app.get(
    '/api/orders/:id',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Orders'],
        summary: 'Fetch an order with current status, total, rider location, and live ETA',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (req) => {
      const { id } = uuidParamSchema.parse(req.params);
      const order = await getOrderById(id);
      assertCanViewOrder(order, req.user!.sub, req.user!.role);
      return order;
    },
  );

  app.post(
    '/api/orders/:id/status',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Orders'],
        summary: 'Transition order status along the legal state machine',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
        body: {
          type: 'object',
          required: ['status'],
          properties: {
            status: {
              type: 'string',
              enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
            },
            reason: { type: 'string' },
          },
        },
      },
    },
    async (req) => {
      const { id } = uuidParamSchema.parse(req.params);
      const body = updateStatusBodySchema.parse(req.body);
      return transitionOrderStatus({
        orderId: id,
        toStatus: body.status,
        actorId: req.user!.sub,
        actorRole: req.user!.role,
        reason: body.reason,
      });
    },
  );
}
