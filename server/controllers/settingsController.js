import asyncHandler from '../middleware/asyncHandler.js';
import { Settings } from '../models/Settings.js';
import { AuditLog } from '../models/AuditLog.js';
import { priceOrder, TAX_RATE, DELIVERY_FEE } from '../utils/money.js';
import { PROMO_CODES } from '../utils/promo.js';

/**
 * Site settings.
 *
 * Reads are public because the storefront has to know the delivery fee and tax
 * rate to show an honest total before anyone signs in. Writes are admin-only.
 *
 * `taxRate` is a fraction everywhere (0.2 = 20%). The public shape converts it
 * to a percentage under a different key, so the storefront can render "Tax
 * (20%)" without doing arithmetic on something it was told not to interpret.
 */

/** The shape the storefront is allowed to see. No internals, no bookkeeping. */
function toPublic(doc) {
  return {
    siteName: doc.siteName,
    tagline: doc.tagline,
    logoUrl: doc.logoUrl,
    currency: doc.currency,
    taxRate: doc.taxRate,
    taxPercent: Math.round(doc.taxRate * 100),
    deliveryFee: doc.deliveryFee,
    freeDeliveryOver: doc.freeDeliveryOver,
    minOrder: doc.minOrder,
    supportEmail: doc.supportEmail,
    supportPhone: doc.supportPhone,
    address: doc.address,
    announcement: doc.announcement,
    social: doc.social,
    features: doc.features,
    maintenanceMode: doc.maintenanceMode,
    maintenanceMessage: doc.maintenanceMessage,
    pauseOrdering: doc.pauseOrdering,
  };
}

/**
 * Fields an admin may change, with the validators that must hold.
 *
 * An allow-list rather than a deny-list, for the same reason `updateMe` uses
 * one: whatever is not named here is not settable, so a new field added to the
 * model later cannot be silently writable from the request body before anyone
 * has decided it should be.
 */
const EDITABLE = {
  siteName: (v) => (typeof v === 'string' ? v.trim().slice(0, 60) : undefined),
  tagline: (v) => (typeof v === 'string' ? v.trim().slice(0, 120) : undefined),
  logoUrl: (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : undefined),

  currency: (v) => (typeof v === 'string' ? v.trim().toUpperCase().slice(0, 3) : undefined),
  taxRate: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1) return undefined;
    return n;
  },
  deliveryFee: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.round(n);
  },
  freeDeliveryOver: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.round(n);
  },
  minOrder: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.round(n);
  },

  supportEmail: (v) => (typeof v === 'string' ? v.trim().toLowerCase().slice(0, 120) : undefined),
  supportPhone: (v) => (typeof v === 'string' ? v.trim().slice(0, 40) : undefined),
  address: (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : undefined),

  maintenanceMode: (v) => (typeof v === 'boolean' ? v : undefined),
  maintenanceMessage: (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : undefined),
  pauseOrdering: (v) => (typeof v === 'boolean' ? v : undefined),
};

/** Nested groups are merged field by field, never replaced wholesale. */
const NESTED = {
  announcement: ['enabled', 'text', 'link', 'tone'],
  social: ['facebook', 'instagram', 'x', 'linkedin', 'youtube', 'whatsapp'],
  features: ['takeaway', 'delivery', 'scheduleOrder'],
};

const MAX_LEN = { text: 160, link: 300 };

/**
 * GET /api/settings — public. The storefront's source of truth for anything
 * that used to be a hard-coded string.
 */
export const getSettings = asyncHandler(async (_req, res) => {
  const doc = await Settings.doc();
  res.json({ success: true, data: toPublic(doc) });
});

/**
 * GET /api/admin/settings — the full document including bookkeeping, for the
 * dashboard. Split from the public read so the public shape can stay minimal.
 */
export const getAdminSettings = asyncHandler(async (_req, res) => {
  const doc = await Settings.doc();
  res.json({
    success: true,
    data: {
      ...doc.toObject(),
      /* Handy in the UI: a worked example at the current settings, so an
         admin can see what a tax-rate change will do to a real basket before
         saving it. */
      preview: priceOrder({ subtotal: 3000, deliveryFee: doc.deliveryFee }),
      promoCodes: Object.entries(PROMO_CODES).map(([code, p]) => ({
        code,
        label: p.label,
        type: p.type,
        active: p.active !== false,
      })),
      defaults: { taxRate: TAX_RATE, deliveryFee: DELIVERY_FEE },
    },
  });
});

/**
 * PATCH /api/admin/settings — partial update.
 *
 * Unknown keys are ignored rather than rejected, because the dashboard sends
 * the whole form and a field the server does not know about yet should not
 * break the save of the fields it does.
 */
export const updateSettings = asyncHandler(async (req, res) => {
  const doc = await Settings.doc();
  const before = doc.toObject();
  const rejected = [];

  for (const [field, clean] of Object.entries(EDITABLE)) {
    if (req.body[field] === undefined) continue;
    const value = clean(req.body[field]);
    if (value === undefined) {
      rejected.push(field);
      continue;
    }
    doc[field] = value;
  }

  for (const [group, fields] of Object.entries(NESTED)) {
    if (!req.body[group] || typeof req.body[group] !== 'object') continue;
    const patch = req.body[group];
    for (const field of fields) {
      if (patch[field] === undefined) continue;
      const value =
        typeof patch[field] === 'string' ? patch[field].trim().slice(0, MAX_LEN[field] || 160) : patch[field];
      if (group === 'announcement' && field === 'tone' && !['info', 'success', 'warning', 'urgent'].includes(value)) {
        rejected.push(`${group}.${field}`);
        continue;
      }
      if (group === 'features' && typeof value !== 'boolean') {
        rejected.push(`${group}.${field}`);
        continue;
      }
      doc[group][field] = value;
    }
  }

  /* A promo bar that is switched on with no text renders as an empty orange
     bar across every page, so treat "enabled with nothing to say" as off. */
  if (doc.announcement.enabled && !doc.announcement.text) {
    doc.announcement.enabled = false;
  }

  doc.updatedBy = req.user._id;
  await doc.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'settings',
    resourceId: doc._id,
    summary: 'Updated site settings',
    changes: AuditLog.diff(before, doc.toObject(), [...Object.keys(EDITABLE), ...Object.keys(NESTED)]),
  });

  res.json({
    success: true,
    data: { ...doc.toObject(), rejected },
    /* Said out loud rather than silently dropped: a form field that did not
       save is the kind of thing an admin discovers days later. */
    message: rejected.length
      ? `Ignored ${rejected.length} invalid field(s): ${rejected.join(', ')}`
      : 'Settings saved',
  });
});

/** POST /api/admin/settings/reset — back to the documented defaults. */
export const resetSettings = asyncHandler(async (req, res) => {
  const doc = await Settings.doc();
  const before = doc.toObject();

  const fresh = new Settings({ key: 'default' });
  /* Copy the default values across but keep the identity, so updatedBy and the
     timestamps still belong to this document. */
  const { _id, key, createdAt, updatedAt, __v, ...defaults } = fresh.toObject();
  doc.set(defaults);
  doc.updatedBy = req.user._id;
  await doc.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'settings',
    resourceId: doc._id,
    summary: 'Reset site settings to defaults',
    changes: AuditLog.diff(before, doc.toObject(), Object.keys(defaults)),
  });

  res.json({ success: true, data: doc.toObject() });
});
