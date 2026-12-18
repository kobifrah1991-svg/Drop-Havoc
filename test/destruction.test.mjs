// Vehicle destruction: props shatter and drop collision, walls scar instead of falling,
// a carport roof follows its posts, and impact sounds stay distinct and quiet when muted or spammed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CITY } from '../shared/city.js';
import { collides } from '../shared/physics.js';
import { createVehicles } from '../shared/vehicles.js';
import {
  auditProps, propKind, smashRecipe, smashSound, SOUND, wallContact, WALL_MIN_SPEED, isStructuralWall,
  carportTarget, ensureCanopySlab, FALLEN_ROOF_H, takeSound, createCrackSlots, placeCrack, CRACK_POOL,
} from '../shared/destruction.js';

const spec = { posts: [[0, 3], [0, -3]], roof: [[-4, 2.7, -4], [0.5, 2.85, 4]] };

function drive(map, from, yaw, frames = 90) {
  const msgs = [];
  const driver = { id: 'p1', alive: true, p: from.slice(), v: [0, 0, 0], yaw, stance: 0 };
  const v = createVehicles(map, { send() {}, broadcast(m) { msgs.push(m); }, playerById: (id) => (id === 'p1' ? driver : null) });
  const car = v._cars[0];
  for (const o of v._cars.slice(1)) { o.p = [9999, 0, 9999]; o.box = { min: [9999, 0, 9999], max: [9999, 0, 9999] }; }
  car.p = from.slice(); car.yaw = yaw; driver.p = from.slice();
  assert.equal(v.interact(driver), true);
  for (let i = 0; i < frames; i++) { v.input(driver, 1, 0); v.tick(1 / 30); }
  return { v, car, msgs, map };
}

test('every street prop the city places is breakable, and houses are walls', () => {
  const audit = auditProps(CITY.boxes);
  assert.deepEqual(audit.stuck, []);
  for (const k of ['tree', 'bench', 'light', 'lamp', 'post', 'crate', 'play', 'fountain', 'fence', 'bush', 'barrier']) {
    assert.ok(audit.by[k] > 0, k);
    assert.ok(CITY.boxes.filter((b) => propKind(b) === k).every((b) => b.breakable));
  }
  assert.ok(audit.by.wall > 100);
  assert.equal(CITY.boxes.filter((b) => propKind(b) === 'wall' && b.breakable).length, 0);
  const roads = [-38, 38];
  for (const b of CITY.boxes) if (b.fence !== undefined || b.bush !== undefined || b.barrier !== undefined) {
    const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2;
    for (const c of roads) assert.ok(Math.abs(x - c) > 8 && Math.abs(z - c) > 8, `${propKind(b)} on a road at ${x},${z}`);
  }
});

test('recipes map onto distinct materials', () => {
  const box = (extra) => ({ min: [0, 0, 0], max: [1, 2, 1], breakable: true, ...extra });
  assert.equal(smashSound(smashRecipe(box({ tree: 0 }))), 'wood');
  assert.equal(smashSound(smashRecipe(box({ fence: 0 }))), 'wood');
  assert.equal(smashSound(smashRecipe(box({ crate: true }))), 'wood');
  assert.equal(smashSound(smashRecipe(box({ bench: 0 }))), 'wood');
  assert.equal(smashSound(smashRecipe(box({ lamp: 0 }))), 'metal');
  assert.equal(smashSound(smashRecipe(box({ light: 0 }))), 'metal');
  assert.equal(smashSound(smashRecipe(box({ carport: 0, post: 0 }))), 'metal');
  assert.equal(smashSound(smashRecipe(box({ barrier: 0 }))), 'concrete');
  assert.equal(smashSound(smashRecipe(box({ fountain: 0, color: 0xbbb4a3 }))), 'stone');
  assert.equal(smashSound('canopy'), 'canopy');
  const bodies = new Set(Object.values(SOUND).map((s) => s.body));
  assert.equal(bodies.size, Object.keys(SOUND).length);
});

test('a rammed crate drops its collision so the car is not stuck on it', () => {
  const crate = { min: [-0.7, 0, 3], max: [0.7, 0.9, 4], breakable: true, crate: true, color: 0xffb300 };
  const boxes = Object.assign([crate], { ramps: [] });
  const { car } = drive({ boxes, ramps: [], bounds: 40 }, [0, 0, 14], 0, 80);
  assert.ok(crate.hitUntil > Date.now(), 'crate was smashed');
  assert.equal(collides(0, 0.1, 3.5, boxes, 1.8, 0.4), null);
  assert.ok(Math.abs(car.speed) > 2, 'car kept moving after the crate');
});

