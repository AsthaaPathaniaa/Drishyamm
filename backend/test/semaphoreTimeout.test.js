// A still must not be able to wait for ever on another camera's recorder.
//
// One grab per recorder at a time is the rule that keeps a burst off an NVR,
// and it is right. The WAIT for that turn was unbounded: ten cold cameras on
// one recorder serialised at up to the 9 s grab timeout each, so the tenth
// caller held an HTTP request open for about 90 seconds for a JPEG, while a
// perfectly good saved picture sat in S3 the whole time.
//
// These pin the mechanism that fixes it -- an optional timeout on acquire --
// and, just as importantly, that adding it changed nothing for the callers
// that legitimately queue (clip thumbnails, the ffmpeg slots).

const { createSemaphore } = require('../src/utils/semaphore');

const tick = (ms) => new Promise((r) => { setTimeout(r, ms); });

describe('semaphore', () => {
  test('an uncapped caller still queues for ever, exactly as before', async () => {
    const sem = createSemaphore(1);
    expect(await sem.acquire()).toBe(true);

    let second = false;
    const waiting = sem.acquire().then(() => { second = true; });
    await tick(30);
    expect(second).toBe(false);          // still queued, as every caller expects
    expect(sem.queued).toBe(1);

    sem.release();
    await waiting;
    expect(second).toBe(true);
  });

  test('a timed wait gives up and says so, taking no slot', async () => {
    const sem = createSemaphore(1);
    await sem.acquire();

    const got = await sem.acquire({ timeoutMs: 20 });
    expect(got).toBe(false);
    // THE POINT: nothing to release. A caller that treated false as a held slot
    // and released it would hand out a slot that was never taken.
    expect(sem.active).toBe(1);
    expect(sem.queued).toBe(0);

    sem.release();
    expect(sem.active).toBe(0);
  });

  test('a timed wait that gets its turn in time behaves like any other', async () => {
    const sem = createSemaphore(1);
    await sem.acquire();

    const waiting = sem.acquire({ timeoutMs: 500 });
    await tick(10);
    sem.release();
    expect(await waiting).toBe(true);
    expect(sem.active).toBe(1);
  });

  test('a slot released to a waiter that already gave up passes to the next', async () => {
    // The race this prevents: release() used to shift one waiter and call it.
    // If that waiter had timed out, the slot went to nobody and `active` stayed
    // up -- a permanent leak of the recorder's only grab slot, which is the
    // worst possible outcome of adding a timeout.
    const sem = createSemaphore(1);
    await sem.acquire();

    const gaveUp = sem.acquire({ timeoutMs: 15 });
    const patient = sem.acquire();
    expect(await gaveUp).toBe(false);

    sem.release();
    await patient;
    expect(sem.active).toBe(1);
    expect(sem.queued).toBe(0);

    sem.release();
    expect(sem.active).toBe(0);
  });

  test('ten callers on one recorder: one grabs, the rest decline quickly', async () => {
    const sem = createSemaphore(1);
    await sem.acquire();                 // the camera that got there first

    const started = Date.now();
    const others = await Promise.all(
      Array.from({ length: 9 }, () => sem.acquire({ timeoutMs: 20 })),
    );
    expect(others.every((v) => v === false)).toBe(true);
    // All nine gave up on their own timeout rather than in series behind each
    // other -- the tenth caller does not wait nine grabs' worth.
    expect(Date.now() - started).toBeLessThan(300);
    expect(sem.queued).toBe(0);
  });
});
