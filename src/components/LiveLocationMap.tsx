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
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, ExternalLink, Layers, MapPin, ShieldCheck } from 'lucide-react';
import type { LiveLocation, RoutePoint, SafeZoneConfig } from '../types';
import { formatCoordinates, formatRelativeTime } from '../utils/pairing';
import { sortRouteChronologically } from '../utils/routeHistory';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
const DEFAULT_CENTER = { lat: 28.6139, lng: 77.209 };

type MapLayerMode = 'hybrid' | 'satellite' | 'roadmap';

interface MapContentProps {
  location: LiveLocation | null;
  childLabel: string;
  safeZone: SafeZoneConfig | null;
  routePoints?: RoutePoint[];
  activeRoutePointIndex?: number | null;
  recenterNonce: number;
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildGoogleMapsExternalUrl(lat: number, lng: number, layer: MapLayerMode): string {
  const base = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${lat.toFixed(6)},${lng.toFixed(6)}`
  )}`;
  return layer === 'roadmap' ? base : `${base}&t=k`;
}

const MapContent: React.FC<MapContentProps> = ({
  location,
  childLabel,
  safeZone,
  routePoints = [],
  activeRoutePointIndex = null,
  recenterNonce,
}) => {
  const map = useMap();
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [infoOpen, setInfoOpen] = useState(false);
  const circleRef = useRef<GoogleOverlayLike | null>(null);
  const accuracyCircleRef = useRef<GoogleOverlayLike | null>(null);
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
  }, [map, focusLat, focusLng, recenterNonce]);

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
        fillOpacity: 0.14,
        strokeColor: '#14B8A6',
        strokeOpacity: 0.85,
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

  const locLat = location?.lat ?? null;
  const locLng = location?.lng ?? null;
  const locAcc = location?.accuracyMeters ?? null;

  useEffect(() => {
    if (!map) return;
    if (accuracyCircleRef.current) {
      accuracyCircleRef.current.setMap(null);
      accuracyCircleRef.current = null;
    }
    const gMaps = (window as unknown as { google?: GoogleMapsGlobal }).google?.maps;
    if (locLat !== null && locLng !== null && locAcc !== null && locAcc > 0 && gMaps?.Circle) {
      accuracyCircleRef.current = new gMaps.Circle({
        map,
        center: { lat: locLat, lng: locLng },
        radius: Math.min(locAcc, 500),
        fillColor: '#0EA5E9',
        fillOpacity: 0.16,
        strokeColor: '#38BDF8',
        strokeOpacity: 0.7,
        strokeWeight: 1.5,
      });
    }
    return () => {
      if (accuracyCircleRef.current) {
        accuracyCircleRef.current.setMap(null);
        accuracyCircleRef.current = null;
      }
    };
  }, [map, locLat, locLng, locAcc]);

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
        strokeColor: '#38BDF8',
        strokeOpacity: 0.92,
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
            <Pin background="#0D6E6E" borderColor="#FFFFFF" glyphColor="#FFFFFF" scale={1.25} />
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

interface InteractiveLeafletFallbackProps {
  location: LiveLocation | null;
  childLabel: string;
  safeZone: SafeZoneConfig | null;
  routePoints: RoutePoint[];
  activeRoutePointIndex: number | null;
  layerMode: MapLayerMode;
  recenterNonce: number;
}

