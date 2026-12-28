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

import {
  COUNTING_ONLY_LABEL, FACES_ONLY_LABEL, PAUSED_LABEL, accessStepPath, zoneRows,
} from './zone-rows.js';
// The resume, asked through the same two functions the save path uses, so
// what this test calls "the fix" cannot drift from what the server is told.
import { isPaused, pauseFromApi, pauseToApi } from './zone-pause.js';
import { ACCESS_MODE_BY_ID, SELECTABLE_ACCESS_MODES, alarmsOnEntry } from './access-data.js';
import { GUARD, accessForKind } from './zone-kind.js';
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
  // THIS fault is gone, which is the whole claim of this test. What is left
  // is a DIFFERENT fault: switching the master on does not hand the camera to
  // zone-guard, so the zone still catches nobody and still says so. Asserted
  // by name rather than as a blanket null, for the reason this file keeps
  // arriving at -- "this fault is cleared" and "the row says nothing" are
  // different claims, and only the first one is what Start AI promises.
  const after = railRow({ m7: fixed }).blocked;
  assert.notEqual(after?.code, 'ai-off');
  assert.equal(after?.code, 'faces-only');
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

/* ──────────────── counting-only, end to end ────────────────────────────── */

/**
 * The quietest failure this page has had, and the only one with no fault in it.
 *
 * A zone in counting mode is CORRECT: the server stored it, the camera counts,
 * every check above passes. What it does not do is raise an entry alert --
 * `defaultAccess()` returns `mode: 'public'`, and the engine takes its
 * `zone.alertOnEntry === false` exit -- and nothing on the screen said so, so
 * an operator waited three days for breaches that could not arrive.
 *
 * The link therefore goes somewhere new: not Camera Setup, which holds nothing
 * that changes what a zone alarms on, but the zone's own access step. The same
 * rule applies to it -- it has to land ON the control -- so the whole chain is
 * walked here as the other two are.
 */

/** A counting zone with no limit: it alerts on nothing at all. */
const NO_LIMIT = {
  lobby: {
    id: 'lobby', name: 'Lobby', cameras: ['m7'], boundaries: { m7: BOX },
    profile: 'workplace', access: { mode: 'public' },
  },
};

/** The same zone, plainly meant to count: a profile and a real limit. */
const COUNTS = {
  lobby: {
    ...NO_LIMIT.lobby, maxCapacity: 60,
  },
};

test('counting-only: the link lands on the access step, which holds the mode', () => {
  // 1. The rail says what the zone does, and names the ZONE rather than a
  //    camera: no camera's panel changes what a zone alarms on.
  const row = railRow({ m7: camera() }, NO_LIMIT);
  assert.equal(row.blocked.code, 'counting-only');
  assert.equal(row.blocked.label, COUNTING_ONLY_LABEL);
  assert.match(row.blocked.label, /never raise an entry alert/);
  assert.equal(row.blocked.cameraId, null);
  assert.equal(row.blocked.zoneId, 'lobby');

  // 2. It is an ADVISORY, which is how the rail knows to keep the ordinary
  //    icon and the grey line. The zone works; a wrench would say otherwise.
  assert.equal(row.blocked.advisory, true);

  // 3. The link opens that zone AND its access section. `?rules=access` is
  //    the half that matters: without it the drawer lands shut and the
  //    section collapsed inside it, which is a dead fix link wearing a
  //    working one's clothes.
  const href = accessStepPath(row.blocked.zoneId);
  assert.equal(href, '/occupancy/zone-setup?zone=lobby&rules=access');
  const params = new URLSearchParams(href.split('?')[1]);
  assert.equal(params.get('zone'), 'lobby');
  assert.equal(params.get('rules'), 'access');

  // 4. The step that link opens really does hold the control. RuleSections'
  //    'access' section renders StepAccess over SELECTABLE_ACCESS_MODES, so
  //    the operator arrives at a chooser with a mode in it that ALARMS --
  //    which is the thing they came to switch on.
  const arming = SELECTABLE_ACCESS_MODES.filter((m) => alarmsOnEntry({ access: { mode: m.id } }));
  assert.ok(arming.length, 'the access step must offer a mode that alarms');
  assert.ok(arming.some((m) => m.id === 'lockout'));
});

