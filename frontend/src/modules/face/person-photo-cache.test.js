import test from 'node:test';
import assert from 'node:assert/strict';
import { photoFor, forgetPersonPhotos, cachedCount } from './person-photo-cache.js';

const blob = (size = 10) => ({ size });
const url = (b) => `blob:${b.size}`;

test.beforeEach(async () => { await forgetPersonPhotos(() => {}); });

test('a person is fetched once, however many rows show them', async () => {
  let calls = 0;
  const fetchBlob = async () => { calls += 1; return blob(); };
  const [a, b, c] = await Promise.all([
    photoFor('p1', fetchBlob, url),
    photoFor('p1', fetchBlob, url),
    photoFor('p1', fetchBlob, url),
  ]);
  assert.equal(calls, 1, 'three rows must not mean three downloads');
  assert.equal(a, 'blob:10');
  assert.equal(b, a);
  assert.equal(c, a);
});

test('different people are fetched separately', async () => {
  const seen = [];
  const fetchBlob = async (id) => { seen.push(id); return blob(id.length); };
  await Promise.all([photoFor('p1', fetchBlob, url), photoFor('p22', fetchBlob, url)]);
  assert.deepEqual(seen.sort(), ['p1', 'p22']);
  assert.equal(cachedCount(), 2);
});

test('a person with no photo answers null, and is not asked again', async () => {
  let calls = 0;
  const fetchBlob = async () => { calls += 1; throw Object.assign(new Error('not found'), { response: { status: 404 } }); };
  assert.equal(await photoFor('p1', fetchBlob, url), null);
  assert.equal(await photoFor('p1', fetchBlob, url), null);
  assert.equal(calls, 1, 'a 404 is an answer, not something to retry on every render');
});

test('an empty file is treated as no photo rather than a broken image', async () => {
  assert.equal(await photoFor('p1', async () => blob(0), url), null);
});

test('a missing id asks for nothing', async () => {
  let calls = 0;
  assert.equal(await photoFor('', async () => { calls += 1; return blob(); }, url), null);
  assert.equal(await photoFor(null, async () => { calls += 1; return blob(); }, url), null);
  assert.equal(calls, 0);
  assert.equal(cachedCount(), 0);
});

test('a thrown fetch, not a rejected one, is still caught', async () => {
  const fetchBlob = () => { throw new Error('synchronous blow-up'); };
  assert.equal(await photoFor('p1', fetchBlob, url), null);
});

test('signing out revokes every photo and empties the cache', async () => {
  const revoked = [];
  await Promise.all([
    photoFor('p1', async () => blob(1), url),
    photoFor('p2', async () => blob(2), url),
    photoFor('p3', async () => { throw new Error('404'); }, url),
  ]);
  assert.equal(cachedCount(), 3);
  await forgetPersonPhotos((u) => revoked.push(u));
  assert.deepEqual(revoked.sort(), ['blob:1', 'blob:2'], 'nulls have nothing to revoke');
  assert.equal(cachedCount(), 0, 'the next operator must not inherit these faces');
});

test('after signing out the same person is fetched afresh', async () => {
  let calls = 0;
  const fetchBlob = async () => { calls += 1; return blob(); };
  await photoFor('p1', fetchBlob, url);
  await forgetPersonPhotos(() => {});
  await photoFor('p1', fetchBlob, url);
  assert.equal(calls, 2);
});
