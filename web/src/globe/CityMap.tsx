/* Dark street map (OpenFreeMap tiles, MapLibre). Tile requests carry only the area on screen, never a client's details. */
import { useEffect, useRef } from 'react';
import { AttributionControl, Map as StreetMap, Marker, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Pin } from './spread';

setWorkerUrl(workerUrl);
type Props = {
  center: { lat: number; lng: number }; zoom: number; pins: Pin[]; selected: string | null; onPick: (id: string) => void;
  /** Set while someone is choosing a spot: the next tap reports where. */
  placing: { lat: number; lng: number } | null; onPlace: ((at: { lat: number; lng: number }) => void) | null; onUnavailable: () => void;
};
export default function CityMap(p: Props) {
  const host = useRef<HTMLDivElement>(null), map = useRef<StreetMap | null>(null), live = useRef(p);
  useEffect(() => { live.current = p; });
  useEffect(() => {
    let m: StreetMap;
    try {
      m = new StreetMap({ container: host.current!, style: 'https://tiles.openfreemap.org/styles/dark', center: [p.center.lng, p.center.lat], zoom: p.zoom, attributionControl: false, dragRotate: false });
    } catch { live.current.onUnavailable(); return; }
    m.touchZoomRotate.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), 'top-left');
    m.addControl(new AttributionControl({ compact: true }), 'bottom-right');
    m.on('click', (e) => live.current.onPlace?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    map.current = m;
    return () => { map.current = null; m.remove(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    map.current?.flyTo({ center: [p.center.lng, p.center.lat], zoom: p.zoom, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1400 });
  }, [p.center.lat, p.center.lng, p.zoom]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const made = p.pins.map((pin) => {
      const el = document.createElement('button'); // built as elements, so a client's name can never be markup
      el.type = 'button';
      el.className = `pin${pin.id === p.selected ? ' on' : ''}${pin.exact ? '' : ' rough'}`;
      el.style.setProperty('--c', pin.color);
      el.setAttribute('aria-label', pin.exact ? pin.name : `${pin.name}, city only`);
      const name = document.createElement('span');
      name.textContent = pin.name;
      el.append(document.createElement('i'), document.createElement('b'), name);
      el.addEventListener('click', (e) => { if (!live.current.onPlace) { e.stopPropagation(); live.current.onPick(pin.id); } });
      return new Marker({ element: el }).setLngLat([pin.lng, pin.lat]).addTo(m);
    });
    return () => made.forEach((x) => x.remove());
  }, [p.pins, p.selected]);
  useEffect(() => {
    const m = map.current;
    if (!m || !p.placing) return;
    const el = document.createElement('div');
    el.className = 'pin on';
    el.style.setProperty('--c', '#ffffff');
    el.append(document.createElement('i'), document.createElement('b'));
    const mark = new Marker({ element: el, draggable: true }).setLngLat([p.placing.lng, p.placing.lat]).addTo(m);
    mark.on('dragend', () => { const at = mark.getLngLat(); live.current.onPlace?.({ lat: at.lat, lng: at.lng }); });
    return () => { mark.remove(); };
  }, [p.placing]);
  return <div ref={host} className="fill" style={{ position: 'absolute' }} data-placing={!!p.onPlace} />;
}
