import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES, WATCH_LEVELS, BASE_TABS,
  categoryLabel, normalizePerson, normalizePeople,
  watchBadge, alertWatchName,
  inTab, tabsFor, filterPeople,
  canEditPeople, noteRequired, changedFields, hasChanges,
  saveOutcome, savedSomething, nextRenameAt,
  FORM_CATEGORIES, addFields, addOutcome, matchesByName,
} from './known-people.js';

const row = (over = {}) => ({
  person_id: 'p1', name: 'Priya Sharma', role: 'staff', images: 3,
  external_id: 'EMP-7', watch_level: 'none', watch_note: null,
  is_active: true, created_at: '2026-12-01T09:00:00Z', updated_at: null,
  ...over,
});

/* ── vocabulary ────────────────────────────────────────────────────────── */

test('blacklist is not offered as a category', () => {
  assert.equal(CATEGORIES.some((c) => c.value === 'blacklist'), false);
});

test('the three watch levels are exactly the ones the backend accepts', () => {
  assert.deepEqual(WATCH_LEVELS.map((l) => l.value), ['none', 'watchlist', 'blacklist']);
});

test('an unknown or missing category reads as Not set, never as the raw value', () => {
  assert.equal(categoryLabel('staff'), 'Staff');
  assert.equal(categoryLabel('unknown'), 'Not set');
  assert.equal(categoryLabel(null), 'Not set');
  assert.equal(categoryLabel('wizard'), 'Not set');
});

/* ── reading a row ─────────────────────────────────────────────────────── */

test('a person carries their id, so two people with one name are two rows', () => {
  const a = normalizePerson(row({ person_id: 'a' }));
  const b = normalizePerson(row({ person_id: 'b' }));
  assert.equal(a.id, 'a');
  assert.equal(b.id, 'b');
  assert.notEqual(a.id, b.id);
});

test('a row with no id is dropped rather than rendered as a blank person', () => {
  assert.equal(normalizePerson(row({ person_id: null })), null);
  assert.equal(normalizePerson(row({ name: '   ' })), null);
  assert.equal(normalizePerson(null), null);
});

test('camelCase answers are read too, so a shape change upstream is not a blank list', () => {
  const p = normalizePerson({ personId: 'x', full_name: 'Ravi', watchLevel: 'watchlist', watchNote: 'why' });
  assert.equal(p.id, 'x');
  assert.equal(p.name, 'Ravi');
  assert.equal(p.watchLevel, 'watchlist');
  assert.equal(p.watchNote, 'why');
});

test('an unreadable watch level on a ROW reads as not flagged', () => {
  assert.equal(normalizePerson(row({ watch_level: 'banana' })).watchLevel, 'none');
  assert.equal(normalizePerson(row({ watch_level: null })).watchLevel, 'none');
});

test('images and is_active survive the fold', () => {
  const p = normalizePerson(row({ images: 0, is_active: false }));
  assert.equal(p.images, 0);
  assert.equal(p.isActive, false);
});

test('the list drops the unusable rows and keeps the rest', () => {
  const people = normalizePeople([row({ person_id: 'a' }), { name: 'no id' }, row({ person_id: 'b' })]);
  assert.deepEqual(people.map((p) => p.id), ['a', 'b']);
  assert.deepEqual(normalizePeople(null), []);
});

/* ── badges ────────────────────────────────────────────────────────────── */

test('watchlist is amber, blacklist is red, and nobody else gets a badge', () => {
  assert.deepEqual(watchBadge('watchlist'), { label: 'Watchlist', tone: 'warning' });
  assert.deepEqual(watchBadge('blacklist'), { label: 'Blacklist', tone: 'danger' });
  assert.equal(watchBadge('none'), null);
  assert.equal(watchBadge(null), null);
  assert.equal(watchBadge('rubbish'), null);
});

