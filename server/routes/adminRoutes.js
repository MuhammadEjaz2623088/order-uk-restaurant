import { Router } from 'express';
import asyncHandler from '../middleware/asyncHandler.js';
import {
  getStats,
  listOrders,
  getOrderDetail,
  createOrder,
  updateOrder,
  updateOrderStatus,
  deleteOrder,
  getNextOrderNumber,
  resetOrderNumber,
} from '../controllers/adminController.js';
import {
  listUsers,
  updateUser,
  deleteUser,
  listAudit,
  contentOverview,
  refreshMediaUsage,
} from '../controllers/cmsController.js';
import { uploadMedia, listMedia, updateMedia, deleteMedia } from '../controllers/mediaController.js';
import { protect, requireRole } from '../middleware/auth.js';

import MenuItem from '../models/MenuItem.js';
import Category from '../models/Category.js';
import Order from '../models/Order.js';
import Settings from '../models/Settings.js';
import AuditLog from '../models/AuditLog.js';
import { badRequest, notFound, conflict } from '../utils/httpError.js';
import { toRupees, priceOrder, TAX_RATE, DELIVERY_FEE } from '../utils/money.js';

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const router = Router();

/* Every dashboard endpoint is admin-only. `protect` runs first so
   `requireRole` always has a user to inspect. */
router.use(protect, requireRole('admin'));

router.get('/stats', getStats);

/* ── content ── */
router.get('/content', contentOverview);

router.route('/users').get(listUsers);
router.patch('/users/:id', updateUser);
router.delete('/users/:id', deleteUser);

/* ── media ──
   multer runs inside the handler so an oversized or disallowed file produces a
   clean 400 rather than an unhandled multipart error. */
router.get('/media', listMedia);
router.post('/media', uploadMedia);
router.patch('/media/:id', updateMedia);
router.delete('/media/:id', deleteMedia);
router.post('/media/refresh-usage', refreshMediaUsage);

/* ── audit ──
   Read-only by design. There is deliberately no way to edit or delete an entry. */
router.get('/audit', listAudit);

router.route('/orders').get(listOrders).post(createOrder);
router.get('/orders/:id', getOrderDetail);
router.patch('/orders/:id', updateOrder);
router.patch('/orders/:id/status', updateOrderStatus);
router.delete('/orders/:id', deleteOrder);

router.get('/counter/order-number', getNextOrderNumber);
router.post('/counter/order-number/reset', resetOrderNumber);

/* ──────────────────────── food items ────────────────────────── */

/**
 * GET /api/admin/items
 * Filterable, searchable, paginated list of menu items.
 */
router.get('/items', asyncHandler(async (req, res) => {
  const { category, search, available, featured, page = 1, limit = 25, sort = 'sortOrder' } = req.query;

  const filter = {};
  if (category) filter.category = String(category).toLowerCase();
  if (available === 'true') filter.isAvailable = true;
  if (available === 'false') filter.isAvailable = false;
  if (featured === 'true') filter.isPopular = true;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { description: rx }, { slug: rx }];
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const sortMap = {
    sortOrder: { sortOrder: 1, name: 1 },
    name: { name: 1 },
    priceAsc: { basePrice: 1 },
    priceDesc: { basePrice: -1 },
    newest: { createdAt: -1 },
  };

  const [docs, total] = await Promise.all([
    MenuItem.find(filter)
      .sort(sortMap[String(sort)] || sortMap.sortOrder)
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean({ virtuals: true }),
    MenuItem.countDocuments(filter),
  ]);

  res.json({
    success: true,
    count: docs.length,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
    data: docs.map((doc) => {
      return {
        ...doc,
        _id: doc._id,
        id: String(doc._id),
        categoryId: doc.categoryId ? String(doc.categoryId) : null,
        categoryName: doc.category,
        image: doc.image || (doc.images && doc.images[0]) || '',
        gallery: doc.gallery || [],
        price: doc.basePrice,
        basePrice: doc.basePrice,
      };
    }),
  });
}));

/**
 * POST /api/admin/items
 * Create a new food item.
 */
router.post('/items', asyncHandler(async (req, res) => {
  const {
    name,
    category,
    price,
    description = '',
    image = '',
    gallery = [],
    isAvailable = true,
    isPopular = false,
    sortOrder = 0,
  } = req.body;

  if (!name || !String(name).trim()) throw badRequest('Product name is required');
  if (!category) throw badRequest('Category is required');

  const slugBase = String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  let slug = slugBase;
  for (let n = 1; n < 50 && await MenuItem.exists({ slug }); n += 1) {
    slug = `${slugBase}-${n}`;
  }

  const cat = await Category.findOne({ slug: String(category).toLowerCase() });

  const doc = new MenuItem({
    name: String(name).trim().slice(0, 120),
    slug,
    category: String(category).toLowerCase().trim(),
    description: String(description).slice(0, 600),
    images: image ? [image] : (Array.isArray(gallery) ? gallery.filter(Boolean) : []),
    image: image || '',
    gallery: Array.isArray(gallery) ? gallery : [],
    basePrice: Math.max(0, toRupees(price || 0)),
    isAvailable: isAvailable !== false,
    isPopular: isPopular === true,
    sortOrder: Number(sortOrder) || 0,
    categoryId: cat ? cat._id : null,
  });

  await doc.save();

  AuditLog.record({
    req,
    action: 'create',
    resource: 'product',
    resourceId: doc._id,
    summary: `Created menu item "${doc.name}"`,
    changes: [{ field: 'name', before: null, after: doc.name }],
  });

  res.status(201).json({ success: true, data: doc.toClient() });
}));

