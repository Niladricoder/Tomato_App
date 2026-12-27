import { getPool, withTransaction } from '../../db/pool.js';
import { getEnv } from '../../config/env.js';
import { getRedis, publishOrderEvent, REDIS_KEYS } from '../../redis/client.js';
import { AppError } from '../../lib/errors.js';
import { computeEtaSeconds, encodeGeohash } from '../../lib/geo.js';
import { getBatchCandidateInfo } from '../riders/riders.service.js';
import { enqueueDispatchOrder, enqueueOfferTimeout } from './queue.js';

export interface AcceptOfferResult {
  offer_id: string;
  order_id: string;
  rider_id: string;
  status: 'ACCEPTED';
  is_batched: boolean;
  order: {
    id: string;
    status: string;
    total: number;
    payment_status: string;
    rider_id: string;
    restaurant_id: string;
    customer_id: string;
    surge_multiplier: number;
    batched_with_order_id: string | null;
    eta_seconds: number;
    assigned_at: string;
  };
}

/**
 * M4 Async Dispatch Worker logic:
 * Finds the nearest eligible online rider (expanding radius), prefers batching compatible orders,
 * creates a PENDING offer (30s expiry), and schedules a delayed timeout job.
 */
export async function dispatchOrder(orderId: string, attempt = 1): Promise<{ offered: boolean; offerId?: string; riderId?: string }> {
  const env = getEnv();
  const redis = getRedis();

  // 1. Verify order is still READY and unassigned
  const { rows: orderRows } = await getPool().query<{
    id: string;
    status: string;
    rider_id: string | null;
    restaurant_id: string;
    rest_lat: number;
    rest_lng: number;
    delivery_lat: number;
    delivery_lng: number;
    surge_multiplier: string;
  }>(
    `SELECT o.id, o.status, o.rider_id, o.restaurant_id,
            r.lat AS rest_lat, r.lng AS rest_lng,
            o.delivery_lat, o.delivery_lng, o.surge_multiplier
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId],
  );

  const order = orderRows[0];
  if (!order || order.status !== 'READY' || order.rider_id !== null) {
    return { offered: false };
  }

  // Skip if an active non-expired offer already exists for this order
  const { rows: activeOfferRows } = await getPool().query<{ id: string }>(
    `SELECT id FROM dispatch_offers WHERE order_id = $1 AND status = 'PENDING' AND expires_at > now() LIMIT 1`,
    [orderId],
  );
  if (activeOfferRows.length > 0) {
    return { offered: false };
  }

  // Mark demand in geohash cell (bonus: surge-aware tracking)
  const geohash = encodeGeohash(order.rest_lat, order.rest_lng, 5);
  await redis.sadd(REDIS_KEYS.zoneDemand(geohash), orderId);
  await redis.expire(REDIS_KEYS.zoneDemand(geohash), 180);

  const triedRiders = new Set(await redis.smembers(REDIS_KEYS.orderTried(orderId)));
  const cutoffSec = Date.now() / 1000 - env.RIDER_OFFLINE_SECONDS;

  interface Candidate {
    riderId: string;
    distanceKm: number;
    lat: number;
    lng: number;
    score: number;
    isBatched: boolean;
  }

  let bestCandidate: Candidate | null = null;

  // 2. Expanding radius GEOSEARCH
  for (const radiusKm of env.DISPATCH_RADII_KM) {
    const raw = (await redis.geosearch(
      REDIS_KEYS.ridersGeo,
      'FROMLONLAT',
      order.rest_lng,
      order.rest_lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'COUNT',
      50,
      'WITHDIST',
      'WITHCOORD',
    )) as [string, string, [string, string]][];

    if (!raw || raw.length === 0) continue;

    // Filter out already tried riders first
    const filtered = raw
      .map(([riderId, distStr, coords]) => ({
        riderId,
        distanceKm: Number(distStr),
        lng: Number(coords[0]),
        lat: Number(coords[1]),
      }))
      .filter((c) => !triedRiders.has(c.riderId));

    if (filtered.length === 0) continue;

    // Exact lazy heartbeat check (ensures silent >60s riders are never offered even between reaper ticks)
    const pipe = redis.pipeline();
    for (const c of filtered) {
      pipe.zscore(REDIS_KEYS.ridersLastSeen, c.riderId);
      pipe.scard(REDIS_KEYS.riderPendingOffers(c.riderId));
    }
    const pipeRes = await pipe.exec();

    const freshCandidates: { riderId: string; distanceKm: number; lat: number; lng: number; pendingCount: number }[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const lastSeen = pipeRes?.[i * 2]?.[1];
      const pendingCount = Number(pipeRes?.[i * 2 + 1]?.[1] ?? 0);
      if (lastSeen && Number(lastSeen) >= cutoffSec) {
        freshCandidates.push({ ...filtered[i], pendingCount });
      }
    }

    if (freshCandidates.length === 0) continue;

    // Query authoritative capacity from PostgreSQL
    const candidateIds = freshCandidates.map((c) => c.riderId);
    const { rows: riderRows } = await getPool().query<{
      id: string;
      capacity: number;
      active_order_count: number;
    }>(
      `SELECT id, capacity, active_order_count
       FROM riders
       WHERE id = ANY($1::uuid[]) AND active_order_count < capacity`,
      [candidateIds],
    );
    const riderMap = new Map(riderRows.map((r) => [r.id, r]));

    const scored: Candidate[] = [];
    for (const c of freshCandidates) {
      const r = riderMap.get(c.riderId);
      if (!r) continue;
      // Soft hold: don't flood a rider with more pending offers than remaining capacity
      if (r.active_order_count + c.pendingCount >= r.capacity) continue;

      let score = c.distanceKm;
      let isBatched = false;

      // Bonus: batching 2 compatible orders onto one route
      if (r.active_order_count > 0 && r.capacity >= 2) {
        const batch = await getBatchCandidateInfo(
          c.riderId,
          { lat: order.rest_lat, lng: order.rest_lng },
          { lat: order.delivery_lat, lng: order.delivery_lng },
          { lat: c.lat, lng: c.lng },
        );
        if (!batch.isBatched) continue;
        isBatched = true;
        // Favor compatible batched pickup slightly over a far free rider
        score = c.distanceKm + batch.detourKm * 0.5 - 0.8;
      }

      scored.push({
        riderId: c.riderId,
        distanceKm: Number(c.distanceKm.toFixed(3)),
        lat: c.lat,
        lng: c.lng,
        score: Number(score.toFixed(3)),
        isBatched,
      });
    }

    if (scored.length > 0) {
      scored.sort((a, b) => a.score - b.score);
      bestCandidate = scored[0];
      break;
    }
  }

  // No rider found: mark delay reason and retry with backoff up to DISPATCH_MAX_ATTEMPTS
  if (!bestCandidate) {
    await getPool().query(
      `UPDATE orders SET delay_reason = 'NO_RIDER_AVAILABLE', updated_at = now()
       WHERE id = $1 AND rider_id IS NULL AND status = 'READY'`,
      [orderId],
    );

    if (attempt < env.DISPATCH_MAX_ATTEMPTS) {
      await enqueueDispatchOrder(
        { orderId, attempt: attempt + 1, surgeMultiplier: Number(order.surge_multiplier) },
        env.DISPATCH_RETRY_DELAY_MS,
      );
    }
    return { offered: false };
  }

  // 3. Create offer row in Postgres with server-computed expires_at
  const offerRow = await withTransaction(async (client) => {
    // Re-check order inside transaction to prevent offering an already-assigned order
    const { rows: locked } = await client.query<{ status: string; rider_id: string | null }>(
      `SELECT status, rider_id FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    if (!locked[0] || locked[0].status !== 'READY' || locked[0].rider_id !== null) {
      return null;
    }

    const { rows: inserted } = await client.query<{ id: string }>(
      `INSERT INTO dispatch_offers (order_id, rider_id, status, attempt_number, distance_km, score, is_batched, expires_at)
       VALUES ($1, $2, 'PENDING', $3, $4, $5, $6, now() + ($7 || ' seconds')::interval)
       RETURNING id`,
      [
        orderId,
        bestCandidate.riderId,
        attempt,
        bestCandidate.distanceKm,
        bestCandidate.score,
        bestCandidate.isBatched,
        env.OFFER_TIMEOUT_SECONDS,
      ],
    );
    return inserted[0];
  });

  if (!offerRow) {
    return { offered: false };
  }

  // Soft-hold pending offer in Redis & schedule 30s timeout job
  await redis.sadd(REDIS_KEYS.riderPendingOffers(bestCandidate.riderId), offerRow.id);
  await redis.expire(REDIS_KEYS.riderPendingOffers(bestCandidate.riderId), env.OFFER_TIMEOUT_SECONDS * 2);

  await enqueueOfferTimeout({
    offerId: offerRow.id,
    orderId,
    riderId: bestCandidate.riderId,
  });

  return { offered: true, offerId: offerRow.id, riderId: bestCandidate.riderId };
}

