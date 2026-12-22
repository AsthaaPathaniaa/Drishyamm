// "Analyse recordings" (investigation I-1 backfill): index a camera's past
// footage, fetching from its NVR whatever this server doesn't have.
//
//   1. Ask the AI which parts of the range this server has recordings for
//      (GET /investigate/backfill/coverage). On a server that uploads clips to
//      S3, that is usually only the last few minutes.
//   2. Pull the rest from the camera's NVR in CHUNK pieces, ONE SESSION AT A
//      TIME, with the same RTSP playback pull as recording backfill
//      (recordingBackfill.pullChunk), into a private staging folder
//      (/recordings/_investigate/<job>) that recordingSync never touches.
//   3. Ask the AI to index the range: its own recordings + the staged files
//      (POST /investigate/backfill), and follow that job to the end.
//   4. Delete the staged files. The NVR still has the footage; only the index
//      (tracks, best photos) is kept, with normal retention.
//
// NVR safety (docs/investigation README §6 rule 1): only ever started by a
// person for one camera and a capped range (INVESTIGATE_NVR_MAX_HOURS); one
// pull at a time per job and per camera; only while the NVR has a session
// free below its interactive reserve (nvrLoad.backgroundRoom); gives the
// session back the moment the camera's owner opens Playback / Export on that
// recorder, and carries on after; stops at the first login or network error
// (never retries credentials in a loop). A stretch the NVR has no footage for
// is skipped, not retried.
//
// Job state lives in memory: a backend restart loses running jobs (the page
// shows the range can be started again) and its staged files are swept.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const config = require('../../config/env');
const logger = require('../../config/logger');
const AppError = require('../../utils/AppError');

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const CHUNK_MS = num(process.env.INVESTIGATE_NVR_CHUNK_SEC, 300) * 1000;
const MAX_NVR_MS = num(process.env.INVESTIGATE_NVR_MAX_HOURS, 4) * 3600_000;
const MIN_GAP_MS = 20_000;                 // holes shorter than this between recordings are not worth a pull
const ROOM_WAIT_MS = num(process.env.INVESTIGATE_NVR_ROOM_WAIT_SEC, 600) * 1000;
const ROOM_POLL_MS = 3000;
const AI_POLL_MS = 3000;
const MAX_YIELDS = 20;                     // times one chunk may give its session back to Playback
const JOBS_KEPT = 100;
const STAGING_DIR = process.env.INVESTIGATE_STAGING_DIR
  || path.join(config.streamService?.recordingsDir || '/recordings', '_investigate');

const ACTIVE = new Set(['checking', 'pulling', 'waiting', 'indexing']);

// ── planning (pure) ────────────────────────────────────────────────

