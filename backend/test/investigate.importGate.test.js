// Import video (I-7) is its own opt-in key. Off, the investigation tools work
// strictly from the cameras in the VMS: imported videos are left out of every
// search scope and the /imports API is refused.

jest.mock('../src/config/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/models', () => ({
  Camera: { findAll: jest.fn(async () => [{ monitorId: 'm1', name: 'Gate 1', userId: 'u1' }]) },
}));
jest.mock('../src/controllers/imports.controller', () => ({ importCameras: jest.fn(async () => [{ code: 'file:abc', name: 'Phone video' }]) }));
let mockAllowed = false;
jest.mock('../src/services/entitlements.service', () => ({
  getEntitlements: jest.fn(async () => ({})),
  allowsAny: jest.fn((_ent, keys) => mockAllowed && keys.includes('investigate_import')),
}));

const { _internals: { ownCameras } } = require('../src/controllers/investigate.controller');
const { OPT_IN_KEYS, isFeatureOn, ALL_FEATURE_KEYS } = require('../src/utils/featureCatalog');
const fs = require('node:fs');
const path = require('node:path');

test('investigate_import is opt-in: off for a full account and for one without it', () => {
  expect(ALL_FEATURE_KEYS).toContain('investigate_import');
  expect(OPT_IN_KEYS).toContain('investigate_import');
  expect(isFeatureOn(null, 'investigate_import')).toBe(false);
  expect(isFeatureOn(['investigate_search'], 'investigate_import')).toBe(false);
  expect(isFeatureOn(['investigate_import'], 'investigate_import')).toBe(true);
});

test('off: only the VMS cameras are searched, never imported videos', async () => {
  mockAllowed = false;
  expect((await ownCameras({ id: 'u1' })).map((c) => c.code)).toEqual(['m1']);
});

test('on: imported videos are searched next to the cameras', async () => {
  mockAllowed = true;
  expect((await ownCameras({ id: 'u1' })).map((c) => c.code)).toEqual(['m1', 'file:abc']);
});

test('every /imports route is behind the investigate_import gate', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/investigate.routes.js'), 'utf8');
  const lines = src.split('\n').filter((l) => /router\.\w+\s*\('\/imports/.test(l));
  expect(lines).toHaveLength(6);
  for (const l of lines) expect(l).toMatch(/IMPORT,/);
  expect(src).toMatch(/const IMPORT = requireFeature\('investigate_import'\)/);
});
