/*
 * The globe: earth, city lights, stars, rings and motion. It only ever draws the places it
 * is given, so it can only show one dealership's clients.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { NAMED_CITIES, WORLD_CITIES } from './cities';

export type Place = { key: string; label: string; lat: number; lng: number; color: string };
const toVec3 = (lat: number, lng: number, r: number) => {
  const phi = ((90 - lat) * Math.PI) / 180, theta = ((lng + 180) * Math.PI) / 180;
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
};
const lngToRot = (lng: number) => (-(lng + 90) * Math.PI) / 180;
function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(48, 48, 0, 48, 48, 48);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(150,215,255,.75)'); g.addColorStop(1, 'rgba(90,170,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 96, 96);
  return new THREE.CanvasTexture(c);
}

export default function Globe({ places, focus, onPick, onUnavailable }: { places: Place[]; focus: { lat: number; lng: number } | null; onPick: (key: string) => void; onUnavailable: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<{ setPlaces: (p: Place[]) => void; setFocus: (f: typeof focus) => void } | null>(null);
  const cb = useRef({ onPick, onUnavailable });
  useEffect(() => { cb.current = { onPick, onUnavailable }; });

  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { cb.current.onUnavailable(); return; }
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.domElement.style.display = 'block';
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100), root = new THREE.Group();
    scene.add(root);

    const loader = new THREE.TextureLoader();
    const day = loader.load('/globe/earth-blue-marble.jpg'), night = loader.load('/globe/earth-night.jpg');
    day.anisotropy = renderer.capabilities.getMaxAnisotropy();
    root.add(new THREE.Mesh(new THREE.SphereGeometry(1, 96, 96), new THREE.MeshPhongMaterial({
      map: day, emissiveMap: night, emissive: new THREE.Color().setHex(0xffe9bd, THREE.LinearSRGBColorSpace), emissiveIntensity: 1.5,
      color: new THREE.Color().setHex(0x4d6484, THREE.LinearSRGBColorSpace), shininess: 6, specular: new THREE.Color().setHex(0x1b2838, THREE.LinearSRGBColorSpace),
    })));
    const stars = new Float32Array(1400 * 3);
    for (let i = 0; i < 1400; i++) {
      const r = 26 + Math.random() * 22, t = Math.random() * Math.PI * 2, p = Math.acos(2 * Math.random() - 1);
      stars.set([r * Math.sin(p) * Math.cos(t), r * Math.cos(p), r * Math.sin(p) * Math.sin(t)], i * 3);
    }
    const points = (xyz: Float32Array, m: THREE.PointsMaterialParameters) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
      return new THREE.Points(g, new THREE.PointsMaterial({ sizeAttenuation: true, transparent: true, ...m }));
    };
    scene.add(points(stars, { color: 0x9fb6d8, size: 0.13, opacity: 0.7 }));
    scene.add(new THREE.AmbientLight(0x2a4066, 0.7 * Math.PI));
    const sun = new THREE.DirectionalLight(0xcfdcf5, 0.8 * Math.PI);
    sun.position.set(-2.4, 1.1, 2.2);
    scene.add(sun);
    const glow = dotTexture();
    root.add(points(new Float32Array(WORLD_CITIES.flatMap(([a, b]) => toVec3(a, b, 1.012).toArray())), { map: glow, color: 0xaee4ff, size: 0.11, depthWrite: false, blending: THREE.AdditiveBlending }));

    const label = (cls: string, text: string) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; el.appendChild(d); return d; };
    const minis = NAMED_CITIES.map(([n, la, ln]) => ({ el: label('globe-mini', n), v: toVec3(la, ln, 1.01) }));

    type Marker = { key: string; g: THREE.Group; ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; label: HTMLDivElement };
    let markers: Marker[] = [];
    const free = (o: THREE.Object3D) => o.traverse((x) => {
      const m = x as THREE.Mesh;
      m.geometry?.dispose();
      for (const mat of [m.material ?? []].flat()) { for (const v of Object.values(mat)) if (v instanceof THREE.Texture && v !== glow) v.dispose(); mat.dispose(); }
    });
    const setPlaces = (list: Place[]) => {
      for (const m of markers) { root.remove(m.g); free(m.g); m.label.remove(); }
      markers = list.map((p) => {
        const pos = toVec3(p.lat, p.lng, 1.012), g = new THREE.Group();
        g.position.copy(pos);
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: p.color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        sprite.scale.setScalar(0.2);
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.058, 40), new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }));
        ring.lookAt(pos.clone().multiplyScalar(3));
        g.add(sprite, new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })), ring);
        root.add(g);
        return { key: p.key, g, ring, label: label('globe-label', p.label) };
      });
    };
    const target = { dist: 3.9, rotY: lngToRot(-84), rotX: 0.24 }, cur = { ...target, dist: calm ? 3.9 : 6.2 };
    let spin = !calm, dragging = false;
    const setFocus = (f: { lat: number; lng: number } | null) => {
      spin = !f && !calm;
      if (f) {
        // Turn the short way round, however long it has been spinning.
        const want = lngToRot(f.lng), turn = Math.PI * 2;
        target.rotY = want + Math.round((target.rotY - want) / turn) * turn;
        target.rotX = ((f.lat * Math.PI) / 180) * 0.85;
        target.dist = 2.05;
      } else { target.dist = 3.9; target.rotX = 0.24; }
    };
    live.current = { setPlaces, setFocus };

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(el);

    const world = new THREE.Vector3();
    const place = (v: THREE.Vector3) => {
      const facing = v.clone().normalize().dot(camera.position.clone().normalize()), p = v.clone().project(camera);
      return { facing, x: (p.x * 0.5 + 0.5) * el.clientWidth, y: (-p.y * 0.5 + 0.5) * el.clientHeight };
    };
    const labels = () => {
      const taken: { x: number; y: number; hw: number }[] = [];
      const fits = (x: number, y: number, hw: number) => { if (taken.some((q) => Math.abs(q.x - x) < hw + q.hw + 10 && Math.abs(q.y - y) < 18)) return false; taken.push({ x, y, hw }); return true; };
      for (const m of markers) { // the dealership's own places win over background names
        const p = place(m.g.getWorldPosition(world));
        const show = p.facing > 0.05 && fits(p.x, p.y - 26, m.label.offsetWidth / 2);
        m.label.style.opacity = show ? String(Math.min(1, (p.facing - 0.05) * 3.2)) : '0';
        m.label.style.left = `${p.x}px`; m.label.style.top = `${p.y - 26}px`;
      }
      for (const c of minis) {
        const p = place(world.copy(c.v).applyMatrix4(root.matrixWorld));
        c.el.style.display = 'block';
        const show = p.facing > 0.32 && fits(p.x, p.y - 11, c.el.offsetWidth / 2);
        c.el.style.display = show ? 'block' : 'none';
        c.el.style.left = `${p.x}px`; c.el.style.top = `${p.y - 11}px`; c.el.style.opacity = String(Math.min(0.85, (p.facing - 0.32) * 2));
      }
    };
    renderer.setAnimationLoop((now) => {
      if (spin && !dragging) target.rotY += 0.0012;
      const k = calm ? 1 : 0.08;
      cur.dist += (target.dist - cur.dist) * k; cur.rotX += (target.rotX - cur.rotX) * k; cur.rotY += (target.rotY - cur.rotY) * k;
      root.rotation.set(cur.rotX, cur.rotY, 0);
      camera.position.set(0, 0, cur.dist);
      camera.lookAt(0, 0, 0);
      if (!calm) for (const m of markers) { const s = 1 + Math.sin(now * 0.0016 + m.g.position.x) * 0.22; m.ring.scale.setScalar(s); m.ring.material.opacity = 0.75 - (s - 1) * 1.4; }
      renderer.render(scene, camera);
      labels();
    });

    let sx = 0, sy = 0, moved = 0, y0 = 0, x0 = 0;
    const down = (e: PointerEvent) => { dragging = true; moved = 0; sx = e.clientX; sy = e.clientY; y0 = target.rotY; x0 = target.rotX; el.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
      target.rotY = y0 + dx * 0.0055;
      target.rotX = Math.max(-0.9, Math.min(0.9, x0 + dy * 0.004));
    };
    const up = (e: PointerEvent) => {
      if (dragging && moved < 6) {
        const r = el.getBoundingClientRect();
        let best = 34, hit: string | null = null;
        for (const m of markers) { const p = place(m.g.getWorldPosition(world)), d = Math.hypot(p.x - (e.clientX - r.left), p.y - (e.clientY - r.top)); if (p.facing > 0.05 && d < best) { best = d; hit = m.key; } }
        if (hit) cb.current.onPick(hit);
      }
      dragging = false;
    };
    const cancel = () => { dragging = false; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); target.dist = Math.max(1.55, Math.min(5.2, target.dist + e.deltaY * 0.0022)); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      live.current = null;
      renderer.setAnimationLoop(null);
      ro.disconnect();
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel); el.removeEventListener('wheel', wheel);
      free(scene); glow.dispose(); renderer.dispose();
      el.replaceChildren();
    };
  }, []);
  useEffect(() => { live.current?.setPlaces(places); }, [places]);
  useEffect(() => { live.current?.setFocus(focus); }, [focus]);
  return <div ref={host} className="fill" style={{ cursor: 'grab', touchAction: 'none' }} aria-hidden="true" />;
}
