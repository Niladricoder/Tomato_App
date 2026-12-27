import { getPool, withTransaction } from '../../db/pool.js';
import { getEnv } from '../../config/env.js';
import { getRedis, publishOrderEvent, REDIS_KEYS } from '../../redis/client.js';
import { AppError } from '../../lib/errors.js';
import {
  computeEtaSeconds,
  encodeGeohash,
  evaluateBatchCompatibility,
  haversineKm,
  smoothSpeedKmh,
  type LatLng,
} from '../../lib/geo.js';

export interface RiderLocationInput {
  lat: number;
  lng: number;
  speed_kmh?: number;
  heading?: number;
  recorded_at?: string;
}

export interface RiderOfferItem {
  offer_id: string;
  order_id: string;
  offered_at: string;
  expires_at: string;
  distance_km: number | null;
  is_batched: boolean;
}

/**
 * M3: High-frequency location ingestion using a single Redis Pipeline.
 * Never hits Postgres synchronously; a background flusher batches durability writes.
 */
export async function recordRiderLocation(
  riderId: string,
  input: RiderLocationInput,
): Promise<{ ok: true; rider_id: string; status: 'ONLINE'; updated_at: string; active_orders: number }> {
  const redis = getRedis();
  const nowMs = Date.now();
  const nowSec = nowMs / 1000;
  const updatedAt = new Date(nowMs).toISOString();

  const prevLoc = await redis.hgetall(REDIS_KEYS.riderLoc(riderId));
  let computedSpeed = input.speed_kmh;
  if (computedSpeed === undefined && prevLoc.lat && prevLoc.lng && prevLoc.updated_at) {
    const dtHours = (nowMs - Date.parse(prevLoc.updated_at)) / 3_600_000;
    if (dtHours > 0.0002 && dtHours < 0.1) {
      const distKm = haversineKm(
        { lat: Number(prevLoc.lat), lng: Number(prevLoc.lng) },
        { lat: input.lat, lng: input.lng },
      );
      computedSpeed = distKm / dtHours;
    }
  }
  const prevAvg = prevLoc.speed_kmh ? Number(prevLoc.speed_kmh) : 22;
  const emaSpeed = smoothSpeedKmh(prevAvg, computedSpeed);

  const geohash = encodeGeohash(input.lat, input.lng, 5);
  const pipeline = redis.pipeline();
  pipeline.geoadd(REDIS_KEYS.ridersGeo, input.lng, input.lat, riderId);
  pipeline.zadd(REDIS_KEYS.ridersLastSeen, nowSec, riderId);
  pipeline.hset(REDIS_KEYS.riderLoc(riderId), {
    lat: String(input.lat),
    lng: String(input.lng),
    speed_kmh: String(Number(emaSpeed.toFixed(2))),
    heading: String(input.heading ?? 0),
    geohash,
    updated_at: updatedAt,
  });
  pipeline.expire(REDIS_KEYS.riderLoc(riderId), 180);
  pipeline.smembers(REDIS_KEYS.riderActiveOrders(riderId));
  // Bonus: refresh zone supply heartbeat
  pipeline.sadd(REDIS_KEYS.zoneSupply(geohash), riderId);
  pipeline.expire(REDIS_KEYS.zoneSupply(geohash), 120);

  const results = await pipeline.exec();
  const activeOrderIds = (results?.[4]?.[1] as string[] | undefined) ?? [];

  // Fan out live GPS + updated ETA to all customers tracking orders assigned to this rider.
  if (activeOrderIds.length > 0) {
    const { rows } = await getPool().query<{
      id: string;
      status: string;
      rest_lat: number;
      rest_lng: number;
      delivery_lat: number;
      delivery_lng: number;
    }>(
      `SELECT o.id, o.status, r.lat AS rest_lat, r.lng AS rest_lng, o.delivery_lat, o.delivery_lng
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = ANY($1::uuid[]) AND o.status IN ('READY', 'PICKED_UP')`,
      [activeOrderIds],
    );

    await Promise.all(
      rows.map(async (order) => {
        const etaSeconds = computeEtaSeconds({
          status: order.status,
          restaurant: { lat: order.rest_lat, lng: order.rest_lng },
          customer: { lat: order.delivery_lat, lng: order.delivery_lng },
          rider: { lat: input.lat, lng: input.lng },
          riderSpeedKmh: emaSpeed,
        });
        await publishOrderEvent(order.id, {
          type: 'location',
          order_id: order.id,
          status: order.status,
          rider_id: riderId,
          lat: input.lat,
          lng: input.lng,
          speed_kmh: Number(emaSpeed.toFixed(1)),
          eta_seconds: etaSeconds,
          eta_at: new Date(nowMs + etaSeconds * 1000).toISOString(),
          updated_at: updatedAt,
        });
      }),
    );
  }

  return {
    ok: true,
    rider_id: riderId,
    status: 'ONLINE',
    updated_at: updatedAt,
    active_orders: activeOrderIds.length,
  };
}

