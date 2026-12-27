import { z } from 'zod';
import { withTransaction } from '../../db/pool.js';
import { getEnv } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { verifyWebhookSignature } from '../../lib/webhook.js';
import { publishOrderEvent } from '../../redis/client.js';

const webhookPayloadSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({
    order_id: z.string().uuid(),
    amount: z.coerce.number().nonnegative(),
  }),
});

export interface WebhookProcessResult {
  received: true;
  duplicate: boolean;
  event_id: string;
  order_id: string;
  payment_status: string;
}

/**
 * M6: Verifies raw-body HMAC-SHA256 X-Signature header, rejects replays outside tolerance window,
 * deduplicates event idempotently, verifies amount matches order total, and updates payment_status.
 */
export async function processPaymentWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined,
): Promise<WebhookProcessResult> {
  const env = getEnv();

  // 1. Verify HMAC-SHA256 signature & replay window on exact raw bytes
  verifyWebhookSignature({
    header: signatureHeader,
    rawBody,
    secret: env.WEBHOOK_SECRET,
    toleranceSeconds: env.WEBHOOK_TOLERANCE_SECONDS,
  });

  // 2. Parse & validate JSON payload
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Webhook body is not valid JSON');
  }
  const event = webhookPayloadSchema.parse(parsedJson);

  // 3. Idempotent transactional update
  const result = await withTransaction(async (client) => {
    const insertEvent = await client.query(
      `INSERT INTO payment_events (event_id, order_id, event_type, amount, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.data.order_id, event.type, event.data.amount, JSON.stringify(event)],
    );

    if (insertEvent.rowCount === 0) {
      const { rows } = await client.query<{ payment_status: string }>(
        `SELECT payment_status FROM orders WHERE id = $1`,
        [event.data.order_id],
      );
      return {
        received: true as const,
        duplicate: true,
        event_id: event.id,
        order_id: event.data.order_id,
        payment_status: rows[0]?.payment_status ?? 'UNKNOWN',
      };
    }

    const { rows: orderRows } = await client.query<{
      id: string;
      status: string;
      total: string;
      payment_status: string;
    }>(`SELECT id, status, total, payment_status FROM orders WHERE id = $1 FOR UPDATE`, [
      event.data.order_id,
    ]);

    const order = orderRows[0];
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order referenced by payment webhook not found', {
        order_id: event.data.order_id,
      });
    }

    // Protect against amount spoofing (allow 1 cent floating rounding tolerance)
    const orderTotal = Number(order.total);
    if (Math.abs(event.data.amount - orderTotal) > 0.01) {
      throw new AppError(
        400,
        'PAYMENT_AMOUNT_MISMATCH',
        `Payment amount (${event.data.amount}) does not match order total (${orderTotal})`,
        { order_id: order.id, expected: orderTotal, received: event.data.amount },
      );
    }

    const nextPaymentStatus = event.type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED';
    await client.query(
      `UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2`,
      [nextPaymentStatus, order.id],
    );

    await client.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_role, reason, metadata)
       VALUES ($1, $2, $2, 'admin', $3, $4::jsonb)`,
      [
        order.id,
        order.status,
        event.type === 'payment.succeeded' ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED',
        JSON.stringify({ event_id: event.id, amount: event.data.amount }),
      ],
    );

    return {
      received: true as const,
      duplicate: false,
      event_id: event.id,
      order_id: order.id,
      payment_status: nextPaymentStatus,
    };
  });

  if (!result.duplicate) {
    await publishOrderEvent(result.order_id, {
      type: 'payment',
      order_id: result.order_id,
      payment_status: result.payment_status,
      event_id: result.event_id,
      updated_at: new Date().toISOString(),
    });
  }

  return result;
}
