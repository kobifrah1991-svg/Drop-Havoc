// Economy service: accounts, XP, credits, inventory and purchases (Stage A).
// The server is the only place balances change; clients only send requests.
// Earn caps cover match rewards, dailies, streak and level-up grants. Staff grants and chest
// credits are outside that list. A price increase charges the next purchase only; owned items stay owned.
// Storage layers (all free tier):
//  1. Firebase Cloud Firestore (primary durable copy): one document per player under FIRESTORE_PREFIX in
//     FIRESTORE_PROJECT, plain HTTPS REST. Survives Render Free sleep/redeploy (whose disk is wiped).
//  2. Render server: in memory + a JSON file written atomically (temp file + rename).
//  3. Optional Upstash Redis REST copy (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).
// On start the remote copies are loaded and merged (the newest `updated` per player wins).
import fs from 'node:fs';
import path from 'node:path';
import { resolveAuthHeaders } from './firestore-auth.js';
import { SHOP, SLOTS, ECONOMY, itemById, isListed, rotationAt, utcDayIndex, utcWeekIndex } from './shared/shop.js';
import { PAYWALL_ENABLED } from './shared/entitlements.js';

const MAX_GRANT = 10000;

// Optional remote copy in Upstash Redis (REST API). Returns null when not configured.
// National league scoring per online match (see leaguePoints)
export const LEAGUE = { kill: 3, head: 1, win: 15, played: 3, death: 1, matchCap: 120, dailyCap: 400 }; // kills = real players only; win needs 3+ real players

function redisStore(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL, token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const KEY = env.ACCOUNTS_KEY || 'drop-havoc:accounts';
  const call = async (body) => {
    const r = await fetch(url.replace(/\/$/, ''), { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('Upstash ' + r.status);
    return (await r.json()).result;
  };
  return {
    load: async () => { const v = await call(['GET', KEY]); return v ? JSON.parse(v) : null; },
    save: (data) => call(['SET', KEY, JSON.stringify(data)]),
  };
}

// Firestore REST store: dropHavoc/<server path>/players/{accountId} with the account JSON in `data`.
// Writes are authenticated when FIREBASE_SERVICE_ACCOUNT is set (firebase-admin access token).
// Without that env var the calls stay unauthenticated, which is the previous behavior.
export function firestoreStore(env = process.env, fetchFn = fetch, authHeaders = null) {
  const project = env.FIRESTORE_PROJECT, prefix = env.FIRESTORE_PREFIX;
  if (!project || !prefix) return null;
  const headerFor = authHeaders || resolveAuthHeaders;
  const base = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/${prefix.replace(/^\/|\/$/g, '')}`;
  const sent = new Map(); // id -> JSON last written, so only changed players are written
  const docUrl = (id) => `${base}/players/${encodeURIComponent(id)}`;
  async function call(url, opt = {}) {
    let auth = {};
    try { auth = await headerFor(env); } catch (err) { console.error('Firestore auth failed:', err.message); }
    return fetchFn(url, { ...opt, headers: { ...(opt.headers || {}), ...auth } });
  }
  async function load() {
    const out = {};
    let token = '';
    do {
      const r = await call(`${base}/players?pageSize=300${token ? '&pageToken=' + encodeURIComponent(token) : ''}`);
      if (!r.ok) throw new Error('Firestore ' + r.status);
      const j = await r.json();
      for (const d of j.documents || []) {
        let id = '';
        try { id = decodeURIComponent(String(d.name || '').split('/players/')[1] || ''); } catch { continue; }
        const raw = d.fields?.data?.stringValue;
        if (id && raw) { try { out[id] = JSON.parse(raw); sent.set(id, raw); } catch { /* skip bad doc */ } }
      }
      token = j.nextPageToken || '';
    } while (token);
    return out;
  }
  async function save(data) {
    for (const [id, acc] of Object.entries(data)) {
      const raw = JSON.stringify(acc);
      if (sent.get(id) === raw) continue;
      const fields = { data: { stringValue: raw }, level: { integerValue: String(acc.level | 0) }, credits: { integerValue: String(acc.credits | 0) },
        name: { stringValue: String(acc.name || '') }, updated: { integerValue: String(acc.updated || Date.now()) } };
      const r = await call(docUrl(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
      if (!r.ok) throw new Error('Firestore ' + r.status);
      sent.set(id, raw);
    }
  }
  // Daily snapshot of every account (backup layer inside Firebase)
  async function snapshot(data) {
    const day = new Date().toISOString().slice(0, 10);
    const r = await call(`${base}/backups/${day}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { data: { stringValue: JSON.stringify(data) }, at: { integerValue: String(Date.now()) } } }) });
    if (!r.ok) throw new Error('Firestore ' + r.status);
  }
  // Delete one player document and strip that id out of daily backup snapshots.
  async function forget(id) {
    sent.delete(id);
    const del = await call(docUrl(id), { method: 'DELETE' });
    if (!del.ok && del.status !== 404) throw new Error('Firestore delete ' + (del.status || 'fail'));
    let token = '';
    do {
      const r = await call(`${base}/backups?pageSize=100${token ? '&pageToken=' + encodeURIComponent(token) : ''}`);
      if (!r.ok) throw new Error('Firestore backups ' + r.status);
      const j = await r.json();
      for (const d of j.documents || []) {
        const raw = d.fields?.data?.stringValue;
        if (!raw) continue;
        let data;
        try { data = JSON.parse(raw); } catch { continue; }
        if (!data || typeof data !== 'object' || !(id in data)) continue;
        delete data[id];
        const name = String(d.name || '');
        const url = name.startsWith('https://') ? name : 'https://firestore.googleapis.com/v1/' + name.replace(/^\//, '');
        const patch = await call(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { data: { stringValue: JSON.stringify(data) }, at: { integerValue: String(Date.now()) } } }) });
        if (!patch.ok) throw new Error('Firestore backup scrub ' + patch.status);
      }
      token = j.nextPageToken || '';
    } while (token);
  }
  return { name: 'firestore', load, save, snapshot, forget };
}

