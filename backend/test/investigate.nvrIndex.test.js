// "Analyse recordings" with NVR fetch (investigation I-1): what is fetched from
// the recorder, the NVR-safety rules, and the hand-over to the AI.

jest.mock('../src/config/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createService, gapsOf, chunksOf } = require('../src/services/investigate/nvrIndex');

const T0 = Date.parse('2026-12-01T10:00:00Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

describe('planning', () => {
  test('the range minus what the server has, ignoring tiny holes', () => {
    expect(gapsOf(T0, T0 + 60 * MIN, [])).toEqual([[T0, T0 + 60 * MIN]]);
    expect(gapsOf(T0, T0 + 60 * MIN, [[T0 + 10 * MIN, T0 + 20 * MIN], [T0 + 20 * MIN + 5000, T0 + 30 * MIN]]))
      .toEqual([[T0, T0 + 10 * MIN], [T0 + 30 * MIN, T0 + 60 * MIN]]);
    expect(gapsOf(T0, T0 + 60 * MIN, [[T0 - MIN, T0 + 61 * MIN]])).toEqual([]);
  });

  test('gaps are cut into chunks', () => {
    expect(chunksOf([[T0, T0 + 12 * MIN]], 5 * MIN)).toEqual([
      [T0, T0 + 5 * MIN], [T0 + 5 * MIN, T0 + 10 * MIN], [T0 + 10 * MIN, T0 + 12 * MIN]]);
  });
});

function harness({ spans = [], pulls = {}, room = () => 1, aiJobs = ['ready'], deviceType = 'hikvision', edge = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-index-'));
  const events = new EventEmitter();
  const tracked = [];
  const pulled = [];
  const posted = [];
  let aiPolls = 0;
  const nvrLoad = {
    events,
    backgroundRoom: jest.fn(room),
    track: jest.fn((host, kind) => { tracked.push([host, kind]); return () => tracked.push(['released', kind]); }),
  };
  const pullChunk = jest.fn(async (job) => {
    pulled.push([job.start, job.end, job.host, path.dirname(job.outFile)]);
    const r = typeof pulls === 'function' ? await pulls(job) : (pulls[job.start] || { ok: true, gotSec: (job.end - job.start) / 1000 });
    if (r.ok) fs.writeFileSync(job.outFile, 'video');
    return r;
  });
  const ai = {
    get: jest.fn(async (url) => {
      if (url === '/investigate/backfill/coverage') return { data: { spans: spans.map(([a, b]) => [iso(a), iso(b)]) } };
      const st = aiJobs[Math.min(aiPolls++, aiJobs.length - 1)];
      return { data: { job_id: 'ai1', status: st, progress: st === 'ready' ? 1 : 0.5, tracks: 7, footage_s: 600, skipped_live: 0, error: st === 'failed' ? 'boom' : null } };
    }),
    post: jest.fn(async (url, body) => { posted.push(body); return { data: { job_id: 'ai1', status: 'queued', tracks: 0 } }; }),
    delete: jest.fn(async () => ({ data: {} })),
  };
  const svc = createService({
    ai, pullChunk, nvrLoad, supportsPlayback: (t) => ['hikvision', 'dahua'].includes(t),
    sleep: async () => {}, stagingDir: dir,
  });
  const cam = { camera: { userId: 'owner', host: '10.0.0.5', monitorId: 'm1' }, group: { host: '10.0.0.9' }, deviceType, edge };
  const start = (from = T0, to = T0 + 12 * MIN) => svc.start({ cam, ownerId: 'owner', monitorId: 'm1', from, to, headers: () => ({ Authorization: 'jwt' }) });
  return { svc, start, ai, nvrLoad, events, tracked, pulled, posted, dir, pullChunk };
}

describe('a run', () => {
  test('fetches only what the server lacks, one chunk at a time, then hands everything to the AI and cleans up', async () => {
    const h = harness({ spans: [[T0 + 5 * MIN, T0 + 10 * MIN]] });
    const { job, _job } = await h.start();
    expect(job.from_recorder.planned_s).toBe(7 * 60);
    expect(job.on_server_s).toBe(5 * 60);
    await _job.done;
    expect(h.pulled.map((p) => [p[0], p[1]])).toEqual([[T0, T0 + 5 * MIN], [T0 + 10 * MIN, T0 + 12 * MIN]]);
    expect(h.pulled.every((p) => p[2] === '10.0.0.9' && p[3] === path.join(h.dir, _job.id))).toBe(true);
    expect(h.tracked.filter(([k]) => k !== 'released')).toEqual([['10.0.0.9', 'investigate'], ['10.0.0.9', 'investigate']]);
    expect(h.tracked.filter(([k]) => k === 'released')).toHaveLength(2);
    const [body] = h.posted;
    expect(body.camera_code).toBe('m1');
    expect(body.files.map((f) => [f.start, f.duration_s])).toEqual([[iso(T0), 300], [iso(T0 + 10 * MIN), 120]]);
    expect(h.svc.view(_job)).toMatchObject({ status: 'ready', tracks: 7, progress: 1 });
    expect(fs.existsSync(_job.dir)).toBe(false);
  });

  test('everything already on the server: no NVR pull at all', async () => {
    const h = harness({ spans: [[T0 - MIN, T0 + 13 * MIN]] });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).not.toHaveBeenCalled();
    expect(h.posted[0].files).toEqual([]);
    expect(_job.status).toBe('ready');
  });

  test('a stretch the NVR has nothing for is skipped, not retried', async () => {
    const h = harness({ pulls: { [T0]: { ok: false, kind: 'empty', gotSec: 0 } } });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).toHaveBeenCalledTimes(3);
    expect(h.posted[0].files).toHaveLength(2);
    expect(h.svc.view(_job).from_recorder.empty_s).toBe(300);
  });

  test('the recorder had nothing at all and the server neither: failed, the AI is not asked', async () => {
    const h = harness({ pulls: () => ({ ok: false, kind: 'empty', gotSec: 0 }) });
    const { _job } = await h.start();
    await _job.done;
    expect(_job.status).toBe('failed');
    expect(_job.error).toMatch(/no footage/);
    expect(h.ai.post).not.toHaveBeenCalled();
  });

  test('a refused login stops at once: never retried in a loop', async () => {
    const h = harness({ pulls: () => ({ ok: false, kind: 'auth', gotSec: 0 }) });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).toHaveBeenCalledTimes(1);
    expect(_job.status).toBe('failed');
    expect(_job.error).toMatch(/refused the login/);
    expect(fs.existsSync(_job.dir)).toBe(false);
  });

  test('an unreachable recorder stops at once', async () => {
    const h = harness({ pulls: () => ({ ok: false, kind: 'host', gotSec: 0 }) });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).toHaveBeenCalledTimes(1);
    expect(_job.error).toMatch(/reach the recorder/);
  });

  test('waits while the recorder has no session to spare, then carries on', async () => {
    let calls = 0;
    const h = harness({ room: () => (++calls <= 3 ? 0 : 1) });
    const { _job } = await h.start();
    await _job.done;
    expect(h.nvrLoad.backgroundRoom).toHaveBeenCalledWith('10.0.0.9', 'owner');
    expect(_job.status).toBe('ready');
  });

  test('the owner opening Playback on that recorder: the pull gives its session back and the chunk is fetched again', async () => {
    let first = true;
    const h = harness({
      pulls: async (job) => {
        if (first && job.start === T0) {
          first = false;
          h.events.emit('interactive', '10.0.0.9', 'owner');
          return { ok: false, kind: 'empty', gotSec: 0 };
        }
        return { ok: true, gotSec: (job.end - job.start) / 1000 };
      },
    });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pulled.map((p) => p[0])).toEqual([T0, T0, T0 + 5 * MIN, T0 + 10 * MIN]);
    expect(h.posted[0].files).toHaveLength(3);
  });

  test('another user\'s playback on the same recorder does not stop the pull', async () => {
    const h = harness({
      pulls: async (job) => {
        if (job.start === T0) h.events.emit('interactive', '10.0.0.9', 'someone-else');
        return { ok: true, gotSec: (job.end - job.start) / 1000 };
      },
    });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).toHaveBeenCalledTimes(3);
  });

  test('cancel during the fetch stops before the next chunk and never asks the AI', async () => {
    const h = harness({
      pulls: async (job) => {
        if (job.start === T0) h.svc.cancel(h.svc._jobs.values().next().value);
        return { ok: true, gotSec: 300 };
      },
    });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).toHaveBeenCalledTimes(1);
    expect(_job.status).toBe('cancelled');
    expect(h.ai.post).not.toHaveBeenCalled();
    expect(fs.existsSync(_job.dir)).toBe(false);
  });

  test('the AI failing is reported', async () => {
    const h = harness({ aiJobs: ['indexing', 'failed'] });
    const { _job } = await h.start();
    await _job.done;
    expect(_job).toMatchObject({ status: 'failed', error: 'boom' });
  });
});

