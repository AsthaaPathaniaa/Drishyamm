// The AI answers 503 "investigation search model is not installed" when the
// SigLIP files were never made on a server; the page must say so, not "500".
const { isModelMissing, modelMissingError, MODEL_MISSING } = require('../src/utils/aiIndexOff');

const axiosErr = (status, detail) => ({ response: { status, data: { detail } } });

test('recognises the AI model-missing answer', () => {
  expect(isModelMissing(axiosErr(503, 'investigation search model is not installed'))).toBe(true);
  expect(isModelMissing(axiosErr(503, 'something else'))).toBe(false);
  expect(isModelMissing(axiosErr(404, 'investigation search model is not installed'))).toBe(false);
  expect(isModelMissing(new Error('ECONNRESET'))).toBe(false);
});

test('the user sees a plain 503', () => {
  const e = modelMissingError();
  expect(e.statusCode || e.status).toBe(503);
  expect(e.message).toBe(MODEL_MISSING);
});