/** [from, to] minus the covered spans, dropping holes shorter than minGapMs. */
function gapsOf(from, to, spans, minGapMs = MIN_GAP_MS) {
  const cov = spans.map(([a, b]) => [Math.max(from, a), Math.min(to, b)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  let t = from;
  for (const [a, b] of cov) {
    if (a - t >= minGapMs) out.push([t, a]);
    t = Math.max(t, b);
  }
  if (to - t >= minGapMs) out.push([t, to]);
  return out;
}

/** Gaps cut into pieces of at most chunkMs. */
function chunksOf(gaps, chunkMs = CHUNK_MS) {
  const out = [];
  for (const [a, b] of gaps) for (let s = a; s < b; s += chunkMs) out.push([s, Math.min(b, s + chunkMs)]);
  return out;
}

const totalMs = (ranges) => ranges.reduce((n, [a, b]) => n + (b - a), 0);
const hours = (ms) => (ms / 3600_000).toFixed(ms < 3600_000 * 10 ? 1 : 0).replace(/\.0$/, '');

// ── the service ────────────────────────────────────────────────────

function createService(deps) {
  const {
    ai,                       // axios-like: get/post/delete against smart-cam-ai
    pullChunk,                // recordingBackfill.pullChunk
    nvrLoad,                  // backgroundRoom, track, events
    supportsPlayback,         // (deviceType) → bool
    sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }),
    now = () => Date.now(),
    stagingDir = STAGING_DIR,
    fsx = fs,
  } = deps;

  const jobs = new Map();

  const view = (j) => ({
    job_id: j.id, camera_code: j.monitorId, status: j.status, since: new Date(j.from).toISOString(), until: new Date(j.to).toISOString(),
    progress: Math.round(j.progress * 10000) / 10000,
    message: j.message || null,
    from_recorder: { planned_s: Math.round(totalMs(j.chunks) / 1000), pulled_s: Math.round(j.pulledSec), empty_s: Math.round(j.emptySec) },
    on_server_s: Math.round(j.onServerMs / 1000),
    tracks: j.ai?.tracks ?? 0, footage_s: j.ai?.footage_s ?? 0, skipped_live: j.ai?.skipped_live ?? 0,
    error: j.error || null, created_at: new Date(j.createdAt).toISOString(),
  });

  const isActive = (j) => ACTIVE.has(j.status);
  const activeFor = (monitorId) => [...jobs.values()].find((j) => j.monitorId === monitorId && isActive(j)) || null;

  function forgetOld() {
    const done = [...jobs.values()].filter((j) => !isActive(j)).sort((a, b) => a.createdAt - b.createdAt);
    for (const j of done.slice(0, Math.max(0, jobs.size - JOBS_KEPT))) jobs.delete(j.id);
  }

  function cleanup(j) {
    try { fsx.rmSync(j.dir, { recursive: true, force: true }); } catch (err) {
      logger.warn('investigate nvr index: could not remove staged files', { job: j.id, error: err.message });
    }
  }

  /** Wait until the NVR has a session to spare for background work. false = cancelled or gave up. */
  async function waitForRoom(j) {
    if (j.edge) return true;   // a site relay paces its own replays
    const until = now() + ROOM_WAIT_MS;
    while (nvrLoad.backgroundRoom(j.host, j.ownerId) <= 0) {
      if (j.cancel) return false;
      if (now() > until) return false;
      j.status = 'waiting';
      j.message = 'Waiting for the recorder: someone is watching or exporting its recordings, or it has no free session.';
      // eslint-disable-next-line no-await-in-loop -- polling the recorder's budget
      await sleep(ROOM_POLL_MS);
    }
    return true;
  }

  async function pullAll(j) {
    for (let i = 0; i < j.chunks.length; i++) {
      const [s, e] = j.chunks[i];
      let yields = 0;
      for (;;) {
        if (j.cancel) return;
        // eslint-disable-next-line no-await-in-loop -- one session at a time, in order
        if (!(await waitForRoom(j))) {
          if (j.cancel) return;
          throw Object.assign(new Error('The recorder stayed busy, so its footage could not be fetched. Try again later.'), { public: true });
        }
        j.status = 'pulling';
        j.message = null;
        const outFile = path.join(j.dir, `${s}.mp4`);
        const pj = {
          camera: j.cam.camera, group: j.cam.group || {}, deviceType: j.cam.deviceType, edge: j.cam.edge,
          start: s, end: e, host: j.host, outFile,
        };
        j.inflight = pj;
        const release = j.edge ? () => {} : nvrLoad.track(j.host, 'investigate');
        let r;
        try {
          // eslint-disable-next-line no-await-in-loop
          r = await pullChunk(pj);
        } finally {
          release();
          j.inflight = null;
        }
        if (j.cancel) return;
        if (pj.stopped) {   // the owner opened Playback on this recorder: wait, then this chunk again
          if (++yields > MAX_YIELDS) throw Object.assign(new Error('The recorder kept being needed for playback; try again later.'), { public: true });
          continue;
        }
        if (r.ok) {
          j.staged.push({ path: outFile, start: new Date(s).toISOString(), duration_s: Math.min(r.gotSec, (e - s) / 1000 + 5) });
          j.pulledSec += r.gotSec;
        } else if (r.kind === 'empty') {
          j.emptySec += (e - s) / 1000;
        } else if (r.kind === 'auth') {
          throw Object.assign(new Error('The recorder refused the login. Check the NVR user name and password on this camera.'), { public: true });
        } else if (r.kind === 'host') {
          throw Object.assign(new Error('Could not reach the recorder. Check that it is online and RTSP playback is enabled.'), { public: true });
        } else {
          throw Object.assign(new Error('The recorder is busy; try again in a few minutes.'), { public: true });
        }
        break;
      }
      j.progress = (i + 1) / j.chunks.length;
    }
  }

  /** Start the AI's indexing; one already running on this camera is waited out first. */
  async function startAi(j) {
    const body = { camera_code: j.monitorId, since: new Date(j.from).toISOString(), until: new Date(j.to).toISOString(), files: j.staged };
    for (let tries = 0; tries < 200; tries++) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const { data } = await ai.post('/investigate/backfill', body, { headers: j.headers() });
        return data;
      } catch (err) {
        const st = err.response?.status;
        const detail = err.response?.data?.detail;
        if (st === 409 && !j.cancel) { await sleep(AI_POLL_MS * 2); continue; }   // eslint-disable-line no-await-in-loop
        if (st === 404) throw Object.assign(new Error('Neither this server nor the recorder had footage for this range.'), { public: true });
        throw Object.assign(new Error(typeof detail === 'string' ? detail : `analysis could not start (${st || err.message})`), { public: true });
      }
    }
    throw Object.assign(new Error('Another analysis of this camera did not finish; try again later.'), { public: true });
  }

  async function followAi(j) {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(AI_POLL_MS);
      let data;
      try {
        // eslint-disable-next-line no-await-in-loop
        ({ data } = await ai.get(`/investigate/backfill/${encodeURIComponent(j.aiJobId)}`, { headers: j.headers() }));
      } catch (err) {
        if (err.response?.status === 404) throw Object.assign(new Error('The AI service restarted during the analysis; start it again.'), { public: true });
        continue;   // a blip: ask again
      }
      j.ai = data;
      j.progress = data.progress || 0;
      if (j.cancel && ['queued', 'indexing'].includes(data.status)) {
        // eslint-disable-next-line no-await-in-loop
        await ai.delete(`/investigate/backfill/${encodeURIComponent(j.aiJobId)}`, { headers: j.headers() }).catch(() => {});
      }
      if (data.status === 'ready') return;
      if (data.status === 'cancelled') { j.cancel = true; return; }
      if (data.status === 'failed') throw Object.assign(new Error(data.error || 'analysis failed'), { public: true });
    }
  }

  async function run(j) {
    const onInteractive = (host, userId) => {
      if (j.edge || host !== j.host || (userId ?? null) !== j.ownerId || !j.inflight) return;
      j.inflight.stopped = true;
      try { j.inflight.proc?.kill('SIGTERM'); } catch { /* gone */ }
      logger.info('investigate nvr index: playback opened on this recorder, yielding', { job: j.id });
    };
    nvrLoad.events.on('interactive', onInteractive);
    try {
      if (j.chunks.length) {
        fsx.mkdirSync(j.dir, { recursive: true });
        await pullAll(j);
      }
      if (j.cancel) { j.status = 'cancelled'; return; }
      if (!j.staged.length && !j.onServerMs) {
        j.status = 'failed';
        j.error = 'The recorder had no footage for this range.';
        return;
      }
      j.status = 'indexing';
      j.progress = 0;
      j.message = null;
      const data = await startAi(j);
      j.aiJobId = data.job_id;
      j.ai = data;
      await followAi(j);
      j.status = j.cancel ? 'cancelled' : 'ready';
      j.progress = j.cancel ? j.progress : 1;
    } catch (err) {
      j.status = 'failed';
      j.error = err.public ? err.message : 'Something went wrong while analysing the recordings.';
      logger.warn('investigate nvr index failed', { job: j.id, monitorId: j.monitorId, error: err.message });
    } finally {
      nvrLoad.events.off('interactive', onInteractive);
      j.finishedAt = now();
      cleanup(j);
      logger.info('investigate nvr index finished', {
        job: j.id, monitorId: j.monitorId, status: j.status, pulledSec: Math.round(j.pulledSec), tracks: j.ai?.tracks ?? 0,
      });
    }
  }

  /**
   * Plan and start one job. Throws AppError for what the caller should show.
   * @param {{ cam, ownerId, monitorId, from, to, headers: () => object }} args
   *   cam: playback.controller nvrPull.loadCamera() result
   */
  async function start({ cam, ownerId, monitorId, from, to, headers }) {
    const running = activeFor(monitorId);
    if (running) return { conflict: true, job: view(running) };
    const { data } = await ai.get('/investigate/backfill/coverage', {
      params: { camera_code: monitorId, since: new Date(from).toISOString(), until: new Date(to).toISOString() }, headers: headers(),
    });
    const spans = (data.spans || []).map(([a, b]) => [Date.parse(a), Date.parse(b)]);
    const gaps = gapsOf(from, to, spans);
    const onServerMs = (to - from) - totalMs(gaps);
    const canPull = Boolean(cam.edge) || supportsPlayback(cam.deviceType);
    let chunks = [];
    if (gaps.length && canPull) {
      if (totalMs(gaps) > MAX_NVR_MS) {
        throw new AppError(`That would fetch ${hours(totalMs(gaps))} hours from the recorder, which replays in about real time. `
          + `Pick at most ${hours(MAX_NVR_MS)} hours.`, 422);
      }
      chunks = chunksOf(gaps);
    } else if (gaps.length && onServerMs <= 0) {
      throw new AppError(`Footage can't be fetched from this camera's recorder ("${cam.deviceType}" playback isn't supported), `
        + 'and this server has no recordings for that time.', 422);
    }
    const id = randomUUID();
    const j = {
      id, monitorId, ownerId, cam, from, to, chunks, onServerMs, headers,
      edge: Boolean(cam.edge),
      host: cam.edge ? `edge:${cam.edge.site}_${cam.edge.token}` : String(cam.group?.host ?? cam.camera.host),
      dir: path.join(stagingDir, id),
      status: chunks.length ? 'pulling' : 'indexing', progress: 0, pulledSec: 0, emptySec: 0, staged: [],
      createdAt: now(), cancel: false, inflight: null, ai: null,
    };
    jobs.set(id, j);
    forgetOld();
    j.done = run(j);
    return { job: view(j), _job: j };
  }

  function get(id) { return jobs.get(id) || null; }

  function list(monitorIds) {
    const mine = new Set(monitorIds);
    return [...jobs.values()].filter((j) => mine.has(j.monitorId)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map(view);
  }

  function cancel(j) {
    if (!isActive(j)) return view(j);
    j.cancel = true;
    if (j.inflight) { try { j.inflight.proc?.kill('SIGTERM'); } catch { /* gone */ } }
    j.message = 'Stopping…';
    return view(j);
  }

  /** Staged folders left by a crash or restart (nothing in memory refers to them). */
  function sweep() {
    let names = [];
    try { names = fsx.readdirSync(stagingDir); } catch { return; }
    for (const n of names) if (!jobs.has(n)) { try { fsx.rmSync(path.join(stagingDir, n), { recursive: true, force: true }); } catch { /* best effort */ } }
  }

  return { start, get, list, cancel, view, sweep, isActive, _jobs: jobs };
}

let _default = null;
function service() {
  if (_default) return _default;
  const axios = require('axios');
  const vendors = require('../vendors');
  _default = createService({
    ai: axios.create({ baseURL: process.env.AI_SERVICE_URL || 'http://smart-cam-ai:8001', timeout: 30_000 }),
    pullChunk: (job) => require('../recordingBackfill.service').pullChunk(job),
    nvrLoad: require('../nvrLoad.service'),
    supportsPlayback: (t) => vendors.supportsPlayback(t),
  });
  _default.sweep();
  return _default;
}

module.exports = { service, createService, gapsOf, chunksOf, STAGING_DIR };
