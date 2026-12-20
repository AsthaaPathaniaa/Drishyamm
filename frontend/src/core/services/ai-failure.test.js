import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FAILURE, NO_ACCESS_MESSAGE, aiFailure, isAborted, statusOf } from './ai-failure.js';

/** An axios-shaped rejection. */
const http = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
  response: { status, data },
});

/** What axios throws when the AbortController fires. */
const canceled = () => Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' });

/** What a bare fetch throws when the AbortController fires. */
const aborted = () => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });

const OUTAGE = 'AI search service is not reachable right now.';

test('a cancelled request is not a failure, whichever client cancelled it', () => {
  // The pages were written against fetch and only knew AbortError. On axios
  // every keystroke of the debounce aborts the request before it lands: read
  // as a failure, each one would paint an error banner over a working search.
  for (const err of [canceled(), aborted(), { __CANCEL__: true }]) {
    assert.equal(isAborted(err), true);
    assert.equal(aiFailure(err, OUTAGE).kind, FAILURE.ABORTED);
    assert.equal(aiFailure(err, OUTAGE).message, '');
  }
  assert.equal(isAborted(http(502)), false);
  assert.equal(isAborted(null), false);
});

test('401 and 403 read as access, never as an outage', () => {
  for (const status of [401, 403]) {
    const failure = aiFailure(http(status, { message: 'Feature not enabled' }), OUTAGE);
    assert.equal(failure.kind, FAILURE.ACCESS);
    assert.equal(failure.message, NO_ACCESS_MESSAGE);
    // The whole point: the operator is NOT told to wait for a service that is
    // up. The feature switch is off, and only an administrator clears that.
    assert.notEqual(failure.message, OUTAGE);
  }
});

test('a network error and a 502 are the one case worth retrying', () => {
  // No `response` at all: the browser never reached the backend.
  const offline = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
  assert.equal(aiFailure(offline, OUTAGE).kind, FAILURE.UNREACHABLE);
  assert.equal(aiFailure(offline, OUTAGE).message, OUTAGE);
  // 502 is what the backend proxy returns when smart-cam-ai did not answer it.
  for (const status of [502, 503, 504]) {
    assert.equal(aiFailure(http(status), OUTAGE).kind, FAILURE.UNREACHABLE);
  }
});

test('404 and 422 are refusals of the request, not of the account or the service', () => {
  const missing = aiFailure(http(404, { message: 'person not found' }), OUTAGE);
  assert.equal(missing.kind, FAILURE.FAILED);
  assert.equal(missing.message, 'person not found');

  // FastAPI's 422 detail is a list of validation objects, relayed as-is by the
  // proxy. A list is not a sentence, so it must not reach the screen.
  const unprocessable = aiFailure(http(422, { detail: [{ loc: ['query', 'limit'], msg: 'bad' }] }), OUTAGE);
  assert.equal(unprocessable.kind, FAILURE.FAILED);
  assert.equal(unprocessable.message, 'That request was refused.');
  assert.equal(typeof unprocessable.message, 'string');
});

test('a 500 is an outage to the reader, not a refusal they can act on', () => {
  // Nothing in a 500 is the operator's to fix, and nothing in it says their
  // access is wrong — so it must not read as "you do not have access".
  assert.notEqual(aiFailure(http(500), OUTAGE).kind, FAILURE.ACCESS);
});

test('statusOf reads either shape, and null when nothing answered', () => {
  assert.equal(statusOf(http(403)), 403);
  assert.equal(statusOf({ status: 404 }), 404);
  assert.equal(statusOf(new Error('Network Error')), null);
  assert.equal(statusOf(null), null);
});