/**
 * GET /api/admin/items/:id
 * Get a single menu item by Mongo id or slug.
 */
router.get('/items/:id', asyncHandler(async (req, res) => {
  const key = String(req.params.id);
  const doc = await MenuItem.findOne(
    /^[0-9a-f]{24}$/i.test(key) ? { _id: key } : { slug: key.toLowerCase() }
  );
  if (!doc) throw notFound('Product not found');
  res.json({ success: true, data: doc.toClient() });
}));

/**
 * PUT /api/admin/items/:id
 * Update an existing food item.
 */
router.put('/items/:id', asyncHandler(async (req, res) => {
  const doc = await MenuItem.findById(req.params.id);
  if (!doc) throw notFound('Product not found');

  const {
    name,
    category,
    price,
    description,
    image,
    gallery,
    isAvailable,
    isPopular,
    sortOrder,
  } = req.body;

  const before = doc.toObject();

  if (name !== undefined) {
    const trimmed = String(name).trim().slice(0, 120);
    if (!trimmed) throw badRequest('Product name cannot be empty');
    doc.name = trimmed;
  }
  if (category !== undefined) {
    const slug = String(category).toLowerCase().trim();
    doc.category = slug;
    const cat = await Category.findOne({ slug });
    doc.categoryId = cat ? cat._id : null;
  }
  if (price !== undefined) doc.basePrice = Math.max(0, toRupees(price));
  if (description !== undefined) doc.description = String(description || '').slice(0, 600);
  if (image !== undefined) {
    doc.image = String(image || '');
    if (image && (!doc.images || !doc.images.length)) doc.images = [image];
  }
  if (gallery !== undefined) doc.gallery = Array.isArray(gallery) ? gallery.filter(Boolean) : [];
  if (isAvailable !== undefined) doc.isAvailable = isAvailable !== false;
  if (isPopular !== undefined) doc.isPopular = isPopular === true;
  if (sortOrder !== undefined) doc.sortOrder = Number(sortOrder) || 0;

  await doc.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'product',
    resourceId: doc._id,
    summary: `Updated menu item "${doc.name}"`,
    changes: AuditLog.diff(before, doc.toObject(), ['name', 'category', 'basePrice', 'description', 'image', 'isAvailable', 'isPopular']),
  });

  res.json({ success: true, data: doc.toClient() });
}));

/**
 * DELETE /api/admin/items/:id
 * Soft-deletes (deactivates) when orders reference the item; hard-deletes otherwise.
 */
router.delete('/items/:id', asyncHandler(async (req, res) => {
  const doc = await MenuItem.findById(req.params.id);
  if (!doc) throw notFound('Product not found');

  const orderCount = await Order.countDocuments({ 'items.menuItem': doc._id });

  if (orderCount > 0) {
    doc.isAvailable = false;
    await doc.save();
    return res.json({
      success: true,
      data: doc.toClient(),
      meta: { deactivated: true, reason: `Referenced by ${orderCount} order(s)` },
    });
  }

  await doc.deleteOne();

  AuditLog.record({
    req,
    action: 'delete',
    resource: 'product',
    resourceId: doc._id,
    summary: `Deleted menu item "${doc.name}"`,
    changes: [{ field: 'deleted', before: null, after: true }],
  });

  res.json({ success: true, data: { id: String(doc._id) }, meta: { deleted: true } });
}));

/* ──────────────────────── categories ────────────────────────── */

/**
 * GET /api/admin/categories
 * List all categories with product counts.
 */
router.get('/categories', asyncHandler(async (req, res) => {
  const { includeInactive = false } = req.query;
  const filter = includeInactive === 'true' ? {} : { isActive: true };

  const [categories, counts] = await Promise.all([
    Category.find(filter).sort({ sortOrder: 1, name: 1 }),
    MenuItem.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
  ]);

  const countMap = new Map(counts.map((c) => [c._id, c.count]));

  res.json({
    success: true,
    count: categories.length,
    data: categories.map((c) => ({
      ...c.toClient(),
      _id: c._id,
      productCount: countMap.get(c.slug) || 0,
    })),
  });
}));

/**
 * POST /api/admin/categories
 * Create a new food category.
 */