/**
 * Eval hook & rider polling endpoint: returns only active, non-expired PENDING offers.
 */
export async function getActiveOffersForRider(riderId: string): Promise<RiderOfferItem[]> {
  const { rows } = await getPool().query<{
    id: string;
    order_id: string;
    offered_at: Date;
    expires_at: Date;
    distance_km: number | null;
    is_batched: boolean;
  }>(
    `SELECT id, order_id, offered_at, expires_at, distance_km, is_batched
     FROM dispatch_offers
     WHERE rider_id = $1
       AND status = 'PENDING'
       AND expires_at > now()
     ORDER BY offered_at ASC`,
    [riderId],
  );

  return rows.map((r) => ({
    offer_id: r.id,
    order_id: r.order_id,
    offered_at: r.offered_at.toISOString(),
    expires_at: r.expires_at.toISOString(),
    distance_km: r.distance_km !== null ? Number(r.distance_km) : null,
    is_batched: r.is_batched,
  }));
}

/**
 * Background reaper: removes riders silent for > RIDER_OFFLINE_SECONDS (60s) from GEO & marks offline in DB.
 */
export async function reapOfflineRiders(): Promise<number> {
  const env = getEnv();
  const redis = getRedis();
  const cutoffSec = Date.now() / 1000 - env.RIDER_OFFLINE_SECONDS;

  const staleRiderIds = await redis.zrangebyscore(REDIS_KEYS.ridersLastSeen, '-inf', cutoffSec);
  if (staleRiderIds.length === 0) return 0;

  const pipeline = redis.pipeline();
  pipeline.zrem(REDIS_KEYS.ridersGeo, ...staleRiderIds);
  pipeline.zrem(REDIS_KEYS.ridersLastSeen, ...staleRiderIds);
  await pipeline.exec();

  await getPool().query(
    `UPDATE riders SET status = 'OFFLINE' WHERE id = ANY($1::uuid[]) AND status = 'ONLINE'`,
    [staleRiderIds],
  );

  return staleRiderIds.length;
}

/**
 * Background durability flusher: batch-persists latest Redis rider locations into Postgres.
 */
export async function flushRiderLocationsToDb(): Promise<number> {
  const redis = getRedis();
  const cutoffSec = Date.now() / 1000 - getEnv().RIDER_OFFLINE_SECONDS;
  const activeIds = await redis.zrangebyscore(REDIS_KEYS.ridersLastSeen, cutoffSec, '+inf');
  if (activeIds.length === 0) return 0;

  const pipeline = redis.pipeline();
  for (const id of activeIds) {
    pipeline.hgetall(REDIS_KEYS.riderLoc(id));
  }
  const results = await pipeline.exec();

  const ids: string[] = [];
  const lats: number[] = [];
  const lngs: number[] = [];
  const speeds: number[] = [];
  const seenAts: string[] = [];

  for (let i = 0; i < activeIds.length; i++) {
    const data = results?.[i]?.[1] as Record<string, string> | undefined;
    if (!data || !data.lat || !data.lng || !data.updated_at) continue;
    ids.push(activeIds[i]);
    lats.push(Number(data.lat));
    lngs.push(Number(data.lng));
    speeds.push(Number(data.speed_kmh || 22));
    seenAts.push(data.updated_at);
  }

  if (ids.length === 0) return 0;

  await getPool().query(
    `UPDATE riders AS r
     SET status = 'ONLINE',
         last_lat = v.lat,
         last_lng = v.lng,
         avg_speed_kmh = v.speed,
         last_seen_at = v.seen_at
     FROM UNNEST($1::uuid[], $2::double precision[], $3::double precision[], $4::double precision[], $5::timestamptz[])
       AS v(id, lat, lng, speed, seen_at)
     WHERE r.id = v.id`,
    [ids, lats, lngs, speeds, seenAts],
  );

  return ids.length;
}

