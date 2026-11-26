import asyncHandler from '../middleware/asyncHandler.js';
import { User } from '../models/User.js';
import { Order } from '../models/Order.js';
import { AuditLog } from '../models/AuditLog.js';
import { MenuItem } from '../models/MenuItem.js';
import { Restaurant } from '../models/Restaurant.js';
import { Category } from '../models/Category.js';
import { Media } from '../models/Media.js';

/**
 * Content management: users, the audit trail, and the cross-content overview
 * a WordPress-style dashboard opens on.
 *
 * Everything here is behind `protect, requireRole('admin')` in adminRoutes.js.
 */

/* ── users ───────────────────────────────────────────────────────────────── */

/** Fields an admin may change on someone else's account. */
const USER_EDITABLE = {
  role: (v) => (['customer', 'restaurant', 'admin'].includes(v) ? v : undefined),
  isActive: (v) => (typeof v === 'boolean' ? v : undefined),
  name: (v) => (typeof v === 'string' ? v.trim().slice(0, 80) : undefined),
  phone: (v) => (typeof v === 'string' ? v.trim().slice(0, 40) : undefined),
};

/**
 * GET /api/admin/users
 * Paginated, filterable by role/active state, with order counts per user.
 */
export const listUsers = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const { role, q, active } = req.query;

  const filter = {};
  if (role && ['customer', 'restaurant', 'admin'].includes(role)) filter.role = role;
  if (active === 'true' || active === 'false') filter.isActive = active === 'true';
  if (q) {
    const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  /* One aggregation for the whole page rather than a count query per user. */
  const ids = users.map((u) => u._id);
  const counts = await Order.aggregate([
    { $match: { user: { $in: ids } } },
    { $group: { _id: '$user', orders: { $sum: 1 }, spent: { $sum: '$pricing.total' } } },
  ]);
  const byUser = new Map(counts.map((c) => [String(c._id), c]));

  res.json({
    success: true,
    data: users.map((u) => ({
      ...u,
      orderCount: byUser.get(String(u._id))?.orders || 0,
      totalSpent: byUser.get(String(u._id))?.spent || 0,
    })),
    meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/**
 * PATCH /api/admin/users/:id — change a role or reactivate an account.
 *
 * Two self-preservation rules, because an admin who can lock everyone out has
 * built a denial of service into their own dashboard:
 *   - an admin cannot remove their own admin role (or demote themselves)
 *   - the last remaining active admin cannot be demoted or deactivated
 * Without these, one click can permanently lock everyone out of the CMS.
 */
export const updateUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const before = { role: user.role, isActive: user.isActive, name: user.name, phone: user.phone };
  const rejected = [];

  for (const [field, clean] of Object.entries(USER_EDITABLE)) {
    if (req.body[field] === undefined) continue;
    const value = clean(req.body[field]);
    if (value === undefined) {
      rejected.push(field);
      continue;
    }
    user[field] = value;
  }

  const losesAdmin = before.role === 'admin' && (user.role !== 'admin' || user.isActive === false);

  if (losesAdmin) {
    if (String(user._id) === String(req.user._id)) {
      res.status(400);
      throw new Error('You cannot remove your own admin access — ask another admin to do it');
    }
    const remaining = await User.countDocuments({ role: 'admin', isActive: true, _id: { $ne: user._id } });
    if (remaining === 0) {
      res.status(400);
      throw new Error('This is the last active admin — promote another account first');
    }
  }

  await user.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'user',
    resourceId: user._id,
    summary: `Updated ${user.email}`,
    changes: AuditLog.diff(before, { role: user.role, isActive: user.isActive, name: user.name, phone: user.phone }),
  });

  res.json({ success: true, data: user, rejected });
});

/**
 * DELETE /api/admin/users/:id
 *
 * Refused for anyone who has placed an order: their order history is a
 * financial record and must not vanish with the account. Deactivating keeps the
 * history and closes the door, which is almost always what was meant.
 */
