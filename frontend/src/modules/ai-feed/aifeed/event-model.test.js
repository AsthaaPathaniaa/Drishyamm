/**
 * event-model.test.js — the surface routing, which decides WHICH SCREEN an
 * event appears on.
 *
 * Runs on Node's built-in test runner (`npm test`). event-model.js reaches for
 * two app modules through Vite's '@/' alias, which node --test cannot resolve,
 * so both are answered below with a stub. Neither is touched by the registry
 * or by surfaceOf(); they are needed only by normalizeEvent(), which these
 * tests do not call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/core/services/ai') return { url: 'stub:ai', shortCircuit: true };
    if (specifier === '@/core/services/watch-level') return { url: 'stub:watch-level', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'stub:ai') {
      return { format: 'module', shortCircuit: true, source: 'export const aiService = { snapshotSrc: () => null };' };
    }
    if (url === 'stub:watch-level') {
      return {
        format: 'module',
        shortCircuit: true,
        source: "export const alertWatchName = () => 'Watchlist';\nexport const isWatchlistLevel = () => false;\n",
      };
    }
    return next(url, context);
  },
});

const { EVENT_TYPES, SURFACES, surfaceOf, NOT_EMITTED, isEmitted, anyEmitted, moreAvailability } = await import('./event-model.js');

// The premise the three pages rely on: the stub above must not have silently
// replaced the registry with an empty object.
test('the registry loaded, and every name carries a known surface', () => {
  const names = Object.keys(EVENT_TYPES);
  assert.ok(names.length > 40, `expected the full registry, got ${names.length} names`);
  for (const name of names) {
    const surface = EVENT_TYPES[name].surface;
    assert.ok(surface, `${name} has no surface — it would fall back to activity on every screen`);
    assert.ok(SURFACES.includes(surface), `${name} has surface "${surface}", which no page selects on`);
  }
});

test('an unregistered name reads as activity, never as alerts', () => {
  assert.equal(surfaceOf('detector.nobody.registered'), 'activity');
  assert.equal(surfaceOf(''), 'activity');
  assert.equal(surfaceOf(null), 'activity');
  assert.equal(surfaceOf(undefined), 'activity');
  // A name nobody registered must not be able to start paging people.
  for (const name of ['', null, undefined, 'x', 'zone.something']) {
    assert.notEqual(surfaceOf(name), 'alerts');
  }
});

test('surfaceOf reads the registry, so moving a name moves every screen', () => {
  for (const [name, meta] of Object.entries(EVENT_TYPES)) {
    assert.equal(surfaceOf(name), meta.surface, `surfaceOf('${name}') disagrees with the registry`);
  }
  // Case is normalised the same way normalizeEvent lower-cases a raw type.
  assert.equal(surfaceOf('ZONE.INTRUSION'), 'alerts');
});

test('a permitted zone entry is no longer dressed as a restricted breach', () => {
  const entry = EVENT_TYPES['zone.entry'];
  const intrusion = EVENT_TYPES['zone.intrusion'];
  assert.notEqual(entry.title, intrusion.title);
  assert.equal(entry.title, 'Zone Entry');
  assert.equal(entry.severity, 'info');
  assert.equal(entry.surface, 'activity');
  // The breach itself is untouched: it still alarms, still reads as restricted.
  assert.equal(intrusion.title, 'Restricted Zone Entry');
  assert.equal(intrusion.severity, 'high');
  assert.equal(intrusion.surface, 'alerts');
});

test('camera tampering is an alert, not a health fault', () => {
  assert.equal(surfaceOf('camera.tampered'), 'alerts');
  assert.equal(EVENT_TYPES['camera.tampered'].severity, 'high');
  // Everything else camera-shaped is the installation reporting on itself.
  for (const name of ['camera.offline', 'camera.online', 'camera.health',
    'camera.recovered', 'camera.added', 'camera.updated', 'camera.removed']) {
    assert.equal(surfaceOf(name), 'system', `${name} should be a system event`);
  }
});

test('the names the services emit are all registered now', () => {
  for (const name of ['camera.health', 'camera.recovered', 'camera.added',
    'camera.updated', 'camera.removed', 'queue.long', 'camera.tampered']) {
    assert.ok(EVENT_TYPES[name], `${name} is emitted but not registered`);
  }
  assert.equal(surfaceOf('queue.long'), 'activity');
});

test('staff policy events sit apart from security alerts', () => {
  for (const name of ['activity.late_arrival', 'activity.phone_use', 'activity.break_overstay',
    'activity.low_activity', 'activity.group_gathering', 'activity.loitering']) {
    assert.equal(surfaceOf(name), 'productivity', `${name} is a supervisor's matter, not a guard's`);
  }
  // The two that mean a customer is waiting now stay on Alerts.
  assert.equal(surfaceOf('activity.counter_unattended'), 'alerts');
  assert.equal(surfaceOf('activity.queue_exceeded'), 'alerts');
  // `loitering` (anybody, where they should not be) is NOT the staff version.
  assert.equal(surfaceOf('loitering'), 'alerts');
});

test('the three legacy short names still display, and keep their routing', () => {
  assert.equal(surfaceOf('match'), 'activity');
  assert.equal(surfaceOf('unknown'), 'activity');
  assert.equal(surfaceOf('alert'), 'alerts');
  assert.equal(EVENT_TYPES.match.title, 'Recognized Face');
  assert.equal(EVENT_TYPES.unknown.title, 'Face Detected');
  assert.equal(EVENT_TYPES.alert.title, 'Watchlist Match');
});

// ── What nothing produces yet ───────────────────────────────────────────────

test('every name in NOT_EMITTED is still registered', () => {
  // The point of the set is to DISABLE a filter, not to delete the routing.
  // A name dropped from the registry would silently fall back to Activity,
  // which is the wrong screen for Counter Unattended.
  for (const name of NOT_EMITTED) {
    assert.ok(EVENT_TYPES[name], `${name} must stay registered`);
  }
});

test('the three alerts nothing can fire are flagged, and still high on alerts', () => {
  for (const name of ['activity.counter_unattended', 'activity.queue_exceeded', 'camera.tampered']) {
    assert.equal(isEmitted(name), false, `${name} has no detector`);
    assert.equal(surfaceOf(name), 'alerts');
    assert.equal(EVENT_TYPES[name].severity, 'high');
  }
});

test('a real detector reads as emitted', () => {
  // The guard must not be so broad that it switches off working features.
  for (const name of ['weapon.detected', 'zone.intrusion', 'vehicle.watchlist', 'person.match']) {
    assert.equal(isEmitted(name), true, `${name} is live and must stay enabled`);
  }
});

test('anyEmitted is false only when EVERY name is dead', () => {
  assert.equal(anyEmitted(['activity.phone_use', 'activity.loitering']), false);
  assert.equal(anyEmitted(['activity.phone_use', 'attendance.in']), true);
  assert.equal(anyEmitted([]), false);
});

test('a More AI filter whose events moved says where they went, not "not set up"', () => {
  // Weapon detection IS running. Calling it "not set up" would be a lie about
  // a feature the customer pays for; the useful answer is which screen.
  const weapon = moreAvailability('weapon', 'activity');
  assert.equal(weapon.available, false);
  assert.equal(weapon.reason, 'On Alerts');

  // Person Tracking really is an Activity event, so it stays enabled.
  assert.equal(moreAvailability('tracking', 'activity').available, true);

  // And on the Alerts page, weapon is available.
  assert.equal(moreAvailability('weapon', 'alerts').available, true);
});
