import { getPool } from '../../db/pool.js';
import { haversineKm, type LatLng } from '../../lib/geo.js';
import type { OrderStatus, PaymentStatus } from '../../lib/state-machine.js';

export type DelayReasonCode =
  | 'ON_TIME'
  | 'CANCELLED'
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_PREP_DELAY'
  | 'NO_RIDER_AVAILABLE'
  | 'OFFER_TIMEOUT_CHURN'
  | 'RIDER_OFFLINE_STALE_GPS'
  | 'LONG_PICKUP_WAIT'
  | 'TRAFFIC_OR_SLOW_SPEED';

export interface DelayClassificationInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  placedAt: Date;
  acceptedAt: Date | null;
  readyAt: Date | null;
  assignedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  riderId: string | null;
  riderLastSeenAt: Date | null;
  riderSpeedKmh: number | null;
  riderLocation: LatLng | null;
  restaurantLocation: LatLng;
  expiredOffersCount: number;
  now?: Date;
}

export interface DelayClassification {
  reason: DelayReasonCode;
  is_delayed: boolean;
  summary: string;
  metrics: {
    minutes_since_placed: number;
    minutes_since_accepted: number | null;
    minutes_since_ready: number | null;
    minutes_since_assigned: number | null;
    minutes_since_pickup: number | null;
    rider_gps_age_seconds: number | null;
    expired_offers_count: number;
  };
}

const minutesBetween = (from: Date | null, to: Date): number | null =>
  from ? Number(((to.getTime() - from.getTime()) / 60_000).toFixed(1)) : null;

export function classifyOrderDelay(input: DelayClassificationInput): DelayClassification {
  const now = input.now ?? new Date();
  const minPlaced = Number(((now.getTime() - input.placedAt.getTime()) / 60_000).toFixed(1));
  const minAccepted = minutesBetween(input.acceptedAt, now);
  const minReady = minutesBetween(input.readyAt, now);
  const minAssigned = minutesBetween(input.assignedAt, now);
  const minPickup = minutesBetween(input.pickedUpAt, now);
  const gpsAgeSec = input.riderLastSeenAt
    ? Math.max(0, Math.round((now.getTime() - input.riderLastSeenAt.getTime()) / 1000))
    : null;

  const metrics = {
    minutes_since_placed: minPlaced,
    minutes_since_accepted: minAccepted,
    minutes_since_ready: minReady,
    minutes_since_assigned: minAssigned,
    minutes_since_pickup: minPickup,
    rider_gps_age_seconds: gpsAgeSec,
    expired_offers_count: input.expiredOffersCount,
  };

  if (input.status === 'CANCELLED') {
    return {
      reason: 'CANCELLED',
      is_delayed: false,
      summary: 'The order was cancelled.',
      metrics,
    };
  }

  if (input.status === 'DELIVERED') {
    const totalMin = input.deliveredAt
      ? Number(((input.deliveredAt.getTime() - input.placedAt.getTime()) / 60_000).toFixed(1))
      : minPlaced;
    return {
      reason: 'ON_TIME',
      is_delayed: false,
      summary: `Order was delivered in ${totalMin} minutes.`,
      metrics,
    };
  }

  if (input.status === 'PLACED' && input.paymentStatus !== 'SUCCEEDED' && minPlaced >= 2) {
    return {
      reason: 'PAYMENT_PENDING',
      is_delayed: true,
      summary: `Payment is still ${input.paymentStatus} ${minPlaced} minutes after placing the order.`,
      metrics,
    };
  }

  if (input.status === 'ACCEPTED' && minAccepted !== null && minAccepted > 15) {
    return {
      reason: 'RESTAURANT_PREP_DELAY',
      is_delayed: true,
      summary: `The restaurant has been preparing the order for ${minAccepted} minutes (above the 15-minute target).`,
      metrics,
    };
  }

  if (input.status === 'READY' && !input.riderId) {
    if (input.expiredOffersCount >= 2) {
      return {
        reason: 'OFFER_TIMEOUT_CHURN',
        is_delayed: true,
        summary: `${input.expiredOffersCount} rider offers expired or went unanswered while trying to assign this order.`,
        metrics,
      };
    }
    if (minReady !== null && minReady >= 2) {
      return {
        reason: 'NO_RIDER_AVAILABLE',
        is_delayed: true,
        summary: `No available rider has accepted the order after ${minReady} minutes in READY status.`,
        metrics,
      };
    }
  }

  if (input.riderId && (input.status === 'READY' || input.status === 'PICKED_UP')) {
    if (gpsAgeSec !== null && gpsAgeSec > 60) {
      return {
        reason: 'RIDER_OFFLINE_STALE_GPS',
        is_delayed: true,
        summary: `The assigned rider's GPS has not updated for ${gpsAgeSec} seconds (> 60s offline threshold).`,
        metrics,
      };
    }
  }

  if (input.status === 'READY' && input.riderId && minAssigned !== null && minAssigned > 5) {
    const nearRestaurant =
      input.riderLocation !== null &&
      haversineKm(input.riderLocation, input.restaurantLocation) <= 0.25;
    if (nearRestaurant) {
      return {
        reason: 'LONG_PICKUP_WAIT',
        is_delayed: true,
        summary: `The rider is near the restaurant and has been waiting ${minAssigned} minutes for pickup.`,
        metrics,
      };
    }
  }

  if (input.status === 'PICKED_UP') {
    const slowSpeed = input.riderSpeedKmh !== null && input.riderSpeedKmh < 10;
    const longTransit = minPickup !== null && minPickup > 25;
    if (slowSpeed || longTransit) {
      return {
        reason: 'TRAFFIC_OR_SLOW_SPEED',
        is_delayed: true,
        summary: slowSpeed
          ? `Rider is moving slowly (${input.riderSpeedKmh?.toFixed(1)} km/h), likely due to traffic.`
          : `Delivery transit has taken ${minPickup} minutes since pickup.`,
        metrics,
      };
    }
  }

  return {
    reason: 'ON_TIME',
    is_delayed: false,
    summary: `Order is currently ${input.status} and progressing within expected timelines.`,
    metrics,
  };
}

export async function getOpsDelaySummary(): Promise<{
  counts: { delay_reason: string; count: number }[];
  orders: { id: string; status: string; delay_reason: string; updated_at: string }[];
}> {
  const [countsRes, ordersRes] = await Promise.all([
    getPool().query<{ delay_reason: string; count: string }>(
      `SELECT delay_reason, COUNT(*)::text AS count
       FROM orders
       WHERE delay_reason IS NOT NULL AND status NOT IN ('DELIVERED', 'CANCELLED')
       GROUP BY delay_reason
       ORDER BY COUNT(*) DESC`,
    ),
    getPool().query<{ id: string; status: string; delay_reason: string; updated_at: Date }>(
      `SELECT id, status, delay_reason, updated_at
       FROM orders
       WHERE delay_reason IS NOT NULL AND status NOT IN ('DELIVERED', 'CANCELLED')
       ORDER BY updated_at DESC
       LIMIT 100`,
    ),
  ]);

  return {
    counts: countsRes.rows.map((r) => ({ delay_reason: r.delay_reason, count: Number(r.count) })),
    orders: ordersRes.rows.map((r) => ({
      id: r.id,
      status: r.status,
      delay_reason: r.delay_reason,
      updated_at: r.updated_at.toISOString(),
    })),
  };
}