export const deleteUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }
  if (String(user._id) === String(req.user._id)) {
    res.status(400);
    throw new Error('You cannot delete your own account from the dashboard');
  }

  const orderCount = await Order.countDocuments({ user: user._id });
  if (orderCount > 0) {
    res.status(409);
    throw new Error(
      `This account has ${orderCount} order(s). Deactivate it instead — deleting would destroy the order history.`
    );
  }

  const email = user.email;
  await user.deleteOne();

  AuditLog.record({
    req,
    action: 'delete',
    resource: 'user',
    resourceId: req.params.id,
    summary: `Deleted user ${email}`,
  });

  res.json({ success: true, data: { id: req.params.id, email } });
});

/* ── audit trail ─────────────────────────────────────────────────────────── */

export const listAudit = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const { action, resource, actor } = req.query;

  const filter = {};
  if (action) filter.action = action;
  if (resource) filter.resource = resource;
  if (actor) {
    if (/^[a-f\d]{24}$/i.test(actor)) filter.actor = actor;
  }

  const [entries, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: entries,
    meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/* ── media usage ─────────────────────────────────────────────────────────── */

/**
 * Recomputes where each media file is referenced, by scanning the URL against
 * the collections that can display an image.
 *
 * The alternative — incrementing a counter on attach — drifts the moment a
 * product is deleted, and a wrong "used in 3 places" is worse than no number:
 * it convinces an admin an image is safe to delete when it is not.
 */
export const refreshMediaUsage = asyncHandler(async (_req, res) => {
  const [products, categories, restaurants] = await Promise.all([
    MenuItem.find({ images: { $exists: true, $ne: [] } }).select('images name').lean(),
    Category.find({ image: { $exists: true, $ne: '' } }).select('image name').lean(),
    Restaurant.find({ $or: [{ logoUrl: { $ne: '' } }, { coverImage: { $ne: '' } }] })
      .select('logoUrl coverImage name')
      .lean(),
  ]);

  const usage = new Map();
  const add = (url, label, resource, id) => {
    if (!url) return;
    if (!usage.has(url)) usage.set(url, []);
    usage.get(url).push({ label, resource, id: String(id) });
  };

  products.forEach((p) => p.images.forEach((img) => add(img, p.name, 'product', p._id)));
  categories.forEach((c) => add(c.image, c.name, 'category', c._id));
  restaurants.forEach((r) => {
    add(r.logoUrl, r.name, 'restaurant', r._id);
    add(r.coverImage, r.name, 'restaurant', r._id);
  });

  const files = await Media.find().lean();
  await Promise.all(
    files.map((f) => {
      const refs = usage.get(f.url) || [];
      if (f.usageCount === refs.length && JSON.stringify(f.usedBy) === JSON.stringify(refs)) return null;
      return Media.updateOne({ _id: f._id }, { $set: { usedBy: refs, usageCount: refs.length } });
    })
  );

  res.json({ success: true, data: { files: files.length, references: usage.size } });
});

/* ── content overview ────────────────────────────────────────────────────── */

/**
 * GET /api/admin/content — one payload describing the whole catalog.
 *
 * A CMS dashboard spends its first paint asking "what is here?". Doing that in
 * a single round trip instead of six keeps the sidebar honest when the catalog
 * is large and the connection is slow.
 */
export const contentOverview = asyncHandler(async (_req, res) => {
  const [products, categories, restaurants, media] = await Promise.all([
    MenuItem.countDocuments(),
    Category.countDocuments(),
    Restaurant.countDocuments(),
    Media.countDocuments(),
  ]);

  const [unpublishedProducts, publishedCategories] = await Promise.all([
    MenuItem.countDocuments({ isAvailable: { $ne: true } }),
    Category.countDocuments({ isActive: { $ne: true } }),
  ]);

  res.json({
    success: true,
    data: {
      products,
      categories,
      restaurants,
      media,
      /* Surfaced in the dashboard as warnings: these are the things an admin
         forgets about until a customer reports a missing photo. */
      needsAttention: { unpublishedProducts, hiddenCategories: publishedCategories },
    },
  });
});
