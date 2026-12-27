/**
 * G2 Load & Concurrency Simulator
 *
 * Spawns 100 moving riders and creates 200 orders (configurable via env vars) against a running Tomato Live server.
 * Drives the full lifecycle:
 *   eval/actors -> rider GPS pings every 5s -> POST /api/orders -> signed payment webhook
 *   -> ACCEPTED -> READY -> rider polls offers & accepts -> moves toward restaurant/customer
 *   -> PICKED_UP -> DELIVERED
 * Verifies zero double assignment, zero over-capacity, and reports dispatch latency percentiles.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 SIM_RIDERS=100 SIM_ORDERS=200 npm run simulate
 */
import crypto from 'node:crypto';
import { signWebhookHeader } from '../src/lib/webhook.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const NUM_RIDERS = Number(process.env.SIM_RIDERS ?? 100);
const NUM_ORDERS = Number(process.env.SIM_ORDERS ?? 200);
const NUM_RESTAURANTS = Number(process.env.SIM_RESTAURANTS ?? 15);
const NUM_CUSTOMERS = Number(process.env.SIM_CUSTOMERS ?? 50);
const RIDER_CAPACITY = Number(process.env.SIM_CAPACITY ?? 2);
const CENTER = { lat: 12.9716, lng: 77.5946 };

