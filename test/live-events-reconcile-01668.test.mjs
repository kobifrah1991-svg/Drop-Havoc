// Reconciliation of the LOCKED A live events (from fix/codex-sync-2026-10-31) with main.
// Checks that main's features stay as they were and that the live events stay behind their flags.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { GAME_PROTOCOL } from '../shared/protocol.js';
import { setLang, t, STRING_KEYS } from '../shared/i18n.js';
import { publicSnapshot, resolveLive, rareBoostFor, WAVE_ANCHOR_UTC } from '../shared/live-events.js';
import { createChests } from '../shared/chests.js';
import { createEconomy } from '../economy.js';
import { SHOP } from '../shared/shop.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T0 = Date.parse(WAVE_ANCHOR_UTC);
const on = { DH_LIVE_EVENTS: '1', DH_EVENT_BANNER: '1' };

test('in-match event texts from main are not overwritten by the live-event texts', () => {
  setLang('en');
  assert.equal(t('event.supply.title'), 'Supply drop');
  assert.equal(t('liveEvent.supply.title'), 'Supply Frenzy');
  assert.equal(t('liveEvent.neon.title'), 'Neon Strike');
  for (const k of ['liveEvent.timer', 'liveEvent.featured', 'liveEvent.runner.until']) assert.ok(STRING_KEYS.includes(k), k);
  setLang('he');
  assert.equal(t('event.supply.title'), 'הצנחת אספקה');
  setLang('en');
});

test('flags default off: no live event, no rare boost, main loot unchanged', () => {
  const snap = publicSnapshot(T0 + 1000, {});
  assert.equal(snap.enabled, false);
  assert.equal(snap.live, null);
  assert.equal(rareBoostFor(resolveLive(T0 + 8 * 86400000, {}).live), null);
  // Without a boost, a normal spot stays normal (main's ground loot)
  const opened = [];
  const chests = createChests({ boxes: [], chests: [{ p: [0, 0, 0], rare: false }] }, { broadcast() {}, send() {}, grantEquipment: () => true, onOpen: (p, c) => opened.push(c), rareBoost: () => rareBoostFor(resolveLive(T0, {}).live), random: () => 0 });
  const [item] = chests.dropState();
  assert.equal(chests.pickup({ id: 'a', p: [0, 0, 0], alive: true, stance: 0 }, item.id), true);
  assert.deepEqual(opened[0], { id: item.id, rare: false, eventRare: false });
  assert.equal(typeof chests.refill, 'function'); // main's free-roam refill is kept
});

test('economy keeps main (Stage A caps, league, deletion) and adds the event grants without credits', async () => {
  const dir = fs.mkdtempSync(path.join(root, '.test-data-'));
  try {
    const eco = createEconomy({ dataDir: dir, remotes: [] });
    await eco.ready;
    for (const fn of ['leagueTable', 'seasonOf', 'deleteAccount', 'grantNeonWrap', 'grantSupplyRunner', 'hasNeonWrap']) assert.equal(typeof eco[fn], 'function', fn);
    const id = 'guest:' + randomUUID();
    const acc = eco.get(id);
    const before = acc.credits;
    const wrap = eco.grantNeonWrap(id, T0);
    assert.equal(wrap.creditsDelta, 0);
    assert.equal(eco.hasNeonWrap(id), true);
    const runner = eco.grantSupplyRunner(id, T0 + 3600000, T0);
    assert.equal(runner.nameplate, false);
    assert.equal(eco.get(id).credits, before);
    const prof = eco.profile(eco.get(id), T0);
    assert.ok(prof.caps && prof.board, 'Stage A caps and mission board stay in the profile');
    assert.equal(prof.events.wrapNeon, true);
    assert.equal(prof.events.supplyRunnerUntil, T0 + 3600000);
    assert.equal(SHOP.find((i) => i.id === 'camo.neon').price, 1200);
    eco.flush();
    await new Promise((r) => setTimeout(r, 400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('real server: /events answers with flags off, and health and status still work', { timeout: 20000 }, async () => {
  const data = fs.mkdtempSync(path.join(root, '.test-data-')), port = 4191;
  const proc = spawn(process.execPath, ['server.js'], { cwd: root, windowsHide: true, env: { ...process.env, PORT: String(port), BOTS: '0', DATA_DIR: data, GOOGLE_CLIENT_ID: '', ADMIN_CODE: '', UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', DH_LIVE_EVENTS: '', DH_EVENT_BANNER: '', DH_EVENT_FORCE: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  proc.stderr.on('data', (d) => { errors += d; });
  try {
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('Server did not start: ' + errors)), 8000); proc.stdout.on('data', (d) => { if (String(d).includes('running on')) { clearTimeout(timer); resolve(); } }); });
    const ev = await (await fetch(`http://127.0.0.1:${port}/events`)).json();
    assert.equal(ev.enabled, false);
    assert.equal(ev.live, null);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/status`)).status, 200);
    const ws = new WebSocket(`ws://127.0.0.1:${port}`); const got = [];
    ws.on('message', (m) => got.push(JSON.parse(m)));
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    ws.send(JSON.stringify({ t: 'auth', protocol: GAME_PROTOCOL, guestToken: randomUUID() }));
    for (let i = 0; i < 80 && !got.some((m) => m.t === 'authed'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(got.some((m) => m.t === 'authed'));
    ws.terminate();
    assert.doesNotMatch(errors, /Live events catalog/);
  } finally {
    if (proc.exitCode === null && !proc.killed) { const ended = new Promise((r) => proc.once('exit', r)); proc.kill(); await ended; }
    fs.rmSync(data, { recursive: true, force: true });
  }
});
