import User from '../models/User.js';
import { signToken } from '../middleware/auth.js';
import asyncHandler from '../middleware/asyncHandler.js';
import { normalisePhone, findByPhone, isValidPhone } from '../utils/phone.js';
import { badRequest } from '../utils/httpError.js';

/** POST /api/auth/register */
export const register = asyncHandler(async (req, res) => {
  const { name, email, password, phone, rememberMe = false } = req.body;

  const exists = await User.findOne({ email: String(email).toLowerCase() });
  if (exists) {
    res.status(409);
    throw new Error('An account with that email already exists');
  }

  /* Refuse a phone number that is already on another account, otherwise a
     second person could register over someone's number and then log in by it. */
  if (phone) {
    if (!isValidPhone(phone)) throw badRequest('Please provide a valid phone number');
    const clash = await findByPhone(User, phone);
    if (clash) {
      res.status(409);
      throw new Error('An account with this phone number already exists');
    }
  }

  const user = await User.create({
    name,
    email,
    password,
    /* Stored canonically so a later login by phone finds it without guessing. */
    phone: phone ? normalisePhone(phone) : phone,
    rememberMe: Boolean(rememberMe),
  });

  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  res.status(201).json({
    success: true,
    data: { user: user.toJSON(), token: signToken(user) },
  });
});

/** POST /api/auth/login
 *
 * Accepts an email *or* a phone number as the identifier, because the storefront
 * sign-in form offers both. Phone numbers are normalised to bare digits so
 * "0300 1234567", "+92 300 1234567" and "03001234567" all reach the same user.
 */
export const login = asyncHandler(async (req, res) => {
  const { email, phone, password } = req.body;
  const identifier = String(email || phone || '').trim();

  /* Same message for every failure so the endpoint cannot be used to
     enumerate which email addresses or phone numbers have accounts. */
  const invalid = new Error('Incorrect email or password');
  invalid.statusCode = 401;

  if (!identifier || !password) throw invalid;

  const user = identifier.includes('@')
    ? await User.findByEmail(identifier)
    : await findByPhone(User, identifier);

  if (!user) throw invalid;
  if (!user.isActive) {
    res.status(403);
    throw new Error('This account has been deactivated');
  }

  const matches = await user.comparePassword(password);
  if (!matches) throw invalid;

  user.lastLoginAt = new Date();
  if (req.body.rememberMe !== undefined) user.rememberMe = Boolean(req.body.rememberMe);
  await user.save({ validateBeforeSave: false });

  res.json({
    success: true,
    data: { user: user.toJSON(), token: signToken(user) },
  });
});

/** GET /api/auth/me */
export const getMe = asyncHandler(async (req, res) => {
  res.json({ success: true, data: { user: req.user.toJSON() } });
});

/** PATCH /api/auth/me */
export const updateMe = asyncHandler(async (req, res) => {
  const allowed = ['name', 'phone', 'avatar', 'addresses'];
  const payload = {};

  allowed.forEach((field) => {
    if (req.body[field] !== undefined) payload[field] = req.body[field];
  });

  if (req.body.email && req.body.email !== req.user.email) {
    const taken = await User.findOne({ email: String(req.body.email).toLowerCase(), _id: { $ne: req.user._id } });
    if (taken) {
      res.status(409);
      throw new Error('An account with that email already exists');
    }
    payload.email = String(req.body.email).toLowerCase();
  }

  const user = await User.findByIdAndUpdate(req.user._id, payload, {
    new: true,
    runValidators: true,
  });

  res.json({ success: true, data: { user: user.toJSON() } });
});

/** POST /api/auth/change-password */
export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  const user = await User.findById(req.user._id).select('+password');
  const matches = await user.comparePassword(currentPassword);
  if (!matches) {
    res.status(401);
    throw new Error('Current password is incorrect');
  }
  if (!newPassword || newPassword.length < 6) {
    res.status(400);
    throw new Error('New password must be at least 6 characters');
  }

  user.password = newPassword;
  await user.save();

  res.json({ success: true, message: 'Password updated' });
});

/**
 * POST /api/auth/logout
 * JWTs are stateless, so this is a no-op acknowledgement for the client to
 * clear its token. It exists so the frontend has a single endpoint to call.
 */
export const logout = asyncHandler(async (_req, res) => {
  res.json({ success: true, message: 'Signed out' });
});