test('an ALERT with no level stays Blacklist — the opposite default to a row', () => {
  assert.equal(alertWatchName('watchlist'), 'Watchlist');
  assert.equal(alertWatchName('blacklist'), 'Blacklist');
  assert.equal(alertWatchName(null), 'Blacklist');
  assert.equal(alertWatchName(''), 'Blacklist');
  assert.equal(alertWatchName('rubbish'), 'Blacklist');
  // The pair that proves the two defaults point opposite ways on purpose.
  assert.equal(watchBadge(undefined), null);
  assert.equal(alertWatchName(undefined), 'Blacklist');
});

/* ── tabs ──────────────────────────────────────────────────────────────── */

test('a flagged member of staff is under Staff AND under their level', () => {
  const p = normalizePerson(row({ role: 'staff', watch_level: 'blacklist' }));
  assert.equal(inTab(p, 'staff'), true);
  assert.equal(inTab(p, 'blacklist'), true);
  assert.equal(inTab(p, 'watchlist'), false);
  assert.equal(inTab(p, 'all'), true);
});

test('All shows everybody, including someone with no category', () => {
  const p = normalizePerson(row({ role: 'unknown' }));
  assert.equal(inTab(p, 'all'), true);
  assert.equal(inTab(p, ''), true);
  assert.equal(inTab(null, 'all'), false);
});

test('Not set appears only when somebody has no category', () => {
  const withNone = tabsFor([normalizePerson(row({ role: 'staff' }))]);
  assert.equal(withNone.some((t) => t.id === 'unknown'), false);
  assert.deepEqual(withNone.map((t) => t.id), BASE_TABS.map((t) => t.id));

  const withSome = tabsFor([normalizePerson(row({ role: 'unknown' }))]);
  const unset = withSome.find((t) => t.id === 'unknown');
  assert.ok(unset, 'uncategorised people must be reachable');
  assert.equal(unset.count, 1);
});

test('every tab carries its own count', () => {
  const people = normalizePeople([
    row({ person_id: '1', role: 'staff',   watch_level: 'watchlist' }),
    row({ person_id: '2', role: 'staff',   watch_level: 'none' }),
    row({ person_id: '3', role: 'student', watch_level: 'blacklist' }),
  ]);
  const byId = Object.fromEntries(tabsFor(people).map((t) => [t.id, t.count]));
  assert.equal(byId.all, 3);
  assert.equal(byId.staff, 2);
  assert.equal(byId.student, 1);
  assert.equal(byId.watchlist, 1);
  assert.equal(byId.blacklist, 1);
  assert.equal(byId.visitor, 0);
});

test('the name search still works inside a tab', () => {
  const people = normalizePeople([
    row({ person_id: '1', name: 'Priya Sharma', role: 'staff' }),
    row({ person_id: '2', name: 'Ravi Kumar',   role: 'staff' }),
    row({ person_id: '3', name: 'Priya Nair',   role: 'student' }),
  ]);
  assert.deepEqual(filterPeople(people, { tab: 'staff', query: 'priya' }).map((p) => p.id), ['1']);
  assert.deepEqual(filterPeople(people, { tab: 'all', query: 'PRIYA' }).map((p) => p.id), ['1', '3']);
  assert.equal(filterPeople(people, { tab: 'all', query: '  ' }).length, 3);
  assert.equal(filterPeople(people).length, 3);
  assert.deepEqual(filterPeople(null), []);
});

/* ── who may edit ──────────────────────────────────────────────────────── */

test('the pencil follows the capability the route gates on', () => {
  assert.equal(canEditPeople({ capabilities: ['view_live', 'use_ai'] }), true);
  assert.equal(canEditPeople({ capabilities: ['view_live'] }), false);
  assert.equal(canEditPeople({ capabilities: [] }), false);
});

test('a custom role with the AI capability may edit, though its name is not a tier', () => {
  assert.equal(canEditPeople({ role: 'Site Supervisor', capabilities: ['use_ai'] }), true);
});

