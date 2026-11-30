/**
 * The Fix link, end to end: from the words in the rail to the switch that
 * clears them.
 *
 * "By zone" diagnoses a zone that is not working and offers ONE link to put it
 * right (zone-rows.js `blockedBy`, rendered by ZoneRail.jsx). That link crosses
 * four modules and two pages:
 *
 *   zone-rows.js     decides there is a problem, and NAMES THE CAMERA
 *   aiCamera.js      turns that camera id into /camera-setup?tab=ai-detection
 *   CameraSetup.jsx  opens the AI Detection tab, which matches ?camera= on the
 *                    registry row's `id`
 *   AiSetupDrawer    shows the control -- "Start AI" in the footer, or the
 *                    "Catch people with no visible face" row -- from
 *                    aiCamera.js `cameraFeatures`
 *
 * Every one of those is tested on its own and the whole was tested nowhere, so
 * the one failure the operator actually meets had no test at all: A FIX LINK
 * THAT LANDS ON A PANEL WITH NOTHING TO CHANGE. It is not hypothetical --
 * `blockedBy` faulted cameras whose panel hides the body-detection switch (see
 * "a camera the zone is not armed on", below), and the arrival looks like a
 * working link to a page that simply does not mention the problem.
 *
 * So these tests walk the chain in both directions:
 *
 *   forwards   a broken zone -> the diagnosis -> the link -> the panel offers
 *              a control -> the control's payload -> the row clears
 *   as a rule  for EVERY diagnosis that carries a cameraId, the panel that
 *              link opens must offer something that changes it. A reason added
 *              later with no control behind it fails here rather than shipping.
 *
 * The JSX cannot be loaded under `node --test`, so the panel is modelled by the
 * two pure functions it renders from -- the same ones AiSetupDrawer calls, in
 * the same order, with the same arguments (`panelFor` below says where each
 * line comes from). What a React test would add is that the markup draws them;
 * what matters here, and what broke, is whether there is anything to draw.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zoneRows } from './zone-rows.js';
import {
  aiSetupPath, buildEnablePayload, visibleFeatures,
} from '../../../core/services/aiCamera.js';
import {
  bodyProducing, enableBodyDetection, faceProducing, hasProducer,
} from '../../../core/services/zoneDetector.js';

const BOX = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];
const DAY = new Date('2026-11-30T12:00:00+05:30');
const FULL = { headcount: true, restricted_zone: true };

/** A no-entry zone on one camera: the shape the rail diagnoses. */
const ZONE = {
  vault: {
    id: 'vault',
    name: 'Vault',
    cameras: ['m7'],
    boundaries: { m7: BOX },
    access: { mode: 'lockout' },
    maxCapacity: 0,
  },
};

/**
 * A registry row as `GET /ai/cameras` returns it (serializeAiCamera).
 *
 * `id` is the AI camera id -- what the fix link carries and what the AI
 * Detection tab matches `?camera=` against -- and is deliberately NOT the
 * monitor id the registry is keyed by. `restrictedZones.armed` is the server's
 * count of armed zones on this camera, which is what both the rail and the
 * panel read to decide whether a zone-body control means anything here.
 */
const camera = (over = {}) => ({
  id: 'cam-7',
  monitorId: 'm7',
  name: 'Vault door',
  restrictedZones: { armed: 1 },
  ...over,
  ai: {
    enabled: true, mode: 'continuous', faceRecognition: true, zoneBodyDetection: false, ...over.ai,
  },
});

/** AI on, no face, no body: nothing is detecting people. */
const blind = (over = {}) => camera({ ...over, ai: { faceRecognition: false, ...over.ai } });
/** The master switch off. */
const aiOff = (over = {}) => camera({ ...over, ai: { enabled: false, mode: 'off', ...over.ai } });

/** The rail's row for the zone, given the registry. */
const railRow = (byMon, saved = ZONE) => zoneRows({
  saved, regionZones: [], at: DAY, camByMonitor: byMon, plan: FULL,
}).find((z) => z.id === Object.keys(saved)[0]);

