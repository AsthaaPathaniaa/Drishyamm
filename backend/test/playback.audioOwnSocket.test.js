// Recorded playback is video only; its sound comes on its own audio-only
// socket (POST /api/playback/nvr/audio → liveAudio), the way live view's does
// (PR #9). Muxed into the replay, every late NVR audio packet held the
// picture back in MediaSource and recordings stuttered.

jest.mock('../src/config/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/config/env', () => ({ streamService: { hlsUrl: 'http://hls', webrtcUrl: 'http://rtc' } }));
jest.mock('../src/models', () => ({ Camera: {}, CameraGroup: {} }));
jest.mock('../src/services/vendors', () => ({
  supportsPlayback: () => true,
  buildPlaybackPath: (_t, _ch, s, e) => `/replay?s=${s}&e=${e}`,
}));
jest.mock('../src/services/streamRouter.service', () => ({ buildRtspUrl: ({ path }) => `rtsp://nvr${path}` }));
jest.mock('../src/services/drishyamStreaming.service', () => ({ api: { delete: jest.fn() } }));
jest.mock('../src/services/nvrRecordingSearch.service', () => ({}));
jest.mock('../src/services/edgeRelay.service', () => ({ closeReplay: jest.fn(), parseEdgeCamera: () => null }));
jest.mock('../src/services/transcoder.service', () => ({ OPEN_PRIORITY: { main: 0, view: 1, warm: 2 } }));
const mockTicket = jest.fn(() => 'tkt');
jest.mock('../src/services/liveRelay.service', () => ({
  stopRelay: jest.fn(), isRunning: () => true, sessionsOnHost: () => 0, issueAudioTicket: (o) => mockTicket(o),
}));
const mockStopAudio = jest.fn();
jest.mock('../src/services/liveAudio.service', () => ({ stopAudio: (k) => mockStopAudio(k) }));
const mockSpawn = jest.fn(() => ({ stderr: { on() {} }, on() {}, kill() {} }));
jest.mock('node:child_process', () => ({ spawn: (...a) => mockSpawn(...a) }));

const ctrl = require('../src/controllers/playback.controller');
const { sessions, stopSession } = ctrl._internals;

const cam = (over = {}) => ({
  camera: { monitorId: 'm1', host: '10.0.0.1', userId: 'u1', channel: 1 },
  group: { host: '10.0.0.1', port: 554 }, deviceType: 'hikvision', edge: null, ...over,
});

// Call an asyncHandler-wrapped controller; resolves with the JSON or the error.
function call(handler, body, userId = 'u1') {
  return new Promise((resolve) => {
    const res = { json: (d) => resolve({ data: d }), status() { return res; } };
    handler({ body, query: {}, user: { id: userId } }, res, (err) => resolve({ err }));
  });
}

beforeEach(() => { sessions.clear(); mockTicket.mockClear(); mockStopAudio.mockClear(); mockSpawn.mockClear(); });

test('the HLS replay transcode carries no audio', () => {
  ctrl._internals.spawnTranscode('pb_m1_1', 'rtsp://nvr/replay');
  const args = mockSpawn.mock.calls[0][1];
  expect(args).toContain('-an');
  expect(args).not.toContain('-c:a');
  stopSession('pb_m1_1');
});

test('audio ticket: replays the NVR from `at`, directly, at view priority', async () => {
  sessions.set('pb_m1_1', { userId: 'u1', cam: cam(), endMs: 9000, timer: null });
  const { data } = await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 4000 });
  expect(data).toEqual({ success: true, audio: true, ticket: 'tkt', at: 4000 });
  expect(mockTicket).toHaveBeenCalledWith(expect.objectContaining({
    monitorId: 'm1', path: 'pb_m1_1', nvrUrl: 'rtsp://nvr/replay?s=4000&e=9000',
    direct: true, priority: 1, noAudioKey: 'pb|m1',
  }));
});

test('audio ticket carries the camera\'s noise suppression level', async () => {
  const c = cam();
  c.camera.noiseSuppression = 'strong';
  sessions.set('pb_m1_1', { userId: 'u1', cam: c, endMs: 9000, timer: null });
  await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 4000 });
  expect(mockTicket).toHaveBeenCalledWith(expect.objectContaining({ noiseLevel: 'strong' }));
});

test('a new position stops the previous position\'s sound, and stopping the session stops it too', async () => {
  sessions.set('pb_m1_1', { userId: 'u1', cam: cam(), endMs: 9000, timer: null });
  await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 1000 });
  await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 5000 });
  expect(mockStopAudio).toHaveBeenCalledWith('rtsp://nvr/replay?s=1000&e=9000');
  stopSession('pb_m1_1');
  expect(mockStopAudio).toHaveBeenLastCalledWith('rtsp://nvr/replay?s=5000&e=9000');
});

test('another user\'s session is not found', async () => {
  sessions.set('pb_m1_1', { userId: 'u1', cam: cam(), endMs: 9000, timer: null });
  const { err } = await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 1000 }, 'u2');
  expect(err.statusCode).toBe(404);
  expect(mockTicket).not.toHaveBeenCalled();
});

test('site-relay cameras answer audio:false (their relay cannot open a second replay)', async () => {
  sessions.set('pb_m1_1', { userId: 'u1', cam: cam({ edge: { site: 's' } }), endMs: 9000, timer: null });
  const { data } = await call(ctrl.startNvrPlaybackAudio, { pathName: 'pb_m1_1', at: 1000 });
  expect(data).toEqual({ success: true, audio: false });
});
