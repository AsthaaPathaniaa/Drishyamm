/**
 * Find a person / Where they went, through the gateway.
 *
 * Both pages used to call smart-cam-ai straight from the browser with no login
 * on the request. The AI reads the tenant off the Authorization JWT this
 * backend mints per organisation, so an unauthenticated call was not answering
 * for the organisation whose operator was looking at the screen — a face
 * enrolled under Known people was invisible in Find a person. Three things
 * therefore have to hold, and each breaks silently:
 *
 *   1. every forwarded request carries THAT organisation's token, and two
 *      organisations never get each other's. This is the whole fix, and a
 *      missing header does not fail — the AI falls back to its dev-bypass
 *      default tenant and answers with somebody else's people;
 *   2. only the named query parameters are relayed. `req.query` forwarded
 *      whole would let the page pass the AI parameters this gate never saw;
 *   3. the status the AI chose survives the hop, because the page shows a
 *      different sentence for "no access" than for "not reachable", and
 *      flattening a 403 into a 502 tells an operator to wait out an outage
 *      that is not happening.
 */

jest.mock('../src/models', () => ({
  AIEvent: {}, Camera: { findAll: jest.fn() }, CameraGroup: {}, RestrictedZone: {},
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(),
  assertFeature: jest.fn(),
  getAiEntitledUserIds: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const mockGet = jest.fn();
jest.mock('axios', () => ({
  get: (...a) => mockGet(...a),
  post: jest.fn(),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const { aiTenantId } = require('../src/utils/aiTenant');
const requireFeature = require('../src/middleware/requireFeature');
const { assertFeature } = require('../src/services/entitlements.service');
const { runMw } = require('./helpers/mw');
const ctrl = require('../src/controllers/ai.controller');

const SECRET = 'ai-shared-secret-that-is-at-least-32-chars!!';
let savedSecret;
beforeEach(() => {
  jest.clearAllMocks();
  savedSecret = config.aiJwt.secret;
  config.aiJwt.secret = SECRET;
});
afterEach(() => { config.aiJwt.secret = savedSecret; });

/** Run a proxy handler; resolves with the JSON body, or the error it threw. */
function call(handler, { query = {}, user = { id: 'owner-1' } } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ res, body }); return this; },
    };
    Promise.resolve(handler({ query, user }, res, (err) => resolve({ res, err })))
      .catch(reject);
  });
}

/** The axios options of the call the handler made. */
const sent = (i = 0) => mockGet.mock.calls[i][1];
const sentUrl = (i = 0) => mockGet.mock.calls[i][0];

/** The tenant smart-cam-ai would read off the forwarded Authorization header. */
function forwardedTenant(i = 0) {
  const header = sent(i).headers.Authorization;
  expect(header).toMatch(/^Bearer /);
  return jwt.verify(header.slice(7), SECRET, {
    algorithms: ['HS256'], audience: config.aiJwt.audience, issuer: config.aiJwt.issuer,
  }).tid;
}

/** An axios error shaped like a response from upstream. */
const upstream = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
  response: { status, data },
});

describe('each organisation searches with its own token', () => {
  test('two organisations get two different tenants, each its own', async () => {
    mockGet.mockResolvedValue({ data: { items: [], total: 0 } });

    await call(ctrl.searchPersonnel, { query: { q: 'ravi' }, user: { id: 'owner-1' } });
    await call(ctrl.searchPersonnel, { query: { q: 'ravi' }, user: { id: 'owner-2' } });

    expect(forwardedTenant(0)).toBe(aiTenantId({ id: 'owner-1' }));
    expect(forwardedTenant(1)).toBe(aiTenantId({ id: 'owner-2' }));
    // The same query, two organisations, two tenants. Without this the AI
    // answers both from one gallery and each sees the other's people.
    expect(forwardedTenant(0)).not.toBe(forwardedTenant(1));
  });

  test("a sub-user searches inside its parent's organisation, not a tenant of its own", async () => {
    mockGet.mockResolvedValue({ data: { items: [] } });
    await call(ctrl.searchPersonnel, { user: { id: 'member-7', parentUserId: 'owner-1' } });
    expect(forwardedTenant()).toBe(aiTenantId({ id: 'owner-1' }));
  });

  test('the journey call is scoped the same way', async () => {
    mockGet.mockResolvedValue({ data: { stops: [] } });
    await call(ctrl.journeyMap, { query: { person_id: 'p1' }, user: { id: 'owner-2' } });
    expect(forwardedTenant()).toBe(aiTenantId({ id: 'owner-2' }));
    expect(sent().headers['X-Service-Token']).toBeDefined();
  });

  test('a browser cannot name the tenant: a tenant_id on the query is not forwarded', async () => {
    mockGet.mockResolvedValue({ data: { items: [] } });
    await call(ctrl.searchPersonnel, {
      query: { q: 'ravi', tenant_id: aiTenantId({ id: 'owner-2' }) },
      user: { id: 'owner-1' },
    });
    expect(sent().params).toEqual({ q: 'ravi' });
    expect(forwardedTenant()).toBe(aiTenantId({ id: 'owner-1' }));
  });
});