/**
 * What the panel the fix link opens can actually change on this camera.
 *
 * Mirrors AiSetupDrawer.jsx, line for line:
 *
 *   `on`         the footer: `camera.ai?.enabled === true` picks "Save" or
 *                "Start AI", so `!on` IS the master-switch control
 *   `rows`       `visibleFeatures` over the camera with AI forced on and the
 *                DRAFT's face flag (draftFromCamera reads
 *                `ai.faceRecognition !== false`)
*   `bodyForced` `rows.some((f) => f.flag === 'zoneBodyDetection' && f.forced)`
 *   `save()`     what the footer button sends: buildEnablePayload with the
 *                draft, plus zoneBodyDetection when the row shows as Required.
 *                `save({ zoneBodyDetection: true })` is the operator ticking
 *                that row themselves, which is what it is when it is a switch
 *                rather than Required.
 */
function panelFor(row) {
  const asIfOn = { ...row, ai: { ...row.ai, enabled: true } };
  const draftFace = row?.ai?.faceRecognition !== false;
  const rows = visibleFeatures({ ...asIfOn, ai: { ...asIfOn.ai, faceRecognition: draftFace } });
  const bodyRow = rows.find((f) => f.flag === 'zoneBodyDetection') || null;
  const bodyForced = Boolean(bodyRow?.forced);
  const panel = {
    // The footer's one button. On a camera whose AI is off it reads "Start AI".
    canStartAi: row?.ai?.enabled !== true,
    rows,
    bodyRow,
    bodyForced,
    save: (extra = {}) => buildEnablePayload(row, {
      faceRecognition: draftFace,
      ...(bodyForced ? { zoneBodyDetection: true } : null),
      ...extra,
    }),
  };
  // Every save this panel can produce without the operator leaving it: the
  // button alone, and -- when the body row is a switch they can reach -- the
  // button with that switch ticked.
  panel.actions = [panel.save(), ...(bodyRow && !bodyForced ? [panel.save({ zoneBodyDetection: true })] : [])];
  return panel;
}

/** The row as it comes back from the registry after the panel's save. */
const afterSave = (row, payload) => ({ ...row, ai: { ...row.ai, ...payload } });

/* ───────────────────────── no-eyes, end to end ─────────────────────────── */

test('no-eyes: the link lands on the switch that clears it, and the row clears', async () => {
  const byMon = { m7: blind() };

  // 1. The rail says what is wrong and names the camera.
  const diagnosed = railRow(byMon);
  assert.equal(diagnosed.blocked.code, 'no-eyes');
  assert.equal(diagnosed.blocked.label, 'Nothing is detecting here');
  assert.equal(diagnosed.blocked.cameraId, 'cam-7');

  // 2. The link is the AI Detection tab, opened on that camera. The id is the
  //    registry row's own `id`, which is what AiDetectionSetup matches
  //    `?camera=` against -- not the monitor id the registry is keyed by.
  const href = aiSetupPath(diagnosed.blocked.cameraId);
  assert.equal(href, '/camera-setup?tab=ai-detection&camera=cam-7');
  const params = new URLSearchParams(href.split('?')[1]);
  assert.equal(params.get('tab'), 'ai-detection');
  assert.equal(params.get('camera'), byMon.m7.id);
  assert.notEqual(params.get('camera'), byMon.m7.monitorId);

  // 3. The panel offers the control. Not hidden -- `needsZone` hides this row
  //    on a camera with no zone, and this camera carries one.
  const panel = panelFor(byMon.m7);
  assert.ok(panel.bodyRow, 'the body-detection row must be on the panel');
  assert.equal(panel.bodyRow.label, 'Catch people with no visible face');
  assert.equal(panel.bodyRow.hidden, false);
  // Forced rather than merely offered: with face recognition off there is no
  // other producer, so the panel shows it as Required and says why.
  assert.equal(panel.bodyForced, true);
  assert.match(panel.bodyRow.forcedReason, /nothing else\s+detects people/i);

  // 4. Pressing Save sends the flag on -- and does NOT start face recognition,
  //    which would spend a licence nobody asked for.
  const payload = panel.save();
  assert.equal(payload.zoneBodyDetection, true);
  assert.equal(payload.faceRecognition, false);
  assert.equal(payload.enabled, true);

  // 5. With that saved, the camera produces boxes and the row clears.
  const fixed = afterSave(byMon.m7, payload);
  assert.equal(bodyProducing(fixed), true);
  assert.equal(hasProducer(fixed), true);
  assert.equal(railRow({ m7: fixed }).blocked, null);
});