/**
 * Handles the 30-second timeout job idempotently.
 * If still PENDING, expires it, blacklists the rider for this order, and offers to next nearest rider.
 */
export async function handleOfferTimeout(offerId: string): Promise<{ expired: boolean }> {
  const redis = getRedis();

  const { rows } = await getPool().query<{
    order_id: string;
    rider_id: string;
    attempt_number: number;
  }>(
    `UPDATE dispatch_offers
     SET status = 'EXPIRED', responded_at = now()
     WHERE id = $1 AND status = 'PENDING'
     RETURNING order_id, rider_id, attempt_number`,
    [offerId],
  );

  if (rows.length === 0) {
    return { expired: false };
  }

  const { order_id: orderId, rider_id: riderId, attempt_number: attempt } = rows[0];
  await redis.srem(REDIS_KEYS.riderPendingOffers(riderId), offerId);
  await redis.sadd(REDIS_KEYS.orderTried(orderId), riderId);
  await redis.expire(REDIS_KEYS.orderTried(orderId), 3600);

  // Flag churn if multiple offers timed out
  if (attempt >= 2) {
    await getPool().query(
      `UPDATE orders SET delay_reason = 'OFFER_TIMEOUT_CHURN', updated_at = now()
       WHERE id = $1 AND rider_id IS NULL AND status = 'READY'`,
      [orderId],
    );
  }

  await enqueueDispatchOrder({ orderId, attempt: attempt + 1 });
  return { expired: true };
}

