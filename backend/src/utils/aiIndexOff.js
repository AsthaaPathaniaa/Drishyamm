// The AI service answers 404 "investigation index is not enabled" on every
// /investigate route while INVESTIGATE_INDEX_ENABLED is off. Every proxy that
// talks to those routes checks this FIRST, so "the index is off" is never
// mistaken for "not found" ("no one at that spot", "nothing to transcribe").
const AppError = require('./AppError');

const INDEX_OFF = 'The investigation tools aren’t running on this server yet: the search index is switched off. '
  + 'Ask Drishyam support to turn it on; people are indexed from then on.';

/** Is this axios error the AI saying its investigation index is switched off? */
function isIndexOff(err) {
  const r = err && err.response;
  if (!r || r.status !== 404) return false;
  const detail = r.data && (r.data.detail || r.data.error);
  return typeof detail === 'string' && /investigation index is not enabled/i.test(detail);
}

/** The user-facing error for it (a 503 whose fixed text errorHandler shows). */
const indexOffError = () => AppError.public(INDEX_OFF, 503);

// The index is on but the search model (SigLIP) was never installed on this
// server: the AI answers 503 "investigation search model is not installed".
const MODEL_MISSING = 'Smart Search isn’t ready on this server yet: its search model hasn’t been installed. '
  + 'Ask Drishyam support to install it.';

function isModelMissing(err) {
  const r = err && err.response;
  if (!r || r.status !== 503) return false;
  const detail = r.data && (r.data.detail || r.data.error);
  return typeof detail === 'string' && /search model is not installed/i.test(detail);
}

const modelMissingError = () => AppError.public(MODEL_MISSING, 503);

module.exports = { INDEX_OFF, isIndexOff, indexOffError, MODEL_MISSING, isModelMissing, modelMissingError };
