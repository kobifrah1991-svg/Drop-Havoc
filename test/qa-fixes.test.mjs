// Layout, HUD and initial-load fixes on top of the sign-in handoff from PR #45.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { minimapToggleOn } from '../shared/minimap.js';
import { vehicleHudButtons } from '../shared/vehicles.js';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const html = read('public/index.html');
const css = read('public/style.css');
const client = read('public/client.js');
const server = read('server.js');

test('vehicle buttons are contextual: enter only beside a car, exit only while driving', () => {
  assert.deepEqual(vehicleHudButtons({ alive: true, paused: false, inVehicle: false, nearDrive: false, nearRide: false }), { enter: false, exit: false, ride: false, dimFoot: false });
  assert.deepEqual(vehicleHudButtons({ alive: true, paused: false, inVehicle: false, nearDrive: true, nearRide: false }), { enter: true, exit: false, ride: false, dimFoot: false });
  assert.deepEqual(vehicleHudButtons({ alive: true, paused: false, inVehicle: true, nearDrive: true, nearRide: true }), { enter: false, exit: true, ride: false, dimFoot: true });
  assert.deepEqual(vehicleHudButtons({ alive: false, paused: false, inVehicle: true }), { enter: false, exit: false, ride: false, dimFoot: false });
  assert.deepEqual(vehicleHudButtons({ alive: true, paused: true, inVehicle: false, nearDrive: true }), { enter: false, exit: false, ride: false, dimFoot: false });
  assert.equal(vehicleHudButtons({ alive: true, inVehicle: false, nearDrive: false, nearRide: true }).ride, true);
  assert.match(client, /vehicleHudButtons\(/);
  assert.match(client, /classList\.toggle\('is-exit',vHud\.exit\)/);
  assert.match(client, /carDriveBtn\.hidden=!\(vHud\.enter\|\|vHud\.exit\)/);
  assert.match(css, /body\.in-car #car-prompts \{[^}]*opacity:\s*0\.55/);
  assert.match(css, /body\.in-car #car-prompts \{[^}]*right:/);
  assert.match(css, /body\.in-car #touch #t-fire[\s\S]*opacity:\s*0\.14 !important/);
  assert.match(css, /#car-prompts \.car-p,\s*body\.touch #touch \.tbtn:not\(\.hud-png\)/);
});

test('the minimap button stays off the gate, menus and modals', () => {
  const off = { inMatch: false, paused: false, gated: true, menu: false, start: false, lobby: false, end: false, overlay: true };
  assert.equal(minimapToggleOn(off), false);
  assert.equal(minimapToggleOn({ ...off, inMatch: true, gated: false, overlay: false, start: true }), false);
  assert.equal(minimapToggleOn({ inMatch: true, paused: false, gated: false, menu: true, start: false, lobby: false, end: false, overlay: false }), false);
  assert.equal(minimapToggleOn({ inMatch: true, paused: false, lobby: true }), false);
  assert.equal(minimapToggleOn({ inMatch: true, paused: true }), false);
  assert.equal(minimapToggleOn({ inMatch: true, paused: false, gated: false, menu: false, start: false, lobby: false, end: false, overlay: false }), true);
  assert.match(client, /minimapToggleOn\(/);
  assert.match(client, /function hudShellOpen\(/);
  assert.match(client, /classList\.toggle\('hud-live',showToggle\)/);
  assert.match(css, /#minimap-toggle \{ display: none !important; \}/);
  assert.match(css, /body\.hud-live #minimap-toggle:not\(\[hidden\]\)[\s\S]*width: 48px !important/);
});

test('short landscape keeps the home actions and the drop picker inside 390px', () => {
  assert.match(css, /@media \(orientation: landscape\) and \(max-height: 430px\) \{[^}]*#start \{[^}]*overflow: hidden/);
  assert.match(css, /#start \.st-home \{[^}]*grid-template-rows: auto minmax\(0, 1fr\) auto/);
  assert.match(css, /#start \.st-card \{[^}]*aspect-ratio: auto/);
  assert.match(css, /body\.touch \.st-more \.chip-btn \{ min-height: 48px; \}/);
  assert.match(css, /body\.touch \.st-back \{[^}]*min-height: 48px|body\.touch #lang-start,\s*body\.touch \.st-top \.lang-pick,\s*body\.touch \.st-back/);
  assert.match(css, /#drop-picker \{[^}]*position: fixed; inset: 0/);
  assert.match(css, /#drop-picker \.drop-actions button \{[^}]*min-height: 48px/);
  assert.match(css, /body\.drop-open #map-picker/);
  assert.match(css, /pointer-events: none !important/);
  assert.match(client, /function lockMapPicker\(on\)/);
  assert.match(client, /sheet\.inert=!!on/);
  assert.match(client, /id='drop-cancel'/);
  assert.match(client, /id='drop-random'/);
  assert.match(client, /innerHeight-112/);
  assert.match(html, /id="lang-start"/);
  assert.match(html, /class="st-back"/);
  assert.match(html, /class="chip chip-btn st-character"/);
});

test('the first page load names an icon the server can actually return', () => {
  for (const rel of ['public/index.html', 'public/signin.html', 'public/admin.html']) {
    const page = read(rel);
    assert.match(page, /rel="icon" href="img\/drop-havoc-app-icon\.png"/, rel);
    assert.match(page, /rel="apple-touch-icon" href="img\/drop-havoc-app-icon\.png"/, rel);
  }
  assert.ok(fs.existsSync(new URL('../public/img/drop-havoc-app-icon.png', import.meta.url)));
  assert.match(server, /url === '\/favicon\.ico'/);
  assert.match(server, /drop-havoc-app-icon\.png/);
  assert.match(server, /\/auth\/handoff/);
  assert.match(server, /\/auth\/claim/);
  assert.match(server, /\/account\/delete/);
});
