// Noise suppression setting: only the caller's own cameras change, and their
// live sound restarts so the new level is heard at once.
const { Camera } = require('../src/models');
const liveAudio = require('../src/services/liveAudio.service');
const relay = require('../src/services/liveRelay.service');
const streamService = require('../src/services/stream.service');
const nvrFocus = require('../src/services/nvrFocus.service');
const ctrl = require('../src/controllers/cameraGroup.controller');
const streamCtrl = require('../src/controllers/stream.controller');

function call(handler, req) {
  return new Promise((resolve) => {
    const res = { json: (data) => resolve({ data }), status() { return this; } };
    handler({ user: { id: 'u1' }, params: {}, query: {}, body: {}, ...req }, res, (err) => resolve({ err }));
  });
}

let restart;
beforeEach(() => { restart = jest.spyOn(liveAudio, 'restartCameraAudio').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

test('one camera: saved, and its live sound restarts', async () => {
  const update = jest.fn();
  const find = jest.spyOn(Camera, 'findOne').mockResolvedValue({ update });
  const { data } = await call(ctrl.setCameraNoiseSuppression, { params: { groupId: 'g', monitorId: 'm1' }, body: { noiseSuppression: 'light' } });
  expect(find.mock.calls[0][0].where).toEqual({ monitorId: 'm1', groupId: 'g', userId: 'u1' });
  expect(update).toHaveBeenCalledWith({ noiseSuppression: 'light' });
  expect(restart).toHaveBeenCalledWith('m1');
  expect(data).toEqual({ success: true, monitorId: 'm1', noiseSuppression: 'light' });
});

test("another user's camera is not found and nothing restarts", async () => {
  jest.spyOn(Camera, 'findOne').mockResolvedValue(null);
  const { err } = await call(ctrl.setCameraNoiseSuppression, { params: { groupId: 'g', monitorId: 'x' }, body: { noiseSuppression: 'light' } });
  expect(err.statusCode).toBe(404);
  expect(restart).not.toHaveBeenCalled();
});

test('bulk: only owned cameras are updated and restarted', async () => {
  jest.spyOn(Camera, 'findAll').mockResolvedValue([{ id: 1, monitorId: 'm1' }]);
  const update = jest.spyOn(Camera, 'update').mockResolvedValue([1]);
  const { data } = await call(ctrl.setCamerasNoiseSuppressionBulk, { params: { groupId: 'g' }, body: { monitorIds: ['m1', 'foreign'], noiseSuppression: 'strong' } });
  expect(update).toHaveBeenCalledWith({ noiseSuppression: 'strong' }, { where: { id: [1] } });
  expect(restart.mock.calls).toEqual([['m1']]);
  expect(data.count).toBe(1);
});

test('live audio ticket carries the level', async () => {
  jest.spyOn(Camera, 'findOne').mockResolvedValue({ monitorId: 'm1', noiseSuppression: 'strong' });
  jest.spyOn(nvrFocus, 'unparkCamera').mockResolvedValue();
  jest.spyOn(streamService, 'ensureLivePath').mockResolvedValue('cam_m1_sub');
  jest.spyOn(streamService, 'liveNvrUrl').mockReturnValue('rtsp://nvr/1');
  const issue = jest.spyOn(relay, 'issueAudioTicket').mockReturnValue('t');
  const { data, err } = await call(streamCtrl.liveTicket, { params: { monitorId: 'm1' }, query: { audio: '1' } });
  expect(err).toBeUndefined();
  expect(data.ticket).toBe('t');
  expect(issue).toHaveBeenCalledWith(expect.objectContaining({ noiseLevel: 'strong' }));
});
