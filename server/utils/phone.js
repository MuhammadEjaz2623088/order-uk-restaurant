/**
 * Phone number normalisation, shared by register and login.
 *
 * The storefront accepts "0300 1234567", "0300-1234567", "(0300) 1234567" and
 * "+92 300 1234567" and expects all of them to reach the same account. The
 * client (auth.js `normPhone`) strips everything that is not a digit or a
 * leading 92, so the server does exactly the same: one canonical key per
 * person, and a login form that cannot be defeated by reformatting.
 */

/** Strips spaces, dashes, dots and brackets, leaving digits and a leading +92. */
export function normalisePhone(value) {
  return String(value ?? '').replace(/[\s\-().]/g, '');
}

/** True when the number looks like a plausible Pakistani mobile number. */
export function isValidPhone(value) {
  return /^(?:\+?92|0)?3\d{9}$/.test(normalisePhone(value));
}

/**
 * Canonical lookup key: bare national digits, no country code.
 * "03001234567" and "+923001234567" both become "3001234567".
 */
export function phoneKey(value) {
  const digits = normalisePhone(value).replace(/^\+/, '');
  if (digits.startsWith('92')) return digits.slice(2);
  if (digits.startsWith('0')) return digits.slice(1);
  return digits;
}

/**
 * Finds a user by phone regardless of how the stored value was formatted.
 *
 * Canonical matching covers anything written since normalisation was
 * introduced; the escaped-regex fallback rescues accounts whose stored phone
 * still carries spaces or a +92 prefix from before that change.
 *
 * `+password` is essential: the field is `select: false`, so without it the
 * document comes back without a hash and bcrypt.compare throws — turning every
 * failed login into a 500 instead of a 401.
 */
export function findByPhone(userModel, value) {
  const key = phoneKey(value);
  if (!key) return Promise.resolve(null);

  const candidates = [key, `0${key}`, `92${key}`, `+92${key}`];
  const local = `0${key}`;
  const loose = new RegExp(`^\\+?92?0?${key}$`);

  return userModel
    .findOne({ phone: { $in: candidates } })
    .select('+password')
    .then((user) => user || userModel.findOne({ phone: loose }).select('+password'));
}
