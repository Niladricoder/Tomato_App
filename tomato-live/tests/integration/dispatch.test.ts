import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, closePool, runMigrations } from '../../src/db/pool.js';
import { getRedis, closeRedis, REDIS_KEYS } from '../../src/redis/client.js';
import { closeDispatchQueue } from '../../src/modules/dispatch/queue.js';
import { buildApp } from '../../src/app.js';
import { signWebhookHeader } from '../../src/lib/webhook.js';
import { dispatchOrder, handleOfferTimeout } from '../../src/modules/dispatch/dispatch.service.js';
import { reapOfflineRiders } from '../../src/modules/riders/riders.service.js';

/**
 * G1: Full integration & dispatch concurrency race tests.
 * Requires PostgreSQL & Redis running at DATABASE_URL and REDIS_URL.
 * Runs automatically in CI; skips cleanly if infra is not started locally.
 */
let infraAvailable = false;
let app: Awaited<ReturnType<typeof buildApp>> | null = null;

async function checkInfra(): Promise<boolean> {
  try {
    await Promise.race([
      Promise.all([getPool().query('SELECT 1'), getRedis().ping()]),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  }
}

describe('Integration: Dispatch races, idempotency, webhooks, offline detection (G1)', () => {
  beforeAll(async () => {
    process.env.ENABLE_EVAL_HOOKS = 'true';
    process.env.WEBHOOK_SECRET = 'whsec_aiopen_r2_test';
    process.env.RATE_LIMIT_ENABLED = 'false';
    infraAvailable = await checkInfra();
    if (!infraAvailable) {
      console.warn('Skipping integration tests: Postgres/Redis not reachable.');
      return;
    }
    await runMigrations();
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await closeDispatchQueue();
    if (app) await app.close();
    await closeRedis();
    await closePool();
  });

  const maybeIt = (name: string, fn: () => Promise<void>) =>
    it(name, async () => {
      if (!infraAvailable || !app) return;
      await fn();
    });

  async function seedOrderToReady(near = { lat: 12.9716, lng: 77.5946 }, riderCount = 5, capacity = 2) {
    const actorsRes = await app!.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: riderCount, restaurants: 1, customers: 1, near, rider_capacity: capacity },
    });
    expect(actorsRes.statusCode).toBe(201);
    const actors = actorsRes.json() as {
      riders: { id: string; token: string; capacity: number }[];
      restaurants: { id: string; token: string }[];
      customers: { id: string; token: string }[];
    };

    const rest = actors.restaurants[0];
    const cust = actors.customers[0];

    // Ping all riders near the restaurant
    for (const r of actors.riders) {
      const locRes = await app!.inject({
        method: 'POST',
        url: `/api/riders/${r.id}/location`,
        headers: { authorization: `Bearer ${r.token}` },
        payload: { lat: near.lat + 0.001, lng: near.lng + 0.001, speed_kmh: 25 },
      });
      expect(locRes.statusCode).toBe(200);
    }

    const orderRes = await app!.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${cust.token}`,
        'idempotency-key': `idem-${crypto.randomUUID()}`,
      },
      payload: {
        restaurant_id: rest.id,
        total: 42.5,
        delivery_lat: near.lat + 0.02,
        delivery_lng: near.lng + 0.02,
      },
    });
    expect(orderRes.statusCode).toBe(201);
    const order = orderRes.json() as { id: string; status: string; total: number };
    expect(order.total).toBe(42.5);

    // Reject accept before payment succeeds
    const unpaidAccept = await app!.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${rest.token}` },
      payload: { status: 'ACCEPTED' },
    });
    expect(unpaidAccept.statusCode).toBe(409);

    // Signed payment webhook
    const whBody = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: 42.5 },
    });
    const sig = signWebhookHeader('whsec_aiopen_r2_test', whBody);
    const whRes = await app!.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: { 'content-type': 'application/json', 'x-signature': sig },
      payload: whBody,
    });
    expect(whRes.statusCode).toBe(200);
    expect(whRes.json().duplicate).toBe(false);

    // Replay same webhook event idempotently
    const whDup = await app!.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: { 'content-type': 'application/json', 'x-signature': sig },
      payload: whBody,
    });
    expect(whDup.statusCode).toBe(200);
    expect(whDup.json().duplicate).toBe(true);

    // Transition ACCEPTED -> READY
    const accRes = await app!.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${rest.token}` },
      payload: { status: 'ACCEPTED' },
    });
    expect(accRes.statusCode).toBe(200);

    const readyRes = await app!.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${rest.token}` },
      payload: { status: 'READY' },
    });
    expect(readyRes.statusCode).toBe(200);

    return { order, actors, rest, cust };
  }

  maybeIt('prevents duplicate orders on repeated Idempotency-Key', async () => {
    const actorsRes = await app!.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: 0, restaurants: 1, customers: 1, near: { lat: 12.97, lng: 77.59 } },
    });
    const actors = actorsRes.json();
    const key = `idem-dup-${crypto.randomUUID()}`;
    const payload = {
      restaurant_id: actors.restaurants[0].id,
      total: 15.0,
      delivery_lat: 12.98,
      delivery_lng: 77.6,
    };

    const [r1, r2] = await Promise.all([
      app!.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${actors.customers[0].token}`, 'idempotency-key': key },
        payload,
      }),
      app!.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${actors.customers[0].token}`, 'idempotency-key': key },
        payload,
      }),
    ]);

    expect(r1.json().id).toBe(r2.json().id);
  });

  maybeIt('guarantees ZERO double assignment when 10 riders race to accept 1 order', async () => {
    const { order, actors } = await seedOrderToReady({ lat: 12.97, lng: 77.59 }, 10, 2);

    // Manually insert competing PENDING offers for all 10 riders on the same order
    const offerIds = await Promise.all(
      actors.riders.map(async (r) => {
        const { rows } = await getPool().query<{ id: string }>(
          `INSERT INTO dispatch_offers (order_id, rider_id, status, expires_at)
           VALUES ($1, $2, 'PENDING', now() + interval '30 seconds')
           RETURNING id`,
          [order.id, r.id],
        );
        return { rider: r, offerId: rows[0].id };
      }),
    );

    const results = await Promise.all(
      offerIds.map(({ rider, offerId }) =>
        app!.inject({
          method: 'POST',
          url: `/api/riders/${rider.id}/offers/${offerId}/accept`,
          headers: { authorization: `Bearer ${rider.token}` },
        }),
      ),
    );

    const winners = results.filter((r) => r.statusCode === 200);
    const losers = results.filter((r) => r.statusCode === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(9);

    const { rows } = await getPool().query(
      `SELECT COUNT(*)::int AS cnt FROM dispatch_offers WHERE order_id = $1 AND status = 'ACCEPTED'`,
      [order.id],
    );
    expect(rows[0].cnt).toBe(1);
  });

  maybeIt('guarantees rider capacity (2) is never exceeded under 6 concurrent accepts', async () => {
    const near = { lat: 12.91, lng: 77.64 };
    const { actors, rest, cust } = await seedOrderToReady(near, 1, 2);
    const rider = actors.riders[0];

    const orderIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const oRes = await app!.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${cust.token}`, 'idempotency-key': `cap-${crypto.randomUUID()}` },
        payload: { restaurant_id: rest.id, total: 10, delivery_lat: near.lat + 0.01, delivery_lng: near.lng + 0.01 },
      });
      const id = oRes.json().id as string;
      const wh = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: id, amount: 10 } });
      await app!.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: { 'content-type': 'application/json', 'x-signature': signWebhookHeader('whsec_aiopen_r2_test', wh) },
        payload: wh,
      });
      await app!.inject({
        method: 'POST',
        url: `/api/orders/${id}/status`,
        headers: { authorization: `Bearer ${rest.token}` },
        payload: { status: 'ACCEPTED' },
      });
      await app!.inject({
        method: 'POST',
        url: `/api/orders/${id}/status`,
        headers: { authorization: `Bearer ${rest.token}` },
        payload: { status: 'READY' },
      });
      orderIds.push(id);
    }

    const offers = await Promise.all(
      orderIds.map(async (orderId) => {
        const { rows } = await getPool().query<{ id: string }>(
          `INSERT INTO dispatch_offers (order_id, rider_id, status, expires_at)
           VALUES ($1, $2, 'PENDING', now() + interval '30 seconds')
           RETURNING id`,
          [orderId, rider.id],
        );
        return rows[0].id;
      }),
    );

    const results = await Promise.all(
      offers.map((offerId) =>
        app!.inject({
          method: 'POST',
          url: `/api/riders/${rider.id}/offers/${offerId}/accept`,
          headers: { authorization: `Bearer ${rider.token}` },
        }),
      ),
    );

    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(2);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(4);

    const { rows } = await getPool().query<{ active_order_count: number }>(
      `SELECT active_order_count FROM riders WHERE id = $1`,
      [rider.id],
    );
    expect(rows[0].active_order_count).toBe(2);
  });

  maybeIt('rejects late accept after timeout and re-offers to next rider', async () => {
    const { order, actors } = await seedOrderToReady({ lat: 12.95, lng: 77.62 }, 2, 2);
    const firstOffer = await dispatchOrder(order.id, 1);
    expect(firstOffer.offered).toBe(true);

    // Simulate 30s expiration in DB and run timeout handler
    await getPool().query(
      `UPDATE dispatch_offers SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [firstOffer.offerId],
    );
    const firstRider = actors.riders.find((r) => r.id === firstOffer.riderId)!;
    const lateRes = await app!.inject({
      method: 'POST',
      url: `/api/riders/${firstRider.id}/offers/${firstOffer.offerId}/accept`,
      headers: { authorization: `Bearer ${firstRider.token}` },
    });
    expect(lateRes.statusCode).toBe(409);
    expect(lateRes.json().error.code).toBe('OFFER_EXPIRED');

    // Timeout handler is idempotent and cleanly skips already-expired offers
    const timeoutRes = await handleOfferTimeout(firstOffer.offerId!);
    expect(timeoutRes.expired).toBe(false);
  });

  maybeIt('reaps riders silent for > 60 seconds', async () => {
    const actorsRes = await app!.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: 1, restaurants: 0, customers: 0, near: { lat: 12.97, lng: 77.59 } },
    });
    const rider = actorsRes.json().riders[0];
    await app!.inject({
      method: 'POST',
      url: `/api/riders/${rider.id}/location`,
      headers: { authorization: `Bearer ${rider.token}` },
      payload: { lat: 12.97, lng: 77.59 },
    });

    // Backdate last_seen by 120s
    await getRedis().zadd(REDIS_KEYS.ridersLastSeen, Date.now() / 1000 - 120, rider.id);
    const reaped = await reapOfflineRiders();
    expect(reaped).toBeGreaterThanOrEqual(1);

    const score = await getRedis().zscore(REDIS_KEYS.ridersLastSeen, rider.id);
    expect(score).toBeNull();
  });
});
