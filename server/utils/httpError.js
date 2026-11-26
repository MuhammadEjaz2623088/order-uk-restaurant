/**
 * Typed HTTP errors.
 *
 * A controller can `throw notFound('...')` instead of calling `res.status(404)`
 * and then throwing. The central error handler reads `statusCode`, so a thrown
 * error and a half-written response can never disagree.
 */
class HttpError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.expose = true;
    if (details) this.details = details;
    Error.captureStackTrace?.(this, HttpError);
  }
}

export const badRequest = (message = 'Bad request', details) => new HttpError(400, message, details);
export const unauthorized = (message = 'Not authorised') => new HttpError(401, message);
export const forbidden = (message = 'Forbidden') => new HttpError(403, message);
export const notFound = (message = 'Not found') => new HttpError(404, message);
export const conflict = (message = 'Conflict') => new HttpError(409, message);
export const unprocessable = (message = 'Unprocessable entity', details) =>
  new HttpError(422, message, details);
export const tooManyRequests = (message = 'Too many requests') => new HttpError(429, message);

export { HttpError };
export default HttpError;