test('no-eyes: the zone editor’s own switch turns the same flag on', async () => {
  // The other way in. ZoneSetup's access step calls enableBodyDetection
  // directly instead of sending the operator to Camera Setup, so it has to end
  // in the same state -- or the two routes to one fix disagree.
  const row = blind();
  const sent = [];
  const res = await enableBodyDetection({
    row,
    buildPayload: buildEnablePayload,
    enableCamera: async (id, payload) => { sent.push([id, payload]); return { reconcile: { ok: true } }; },
  });

  assert.equal(res.status, 'turned-on');
  assert.match(res.note, /Body detection is on/);
  assert.deepEqual(sent.map(([id]) => id), ['cam-7']);
  const [, payload] = sent[0];
  assert.equal(payload.zoneBodyDetection, true);
  // Face recognition stays OFF: this switch promises body detection and
  // nothing else. Absent used to mean ON, which spent a face licence.
  assert.equal(payload.faceRecognition, false);
  assert.equal(payload.enabled, true);

  // And the row clears, exactly as it does through the panel.
  assert.equal(railRow({ m7: afterSave(row, payload) }).blocked, null);
});

test('no-eyes: a camera already producing is not asked again', async () => {
  const already = camera({ ai: { faceRecognition: false, zoneBodyDetection: true } });
  assert.equal(railRow({ m7: already }).blocked, null);
  const calls = [];
  const res = await enableBodyDetection({
    row: already,
    buildPayload: buildEnablePayload,
    enableCamera: async (...a) => { calls.push(a); return {}; },
  });
  assert.equal(res.status, 'already-on');
  assert.deepEqual(calls, []);
});

/* ────────────────────────── ai-off, end to end ─────────────────────────── */

test('ai-off: the link lands on Start AI, and the row clears', () => {
  const byMon = { m7: aiOff() };

  const diagnosed = railRow(byMon);
  assert.equal(diagnosed.blocked.code, 'ai-off');
  assert.equal(diagnosed.blocked.label, 'AI is off');
  assert.equal(diagnosed.blocked.cameraId, 'cam-7');
  assert.equal(aiSetupPath(diagnosed.blocked.cameraId), '/camera-setup?tab=ai-detection&camera=cam-7');

  // The panel's footer is the control here: one button, reading "Start AI"
  // because this camera's master switch is off.
  const panel = panelFor(byMon.m7);
  assert.equal(panel.canStartAi, true);
  const payload = panel.save();
  assert.equal(payload.enabled, true);
  assert.equal(payload.mode, 'continuous');
  // Stated, never inferred: this camera had faces on, so it keeps them.
  assert.equal(payload.faceRecognition, true);

  const fixed = afterSave(byMon.m7, payload);
  assert.equal(faceProducing(fixed), true);
  assert.equal(railRow({ m7: fixed }).blocked, null);
});

test('ai-off on an anonymous camera: the panel carries the second half of the fix', () => {
  // AI off is reported FIRST, because it is the thing in the way -- but this
  // camera also has face recognition off, so switching the master on does not
  // invent a producer. The panel has to carry both, or the operator clears one
  // sentence and is handed another.
  const row = aiOff({ ai: { faceRecognition: false } });
  assert.equal(railRow({ m7: row }).blocked.code, 'ai-off');

  const panel = panelFor(row);
  // The body row is on the panel as a SWITCH, not as Required: `forced` reads
  // the camera's stored state, and a camera parked at mode 'off' is not yet
  // the anonymous-and-running case. So the operator can reach it, and ticking
  // it with Start AI clears both at once.
  assert.ok(panel.bodyRow);
  assert.equal(panel.bodyForced, false);
  assert.equal(railRow({ m7: afterSave(row, panel.save({ zoneBodyDetection: true })) }).blocked, null);

  // Start AI on its own leaves the zone with no producer -- and the rail says
  // so, instead of showing a tick. (The server does not leave it there either:
  // resolveZoneBodyFlag forces the flag on for a camera with an armed zone and
  // returns a notice, which is why the drawer keeps `notices` on screen. This
  // is the state the client would otherwise believe it had.)
  const masterOnly = afterSave(row, panel.save());
  assert.equal(railRow({ m7: masterOnly }).blocked.code, 'no-eyes');
  // And that next sentence has its own working link, on the same camera.
  assert.equal(railRow({ m7: masterOnly }).blocked.cameraId, 'cam-7');
  assert.equal(panelFor(masterOnly).bodyForced, true);
});

/* ─────────────── The rule: no link without a control ──────────────────── */

