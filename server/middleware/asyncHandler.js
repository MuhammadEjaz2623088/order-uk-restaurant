/**
 * Wraps an async handler so a rejected promise reaches Express's error
 * pipeline instead of hanging the request. Without this, every `throw` inside
 * an async controller has to be caught by hand.
 */
export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

export default asyncHandler;