describe('starting', () => {
  test('more than the NVR cap is refused up front with the reason', async () => {
    const h = harness();
    await expect(h.start(T0, T0 + 10 * 3600_000)).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/real time/) });
    expect(h.pullChunk).not.toHaveBeenCalled();
  });

  test('a recorder brand without playback and nothing on the server: refused', async () => {
    const h = harness({ deviceType: 'generic' });
    await expect(h.start()).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/playback isn't supported/) });
  });

  test('a recorder brand without playback but some footage on the server: indexes what there is', async () => {
    const h = harness({ deviceType: 'generic', spans: [[T0, T0 + 6 * MIN]] });
    const { _job } = await h.start();
    await _job.done;
    expect(h.pullChunk).not.toHaveBeenCalled();
    expect(_job.status).toBe('ready');
  });

  test('one job per camera: a second start returns the running one', async () => {
    const h = harness({ pulls: () => new Promise(() => {}) });   // the first never finishes
    const first = await h.start();
    const second = await h.start();
    expect(second).toMatchObject({ conflict: true, job: { job_id: first.job.job_id } });
  });

  test('a site-relay camera is paced by its relay: no NVR budget check', async () => {
    const h = harness({ edge: { site: 's1', token: 'tk' } });
    const { _job } = await h.start();
    await _job.done;
    expect(h.nvrLoad.backgroundRoom).not.toHaveBeenCalled();
    expect(h.nvrLoad.track).not.toHaveBeenCalled();
    expect(h.pulled[0][2]).toBe('edge:s1_tk');
  });

  test('sweep removes staged folders no job refers to', () => {
    const h = harness();
    fs.mkdirSync(path.join(h.dir, 'left-by-a-crash'));
    h.svc.sweep();
    expect(fs.readdirSync(h.dir)).toEqual([]);
  });
});
