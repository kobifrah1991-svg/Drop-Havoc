// The visitor's address cannot be forged, and roles are never taken from an open remote store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clientIp, SECURITY_HEADERS } from '../http-guard.js';
import { createAdmin } from '../admin.js';

const req = (headers) => ({ headers, socket: { remoteAddress: '10.0.0.1' } });

test('a forged X-Forwarded-For does not change the address seen behind Render', () => {
  assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4, 9.9.9.9', 'cf-connecting-ip': '9.9.9.9' }), '1'), '9.9.9.9');
  assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4', 'cf-connecting-ip': '5.5.5.5' }), ''), '10.0.0.1');
  assert.equal(clientIp(req({}), '1'), '10.0.0.1');
});

test('responses carry the security headers', () => {
  assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.match(SECURITY_HEADERS['Content-Security-Policy'], /frame-ancestors 'self'/);
});

for (const [name, auth, role] of [['ignored without a service account', {}, 'Player'], ['restored with a service account', { Authorization: 'Bearer t' }, 'Owner']]) {
  test('the remote staff list is ' + name, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-staff-'));
    try {
      const fetchFn = async (url, opt = {}) => ({ ok: true, json: async () => (!opt.method && url.endsWith('/staff')
        ? { fields: { data: { stringValue: JSON.stringify({ 'intruder@example.test': 'Owner' }) } } } : {}) });
      const admin = createAdmin({ dataDir, rooms: new Map(), sessions: new Set(), economy: {}, fetchFn,
        env: { FIRESTORE_PROJECT: 'p', FIRESTORE_PREFIX: 'x' }, authHeaders: async () => auth });
      await admin.ready;
      const sess = { user: { email: 'intruder@example.test' }, send() {} };
      admin.onAuth(sess);
      assert.equal(sess.role, role);
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
}
