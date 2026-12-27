import crypto from 'node:crypto';
import { getPool, withTransaction } from '../../db/pool.js';
import { getRedis, publishOrderEvent, REDIS_KEYS } from '../../redis/client.js';
import { AppError } from '../../lib/errors.js';
import { computeEtaSeconds, computeSurgeMultiplier, encodeGeohash } from '../../lib/geo.js';
import {
  isTerminalStatus,
  validateOrderTransition,
  type OrderStatus,
  type PaymentStatus,
  type Role,
} from '../../lib/state-machine.js';
import { enqueueDispatchOrder } from '../dispatch/queue.js';
import { getRiderLiveLocation } from '../riders/riders.service.js';

export interface OrderItemInput {
  name: string;
  qty: number;
  price: number;
}

export interface CreateOrderInput {
  customerId: string;
  idempotencyKey: string;
  restaurantId: string;
  items?: OrderItemInput[];
  total?: number;
  deliveryLat: number;
  deliveryLng: number;
}

export interface OrderDto {
  id: string;
  status: OrderStatus;
  total: number;
  payment_status: PaymentStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  delivery_lat: number;
  delivery_lng: number;
  items: OrderItemInput[];
  surge_multiplier: number;
  batched_with_order_id: string | null;
  delay_reason: string | null;
  eta_seconds: number;
  eta_at: string | null;
  rider_location: { lat: number; lng: number; updated_at: string; online: boolean } | null;
  placed_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  assigned_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  updated_at: string;
}

interface OrderDbRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: string;
  delivery_lat: number;
  delivery_lng: number;
  items: OrderItemInput[];
  surge_multiplier: string;
  batched_with_order_id: string | null;
  delay_reason: string | null;
  placed_at: Date;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  updated_at: Date;
  rest_lat: number;
  rest_lng: number;
}

