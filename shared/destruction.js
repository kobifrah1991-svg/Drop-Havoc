// Vehicle destruction: which props shatter, how a covered-parking roof loses its posts,
// where a concrete wall takes a crack, and which impact sounds are allowed to play.
// Pure data — the client draws it, the server moves collision. No rendering here.

export const WALL_MIN_SPEED = 8; // m/s (~29 km/h). A nudge is not a crack.
export const WALL_GAP_MS = 900; // grinding against a wall does not plaster it with decals
export const CRACK_POOL = 18; // live crack decals; the oldest is reused
export const FALLEN_ROOF_H = 0.3; // fallen canopy slab: cars drive over anything under 0.45 m

const RECIPE = {
  tree: 'tree', bench: 'bench', light: 'light', lamp: 'lamp', post: 'post',
  crate: 'crate', play: 'play', fountain: 'stone', fence: 'fence', bush: 'bush',
  barrier: 'barrier', stone: 'stone', prop: 'play',
};
const SOUND_OF = {
  tree: 'wood', bench: 'wood', crate: 'wood', fence: 'wood', bush: 'wood',
  light: 'metal', lamp: 'metal', post: 'metal', play: 'metal',
  fountain: 'stone', stone: 'stone', barrier: 'concrete',
  canopy: 'canopy', concrete: 'concrete',
};

// One body name per kind, so a wood fence never plays the metal clang (and tests can see that).
export const SOUND = {
  wood: { gap: 90, gain: 0.9, body: 'crack' },
  metal: { gap: 85, gain: 0.85, body: 'clang' },
  stone: { gap: 110, gain: 0.85, body: 'thud' },
  concrete: { gap: 170, gain: 0.95, body: 'crack-thud' },
  canopy: { gap: 480, gain: 1, body: 'collapse' },
  flesh: { gap: 65, gain: 0.8, body: 'impact' },
  kill: { gap: 180, gain: 1, body: 'confirm' },
};

export function propKind(b) {
  if (!b) return 'solid';
  if (b.pane) return 'pane';
  if (b.vehicle) return 'vehicle';
  if (b.canopySlab) return 'slab';
  if (b.tree !== undefined) return 'tree';
  if (b.bench !== undefined) return 'bench';
  if (b.light !== undefined) return 'light';
  if (b.lamp !== undefined) return 'lamp';
  if (b.carport !== undefined) return 'post';
  if (b.crate) return 'crate';
  if (b.play !== undefined) return 'play';
  if (b.fountain !== undefined) return 'fountain';
  if (b.fence !== undefined) return 'fence';
  if (b.bush !== undefined) return 'bush';
  if (b.barrier !== undefined) return 'barrier';
  if (b.deco) return 'stone';
  if (b.breakable) return 'prop';
  if (isStructuralWall(b)) return 'wall';
  return 'solid';
}

export function smashRecipe(b) {
  return RECIPE[propKind(b)] || null;
}

export function smashSound(recipe) {
  return SOUND_OF[recipe] || null;
}

const MUST_BREAK = new Set(Object.keys(RECIPE));
export function auditProps(boxes) {
  const by = {};
  const stuck = [];
  for (const b of boxes) {
    const k = propKind(b);
    by[k] = (by[k] || 0) + 1;
    if (MUST_BREAK.has(k) && !b.breakable) stuck.push(k);
  }
  return { by, stuck };
}

