import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useMap,
} from '@vis.gl/react-google-maps';
import { Compass, MapPin, ShieldCheck } from 'lucide-react';
import type { LiveLocation, RoutePoint, SafeZoneConfig } from '../types';
import { formatCoordinates, formatRelativeTime } from '../utils/pairing';
import { sortRouteChronologically } from '../utils/routeHistory';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
const DEFAULT_CENTER = { lat: 28.6139, lng: 77.209 };

interface MapContentProps {
  location: LiveLocation | null;
  childLabel: string;
  safeZone: SafeZoneConfig | null;
  routePoints?: RoutePoint[];
  activeRoutePointIndex?: number | null;
}

interface GoogleOverlayLike {
  setMap: (map: unknown | null) => void;
}

interface GoogleMapsGlobal {
  maps?: {
    Circle?: new (opts: Record<string, unknown>) => GoogleOverlayLike;
    Polyline?: new (opts: Record<string, unknown>) => GoogleOverlayLike;
  };
}

const MapContent: React.FC<MapContentProps> = ({
  location,
  childLabel,
  safeZone,
  routePoints = [],
  activeRoutePointIndex = null,
}) => {
  const map = useMap();
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [infoOpen, setInfoOpen] = useState(false);
  const circleRef = useRef<GoogleOverlayLike | null>(null);
  const polylineRef = useRef<GoogleOverlayLike | null>(null);

  const sortedRoute = useMemo(() => sortRouteChronologically(routePoints), [routePoints]);
  const playbackPoint =
    activeRoutePointIndex !== null &&
    activeRoutePointIndex >= 0 &&
    activeRoutePointIndex < sortedRoute.length
      ? sortedRoute[activeRoutePointIndex]
      : null;

  const focusLat = playbackPoint?.lat ?? location?.lat ?? null;
  const focusLng = playbackPoint?.lng ?? location?.lng ?? null;

  useEffect(() => {
    if (!map || focusLat === null || focusLng === null) return;
    map.panTo({ lat: focusLat, lng: focusLng });
  }, [map, focusLat, focusLng]);

  const zoneLat = safeZone?.safeZoneLat ?? null;
  const zoneLng = safeZone?.safeZoneLng ?? null;
  const zoneRadius = safeZone?.safeZoneRadiusMeters ?? null;

  useEffect(() => {
    if (!map) return;
    if (circleRef.current) {
      circleRef.current.setMap(null);
      circleRef.current = null;
    }
    const gMaps = (window as unknown as { google?: GoogleMapsGlobal }).google?.maps;
    if (zoneLat !== null && zoneLng !== null && zoneRadius !== null && gMaps?.Circle) {
      circleRef.current = new gMaps.Circle({
        map,
        center: { lat: zoneLat, lng: zoneLng },
        radius: zoneRadius,
        fillColor: '#0D6E6E',
        fillOpacity: 0.12,
        strokeColor: '#0D6E6E',
        strokeOpacity: 0.65,
        strokeWeight: 2,
      });
    }
    return () => {
      if (circleRef.current) {
        circleRef.current.setMap(null);
        circleRef.current = null;
      }
    };
  }, [map, zoneLat, zoneLng, zoneRadius]);

  // Draw daily route history polyline
  useEffect(() => {
    if (!map) return;
    if (polylineRef.current) {
      polylineRef.current.setMap(null);
      polylineRef.current = null;
    }
    const gMaps = (window as unknown as { google?: GoogleMapsGlobal }).google?.maps;
    if (sortedRoute.length >= 2 && gMaps?.Polyline) {
      polylineRef.current = new gMaps.Polyline({
        map,
        path: sortedRoute.map((p) => ({ lat: p.lat, lng: p.lng })),
        geodesic: true,
        strokeColor: '#0284C7',
        strokeOpacity: 0.85,
        strokeWeight: 4,
      });
    }
    return () => {
      if (polylineRef.current) {
        polylineRef.current.setMap(null);
        polylineRef.current = null;
      }
    };
  }, [map, sortedRoute]);

  return (
    <>
      {safeZone && (
        <AdvancedMarker
          position={{ lat: safeZone.safeZoneLat, lng: safeZone.safeZoneLng }}
          title={`Safe Zone: ${safeZone.safeZoneName}`}
        >
          <div className="px-2.5 py-1 rounded-lg bg-white border border-[#0D6E6E] text-[11px] font-semibold text-[#0D6E6E] shadow-sm flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{safeZone.safeZoneName}</span>
          </div>
        </AdvancedMarker>
      )}

      {playbackPoint && (
        <AdvancedMarker
          position={{ lat: playbackPoint.lat, lng: playbackPoint.lng }}
          title={`Route Playback: ${new Date(playbackPoint.recordedAtMs).toLocaleTimeString()}`}
        >
          <div className="px-2 py-1 rounded-lg bg-[#0284C7] text-white text-[11px] font-bold shadow-md border border-white">
            {new Date(playbackPoint.recordedAtMs).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
        </AdvancedMarker>
      )}

      {location && (
        <>
          <AdvancedMarker
            ref={markerRef}
            position={{ lat: location.lat, lng: location.lng }}
            title={`${childLabel} live location`}
            onClick={() => setInfoOpen((prev) => !prev)}
          >
            <Pin background="#0D6E6E" borderColor="#064E4E" glyphColor="#FFFFFF" scale={1.25} />
          </AdvancedMarker>

          {infoOpen && marker && (
            <InfoWindow anchor={marker} onCloseClick={() => setInfoOpen(false)} maxWidth={240}>
              <div className="p-1 space-y-1 text-[#111827]">
                <div className="text-xs font-semibold">{childLabel}</div>
                <div className="font-mono tabular-nums text-[11px] text-[#4B5563]">
                  {formatCoordinates(location.lat, location.lng)}
                </div>
                <div className="text-[11px] text-[#6B7280]">
                  Accuracy ±{location.accuracyMeters}m · {formatRelativeTime(location.updatedAtMs)}
                </div>
              </div>
            </InfoWindow>
          )}
        </>
      )}
    </>
  );
};

interface LiveLocationMapProps {
  location: LiveLocation | null;
  childLabel: string;
  safeZone: SafeZoneConfig | null;
  quotaExceeded: boolean;
  routePoints?: RoutePoint[];
  activeRoutePointIndex?: number | null;
}

export const LiveLocationMap: React.FC<LiveLocationMapProps> = ({
  location,
  childLabel,
  safeZone,
  quotaExceeded,
  routePoints = [],
  activeRoutePointIndex = null,
}) => {
  const center = location
    ? { lat: location.lat, lng: location.lng }
    : safeZone
    ? { lat: safeZone.safeZoneLat, lng: safeZone.safeZoneLng }
    : DEFAULT_CENTER;

  if (!MAPS_API_KEY || quotaExceeded) {
    return (
      <div
        data-testid="map-fallback-container"
        className="h-[360px] sm:h-[420px] w-full rounded-xl border border-[#E5E9F0] bg-[#F7F8FA] flex flex-col items-center justify-center p-6 text-center space-y-3"
      >
        <div className="w-12 h-12 rounded-xl bg-white border border-[#E5E9F0] text-[#0D6E6E] flex items-center justify-center">
          <Compass className="w-6 h-6" />
        </div>
        <div className="space-y-1 max-w-sm">
          <p className="text-sm font-semibold text-[#111827]">
            {location ? `${childLabel} GPS Coordinates Received` : 'Waiting for GPS Coordinates'}
          </p>
          {location ? (
            <p className="font-mono tabular-nums text-xs text-[#0D6E6E]">
              {formatCoordinates(location.lat, location.lng)} (±{location.accuracyMeters}m)
            </p>
          ) : (
            <p className="text-xs text-[#4B5563]">
              Coordinates will appear here as soon as the child device publishes a location fix.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="google-map-container"
      className="relative h-[360px] sm:h-[420px] w-full rounded-xl overflow-hidden border border-[#E5E9F0] bg-[#EEF2F6]"
    >
      <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="en" region="IN">
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={center}
          defaultZoom={15}
          gestureHandling="greedy"
          streetViewControl={false}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          style={{ width: '100%', height: '100%' }}
        >
          <MapContent
            location={location}
            childLabel={childLabel}
            safeZone={safeZone}
            routePoints={routePoints}
            activeRoutePointIndex={activeRoutePointIndex}
          />
        </GoogleMap>
      </APIProvider>

      {!location && (
        <div className="pointer-events-none absolute inset-x-4 bottom-4 bg-white/95 backdrop-blur-sm border border-[#E5E9F0] rounded-xl px-4 py-3 flex items-center gap-3">
          <MapPin className="w-4 h-4 text-[#0D6E6E] shrink-0" />
          <p className="text-xs text-[#374151]">
            Location sharing is enabled. Waiting for {childLabel} to send its first GPS fix.
          </p>
        </div>
      )}
    </div>
  );
};
