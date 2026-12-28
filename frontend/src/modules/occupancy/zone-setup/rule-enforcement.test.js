/**
 * Working rules above the ones that only save.
 *
 * The drawer offered four sections of settings and they did not all do
 * something. Three are read by nothing — StepBehaviour already wraps their
 * controls in `NotEnforced`, so the codebase knew — but they sat interleaved
 * with the two that work, in the same accordion, under the same confident
 * summary lines. A control that looks armed and is not is the failure mode to
 * design against on a security page.
 *
 * These pin the classification against the real files rather than against an
 * opinion, and against the route each rule CLAIMS. There are two:
 *
 *   zone-row     `toApi` in restricted-zones-api.js sends monitorId,
 *                cameraName, name, shape, points, rect, priority,
 *                alertOnEntry, allowed, schedule, window, dwellSec and
 *                maxOccupancy. A rule whose field is not in that list cannot
 *                be enforced this way, whatever the UI implies.
 *   camera-flag  the mode is written to the camera's own `settings.ai` on
 *                save. The privacy mode is the one rule that travels this way:
 *                anonymous means `faceRecognition: false`, and the AI
 *                reconcile loop starts the face pipeline only where the master
 *                switch and that flag are both on.
 *
 * Checking `toApi` for ALL of them is what this file used to do, and it is why
 * the privacy mode went on being labelled "not enforced" after it was wired:
 * the payload it is absent from is not the payload that carries it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  RULE_SECTIONS, ENFORCED, STORED_ONLY, ZONE_ROW, CAMERA_FLAG,
  isEnforced, ruleSection, groupSections, savedSummary, PENDING_HEADING, PENDING_NOTE,
} from './rule-enforcement.js';

test('capacity, access and identity are the three that are acted on', () => {
  assert.deepEqual(
    RULE_SECTIONS.filter((s) => s.status === ENFORCED).map((s) => s.id),
    ['capacity', 'access', 'identity'],
  );
});

test('schedule and staffing save and do nothing yet', () => {
  assert.deepEqual(
    RULE_SECTIONS.filter((s) => s.status === STORED_ONLY).map((s) => s.id),
    ['schedule', 'staffing'],
  );
});

test('every enforced section names the route it is enforced by', () => {
  // Without this, a row can be flipped to ENFORCED with no claim attached and
  // the payload check below has nothing to check it against.
  for (const sec of RULE_SECTIONS.filter((s) => s.status === ENFORCED)) {
    assert.ok([ZONE_ROW, CAMERA_FLAG].includes(sec.via), `${sec.id} claims no route`);
  }
  assert.equal(ruleSection('identity').via, CAMERA_FLAG);
  assert.equal(ruleSection('capacity').via, ZONE_ROW);
});

test('working sections come FIRST, in declared order', () => {
  const { working, pending } = groupSections();
  assert.deepEqual(working.map((s) => s.id), ['capacity', 'access', 'identity']);
  assert.deepEqual(pending.map((s) => s.id), ['schedule', 'staffing']);
});

test('grouping only ever returns sections it was given', () => {
  const { working, pending } = groupSections(['capacity', 'staffing']);
  assert.deepEqual(working.map((s) => s.id), ['capacity']);
  assert.deepEqual(pending.map((s) => s.id), ['staffing']);
});

test('isEnforced is false for an id nobody classified — never true by accident', () => {
  assert.equal(isEnforced('capacity'), true);
  assert.equal(isEnforced('staffing'), false);
  // The important one: a section added later is treated as unproven, not as
  // working, so a new rule cannot claim to be armed by being unlisted.
  assert.equal(isEnforced('something-new'), false);
  assert.equal(isEnforced(undefined), false);
  assert.equal(ruleSection('something-new'), null);
});

test('every pending section says why, and never promises an alert', () => {
  for (const sec of RULE_SECTIONS.filter((s) => s.status === STORED_ONLY)) {
    assert.ok(sec.why, `${sec.id} has no reason`);
    assert.match(sec.why, /not|nothing|no service/i, `${sec.id}'s reason does not say it is inert`);
  }
});

test('the heading and note tell an operator why an inert control is shown', () => {
  assert.match(PENDING_HEADING, /Not enforced yet/);
  // It must answer "then why is it here?" -- the setting is kept.
  assert.match(PENDING_NOTE, /kept/);
  assert.match(PENDING_NOTE, /nothing here will raise an alert/);
});

test('the schedule section warns about the OTHER schedule, which does work', () => {
  // Two schedules on one page, one inert, is the trap worth naming: the arm
  // window that is enforced lives inside Access.
  assert.match(ruleSection('schedule').why, /Access/);
});

test('every ENFORCED field really is one `toApi` sends', () => {
  // The check that keeps this file honest rather than aspirational. If someone
  // marks a section enforced without the payload carrying it, this fails.
  const api = readFileSync(
    new URL('./restricted-zones-api.js', import.meta.url), 'utf8',
  );
  const sent = api.slice(api.indexOf('export function toApi'), api.indexOf('export function fromApi'));

  // capacity -> maxOccupancy; access -> the mode/roles/schedule/severity set.
  assert.match(sent, /maxOccupancy/);
  assert.match(sent, /alertOnEntry/);
  assert.match(sent, /allowed/);
  assert.match(sent, /dwellSec/);
  assert.match(sent, /priority/);
  assert.match(sent, /schedule/);

  // And the inert ones are genuinely absent from the payload.
  for (const field of ['offHoursLock', 'minCapacity']) {
    assert.ok(
      !sent.includes(field),
      `toApi now sends \`${field}\` — its section may no longer belong under "${PENDING_HEADING}"`,
    );
  }

  // `privacy` is enforced and is STILL absent here, which is the point of the
  // `via` column: it travels to the camera, not to the zone row. Asserted
  // rather than assumed, because the day somebody adds a privacy column to
  // `toApi` there would be two owners of one setting.
  assert.ok(!sent.includes('privacy'), 'the zone row must not grow a second copy of the privacy mode');
});

test('the privacy mode really is written to a camera, not just classified as such', () => {
  // The camera-flag route, read off the real files the way the test above
  // reads `toApi`. A row marked CAMERA_FLAG with nothing writing the flag is
  // the same lie as a row marked ENFORCED with nothing sending the field.
  const rule = readFileSync(new URL('../zone-privacy.js', import.meta.url), 'utf8');
  assert.match(rule, /anonymous:\s*false/, 'anonymous must mean faceRecognition false');
  assert.match(rule, /identified:\s*true/);
  assert.match(rule, /ratio:\s*true/);

  const setup = readFileSync(new URL('./ZoneSetup.jsx', import.meta.url), 'utf8');
  assert.match(setup, /privacyFaceGate/, 'the save must compute what the mode would change');
  assert.match(setup, /faceRecognition: .*\.to/, 'and write that answer to the camera');
});

/* ─────────────── what the save notice is allowed to claim ──────────────── */

