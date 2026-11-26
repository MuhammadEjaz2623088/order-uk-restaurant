import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const { Schema, model } = mongoose;

/** Mirrors the saved-address + contact block on checkout.html */
const addressSchema = new Schema(
  {
    label: { type: String, trim: true, default: 'Home' },
    line1: { type: String, trim: true, required: true },
    line2: { type: String, trim: true },
    city: { type: String, trim: true, required: true },
    sector: { type: String, trim: true, required: true, uppercase: true },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true, timestamps: false }
);

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: 80,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    phone: {
      type: String,
      trim: true,
      match: [/^[0-9+\s()-]{7,20}$/, 'Please provide a valid phone number'],
    },
    role: { type: String, enum: ['customer', 'restaurant', 'admin'], default: 'customer' },
    avatar: { type: String, default: '' },
    addresses: { type: [addressSchema], default: [] },
    defaultAddress: { type: String, default: null },
    /* Matches the "Remember Me" checkbox on the auth modal */
    rememberMe: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
  }
);

/** Hashes on create and on any password change — never on unrelated updates. */
userSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();

  const rounds = Number(process.env.BCRYPT_SALT_ROUNDS) || 10;
  try {
    this.password = await bcrypt.hash(this.password, rounds);
    return next();
  } catch (err) {
    return next(err);
  }
});

userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

userSchema.statics.findByEmail = function findByEmail(email) {
  return this.findOne({ email: String(email).toLowerCase() }).select('+password');
};

/** Exactly one address may be flagged as default. */
userSchema.pre('save', function normaliseDefaultAddress(next) {
  if (!this.isModified('addresses')) return next();

  const defaults = this.addresses.filter((a) => a.isDefault);
  if (defaults.length > 1) {
    defaults.forEach((address, index) => {
      address.isDefault = index === 0;
    });
  }
  return next();
});

userSchema.virtual('fullName').get(function getFullName() {
  return this.name?.trim() || '';
});

userSchema.index({ createdAt: -1 });

export const User = model('User', userSchema);
export default User;