test('an older stored login with no capability list falls back to its tier', () => {
  assert.equal(canEditPeople({ role: 'admin' }), true);
  assert.equal(canEditPeople({ role: 'manager' }), true);
  assert.equal(canEditPeople({ role: 'user' }), true, 'legacy full-access tier');
  assert.equal(canEditPeople({ role: 'operator' }), false);
  assert.equal(canEditPeople({ role: 'viewer' }), false);
  assert.equal(canEditPeople(null), false);
  assert.equal(canEditPeople({}), false);
});

test('an empty capability list beats the role, so a revoked account is read-only', () => {
  assert.equal(canEditPeople({ role: 'admin', capabilities: [] }), false);
});

/* ── building the save ─────────────────────────────────────────────────── */

test('a level above none needs a reason', () => {
  assert.equal(noteRequired('watchlist'), true);
  assert.equal(noteRequired('blacklist'), true);
  assert.equal(noteRequired('none'), false);
  assert.equal(noteRequired(null), false);
});

test('only the fields that actually changed are sent', () => {
  const before = normalizePerson(row());
  assert.deepEqual(changedFields(before, {
    name: 'Priya Sharma', role: 'staff', externalId: 'EMP-7', watchLevel: 'none', watchNote: '',
  }), {}, 'an untouched form sends nothing');

  assert.deepEqual(changedFields(before, {
    name: 'Priya Sharma', role: 'student', externalId: 'EMP-7', watchLevel: 'none', watchNote: '',
  }), { role: 'student' });
});

test('an emptied employee id is sent as null, which clears it', () => {
  const before = normalizePerson(row({ external_id: 'EMP-7' }));
  assert.deepEqual(changedFields(before, { name: before.name, role: before.role, externalId: '  ', watchLevel: 'none' }),
    { external_id: null });
});

test('the reason travels with the level, and not after it is cleared', () => {
  const before = normalizePerson(row({ watch_level: 'none', watch_note: null }));
  assert.deepEqual(
    changedFields(before, { name: before.name, role: before.role, externalId: before.externalId, watchLevel: 'watchlist', watchNote: 'seen near the store room' }),
    { watch_level: 'watchlist', watch_note: 'seen near the store room' },
  );

  const flagged = normalizePerson(row({ watch_level: 'blacklist', watch_note: 'banned' }));
  assert.deepEqual(
    changedFields(flagged, { name: flagged.name, role: flagged.role, externalId: flagged.externalId, watchLevel: 'none', watchNote: 'banned' }),
    { watch_level: 'none' },
    'clearing the level must not also describe the reason',
  );
});

test('a blank name is never sent, so Save cannot erase somebody', () => {
  const before = normalizePerson(row());
  assert.deepEqual(changedFields(before, { name: '   ', role: before.role, externalId: before.externalId, watchLevel: 'none' }), {});
});

test('hasChanges says whether Save has anything to do', () => {
  assert.equal(hasChanges({}), false);
  assert.equal(hasChanges({ role: 'staff' }), true);
  assert.equal(hasChanges(null), false);
});

/* ── a refused save ────────────────────────────────────────────────────── */

const refusal = (status, code, message) => ({ response: { status, data: { code, message } } });

test('a refused rename says the rest WAS saved — the case that looks like a failure', () => {
  const out = saveOutcome(
    refusal(409, 'PERSON_RENAME_DISABLED', 'renaming is not available yet'),
    ['full_name', 'role', 'watch_level'],
  );
  assert.equal(out.kind, 'rename-refused');
  assert.equal(out.savedTheRest, true);
  assert.match(out.message, /other changes were saved/);
  assert.equal(savedSomething(out), true);
});

test('a refused rename with nothing else in the save does not claim anything saved', () => {
  const out = saveOutcome(refusal(409, 'PERSON_RENAME_DISABLED', 'x'), ['full_name']);
  assert.equal(out.savedTheRest, false);
  assert.doesNotMatch(out.message, /other changes/);
});