test('counting-only: choosing an arming mode clears the row', () => {
  // The fix, applied: the same record with the mode the access step sets.
  const fixed = {
    lobby: { ...NO_LIMIT.lobby, access: accessForKind(GUARD), maxCapacity: 0 },
  };
  const row = railRow({ m7: camera() }, fixed);
  // The counting-only line is gone, which is the fix being tested. The
  // faces-only FAULT takes its place -- the zone has just been armed on a
  // camera zone-guard is not watching, so it is now a different and worse
  // problem rather than the same one.
  assert.notEqual(row.blocked?.code, 'counting-only');
  assert.equal(row.blocked?.code, 'faces-only');
  // And it reads as a no-entry zone everywhere else on the row too.
  assert.equal(row.restricted, true);
  assert.equal(row.subtitle, ACCESS_MODE_BY_ID.lockout.label);
});

test('counting-only: a zone plainly meant to count stays SILENT', () => {
  // THE CASE THAT MUST NOT FIRE. Most zones on this page are counting areas
  // and are right to be. A line on every one of them is noise, and noise on
  // this rail is how the next real fault goes unread -- which is the same
  // failure as the silence, one step along.
  assert.equal(railRow({ m7: camera() }, COUNTS).blocked, null);
  // Nor does it appear on a zone that already alarms. Asserted on the CODE
  // rather than on silence: that zone has its own advisory about its
  // detector, and this test is about the counting-only line alone.
  assert.notEqual(railRow({ m7: camera() }, ZONE).blocked?.code, 'counting-only');
});

test('counting-only: a real fault outranks it', () => {
  // Both are true of this zone: its camera's AI is off AND it would never
  // alarm. Only one is worth saying, and it is the one with a switch behind
  // it -- a zone whose camera is off has a worse problem than the kind of
  // alert it would raise if it ran.
  const row = railRow({ m7: aiOff() }, NO_LIMIT);
  assert.equal(row.blocked.code, 'ai-off');
  assert.equal(row.blocked.cameraId, 'cam-7');
  assert.notEqual(row.blocked.advisory, true);

  // A plan block outranks it too: there is nothing to switch on at all.
  const unplanned = zoneRows({
    saved: NO_LIMIT, regionZones: [], at: DAY, camByMonitor: { m7: camera() },
    plan: { headcount: false, restricted_zone: true },
  })[0];
  assert.equal(unplanned.blocked.code, 'plan');
});

