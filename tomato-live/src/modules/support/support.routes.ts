import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { askOrderSupport } from './support.service.js';
import { getOpsDelaySummary } from './delay-classifier.js';

const askBodySchema = z.object({
  order_id: z.string().uuid(),
  question: z.string().min(1).max(500),
});

export async function supportRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/support/ask',
    {
      preHandler: [
        authenticate,
        rateLimit({ scope: 'support_ask', limit: 20, windowSeconds: 60 }),
      ],
      schema: {
        tags: ['AI Support'],
        summary: 'Ask order support grounded in real order data via tool calls',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['order_id', 'question'],
          properties: {
            order_id: { type: 'string', format: 'uuid' },
            question: { type: 'string', example: 'Where is my order and why is it late?' },
          },
        },
      },
    },
    async (req) => {
      const body = askBodySchema.parse(req.body);
      return askOrderSupport({
        orderId: body.order_id,
        question: body.question,
        actorId: req.user!.sub,
        actorRole: req.user!.role,
      });
    },
  );

  app.get(
    '/api/ops/delays',
    {
      preHandler: [requireRole('admin')],
      schema: {
        tags: ['Ops'],
        summary: 'Summary of active delayed orders grouped by classified delay reason',
        security: [{ bearerAuth: [] }],
      },
    },
    async () => getOpsDelaySummary(),
  );
}
