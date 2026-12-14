import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldRecordRoutePoint,
  detectRouteStops,
  computeRouteStats,
  formatSpeedKmh,
  formatRouteDuration,
} from './routeHistory';
import type { RoutePoint } from '../types';

test('shouldRecordRoutePoint compresses static GPS points and rejects poor accuracy', () => {
  const base = { lat: 28.6139, lng: 77.209, accuracyMeters: 12, recordedAtMs: 1_000_000 };

  assert.equal(shouldRecordRoutePoint(null, base), true);

  // Small jitter (10m) within 30s -> skip
  assert.equal(
    shouldRecordRoutePoint(base, {
      lat: 28.61395,
      lng: 77.20905,
      accuracyMeters: 15,
      recordedAtMs: 1_030_000,
    }),
    false
  );

  // Poor accuracy (> 250m) -> skip even if far
  assert.equal(
    shouldRecordRoutePoint(base, {
      lat: 28.62,
      lng: 77.22,
      accuracyMeters: 420,
      recordedAtMs: 1_060_000,
    }),
    false
  );

  // Moved >= 35m -> record
  assert.equal(
    shouldRecordRoutePoint(base, {
      lat: 28.6145,
      lng: 77.209,
      accuracyMeters: 18,
      recordedAtMs: 1_020_000,
    }),
    true
  );

  // Same spot after 5+ minutes -> record heartbeat breadcrumb
  assert.equal(
    shouldRecordRoutePoint(base, {
      lat: 28.61391,
      lng: 77.209,
      accuracyMeters: 14,
      recordedAtMs: 1_000_000 + 6 * 60 * 1000,
    }),
    true
  );
});

test('detectRouteStops and computeRouteStats identify dwell stops and distance accurately', () => {
  const t0 = 1_700_000_000_000;
  const pts: RoutePoint[] = [
    // Dwell at Home for 6 minutes
    { id: '1', lat: 28.6139, lng: 77.209, accuracyMeters: 10, speedMps: 0, recordedAtMs: t0, createdAtMs: t0 },
    { id: '2', lat: 28.61395, lng: 77.20902, accuracyMeters: 12, speedMps: 0.2, recordedAtMs: t0 + 6 * 60_000, createdAtMs: t0 + 6 * 60_000 },
    // Travel to School (~1.1 km north)
    { id: '3', lat: 28.6189, lng: 77.209, accuracyMeters: 12, speedMps: 8.5, recordedAtMs: t0 + 8 * 60_000, createdAtMs: t0 + 8 * 60_000 },
    { id: '4', lat: 28.6239, lng: 77.209, accuracyMeters: 10, speedMps: 7.0, recordedAtMs: t0 + 10 * 60_000, createdAtMs: t0 + 10 * 60_000 },
    // Dwell at School for 12 minutes
    { id: '5', lat: 28.62392, lng: 77.20904, accuracyMeters: 10, speedMps: 0, recordedAtMs: t0 + 22 * 60_000, createdAtMs: t0 + 22 * 60_000 },
  ];

  const stops = detectRouteStops(pts);
  assert.equal(stops.length, 2);
  assert.equal(stops[0].dwellMinutes, 6);
  assert.equal(stops[1].dwellMinutes, 12);

  const stats = computeRouteStats(pts);
  assert.equal(stats.pointCount, 5);
  assert.equal(stats.stopCount, 2);
  assert.ok(stats.totalDistanceKm > 1.0 && stats.totalDistanceKm < 1.3);
  assert.ok(stats.maxSpeedKmh >= 30);
  assert.equal(stats.durationMinutes, 22);
  assert.equal(formatSpeedKmh(10), '36 km/h');
  assert.equal(formatRouteDuration(135), '2h 15m');
});