router.post('/categories', asyncHandler(async (req, res) => {
  const { name, description = '', image = '', restaurantCount = 0, isFeatured = false } = req.body;

  if (!name || !String(name).trim()) throw badRequest('Category name is required');

  const base = Category.slugify(name);
  if (!base) throw badRequest('Category name must contain letters or numbers');

  let slug = base;
  for (let n = 1; n < 50 && await Category.exists({ slug }); n += 1) {
    slug = `${base}-${n}`;
  }

  const doc = new Category({
    name: String(name).trim().slice(0, 80),
    slug,
    image: String(image || '').slice(0, 300),
    description: String(description).slice(0, 400),
    restaurantCount: Math.max(0, Number(restaurantCount) || 0),
    isFeatured: isFeatured === true,
  });

  await doc.save();

  AuditLog.record({
    req,
    action: 'create',
    resource: 'category',
    resourceId: doc._id,
    summary: `Created category "${doc.name}"`,
    changes: [{ field: 'name', before: null, after: doc.name }],
  });

  res.status(201).json({ success: true, data: doc.toClient() });
}));

/**
 * PUT /api/admin/categories/:id
 * Update an existing category.
 */
router.put('/categories/:id', asyncHandler(async (req, res) => {
  const key = String(req.params.id);
  const doc = await Category.findOne(
    /^[0-9a-f]{24}$/i.test(key) ? { _id: key } : { slug: key.toLowerCase() }
  );
  if (!doc) throw notFound('Category not found');

  const { name, description, image, isFeatured, isActive } = req.body;

  if (name !== undefined) {
    const trimmed = String(name).trim().slice(0, 80);
    if (!trimmed) throw badRequest('Category name cannot be empty');
    const base = Category.slugify(trimmed);
    if (base && base !== doc.slug) {
      const clash = await Category.findOne({ slug: base, _id: { $ne: doc._id } });
      if (clash) throw conflict('Another category already uses that name');
    }
    doc.name = trimmed;
    doc.slug = base;
  }
  if (description !== undefined) doc.description = String(description || '').slice(0, 400);
  if (image !== undefined) doc.image = String(image || '').slice(0, 300);
  if (isFeatured !== undefined) doc.isFeatured = isFeatured === true;
  if (isActive !== undefined) doc.isActive = isActive !== false;

  await doc.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'category',
    resourceId: doc._id,
    summary: `Updated category "${doc.name}"`,
    changes: AuditLog.diff({}, doc.toObject(), ['name', 'slug', 'description', 'image', 'isFeatured', 'isActive']),
  });

  res.json({ success: true, data: doc.toClient() });
}));

/**
 * DELETE /api/admin/categories/:id
 * Delete a category — blocks while products reference it.
 */
router.delete('/categories/:id', asyncHandler(async (req, res) => {
  const doc = await Category.findById(req.params.id);
  if (!doc) throw notFound('Category not found');

  const inUse = await MenuItem.countDocuments({ category: doc.slug });
  if (inUse > 0) {
    throw conflict(`${doc.name} still has ${inUse} product(s). Move or delete them before removing the category.`);
  }

  await doc.deleteOne();

  AuditLog.record({
    req,
    action: 'delete',
    resource: 'category',
    resourceId: doc._id,
    summary: `Deleted category "${doc.name}"`,
    changes: [{ field: 'deleted', before: null, after: true }],
  });

  res.json({ success: true, data: { id: String(doc._id) }, meta: { deleted: true } });
}));

/* ──────────────────────── settings ──────────────────────────── */

/**
 * GET /api/admin/settings
 * Site-wide settings for the dashboard form.
 */
router.get('/settings', asyncHandler(async (_req, res) => {
  const doc = await Settings.doc();
  res.json({
    success: true,
    data: {
      ...doc.toObject(),
      taxPercent: Math.round(doc.taxRate * 100),
      defaults: { taxRate: TAX_RATE, deliveryFee: DELIVERY_FEE },
      preview: priceOrder({ subtotal: 3000, deliveryFee: doc.deliveryFee }),
    },
  });
}));

/**
 * PUT /api/admin/settings
 * Update store name, contact phone, delivery fee, minimum order.
 */
router.put('/settings', asyncHandler(async (req, res) => {
  const doc = await Settings.doc();
  const before = doc.toObject();

  const EDITABLE = {
    siteName: (v) => (typeof v === 'string' ? v.trim().slice(0, 60) : undefined),
    tagline: (v) => (typeof v === 'string' ? v.trim().slice(0, 120) : undefined),
    supportPhone: (v) => (typeof v === 'string' ? v.trim().slice(0, 40) : undefined),
    supportEmail: (v) => (typeof v === 'string' ? v.trim().toLowerCase().slice(0, 120) : undefined),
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
    taxRate: (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1) return undefined;
      return n;
    },
    maintenanceMode: (v) => (typeof v === 'boolean' ? v : undefined),
    maintenanceMessage: (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : undefined),
    pauseOrdering: (v) => (typeof v === 'boolean' ? v : undefined),
  };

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

  doc.updatedBy = req.user._id;
  await doc.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'settings',
    resourceId: doc._id,
    summary: 'Updated store settings',
    changes: AuditLog.diff(before, doc.toObject(), Object.keys(EDITABLE)),
  });

  res.json({
    success: true,
    data: { ...doc.toObject(), rejected },
    message: rejected.length ? `Ignored ${rejected.length} invalid field(s): ${rejected.join(', ')}` : 'Settings saved',
  });
}));

export default router;