test('the save notice never says the access mode stayed in the browser', () => {
  // THE DEFECT. The sentence was typed out in ZoneSetup.jsx and read
  // "behaviour, access mode and whitelist are held on this browser". Access
  // mode and the whitelist are the two fields that decide whether the zone
  // alarms at all, and toApi sends BOTH on every save. Telling an operator
  // their lock never left the browser sends them looking for a second place
  // to arm it, and there is none.
  const text = savedSummary();
  assert.doesNotMatch(text, /access mode[^.]*held on this browser/i);
  assert.doesNotMatch(text, /whitelist/i);
  // It names the access rules as something that DID reach the server.
  assert.match(text, /access rules/);
  const [armed] = text.split('Still held on this browser only:');
  assert.match(armed, /access rules/);
});

test('the notice is derived, so it cannot drift from the table again', () => {
  // Every ENFORCED section is named in the first half and no STORED_ONLY one
  // is, whatever the table says today. This is the property that makes the
  // sentence safe to leave alone when a section changes status.
  const text = savedSummary();
  const [armed, browser = ''] = text.split('Still held on this browser only:');
  for (const s of RULE_SECTIONS.filter((x) => x.status === STORED_ONLY)) {
    assert.doesNotMatch(armed, new RegExp(s.id === 'schedule' ? 'off-hours lock' : s.id));
  }
  assert.match(browser, /off-hours lock/);
  assert.match(browser, /no service reads them yet/);
});

test('promoting a section moves it across with nobody editing the string', () => {
  // The drift guard, proven rather than asserted: feed the function a table
  // where the schedule is enforced and the sentence has to follow.
  const promoted = RULE_SECTIONS.map((s) => (
    s.id === 'schedule' ? { ...s, status: ENFORCED } : s
  ));
  const text = savedSummary(promoted);
  const [armed] = text.split('Still held on this browser only:');
  assert.match(armed, /off-hours lock/);
});

test('a table with nothing stored-only drops the second clause entirely', () => {
  // "and nothing is held on this browser" is noise on a save that went
  // perfectly, so the clause is absent rather than empty.
  const allEnforced = RULE_SECTIONS.map((s) => ({ ...s, status: ENFORCED }));
  const text = savedSummary(allEnforced);
  assert.doesNotMatch(text, /held on this browser/i);
  assert.match(text, /^Zone saved\./);
});

test('the typed sentence is gone from ZoneSetup.jsx', () => {
  // Non-vacuous: if someone re-types it beside the component, the derivation
  // is pointless and this fails.
  const src = readFileSync(new URL('./ZoneSetup.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /held on this browser/);
  assert.match(src, /savedText=\{savedSummary\(\)\}/);
});

test('the save notice does not claim the intrusion engine reads the privacy mode', () => {
  // THE SAME DEFECT IN THE OTHER DIRECTION. The sentence once said the access
  // mode stayed in the browser when it did not; marking identity enforced
  // without splitting the clause would have it say the engine reads the
  // privacy mode, which it does not -- the CAMERA does. An operator told the
  // wrong place goes looking there when a room is still matching faces.
  const text = savedSummary();
  assert.match(text, /privacy mode reached the cameras/);
  assert.doesNotMatch(
    text,
    /privacy mode[^.]*intrusion engine/,
    'the engine has no idea this setting exists',
  );
  // And it still says what the engine DOES read.
  assert.match(text, /capacity and access rules reached the server/);
});

test('a save with nothing left in the browser drops that clause entirely', () => {
  const text = savedSummary(RULE_SECTIONS.filter((s) => s.status === ENFORCED));
  assert.doesNotMatch(text, /held on this browser/);
  assert.match(text, /privacy mode reached the cameras/);
});