const newer = (a, b) => (!a ? b : !b ? a : (b.updated || 0) > (a.updated || 0) ? b : a);

export function createEconomy({ dataDir, remotes = [firestoreStore(), redisStore()].filter(Boolean), remote }) {
  if (remote !== undefined) remotes = remote ? [remote] : [];
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'accounts.json');
  let accounts = {};
  const status = { stores: remotes.map((r) => r.name || 'upstash'), load: {}, save: {} }; // 0.16.67 shown at /status (no data, just ok / error)
  try { accounts = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  // With a remote store, its copy wins (the local disk may have been wiped by a redeploy)
  const ready = Promise.all(remotes.map((r) => r.load().then((data) => {
    if (!data) return;
    for (const [id, acc] of Object.entries(data)) accounts[id] = newer(accounts[id], acc);
    console.log(`Accounts loaded from ${r.name || 'upstash'}:`, Object.keys(data).length);
    status.load[r.name || 'upstash'] = 'ok';
  }).catch((e) => { status.load[r.name || 'upstash'] = String(e.message).slice(0, 80); console.error(`${r.name || 'upstash'} load failed, using other copies:`, e.message); })));
  ready.then(() => { if (remotes.length) pushRemote(); });

  let saveTimer = null, lastSnap = '', remoteChain = Promise.resolve();
  // One remote write at a time. dropIds are removed from Firestore (and from backup snapshots) before the remaining accounts are saved.
  function scheduleRemote(dropIds = []) {
    if (!remotes.length) return Promise.resolve();
    const drop = [...dropIds];
    const job = remoteChain.then(async () => {
      for (const r of remotes) {
        if (drop.length && typeof r.forget === 'function') {
          for (const id of drop) await r.forget(id);
        }
        try { await r.save(accounts); status.save[r.name || 'upstash'] = 'ok ' + new Date().toISOString(); } catch (e) { status.save[r.name || 'upstash'] = String(e.message).slice(0, 80); console.error(`${r.name || 'upstash'} save failed:`, e.message); }
        const day = new Date().toISOString().slice(0, 10);
        if (r.snapshot && lastSnap !== day) { try { await r.snapshot(accounts); lastSnap = day; } catch (e) { console.error('snapshot failed:', e.message); } }
      }
    });
    remoteChain = job.then(() => {}, () => {});
    return job;
  }
  function pushRemote() { return scheduleRemote([]); }
  function writeAccountsFile() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(accounts));
    fs.renameSync(tmp, file); // atomic replace: a crash never leaves a half-written file
  }
  function saveNow() {
    for (const acc of touched) acc.updated = Date.now();
    touched.clear();
    writeAccountsFile();
    pushRemote();
  }
  // Removes profile, credits, xp, level, inventory and every other field. Idempotent.
  function deleteAccount(id) {
    if (!id || typeof id !== 'string' || id.length > 200) return Promise.resolve(false);
    const acc = accounts[id];
    if (acc) touched.delete(acc);
    delete accounts[id];
    lastPractice.delete(id);
    writeAccountsFile();
    return scheduleRemote([id]).then(() => true);
  }
  const touched = new Set();
  const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 300); };

  // Signed-in players are keyed by verified email; guests by a random device token they keep
  function accountId(sess) {
    if (sess.user?.email) return 'g:' + sess.user.email;
    if (typeof sess.guestToken === 'string' && /^[0-9a-f-]{36}$/.test(sess.guestToken)) return 'd:' + sess.guestToken;
    return null;
  }

  function get(id) {
    if (!id) return null;
    if (!accounts[id]) {
      accounts[id] = { credits: ECONOMY.startCredits, xp: 0, level: 1, owned: [], equipped: {}, purchases: [], created: Date.now() };
      saveSoon();
    }
    touched.add(accounts[id]);
    return accounts[id];
  }

  // Event cosmetics. wrap.neon is kept and is not a shop slot.
  // supply-runner is temporary and is never a nameplate.
  function eventView(acc, now = Date.now()) {
    const wrap = acc?.eventGrants?.['wrap.neon'] || null;
    const runner = acc?.eventTags?.['supply-runner'] || null;
    const runnerUntil = runner && Number(runner.expiresAt) > now ? runner.expiresAt : null;
    return {
      wrapNeon: !!wrap,
      wrapAt: wrap?.at || null,
      supplyRunnerUntil: runnerUntil,
      nameplate: null,
    };
  }

  // Reset the daily/weekly earn buckets when the UTC day or week changes. Does not pay anything
  // and does not touch the login streak: a missed day is not a debit and does not wipe progress.
  function rollover(acc, now) {
    const day = utcDayIndex(now);
    const week = utcWeekIndex(now);
    if (!acc.earn) {
      acc.earn = {
        day, week, dayEarned: 0, weekEarned: 0, levelGrants: 0, kills: 0, won: false,
        dailyPaid: {}, weeklyPaid: false, streakDay: 0, streakPaidDay: null,
      };
      return { earn: acc.earn, changed: true };
    }
    const e = acc.earn;
    if (!e.dailyPaid || typeof e.dailyPaid !== 'object') e.dailyPaid = {};
    let changed = false;
    if (e.day !== day) {
      e.day = day;
      e.dayEarned = 0;
      e.levelGrants = 0;
      e.kills = 0;
      e.won = false;
      e.dailyPaid = {};
      changed = true;
    }
    if (e.week !== week) {
      e.week = week;
      e.weekEarned = 0;
      e.weeklyPaid = false;
      changed = true;
    }
    return { earn: e, changed };
  }

  // Fixed sources are paid before match credits, so a large match is what the cap cuts first.
  // A payout that does not fit is cut (not saved for later). Level-up still consumes a daily grant.
  function creditCapped(acc, amount, now, opts = {}) {
    const e = rollover(acc, now).earn;
    const raw = Math.max(0, Math.trunc(amount) || 0);
    if (opts.levelGrant) {
      if ((e.levelGrants | 0) >= ECONOMY.levelUp.maxPerDay) return 0;
      e.levelGrants = (e.levelGrants | 0) + 1;
    }
    const room = Math.max(0, Math.min(ECONOMY.dailyCap - (e.dayEarned | 0), ECONOMY.weeklyCap - (e.weekEarned | 0)));
    const granted = Math.min(raw, room);
    if (granted > 0) {
      acc.credits += granted;
      e.dayEarned = (e.dayEarned | 0) + granted;
      e.weekEarned = (e.weekEarned | 0) + granted;
    }
    return granted;
  }

  function payDailies(acc, { kills, won }, now) {
    const e = rollover(acc, now).earn;
    e.kills = (e.kills | 0) + kills;
    if (won) e.won = true;
    let granted = 0, raw = 0;
    for (const spec of ECONOMY.dailies) {
      if (e.dailyPaid[spec.id]) continue;
      const met = spec.id === 'play' || (spec.id === 'kills' && e.kills >= 1) || (spec.id === 'win' && e.won);
      if (!met) continue;
      e.dailyPaid[spec.id] = true;
      raw += spec.credits;
      granted += creditCapped(acc, spec.credits, now);
    }
    return { granted, raw };
  }

  function payStreak(acc, now) {
    const e = rollover(acc, now).earn;
    if (e.streakPaidDay === e.day) return { granted: 0, raw: 0 };
    const next = ((e.streakDay | 0) % ECONOMY.streak.cycle) + 1;
    const raw = next === ECONOMY.streak.cycle ? ECONOMY.streak.day7 : ECONOMY.streak.daily;
    e.streakDay = next;
    e.streakPaidDay = e.day;
    return { granted: creditCapped(acc, raw, now), raw };
  }

  function payWeekly(acc, now) {
    const e = rollover(acc, now).earn;
    if (e.weeklyPaid) return { granted: 0, raw: 0 };
    e.weeklyPaid = true;
    return { granted: creditCapped(acc, ECONOMY.weekly.credits, now), raw: ECONOMY.weekly.credits };
  }

  function payLevelGrants(acc, levels, now) {
    let granted = 0, raw = 0;
    for (let i = 0; i < levels; i++) {
      raw += ECONOMY.levelUp.credits;
      granted += creditCapped(acc, ECONOMY.levelUp.credits, now, { levelGrant: true });
    }
    return { granted, raw };
  }

  const profile = (acc, now = Date.now()) => {
    if (!acc) return null;
    const { earn: e, changed } = rollover(acc, now);
    if (changed) saveSoon();
    const rot = rotationAt(now);
    return {
      credits: acc.credits, xp: acc.xp, level: acc.level, need: ECONOMY.levelXp(acc.level),
      owned: acc.owned, equipped: acc.equipped,
      // When the paywall is off the client may equip any catalog cosmetic. Saved `owned` is unchanged.
      entitled: PAYWALL_ENABLED ? acc.owned : SHOP.map((item) => item.id),
      paywall: PAYWALL_ENABLED,
      name: acc.name || null, stats: { kills: 0, deaths: 0, heads: 0, wins: 0, matches: 0, ...(acc.stats || {}) },
      caps: {
        dayEarned: e.dayEarned | 0,
        dailyCap: ECONOMY.dailyCap,
        weekEarned: e.weekEarned | 0,
        weeklyCap: ECONOMY.weeklyCap,
        levelGrants: e.levelGrants | 0,
        levelGrantMax: ECONOMY.levelUp.maxPerDay,
      },
      board: {
        dailies: ECONOMY.dailies.map((d) => ({ id: d.id, credits: d.credits, done: !!e.dailyPaid[d.id] })),
        weekly: { id: ECONOMY.weekly.id, credits: ECONOMY.weekly.credits, done: !!e.weeklyPaid },
        streak: { day: e.streakDay | 0, cycle: ECONOMY.streak.cycle, paidToday: e.streakPaidDay === e.day },
      },
      rotation: { daily: rot.daily.map((item) => item.id), featured: rot.featured.id },
      prefs: acc.prefs || {}, purchases: (acc.purchases || []).length, updated: acc.updated || null,
      events: eventView(acc, now),
    };
  };

  // Cosmetics that other players see (validated: only owned items)
  function cosmetics(acc) {
    const out = {};
    for (const slot of SLOTS) {
      const id = acc?.equipped?.[slot];
      if (!id) continue;
      if (PAYWALL_ENABLED ? acc.owned.includes(id) : !!itemById(id)) out[slot] = id;
    }
    return out;
  }

  function addXp(acc, xp) {
    acc.xp += xp;
    let gained = 0;
    while (acc.xp >= ECONOMY.levelXp(acc.level)) { acc.xp -= ECONOMY.levelXp(acc.level); acc.level++; gained++; }
    return gained;
  }

  // Match rewards, from the server's own match results. `now` is injected by tests.
  function award(id, input = {}, opts = {}) {
    const acc = get(id);
    if (!acc) return null;
    const now = Number.isFinite(input.now) ? input.now : Date.now();
    const kills = Math.max(0, input.kills | 0);
    const deaths = Math.max(0, input.deaths | 0);
    const heads = Math.max(0, input.heads | 0);
    const won = !!input.won;
    if (typeof input.name === 'string' && input.name.trim()) acc.name = input.name.trim().slice(0, 24);
    const st = acc.stats = { kills: 0, deaths: 0, heads: 0, wins: 0, matches: 0, ...(acc.stats || {}) };
    st.kills += kills; st.deaths += deaths; st.heads += heads; st.matches++; if (won) st.wins++;
    st.lastPlayed = now;
    const daily = payDailies(acc, { kills, won }, now);
    const streak = payStreak(acc, now);
    const weekly = payWeekly(acc, now);
    const xp = kills * ECONOMY.xp.kill + heads * ECONOMY.xp.headshot + (won ? ECONOMY.xp.win : ECONOMY.xp.played);
    const levels = addXp(acc, xp);
    const level = payLevelGrants(acc, levels, now);
    const league = opts.league ? leaguePoints(id, acc, { kills: Math.max(0, input.humanKills | 0), deaths, heads: Math.min(heads, Math.max(0, input.humanKills | 0)), won: won && (opts.humans || 0) >= 3 }, now) : null;
    const c = ECONOMY.credits;
    const matchRaw = kills * c.kill + heads * c.headshot + (won ? c.win : c.played);
    const match = creditCapped(acc, matchRaw, now);
    const granted = daily.granted + streak.granted + weekly.granted + level.granted + match;
    const raw = daily.raw + streak.raw + weekly.raw + level.raw + matchRaw;
    saveSoon();
    return {
      credits: granted, match, dailyCredits: daily.granted, streakCredits: streak.granted,
      weeklyCredits: weekly.granted, levelCredits: level.granted, levelUps: levels, cut: raw - granted,
      xp, levelUp: levels > 0, level: acc.level, league,
    };
  }

  // ---------- National league (Drop Havoc league) ----------
  // A season is one calendar month (UTC). Online matches on the game server earn points for players signed in with
  // Google (a guest's device token is too easy to farm). Points per match are capped; the table ranks this season only.
  const seasonOf = (now) => new Date(now).toISOString().slice(0, 7); // "2026-11"
  function leaguePoints(id, acc, { kills, deaths, heads, won }, now) {
    if (!String(id).startsWith('g:')) return { eligible: false };
    const season = seasonOf(now);
    if (!acc.league || acc.league.season !== season) acc.league = { season, points: 0, kills: 0, wins: 0, matches: 0 };
    const L = acc.league, day = new Date(now).toISOString().slice(0, 10);
    if (L.day !== day) { L.day = day; L.today = 0; }
    let pts = Math.max(1, Math.min(LEAGUE.matchCap, kills * LEAGUE.kill + heads * LEAGUE.head + (won ? LEAGUE.win : LEAGUE.played) - deaths * LEAGUE.death));
    pts = Math.max(0, Math.min(pts, LEAGUE.dailyCap - (L.today || 0))); L.today = (L.today || 0) + pts; // daily cap
    L.points += pts; L.kills += kills; L.matches++; if (won) L.wins++;
    const r = leagueRank(id, now);
    return { eligible: true, season, points: pts, total: L.points, rank: r.rank, of: r.of };
  }
  let tableCache = null;
  function leagueTable(now = Date.now(), limit = 50) {
    if (tableCache && now - tableCache.at < 30000 && tableCache.limit === limit) return tableCache.rows; // 30 s cache
    const season = seasonOf(now);
    const rows = Object.entries(accounts).filter(([id, a]) => id.startsWith('g:') && a.league?.season === season && a.league.points > 0)
      .sort((x, y) => y[1].league.points - x[1].league.points || y[1].league.wins - x[1].league.wins)
      .slice(0, limit).map(([, a], i) => ({ rank: i + 1, name: a.name || 'Player', points: a.league.points, kills: a.league.kills, wins: a.league.wins, matches: a.league.matches, level: a.level || 1 }));
    tableCache = { at: now, limit, rows: rows }; return rows;
  }
  function leagueRank(id, now = Date.now()) {
    const season = seasonOf(now), mine = accounts[id]?.league;
    const all = Object.entries(accounts).filter(([k, a]) => k.startsWith('g:') && a.league?.season === season && a.league.points > 0);
    if (!mine || mine.season !== season) return { rank: null, of: all.length, points: 0 };
    return { rank: 1 + all.filter(([, a]) => a.league.points > mine.points).length, of: all.length, points: mine.points };
  }

  // Purchase: validated and applied in one synchronous step, so it cannot interleave with another.
  // purchaseId makes retries safe: the same id is applied once, even after a disconnect.
  // Already-owned items are not charged again when the catalog price goes up.
  function buy(id, itemId, purchaseId, now = Date.now()) {
    const acc = get(id);
    if (!acc) return { ok: false, key: 'shop.needAccount' };
    if (typeof purchaseId !== 'string' || purchaseId.length < 8 || purchaseId.length > 64) return { ok: false, key: 'shop.error' };
    if (acc.purchases.includes(purchaseId)) return { ok: true, repeat: true };
    const item = itemById(itemId);
    if (!item) return { ok: false, key: 'shop.error' };
    if (acc.owned.includes(item.id)) return { ok: false, key: 'shop.owned' };
    if (!isListed(item.id, now)) return { ok: false, key: 'shop.notInRotation' };
    const price = item.price;
    if (!Number.isInteger(price) || price < 1) return { ok: false, key: 'shop.error' };
    if (acc.credits < price) return { ok: false, key: 'shop.noCredits' };
    acc.credits -= price;
    acc.owned.push(item.id);
    acc.purchases = [...acc.purchases, purchaseId].slice(-100);
    saveNow(); // purchases are written immediately
    return { ok: true, item: item.id, price };
  }

  function equip(id, slot, itemId) {
    const acc = get(id);
    if (!acc || !SLOTS.includes(slot)) return { ok: false, key: 'shop.error' };
    if (itemId === null || itemId === '') { delete acc.equipped[slot]; saveSoon(); return { ok: true }; }
    const item = itemById(itemId);
    if (!item || item.slot !== slot) return { ok: false, key: 'shop.error' };
    if (PAYWALL_ENABLED && !acc.owned.includes(item.id)) return { ok: false, key: 'shop.error' };
    acc.equipped[slot] = item.id;
    saveSoon();
    return { ok: true };
  }

  // Admin grant (Owner only; checked by admin.js). Not part of the player earn caps.
  function grant(id, amount) {
    const acc = get(id);
    if (!acc || !Number.isInteger(amount) || amount < 1 || amount > MAX_GRANT) return false;
    acc.credits += amount;
    saveNow();
    return true;
  }

  function setName(id, name) { const acc = get(id); if (acc && typeof name === 'string' && name.trim()) { acc.name = name.trim().slice(0, 24); saveSoon(); } }
  function loot(id, { credits, xp }) {
    const acc = get(id);
    if (!acc || ![credits, xp].every((n) => Number.isInteger(n) && n >= 0 && n <= 100)) return false;
    acc.credits += credits; // chest credits are not in the Stage A earn-cap list
    const levels = addXp(acc, xp);
    payLevelGrants(acc, levels, Date.now());
    saveNow();
    return true;
  }

  // Free neon weapon wrap. One grant per account, kept after the event.
  // credits are not changed. The wrap is not pushed into owned[] or SLOTS.
  function grantNeonWrap(id, now = Date.now()) {
    const acc = get(id);
    if (!acc) return { ok: false, creditsDelta: 0, item: 'wrap.neon' };
    const before = acc.credits;
    acc.eventGrants = acc.eventGrants || {};
    const repeat = !!acc.eventGrants['wrap.neon'];
    if (!repeat) acc.eventGrants['wrap.neon'] = { at: now, keep: true, source: 'neon-strike' };
    acc.credits = before;
    saveNow();
    return { ok: true, repeat, creditsDelta: 0, item: 'wrap.neon', keep: true };
  }

  // Temporary Supply Runner tag. Expires at the event end. Not a nameplate, not sold.
  function grantSupplyRunner(id, expiresAt, now = Date.now()) {
    const acc = get(id);
    if (!acc) return { ok: false, creditsDelta: 0, item: 'supply-runner' };
    const exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp <= now) return { ok: false, creditsDelta: 0, item: 'supply-runner' };
    const before = acc.credits;
    const owned = acc.owned.slice();
    acc.eventTags = acc.eventTags || {};
    const prev = acc.eventTags['supply-runner'];
    acc.eventTags['supply-runner'] = { at: prev?.at || now, expiresAt: exp };
    acc.credits = before;
    acc.owned = owned;
    saveNow();
    return { ok: true, creditsDelta: 0, item: 'supply-runner', expiresAt: exp, nameplate: false };
  }

  function hasNeonWrap(id) {
    const acc = id && accounts[id];
    return !!acc?.eventGrants?.['wrap.neon'];
  }
  // Training vs bots runs in the browser; its results are reported here and paid with the same rules,
  // but capped and rate-limited because the client simulated the match.
  const lastPractice = new Map();
  function practice(id, r = {}, now = Date.now()) {
    if (!id) return null;
    if (now - (lastPractice.get(id) || 0) < 45000) return { ok: false, key: 'practice.tooSoon' };
    lastPractice.set(id, now);
    const kills = Math.max(0, Math.min(15, r.kills | 0)), heads = Math.max(0, Math.min(kills, r.heads | 0)), deaths = Math.max(0, Math.min(30, r.deaths | 0));
    const acc = get(id);
    if (typeof r.map === 'string' || typeof r.mode === 'string') setPrefs(id, r);
    const reward = award(id, { kills, heads, deaths, won: !!r.won, name: r.name });
    acc.stats.practice = (acc.stats.practice | 0) + 1;
    return { ok: true, reward };
  }
  function setPrefs(id, { map, mode } = {}) {
    const acc = get(id); if (!acc) return;
    acc.prefs = { ...(acc.prefs || {}), ...(typeof map === 'string' ? { map: map.slice(0, 32) } : {}), ...(typeof mode === 'string' ? { mode: mode.slice(0, 16) } : {}) };
    saveSoon();
  }
  // Full save of one player (downloadable backup)
  const backup = (id) => { const acc = id && accounts[id]; return acc ? { game: 'Drop Havoc', account: id, at: new Date().toISOString(), data: acc } : null; };
  const storage = ['file', ...remotes.map((r) => r.name || 'upstash')].join('+');
  return { has: (id) => !!(id && accounts[id]), leagueTable, leagueRank, seasonOf, accountId, get, profile, cosmetics, award, practice, setPrefs, backup, setName, buy, equip, grant, loot, grantNeonWrap, grantSupplyRunner, hasNeonWrap, deleteAccount, catalog: SHOP, flush: saveNow, ready, storage, storeStatus: () => ({ ...status, accounts: Object.keys(accounts).length }) };
}