/**
 * CRITICAL CONCURRENCY PATH (M4):
 * Atomic acceptance using deterministic lock ordering (order -> rider -> offer),
 * DB server time expiry check, partial unique index, and CHECK constraint.
 * Guarantees ZERO double assignment and ZERO over-capacity under parallel load.
 */
export async function acceptOffer(riderId: string, offerId: string): Promise<AcceptOfferResult> {
  // Read order_id first so we lock tables in strict deterministic order: orders -> riders -> dispatch_offers
  const { rows: lookup } = await getPool().query<{ order_id: string; rider_id: string }>(
    `SELECT order_id, rider_id FROM dispatch_offers WHERE id = $1`,
    [offerId],
  );

  if (lookup.length === 0) {
    throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found', { offer_id: offerId });
  }
  if (lookup[0].rider_id !== riderId) {
    throw new AppError(403, 'FORBIDDEN', 'This offer does not belong to the specified rider');
  }

  const orderId = lookup[0].order_id;
  let expiredDuringAccept = false;

  const txResult = await withTransaction(async (client) => {
    // Lock 1: Order row
    const { rows: orderRows } = await client.query<{
      id: string;
      status: string;
      payment_status: string;
      total: string;
      rider_id: string | null;
      restaurant_id: string;
      customer_id: string;
      delivery_lat: number;
      delivery_lng: number;
      surge_multiplier: string;
    }>(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);

    const order = orderRows[0];
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found', { order_id: orderId });
    }

    // Lock 2: Rider row
    const { rows: riderRows } = await client.query<{
      id: string;
      capacity: number;
      active_order_count: number;
      last_lat: number | null;
      last_lng: number | null;
      avg_speed_kmh: number;
    }>(`SELECT * FROM riders WHERE id = $1 FOR UPDATE`, [riderId]);

    const rider = riderRows[0];
    if (!rider) {
      throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found', { rider_id: riderId });
    }

    // Lock 3: Offer row + server-time expiry check
    const { rows: offerRows } = await client.query<{
      id: string;
      status: string;
      is_batched: boolean;
      is_expired: boolean;
    }>(
      `SELECT id, status, is_batched, (expires_at <= now()) AS is_expired
       FROM dispatch_offers
       WHERE id = $1 AND rider_id = $2
       FOR UPDATE`,
      [offerId, riderId],
    );

    const offer = offerRows[0];
    if (!offer) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found', { offer_id: offerId });
    }

    if (offer.status === 'PENDING' && offer.is_expired) {
      // Persist expiry so future attempts see EXPIRED cleanly; commit then throw after tx.
      await client.query(
        `UPDATE dispatch_offers SET status = 'EXPIRED', responded_at = now() WHERE id = $1`,
        [offerId],
      );
      expiredDuringAccept = true;
      return null;
    }

    if (offer.status !== 'PENDING') {
      throw new AppError(
        409,
        offer.status === 'EXPIRED' ? 'OFFER_EXPIRED' : 'OFFER_NOT_PENDING',
        `Offer is no longer pending (current status: ${offer.status})`,
        { offer_id: offerId, status: offer.status },
      );
    }

    if (order.rider_id !== null || order.status !== 'READY') {
      await client.query(
        `UPDATE dispatch_offers SET status = 'SUPERSEDED', responded_at = now() WHERE id = $1`,
        [offerId],
      );
      throw new AppError(
        409,
        order.rider_id !== null ? 'ORDER_ALREADY_ASSIGNED' : 'INVALID_ORDER_STATE',
        order.rider_id !== null
          ? 'Order has already been assigned to another rider'
          : `Order is not ready for dispatch (status: ${order.status})`,
        { order_id: orderId, status: order.status },
      );
    }

    if (rider.active_order_count >= rider.capacity) {
      throw new AppError(
        409,
        'RIDER_AT_CAPACITY',
        `Rider is already at maximum capacity (${rider.capacity})`,
        { rider_id: riderId, active_order_count: rider.active_order_count, capacity: rider.capacity },
      );
    }

    // Check if batching with an existing active order
    let batchedWithOrderId: string | null = null;
    if (rider.active_order_count > 0) {
      const { rows: existingOrders } = await client.query<{ id: string }>(
        `SELECT id FROM orders WHERE rider_id = $1 AND status IN ('READY', 'PICKED_UP') LIMIT 1`,
        [riderId],
      );
      batchedWithOrderId = existingOrders[0]?.id ?? null;
    }

    await client.query(
      `UPDATE dispatch_offers SET status = 'ACCEPTED', responded_at = now(), is_batched = $2 WHERE id = $1`,
      [offerId, batchedWithOrderId !== null || offer.is_batched],
    );

    // Supersede any other lingering pending offers for this order
    await client.query(
      `UPDATE dispatch_offers
       SET status = 'SUPERSEDED', responded_at = now()
       WHERE order_id = $1 AND id <> $2 AND status = 'PENDING'`,
      [orderId, offerId],
    );

    const { rows: updatedOrders } = await client.query<{ assigned_at: Date }>(
      `UPDATE orders
       SET rider_id = $1,
           assigned_at = now(),
           batched_with_order_id = $2,
           delay_reason = NULL,
           version = version + 1,
           updated_at = now()
       WHERE id = $3
       RETURNING assigned_at`,
      [riderId, batchedWithOrderId, orderId],
    );

    await client.query(
      `UPDATE riders SET active_order_count = active_order_count + 1 WHERE id = $1`,
      [riderId],
    );

    await client.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_id, actor_role, reason, metadata)
       VALUES ($1, 'READY', 'READY', $2, 'rider', 'RIDER_ASSIGNED', $3::jsonb)`,
      [orderId, riderId, JSON.stringify({ offer_id: offerId, batched_with_order_id: batchedWithOrderId })],
    );

    const { rows: restRows } = await client.query<{ lat: number; lng: number }>(
      `SELECT lat, lng FROM restaurants WHERE id = $1`,
      [order.restaurant_id],
    );
    const restLoc = restRows[0] ?? { lat: order.delivery_lat, lng: order.delivery_lng };

    return {
      order,
      assignedAt: updatedOrders[0].assigned_at.toISOString(),
      batchedWithOrderId,
      isBatched: batchedWithOrderId !== null || offer.is_batched,
      restLoc,
      riderLoc:
        rider.last_lat !== null && rider.last_lng !== null
          ? { lat: rider.last_lat, lng: rider.last_lng }
          : null,
      riderSpeedKmh: rider.avg_speed_kmh,
    };
  });

  if (expiredDuringAccept || !txResult) {
    await getRedis().srem(REDIS_KEYS.riderPendingOffers(riderId), offerId);
    throw new AppError(409, 'OFFER_EXPIRED', 'Dispatch offer has expired (30s timeout exceeded)', {
      offer_id: offerId,
    });
  }

  // Post-commit Redis updates & realtime event
  const redis = getRedis();
  const restRowsGeohash = encodeGeohash(txResult.restLoc.lat, txResult.restLoc.lng, 5);
  await Promise.all([
    redis.sadd(REDIS_KEYS.riderActiveOrders(riderId), orderId),
    redis.expire(REDIS_KEYS.riderActiveOrders(riderId), 21600),
    redis.srem(REDIS_KEYS.riderPendingOffers(riderId), offerId),
    redis.srem(REDIS_KEYS.zoneDemand(restRowsGeohash), orderId),
  ]);

  const etaSeconds = computeEtaSeconds({
    status: 'READY',
    restaurant: txResult.restLoc,
    customer: { lat: txResult.order.delivery_lat, lng: txResult.order.delivery_lng },
    rider: txResult.riderLoc,
    riderSpeedKmh: txResult.riderSpeedKmh,
  });

  await publishOrderEvent(orderId, {
    type: 'status',
    event: 'order.assigned',
    order_id: orderId,
    status: 'READY',
    rider_id: riderId,
    batched_with_order_id: txResult.batchedWithOrderId,
    eta_seconds: etaSeconds,
    eta_at: new Date(Date.now() + etaSeconds * 1000).toISOString(),
    updated_at: txResult.assignedAt,
  });

  return {
    offer_id: offerId,
    order_id: orderId,
    rider_id: riderId,
    status: 'ACCEPTED',
    is_batched: txResult.isBatched,
    order: {
      id: txResult.order.id,
      status: txResult.order.status,
      total: Number(txResult.order.total),
      payment_status: txResult.order.payment_status,
      rider_id: riderId,
      restaurant_id: txResult.order.restaurant_id,
      customer_id: txResult.order.customer_id,
      surge_multiplier: Number(txResult.order.surge_multiplier),
      batched_with_order_id: txResult.batchedWithOrderId,
      eta_seconds: etaSeconds,
      assigned_at: txResult.assignedAt,
    },
  };
}
