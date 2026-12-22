// "Analyse recordings" gateway (docs/investigation, I-1): only the caller's own
// cameras, AI calls on the caller's JWT, audited. The job itself: investigate.nvrIndex.test.js.

jest.mock('../src/config/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/utils/audit', () => ({ audit: jest.fn() }));
jest.mock('../src/utils/aiTenant', () => ({ aiAuthHeader: (u) => ({ Authorization: `Bearer jwt-for-${u.id}` }) }));
jest.mock('../src/models', () => ({
  Camera: {
    findAll: jest.fn(async ({ where }) => [
      { monitorId: 'm1', name: 'Gate 3', userId: 'u1' },
      { monitorId: 'm9', name: 'Other', userId: 'u2' },
    ].filter((c) => !where?.userId || [].concat(where.userId).includes(c.userId))),
  },
}));
jest.mock('../src/controllers/imports.controller', () => ({ importCameras: async () => [] }));
const mockAi = { post: jest.fn(), get: jest.fn(), delete: jest.fn() };
jest.mock('axios', () => ({ create: () => mockAi }));

const { audit } = require('../src/utils/audit');
const ctrl = require('../src/controllers/investigate.controller');
const v = require('../src/validations/investigate.validation');

const run = (handler, req) => new Promise((resolve, reject) => {
  const res = {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    json(b) { resolve({ status: this.statusCode, body: b }); },
  };
  handler(req, res, (err) => (err ? reject(err) : resolve({ status: res.statusCode })));
});
const JOB = '0b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3';

beforeEach(() => {
  mockAi.post.mockReset();
  mockAi.get.mockReset();
  mockAi.delete.mockReset();
  audit.mockClear();
});

const mockSvc = { start: jest.fn(), get: jest.fn(), list: jest.fn(), cancel: jest.fn(), view: jest.fn((j) => ({ job_id: j.id, camera_code: j.monitorId })) };
jest.mock('../src/services/investigate/nvrIndex', () => ({ service: () => mockSvc }));
const mockLoad = jest.fn(async (userId, monitorId) => ({ camera: { userId, monitorId }, group: { host: 'nvr' }, deviceType: 'hikvision', edge: null }));
jest.mock('../src/controllers/playback.controller', () => ({ nvrPull: { loadCamera: (...a) => mockLoad(...a) } }));

beforeEach(() => { Object.values(mockSvc).forEach((f) => f.mockClear?.()); mockLoad.mockClear(); });

describe('POST /api/investigate/backfill', () => {
  const body = { monitorId: 'm1', from: '2026-12-01T10:00:00.000Z', to: '2026-12-01T11:00:00.000Z' };
  const job = { job_id: JOB, status: 'pulling', from_recorder: { planned_s: 3600 } };

  test('starts a job for the caller\'s camera, AI calls carry the caller\'s JWT, and it is audited', async () => {
    mockSvc.start.mockResolvedValue({ job });
    const out = await run(ctrl.backfill, { user: { id: 'u1' }, body: { ...body, tenant_id: 'evil' } });
    expect(out).toMatchObject({ status: 202, body: { job_id: JOB } });
    const args = mockSvc.start.mock.calls[0][0];
    expect(args).toMatchObject({ monitorId: 'm1', ownerId: 'u1', from: Date.parse(body.from), to: Date.parse(body.to) });
    expect(args.headers().Authorization).toBe('Bearer jwt-for-u1');
    expect(JSON.stringify(args)).not.toContain('evil');
    expect(audit).toHaveBeenCalledWith('investigate.backfill', expect.objectContaining({ targetId: 'm1', meta: expect.objectContaining({ jobId: JOB, fromRecorderSec: 3600 }) }));
  });

  test('someone else\'s camera or an imported video is a 404 and starts nothing', async () => {
    await expect(run(ctrl.backfill, { user: { id: 'u1' }, body: { ...body, monitorId: 'm9' } })).rejects.toMatchObject({ statusCode: 404 });
    await expect(run(ctrl.backfill, { user: { id: 'u1' }, body: { ...body, monitorId: 'file:abc' } })).rejects.toMatchObject({ statusCode: 404 });
    expect(mockSvc.start).not.toHaveBeenCalled();
  });

  test('a range in the future or longer than a day is refused', async () => {
    const later = new Date(Date.now() + 3600_000).toISOString();
    await expect(run(ctrl.backfill, { user: { id: 'u1' }, body: { ...body, from: later, to: new Date(Date.now() + 7200_000).toISOString() } })).rejects.toMatchObject({ statusCode: 422 });
    await expect(run(ctrl.backfill, { user: { id: 'u1' }, body: { ...body, to: '2026-12-03T11:00:00.000Z' } })).rejects.toMatchObject({ statusCode: 422 });
    expect(mockSvc.start).not.toHaveBeenCalled();
  });

  test('a camera already being analysed answers 409 with the running job', async () => {
    mockSvc.start.mockResolvedValue({ conflict: true, job });
    const out = await run(ctrl.backfill, { user: { id: 'u1' }, body });
    expect(out).toMatchObject({ status: 409, body: { job: { job_id: JOB } } });
  });

  test('a sub-user\'s camera filed under themself is found', async () => {
    mockLoad.mockRejectedValueOnce(Object.assign(new Error('Camera not found.'), { statusCode: 404 }));
    mockSvc.start.mockResolvedValue({ job });
    const { Camera } = require('../src/models');
    Camera.findAll.mockImplementationOnce(async () => [{ monitorId: 'm1', name: 'Gate 3', userId: 'sub' }]);
    await run(ctrl.backfill, { user: { id: 'sub', parentUserId: 'u1' }, body });
    expect(mockLoad.mock.calls.map((c) => c[0])).toEqual(['u1', 'sub']);
  });
});

