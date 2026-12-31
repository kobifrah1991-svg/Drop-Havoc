// HTTP / WebSocket guards. A bad request must get a response, not take the process down.

// Decode the path only. A malformed percent-escape (or a NUL) is rejected instead of thrown.
export function requestPath(url) {
  try {
    const path = decodeURIComponent(String(url || '/').split('?')[0]);
    if (!path.startsWith('/') || path.includes('\0')) return null;
    return path;
  } catch {
    return null;
  }
}

// The visitor's address behind the hosting proxy. A client can send its own X-Forwarded-For and Render only appends
// to it, so its first entry can be forged. CF-Connecting-IP is written by the Cloudflare edge in front of Render.
export function clientIp(req, trustProxy = process.env.TRUST_PROXY) {
  const direct = req.socket?.remoteAddress || '';
  if (!trustProxy) return direct;
  const h = req.headers || {};
  const edge = String(h['cf-connecting-ip'] || '').trim();
  if (edge && edge.length <= 45) return edge;
  return String(h['x-forwarded-for'] || '').split(',')[0].trim() || direct;
}

// Sent with every HTTP response. The game page needs no embedding by other sites.
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'self'; base-uri 'self'; object-src 'none'",
};

// Sync throws and rejected promises both go to onError. The process keeps running.
export function guardCall(fn, onError) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.catch((err) => onError(err));
    return out;
  } catch (err) {
    onError(err);
  }
}
