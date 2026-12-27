import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import { getEnv } from '../config/env.js';

export const REDIS_KEYS = {
  ridersGeo: 'riders:geo',
  ridersLastSeen: 'riders:last_seen',
  riderLoc: (riderId: string) => `rider:loc:${riderId}`,
  riderActiveOrders: (riderId: string) => `rider:active_orders:${riderId}`,
  riderPendingOffers: (riderId: string) => `rider:pending_offers:${riderId}`,
  orderTried: (orderId: string) => `order:tried:${orderId}`,
  orderTrackChannel: (orderId: string) => `order:track:${orderId}`,
  zoneDemand: (geohash: string) => `zone:demand:${geohash}`,
  zoneSupply: (geohash: string) => `zone:supply:${geohash}`,
  rateLimit: (scope: string, id: string, windowKey: number) => `rl:${scope}:${id}:${windowKey}`,
} as const;

let commandClient: Redis | null = null;
let subscriberClient: Redis | null = null;
let bullConnection: Redis | null = null;

// Single in-process multiplexer so thousands of SSE streams share 1 Redis Pub/Sub connection.
const trackEmitter = new EventEmitter();
trackEmitter.setMaxListeners(0);
const subscribedCounts = new Map<string, number>();

function createRedis(url: string, options?: Record<string, unknown>): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    ...options,
  });
}

export function getRedis(): Redis {
  if (!commandClient) {
    commandClient = createRedis(getEnv().REDIS_URL, { maxRetriesPerRequest: 3 });
  }
  return commandClient;
}

export function getBullRedis(): Redis {
  if (!bullConnection) {
    bullConnection = createRedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
  }
  return bullConnection;
}

function getSubscriber(): Redis {
  if (!subscriberClient) {
    subscriberClient = createRedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
    subscriberClient.on('message', (channel: string, message: string) => {
      trackEmitter.emit(channel, message);
    });
  }
  return subscriberClient;
}

export async function subscribeOrderTrack(
  orderId: string,
  handler: (rawJson: string) => void,
): Promise<() => Promise<void>> {
  const channel = REDIS_KEYS.orderTrackChannel(orderId);
  const sub = getSubscriber();
  const prev = subscribedCounts.get(channel) ?? 0;
  subscribedCounts.set(channel, prev + 1);
  trackEmitter.on(channel, handler);

  if (prev === 0) {
    await sub.subscribe(channel);
  }

  let closed = false;
  return async () => {
    if (closed) return;
    closed = true;
    trackEmitter.off(channel, handler);
    const remaining = (subscribedCounts.get(channel) ?? 1) - 1;
    if (remaining <= 0) {
      subscribedCounts.delete(channel);
      await sub.unsubscribe(channel);
    } else {
      subscribedCounts.set(channel, remaining);
    }
  };
}

export async function publishOrderEvent(
  orderId: string,
  event: Record<string, unknown>,
): Promise<void> {
  const channel = REDIS_KEYS.orderTrackChannel(orderId);
  await getRedis().publish(channel, JSON.stringify(event));
}

export async function closeRedis(): Promise<void> {
  const clients = [commandClient, subscriberClient, bullConnection];
  commandClient = null;
  subscriberClient = null;
  bullConnection = null;
  subscribedCounts.clear();
  trackEmitter.removeAllListeners();
  await Promise.all(
    clients.filter((c): c is Redis => c !== null).map((c) => c.quit().catch(() => c.disconnect())),
  );
}
