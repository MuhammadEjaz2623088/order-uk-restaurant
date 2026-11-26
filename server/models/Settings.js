import mongoose from 'mongoose';
import { TAX_RATE, DELIVERY_FEE } from '../utils/money.js';

/**
 * Site-wide settings — a single document, not a collection.
 *
 * WordPress stores this in wp_options; here it is one document keyed by
 * `key: 'default'`, which the controller finds with `Settings.doc()`.
 *
 * Why it exists: the delivery fee and tax rate were literals repeated in six
 * places (money.js, adminController, catalogController, the dashboard, and two
 * copies of catalog.js). Changing the delivery fee meant finding all six, and
 * missing one meant the admin screen disagreed with a customer's receipt. A
 * single editable record removes that class of bug entirely.
 *
 * The constants in money.js stay the DEFAULTS, because pricing code must work
 * before any settings document exists (and must keep working if the settings
 * collection is ever cleared). Settings move the default; they never remove it.
 */

const socialSchema = new mongoose.Schema(
  {
    facebook: { type: String, trim: true, default: '' },
    instagram: { type: String, trim: true, default: '' },
    x: { type: String, trim: true, default: '' },
    linkedin: { type: String, trim: true, default: '' },
    youtube: { type: String, trim: true, default: '' },
    whatsapp: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const announcementSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },
    /* Shown in the promo bar at the top of every storefront page. */
    text: { type: String, trim: true, maxlength: 160, default: '' },
    link: { type: String, trim: true, default: '' },
    tone: { type: String, enum: ['info', 'success', 'warning', 'urgent'], default: 'info' },
  },
  { _id: false }
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true, immutable: true, index: true },

    /* ── identity ── */
    siteName: { type: String, trim: true, maxlength: 60, default: 'Order.uk' },
    tagline: { type: String, trim: true, maxlength: 120, default: 'Fast & Fresh Food Delivery' },
    logoUrl: { type: String, trim: true, default: '' },

    /* ── money ──
       These are the values the storefront and the API agree on. Both read them
       from here; neither hard-codes a rate. */
    currency: { type: String, trim: true, uppercase: true, default: 'PKR', maxlength: 3 },
    taxRate: {
      type: Number,
      default: TAX_RATE,
      min: 0,
      max: 1,
      /* Stored as a fraction, not a percentage: 0.2 means 20%. A percent here
         would be one silent order of magnitude. */
      validate: {
        validator: (v) => v <= 1,
        message: 'taxRate is a fraction (0.2 = 20%), not a percentage',
      },
    },
    deliveryFee: { type: Number, default: DELIVERY_FEE, min: 0, max: 10000 },
    freeDeliveryOver: { type: Number, default: 3000, min: 0, max: 1000000 },
    minOrder: { type: Number, default: 500, min: 0, max: 100000 },

    /* ── contact ── */
    supportEmail: { type: String, trim: true, lowercase: true, default: 'support@orderuk.pk' },
    supportPhone: { type: String, trim: true, default: '+92 300 1234567' },
    address: { type: String, trim: true, maxlength: 200, default: 'F-7 Markaz, Islamabad' },

    /* ── storefront chrome ── */
    announcement: { type: announcementSchema, default: () => ({}) },
    social: { type: socialSchema, default: () => ({}) },
    features: {
      takeaway: { type: Boolean, default: true },
      delivery: { type: Boolean, default: true },
      scheduleOrder: { type: Boolean, default: false },
    },

    /* ── operations ──
       Maintenance mode is a presentation flag, not a lock: the API keeps
       serving, and the storefront shows a notice. Turning it into a hard
       outage would turn a marketing switch into an incident. */
    maintenanceMode: { type: Boolean, default: false },
    maintenanceMessage: {
      type: String,
      trim: true,
      maxlength: 300,
      default: 'We are doing some work behind the counter. Orders will be back shortly.',
    },
    /* When true the storefront stops sending new orders but still browses. */
    pauseOrdering: { type: Boolean, default: false },

    /* ── bookkeeping ── */
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, minimize: false }
);

/** The one true settings document, created with defaults on first access. */
settingsSchema.statics.doc = async function doc() {
  const existing = await this.findOne({ key: 'default' });
  if (existing) return existing;
  try {
    return await this.create({ key: 'default' });
  } catch (err) {
    /* Two admins opening Settings at once is not a failure; whoever lost the
       race already wrote the document we wanted. */
    if (err?.code === 11000) return this.findOne({ key: 'default' });
    throw err;
  }
};

export const Settings = mongoose.model('Settings', settingsSchema);
export default Settings;
