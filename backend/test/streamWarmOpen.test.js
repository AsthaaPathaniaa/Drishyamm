// A prefetch must never outrank a viewer.
//
// The counting-areas editor starts a camera's cheap sub path as soon as an
// operator picks that camera, before they ask to watch it. The recorder's own
// queue already orders opens by priority and can promote a queued background
// open, but `/stream/start` had no way to say "this is a prefetch", so one
// arrived at `view` -- beside a camera somebody was looking at. These pin the
// two halves of the flag: a warm start takes the warm place in the queue, and
// a real start for the same camera promotes it rather than queueing behind it.

const paced = [];
jest.mock('../src/services/transcoder.service', () => ({
  OPEN_PRIORITY: { main: 0, view: 1, warm: 2 },
  // Stands in for the real pacer: records the call, exposes the ticket it was
  // handed, and never resolves until the test lets it -- which is exactly the
  // state a queued open is in.
  paceNvrOpen: jest.fn((monitorId, opts = {}) => new Promise((resolve) => {
    const entry = { monitorId, priority: opts.priority, resolve };
    if (opts.ticket) opts.ticket.bump = (p) => { entry.priority = p; };
    paced.push(entry);
  })),
}));
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const warmOpen = require('../src/services/warmOpen');
const { OPEN_PRIORITY } = require('../src/services/transcoder.service');

beforeEach(() => { paced.length = 0; });

describe('warm stream opens', () => {
  test('a warm start takes the warm place in the recorder queue', async () => {
    const turn = warmOpen.takeWarmTurn('cam-1');
    expect(paced).toHaveLength(1);
    expect(paced[0].monitorId).toBe('cam-1');
    expect(paced[0].priority).toBe(OPEN_PRIORITY.warm);

    paced[0].resolve();
    await turn;
    // Once its turn came it is no longer queued, so a later viewer has nothing
    // to promote and does not have to care.
    expect(warmOpen.isWarmQueued('cam-1')).toBe(false);
  });

  test('a viewer arriving promotes the warm open instead of queueing behind it', async () => {
    const turn = warmOpen.takeWarmTurn('cam-1');
    expect(warmOpen.isWarmQueued('cam-1')).toBe(true);

    // THE DEFECT THIS PREVENTS: without the promotion, the prefetch sits at
    // `warm` while the operator who just clicked Live waits for it to clear.
    expect(warmOpen.promoteWarmTurn('cam-1')).toBe(true);
    expect(paced[0].priority).toBe(OPEN_PRIORITY.view);

    paced[0].resolve();
    await turn;
  });

  test('a viewer for another camera, or with nothing queued, changes nothing', async () => {
    const turn = warmOpen.takeWarmTurn('cam-1');
    expect(warmOpen.promoteWarmTurn('cam-2')).toBe(false);
    expect(warmOpen.promoteWarmTurn(null)).toBe(false);
    expect(paced[0].priority).toBe(OPEN_PRIORITY.warm);

    paced[0].resolve();
    await turn;
    expect(warmOpen.promoteWarmTurn('cam-1')).toBe(false);
  });

  test('a camera with no id is not an open at all', async () => {
    await warmOpen.takeWarmTurn(null);
    expect(paced).toHaveLength(0);
  });

  test('the same camera warmed twice holds one place, not two', async () => {
    const first = warmOpen.takeWarmTurn('cam-1');
    const second = warmOpen.takeWarmTurn('cam-1');
    // Two calls, because the caller asked twice -- but one ticket, so the
    // promotion below cannot miss the one that is actually queued.
    expect(paced).toHaveLength(2);
    expect(warmOpen.promoteWarmTurn('cam-1')).toBe(true);
    expect(paced[1].priority).toBe(OPEN_PRIORITY.view);

    paced.forEach((p) => p.resolve());
    await Promise.all([first, second]);
    expect(warmOpen.isWarmQueued('cam-1')).toBe(false);
  });
});