test('too soon says when, in words, and never as a machine timestamp', () => {
  const out = saveOutcome(
    refusal(429, 'PERSON_RENAME_TOO_SOON', 'this person was renamed recently; the next rename is allowed at 2026-12-20T11:04:19+00:00'),
    ['full_name', 'role'],
  );
  assert.equal(out.kind, 'rename-too-soon');
  assert.equal(out.savedTheRest, true);
  assert.match(out.message, /once a day/);
  assert.match(out.message, /other changes were saved/);
  assert.doesNotMatch(out.message, /T11:04:19/, 'an ISO string must not reach a guard');
  assert.equal(out.nextRenameAt.toISOString(), '2026-12-20T11:04:19.000Z');
});

test('too soon with no time in the sentence still says something true', () => {
  const out = saveOutcome(refusal(429, 'PERSON_RENAME_TOO_SOON', 'too soon'), ['full_name']);
  assert.match(out.message, /once a day/);
  assert.equal(out.nextRenameAt, null);
  assert.doesNotMatch(out.message, /after undefined/);
});

test('the code decides, not the sentence, so a copy edit cannot break the branch', () => {
  const reworded = { response: { status: 409, data: { code: 'PERSON_RENAME_DISABLED', message: 'Totally new wording.' } } };
  assert.equal(saveOutcome(reworded, ['full_name', 'role']).kind, 'rename-refused');
});

test('a 409 with no code is still read as a refused rename', () => {
  assert.equal(saveOutcome({ response: { status: 409, data: {} } }, ['full_name']).kind, 'rename-refused');
});

test('a level without a reason is a plain refusal: nothing saved', () => {
  const out = saveOutcome(refusal(422, undefined, 'a reason is required when putting someone on the watchlist or blacklist'), ['watch_level']);
  assert.equal(out.kind, 'rejected');
  assert.equal(out.savedTheRest, false);
  assert.match(out.message, /reason is required/);
  assert.equal(savedSomething(out), false);
});

test('a refusal with no sentence still reads as English', () => {
  const out = saveOutcome({ response: { status: 422, data: { detail: [{ loc: ['body'] }] } } }, ['watch_level']);
  assert.match(out.message, /Give a reason/);
});

test('no permission, gone, and offline each say their own thing', () => {
  assert.equal(saveOutcome({ response: { status: 403, data: {} } }, []).kind, 'no-access');
  assert.equal(saveOutcome({ response: { status: 401, data: {} } }, []).kind, 'no-access');
  assert.equal(saveOutcome({ response: { status: 404, data: {} } }, []).kind, 'gone');
  assert.equal(saveOutcome({ response: { status: 502, data: {} } }, []).kind, 'failed');
  assert.match(saveOutcome({}, []).message, /may be offline/);
});

test('the next rename time is pulled out of the sentence', () => {
  const when = nextRenameAt('the next rename is allowed at 2026-12-20T11:04:19+00:00');
  assert.ok(when instanceof Date);
  assert.equal(when.toISOString(), '2026-12-20T11:04:19.000Z');
  assert.equal(nextRenameAt('no time in here'), null);
  assert.equal(nextRenameAt(null), null);
});


/* ── adding somebody ───────────────────────────────────────────────────── */

test('the add form offers the five real categories and not "Not set"', () => {
  // "Not set" is a state people are already in, not an answer worth offering:
  // the picker exists BECAUSE the form used to produce uncategorised people.
  assert.deepEqual(
    FORM_CATEGORIES.map((c) => c.value),
    ['student', 'staff', 'faculty', 'security', 'visitor'],
  );
});

test('both forms read the same category list', () => {
  // One list, so the single-add form and the bulk form cannot drift into
  // offering different categories for the same gallery.
  for (const c of FORM_CATEGORIES) {
    assert.ok(CATEGORIES.some((known) => known.value === c.value), c.value);
  }
});

