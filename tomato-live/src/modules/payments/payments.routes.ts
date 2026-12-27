import type { FastifyInstance } from 'fastify';
import { processPaymentWebhook } from './payments.service.js';

/**
 * Encapsulated route plugin that keeps the exact raw Buffer body for HMAC-SHA256 verification.
 */
export async function paymentRoutes(app: FastifyInstance): Promise<void> {
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (_req, body, done) => {
      done(null, body);
    },
  );

  app.post(
    '/api/payments/webhook',
    {
      schema: {
        tags: ['Payments'],
        summary: 'Signed payment webhook receiver (HMAC-SHA256 + replay guard + idempotent)',
        headers: {
          type: 'object',
          properties: {
            'x-signature': {
              type: 'string',
              description: 't=<unix_seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>',
            },
          },
          required: ['x-signature'],
        },
        body: {
          type: 'object',
          required: ['id', 'type', 'data'],
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['payment.succeeded', 'payment.failed'] },
            data: {
              type: 'object',
              required: ['order_id', 'amount'],
              properties: {
                order_id: { type: 'string', format: 'uuid' },
                amount: { type: 'number' },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
      const signature = req.headers['x-signature'];
      const headerValue = Array.isArray(signature) ? signature[0] : signature;
      const result = await processPaymentWebhook(rawBody, headerValue);
      return reply.code(200).send(result);
    },
  );
}
