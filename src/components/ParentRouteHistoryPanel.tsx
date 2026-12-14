import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Compass, Flag, MapPin, Pause, Play, Route } from 'lucide-react';
import type { RoutePoint } from '../types';
import {
  computeRouteStats,
  formatRouteDuration,
  formatSpeedKmh,
  sortRouteChronologically,
} from '../utils/routeHistory';
import { formatCoordinates } from '../utils/pairing';

interface ParentRouteHistoryPanelProps {
  routePoints: RoutePoint[];
  selectedIndex: number | null;
  onSelectIndex: (index: number | null) => void;
}

export const ParentRouteHistoryPanel: React.FC<ParentRouteHistoryPanelProps> = ({
  routePoints,
  selectedIndex,
  onSelectIndex,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);

  const sortedPoints = useMemo(() => sortRouteChronologically(routePoints), [routePoints]);
  const stats = useMemo(() => computeRouteStats(sortedPoints), [sortedPoints]);

  const activeIdx =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < sortedPoints.length
      ? selectedIndex
      : sortedPoints.length > 0
      ? sortedPoints.length - 1
      : 0;

  const activePoint = sortedPoints[activeIdx] ?? null;

  // Timeline playback loop
  useEffect(() => {
    if (!isPlaying || sortedPoints.length < 2) return;
    const timer = window.setInterval(() => {
      onSelectIndex(
        selectedIndex === null || selectedIndex >= sortedPoints.length - 1
          ? 0
          : selectedIndex + 1
      );
    }, 900);
    return () => window.clearInterval(timer);
  }, [isPlaying, selectedIndex, sortedPoints.length, onSelectIndex]);

  const handleTogglePlay = () => {
    if (sortedPoints.length < 2) return;
    if (!isPlaying) {
      if (selectedIndex === null || selectedIndex >= sortedPoints.length - 1) {
        onSelectIndex(0);
      }
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
    }
  };

  if (sortedPoints.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4">
        <div className="flex items-center gap-2 text-sm font-bold text-[#111827]">
          <Route className="w-4 h-4 text-[#0D6E6E]" />
          Location Route History
        </div>
        <p className="text-xs text-[#6B7280] mt-1.5">
          GPS breadcrumbs are automatically compressed and recorded as your child moves (&ge;35m or every 5 min).
          Route history will appear here once location updates are received.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Route className="w-4 h-4 text-[#0D6E6E]" />
          <h3 className="text-sm font-bold text-[#111827]">Daily Location Route History</h3>
          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#F2FAFA] text-[#0D6E6E] border border-[#CCF0EE]">
            {stats.pointCount} GPS points
          </span>
        </div>

        <div className="flex items-center gap-2">
          {selectedIndex !== null && (
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                onSelectIndex(null);
              }}
              className="text-xs font-semibold text-[#6B7280] hover:text-[#111827] px-2 py-1"
            >
              Reset Live
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePlay}
            disabled={sortedPoints.length < 2}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757] disabled:opacity-50"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Pause Replay' : 'Replay Route'}
          </button>
        </div>
      </div>

      {/* Route Stats Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-xl bg-[#F9FAFB] border border-[#E5E9F0] p-2.5">
          <p className="text-[11px] text-[#6B7280] font-medium">Distance</p>
          <p className="text-base font-bold text-[#111827] mt-0.5 tabular-nums">
            {stats.totalDistanceKm} km
          </p>
        </div>
        <div className="rounded-xl bg-[#F9FAFB] border border-[#E5E9F0] p-2.5">
          <p className="text-[11px] text-[#6B7280] font-medium">Peak Speed</p>
          <p className="text-base font-bold text-[#111827] mt-0.5 tabular-nums">
            {stats.maxSpeedKmh} km/h
          </p>
        </div>
        <div className="rounded-xl bg-[#F9FAFB] border border-[#E5E9F0] p-2.5">
          <p className="text-[11px] text-[#6B7280] font-medium">Active Span</p>
          <p className="text-base font-bold text-[#111827] mt-0.5 tabular-nums">
            {formatRouteDuration(stats.durationMinutes)}
          </p>
        </div>
        <div className="rounded-xl bg-[#F9FAFB] border border-[#E5E9F0] p-2.5">
          <p className="text-[11px] text-[#6B7280] font-medium">Detected Stops</p>
          <p className="text-base font-bold text-[#111827] mt-0.5 tabular-nums">
            {stats.stopCount}
          </p>
        </div>
      </div>

      {/* Interactive Timeline Scrubber */}
      {sortedPoints.length >= 2 && activePoint && (
        <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F172A]">
              <Clock className="w-3.5 h-3.5 text-[#0D6E6E]" />
              {new Date(activePoint.recordedAtMs).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
              <span className="text-[#64748B] font-normal">
                (Point {activeIdx + 1} of {sortedPoints.length})
              </span>
            </span>
            <span className="inline-flex items-center gap-1 text-[#475569] font-mono text-[11px]">
              <Compass className="w-3.5 h-3.5 text-[#0D6E6E]" />
              {formatSpeedKmh(activePoint.speedMps)} · {formatCoordinates(activePoint.lat, activePoint.lng)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={sortedPoints.length - 1}
            value={activeIdx}
            onChange={(e) => {
              setIsPlaying(false);
              onSelectIndex(Number(e.target.value));
            }}
            aria-label="Route timeline playback scrubber"
            className="w-full accent-[#0D6E6E] cursor-pointer"
          />
          <div className="flex items-center justify-between text-[10px] text-[#64748B]">
            <span>
              Start:{' '}
              {new Date(sortedPoints[0].recordedAtMs).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>
              Latest:{' '}
              {new Date(
                sortedPoints[sortedPoints.length - 1].recordedAtMs
              ).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
        </div>
      )}

      {/* Detected Dwell Stops */}
      {stats.stops.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#4B5563]">Detected Stops (3+ min stay)</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {stats.stops.map((stop, idx) => (
              <div
                key={stop.id}
                className="flex items-start gap-2.5 p-2.5 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] text-xs"
              >
                <div className="w-6 h-6 rounded-lg bg-[#E6F4F4] text-[#0D6E6E] flex items-center justify-center shrink-0 font-bold">
                  {idx === 0 ? <Flag className="w-3.5 h-3.5" /> : <MapPin className="w-3.5 h-3.5" />}
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-[#111827]">
                    Stop #{idx + 1} · {formatRouteDuration(stop.dwellMinutes)} stay
                  </p>
                  <p className="text-[11px] text-[#6B7280] mt-0.5">
                    {new Date(stop.arrivedAtMs).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    –{' '}
                    {new Date(stop.departedAtMs).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                  <p className="text-[10px] font-mono text-[#6B7280] truncate">
                    {formatCoordinates(stop.lat, stop.lng)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
