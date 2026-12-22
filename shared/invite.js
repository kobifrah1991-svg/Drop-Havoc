// Canonical friend-invite links for web, APK (file://) and desktop (app://).
// Shareable URLs always use the public HTTPS game origin so a friend can open them.
import { ONLINE_SERVERS } from './servers.js';

export const PUBLIC_PLAY_URL = 'https://kobifrah1991-svg.github.io/Drop-Havoc/';
export const ONLINE_SERVER_ID = ONLINE_SERVERS[0]?.id || 'drop-havoc';
export const ONLINE_SERVER_URL = ONLINE_SERVERS[0]?.url || 'https://drop-havoc.onrender.com';
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/;
const MAPS = new Set(['city', 'neon', 'canyon', 'harbor', 'jungle', 'rooftop', 'base', 'snow', 'factory', 'town']);

export function validRoomCode(code) {
  return CODE_RE.test(String(code || '').toUpperCase());
}

export function cleanMapId(map) {
  const id = String(map || '').toLowerCase();
  return MAPS.has(id) ? id : '';
}

export function parseInviteSearch(search) {
  const raw = String(search || '');
  const q = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  const room = String(q.get('room') || q.get('join') || '').trim().toUpperCase();
  const server = String(q.get('server') || '').trim();
  const map = cleanMapId(q.get('map'));
  return {
    room: validRoomCode(room) ? room : '',
    join: String(q.get('join') || '').trim().toUpperCase(),
    server,
    map,
    wantsOnline: !!(validRoomCode(room) || server || map),
  };
}

export function inviteUrl({ room, server = ONLINE_SERVER_ID, map = 'city', origin = PUBLIC_PLAY_URL } = {}) {
  const code = String(room || '').trim().toUpperCase();
  const base = String(origin || PUBLIC_PLAY_URL);
  const u = new URL(base, PUBLIC_PLAY_URL);
  u.search = '';
  u.hash = '';
  if (validRoomCode(code)) u.searchParams.set('room', code);
  u.searchParams.set('server', server || ONLINE_SERVER_ID);
  const mapId = cleanMapId(map) || 'city';
  u.searchParams.set('map', mapId);
  return u.toString();
}

export function inviteShareText({ code, url, t }) {
  const room = String(code || '').toUpperCase();
  const link = url || inviteUrl({ room });
  const lead = typeof t === 'function' ? t('p2p.shareText', { code: room }) : `Come play Drop Havoc with me! Room code: ${room}`;
  return `${lead} ${link}`;
}

export function inviteQuery({ room, server = ONLINE_SERVER_ID, map = 'city' } = {}) {
  const q = new URLSearchParams();
  const code = String(room || '').trim().toUpperCase();
  if (validRoomCode(code)) q.set('room', code);
  q.set('server', server || ONLINE_SERVER_ID);
  const mapId = cleanMapId(map);
  if (mapId) q.set('map', mapId);
  return q.toString();
}