function canonicalHash(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function mapOrderRow(
  row: OrderDbRow,
  riderLoc: { lat: number; lng: number; speed_kmh: number; updated_at: string; online: boolean } | null,
): OrderDto {
  const etaSeconds = computeEtaSeconds({
    status: row.status,
    restaurant: { lat: row.rest_lat, lng: row.rest_lng },
    customer: { lat: row.delivery_lat, lng: row.delivery_lng },
    rider: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
    riderSpeedKmh: riderLoc?.speed_kmh ?? null,
  });

  return {
    id: row.id,
    status: row.status,
    total: Number(row.total),
    payment_status: row.payment_status,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    rider_id: row.rider_id,
    delivery_lat: row.delivery_lat,
    delivery_lng: row.delivery_lng,
    items: Array.isArray(row.items) ? row.items : [],
    surge_multiplier: Number(row.surge_multiplier),
    batched_with_order_id: row.batched_with_order_id,
    delay_reason: row.delay_reason,
    eta_seconds: etaSeconds,
    eta_at: isTerminalStatus(row.status) ? null : new Date(Date.now() + etaSeconds * 1000).toISOString(),
    rider_location: riderLoc
      ? {
          lat: riderLoc.lat,
          lng: riderLoc.lng,
          updated_at: riderLoc.updated_at,
          online: riderLoc.online,
        }
      : null,
    placed_at: row.placed_at.toISOString(),
    accepted_at: row.accepted_at ? row.accepted_at.toISOString() : null,
    ready_at: row.ready_at ? row.ready_at.toISOString() : null,
    assigned_at: row.assigned_at ? row.assigned_at.toISOString() : null,
    picked_up_at: row.picked_up_at ? row.picked_up_at.toISOString() : null,
    delivered_at: row.delivered_at ? row.delivered_at.toISOString() : null,
    cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    updated_at: row.updated_at.toISOString(),
  };
}

export async function createOrder(input: CreateOrderInput): Promise<{ statusCode: number; order: OrderDto; replayed: boolean }> {
  const computedItemsTotal = input.items?.reduce((sum, item) => sum + item.qty * item.price, 0);
  const total = input.total ?? computedItemsTotal;
  if (total === undefined || !Number.isFinite(total) || total < 0) {
    throw new AppError(400, 'INVALID_TOTAL', 'Provide a valid non-negative total or items array');
  }
  const roundedTotal = Math.round(total * 100) / 100;

  const requestHash = canonicalHash({
    restaurantId: input.restaurantId,
    items: input.items ?? [],
    total: roundedTotal,
    deliveryLat: input.deliveryLat,
    deliveryLng: input.deliveryLng,
  });

  // Lookup restaurant & compute bonus surge multiplier outside lock
  const { rows: restRows } = await getPool().query<{ id: string; lat: number; lng: number }>(
    `SELECT id, lat, lng FROM restaurants WHERE id = $1`,
    [input.restaurantId],
  );
  if (restRows.length === 0) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found', {
      restaurant_id: input.restaurantId,
    });
  }
  const restaurant = restRows[0];

  const geohash = encodeGeohash(restaurant.lat, restaurant.lng, 5);
  let surgeMultiplier = 1.0;
  try {
    const [demand, supply] = await Promise.all([
      getRedis().scard(REDIS_KEYS.zoneDemand(geohash)),
      getRedis().scard(REDIS_KEYS.zoneSupply(geohash)),
    ]);
    surgeMultiplier = computeSurgeMultiplier(demand, supply);
  } catch {
    surgeMultiplier = 1.0;
  }

  return withTransaction(async (client) => {
    // Check idempotency key first with row lock protection
    const { rows: existingKeys } = await client.query<{
      request_hash: string;
      response_code: number;
      response_body: OrderDto;
    }>(
      `SELECT request_hash, response_code, response_body
       FROM idempotency_keys
       WHERE key = $1 AND actor_id = $2`,
      [input.idempotencyKey, input.customerId],
    );

    if (existingKeys.length > 0) {
      const existing = existingKeys[0];
      if (existing.request_hash !== requestHash) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'Idempotency-Key was already used with a different request payload',
        );
      }
      return {
        statusCode: 200,
        order: existing.response_body,
        replayed: true,
      };
    }

    // Reserve idempotency key before creating order (handles concurrent duplicate POSTs)
    const placeholder = await client.query(
      `INSERT INTO idempotency_keys (key, actor_id, request_hash, response_code, response_body)
       VALUES ($1, $2, $3, 201, '{}'::jsonb)
       ON CONFLICT (key, actor_id) DO NOTHING
       RETURNING key`,
      [input.idempotencyKey, input.customerId, requestHash],
    );

    if (placeholder.rowCount === 0) {
      // Lost race to an identical concurrent request — read winner
      const { rows: winner } = await client.query<{
        request_hash: string;
        response_body: OrderDto;
      }>(
        `SELECT request_hash, response_body
         FROM idempotency_keys
         WHERE key = $1 AND actor_id = $2`,
        [input.idempotencyKey, input.customerId],
      );
      if (!winner[0] || winner[0].request_hash !== requestHash) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'Idempotency-Key was already used with a different request payload',
        );
      }
      return { statusCode: 200, order: winner[0].response_body, replayed: true };
    }

    const { rows: inserted } = await client.query<Omit<OrderDbRow, 'rest_lat' | 'rest_lng'>>(
      `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, total, delivery_lat, delivery_lng, items, surge_multiplier)
       VALUES ($1, $2, 'PLACED', 'PENDING', $3, $4, $5, $6::jsonb, $7)
       RETURNING *`,
      [
        input.customerId,
        input.restaurantId,
        roundedTotal,
        input.deliveryLat,
        input.deliveryLng,
        JSON.stringify(input.items ?? []),
        surgeMultiplier,
      ],
    );

    const row: OrderDbRow = {
      ...inserted[0],
      rest_lat: restaurant.lat,
      rest_lng: restaurant.lng,
    };

    await client.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_id, actor_role, reason)
       VALUES ($1, NULL, 'PLACED', $2, 'customer', 'ORDER_CREATED')`,
      [row.id, input.customerId],
    );

    const dto = mapOrderRow(row, null);

    await client.query(
      `UPDATE idempotency_keys SET response_code = 201, response_body = $3::jsonb
       WHERE key = $1 AND actor_id = $2`,
      [input.idempotencyKey, input.customerId, JSON.stringify(dto)],
    );

    return { statusCode: 201, order: dto, replayed: false };
  });
}

export async function getOrderById(orderId: string): Promise<OrderDto> {
  const { rows } = await getPool().query<OrderDbRow>(
    `SELECT o.*, r.lat AS rest_lat, r.lng AS rest_lng
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found', { order_id: orderId });
  }
  const riderLoc = row.rider_id ? await getRiderLiveLocation(row.rider_id) : null;
  return mapOrderRow(row, riderLoc);
}

export async function listOrdersForActor(actorId: string, role: Role): Promise<OrderDto[]> {
  const filters: Record<Role, { sql: string; values: string[] }> = {
    customer: { sql: 'o.customer_id = $1', values: [actorId] },
    restaurant: { sql: 'o.restaurant_id = $1', values: [actorId] },
    rider: { sql: 'o.rider_id = $1', values: [actorId] },
    admin: { sql: 'TRUE', values: [] },
  };
  const filter = filters[role];
  const { rows } = await getPool().query<OrderDbRow>(
    `SELECT o.*, r.lat AS rest_lat, r.lng AS rest_lng
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE ${filter.sql}
     ORDER BY o.placed_at DESC
     LIMIT 100`,
    filter.values,
  );
  return Promise.all(
    rows.map(async (row) => {
      const riderLoc = row.rider_id ? await getRiderLiveLocation(row.rider_id) : null;
      return mapOrderRow(row, riderLoc);
    }),
  );
}

