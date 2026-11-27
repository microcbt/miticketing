import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './venueMap.css';

type Props = {
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  onChange: (latitude: number, longitude: number) => void;
};
const token = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN as string | undefined;

// The component name/configuration stay compatible; Mapbox supplies tiles only.
export function MapboxVenuePicker({ latitude, longitude, radiusMeters, onChange }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const radius = useRef<L.Circle | null>(null);
  const [tileError, setTileError] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!token || !container.current || map.current) return;
    const initial: L.LatLngTuple = latitude != null && longitude != null
      ? [latitude, longitude] : [9.0579, 7.4951];
    const instance = L.map(container.current, {
      center: initial, zoom: latitude != null && longitude != null ? 16 : 5,
      minZoom: 2, maxZoom: 20, scrollWheelZoom: false,
    });
    instance.zoomControl.setPosition('topright');
    // 512px tiles + offset use fewer billable requests than 256px tiles.
    const tiles = L.tileLayer(
      `https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/512/{z}/{x}/{y}?access_token=${encodeURIComponent(token)}`,
      { tileSize: 512, zoomOffset: -1, minZoom: 2, maxZoom: 20,
        attribution: '&copy; <a href="https://www.mapbox.com/about/maps/">Mapbox</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> <a href="https://apps.mapbox.com/feedback/">Improve this map</a>',
      },
    );
    tiles.on('tileerror', () => setTileError(true));
    tiles.on('loading', () => setTileError(false));
    tiles.addTo(instance);
    instance.on('click', (event: L.LeafletMouseEvent) => {
      const point = event.latlng.wrap();
      onChangeRef.current(point.lat, point.lng);
    });
    map.current = instance;
    const observer = new ResizeObserver(() => instance.invalidateSize({ pan: false }));
    observer.observe(container.current);
    return () => {
      observer.disconnect(); tiles.off(); instance.remove();
      map.current = null; marker.current = null; radius.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    if (latitude == null || longitude == null) {
      marker.current?.remove(); radius.current?.remove();
      marker.current = null; radius.current = null;
      return;
    }
    const point: L.LatLngTuple = [latitude, longitude];
    if (!marker.current) {
      marker.current = L.marker(point, {
        draggable: true, title: 'Venue location — drag to move', alt: 'Venue location',
        icon: L.divIcon({ className: 'venue-map-pin', html: '<span></span>', iconSize: [28, 28], iconAnchor: [14, 14] }),
      }).addTo(instance);
      marker.current.on('dragend', () => {
        const moved = marker.current!.getLatLng().wrap();
        onChangeRef.current(moved.lat, moved.lng);
      });
    } else marker.current.setLatLng(point);
    instance.setView(point, Math.max(instance.getZoom(), 16), { animate: false });
  }, [latitude, longitude]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || latitude == null || longitude == null) return;
    const meters = Number.isFinite(radiusMeters) ? Math.max(0, radiusMeters) : 0;
    const point: L.LatLngTuple = [latitude, longitude];
    if (!radius.current) {
      radius.current = L.circle(point, {
        radius: meters, color: '#0f766e', fillOpacity: 0.16, weight: 2, interactive: false,
      }).addTo(instance);
    } else radius.current.setLatLng(point).setRadius(meters);
  }, [latitude, longitude, radiusMeters]);

  if (!token) return <p className="info-msg">Map preview is unavailable until <code>VITE_MAPBOX_ACCESS_TOKEN</code> is configured. Coordinate fields remain fully functional.</p>;
  return <>
    <p className="text-sm">Click the map or drag the pin to select the venue. You can also enter coordinates in the fields below. The circle shows the allowed radius.</p>
    {tileError && <p role="status" className="info-msg">Map tiles could not load. Check your connection and Mapbox token settings. Coordinate fields remain available.</p>}
    <div ref={container} className="venue-map" aria-label="Venue geofence map" />
  </>;
}

export default MapboxVenuePicker;
