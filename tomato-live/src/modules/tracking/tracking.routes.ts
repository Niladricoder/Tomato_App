import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { subscribeOrderTrack } from '../../redis/client.js';
import { assertCanViewOrder, getOrderById } from '../orders/orders.service.js';

const paramSchema = z.object({
  id: z.string().uuid(),
});

/**
 * M5: Server-Sent Events (SSE) realtime order tracking gateway.
 * Sends an immediate snapshot, then streams multiplexed Redis Pub/Sub events with live ETA.
 */
export async function trackingRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/orders/:id/track',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Tracking'],
        summary: 'Subscribe to live order status, rider location, and ETA via SSE',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (req, reply) => {
      const { id } = paramSchema.parse(req.params);
      const order = await getOrderById(id);
      assertCanViewOrder(order, req.user!.sub, req.user!.role);

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      raw.flushHeaders();

      let seq = 1;
      const sendEvent = (eventName: string, data: unknown) => {
        if (raw.writableEnded || raw.destroyed) return;
        raw.write(`id: ${seq++}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      // Emit initial snapshot immediately so client never waits blankly
      sendEvent('snapshot', {
        type: 'snapshot',
        order_id: order.id,
        status: order.status,
        payment_status: order.payment_status,
        rider_id: order.rider_id,
        rider_location: order.rider_location,
        eta_seconds: order.eta_seconds,
        eta_at: order.eta_at,
        updated_at: order.updated_at,
      });

      const unsubscribe = await subscribeOrderTrack(id, (rawJson) => {
        try {
          const payload = JSON.parse(rawJson) as { type?: string };
          sendEvent(payload.type ?? 'update', payload);
        } catch {
          sendEvent('update', { raw: rawJson });
        }
      });

      // Keep-alive comment every 15s to prevent idle load-balancer disconnects
      const heartbeat = setInterval(() => {
        if (raw.writableEnded || raw.destroyed) return;
        raw.write(': keep-alive\n\n');
      }, 15_000);

      const cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe().catch(() => {});
      };

      req.raw.on('close', cleanup);
      raw.on('error', cleanup);
    },
  );
}
