// Online invite / auto-join / map switch / 2v2 start, driving HUD visibility, favicon, privacy policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGame } from '../shared/game.js';
import { parseInviteSearch, inviteUrl, inviteShareText, inviteQuery, PUBLIC_PLAY_URL, ONLINE_SERVER_ID } from '../shared/invite.js';
import { t } from '../shared/i18n.js';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const client = read('public/client.js');
const startMenu = read('public/start-menu.js');
const css = read('public/style.css');
const privacy = read('public/privacy/index.html');
const privacyDoc = read('docs/PRIVACY_POLICY.md');

test('invite links always use the public https origin with room, server and map', () => {
  const url = inviteUrl({ room: 'ab2cd', map: 'neon' });
  assert.equal(url.startsWith('https://'), true);
  assert.match(url, /^https:\/\/kobifrah1991-svg\.github\.io\/Drop-Havoc\/\?/);
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('room'), 'AB2CD');
  assert.equal(parsed.searchParams.get('server'), 'drop-havoc');
  assert.equal(parsed.searchParams.get('map'), 'neon');
  assert.equal(PUBLIC_PLAY_URL.startsWith('https://'), true);
  assert.equal(ONLINE_SERVER_ID, 'drop-havoc');
  const share = inviteShareText({ code: 'AB2CD', url, t: (k, p) => t(k, p, 'en') });
  assert.match(share, /AB2CD/);
  assert.match(share, /https:\/\/kobifrah1991-svg\.github\.io\/Drop-Havoc\/\?room=AB2CD/);
  assert.equal(inviteQuery({ room: 'AB2CD', map: 'city' }), 'room=AB2CD&server=drop-havoc&map=city');
});

test('?room= and ?join= parse onto the online server instead of local practice', () => {
  assert.deepEqual(parseInviteSearch('?room=ab2cd&server=drop-havoc&map=harbor'), { room: 'AB2CD', join: '', server: 'drop-havoc', map: 'harbor', wantsOnline: true });
  assert.equal(parseInviteSearch('?join=AB2CD').room, 'AB2CD');
  assert.equal(parseInviteSearch('?room=bad').room, '');
  assert.match(client, /useOnlineServer\(invite\.server \|\| ONLINE_SERVER_ID\)/);
  assert.match(client, /if \(!peer && \['joinCode', 'create', 'quickRoam', 'rejoin'\]\.includes\(action\.t\)\) useOnlineServer\(action\.server\)/);
  assert.match(client, /invite\.room\) selectedServerId = onlineServer/);
  assert.match(client, /beginInviteJoin\(pendingInvite\)/);
  assert.match(client, /startMenuRef\?\.openOnline/);
  assert.match(client, /startMenuRef\?\.setJoinCode/);
  assert.match(startMenu, /function openOnline\(\)/);
  assert.match(startMenu, /function setJoinCode\(code\)/);
});

