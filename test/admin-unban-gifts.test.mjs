// Lifting bans (web panel, in-game panel, /unban) and staff gifts: health, shield, weapons.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdmin } from '../admin.js';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(root, '.test-admin-'));
  fs.writeFileSync(path.join(dir, 'admins.json'), JSON.stringify({ 'mod@example.test': 'Moderator', 'kid@example.test': 'Admin' }));
  t.after(async () => {
    await new Promise((r) => setTimeout(r, 200));
    if (!path.resolve(dir).startsWith(path.join(root, '.test-admin-'))) throw Error('Unexpected cleanup path');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const gifts = [];
  const game = { admin: {
    find: (n) => [...sessions].map((s) => s.conn.player()).find((p) => p.name.toLowerCase() === String(n).toLowerCase()),
    heal: (p, n) => p.alive && (gifts.push(['hp', p.name, n]), true),
    giveArmor: (p, n) => p.alive && (gifts.push(['armor', p.name, n]), true),
    giveWeapon: (p, w) => p.alive && (gifts.push(['weapon', p.name, w]), true),
  } };
  const room = { code: 'R1', game };
  const mk = (sid, email, name, alive = true) => { const out = []; const p = { name, alive, kills: 0, deaths: 0 };
    return { sid, out, user: email ? { email } : null, ip: '9.9.9.' + sid.length, guestToken: 'g-' + sid, send: (m) => out.push(m), ws: { close() {} }, conn: { player: () => p }, room }; };
  const owner = mk('own', 'kobifrah1991@gmail.com', 'Dad'), kid = mk('kid', 'kid@example.test', 'Kid'), mod = mk('mod', 'mod@example.test', 'Mod');
  const cousin = mk('cous', 'cousin@example.test', 'Cousin'), dead = mk('dead', null, 'Ghost', false);
  const sessions = new Set([owner, kid, mod, cousin, dead]);
  const admin = createAdmin({ dataDir: dir, rooms: new Map([['R1', room]]), sessions });
  for (const s of sessions) admin.onAuth(s);
  const last = (s, type = 'panel') => s.out.filter((m) => m.t === type).at(-1);
  return { dir, admin, owner, kid, mod, cousin, dead, sessions, gifts, last, mk };
}

test('a ban made by mistake is lifted from the in-game panel (by id) or with /unban <name>, and stays lifted after a restart', async (t) => {
  const { dir, admin, owner, kid, mod, cousin, sessions, last, mk } = setup(t);
  admin.handle(kid, 'ban', ['Cousin', '1440', 'oops']);
  assert.ok(admin.activeBan(cousin), 'banned for a day');
  admin.handle(mod, 'bans', []); assert.equal(last(mod, 'chat').key, 'admin.denied', 'moderators do not see or lift bans');
  admin.handle(kid, 'bans', []);
  const list = last(kid, 'bans').list; assert.equal(list.length, 1); assert.equal(list[0].name, 'Cousin');
  assert.ok(!list[0].ip || list[0].ip.endsWith('*'), 'IP never sent whole');
  admin.handle(kid, 'unban', [list[0].id]);
  assert.equal(admin.activeBan(cousin), null, 'lifted by id');
  assert.deepEqual(last(kid, 'bans').list, [], 'list refreshed');
  assert.equal(createAdmin({ dataDir: dir, rooms: new Map(), sessions }).activeBan(cousin), null, 'still lifted after restart');

  admin.handle(owner, 'ban', ['Cousin', '60', 'again']);
  admin.handle(owner, 'unban', ['cousin']);
  assert.equal(admin.activeBan(mk('cous', 'cousin@example.test', 'Cousin')), null, 'lifted by name, case-insensitive');
  admin.handle(owner, 'unban', ['nobody']); assert.equal(last(owner, 'chat').key, 'admin.noTarget');
});

test('admins and owners give health, shield, one weapon or every weapon from the web panel; moderators cannot', async (t) => {
  const { admin, owner, kid, mod, cousin, dead, gifts, last } = setup(t);
  await admin.panel(owner, { a: 'list' });
  assert.ok(last(owner).weapons.includes('rpg') && !last(owner).weapons.includes('unarmed'));
  await admin.panel(owner, { a: 'gift', sid: 'cous', kind: 'hp' }); assert.equal(last(owner).ok, true);
  await admin.panel(owner, { a: 'gift', sid: 'cous', kind: 'armor', n: 9999 }); assert.equal(last(owner).ok, true);
  await admin.panel(kid, { a: 'gift', sid: 'own', kind: 'weapon', w: 'sniper' }); assert.equal(last(kid).ok, true, 'gifts may go to higher ranks');
  await admin.panel(kid, { a: 'gift', sid: 'cous', kind: 'all' }); assert.equal(last(kid).ok, true);
  assert.deepEqual(gifts.slice(0, 3), [['hp', 'Cousin', 200], ['armor', 'Cousin', 200], ['weapon', 'Dad', 'sniper']]);
  assert.equal(gifts.filter((g) => g[0] === 'weapon' && g[1] === 'Cousin').length, 11, 'every weapon except fists');
  await admin.panel(kid, { a: 'gift', sid: 'cous', kind: 'weapon', w: 'unarmed' }); assert.equal(last(kid).key, 'panel.giftFail');
  await admin.panel(kid, { a: 'gift', sid: 'dead', kind: 'hp' }); assert.equal(last(kid).key, 'panel.giftFail', 'not while dead or in the lobby');
  await admin.panel(mod, { a: 'gift', sid: 'cous', kind: 'hp' }); assert.equal(last(mod).key, 'admin.denied');
  void dead; void cousin;
});

test('in-game gift commands: /givearmor and /giveall', (t) => {
  const { admin, kid, mod, gifts, last } = setup(t);
  admin.handle(kid, 'givearmor', ['Cousin']); assert.equal(last(kid, 'chat').key, 'admin.ok');
  admin.handle(kid, 'givearmor', ['Cousin', '999']); assert.equal(last(kid, 'chat').key, 'admin.badArgs');
  admin.handle(kid, 'giveall', ['Cousin']); assert.equal(last(kid, 'chat').key, 'admin.ok');
  admin.handle(mod, 'giveall', ['Cousin']); assert.equal(last(mod, 'chat').key, 'admin.denied');
  assert.deepEqual(gifts[0], ['armor', 'Cousin', 200]);
});

test('the real game takes a shield gift up to the normal maximum and tells the player', async () => {
  const { createGame } = await import('../shared/game.js');
  const { PLAYER } = await import('../shared/physics.js');
  const messages = [], game = createGame({ bots: 0 }), conn = game.connect({ readyState: 1, send: (d) => messages.push(JSON.parse(d)), close() {} });
  try {
    conn.message(JSON.stringify({ t: 'join', name: 'Gift test' })); const p = conn.player(); game.start();
    assert.equal(game.admin.giveArmor(p, 500), true);
    assert.equal(p.armor, PLAYER.maxArmor);
    assert.ok(messages.some((m) => m.t === 'buffs' && m.armor === PLAYER.maxArmor));
    assert.ok(messages.some((m) => m.t === 'chat' && m.key === 'admin.gifted'));
    p.alive = false; assert.equal(game.admin.giveArmor(p, 50), false, 'not while dead');
  } finally { conn.close(); game.stop(); }
});
