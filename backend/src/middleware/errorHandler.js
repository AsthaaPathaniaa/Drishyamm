const logger = require('../config/logger');
const AppError = require('../utils/AppError');

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';

  // Sequelize validation error
  if (err.name === 'SequelizeValidationError') {
    statusCode = 400;
    message = err.errors.map((e) => e.message).join(', ');
  }

  // Sequelize unique constraint error
  if (err.name === 'SequelizeUniqueConstraintError') {
    statusCode = 409;
    const field = err.errors?.[0]?.path || 'field';
    message = `A record with this ${field} already exists`;
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid token';
  }
  if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Token expired';
  }

  // Log error
  if (statusCode >= 500) {
    logger.error(`${statusCode} - ${message}`, {
      error: err.stack,
      method: req.method,
      url: req.originalUrl,
      ip: req.ip,
      userId: req.user?.id,
    });
  } else {
    logger.warn(`${statusCode} - ${message}`, {
      method: req.method,
      url: req.originalUrl,
      ip: req.ip,
    });
  }

  // Never leak internal error text to clients. 5xx bodies (unhandled throws,
  // SequelizeDatabaseError with raw SQL, etc.) return a generic message;
  // intentional 4xx AppErrors keep their human-readable message. The stack is
  // never returned (it's logged server-side above) — independent of NODE_ENV,
  // so a public deploy leaks nothing even if it boots in dev mode. The one
  // exception is an AppError.public(): fixed text written for the user
  // ("Smart Search isn't switched on…"), which would otherwise read as a crash.
  const safeMessage = statusCode >= 500 && !(err instanceof AppError && err.expose === true)
    ? 'Internal Server Error' : message;

  // A machine-readable reason, for the few refusals a client must act on
  // differently from other refusals of the same status -- without it a UI ends
  // up matching on English prose, which a copy edit silently breaks. Only
  // present when the thrower set one, and never on a 5xx: an internal error's
  // code is as much of a leak as its message.
  const code = statusCode < 500 && typeof err.code === 'string' && err.isOperational
    ? err.code
    : undefined;

  // Facts the client must RENDER, not just branch on -- the per-photo verdicts
  // of a refused multi-photo enrolment, for instance. Same rules as `code`:
  // 4xx only, intentional errors only, and only what the thrower put there.
  const details = statusCode < 500 && err.isOperational && err.details && typeof err.details === 'object'
    ? err.details
    : undefined;

  res.status(statusCode).json({
    success: false,
    message: safeMessage,
    ...(code ? { code } : {}),
    ...(details ? { details } : {}),
  });
};

module.exports = errorHandler;