const InteractiveLeafletFallback: React.FC<InteractiveLeafletFallbackProps> = ({
  location,
  childLabel,
  safeZone,
  routePoints,
  activeRoutePointIndex,
  layerMode,
  recenterNonce,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);

  const sortedRoute = useMemo(() => sortRouteChronologically(routePoints), [routePoints]);
  const playbackPoint =
    activeRoutePointIndex !== null &&
    activeRoutePointIndex >= 0 &&
    activeRoutePointIndex < sortedRoute.length
      ? sortedRoute[activeRoutePointIndex]
      : null;

  const initialLat = location?.lat ?? safeZone?.safeZoneLat ?? DEFAULT_CENTER.lat;
  const initialLng = location?.lng ?? safeZone?.safeZoneLng ?? DEFAULT_CENTER.lng;

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [initialLat, initialLng],
      zoom: location ? 17 : 13,
      zoomControl: false,
      attributionControl: true,
    });
    L.control.zoom({ position: 'bottomleft' }).addTo(map);

    tileGroupRef.current = L.layerGroup().addTo(map);
    overlayGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const resizeTimer = window.setTimeout(() => {
      try {
        map.invalidateSize();
      } catch {
        // Ignore if unmounted
      }
    }, 180);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      tileGroupRef.current = null;
      overlayGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch tile layers cleanly between HD Satellite Hybrid, Satellite, and Street
  useEffect(() => {
    const tileGroup = tileGroupRef.current;
    if (!tileGroup) return;
    tileGroup.clearLayers();

    if (layerMode === 'roadmap') {
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors',
      }).addTo(tileGroup);
    } else {
      // High-resolution worldwide Esri World Imagery (works in India & globally with zero API key!)
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          attribution: 'Tiles &copy; Esri &mdash; World Imagery',
        }
      ).addTo(tileGroup);

      if (layerMode === 'hybrid') {
        L.tileLayer(
          'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
          {
            maxZoom: 19,
            opacity: 0.92,
          }
        ).addTo(tileGroup);
        L.tileLayer(
          'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
          {
            maxZoom: 19,
            opacity: 0.72,
          }
        ).addTo(tileGroup);
      }
    }
  }, [layerMode]);

  // Render markers, accuracy ring, safe zone, route polyline & playback marker
  useEffect(() => {
    const map = mapRef.current;
    const overlayGroup = overlayGroupRef.current;
    if (!map || !overlayGroup) return;
    overlayGroup.clearLayers();

    if (safeZone) {
      L.circle([safeZone.safeZoneLat, safeZone.safeZoneLng], {
        radius: safeZone.safeZoneRadiusMeters,
        color: '#14B8A6',
        weight: 2,
        fillColor: '#0D6E6E',
        fillOpacity: 0.16,
      }).addTo(overlayGroup);

      const zoneIcon = L.divIcon({
        className: 'kinguard-safezone-pin',
        html: `<div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:8px;background:#ffffff;border:1.5px solid #0D6E6E;color:#0D6E6E;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.22);">${escapeHtml(safeZone.safeZoneName)}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker([safeZone.safeZoneLat, safeZone.safeZoneLng], { icon: zoneIcon }).addTo(overlayGroup);
    }

    if (sortedRoute.length >= 2) {
      L.polyline(
        sortedRoute.map((p) => [p.lat, p.lng] as [number, number]),
        {
          color: '#38BDF8',
          weight: 4,
          opacity: 0.92,
        }
      ).addTo(overlayGroup);
    }

    if (playbackPoint) {
      const timeLabel = new Date(playbackPoint.recordedAtMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      const playIcon = L.divIcon({
        className: 'kinguard-playback-pin',
        html: `<div style="padding:3px 8px;border-radius:8px;background:#0284C7;color:#ffffff;font-size:11px;font-weight:700;border:2px solid #ffffff;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.3);">${escapeHtml(timeLabel)}</div>`,
        iconSize: [0, 0],
        iconAnchor: [24, 14],
      });
      L.marker([playbackPoint.lat, playbackPoint.lng], { icon: playIcon }).addTo(overlayGroup);
    }

    if (location) {
      if (location.accuracyMeters > 0) {
        L.circle([location.lat, location.lng], {
          radius: Math.min(location.accuracyMeters, 500),
          color: '#38BDF8',
          weight: 1.5,
          fillColor: '#0EA5E9',
          fillOpacity: 0.18,
        }).addTo(overlayGroup);
      }

      const childIcon = L.divIcon({
        className: 'kinguard-child-pin',
        html: `<div style="position:relative;display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);">
          <div style="padding:3px 9px;border-radius:999px;background:#0D6E6E;color:#ffffff;font-size:11px;font-weight:700;border:2px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.35);white-space:nowrap;">${escapeHtml(childLabel)}</div>
          <div style="width:14px;height:14px;margin-top:3px;border-radius:999px;background:#10B981;border:3px solid #ffffff;box-shadow:0 0 0 4px rgba(16,185,129,0.35);"></div>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([location.lat, location.lng], { icon: childIcon }).addTo(overlayGroup);
      marker.bindPopup(
        `<div style="font-family:system-ui,sans-serif;min-width:160px;">
          <div style="font-weight:700;font-size:12px;color:#111827;">${escapeHtml(childLabel)}</div>
          <div style="font-family:monospace;font-size:11px;color:#0D6E6E;margin-top:2px;">${escapeHtml(formatCoordinates(location.lat, location.lng))}</div>
          <div style="font-size:11px;color:#6B7280;margin-top:2px;">Accuracy ±${Math.round(location.accuracyMeters)}m · ${escapeHtml(formatRelativeTime(location.updatedAtMs))}</div>
        </div>`
      );
    }
  }, [location, childLabel, safeZone, sortedRoute, playbackPoint]);

  // Smooth pan whenever live coordinates, playback point, or Recenter button updates
  const focusLat = playbackPoint?.lat ?? location?.lat ?? safeZone?.safeZoneLat ?? null;
  const focusLng = playbackPoint?.lng ?? location?.lng ?? safeZone?.safeZoneLng ?? null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || focusLat === null || focusLng === null) return;
    map.setView([focusLat, focusLng], Math.max(map.getZoom(), 16), { animate: true });
  }, [focusLat, focusLng, recenterNonce]);

  return (
    <div
      ref={containerRef}
      data-testid="leaflet-satellite-map"
      className="h-full w-full z-0"
      style={{ minHeight: '360px' }}
    />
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
  // Default to Satellite Hybrid so Parent immediately sees real buildings, streets & landmarks
  const [layerMode, setLayerMode] = useState<MapLayerMode>('hybrid');
  const [recenterNonce, setRecenterNonce] = useState(0);

  const center = location
    ? { lat: location.lat, lng: location.lng }
    : safeZone
    ? { lat: safeZone.safeZoneLat, lng: safeZone.safeZoneLng }
    : DEFAULT_CENTER;

  const useGoogleMaps = Boolean(MAPS_API_KEY) && !quotaExceeded;
  const externalMapsUrl = location
    ? buildGoogleMapsExternalUrl(location.lat, location.lng, layerMode)
    : null;

  return (
    <div
      data-testid={useGoogleMaps ? 'google-map-container' : 'satellite-map-container'}
      className="relative h-[380px] sm:h-[440px] w-full rounded-xl overflow-hidden border border-[#E5E9F0] bg-[#0F172A]"
    >
      {useGoogleMaps ? (
        <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="en" region="IN">
          <GoogleMap
            mapId="DEMO_MAP_ID"
            mapTypeId={layerMode}
            defaultCenter={center}
            defaultZoom={16}
            gestureHandling="greedy"
            streetViewControl={false}
            mapTypeControl={false}
            fullscreenControl={false}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            style={{ width: '100%', height: '100%' }}
          >
            <MapContent
              location={location}
              childLabel={childLabel}
              safeZone={safeZone}
              routePoints={routePoints}
              activeRoutePointIndex={activeRoutePointIndex}
              recenterNonce={recenterNonce}
            />
          </GoogleMap>
        </APIProvider>
      ) : (
        <InteractiveLeafletFallback
          location={location}
          childLabel={childLabel}
          safeZone={safeZone}
          routePoints={routePoints}
          activeRoutePointIndex={activeRoutePointIndex}
          layerMode={layerMode}
          recenterNonce={recenterNonce}
        />
      )}

      {/* Top-Left Recenter Button (keeps Google logo at bottom-left 100% visible) */}
      {location && (
        <div className="absolute top-3 left-3 z-[400] pointer-events-none">
          <button
            type="button"
            onClick={() => setRecenterNonce((n) => n + 1)}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/95 backdrop-blur-sm border border-[#E5E9F0] text-xs font-semibold text-[#111827] shadow-md hover:bg-white cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5 text-[#0D6E6E]" />
            <span className="hidden sm:inline">Center on {childLabel}</span>
            <span className="sm:hidden">Center</span>
          </button>
        </div>
      )}

      {/* Map View Switcher (Hybrid / Satellite / Street) */}
      <div className="absolute top-3 right-3 z-[400] flex items-center gap-1 rounded-xl bg-white/95 backdrop-blur-sm p-1 shadow-md border border-[#E5E9F0]">
        <Layers className="w-3.5 h-3.5 text-[#0D6E6E] ml-1.5 mr-0.5 hidden sm:block" />
        {(
          [
            { id: 'hybrid', label: 'Hybrid' },
            { id: 'satellite', label: 'Satellite' },
            { id: 'roadmap', label: 'Street' },
          ] as const
        ).map((item) => {
          const active = layerMode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setLayerMode(item.id)}
              data-testid={`map-layer-${item.id}`}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#0D6E6E] text-white shadow-xs'
                  : 'text-[#374151] hover:bg-[#F3F4F6]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* External Maps Action — positioned cleanly above the map attribution bar */}
      {location && externalMapsUrl && (
        <div className="absolute bottom-8 right-12 z-[400] pointer-events-none">
          <a
            href={externalMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold shadow-md hover:bg-[#0B5A5A]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Open in Google Maps
          </a>
        </div>
      )}

      {!location && (
        <div className="pointer-events-none absolute inset-x-4 bottom-4 z-[400] bg-white/95 backdrop-blur-sm border border-[#E5E9F0] rounded-xl px-4 py-3 flex items-center gap-3 shadow-sm">
          <MapPin className="w-4 h-4 text-[#0D6E6E] shrink-0" />
          <p className="text-xs text-[#374151]">
            Location sharing is enabled. Waiting for {childLabel} to send its first GPS fix.
          </p>
        </div>
      )}
    </div>
  );
};
