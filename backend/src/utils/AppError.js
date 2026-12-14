class AppError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
    // Whether this message is safe to show the operator verbatim. Default off:
    // errorHandler replaces any 5xx message with "Internal Server Error", so a
    // raw SQL string or a stack fragment cannot reach the browser by accident.
    // Matches the convention nvrRecordingSearch.service.js already uses.
    this.expose = false;
    Error.captureStackTrace(this, this.constructor);
  }

  /**
   * A 5xx whose message was written FOR the operator.
   *
   * Some failures are genuinely our fault — the status is right at 5xx — but
   * the useful thing to say is a sentence someone wrote, not "Internal Server
   * Error". A disabled capability is the case this exists for: "Smart Search
   * isn't switched on for this account" is the whole answer, and hiding it
   * behind a generic 500 turns a clear refusal into what reads as a crash.
   *
   * Only ever call this with fixed text. The moment a value from a query, an
   * upstream reply or a filesystem path reaches it, the protection the default
   * gives is gone and this becomes the leak errorHandler exists to prevent.
   *
   * @param {string} message fixed, operator-facing text — never interpolated data
   * @param {number} statusCode
   * @param {string} [code] machine-readable reason, for a client that must act
   *                        on this refusal differently from others of the same
   *                        status without matching on English prose
   */
  static public(message, statusCode = 500, code = undefined) {
    const err = new AppError(message, statusCode);
    err.expose = true;
    if (code) err.code = code;
    return err;
  }
}

module.exports = AppError;
