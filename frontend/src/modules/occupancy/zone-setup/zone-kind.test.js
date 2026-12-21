/**
 * The zone-kind question, and the four rules about when it is asked.
 *
 * The defect behind the module: `defaultAccess()` returns `mode: 'public'`,
 * which is a COUNTING zone, and both doors into the editor used it. A no-entry
 * zone drawn through either one never raised a zone.intrusion event, because
 * zoneIntrusion.service.js takes the `zone.alertOnEntry === false` early exit.
 * Nothing on screen said so.
 *
 * Asking a question is cheap to add and expensive to get wrong -- a dialog in
 * front of an operator who did not need it is a page they learn to dismiss
 * without reading, which is how the next real question goes unread too. So
 * each of the four rules is a test:
 *
 *   1  a NEW zone only                  (opening an existing one never asks)
 *   2  an intent in the URL never asks  (the click already answered)
 *   3  browsing never asks              (it hangs off CREATE, not off the page)
 *   4  dismissing creates NOTHING       (a cancel that fell through to
 *                                        counting would rebuild the defect)
 *
 * Rule 4 is the one that matters, and it is the one this file can only half
 * test: whether a dismissal creates anything is ZoneSetup's `addZone`, not a
 * pure function. What is tested here is the half that makes the other half
 * possible -- that there is no kind value meaning "cancel", and that nothing
 * in this module turns a missing answer into counting. The wiring is asserted
 * against the real call order in `addZone` at the bottom.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { defaultAccess } from './access-data.js';
import {
  COUNTING, GUARD, KINDS, KIND_PARAM, accessForKind, kindFromParam, needsKindChoice,
  roomSeedForKind,
} from './zone-kind.js';

const url = (qs) => new URLSearchParams(qs);

// ── The two kinds, in the operator's words ──────────────────────────────────

test('there are exactly two kinds, named for what they do', () => {
  assert.deepEqual(KINDS.map((k) => k.id), [COUNTING, GUARD]);
  assert.equal(KINDS[0].label, 'Count people here');
  assert.equal(KINDS[1].label, 'Alert me if someone enters');
  // Every kind carries the sentence that says what it costs to choose it. A
  // label on its own is a guess with better grammar.
  for (const k of KINDS) assert.ok(k.detail.length > 40, `${k.id} has no detail`);
});

test('the internal access ids never reach the operator', () => {
  // 'public' is the defect's own word: it reads as a rule about who may come
  // in and says nothing about whether the zone will ever alarm. 'lockout'
  // names an implementation. Neither belongs in a question.
  const words = KINDS.map((k) => `${k.id} ${k.label} ${k.detail}`).join(' ').toLowerCase();
  assert.doesNotMatch(words, /public/);
  assert.doesNotMatch(words, /lockout/);
  assert.doesNotMatch(words, /restricted/);
});

// ── Reading the intent off the URL ──────────────────────────────────────────

test('the feature link\'s intent is read back off the URL', () => {
  // The link aiCamera.js builds: /occupancy/zone-setup?zone=m1&for=guard
  assert.equal(kindFromParam(url('zone=m1&for=guard')), GUARD);
  assert.equal(kindFromParam(url('zone=m1&for=counting')), COUNTING);
  assert.equal(KIND_PARAM, 'for');
});

test('an unrecognised intent is no answer, not a guess', () => {
  // An older link, a typo, a hand-edited URL. Answering from a value nobody
  // recognises is the silent default this module exists to remove, so each of
  // these leaves the question open for rule 1 to ask.
  for (const bad of ['', 'public', 'lockout', 'Guard', 'true', '1', 'guard ']) {
    assert.equal(kindFromParam(url(`for=${encodeURIComponent(bad)}`)), null, `"${bad}"`);
  }
  assert.equal(kindFromParam(url('zone=m1')), null);
  assert.equal(kindFromParam(url('')), null);
  // And no params object at all -- a caller before the router has one.
  assert.equal(kindFromParam(undefined), null);
  assert.equal(kindFromParam(null), null);
  assert.equal(kindFromParam({}), null);
});

// ── RULE 1: a new zone only ─────────────────────────────────────────────────

test('RULE 1 -- a new zone with no intent is the one case that asks', () => {
  assert.equal(needsKindChoice({ isNew: true, kind: null }), true);
});

test('RULE 1 -- opening an EXISTING zone never asks: it has a kind', () => {
  // It was chosen once, or the zone predates the question. Either way asking
  // again would offer to change a saved zone's meaning as a side effect of
  // opening it -- an operator who came to fix a capacity number would be
  // handed a security decision, and the quiet answer (counting) is the one
  // that silently disarms the room.
  assert.equal(needsKindChoice({ isNew: false, kind: null }), false);
  assert.equal(needsKindChoice({ isNew: false, kind: GUARD }), false);
  assert.equal(needsKindChoice({ isNew: false, kind: COUNTING }), false);
  assert.equal(needsKindChoice({ isNew: false, kind: 'nonsense' }), false);
});

// ── RULE 2: an intent in the URL never asks ─────────────────────────────────

test('RULE 2 -- an intent in the URL never asks; the click already answered', () => {
  assert.equal(needsKindChoice({ isNew: true, kind: GUARD }), false);
  assert.equal(needsKindChoice({ isNew: true, kind: COUNTING }), false);
  // The two doors, end to end: the feature link's URL, read and judged.
  assert.equal(
    needsKindChoice({ isNew: true, kind: kindFromParam(url('zone=m1&for=guard')) }),
    false,
  );
  // The rail's "+ Add zone" -- same page, no parameter, so it does ask.
  assert.equal(
    needsKindChoice({ isNew: true, kind: kindFromParam(url('zone=m1')) }),
    true,
  );
});

// ── RULE 3: browsing never asks ─────────────────────────────────────────────

test('RULE 3 -- browsing never asks', () => {
  // Every shape of the URL an operator reaches WITHOUT pressing create. None
  // of them is `isNew`, because `isNew` in ZoneSetup means "there is a pending
  // draft and it is the zone on screen" -- a draft only `addZone` makes.
  const browsing = [
    '',                       // landing on /occupancy/zone-setup
    'group=zone',             // listing zones instead of cameras
    'zone=room-1',            // clicking a saved zone
    'zone=room-1&cam=m2',     // the same zone under another camera
    'zone=m1',                // a camera with nothing drawn on it yet
    'gate=m1',                // the gate editor
  ];
  for (const qs of browsing) {
    assert.equal(
      needsKindChoice({ isNew: false, kind: kindFromParam(url(qs)) }),
      false,
      `?${qs} must not ask`,
    );
  }
});

test('RULE 3 -- a missing or malformed argument does not invent a question', () => {
  // `needsKindChoice()` is reached from render paths in the editor as well as
  // from the create action. A dialog that appeared because an argument was
  // undefined would be a dialog over a page nobody was creating anything on.
  assert.equal(needsKindChoice(), false);
  assert.equal(needsKindChoice({}), false);
  assert.equal(needsKindChoice({ kind: null }), false);
  assert.equal(needsKindChoice({ isNew: undefined, kind: undefined }), false);
});

// ── RULE 4: dismissing creates nothing ──────────────────────────────────────

test('RULE 4 -- there is no kind that means "cancel"', () => {
  // The failure mode being guarded: a dismissal handled as a choice. If
  // cancelling were a third KIND, or if `accessForKind(null)` were reachable
  // from the dialog, the zone would be created as counting -- which is
  // EXACTLY the defect, rebuilt behind a dialog that looks like it fixed it.
  //
  // So cancelling is not expressible here. The dialog's only outputs are the
  // two ids below; everything else is the caller doing nothing at all.
  assert.deepEqual(KINDS.map((k) => k.id).sort(), ['counting', 'guard']);
  assert.ok(!KINDS.some((k) => /cancel|dismiss|later|skip/i.test(k.id + k.label)));
});

test('RULE 4 -- the create action asks BEFORE it creates anything', () => {
  // Read from the source, because the thing under test is an ORDER of
  // operations in a React component that `node --test` cannot mount: the
  // question must come before `setPending`, or a dismissal leaves a draft
  // behind and rule 4 is broken whatever the dialog does.
  //
  // What a React test would add is that the dialog renders. What broke, and
  // what this asserts, is that nothing exists to abandon when it does not.
  const src = readFileSync(new URL('./ZoneSetup.jsx', import.meta.url), 'utf8');
  const addZone = src.slice(src.indexOf('const addZone = '));
  const body = addZone.slice(0, addZone.indexOf('\n  };') + 1);

  // It asks the module, rather than re-deciding locally.
  assert.match(body, /needsKindChoice\(/);
  assert.match(body, /kindFromParam\(params\)/);
  // And it returns at that point: no draft, no navigation, nothing created.
  assert.match(body, /setAskingKind\(cam\);\s*\n?\s*return;/);
  // The draft is made by `createZone`, which is NOT what the rail calls.
  assert.doesNotMatch(body, /setPending\(/);
  assert.doesNotMatch(body, /\bgo\(/);
});

// ── The access record each kind starts with ─────────────────────────────────

test('counting starts exactly where it always did', () => {
  // The historical default, unchanged. Every existing path -- a saved zone, a
  // zone with no kind, the head-count link -- lands here, so this is the
  // assertion that says the change is additive.
  assert.deepEqual(accessForKind(COUNTING), defaultAccess());
  assert.deepEqual(accessForKind(null), defaultAccess());
  assert.deepEqual(accessForKind(undefined), defaultAccess());
  assert.deepEqual(accessForKind('nonsense'), defaultAccess());
  assert.equal(accessForKind(COUNTING).mode, 'public');
});

test('guard starts in strict lockout, and that is the ONLY difference', () => {
  const g = accessForKind(GUARD);
  assert.equal(g.mode, 'lockout');
  // `alertOnEntry` is derived from the mode on the way out
  // (restricted-zones-api.js toApi: `access.mode !== 'public'`), which is the
  // flag the intrusion engine reads. This mode is what arms the zone.
  assert.deepEqual({ ...g, mode: 'public' }, defaultAccess());
});

test('each call returns a fresh record', () => {
  // Two zones created in one session must not share a roles array: pushing a
  // name onto one would appear on the other, and on every zone made after.
  const a = accessForKind(GUARD);
  const b = accessForKind(GUARD);
  assert.notEqual(a, b);
  assert.notEqual(a.roles, b.roles);
  a.roles.push('IT Dept');
  assert.deepEqual(b.roles, []);
});

/* ───────── what a zone of each kind starts with, beyond its mode ────────── */

