import assert from 'node:assert/strict';
import test from 'node:test';

import { cameraCoverage, coverageNotice } from './camera-coverage.js';

const cam = (id, name, extra = {}) => ({ id, name, monitorId: `mon-${id}`, ...extra });
const named = (r) => r.cameras.map((c) => c.name);
const lines = (n) => n.detail.map((d) => `${d.lead} ${named(d).join(', ')} ${d.tail ?? ''}`).join(' | ');
const ESTATE = [
  cam('a', 'Gate A'),
  cam('b', 'Lobby'),
  cam('c', 'Lift 2'),
  cam('x', 'Car park', { enabled: false }),
  cam('y', 'Canteen', { faceOn: false }),
];
const notice = (cams, seen) => coverageNotice(cameraCoverage(cams, seen));

test('the premise: seen-at-3 looks the same whatever the estate is', () => {
  // Without this module both of these render identically, which is the defect.
  const narrow = cameraCoverage([cam('a', 'Gate A')], ['a']);
  const wide = cameraCoverage(ESTATE, ['a', 'b', 'c']);
  assert.equal(narrow.seen, 1);
  assert.equal(wide.seen, 3);
  assert.notEqual(narrow.searched, wide.searched, 'the figure that was missing from the screen');
});

test('cameras split into able, silent and unable', () => {
  const cov = cameraCoverage(ESTATE, ['a']);
  assert.equal(cov.total, 5);
  assert.equal(cov.searched, 3, 'only three could have produced a hit');
  assert.equal(cov.seen, 1);
  assert.equal(cov.silent, 2);
  assert.equal(cov.blind, 2);
});

test('the reason is named, not just counted', () => {
  // "2 cameras were not looking" sends the operator hunting for which switch.
  const cov = cameraCoverage(ESTATE, ['a']);
  const codes = cov.reasons.map((r) => r.code);
  assert.deepEqual(codes, ['tracking-off', 'face-off']);
  assert.deepEqual(named(cov.reasons[0]), ['Car park']);
  assert.deepEqual(named(cov.reasons[1]), ['Canteen']);
  const text = lines(notice(ESTATE, ['a']));
  assert.match(text, /tracking off: Car park/);
  assert.match(text, /face matching off: Canteen/);
});

test('a camera with several switches off is counted once, under the first', () => {
  // Or the figures sum to the number of switches rather than the number of
  // cameras, and "4 cameras could not answer" names two.
  const cov = cameraCoverage(
    [cam('a', 'Gate A'), cam('x', 'Car park', { enabled: false, faceOn: false, aiOn: false, running: false })],
    ['a'],
  );
  assert.equal(cov.blind, 1);
  assert.equal(cov.reasons.length, 1);
  assert.equal(cov.reasons[0].code, 'tracking-off');
  assert.equal(cov.reasons.reduce((n, r) => n + r.count, 0), 1);
});

test('face matching off is reported, because the tracker matches faces', () => {
  // journeyMapping on and face off: the camera is configured for the journey
  // and still cannot produce a person-tracker hit. This read as an absence.
  const cov = cameraCoverage([cam('a', 'Gate A'), cam('b', 'Lobby', { faceOn: false })], ['a']);
  assert.equal(cov.blind, 1);
  assert.equal(cov.searched, 1);
  assert.equal(notice([cam('a', 'Gate A'), cam('b', 'Lobby', { faceOn: false })], ['a']).tone, 'warn');
});

test('offline-now is reported but never concluded from', () => {
  // A flag read this second cannot describe a seven-day window, so offline is
  // not one of the reasons that makes a gap unreadable -- and not, on its own,
  // a reason to put a line on screen.
  const cams = [cam('a', 'Gate A'), cam('b', 'Lobby', { running: false })];
  const cov = cameraCoverage(cams, ['a']);
  assert.equal(cov.blind, 0, 'offline alone does not make a camera unable');
  assert.equal(cov.offlineNow, 1);
  assert.equal(cov.searched, 2);
  assert.equal(coverageNotice(cov), null, 'this second is not the window');

  // It IS in the panel once something else has opened it, because by then the
  // operator is asking what the estate was doing.
  const withBlind = notice([...cams, cam('x', 'Car park', { enabled: false })], ['a']);
  assert.ok(withBlind.detail.some((d) => d.lead.includes('offline now')));
  assert.ok(withBlind.detail.some((d) => d.tail?.includes('not something this page knows')));
});

test('the normal search says nothing at all', () => {
  // THE point of the threshold. A person at three of nine cameras leaves six
  // that returned nothing, and nothing is wrong: that is what a search looks
  // like. An earlier draft reported it, which put the line on screen after
  // every search -- and a notice that is always there is furniture the
  // operator stops reading, including on the search where it matters.
  const nine = Array.from({ length: 9 }, (_, i) => cam(String(i), `Cam ${i}`));
  const cov = cameraCoverage(nine, ['0', '1', '2']);
  assert.equal(cov.silent, 6, 'six returned nothing, which is ordinary');
  assert.equal(cov.blind, 0);
  assert.equal(coverageNotice(cov), null);
});

