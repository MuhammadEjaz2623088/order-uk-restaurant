/**
 * Central error handler. Mount last, after all routes.
 * Translates the common Mongoose failures into clean HTTP responses so
 * controllers never have to.
 */
import { HttpError } from '../utils/httpError.js';

const isProd = () => process.env.NODE_ENV === 'production';

const notFound = (req, res, next) => {
  res.status(404);
  next(new Error(`Route not found: ${req.method} ${req.originalUrl}`));
};

// eslint-disable-next-line no-unused-vars -- Express needs all four parameters
const errorHandler = (err, req, res, _next) => {
  /* Controllers may either set `err.statusCode` or call `res.status(404)`
     before throwing. Honouring both means a new endpoint cannot accidentally
     downgrade a 404 into a 500. */
  let statusCode = err.statusCode || (res.statusCode >= 400 ? res.statusCode : 500);
  let message = err.message || 'Internal server error';
  let details;

  if (err instanceof HttpError) {
    statusCode = err.statusCode;
    message = err.message;
    details = err.details;
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    details = Object.values(err.errors).map((e) => e.message);
    message = details[0] || 'Validation failed';
  } else if (err.name === 'CastError') {
    statusCode = 400;
    /* Never echo the raw value back - it can be an operator expression. */
    message = `Invalid value for "${err.path}"`;
  } else if (err.code === 11000) {
    statusCode = 409;
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    message = `A record with that ${field} already exists`;
  } else if (err.name === 'MongooseServerSelectionError' || err.name === 'MongoNetworkError') {
    statusCode = 503;
    message = 'Database unavailable - please try again shortly';
  } else if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Malformed JSON in request body';
  } else if (err.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Request body is too large';
  }

  /* A 5xx is our fault: log it with context. A 4xx is the caller's. */
  if (statusCode >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  }

  const body = {
    success: false,
    message,
    ...(details ? { errors: details } : {}),
  };

  /* A stack trace is useful in development and a disclosure risk in production. */
  if (!isProd() && statusCode >= 500) {
    body.stack = err.stack;
  }

  res.status(statusCode).json(body);
};

export { notFound, errorHandler };
