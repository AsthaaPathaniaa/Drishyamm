// What reaches the browser when something throws.
//
// The rule this pins: a 5xx says nothing about itself unless someone wrote the
// sentence on purpose. Raw SQL from a SequelizeDatabaseError, a filesystem
// path, an upstream body -- none of it may travel, independent of NODE_ENV, so
// a public deploy leaks nothing even if it boots in dev mode.
const errorHandler = require('../src/middleware/errorHandler');
const AppError = require('../src/utils/AppError');

function run(err) {
  const sent = {};
  const res = {
    status(code) { sent.status = code; return this; },
    json(body) { sent.body = body; return this; },
  };
  errorHandler(err, { originalUrl: '/x', method: 'GET' }, res, () => {});
  return sent;
}

describe('errorHandler — what a client is allowed to see', () => {
  test('an unhandled 5xx says nothing about itself', () => {
    const err = new Error('SELECT * FROM users WHERE token = \'abc123\'');
    const { status, body } = run(err);
    expect(status).toBe(500);
    expect(body.message).toBe('Internal Server Error');
    expect(body.message).not.toContain('SELECT');
  });

  test('a deliberate 4xx keeps the message someone wrote', () => {
    const { status, body } = run(new AppError('Face photo required', 400));
    expect(status).toBe(400);
    expect(body.message).toBe('Face photo required');
  });

  test('a plain AppError 5xx is still hidden — expose defaults to off', () => {
    // The default matters more than the exception: a 5xx built by hand from an
    // upstream failure must not become a channel for that failure's text.
    const { body } = run(new AppError('qdrant: connection refused at 10.0.0.4', 503));
    expect(body.message).toBe('Internal Server Error');
  });

  test('AppError.public() is the one 5xx that speaks', () => {
    // The case it exists for: our fault, so 5xx is right, but the useful answer
    // is a sentence, not "Internal Server Error", which reads as a crash.
    const err = AppError.public("Smart Search isn't switched on for this account", 503);
    const { status, body } = run(err);
    expect(status).toBe(503);
    expect(body.message).toBe("Smart Search isn't switched on for this account");
  });

  test('a code travels on the same terms as the message, not looser ones', () => {
    const open = AppError.public('Smart Search is off', 503, 'FEATURE_OFF');
    expect(run(open).body.code).toBe('FEATURE_OFF');

    const fourOhFour = new AppError('No such camera', 404);
    fourOhFour.code = 'CAMERA_MISSING';
    expect(run(fourOhFour).body.code).toBe('CAMERA_MISSING');
  });

  test('a generic 5xx sends no code either', () => {
    // A code is as much of a leak as a message when nobody chose to publish it.
    const err = new AppError('db down', 500);
    err.code = 'ECONNREFUSED';
    expect(run(err).body.code).toBeUndefined();
  });

  test("a non-operational error's code never travels", () => {
    // ECONNREFUSED and friends arrive on ordinary Errors with a `code` already
    // set. Those are not refusals anyone authored, so they are not reasons
    // anyone should match on.
    const err = new Error('connect ECONNREFUSED');
    err.code = 'ECONNREFUSED';
    err.statusCode = 400;
    expect(run(err).body.code).toBeUndefined();
  });

  test('no stack ever reaches the body', () => {
    const { body } = run(new Error('boom'));
    expect(JSON.stringify(body)).not.toContain('at ');
    expect(body.stack).toBeUndefined();
  });
});
