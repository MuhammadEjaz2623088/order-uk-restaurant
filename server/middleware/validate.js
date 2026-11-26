import { badRequest } from '../utils/httpError.js';

/**
 * Tiny declarative request validation.
 *
 * Mongoose already validates what reaches the database, but validating at the
 * edge means a bad request is rejected with a 400 and a useful message instead
 * of reaching a controller and failing in a less obvious place.
 *
 * Each rule is `{ in: 'body'|'query'|'params', type, required, ... }`.
 */

const read = (req, where) => (where === 'query' ? req.query : where === 'params' ? req.params : req.body);

const checkOne = (value, rule, label) => {
  if (value === undefined || value === null || value === '') {
    if (rule.required) throw badRequest(`${label} is required`);
    return undefined;
  }

  switch (rule.type) {
    case 'string': {
      if (typeof value !== 'string') throw badRequest(`${label} must be text`);
      const trimmed = value.trim();
      if (rule.min && trimmed.length < rule.min) {
        throw badRequest(`${label} must be at least ${rule.min} character(s)`);
      }
      if (rule.max && trimmed.length > rule.max) {
        throw badRequest(`${label} must be ${rule.max} characters or fewer`);
      }
      if (rule.pattern && !rule.pattern.test(trimmed)) {
        throw badRequest(`${label} is not in the expected format`);
      }
      if (rule.oneOf && !rule.oneOf.includes(trimmed)) {
        throw badRequest(`${label} must be one of: ${rule.oneOf.join(', ')}`);
      }
      return trimmed;
    }

    case 'int': {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${label} must be a whole number`);
      if (rule.min !== undefined && n < rule.min) throw badRequest(`${label} must be at least ${rule.min}`);
      if (rule.max !== undefined && n > rule.max) throw badRequest(`${label} must be at most ${rule.max}`);
      return n;
    }

    case 'bool': {
      if (typeof value === 'boolean') return value;
      const s = String(value).toLowerCase();
      if (['true', '1', 'yes'].includes(s)) return true;
      if (['false', '0', 'no'].includes(s)) return false;
      throw badRequest(`${label} must be true or false`);
    }

    case 'array': {
      const arr = Array.isArray(value) ? value : undefined;
      if (!arr) throw badRequest(`${label} must be a list`);
      if (rule.min && arr.length < rule.min) {
        throw badRequest(`${label} needs at least ${rule.min} entr${rule.min === 1 ? 'y' : 'ies'}`);
      }
      if (rule.max && arr.length > rule.max) {
        throw badRequest(`${label} may hold at most ${rule.max} entries`);
      }
      return arr;
    }

    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) throw badRequest(`${label} must be an object`);
      return value;
    }

    default:
      return value;
  }
};

/**
 * validate({ body: { name: { type: 'string', required: true, max: 80 } } })
 *
 * Coerced values are written back onto the request, so controllers receive
 * already-normalised input.
 */
export const validate = (schema) => (req, _res, next) => {
  try {
    for (const [where, rules] of Object.entries(schema)) {
      const bag = read(req, where);
      if (!bag) continue;
      for (const [field, rule] of Object.entries(rules)) {
        const label = rule.label || field;
        const result = checkOne(bag[field], rule, label);
        if (result !== undefined) bag[field] = result;
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Guards against Mongo operators smuggled in through a query string, e.g.
 * `?email[$ne]=` or `?status[$gt]=`. Only plain scalar values are allowed.
 */
export const sanitiseQuery = (allowed = []) => (req, _res, next) => {
  for (const [key, value] of Object.entries(req.query)) {
    if (key.startsWith('$') || key.includes('.')) {
      return next(badRequest(`Query parameter "${key}" is not allowed`));
    }
    if (value && typeof value === 'object') {
      return next(badRequest(`Query parameter "${key}" must be a single value`));
    }
    if (allowed.length && !allowed.includes(key)) {
      return next(badRequest(`Unknown query parameter "${key}"`));
    }
  }
  return next();
};

export default validate;