test('map mismatch keeps room, server and map, then auto-joins after reload', () => {
  assert.match(client, /function switchMapAndRejoin\(map, action\)/);
  assert.match(client, /sessionStorage\.setItem\('arena\.autojoin'/);
  assert.match(client, /inviteQuery\(\{ room: action\?\.code \|\| roomCode \|\| '', server: selectedServer\(\)\?\.id \|\| ONLINE_SERVER_ID, map: next \}\)/);
  assert.match(client, /switchMapAndRejoin\(m\.map, \{ t: 'joinCode', code: m\.code/);
  assert.match(client, /switchMapAndRejoin\(m\.map, lastAction\)/);
  assert.match(client, /if \(map && map !== MAP\.id\) \{ switchMapAndRejoin\(map, \{ t: 'joinCode', code: invite\.room/);
});

test('play with friends uses a private Drop Havoc Online room, with PeerJS only as fallback', () => {
  assert.match(startMenu, /t: 'create', mode, capacity: Number\(\$\('\.st-cap'\)\.value\), public: false/);
  assert.match(startMenu, /t: 'joinCode', code/);
  assert.match(startMenu, /p2pHost/);
  assert.match(client, /inviteShareText\(\{ code, url: currentInviteUrl\(code\), t \}\)/);
  assert.match(client, /inviteShareText\(\{code:roomCode,url:currentInviteUrl\(roomCode\),t\}\)/);
  assert.doesNotMatch(client, /location\.protocol\.startsWith\('http'\) \? ' ' \+ link/);
});

test('google invite failures surface a shareable room code and https link', () => {
  assert.match(client, /function offerInviteFallback\(reasonKey\)/);
  assert.match(client, /sys\.inviteShareFallback/);
  assert.match(client, /sys\.inviteOffline/);
  assert.match(t('sys.inviteShareFallback', {}, 'he'), /קוד החדר/);
  assert.match(t('sys.inviteShareFallback', {}, 'he'), /קישור/);
  assert.match(client, /offerInviteFallback\('sys.inviteShareFallback'\)/);
});

test('2v2 starts when two friends are ready and fills the other slots with bots', async () => {
  const game = createGame({ mode: 'team2', map: 'neon' });
  game.start();
  const a = [], b = [];
  const ca = game.connect({ readyState: 1, send: (s) => a.push(JSON.parse(s)), close() {} });
  const cb = game.connect({ readyState: 1, send: (s) => b.push(JSON.parse(s)), close() {} });
  try {
    ca.message(JSON.stringify({ t: 'join', name: 'FriendA' }));
    cb.message(JSON.stringify({ t: 'join', name: 'FriendB' }));
    ca.message(JSON.stringify({ t: 'ready', v: true }));
    cb.message(JSON.stringify({ t: 'ready', v: true }));
    const lobby = [...a].reverse().find((m) => m.t === 'lobby');
    assert.ok(lobby?.countdownAt > 0, 'two ready friends start the countdown');
    const started = Date.now();
    while (Date.now() - started < 5000 && !a.some((m) => m.t === 'match' && m.state === 'playing')) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(a.some((m) => m.t === 'match' && m.state === 'playing'), 'match starts without waiting for four humans');
    const roster = [...a].reverse().find((m) => m.t === 'roster');
    assert.equal(roster.players.length, 4);
    assert.equal(roster.players.filter((p) => p.bot).length, 2);
    assert.equal(roster.players.filter((p) => !p.bot).length, 2);
    const startedAt = Date.now();
    while (Date.now() - startedAt < 2000 && !a.some((m) => m.t === 'snap' && m.players.length === 4)) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(a.some((m) => m.t === 'spawn'), 'friends spawn instead of staring at an empty scene');
  } finally {
    ca.close(); cb.close(); game.stop();
  }
});

test('driving-mode dimming never forces hidden on-foot buttons to appear', () => {
  assert.match(css, /body\.in-car #touch #t-fire:not\(\[hidden\]\):not\(\.hidden\)/);
  assert.match(css, /opacity:\s*0\.14/);
  assert.doesNotMatch(css, /body\.in-car #touch #t-glitch,\s*body\.in-car #touch #t-aim,[\s\S]{0,80}display:\s*flex\s*!important/);
  assert.doesNotMatch(css, /body\.in-car #t-grapple \{ display: flex !important/);
  assert.match(css, /body\.in-car #touch \.tbtn\[hidden\]/);
  assert.match(css, /body\.in-car #t-grapple, body\.chute #t-grapple \{ display: none !important; \}/);
  assert.match(css, /body\.in-car #touch #t-glitch, body\.in-car #touch #t-aim/);
});

test('favicon.ico is a compact 32×32 icon under 10 KB and pages link to it', () => {
  const ico = fs.statSync(new URL('../public/favicon.ico', import.meta.url));
  assert.ok(ico.size > 0 && ico.size < 10 * 1024, 'favicon.ico is ' + ico.size + ' bytes');
  const buf = fs.readFileSync(new URL('../public/favicon.ico', import.meta.url));
  assert.equal(buf[0], 0); assert.equal(buf[1], 0); assert.equal(buf[2], 1); assert.equal(buf[3], 0);
  assert.equal(buf[6], 32); assert.equal(buf[7], 32);
  for (const rel of ['public/index.html', 'public/signin.html', 'public/admin.html', 'public/privacy/index.html']) {
    assert.match(read(rel), /rel="icon" href="(?:\.\.\/)?favicon\.ico"/, rel);
  }
});

test('privacy policy has a working #delete anchor and no pending-confirmation placeholders', () => {
  assert.match(privacy, /id="delete"/);
  assert.match(privacy, /id="delete-en"/);
  assert.match(privacy, /id="delete-he"/);
  assert.match(privacyDoc, /id="delete"/);
  assert.doesNotMatch(privacy, /pending confirmation/i);
  assert.doesNotMatch(privacy, /ממתינים לאישור|ממתינה לאישור/);
  assert.doesNotMatch(privacyDoc, /pending confirmation/i);
  assert.doesNotMatch(privacyDoc, /pending the operator/i);
  assert.match(read('public/index.html'), /privacy\/#delete/);
  assert.match(privacy, /getElementById\('delete'\)/);
});