test('a silent camera is never described as having watched', () => {
  const n = notice(ESTATE, ['a']);
  const all = [n.headline, n.aside, lines(n), n.caveat].filter(Boolean).join(' ');
  assert.doesNotMatch(all, /watch/i, 'uptime over the window is not something this page knows');
  assert.ok(n.detail.some((d) => d.lead.includes('returned nothing')));
});

test('only a reason a switch can clear offers a link', () => {
  // A link that cannot clear what it is offered for spends the one click an
  // operator was willing to give the problem.
  const cams = [cam('a', 'Gate A'), cam('x', 'Car park', { enabled: false }), cam('z', 'Lift 3', { running: false })];
  const n = notice(cams, ['a']);
  const off = n.detail.find((d) => d.key === 'tracking-off');
  const down = n.detail.find((d) => d.key === 'offline');
  assert.equal(off.fixable, true);
  assert.equal(down.fixable, false, 'nothing on the settings page brings a camera back online');
  // And the link needs somewhere to go: the page is keyed by monitorId.
  assert.equal(off.cameras[0].monitorId, 'mon-x');
});

test('a camera with no monitorId still reads, it just cannot be linked', () => {
  const cov = cameraCoverage([{ id: 'a', name: 'Gate A' }, { id: 'b', name: 'Orphan', enabled: false }], ['a']);
  assert.deepEqual(named(cov.reasons[0]), ['Orphan']);
  assert.equal(cov.reasons[0].cameras[0].monitorId, null);
});

test('a camera list that failed to load reports nothing, not zero', () => {
  for (const empty of [[], null, undefined]) {
    const cov = cameraCoverage(empty, ['a', 'b']);
    assert.equal(cov.known, false);
    assert.equal(coverageNotice(cov), null);
  }
});

test('an unknown switch is never reported as an off one', () => {
  // The payload may not carry a flag. Absent is not false.
  const cov = cameraCoverage([cam('a', 'Gate A'), cam('b', 'Lobby')], ['a', 'b']);
  assert.equal(cov.blind, 0);
  assert.equal(cov.reasons.length, 0);
  assert.equal(coverageNotice(cov), null);
});

test('a sighting on a camera that is no longer listed is counted, never dropped', () => {
  const cov = cameraCoverage(ESTATE, ['a', 'gone']);
  assert.equal(cov.unlisted, 1);
  assert.ok(notice(ESTATE, ['a', 'gone']).detail.some((d) => d.lead.includes('no longer in your camera list')));
});

test('the line appears only when the result is not what it appears to be', () => {
  // Every camera able and some silent: a gap there IS evidence. Nothing to
  // say, so nothing is said -- not a quieter version of something.
  assert.equal(notice([cam('a', 'Gate A'), cam('b', 'Lobby')], ['a']), null);

  // A camera that could not have answered: the gap means nothing, and that
  // must interrupt.
  const blind = notice(ESTATE, ['a']);
  assert.equal(blind.tone, 'warn');
  assert.match(blind.caveat, /not an absence/);

  // A sighting on a camera that is no longer listed also qualifies: the bars
  // below draw a place the camera list says does not exist.
  const stale = notice([cam('a', 'Gate A')], ['a', 'gone']);
  assert.ok(stale, 'the result disagrees with the camera list');
  assert.equal(stale.tone, 'plain', 'odd, but nothing was blind');
});

test('the headline counts against the cameras that could answer', () => {
  // "3 of 5" would be wrong: two of the five were never going to answer.
  assert.equal(
    notice(ESTATE, ['a', 'b', 'c']).headline,
    'Seen at 3 of 3 cameras that could answer',
  );
});

test('one kind of reason is named on the headline; several are not', () => {
  // The common case needs no click. Past one kind the aside would grow a
  // sentence nobody reads to the end of, so the breakdown goes to the icon.
  const one = notice([cam('a', 'Gate A'), cam('x', 'Car park', { enabled: false })], ['a']);
  assert.equal(one.aside, '1 camera with tracking off');

  const several = notice(ESTATE, ['a']);
  assert.equal(several.aside, '2 cameras could not answer');
});

test('switched-off cameras are named, and the rest are counted', () => {
  const many = [cam('a', 'Gate A'), ...['p', 'q', 'r', 's', 't'].map((id) => cam(id, `Cam ${id}`, { enabled: false }))];
  const cov = cameraCoverage(many, ['a']);
  assert.equal(cov.reasons[0].count, 5);
  assert.equal(cov.reasons[0].cameras.length, 4, 'four is where the sentence stops being readable');
  assert.equal(cov.reasons[0].more, 1);
  assert.equal(notice(many, ['a']).detail.find((d) => d.key === 'tracking-off').more, 1);
});

test('an unnamed camera still reads as something', () => {
  const cov = cameraCoverage([{ id: 'a', enabled: false }, cam('b', 'Lobby')], ['b']);
  assert.deepEqual(named(cov.reasons[0]), ['Unnamed camera']);
});

test('a camera with no id is not a camera', () => {
  const cov = cameraCoverage([{ name: 'Half-saved', monitorId: 'mon-?' }], []);
  assert.equal(cov.known, false, 'nothing identifiable means nothing to compare against');
});