describe('backfill jobs', () => {
  test('list only covers the caller\'s cameras', async () => {
    mockSvc.list.mockReturnValue([{ job_id: 'a' }]);
    const out = await run(ctrl.backfillList, { user: { id: 'u1' }, query: {} });
    expect(mockSvc.list).toHaveBeenCalledWith(['m1']);
    expect(out.body.jobs).toEqual([{ job_id: 'a' }]);
  });

  test('list for someone else\'s camera is a 404', async () => {
    await expect(run(ctrl.backfillList, { user: { id: 'u1' }, query: { monitorId: 'm9' } })).rejects.toMatchObject({ statusCode: 404 });
  });

  test('status of a job on another user\'s camera, or an unknown job, is a 404', async () => {
    mockSvc.get.mockReturnValue({ id: JOB, monitorId: 'm9' });
    await expect(run(ctrl.backfillStatus, { user: { id: 'u1' }, params: { jobId: JOB } })).rejects.toMatchObject({ statusCode: 404 });
    mockSvc.get.mockReturnValue(null);
    await expect(run(ctrl.backfillStatus, { user: { id: 'u1' }, params: { jobId: JOB } })).rejects.toMatchObject({ statusCode: 404 });
  });

  test('cancel checks ownership first, then audits', async () => {
    mockSvc.get.mockReturnValue({ id: JOB, monitorId: 'm1' });
    mockSvc.cancel.mockReturnValue({ job_id: JOB, status: 'pulling', message: 'Stopping…' });
    const out = await run(ctrl.backfillCancel, { user: { id: 'u1' }, params: { jobId: JOB } });
    expect(out.body.message).toBe('Stopping…');
    expect(audit).toHaveBeenCalledWith('investigate.backfill_cancel', expect.objectContaining({ targetId: 'm1' }));

    mockSvc.get.mockReturnValue({ id: JOB, monitorId: 'm9' });
    mockSvc.cancel.mockClear();
    await expect(run(ctrl.backfillCancel, { user: { id: 'u1' }, params: { jobId: JOB } })).rejects.toMatchObject({ statusCode: 404 });
    expect(mockSvc.cancel).not.toHaveBeenCalled();
  });
});

describe('validation', () => {
  const ok = { monitorId: 'm1', from: '2026-12-01T10:00:00Z', to: '2026-12-01T11:00:00Z' };
  test('needs a camera and a forward range', () => {
    expect(v.startBackfill.body.validate(ok).error).toBeUndefined();
    expect(v.startBackfill.body.validate({ ...ok, to: ok.from }).error).toBeDefined();
    expect(v.startBackfill.body.validate({ ...ok, monitorId: undefined }).error).toBeDefined();
    expect(v.startBackfill.body.validate({ ...ok, from: 'yesterday' }).error).toBeDefined();
  });
  test('job id must be a uuid', () => {
    expect(v.backfillJob.params.validate({ jobId: JOB }).error).toBeUndefined();
    expect(v.backfillJob.params.validate({ jobId: '../etc' }).error).toBeDefined();
  });
});
