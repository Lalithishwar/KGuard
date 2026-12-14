import type { RoutePoint } from '../types';
import { haversineDistanceMeters } from './pairing';

export const ROUTE_MIN_DISTANCE_METERS = 35;
export const ROUTE_MAX_INTERVAL_MS = 5 * 60 * 1000;
export const ROUTE_MAX_ACCURACY_METERS = 250;
export const STOP_RADIUS_METERS = 60;
export const STOP_MIN_DWELL_MS = 3 * 60 * 1000;

export interface RouteStop {
  id: string;
  lat: number;
  lng: number;
  arrivedAtMs: number;
  departedAtMs: number;
  dwellMinutes: number;
  pointCount: number;
}

export interface RouteStats {
  totalDistanceMeters: number;
  totalDistanceKm: number;
  maxSpeedKmh: number;
  avgMovingSpeedKmh: number;
  durationMinutes: number;
  pointCount: number;
  stopCount: number;
  stops: RouteStop[];
}

export interface RoutePointCandidate {
  lat: number;
  lng: number;
  accuracyMeters: number;
  recordedAtMs: number;
}

/**
 * GPS breadcrumb compression filter to save battery and Firestore writes:
 * - Rejects noisy fixes with accuracy > 250m (unless no point has been recorded yet).
 * - Records if there is no previous point, OR moved >= 35m, OR >= 5 minutes elapsed.
 */
export function shouldRecordRoutePoint(
  prev: RoutePointCandidate | null,
  next: RoutePointCandidate
): boolean {
  if (!Number.isFinite(next.lat) || !Number.isFinite(next.lng)) return false;
  if (Math.abs(next.lat) > 90 || Math.abs(next.lng) > 180) return false;

  if (!prev) {
    return next.accuracyMeters <= ROUTE_MAX_ACCURACY_METERS * 4;
  }

  if (next.accuracyMeters > ROUTE_MAX_ACCURACY_METERS) {
    return false;
  }

  const elapsedMs = next.recordedAtMs - prev.recordedAtMs;
  if (elapsedMs < 0) return false;

  const movedMeters = haversineDistanceMeters(prev, next);
  if (movedMeters >= ROUTE_MIN_DISTANCE_METERS) {
    return true;
  }
  return elapsedMs >= ROUTE_MAX_INTERVAL_MS;
}

/**
 * Sorts route points chronologically (oldest -> newest).
 */
export function sortRouteChronologically(points: RoutePoint[]): RoutePoint[] {
  return [...points].sort((a, b) => a.recordedAtMs - b.recordedAtMs);
}

/**
 * Spatial-temporal dwell detector: groups consecutive breadcrumbs within 60m
 * whose time span is at least 3 minutes into named route stops.
 */
export function detectRouteStops(points: RoutePoint[]): RouteStop[] {
  const sorted = sortRouteChronologically(points);
  if (sorted.length < 2) return [];

  const stops: RouteStop[] = [];
  let cluster: RoutePoint[] = [sorted[0]];
  let centroidLat = sorted[0].lat;
  let centroidLng = sorted[0].lng;

  const flushCluster = () => {
    if (cluster.length < 2) return;
    const arrivedAtMs = cluster[0].recordedAtMs;
    const departedAtMs = cluster[cluster.length - 1].recordedAtMs;
    const dwellMs = departedAtMs - arrivedAtMs;
    if (dwellMs >= STOP_MIN_DWELL_MS) {
      stops.push({
        id: `stop_${arrivedAtMs}_${stops.length}`,
        lat: Number(centroidLat.toFixed(6)),
        lng: Number(centroidLng.toFixed(6)),
        arrivedAtMs,
        departedAtMs,
        dwellMinutes: Math.max(1, Math.round(dwellMs / 60000)),
        pointCount: cluster.length,
      });
    }
  };

  for (let i = 1; i < sorted.length; i++) {
    const pt = sorted[i];
    const dist = haversineDistanceMeters({ lat: centroidLat, lng: centroidLng }, pt);
    if (dist <= STOP_RADIUS_METERS) {
      cluster.push(pt);
      const count = cluster.length;
      centroidLat = (centroidLat * (count - 1) + pt.lat) / count;
      centroidLng = (centroidLng * (count - 1) + pt.lng) / count;
    } else {
      flushCluster();
      cluster = [pt];
      centroidLat = pt.lat;
      centroidLng = pt.lng;
    }
  }
  flushCluster();

  return stops;
}

/**
 * Computes total route distance, peak & moving speeds, active time span, and detected stops.
 */
export function computeRouteStats(points: RoutePoint[]): RouteStats {
  const sorted = sortRouteChronologically(points);
  if (sorted.length === 0) {
    return {
      totalDistanceMeters: 0,
      totalDistanceKm: 0,
      maxSpeedKmh: 0,
      avgMovingSpeedKmh: 0,
      durationMinutes: 0,
      pointCount: 0,
      stopCount: 0,
      stops: [],
    };
  }

  let totalDistanceMeters = 0;
  let maxSpeedMps = 0;
  let movingDistanceMeters = 0;
  let movingTimeSec = 0;

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur.speedMps > 0 && cur.speedMps <= 60) {
      maxSpeedMps = Math.max(maxSpeedMps, cur.speedMps);
    }

    if (i > 0) {
      const prev = sorted[i - 1];
      const segmentMeters = haversineDistanceMeters(prev, cur);
      const dtSec = Math.max(1, (cur.recordedAtMs - prev.recordedAtMs) / 1000);
      const derivedSpeed = segmentMeters / dtSec;

      // Ignore impossible GPS teleport glitches (> 55 m/s = 198 km/h)
      if (derivedSpeed <= 55) {
        totalDistanceMeters += segmentMeters;
        if (derivedSpeed > maxSpeedMps && segmentMeters >= 15) {
          maxSpeedMps = derivedSpeed;
        }
        if (segmentMeters >= 15) {
          movingDistanceMeters += segmentMeters;
          movingTimeSec += dtSec;
        }
      }
    }
  }

  const stops = detectRouteStops(sorted);
  const firstMs = sorted[0].recordedAtMs;
  const lastMs = sorted[sorted.length - 1].recordedAtMs;
  const durationMinutes = Math.max(0, Math.round((lastMs - firstMs) / 60000));
  const avgMovingSpeedKmh =
    movingTimeSec > 0 ? Number(((movingDistanceMeters / movingTimeSec) * 3.6).toFixed(1)) : 0;

  return {
    totalDistanceMeters: Math.round(totalDistanceMeters),
    totalDistanceKm: Number((totalDistanceMeters / 1000).toFixed(2)),
    maxSpeedKmh: Number((maxSpeedMps * 3.6).toFixed(1)),
    avgMovingSpeedKmh,
    durationMinutes,
    pointCount: sorted.length,
    stopCount: stops.length,
    stops,
  };
}

export function formatSpeedKmh(speedMps: number): string {
  if (!Number.isFinite(speedMps) || speedMps < 0) return '0 km/h';
  return `${Math.round(speedMps * 3.6)} km/h`;
}

export function formatRouteDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe}m`;
  const hrs = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}