test('a fast hit on a building wall cracks it; a slow hit and a breakable prop do not', () => {
  const wall = { min: [-6, 0, 5], max: [6, 4, 5.5], color: 0xc2a37c };
  assert.equal(isStructuralWall(wall), true);
  assert.equal(wallContact({ p: [0, 0, 10], yaw: 0, dm: { hz: 2.5 } }, wall, 3), null);
  const hit = wallContact({ p: [0, 0, 10], yaw: 0, dm: { hz: 2.5 } }, wall, 12);
  assert.ok(hit && hit.speed >= WALL_MIN_SPEED);
  assert.ok(hit.at[2] <= wall.min[2] + 0.05 || hit.at[2] >= wall.max[2] - 0.05);
  assert.equal(wallContact({ p: [0, 0, 10], yaw: 0, dm: { hz: 2.5 } }, { ...wall, breakable: true }, 20), null);
  const boxes = Object.assign([wall], { ramps: [] });
  const { msgs, car } = drive({ boxes, ramps: [], bounds: 40 }, [0, 0, 18], 0, 100);
  const cracks = msgs.filter((m) => m.t === 'wallHit');
  assert.ok(cracks.length >= 1 && cracks.length < 8, `cracks ${cracks.length}`);
  assert.ok(Math.abs(car.speed) < 14);
  assert.equal(wall.breakable, undefined);
});

test('one broken carport post tilts the roof; both posts drop a drive-over slab', () => {
  const up = carportTarget(spec, [false, false]);
  assert.equal(up.phase, 'stand');
  assert.equal(up.slab, null);
  const tilt = carportTarget(spec, [true, false], [1, 0]);
  assert.equal(tilt.phase, 'tilt');
  assert.equal(tilt.slab, null);
  assert.notEqual(tilt.roof.rx, 0);
  assert.ok(tilt.posts[0].y < 0.5 && tilt.posts[1].y > 1);
  const fall = carportTarget(spec, [true, true], [1, 0]);
  assert.equal(fall.phase, 'fall');
  assert.ok(fall.slab.max[1] <= 0.45 && fall.slab.max[1] === FALLEN_ROOF_H);
  const boxes = [];
  assert.equal(ensureCanopySlab(boxes, spec, 0, [true, false]), null);
  const slab = ensureCanopySlab(boxes, spec, 0, [true, true]);
  assert.equal(boxes.length, 1);
  assert.equal(ensureCanopySlab(boxes, spec, 0, [true, true]), slab);
  assert.equal(boxes.length, 1);
  ensureCanopySlab(boxes, spec, 0, [false, false]);
  assert.equal(boxes.length, 0);

  const posts = [
    { min: [-0.2, 0, 2.7], max: [0.2, 2.7, 3.3], breakable: true, carport: 0, post: 0 },
    { min: [-0.2, 0, -3.3], max: [0.2, 2.7, -2.7], breakable: true, carport: 0, post: 1 },
  ];
  const mapBoxes = Object.assign(posts.slice(), { ramps: [], street: { carports: [spec] } });
  const sim = drive({ boxes: mapBoxes, ramps: [], bounds: 40 }, [-14, 0, 3], -Math.PI / 2, 100);
  assert.ok(posts[0].hitUntil > Date.now());
  assert.ok(!(posts[1].hitUntil > Date.now()));
  assert.ok(sim.msgs.some((m) => m.t === 'canopy' && m.phase === 'tilt'));
  assert.equal(mapBoxes.some((b) => b.canopySlab === 0), false);
  sim.car.p = [-14, 0, -3]; sim.car.speed = 0; sim.car.yaw = -Math.PI / 2;
  for (let i = 0; i < 100; i++) { sim.v.input({ id: 'p1', alive: true, p: sim.car.p, v: [0, 0, 0], yaw: sim.car.yaw, stance: 0 }, 1, 0); sim.v.tick(1 / 30); }
  assert.ok(posts[1].hitUntil > Date.now());
  assert.ok(sim.msgs.some((m) => m.t === 'canopy' && m.phase === 'fall'));
  const fallen = mapBoxes.find((b) => b.canopySlab === 0);
  assert.ok(fallen && fallen.max[1] <= 0.45);
  // Above the fallen slab the broken posts are gone, so a body is not stuck on them.
  assert.equal(collides(0, 0.45, 3, mapBoxes, 1.6, 0.3), null);
});

test('sounds respect mute and do not stack on a rapid burst', () => {
  const gate = {};
  assert.equal(takeSound(gate, 'wood', 1000, 0), null);
  assert.equal(takeSound(gate, 'metal', 1000, -1), null);
  const a = takeSound(gate, 'concrete', 1000, 0.8);
  assert.equal(a.body, 'crack-thud');
  assert.equal(takeSound(gate, 'concrete', 1100, 1), null);
  assert.ok(takeSound(gate, 'concrete', 1000 + SOUND.concrete.gap, 1));
  assert.ok(takeSound(gate, 'kill', 1000, 1));
  assert.equal(takeSound(gate, 'kill', 1000 + SOUND.kill.gap - 1, 1), null);
  assert.equal(takeSound(gate, 'nope', 1000, 1), null);
});

test('crack marks stay inside a fixed pool', () => {
  const slots = createCrackSlots();
  assert.equal(slots.length, CRACK_POOL);
  for (let i = 0; i < CRACK_POOL; i++) placeCrack(slots, { at: [i, 1, 0], n: [0, 0, 1], born: i + 1, s: 1 });
  const replaced = placeCrack(slots, { at: [9, 2, 0], n: [1, 0, 0], born: 100, s: 1.2 });
  assert.equal(replaced, 0);
  assert.equal(slots[0].born, 100);
  assert.equal(slots[0].at[0], 9);
  assert.equal(slots.filter((s) => s.on).length, CRACK_POOL);
});
