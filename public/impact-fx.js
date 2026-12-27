// Crack and scuff marks where a car meets a concrete wall. One canvas texture, a fixed pool of
// planes (CRACK_POOL). Hitting the cap repaints the oldest mark — no new geometries per crash.
import * as THREE from 'three';
import { createCrackSlots, placeCrack } from './shared/destruction.js';

function crackTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 256, 256);
  const rad = g.createRadialGradient(128, 128, 8, 128, 128, 118);
  rad.addColorStop(0, 'rgba(22,22,22,0.78)');
  rad.addColorStop(0.42, 'rgba(58,56,52,0.4)');
  rad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rad;
  g.beginPath(); g.arc(128, 128, 118, 0, Math.PI * 2); g.fill();
  g.strokeStyle = 'rgba(12,12,12,0.92)';
  g.lineWidth = 3;
  g.lineCap = 'round';
  const branch = (x, y, a, depth) => {
    if (depth <= 0) return;
    const len = 18 + ((Math.abs(x * 13 + y * 7) + depth * 19) % 26);
    const nx = x + Math.cos(a) * len, ny = y + Math.sin(a) * len;
    g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
    branch(nx, ny, a - 0.55, depth - 1);
    if (depth > 1) branch(nx, ny, a + 0.75, depth - 1);
  };
  for (let i = 0; i < 5; i++) branch(128, 128, (i / 5) * Math.PI * 2, 3);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createImpactFx(scene) {
  const tex = crackTexture();
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false, opacity: 0.92,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const geo = new THREE.PlaneGeometry(1.7, 1.7);
  const slots = createCrackSlots();
  const up = new THREE.Vector3(0, 0, 1), nrm = new THREE.Vector3(), q = new THREE.Quaternion();
  const meshes = slots.map(() => {
    const m = new THREE.Mesh(geo, mat);
    m.visible = false;
    m.frustumCulled = false;
    m.renderOrder = 2;
    scene.add(m);
    return m;
  });

  function crack(at, n, intensity = 1) {
    const born = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const i = placeCrack(slots, { at, n, s: 0.85 + Math.min(1.15, intensity), born });
    const mesh = meshes[i];
    nrm.set(n[0] || 0, n[1] || 0, n[2] || 0);
    if (nrm.lengthSq() < 1e-6) nrm.set(0, 0, 1);
    nrm.normalize();
    q.setFromUnitVectors(up, nrm);
    mesh.quaternion.copy(q);
    mesh.rotateZ((i % 7) * 0.45);
    mesh.position.set(at[0], at[1], at[2]);
    const sc = slots[i].s;
    mesh.scale.set(sc, sc, 1);
    mesh.visible = true;
  }
  function update() { /* marks stay until the pool reuses them */ }
  return { crack, update, slots };
}
