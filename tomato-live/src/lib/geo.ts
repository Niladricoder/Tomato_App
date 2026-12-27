export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371.0088;
const ROAD_TORTUOSITY_FACTOR = 1.35;
const DEFAULT_SPEED_KMH = 22;
const MIN_SPEED_KMH = 12;
const MAX_SPEED_KMH = 45;
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function estimateRoadKm(a: LatLng, b: LatLng): number {
  return haversineKm(a, b) * ROAD_TORTUOSITY_FACTOR;
}

export function bearingDeg(from: LatLng, to: LatLng): number {
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function headingCosineSimilarity(bearingA: number, bearingB: number): number {
  return Math.cos(toRad(bearingA - bearingB));
}

export function clampSpeedKmh(speedKmh?: number | null): number {
  if (speedKmh === undefined || speedKmh === null || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    return DEFAULT_SPEED_KMH;
  }
  return Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, speedKmh));
}

export function smoothSpeedKmh(prevAvg: number, sampleSpeedKmh?: number | null, alpha = 0.3): number {
  if (
    sampleSpeedKmh === undefined ||
    sampleSpeedKmh === null ||
    !Number.isFinite(sampleSpeedKmh) ||
    sampleSpeedKmh <= 1
  ) {
    return clampSpeedKmh(prevAvg);
  }
  const clampedSample = clampSpeedKmh(sampleSpeedKmh);
  const base = Number.isFinite(prevAvg) && prevAvg > 0 ? prevAvg : DEFAULT_SPEED_KMH;
  return clampSpeedKmh(alpha * clampedSample + (1 - alpha) * base);
}

/**
 * Encodes coordinates to a geohash cell string (precision 5 ≈ 4.9 km × 4.9 km city zone).
 */
export function encodeGeohash(lat: number, lng: number, precision = 5): string {
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let hash = '';
  let bit = 0;
  let ch = 0;
  let isEven = true;

  while (hash.length < precision) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) {
        ch |= 1 << (4 - bit);
        lngMin = mid;
      } else {
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) {
        ch |= 1 << (4 - bit);
        latMin = mid;
      } else {
        latMax = mid;
      }
    }
    isEven = !isEven;
    if (bit < 4) {
      bit += 1;
    } else {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

export function travelSeconds(a: LatLng, b: LatLng, speedKmh?: number | null): number {
  const km = estimateRoadKm(a, b);
  const speed = clampSpeedKmh(speedKmh);
  return Math.round((km / speed) * 3600);
}

export interface EtaInput {
  status: string;
  restaurant: LatLng;
  customer: LatLng;
  rider?: LatLng | null;
  riderSpeedKmh?: number | null;
}

export function computeEtaSeconds(input: EtaInput): number {
  const { status, restaurant, customer, rider, riderSpeedKmh } = input;
  switch (status) {
    case 'DELIVERED':
    case 'CANCELLED':
      return 0;
    case 'PLACED':
    case 'ACCEPTED':
      // Prep estimate (10 min) + average handoff + delivery travel
      return 600 + 180 + travelSeconds(restaurant, customer, DEFAULT_SPEED_KMH);
    case 'READY':
      if (!rider) {
        // Unassigned: expected dispatch wait (3 min) + handoff + delivery
        return 180 + 120 + travelSeconds(restaurant, customer, DEFAULT_SPEED_KMH);
      }
      return (
        travelSeconds(rider, restaurant, riderSpeedKmh) +
        120 + // pickup buffer
        travelSeconds(restaurant, customer, riderSpeedKmh)
      );
    case 'PICKED_UP': {
      const origin = rider ?? restaurant;
      return travelSeconds(origin, customer, riderSpeedKmh) + 60; // drop-off buffer
    }
    default:
      return 0;
  }
}

/**
 * Evaluates whether a second order can be efficiently batched onto an active order's route.
 */
export function evaluateBatchCompatibility(params: {
  existingRestaurant: LatLng;
  existingCustomer: LatLng;
  candidateRestaurant: LatLng;
  candidateCustomer: LatLng;
  riderLocation: LatLng;
}): { compatible: boolean; detourKm: number; pickupDistanceKm: number; headingSimilarity: number } {
  const pickupDistanceKm = haversineKm(params.existingRestaurant, params.candidateRestaurant);
  const existingBearing = bearingDeg(params.existingRestaurant, params.existingCustomer);
  const candidateBearing = bearingDeg(params.candidateRestaurant, params.candidateCustomer);
  const headingSimilarity = headingCosineSimilarity(existingBearing, candidateBearing);

  const directKm =
    haversineKm(params.riderLocation, params.existingRestaurant) +
    haversineKm(params.existingRestaurant, params.existingCustomer);
  const combinedKm =
    haversineKm(params.riderLocation, params.existingRestaurant) +
    pickupDistanceKm +
    haversineKm(params.candidateRestaurant, params.existingCustomer) +
    haversineKm(params.existingCustomer, params.candidateCustomer);
  const detourKm = Math.max(0, combinedKm - directKm);

  const compatible = pickupDistanceKm <= 1.5 && headingSimilarity >= 0.3 && detourKm <= 2.5;
  return {
    compatible,
    detourKm: Number(detourKm.toFixed(2)),
    pickupDistanceKm: Number(pickupDistanceKm.toFixed(2)),
    headingSimilarity: Number(headingSimilarity.toFixed(2)),
  };
}

/**
 * Computes a bounded surge multiplier [1.0, 2.0] from zone demand (ready/open orders) vs supply (online riders).
 */
export function computeSurgeMultiplier(demandCount: number, supplyCount: number): number {
  const effectiveSupply = Math.max(1, supplyCount);
  const ratio = Math.max(0, demandCount) / effectiveSupply;
  if (ratio <= 1.0) return 1.0;
  const raw = 1.0 + Math.min(1.0, (ratio - 1.0) * 0.25);
  return Math.round(raw * 100) / 100;
}
