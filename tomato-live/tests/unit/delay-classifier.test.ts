import { describe, expect, it } from 'vitest';
import { classifyOrderDelay } from '../../src/modules/support/delay-classifier.js';

const now = new Date('2026-12-26T12:00:00Z');
const minAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const secAgo = (s: number) => new Date(now.getTime() - s * 1000);
const restLoc = { lat: 12.9716, lng: 77.5946 };

const base = {
  now,
  paymentStatus: 'SUCCEEDED' as const,
  placedAt: minAgo(10),
  acceptedAt: minAgo(8),
  readyAt: minAgo(3),
  assignedAt: minAgo(2),
  pickedUpAt: null,
  deliveredAt: null,
  riderId: 'rider-1',
  riderLastSeenAt: secAgo(5),
  riderSpeedKmh: 24,
  riderLocation: { lat: 12.9718, lng: 77.5948 },
  restaurantLocation: restLoc,
  expiredOffersCount: 0,
};

describe('Delay classifier (M7 ops)', () => {
  it('classifies healthy active order as ON_TIME', () => {
    const res = classifyOrderDelay({ ...base, status: 'READY' });
    expect(res.reason).toBe('ON_TIME');
    expect(res.is_delayed).toBe(false);
  });

  it('classifies restaurant prep > 15 min', () => {
    const res = classifyOrderDelay({
      ...base,
      status: 'ACCEPTED',
      acceptedAt: minAgo(22),
      readyAt: null,
      assignedAt: null,
      riderId: null,
    });
    expect(res.reason).toBe('RESTAURANT_PREP_DELAY');
    expect(res.is_delayed).toBe(true);
  });

  it('classifies offer timeout churn when >= 2 offers expired', () => {
    const res = classifyOrderDelay({
      ...base,
      status: 'READY',
      riderId: null,
      assignedAt: null,
      expiredOffersCount: 3,
    });
    expect(res.reason).toBe('OFFER_TIMEOUT_CHURN');
  });

  it('classifies stale rider GPS (> 60s)', () => {
    const res = classifyOrderDelay({
      ...base,
      status: 'PICKED_UP',
      pickedUpAt: minAgo(4),
      riderLastSeenAt: secAgo(95),
    });
    expect(res.reason).toBe('RIDER_OFFLINE_STALE_GPS');
  });

  it('classifies slow traffic speed after pickup', () => {
    const res = classifyOrderDelay({
      ...base,
      status: 'PICKED_UP',
      pickedUpAt: minAgo(8),
      riderSpeedKmh: 5.5,
    });
    expect(res.reason).toBe('TRAFFIC_OR_SLOW_SPEED');
  });
});