interface Actor {
  id: string;
  token: string;
}
interface SimRider extends Actor {
  capacity: number;
  lat: number;
  lng: number;
  activeOrders: Set<string>;
}

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  console.log(`Tomato Live Simulator -> ${BASE_URL}`);
  console.log(`Config: ${NUM_RIDERS} riders (cap ${RIDER_CAPACITY}), ${NUM_ORDERS} orders, ${NUM_RESTAURANTS} restaurants`);

  const setup = await api<{
    riders: { id: string; token: string; capacity: number }[];
    restaurants: Actor[];
    customers: Actor[];
  }>('/api/eval/actors', {
    method: 'POST',
    body: JSON.stringify({
      riders: NUM_RIDERS,
      restaurants: NUM_RESTAURANTS,
      customers: NUM_CUSTOMERS,
      near: CENTER,
      rider_capacity: RIDER_CAPACITY,
    }),
  });

  if (setup.status !== 201) {
    throw new Error(`Failed to create eval actors (${setup.status}): ${JSON.stringify(setup.data)}`);
  }

  const riders: SimRider[] = setup.data.riders.map((r) => ({
    ...r,
    lat: CENTER.lat + (Math.random() - 0.5) * 0.03,
    lng: CENTER.lng + (Math.random() - 0.5) * 0.03,
    activeOrders: new Set(),
  }));
  const restaurants = setup.data.restaurants;
  const customers = setup.data.customers;

  const assignedRiderByOrder = new Map<string, string>();
  const dispatchLatenciesMs: number[] = [];
  const readyAtByOrder = new Map<string, number>();
  let doubleAssignments = 0;
  let overCapacityViolations = 0;
  let deliveredCount = 0;
  let stop = false;

  // Rider loop: ping GPS every 5s, poll offers, accept, move, pick up, deliver
  const riderLoop = (rider: SimRider) =>
    (async () => {
      while (!stop) {
        // Gentle random walk simulating city movement
        rider.lat += (Math.random() - 0.5) * 0.0008;
        rider.lng += (Math.random() - 0.5) * 0.0008;

        await api(`/api/riders/${rider.id}/location`, {
          method: 'POST',
          headers: { authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ lat: rider.lat, lng: rider.lng, speed_kmh: 20 + Math.random() * 15 }),
        }).catch(() => {});

        const offersRes = await api<{ offers: { offer_id: string; order_id: string }[] }>(
          `/api/riders/${rider.id}/offers`,
          { headers: { authorization: `Bearer ${rider.token}` } },
        ).catch(() => null);

        if (offersRes?.status === 200 && offersRes.data.offers?.length) {
          for (const offer of offersRes.data.offers) {
            const acc = await api<{ order_id: string }>(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {
              method: 'POST',
              headers: { authorization: `Bearer ${rider.token}` },
            }).catch(() => null);

            if (acc?.status === 200) {
              const prevOwner = assignedRiderByOrder.get(offer.order_id);
              if (prevOwner && prevOwner !== rider.id) doubleAssignments++;
              assignedRiderByOrder.set(offer.order_id, rider.id);

              rider.activeOrders.add(offer.order_id);
              if (rider.activeOrders.size > rider.capacity) overCapacityViolations++;

              const readyAt = readyAtByOrder.get(offer.order_id);
              if (readyAt) dispatchLatenciesMs.push(Date.now() - readyAt);

              // Complete order shortly after to keep capacity cycling like real traffic
              setTimeout(async () => {
                await api(`/api/orders/${offer.order_id}/status`, {
                  method: 'POST',
                  headers: { authorization: `Bearer ${rider.token}` },
                  body: JSON.stringify({ status: 'PICKED_UP' }),
                }).catch(() => {});
                await new Promise((r) => setTimeout(r, 800));
                const del = await api(`/api/orders/${offer.order_id}/status`, {
                  method: 'POST',
                  headers: { authorization: `Bearer ${rider.token}` },
                  body: JSON.stringify({ status: 'DELIVERED' }),
                }).catch(() => null);
                if (del?.status === 200) deliveredCount++;
                rider.activeOrders.delete(offer.order_id);
              }, 600 + Math.random() * 600);
            }
          }
        }

        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1000));
      }
    })();

  // Start all riders pinging first so Redis GEO is populated
  const riderPromises = riders.map(riderLoop);
  await new Promise((r) => setTimeout(r, 2500));

  // Spawn orders in batches
  const batchSize = 20;
  for (let i = 0; i < NUM_ORDERS; i += batchSize) {
    const batch = Array.from({ length: Math.min(batchSize, NUM_ORDERS - i) }, async (_, j) => {
      const idx = i + j;
      const cust = customers[idx % customers.length];
      const rest = restaurants[idx % restaurants.length];
      const total = Number((12 + Math.random() * 35).toFixed(2));

      const created = await api<{ id: string }>('/api/orders', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cust.token}`,
          'idempotency-key': `sim-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          restaurant_id: rest.id,
          total,
          delivery_lat: CENTER.lat + (Math.random() - 0.5) * 0.04,
          delivery_lng: CENTER.lng + (Math.random() - 0.5) * 0.04,
        }),
      });
      if (created.status !== 201) return;
      const orderId = created.data.id;

      // Signed payment webhook
      const whBody = JSON.stringify({
        id: `sim_evt_${crypto.randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: total },
      });
      await fetch(`${BASE_URL}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhookHeader(WEBHOOK_SECRET, whBody),
        },
        body: whBody,
      });

      await api(`/api/orders/${orderId}/status`, {
        method: 'POST',
        headers: { authorization: `Bearer ${rest.token}` },
        body: JSON.stringify({ status: 'ACCEPTED' }),
      });

      readyAtByOrder.set(orderId, Date.now());
      await api(`/api/orders/${orderId}/status`, {
        method: 'POST',
        headers: { authorization: `Bearer ${rest.token}` },
        body: JSON.stringify({ status: 'READY' }),
      });
    });

    await Promise.all(batch);
    console.log(`Dispatched ${Math.min(i + batchSize, NUM_ORDERS)}/${NUM_ORDERS} orders...`);
    await new Promise((r) => setTimeout(r, 1500));
  }

  // Wait for remaining deliveries to settle
  const deadline = Date.now() + 45_000;
  while (deliveredCount < NUM_ORDERS && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    console.log(`Progress: assigned=${assignedRiderByOrder.size}/${NUM_ORDERS}, delivered=${deliveredCount}/${NUM_ORDERS}`);
  }

  stop = true;
  await Promise.allSettled(riderPromises);

  console.log('\n=== Simulation Report ===');
  console.log(`Orders created:          ${NUM_ORDERS}`);
  console.log(`Orders assigned:         ${assignedRiderByOrder.size}`);
  console.log(`Orders delivered:        ${deliveredCount}`);
  console.log(`Double assignments:      ${doubleAssignments}`);
  console.log(`Over-capacity events:    ${overCapacityViolations}`);
  console.log(`Dispatch latency p50:    ${percentile(dispatchLatenciesMs, 50)} ms`);
  console.log(`Dispatch latency p95:    ${percentile(dispatchLatenciesMs, 95)} ms`);
  console.log(`Dispatch latency p99:    ${percentile(dispatchLatenciesMs, 99)} ms`);

  if (doubleAssignments > 0 || overCapacityViolations > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Simulator failed:', err);
  process.exit(1);
});