test('a plain add sends a name and a category and nothing else', () => {
  assert.deepEqual(
    addFields({ name: '  Rahul Sharma ', role: 'staff', watchLevel: 'none' }),
    { name: 'Rahul Sharma', role: 'staff' },
  );
});

test('a watch level travels with its reason', () => {
  assert.deepEqual(
    addFields({ name: 'A B', role: 'visitor', watchLevel: 'watchlist', watchNote: ' seen at gate 3 ' }),
    { name: 'A B', role: 'visitor', watch_level: 'watchlist', watch_note: 'seen at gate 3' },
  );
});

test('a reason typed and then withdrawn does not travel on its own', () => {
  // Clearing the level back to None must not leave "seen near the server room"
  // attached to somebody nothing is acting on.
  const sent = addFields({ name: 'A B', role: 'staff', watchLevel: 'none', watchNote: 'thought better of it' });
  assert.equal('watch_note' in sent, false);
  assert.equal('watch_level' in sent, false);
});

test('the duplicate-name answer is sent only once it has been given', () => {
  assert.equal('allow_duplicate_name' in addFields({ name: 'A B' }), false);
  assert.equal(addFields({ name: 'A B', allowDuplicate: true }).allow_duplicate_name, true);
  // Anything other than a real "yes" is not a yes: a stray string must not
  // restore the silent merge.
  assert.equal('allow_duplicate_name' in addFields({ name: 'A B', allowDuplicate: 'maybe' }), false);
});

test('a blank name is never sent', () => {
  assert.equal('name' in addFields({ name: '   ', role: 'staff' }), false);
});

test('a taken name is recognised by its code, not by its sentence', () => {
  const byCode = addOutcome({ response: { status: 409, data: { code: 'PERSON_NAME_TAKEN', message: 'someone called Priya Sharma is already enrolled' } } });
  assert.equal(byCode.kind, 'name-taken');
  assert.match(byCode.message, /Priya Sharma/);
  // The sentence alone must not be what decides it -- a copy edit would then
  // silently turn a question into a failure.
  assert.equal(addOutcome({ response: { status: 409, data: { message: 'reworded entirely' } } }).kind, 'name-taken');
});

test('a missing reason comes back as the service said it', () => {
  const out = addOutcome({ response: { status: 422, data: { message: 'a reason is required when putting someone on the watchlist or blacklist' } } });
  assert.equal(out.kind, 'rejected');
  assert.match(out.message, /reason is required/);
});

test('a refused add never reads as an outage when it was a refusal', () => {
  for (const status of [409, 422, 413]) {
    assert.doesNotMatch(addOutcome({ response: { status, data: {} } }).message, /offline/i, String(status));
  }
  assert.match(addOutcome({ response: { status: 502, data: {} } }).message, /offline/i);
  assert.match(addOutcome({}).message, /offline/i);
});

test('no permission to add says so rather than blaming the service', () => {
  assert.equal(addOutcome({ response: { status: 403, data: {} } }).kind, 'no-access');
  assert.equal(addOutcome({ response: { status: 401, data: {} } }).kind, 'no-access');
});

test('the page can name who already has that name', () => {
  const people = normalizePeople([
    row({ person_id: 'a', name: 'Priya Sharma' }),
    row({ person_id: 'b', name: 'priya  sharma' }),
    row({ person_id: 'c', name: 'Rahul Sharma' }),
  ]);
  // Case and doubled spaces are the same name to a person reading a list, so
  // the prompt must find both Priyas -- otherwise it asks "is this her?" about
  // one of two identical rows.
  assert.deepEqual(matchesByName(people, '  PRIYA SHARMA ').map((p) => p.id), ['a', 'b']);
  assert.deepEqual(matchesByName(people, 'Rahul Sharma').map((p) => p.id), ['c']);
  assert.deepEqual(matchesByName(people, ''), []);
  assert.deepEqual(matchesByName(null, 'Priya Sharma'), []);
});