export function assertCanViewOrder(order: Pick<OrderDto, 'customer_id' | 'restaurant_id' | 'rider_id'>, userId: string, role: Role): void {
  if (role === 'admin') return;
  if (role === 'customer' && order.customer_id === userId) return;
  if (role === 'restaurant' && order.restaurant_id === userId) return;
  if (role === 'rider' && order.rider_id === userId) return;
  throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this order');
}

export async function transitionOrderStatus(params: {
  orderId: string;
  toStatus: OrderStatus;
  actorId: string;
  actorRole: Role;
  reason?: string;
}): Promise<OrderDto> {
  const { orderId, toStatus, actorId, actorRole, reason } = params;

  const txResult = await withTransaction(async (client) => {
    // Lock order row to serialize concurrent transitions
    const { rows } = await client.query<OrderDbRow>(
      `SELECT o.*, r.lat AS rest_lat, r.lng AS rest_lng
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1
       FOR UPDATE OF o`,
      [orderId],
    );

    const order = rows[0];
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found', { order_id: orderId });
    }

    validateOrderTransition({
      orderId,
      from: order.status,
      to: toStatus,
      paymentStatus: order.payment_status,
      actorRole,
      actorId,
      customerId: order.customer_id,
      restaurantId: order.restaurant_id,
      riderId: order.rider_id,
    });

    const tsColMap: Partial<Record<OrderStatus, string>> = {
      ACCEPTED: 'accepted_at',
      READY: 'ready_at',
      PICKED_UP: 'picked_up_at',
      DELIVERED: 'delivered_at',
      CANCELLED: 'cancelled_at',
    };
    const tsCol = tsColMap[toStatus];
    const setTs = tsCol ? `, ${tsCol} = now()` : '';

    const { rows: updatedRows } = await client.query<Omit<OrderDbRow, 'rest_lat' | 'rest_lng'>>(
      `UPDATE orders
       SET status = $1,
           delay_reason = CASE WHEN $1 IN ('DELIVERED', 'CANCELLED') THEN NULL ELSE delay_reason END,
           version = version + 1,
           updated_at = now()
           ${setTs}
       WHERE id = $2
       RETURNING *`,
      [toStatus, orderId],
    );

    await client.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_id, actor_role, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orderId, order.status, toStatus, actorId, actorRole, reason ?? null],
    );

    // Release rider slot on terminal transitions
    let releasedRiderId: string | null = null;
    if (isTerminalStatus(toStatus) && order.rider_id) {
      await client.query(
        `UPDATE riders SET active_order_count = GREATEST(0, active_order_count - 1) WHERE id = $1`,
        [order.rider_id],
      );
      releasedRiderId = order.rider_id;
    }

    // Cancel lingering pending offers if order is cancelled
    if (toStatus === 'CANCELLED') {
      await client.query(
        `UPDATE dispatch_offers SET status = 'SUPERSEDED', responded_at = now()
         WHERE order_id = $1 AND status = 'PENDING'`,
        [orderId],
      );
    }

    // Transactional outbox: when order becomes READY, record dispatch job atomically
    let outboxId: string | null = null;
    if (toStatus === 'READY') {
      const payload = {
        orderId,
        attempt: 1,
        surgeMultiplier: Number(order.surge_multiplier),
      };
      const { rows: outboxRows } = await client.query<{ id: string }>(
        `INSERT INTO outbox_events (topic, payload) VALUES ('dispatch.order', $1::jsonb) RETURNING id`,
        [JSON.stringify(payload)],
      );
      outboxId = outboxRows[0]?.id ?? null;
    }

    return {
      row: {
        ...updatedRows[0],
        rest_lat: order.rest_lat,
        rest_lng: order.rest_lng,
      } as OrderDbRow,
      fromStatus: order.status,
      releasedRiderId,
      outboxId,
    };
  });

  // Post-commit side effects: instant async dispatch enqueue (outbox guarantees durability on crash)
  if (toStatus === 'READY' && txResult.outboxId) {
    try {
      await enqueueDispatchOrder({
        orderId,
        attempt: 1,
        surgeMultiplier: Number(txResult.row.surge_multiplier),
      });
      await getPool().query(`UPDATE outbox_events SET published_at = now() WHERE id = $1`, [
        txResult.outboxId,
      ]);
    } catch {
      // Outbox relay in worker will pick this up automatically within 5s.
    }
  }

  if (txResult.releasedRiderId) {
    await getRedis().srem(REDIS_KEYS.riderActiveOrders(txResult.releasedRiderId), orderId);
  }

  const riderLoc = txResult.row.rider_id ? await getRiderLiveLocation(txResult.row.rider_id) : null;
  const dto = mapOrderRow(txResult.row, riderLoc);

  // Fan out real-time status event over Redis Pub/Sub
  await publishOrderEvent(orderId, {
    type: 'status',
    order_id: orderId,
    from_status: txResult.fromStatus,
    status: dto.status,
    rider_id: dto.rider_id,
    eta_seconds: dto.eta_seconds,
    eta_at: dto.eta_at,
    updated_at: dto.updated_at,
  });

  return dto;
}