test('counting-only: the guard intent is the other signal, and it is live', () => {
  // The case `?for=guard` cannot fix by seeding. The link SEEDS a new zone
  // into lockout (zone-kind.js), but a zone already stored as a counting area
  // must keep its own mode when opened -- so arriving at one through the
  // Restricted zone link is a mismatch that can only be reported.
  //
  // COUNTS has a profile and a real limit, so the capacity signal is silent
  // on it. The intent is the only thing that speaks.
  const quiet = zoneRows({
    saved: COUNTS, regionZones: [], at: DAY, camByMonitor: { m7: camera() }, plan: FULL,
  })[0];
  assert.equal(quiet.blocked, null);

  const asked = zoneRows({
    saved: COUNTS, regionZones: [], at: DAY, camByMonitor: { m7: camera() }, plan: FULL,
    guardIntent: 'lobby',
  })[0];
  assert.equal(asked.blocked.code, 'counting-only');
  assert.equal(asked.blocked.zoneId, 'lobby');

  // It names ONE zone, not every row: the intent was stated about the zone
  // `?zone=` points at, and saying it everywhere would be the noise the
  // narrowing exists to avoid.
  const other = zoneRows({
    saved: { ...COUNTS, hall: { id: 'hall', name: 'Hall', cameras: ['m7'], maxCapacity: 30 } },
    regionZones: [], at: DAY, camByMonitor: { m7: camera() }, plan: FULL, guardIntent: 'lobby',
  });
  assert.equal(other.find((z) => z.id === 'lobby').blocked.code, 'counting-only');
  assert.equal(other.find((z) => z.id === 'hall').blocked, null);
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
    // Given a real capacity, because that is what a counting area has -- and
    // because a counting zone with NO limit now carries an advisory of its own
    // (zone-rows' countingOnly), which would muddle what this case is about.
    ['counting zone, ai off', { m7: aiOff() }, {
      lobby: {
        id: 'lobby', name: 'Lobby', cameras: ['m7'], boundaries: { m7: BOX },
        profile: 'workplace', maxCapacity: 60,
      },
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
    // CLEARED means the camera fault is gone, not that the row fell silent.
    //
    // This read `blocked === null`, which conflated the two -- and the rail now
    // has a diagnosis that is not a camera fault at all: "Counting only" is
    // advice about what a WORKING zone does, carries no cameraId, and sends the
    // operator to the zone's own access step. A panel in Camera Setup is not
    // supposed to clear it, so requiring silence here would fail this rule for
    // a link that is not its subject.
    //
    // The guard is unweakened: it still asserts that every cameraId-carrying
    // reason is answered by something on the panel that link opens. What it no
    // longer does is demand the row say nothing else afterwards.
    const stillFaulted = (payload) => {
      const after = railRow({ m7: afterSave(byMon.m7, payload) }, saved).blocked;
      return Boolean(after && !after.advisory);
    };
    const cleared = panel.actions.some((payload) => !stillFaulted(payload));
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
  // THE GUARD: m8 is never named and never linked. Asserted on WHO is blamed
  // rather than on the row being empty -- m7 does carry an advisory, because
  // it detects by face alone, and a blanket null would have passed only for
  // as long as the carrier happened to be perfectly healthy.
  assert.notEqual(row.blocked?.cameraId, 'cam-8');
  assert.notEqual(row.blocked?.code, 'no-eyes');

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

/* ─────────── faces-only: a lockout zone-guard was never given ──────────── */

test('faces-only: a lockout on a camera zone-guard is not watching says so', () => {
  // THE STATE THAT COST THIS WHOLE CHAPTER. zoneGuardCameras() filters its
  // camera list on `bodyProducerOn`, which is `aiOn(ai) && flag(ai,
  // 'zoneBodyDetection')` -- and that flag is ABSENT by default. A camera
  // without it is never handed to the detector, so the zone catches nobody.
  const row = railRow({ m7: camera() }, ZONE);
  assert.equal(row.blocked.code, 'faces-only');
  assert.equal(row.blocked.label, FACES_ONLY_LABEL);
});

test('faces-only: it is a FAULT, not an advisory', () => {
  // The load-bearing assertion of this change, and the whole of the defect:
  // this shipped with `advisory: true`, which the rail reads to choose the
  // ordinary icon over the wrench and to leave the green tick in place. A
  // zone that catches nobody looked exactly like one that works.
  const row = railRow({ m7: camera() }, ZONE);
  assert.notEqual(row.blocked.advisory, true);
});

test('faces-only: the label names what the operator can act on, not the plumbing', () => {
  // It names the FACE, not the detector. "The zone detector is not watching
  // this camera" is true today and stops being the useful truth the moment
  // the overlay decoder lands: armedMonitorIds() selects on `enabled` alone,
  // so the face service is already told to post frames here, and once those
  // carry boxes the zone fires -- for readable faces. What is left then is
  // exactly this sentence.
  const row = railRow({ m7: camera() }, ZONE);
  assert.match(row.blocked.label, /turned away/);
});

test('faces-only: the link lands on the camera panel that holds the switch', () => {
  // The no-dead-links rule (c6e41d4): the diagnosis names the THING to fix,
  // and the page that link opens must contain the control that clears it.
  const row = railRow({ m7: camera() }, ZONE);
  assert.equal(row.blocked.cameraId, 'cam-7');
  assert.equal(row.blocked.zoneId, null);
  assert.equal(aiSetupPath(row.blocked.cameraId), '/camera-setup?tab=ai-detection&camera=cam-7');

  // And the panel really does offer it: the body row is present and is a
  // switch the operator can turn on, not a locked "Required".
  const panel = panelFor(camera());
  assert.ok(panel.bodyRow);
  assert.equal(panel.bodyForced, false);
});

test('faces-only: switching body detection on clears it', () => {
  // The fix, applied. If this did not clear, the link would be advice
  // dressed as a fix -- the exact thing the rule above forbids.
  const withBody = camera({ ai: { zoneBodyDetection: true } });
  assert.equal(railRow({ m7: withBody }, ZONE).blocked, null);
});

test('faces-only: silent where it does not apply', () => {
  // A COUNTING zone. It does not alarm at all, so what its detector can see
  // is not the thing worth saying -- the counting-only line is.
  assert.notEqual(railRow({ m7: camera() }, COUNTS).blocked?.code, 'faces-only');

  // A camera with NO producer is a fault, and the fault outranks the advice.
  assert.equal(railRow({ m7: blind() }, ZONE).blocked.code, 'no-eyes');

  // AI off outranks it too: nothing detects anything here, by the operator's
  // own instruction.
  assert.equal(railRow({ m7: aiOff() }, ZONE).blocked.code, 'ai-off');
});

test('faces-only: an allow-list zone is never advised to use zone-guard', () => {
  // A CORRECTNESS GUARD, not a narrowing. zone-guard boxes carry no name,
  // ever, so the engine cannot excuse an authorised person: switching it on
  // for an allow-list zone makes approved staff raise breaches like
  // intruders (zoneProducer.service.js). Advising it there would be advice
  // that breaks the zone.
  //
  // The mode is not selectable today, which is exactly why this is pinned:
  // the rule must not be right only by accident of what the UI offers.
  const allowList = {
    vault: { ...ZONE.vault, access: { mode: 'restricted', roles: ['security'] } },
  };
  const row = railRow({ m7: camera() }, allowList);
  assert.equal(alarmsOnEntry(allowList.vault), true, 'the premise: this zone does alarm');
  assert.notEqual(row.blocked?.code, 'faces-only');
});

/* ───────── paused: the only reason whose control is on the row ─────────── */

/**
 * A zone an operator stood down, which is a new way to reach the state this
 * whole chapter is about: a zone that is quiet and does not say why.
 *
 * It is the one diagnosis with NO PAGE BEHIND IT, and that is not a gap in
 * the rule from c6e41d4 -- it is the rule taken to its end. Camera Setup does
 * not resume a zone and neither does the rules drawer; the switch is the
 * Resume item on this very row. So the rail renders the control instead of a
 * link to it, and what these tests check is that the reason names no page it
 * cannot deliver, and that the control really does clear the row.
 */
const PAUSED = { vault: { ...ZONE.vault, enabled: false } };
/** The same camera with nothing else wrong with it: body detection opted in. */
const healthy = () => camera({ ai: { zoneBodyDetection: true } });

test('paused: the row says so, and says it instead of what a working zone would be told', () => {
  const row = railRow({ m7: healthy() }, PAUSED);
  assert.equal(row.blocked.code, 'paused');
  assert.equal(row.blocked.label, PAUSED_LABEL);
  assert.match(row.blocked.label, /not guarding/);
  assert.equal(row.paused, true);
  // The subtitle carries it too, ahead of the mode: the line and the label
  // are read at different distances, and the mode alone reads as a zone that
  // is working.
  assert.match(row.subtitle, /^Paused · /);
});

test('paused: no link, because no page resumes a zone', () => {
  const row = railRow({ m7: healthy() }, PAUSED);
  // No camera: a Fix into Camera Setup would open a panel that cannot change
  // this, which is the dead link this file exists to prevent.
  assert.equal(row.blocked.cameraId, null);
  // It names the ZONE, as counting-only does -- but the rail must not reuse
  // counting-only's href for it: that link opens the access step, which holds
  // the MODE and nothing about the pause.
  assert.equal(row.blocked.zoneId, 'vault');
  assert.equal(accessStepPath('vault'), '/occupancy/zone-setup?zone=vault&rules=access');
  assert.notEqual(row.blocked.code, 'counting-only');
});

test('paused: the control on the row clears it, and sends what the server reads', () => {
  // The fix, applied -- through the mapper, not through a literal. Resuming
  // sends `enabled: true`; the row that comes back is read by the same
  // function every sync uses.
  const resumed = { vault: { ...PAUSED.vault, ...pauseFromApi({ enabled: true }) } };
  assert.equal(isPaused(resumed.vault), false);
  assert.equal(railRow({ m7: healthy() }, resumed).blocked, null);
  // And a later save of that zone states what it now knows, so the resume is
  // not undone by the next edit.
  assert.deepEqual(pauseToApi({ ...resumed.vault, zoneId: 'z-1' }), { enabled: true });
});

test('paused: it is not a fault, and no camera is blamed for it', () => {
  const row = railRow({ m7: healthy() }, PAUSED);
  // `advisory` is what keeps the wrench off the row: nothing is broken, and
  // the operator did this on purpose. It is still said, because a silent
  // paused zone is the defect, not the label.
  assert.equal(row.blocked.advisory, true);
  assert.equal(row.broken, null);
  assert.equal(row.configured, true);

  // Even where the camera has a real fault of its own, the pause is what is
  // reported: it is why the zone is quiet NOW. The camera's sentence is not
  // lost -- the server refuses the resume with it.
  for (const byMon of [{ m7: blind() }, { m7: aiOff() }, { m7: camera() }]) {
    const paused = railRow(byMon, PAUSED);
    assert.equal(paused.blocked.code, 'paused');
    assert.equal(paused.blocked.cameraId, null);
  }
});

test('paused: a live zone is diagnosed exactly as it was', () => {
  // THE REGRESSION GUARD. Every case above this chapter, re-run with the flag
  // present and true, and with it absent as every zone saved before it is --
  // both must read as they always did.
  const cases = [
    [{ m7: blind() }, 'no-eyes'],
    [{ m7: aiOff() }, 'ai-off'],
    [{ m7: camera() }, 'faces-only'],
    [{ m7: healthy() }, undefined],
  ];
  for (const [byMon, code] of cases) {
    const absent = railRow(byMon, ZONE);
    const stated = railRow(byMon, { vault: { ...ZONE.vault, enabled: true } });
    assert.equal(absent.blocked?.code, code);
    assert.equal(stated.blocked?.code, code);
    assert.equal(absent.paused, false);
    assert.equal(stated.paused, false);
    assert.equal(stated.subtitle, absent.subtitle);
  }
  // And the counting zone, which the pause does not apply to at all: the flag
  // off changes neither its line nor its subtitle, because `enabled` does not
  // decide whether a camera counts heads.
  const offCounting = { lobby: { ...NO_LIMIT.lobby, enabled: false } };
  assert.equal(railRow({ m7: camera() }, offCounting).blocked.code, 'counting-only');
  assert.equal(railRow({ m7: camera() }, offCounting).paused, false);
  assert.equal(
    railRow({ m7: camera() }, offCounting).subtitle,
    railRow({ m7: camera() }, NO_LIMIT).subtitle,
  );
});

test('every reason the rail shows is answered by exactly one control', () => {
  // THE RULE, made total. Each diagnosis either names a camera whose panel
  // changes it, names the zone and opens the step that holds the control, is
  // the plan block (nothing to switch on, so nothing offered), or is the
  // pause, whose switch is the row itself. A reason added later that answers
  // to none of these fails here.
  const seen = [
    railRow({ m7: aiOff() }, ZONE).blocked,
    railRow({ m7: blind() }, ZONE).blocked,
    railRow({ m7: camera() }, ZONE).blocked,
    railRow({ m7: camera() }, NO_LIMIT).blocked,
    railRow({ m7: healthy() }, PAUSED).blocked,
    zoneRows({
      saved: ZONE, regionZones: [], at: DAY, camByMonitor: { m7: blind() },
      plan: { headcount: true, restricted_zone: false },
    })[0].blocked,
  ];
  for (const reason of seen) {
    assert.ok(reason, 'every case above produces a diagnosis');
    if (reason.cameraId) {
      const panel = panelFor(camera());
      assert.ok(panel.canStartAi || panel.bodyRow, `${reason.code}: the camera panel offers nothing`);
    } else if (reason.code === 'paused') {
      // The control is on the row, so the reason must carry the zone it acts
      // on and must NOT carry a camera that would be linked instead.
      assert.equal(reason.zoneId, 'vault');
      assert.equal(reason.cameraId, null);
    } else if (reason.code === 'plan') {
      assert.equal(reason.cameraId, null, 'a plan block offers no link at all');
      assert.equal(reason.zoneId, undefined);
    } else {
      assert.ok(reason.zoneId, `${reason.code}: nothing to link to and nothing to act on`);
      assert.match(accessStepPath(reason.zoneId), /rules=access/);
    }
  }
});
