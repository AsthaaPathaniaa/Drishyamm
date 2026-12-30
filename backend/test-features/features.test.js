// Feature checks: the real backend, a real MySQL built from the migrations, and
// the same HTTP requests the website sends. Each test is one feature area; a
// failure names the feature that a change broke. How to add one: README.md here.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let base;
let models;
let app;
let stub;
let server;
const stubCalls = [];              // what the backend asked the media server / AI service

/** One request. Returns { status, body, headers }. */
async function api(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = text;
  try { json = JSON.parse(text); } catch { /* not JSON: keep the text */ }
  return { status: res.status, body: json, headers: res.headers };
}

/** Like api(), but fails with the server's own message when the status is unexpected. */
async function ok(status, method, url, opts) {
  const r = await api(method, url, opts);
  if (r.status !== status) {
    throw new Error(`${method} ${url}: expected ${status}, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  }
  return r.body;
}

const PASSWORD = 'FeaturePass123';
let n = 0;
async function newAccount(tier = 'ai_vms') {
  n += 1;
  const email = `owner${n}@example.com`;
  const r = await ok(201, 'POST', '/auth/register', { body: { name: `Owner ${n}`, email, password: PASSWORD, tier } });
  const user = await models.User.findOne({ where: { email } });
  return { email, id: user.id, token: r.token, refreshToken: r.refreshToken };
}
async function newDevice(owner, channels = 2) {
  n += 1;
  const r = await ok(201, 'POST', '/groups', {
    token: owner.token,
    // 127.0.0.x: nothing listens there, so no real recorder is ever contacted.
    body: { name: `NVR ${n}`, host: `127.0.0.${n + 1}`, httpPort: 9, username: 'admin', password: 'nvr-secret', totalChannels: channels, deviceType: 'hikvision' },
  });
  return r.data;
}
/** Switch account features the way the admin console stores them. */
async function setFeatures(owner, features) {
  await models.Subscription.update({ features }, { where: { userId: owner.id } });
  require('../src/services/entitlements.service').clearEntitlementCache();
}

let owner;      // AI+VMS account used by most tests
let other;      // a second customer: must never see the first one's data
let device;
let cam;

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      stubCalls.push({ method: req.method, url: req.url, body });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ items: [], pageCount: 1, itemCount: 0 }));
    });
  });
  const { port } = new URL(process.env.STREAM_SERVICE_API_URL);
  await new Promise((resolve, reject) => { stub.once('error', reject); stub.listen(Number(port), '127.0.0.1', resolve); });

  models = require('../src/models');
  app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => { if (server) server.close(r); else r(); });
  stub?.closeAllConnections();
  await new Promise((r) => { if (stub) stub.close(r); else r(); });
  await models?.sequelize.close();
  fs.rmSync(process.env.STREAM_SERVICE_RECORDINGS_DIR, { recursive: true, force: true });
});

test('1. Database: the migrations create every column the code uses, with a matching type', async () => {
  const kind = (t) => {
    if (/char|string|text|enum|json|uuid/i.test(t)) return 'text';
    if (/int|decimal|float|double|bool/i.test(t)) return 'number';
    return /date|time/i.test(t) ? 'date' : 'other';
  };
  const problems = [];
  for (const model of Object.values(models.sequelize.models)) {
    const table = await models.sequelize.getQueryInterface().describeTable(model.getTableName()).catch(() => null);
    if (!table) { problems.push(`${model.name}: table missing`); continue; }
    for (const attr of Object.values(model.rawAttributes)) {
      if (attr.type.key === 'VIRTUAL') continue;
      const col = table[attr.field];
      if (!col) problems.push(`${model.name}.${attr.field}: column missing`);
      else if (kind(col.type) !== kind(attr.type.key)) problems.push(`${model.name}.${attr.field}: code says ${attr.type.key}, database has ${col.type}`);
    }
  }
  expect(problems).toEqual([]);
});

// Separate from check 1, so a forgotten migration is reported there by column name
// instead of only failing the sign-up below.
describe('Features', () => {
beforeAll(async () => {
  owner = await newAccount('ai_vms');
  other = await newAccount('ai_vms');
  device = await newDevice(owner);
  [cam] = device.cameras;
});

/** Every "METHOD /path" the app serves, read from the app itself. */
function allRoutes() {
  const out = [];
  const walk = (router, prefix) => {
    for (const layer of router.stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: (prefix + layer.route.path).replace(/\/$/, '') });
      } else if (layer.handle?.stack) {
        walk(layer.handle, prefix + (layer.mountedAt || ''));
      }
    }
  };
  // Express does not keep the text of a mount path, so take it from routes/index.js.
  const index = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  const files = Object.fromEntries([...index.matchAll(/const (\w+)\s*=\s*require\('(\.\/[^']+)'\)/g)].map((m) => [m[1], m[2]]));
  for (const [, mount, name] of index.matchAll(/router\.use\('([^']+)',\s*(\w+)\)/g)) {
    walk(require(path.join(__dirname, '../src/routes', files[name])), mount);
  }
  return out;
}

test('2. Access: every API route refuses a visitor who is not signed in', async () => {
  // Public on purpose. Adding a route here is a security decision: say why in the PR.
  const PUBLIC = [
    /^\/auth\/(register|login|refresh-token|forgot-password|reset-password)$/,
    /^\/health/, /^\/metrics/,
    /^\/payment\/(webhook|plans)/,
    /^\/stream\/verify$/,               // checks its own stream token
    /^\/edge\/jobs$/,                   // site relays: identified by their site + token
  ];
  const routes = allRoutes();
  expect(routes.length).toBeGreaterThan(200);        // the list itself still works
  const open = [];
  for (const r of routes) {
    if (PUBLIC.some((p) => p.test(r.path))) continue;
    const url = r.path.replace(/:[A-Za-z]+/g, '1');
    const { status } = await api(r.method, url, r.method === 'GET' ? {} : { body: {} });
    if (status !== 401 && status !== 403) open.push(`${r.method} ${r.path} answered ${status}`);
  }
  expect(open).toEqual([]);
});

test('3. Sign-in: register, log in, stay signed in, sign out', async () => {
  const a = await newAccount('basic_vms');
  await ok(409, 'POST', '/auth/register', { body: { name: 'Again', email: a.email, password: PASSWORD } });
  await ok(400, 'POST', '/auth/register', { body: { name: 'Weak', email: 'weak@example.com', password: 'weak' } });
  await ok(401, 'POST', '/auth/login', { body: { email: a.email, password: 'WrongPass123' } });
  const login = await ok(200, 'POST', '/auth/login', { body: { email: a.email, password: PASSWORD } });
  expect(JSON.stringify(await ok(200, 'GET', '/auth/me', { token: login.token }))).toContain(a.email);

  // Two sign-in tokens made in the same second are identical, and the second is refused.
  await new Promise((r) => { setTimeout(r, 1100); });
  const next = await ok(200, 'POST', '/auth/refresh-token', { body: { refreshToken: login.refreshToken } });
  await ok(200, 'GET', '/auth/me', { token: next.token });
  await ok(401, 'POST', '/auth/refresh-token', { body: { refreshToken: login.refreshToken } });   // single use
  await ok(200, 'POST', '/auth/logout', { token: next.token, body: { refreshToken: next.refreshToken } });
  await ok(401, 'POST', '/auth/refresh-token', { body: { refreshToken: next.refreshToken } });
});

test('4. Cameras: add a recorder, change camera settings, respect the camera limit', async () => {
  expect(device.cameras).toHaveLength(2);
  expect(stubCalls.some((c) => c.method === 'POST' && c.url.includes(`cam_${cam.monitorId}`))).toBe(true);   // sent to the media server

  const { token } = owner;
  const at = `/groups/${device.id}/cameras/${cam.monitorId}`;
  await ok(200, 'POST', `${at}/quality`, { token, body: { streamQuality: 'sub' } });
  await ok(200, 'POST', `${at}/retention`, { token, body: { retentionDays: 14 } });
  await ok(200, 'POST', `${at}/noise-suppression`, { token, body: { noiseSuppression: 'light' } });
  await ok(400, 'POST', `${at}/noise-suppression`, { token, body: { noiseSuppression: 'loud' } });
  const bulk = { monitorIds: device.cameras.map((c) => c.monitorId), noiseSuppression: 'strong' };
  expect((await ok(200, 'POST', `/groups/${device.id}/cameras/noise-suppression`, { token, body: bulk })).count).toBe(2);

  const saved = (await ok(200, 'GET', `/groups/${device.id}`, { token })).data.cameras.find((c) => c.monitorId === cam.monitorId);
  expect(saved).toMatchObject({ streamQuality: 'sub', retentionDays: 14, noiseSuppression: 'strong' });

  // The trial plan allows 8 cameras; 2 are used.
  const tooMany = await api('POST', '/groups', { token, body: { name: 'Big', host: '127.0.0.99', httpPort: 9, totalChannels: 7 } });
  expect(tooMany.status).toBeGreaterThanOrEqual(400);
  expect(tooMany.status).toBeLessThan(500);
  expect((await ok(200, 'GET', '/groups', { token })).data).toHaveLength(1);      // and nothing half-created

  const [row] = await models.sequelize.query('SELECT password FROM cameras LIMIT 1', { type: 'SELECT' });
  expect(row.password).toMatch(/^enc:/);                                          // never stored readable
});

test('5. Privacy: one customer can never see or change another customer\'s cameras', async () => {
  const { token } = other;
  expect((await ok(200, 'GET', '/groups', { token })).data).toEqual([]);
  const id = cam.monitorId;
  await ok(404, 'GET', `/groups/${device.id}`, { token });
  await ok(404, 'DELETE', `/groups/${device.id}`, { token });
  await ok(404, 'POST', `/groups/${device.id}/cameras/${id}/noise-suppression`, { token, body: { noiseSuppression: 'off' } });
  await ok(404, 'POST', `/stream/live/${id}/ticket`, { token });
  await ok(404, 'POST', '/playback/nvr/start', { token, body: { monitorId: id, start: '2026-01-01T00:00:00Z', end: '2026-01-01T00:05:00Z' } });
  expect(await models.Camera.count({ where: { groupId: device.id } })).toBe(2);
});

test('6. Live view: a camera gives a one-time ticket for picture and for sound', async () => {
  const at = `/stream/live/${cam.monitorId}/ticket?variant=sub`;
  const sound = await ok(200, 'POST', `${at}&audio=1`, { token: owner.token });
  expect(sound).toMatchObject({ audio: true, ticket: expect.any(String) });
  const picture = await ok(200, 'POST', at, { token: owner.token });
  expect(picture.ticket).toEqual(expect.any(String));
  expect(picture.ticket).not.toBe(sound.ticket);
  require('../src/services/liveRelay.service').stopRelay(picture.path);
});

test('7. Recordings: a recorded clip is listed and plays, with seeking', async () => {
  const day = '2026-01-02';
  const dir = path.join(process.env.STREAM_SERVICE_RECORDINGS_DIR, `cam_${cam.monitorId}`, day);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '10-00-00-000000.mp4'), Buffer.alloc(20_000, 'v'));

  const list = await ok(200, 'GET', `/groups/${device.id}/cameras/${cam.monitorId}/recordings?date=${day}`, { token: owner.token });
  const clips = list.data.filter((r) => r.date === day);
  expect(clips).toHaveLength(1);

  const url = `/groups/${device.id}/recordings/stream?key=${encodeURIComponent(clips[0].key)}`;
  const part = await api('GET', url, { token: owner.token, headers: { range: 'bytes=100-199' } });
  expect(part.status).toBe(206);
  expect(part.body).toHaveLength(100);
  await ok(403, 'GET', url, { token: other.token });
});

test('8. Monitor wall and sites: saved, read back, and checked', async () => {
  const { token } = owner;
  const wall = { name: 'Reception', cols: 2, rows: 1, pages: [device.cameras.map((c) => c.monitorId)] };
  const { data } = await ok(201, 'POST', '/wall-layouts', { token, body: wall });
  expect((await ok(200, 'GET', `/wall-layouts/${data.id}`, { token })).data).toMatchObject(wall);
  await ok(400, 'POST', '/wall-layouts', { token, body: { ...wall, name: 'Twice', pages: [[cam.monitorId, cam.monitorId]] } });
  await ok(404, 'GET', `/wall-layouts/${data.id}`, { token: other.token });

  const site = (await ok(201, 'POST', '/sites', { token, body: { name: 'Head Office' } })).data;
  await ok(200, 'PUT', `/sites/${site.id}`, { token, body: { name: 'Main Office' } });
  expect((await ok(200, 'GET', `/sites/${site.id}`, { token })).data.name).toBe('Main Office');
});

test('9. AI alerts: an alert from the AI service reaches the right customer', async () => {
  const event = {
    userId: owner.id, monitorId: cam.monitorId, eventType: 'zone.intrusion', severity: 'warning',
    trackId: 't00000047', confidence: 0.9, ts: new Date().toISOString(),
  };
  await ok(401, 'POST', '/internal/ai/events', { body: event });
  const { id } = await ok(202, 'POST', '/internal/ai/events', { body: event, headers: { 'x-service-token': process.env.SERVICE_TOKEN } });

  const seen = async (who) => JSON.stringify(await ok(200, 'GET', '/ai/events', { token: who.token }));
  expect(await seen(owner)).toContain(id);
  expect(await seen(other)).not.toContain(id);
  await ok(200, 'POST', `/ai/events/${id}/ack`, { token: owner.token });
  expect((await models.AIEvent.findByPk(id)).acknowledgedAt).toBeTruthy();
});

test('10. Restricted zones and room counting: a zone arms only where something can detect people', async () => {
  const { token } = owner;
  const zone = { monitorId: cam.monitorId, name: 'Server room', shape: 'rectangle', rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } };
  await models.Camera.update({ settings: { ai: { enabled: false } } }, { where: { id: cam.id } });
  await ok(409, 'POST', '/restricted-zones', { token, body: zone });              // would guard nothing

  await models.Camera.update({ settings: { ai: { enabled: true, faceRecognition: true, zoneBodyDetection: true } } }, { where: { id: cam.id } });
  const made = (await ok(201, 'POST', '/restricted-zones', { token, body: zone })).zone;
  await ok(200, 'PUT', `/restricted-zones/${made.id}`, { token, body: { enabled: false } });
  const { zones } = await ok(200, 'GET', '/restricted-zones', { token });
  expect(zones).toEqual([expect.objectContaining({ id: made.id, name: 'Server room', enabled: false })]);
  await ok(404, 'DELETE', `/restricted-zones/${made.id}`, { token: other.token });
  await ok(200, 'DELETE', `/restricted-zones/${made.id}`, { token });

  const room = (await ok(201, 'POST', '/spaces', { token, body: { name: 'Canteen', capacity: 40, cameras: [cam.id] } })).data;
  expect(room).toMatchObject({ name: 'Canteen', capacity: 40, members: [expect.objectContaining({ monitorId: cam.monitorId })] });
});

test('11. Team and plans: roles, paid features and the admin console stay behind their switches', async () => {
  const { token } = owner;
  await ok(201, 'POST', '/manage/users', { token, body: { name: 'Guard', username: 'guard1', password: PASSWORD, role: 'viewer' } });
  const guard = await ok(200, 'POST', '/auth/login', { body: { email: 'guard1', password: PASSWORD } });
  await ok(403, 'GET', '/manage/users', { token: guard.token });

  await ok(403, 'GET', '/admin/stats', { token });                                // customers are not operators

  const basic = await newAccount('basic_vms');
  await ok(403, 'GET', '/ai/events', { token: basic.token });                     // AI is not in the Basic plan

  await ok(403, 'GET', '/cases', { token });                                      // off until switched on
  await setFeatures(owner, ['investigate_cases', 'reports']);
  const made = (await ok(201, 'POST', '/cases', { token, body: { title: 'Missing laptop' } })).case;
  expect((await ok(200, 'GET', '/cases', { token })).cases.map((c) => c.id)).toEqual([made.id]);
  await ok(200, 'GET', '/reports', { token });
  await setFeatures(owner, null);
});

test('12. Every page: no list or status request crashes for a signed-in customer', async () => {
  const { FEATURE_GROUPS } = require('../src/utils/featureCatalog');
  await setFeatures(owner, FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.key)));
  // Reads the cloud bucket directly, and there is none here.
  const NEEDS_BUCKET = ['/ai/watchlist/datasets', '/admin/datasets'];
  const crashed = [];
  for (const r of allRoutes()) {
    if (r.method !== 'GET' || r.path.includes(':') || NEEDS_BUCKET.includes(r.path)) continue;
    const res = await api('GET', r.path, { token: owner.token });
    // 502-504 = "a service behind me did not answer", which is honest here.
    if (res.status === 500) crashed.push(`GET ${r.path}: ${JSON.stringify(res.body).slice(0, 160)}`);
  }
  await setFeatures(owner, null);
  expect(crashed).toEqual([]);
});
});