// A building face. Houses stay standing; they only scar. Kerbs, rails, panes and props are not walls.
export function isStructuralWall(o) {
  if (!o || o.breakable || o.pane || o.chest || o.vehicle || o.kerb || o.canopySlab || o.gunCounter) return false;
  const h = o.max[1] - Math.max(0, o.min[1]);
  if (o.max[1] < 1.8 || h < 1.4) return false;
  const w = o.max[0] - o.min[0], d = o.max[2] - o.min[2];
  if (w < 0.08 && d < 0.08) return false;
  return true;
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function round2(n) { return Math.round(n * 100) / 100; }

// Nose of the car against the nearest face of the wall. Null when the hit is too slow or the box is not a wall.
export function wallContact(car, wall, speed) {
  if (!isStructuralWall(wall) || !(Math.abs(speed) >= WALL_MIN_SPEED)) return null;
  const sgn = Math.sign(speed) || 1;
  const fx = -Math.sin(car.yaw) * sgn;
  const fz = -Math.cos(car.yaw) * sgn;
  const reach = car.dm?.hz || car.hz || 2;
  const x = car.p[0] + fx * reach;
  const z = car.p[2] + fz * reach;
  const y = Math.min(wall.max[1] - 0.25, Math.max(wall.min[1] + 0.4, 0.85));
  const faces = [
    { n: [1, 0, 0], d: Math.abs(x - wall.min[0]), p: [wall.min[0], y, clamp(z, wall.min[2], wall.max[2])] },
    { n: [-1, 0, 0], d: Math.abs(x - wall.max[0]), p: [wall.max[0], y, clamp(z, wall.min[2], wall.max[2])] },
    { n: [0, 0, 1], d: Math.abs(z - wall.min[2]), p: [clamp(x, wall.min[0], wall.max[0]), y, wall.min[2]] },
    { n: [0, 0, -1], d: Math.abs(z - wall.max[2]), p: [clamp(x, wall.min[0], wall.max[0]), y, wall.max[2]] },
  ];
  faces.sort((a, b) => a.d - b.d);
  const f = faces[0];
  return {
    at: [round2(f.p[0] + f.n[0] * 0.04), round2(f.p[1]), round2(f.p[2] + f.n[2] * 0.04)],
    n: f.n,
    speed: Math.abs(speed),
  };
}

// Fixed-size crack list. A free slot is used first; otherwise the oldest mark is painted over.
export function createCrackSlots(cap = CRACK_POOL) {
  return Array.from({ length: cap }, () => ({ on: false, born: 0, life: 0, at: [0, 0, 0], n: [0, 0, 1], s: 1 }));
}
export function placeCrack(slots, crack) {
  let i = -1;
  for (let k = 0; k < slots.length; k++) if (!slots[k].on) { i = k; break; }
  if (i < 0) {
    i = 0;
    for (let k = 1; k < slots.length; k++) if (slots[k].born <= slots[i].born) i = k;
  }
  const s = slots[i];
  s.on = true;
  s.born = crack.born ?? 0;
  s.life = 1;
  s.at = crack.at;
  s.n = crack.n;
  s.s = crack.s ?? 1;
  return i;
}

// down[i] = that post is broken. One post left: the roof sags toward the break.
// None left: the canopy tears off and lies flat. The slab is low enough to drive over.
export function carportTarget(spec, down, dir = [1, 0]) {
  const posts = spec?.posts || [];
  const n = Math.max(posts.length, down?.length || 0);
  const flags = [];
  for (let i = 0; i < n; i++) flags.push(!!down?.[i]);
  const [a, b] = spec.roof;
  const roofY = (a[1] + b[1]) / 2;
  const cz = (a[2] + b[2]) / 2;
  const stand = () => ({ rx: 0, rz: 0, y: 1.35 });
  const tip = () => {
    const l = Math.hypot(dir[0], dir[1]) || 1;
    return { rx: (dir[1] / l) * 1.35, rz: (-dir[0] / l) * 1.35, y: 0.22 };
  };
  const broken = flags.reduce((s, d) => s + (d ? 1 : 0), 0);
  if (!broken) {
    return { phase: 'stand', posts: flags.map(stand), roof: { x: 0, y: roofY, z: 0, rx: 0, ry: 0, rz: 0 }, slab: null };
  }
  if (broken < n) {
    const bi = flags.findIndex(Boolean);
    const live = flags.findIndex((d) => !d);
    const bz = (posts[bi]?.[1] ?? 0) - cz;
    const lz = (posts[live]?.[1] ?? 0) - cz;
    const span = Math.max(0.5, Math.abs(bz - lz));
    const ang = Math.atan2(roofY - 0.4, span) * (bz >= lz ? 1 : -1);
    return {
      phase: 'tilt',
      posts: flags.map((d) => (d ? tip() : stand())),
      roof: { x: 0, y: roofY - 0.55, z: (bz - lz) * 0.15, rx: ang, ry: 0, rz: 0 },
      slab: null,
    };
  }
  const l = Math.hypot(dir[0], dir[1]) || 1;
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), z0 = Math.min(a[2], b[2]), z1 = Math.max(a[2], b[2]);
  return {
    phase: 'fall',
    posts: flags.map(tip),
    roof: { x: (dir[0] / l) * 0.35, y: 0.2, z: (dir[1] / l) * 0.25, rx: 0.16, ry: 0.15, rz: (-dir[0] / l) * 0.65 },
    slab: { min: [x0, 0, z0], max: [x1, FALLEN_ROOF_H, z1] },
  };
}

// Adds the fallen-roof box once, and removes it when the posts are back. Safe to call twice.
export function ensureCanopySlab(boxes, spec, index, down) {
  const pose = carportTarget(spec, down);
  const prev = boxes.findIndex((b) => b.canopySlab === index);
  if (!pose.slab) {
    if (prev >= 0) boxes.splice(prev, 1);
    return null;
  }
  if (prev >= 0) return boxes[prev];
  const slab = { min: pose.slab.min.slice(), max: pose.slab.max.slice(), canopySlab: index, color: 0x514d46 };
  boxes.push(slab);
  return slab;
}

// vol <= 0 is mute. A second hit of the same kind inside its gap is dropped so impacts don't stack into a clip.
export function takeSound(gate, kind, now, vol = 1) {
  const spec = SOUND[kind];
  if (!spec || !(vol > 0) || !(now >= 0)) return null;
  const last = gate[kind] || 0;
  if (now - last < spec.gap) return null;
  gate[kind] = now;
  return { kind, vol: Math.min(1, vol) * spec.gain, body: spec.body, at: now };
}