export async function getRiderLiveLocation(riderId: string): Promise<(LatLng & { speed_kmh: number; updated_at: string; online: boolean }) | null> {
  const redis = getRedis();
  const env = getEnv();
  const [loc, lastSeenStr] = await Promise.all([
    redis.hgetall(REDIS_KEYS.riderLoc(riderId)),
    redis.zscore(REDIS_KEYS.ridersLastSeen, riderId),
  ]);

  if (loc && loc.lat && loc.lng && loc.updated_at) {
    const ageSec = lastSeenStr ? Date.now() / 1000 - Number(lastSeenStr) : Infinity;
    return {
      lat: Number(loc.lat),
      lng: Number(loc.lng),
      speed_kmh: Number(loc.speed_kmh || 22),
      updated_at: loc.updated_at,
      online: ageSec <= env.RIDER_OFFLINE_SECONDS,
    };
  }

  const { rows } = await getPool().query<{
    last_lat: number | null;
    last_lng: number | null;
    avg_speed_kmh: number;
    last_seen_at: Date | null;
  }>(`SELECT last_lat, last_lng, avg_speed_kmh, last_seen_at FROM riders WHERE id = $1`, [riderId]);

  const row = rows[0];
  if (!row || row.last_lat === null || row.last_lng === null || !row.last_seen_at) return null;
  const ageSec = (Date.now() - row.last_seen_at.getTime()) / 1000;
  return {
    lat: row.last_lat,
    lng: row.last_lng,
    speed_kmh: row.avg_speed_kmh,
    updated_at: row.last_seen_at.toISOString(),
    online: ageSec <= env.RIDER_OFFLINE_SECONDS,
  };
}

export async function getBatchCandidateInfo(
  riderId: string,
  candidateRest: LatLng,
  candidateCust: LatLng,
  riderLoc: LatLng,
): Promise<{ isBatched: boolean; existingOrderId: string | null; detourKm: number }> {
  const { rows } = await getPool().query<{
    id: string;
    rest_lat: number;
    rest_lng: number;
    delivery_lat: number;
    delivery_lng: number;
  }>(
    `SELECT o.id, r.lat AS rest_lat, r.lng AS rest_lng, o.delivery_lat, o.delivery_lng
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.rider_id = $1 AND o.status IN ('READY', 'PICKED_UP')
     LIMIT 1`,
    [riderId],
  );

  if (rows.length === 0) {
    return { isBatched: false, existingOrderId: null, detourKm: 0 };
  }

  const existing = rows[0];
  const check = evaluateBatchCompatibility({
    existingRestaurant: { lat: existing.rest_lat, lng: existing.rest_lng },
    existingCustomer: { lat: existing.delivery_lat, lng: existing.delivery_lng },
    candidateRestaurant: candidateRest,
    candidateCustomer: candidateCust,
    riderLocation: riderLoc,
  });

  return {
    isBatched: check.compatible,
    existingOrderId: check.compatible ? existing.id : null,
    detourKm: check.detourKm,
  };
}

export async function ensureRiderExists(riderId: string): Promise<void> {
  const { rows } = await getPool().query(`SELECT id FROM riders WHERE id = $1`, [riderId]);
  if (rows.length === 0) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found', { rider_id: riderId });
  }
}

export async function releaseRiderActiveOrder(riderId: string, orderId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE riders SET active_order_count = GREATEST(0, active_order_count - 1) WHERE id = $1`,
      [riderId],
    );
  });
  await getRedis().srem(REDIS_KEYS.riderActiveOrders(riderId), orderId);
}