test('every fix link the rail offers opens a panel with something to change', () => {
  // THE GUARD. A reason added to blockedBy with a cameraId but no control
  // behind it fails here, which is the failure an operator meets: a link that
  // works, a page that loads, and nothing on it about the problem.
  const cases = [
    ['ai-off', { m7: aiOff() }, ZONE],
    ['ai-off, anonymous', { m7: aiOff({ ai: { faceRecognition: false } }) }, ZONE],
    ['ai-off, parked at mode off', { m7: camera({ ai: { mode: 'off' } }) }, ZONE],
    ['no-eyes', { m7: blind() }, ZONE],
    ['no-eyes, several zones on the camera', { m7: blind({ restrictedZones: { armed: 3 } }) }, ZONE],
    // A counting zone: only the master switch can block it, never a detector.
    ['counting zone, ai off', { m7: aiOff() }, {
      lobby: { id: 'lobby', name: 'Lobby', cameras: ['m7'], boundaries: { m7: BOX } },
    }],
  ];

  for (const [what, byMon, saved] of cases) {
    const row = railRow(byMon, saved);
    assert.ok(row.blocked, `${what}: expected a diagnosis`);
    assert.ok(row.blocked.cameraId, `${what}: expected a camera to fix`);

    // The link resolves to the AI Detection tab on the named camera...
    const params = new URLSearchParams(aiSetupPath(row.blocked.cameraId).split('?')[1]);
    assert.equal(params.get('tab'), 'ai-detection', what);
    assert.equal(params.get('camera'), byMon.m7.id, what);

    // ...and that panel offers a control which clears it. Any one of the saves
    // the panel can produce will do: the footer button, or the button with the
    // body row ticked where that row is a switch the operator can reach.
    const panel = panelFor(byMon.m7);
    assert.ok(
      panel.canStartAi || panel.bodyRow,
      `${what}: the panel offers nothing that would change this`,
    );
    const cleared = panel.actions.some(
      (payload) => railRow({ m7: afterSave(byMon.m7, payload) }, saved).blocked === null,
    );
    assert.ok(cleared, `${what}: nothing the panel can save clears the row`);
  }
});

test('a camera the zone is not armed on is given no diagnosis and no dead link', () => {
  // The case the guard above was written for, and the one that was shipping.
  //
  // A zone drawn on two views is ONE row in /restricted-zones, stored against
  // `cameras[0]`, so the second camera reports `armed: 0`. The panel hides the
  // body-detection row there -- correctly, a toggle that saves and changes
  // nothing is worse than no toggle -- so faulting that camera produced a Fix
  // link to a page that does not mention detectors at all.
  const saved = {
    pair: {
      id: 'pair', name: 'Vault', cameras: ['m7', 'm8'], boundaries: { m7: BOX, m8: BOX },
      access: { mode: 'lockout' },
    },
  };
  const second = blind({ id: 'cam-8', monitorId: 'm8', name: 'Vault inner', restrictedZones: { armed: 0 } });

  // The panel really does offer nothing for it: that is why no link is offered.
  const panel = panelFor(second);
  assert.equal(panel.bodyRow, null);
  assert.equal(panel.bodyForced, false);
  assert.equal(panel.canStartAi, false);

  const row = zoneRows({
    saved, regionZones: [], at: DAY, plan: FULL,
    camByMonitor: { m7: camera(), m8: second },
  })[0];
  assert.equal(row.blocked, null);

  // The camera that DOES carry the zone is still diagnosed, with a link that
  // works -- the rail stays useful, it just stops pointing at the wrong view.
  const onCarrier = zoneRows({
    saved, regionZones: [], at: DAY, plan: FULL,
    camByMonitor: { m7: blind(), m8: second },
  })[0];
  assert.equal(onCarrier.blocked.code, 'no-eyes');
  assert.equal(onCarrier.blocked.cameraId, 'cam-7');
  assert.ok(panelFor(blind()).bodyForced);
  assert.equal(railRow({ m7: afterSave(blind(), panelFor(blind()).save()) }, saved).blocked, null);
});

test('a plan block is the one diagnosis with no link, on purpose', () => {
  // The rule has an exception and it is the right way round: when there is
  // nothing to switch on, there is no link either. This is what the whole
  // chain is for -- a button that cannot work is worse than a sentence.
  const row = railRow({ m7: blind() }, ZONE);
  assert.ok(row.blocked.cameraId);

  const gated = zoneRows({
    saved: ZONE, regionZones: [], at: DAY, camByMonitor: { m7: blind() },
    plan: { headcount: true, restricted_zone: false },
  })[0];
  assert.equal(gated.blocked.code, 'plan');
  assert.equal(gated.blocked.cameraId, null);
});