describe('what reaches the AI service', () => {
  test('search forwards its own parameters and drops everything else', async () => {
    mockGet.mockResolvedValue({ data: { items: [] } });
    await call(ctrl.searchPersonnel, {
      query: {
        q: 'ravi', role: 'staff', limit: '50', offset: '25', active_only: 'false',
        max_depth: '20', order_by: 'id; drop', '': 'x',
      },
    });
    expect(sentUrl()).toMatch(/\/personnel\/search$/);
    expect(sent().params).toEqual({
      q: 'ravi', role: 'staff', limit: '50', offset: '25', active_only: 'false',
    });
  });

  test('journey forwards its own parameters and drops everything else', async () => {
    mockGet.mockResolvedValue({ data: { stops: [] } });
    await call(ctrl.journeyMap, {
      query: {
        person_id: 'p1', camera_id: 'c1', track_id: 't1', q: 'ravi',
        since_hours: '168', limit: '400', max_depth: '20',
      },
    });
    expect(sentUrl()).toMatch(/\/journey\/map$/);
    expect(sent().params).toEqual({
      person_id: 'p1', camera_id: 'c1', track_id: 't1', q: 'ravi',
      since_hours: '168', limit: '400',
    });
  });

  test('a blank parameter is dropped, not sent as an empty string', async () => {
    // `?q=` is what an empty search box produces. Forwarded, the AI reads it as
    // a filter matching nothing instead of defaulting to "no filter".
    mockGet.mockResolvedValue({ data: { items: [] } });
    await call(ctrl.searchPersonnel, { query: { q: '', role: undefined, limit: 50 } });
    expect(sent().params).toEqual({ limit: '50' });
  });

  test('the AI payload is relayed verbatim — the page reads the shape it always read', async () => {
    const payload = { items: [{ id: 'p1' }], total: 1, stats: { total_people: 1 }, limit: 50, offset: 0 };
    mockGet.mockResolvedValue({ data: payload });
    const { body } = await call(ctrl.searchPersonnel, { query: { q: 'ravi' } });
    expect(body).toEqual(payload);
  });
});

describe('the status the AI chose survives the hop', () => {
  test.each([
    [401, 'who you are'],
    [403, 'what this organisation may read'],
    [404, 'a person or seed camera that is not there'],
    [422, 'a parameter the AI refused'],
  ])('%i passes through (%s)', async (status) => {
    mockGet.mockRejectedValue(upstream(status, { detail: 'nope' }));
    const search = await call(ctrl.searchPersonnel, { query: { q: 'x' } });
    const journey = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    expect(search.err.statusCode).toBe(status);
    expect(journey.err.statusCode).toBe(status);
  });

  test('a 403 never arrives as a 502 — the page shows a different sentence for each', async () => {
    mockGet.mockRejectedValue(upstream(403, { detail: 'tenant not permitted' }));
    const { err } = await call(ctrl.searchPersonnel, { query: { q: 'x' } });
    expect(err.statusCode).not.toBe(502);
    expect(err.statusCode).toBe(403);
  });

  test.each([500, 503, 418])('%i becomes a 502: not the operator\'s problem', async (status) => {
    mockGet.mockRejectedValue(upstream(status, { detail: 'boom' }));
    const { err } = await call(ctrl.searchPersonnel, { query: { q: 'x' } });
    expect(err.statusCode).toBe(502);
  });

  test('a timeout or refused connection becomes a 502, not a silent empty result', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }));
    const { err, body } = await call(ctrl.searchPersonnel, { query: { q: 'x' } });
    expect(body).toBeUndefined();          // never an empty list dressed as success
    expect(err.statusCode).toBe(502);
  });

  test("a 422's detail list is not shown as a message: it is not a sentence", async () => {
    mockGet.mockRejectedValue(upstream(422, { detail: [{ loc: ['query', 'limit'], msg: 'ensure <= 100' }] }));
    const { err } = await call(ctrl.searchPersonnel, { query: { limit: '5000' } });
    expect(err.statusCode).toBe(422);
    expect(typeof err.message).toBe('string');
    expect(err.message).toMatch(/refused by the AI service/);
  });
});

describe('the feature gate in front of both routes', () => {
  // ai.routes.js puts TRACKING = requireFeature('person_search', 'person_tracker',
  // 'journey_map') on both. The gate is the boundary; hiding the page in the SPA
  // is only UX.
  const TRACKING = requireFeature('person_search', 'person_tracker', 'journey_map');

  test('an account without any of the three features is refused with 403', async () => {
    const denied = Object.assign(new Error('Feature not enabled'), { statusCode: 403 });
    assertFeature.mockRejectedValueOnce(denied);
    const { passed, err } = await runMw(TRACKING, { user: { id: 'owner-9' } });
    expect(passed).toBe(false);
    expect(err.statusCode).toBe(403);
    // And nothing was asked of the AI on that account's behalf.
    expect(mockGet).not.toHaveBeenCalled();
  });

  test('any one of the three features is enough', async () => {
    assertFeature.mockResolvedValueOnce(undefined);
    const { passed } = await runMw(TRACKING, { user: { id: 'owner-1' } });
    expect(passed).toBe(true);
    expect(assertFeature).toHaveBeenCalledWith('owner-1', ['person_search', 'person_tracker', 'journey_map']);
  });
});