test('a guard starts from the profile written for it, not from Workplace', () => {
  // ROOM_PROFILES[0] is Workplace and was applied to every zone whatever it
  // was for, so a no-entry zone opened carrying desk-office numbers.
  assert.equal(roomSeedForKind(GUARD).profile, 'restricted');
});

test('a guard starts with NO capacity and NO minimum staffing', () => {
  // The capacity is the one that mattered: a lockout's limit is forced to 0
  // on save, so a seeded 60 was shown, left editable, and then discarded
  // without a word. Now the screen shows the number it is going to keep.
  //
  // `minCapacity` raises an alert when a room is UNDER-staffed. On a room
  // nobody may enter that is a rule which fires when the zone is working.
  assert.deepEqual(roomSeedForKind(GUARD).limits, { maxCapacity: 0, minCapacity: 0 });
});

test('a counting zone is left exactly as it was', () => {
  // No profile override and nothing cleared, so the caller spreads an empty
  // object and a counting area is byte-for-byte what it has always been.
  assert.equal(roomSeedForKind(COUNTING).profile, null);
  assert.deepEqual(roomSeedForKind(COUNTING).limits, {});
});

test('an unknown or absent kind counts, like every other answer here', () => {
  // The same fallback accessForKind takes, and for the same reason: nothing
  // in this module may turn a counting area into a locked room by accident.
  for (const k of [undefined, null, '', 'nonsense']) {
    assert.equal(roomSeedForKind(k).profile, null, String(k));
    assert.deepEqual(roomSeedForKind(k).limits, {}, String(k));
  }
});
