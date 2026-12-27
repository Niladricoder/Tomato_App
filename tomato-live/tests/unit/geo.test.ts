import { describe, expect, it } from 'vitest';
import {
  computeEtaSeconds,
  computeSurgeMultiplier,
  encodeGeohash,
  evaluateBatchCompatibility,
  haversineKm,
  smoothSpeedKmh,
} from '../../src/lib/geo.js';

const rest = { lat: 12.9716, lng: 77.5946 };
const cust = { lat: 12.9916, lng: 77.6146 };
const riderNear = { lat: 12.9756, lng: 77.5986 };
const riderFar = { lat: 13.0216, lng: 77.6446 };

describe('Geo, ETA, batching, and surge utilities', () => {
  it('computes realistic Haversine distance', () => {
    const d = haversineKm(rest, cust);
    expect(d).toBeGreaterThan(2.5);
    expect(d).toBeLessThan(3.5);
  });

  it('produces decreasing ETA as rider gets closer and 0 when delivered', () => {
    const etaFar = computeEtaSeconds({ status: 'PICKED_UP', restaurant: rest, customer: cust, rider: riderFar, riderSpeedKmh: 24 });
    const etaNear = computeEtaSeconds({ status: 'PICKED_UP', restaurant: rest, customer: cust, rider: riderNear, riderSpeedKmh: 24 });
    const etaDone = computeEtaSeconds({ status: 'DELIVERED', restaurant: rest, customer: cust, rider: cust });
    expect(etaNear).toBeLessThan(etaFar);
    expect(etaNear).toBeGreaterThan(60);
    expect(etaDone).toBe(0);
  });

  it('smooths speed with EMA and clamps outliers', () => {
    expect(smoothSpeedKmh(20, 200)).toBeLessThanOrEqual(45);
    expect(smoothSpeedKmh(20, 2)).toBeGreaterThanOrEqual(12);
  });

  it('encodes deterministic geohash zones', () => {
    expect(encodeGeohash(12.9716, 77.5946, 5)).toHaveLength(5);
    expect(encodeGeohash(12.9716, 77.5946, 5)).toBe(encodeGeohash(12.972, 77.595, 5));
  });

  it('approves compatible same-direction batching and rejects opposite directions', () => {
    const sameDir = evaluateBatchCompatibility({
      existingRestaurant: rest,
      existingCustomer: cust,
      candidateRestaurant: { lat: 12.9725, lng: 77.5952 },
      candidateCustomer: { lat: 12.995, lng: 77.618 },
      riderLocation: riderNear,
    });
    expect(sameDir.compatible).toBe(true);

    const oppositeDir = evaluateBatchCompatibility({
      existingRestaurant: rest,
      existingCustomer: cust,
      candidateRestaurant: { lat: 12.9725, lng: 77.5952 },
      candidateCustomer: { lat: 12.94, lng: 77.56 },
      riderLocation: riderNear,
    });
    expect(oppositeDir.compatible).toBe(false);
  });

  it('bounds surge multiplier between 1.0 and 2.0', () => {
    expect(computeSurgeMultiplier(5, 10)).toBe(1.0);
    expect(computeSurgeMultiplier(10, 5)).toBeGreaterThan(1.0);
    expect(computeSurgeMultiplier(1000, 1)).toBe(2.0);
  });
});
