import mongoose from 'mongoose';
import Restaurant from '../models/Restaurant.js';
import MenuItem from '../models/MenuItem.js';
import Category from '../models/Category.js';
import { AuditLog } from '../models/AuditLog.js';
import asyncHandler from '../middleware/asyncHandler.js';
import { normaliseSector, isValidSectorShape } from '../utils/sector.js';

/**
 * GET /api/restaurants
 * Query: search, cuisine, sector, openNow, minRating, featured, sort, page, limit
 */
export const listRestaurants = asyncHandler(async (req, res) => {
  const {
    search,
    cuisine,
    sector,
    openNow,
    minRating,
    featured,
    sort = 'rating',
    page = 1,
    limit = 20,
  } = req.query;

  const filter = { status: { $ne: 'suspended' } };

  if (search) {
    const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: rx }, { tagline: rx }, { cuisine: rx }];
  }
  if (cuisine) {
    const list = Array.isArray(cuisine) ? cuisine : String(cuisine).split(',').filter(Boolean);
    filter.cuisine = { $in: list.map((c) => c.trim()) };
  }
  if (sector) {
    filter['deliveryAreas.sector'] = normaliseSector(sector);
    filter['deliveryAreas.isEnabled'] = true;
  }
  if (openNow === 'true') filter.status = 'open';
  if (featured === 'true') filter.isFeatured = true;
  if (minRating) filter.rating = { $gte: Number(minRating) };

  const sortMap = {
    rating: { rating: -1 },
    name: { name: 1 },
    delivery_time: { 'delivery.etaMinMinutes': 1 },
    delivery_fee: { 'delivery.deliveryFee': 1 },
    min_order: { 'delivery.minOrder': 1 },
  };

  const safeLimit = Math.min(Number(limit) || 20, 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const [restaurants, total] = await Promise.all([
    Restaurant.find(filter)
      .sort(sortMap[sort] || sortMap.rating)
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      ,
    Restaurant.countDocuments(filter),
  ]);

  res.json({
    success: true,
    count: restaurants.length,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
    data: restaurants,
  });
});

/** GET /api/restaurants/cuisines */
export const listCuisines = asyncHandler(async (_req, res) => {
  const cuisines = await Restaurant.distinct('cuisine', { status: { $ne: 'suspended' } });
  res.json({ success: true, data: cuisines.sort() });
});

/** GET /api/restaurants/featured */
export const listFeatured = asyncHandler(async (_req, res) => {
  const restaurants = await Restaurant.find({ isFeatured: true, status: 'open' })
    .sort({ rating: -1 })
    .limit(8)
    ;

  res.json({ success: true, data: restaurants });
});

/**
 * GET /api/restaurants/check-sector/:sector
 * Backs the sector modal: tells the client whether any restaurant delivers
 * to this sector, and returns the first few so it can preview them.
 */
export const checkSector = asyncHandler(async (req, res) => {
  const sector = normaliseSector(req.params.sector);

  if (!sector) {
    res.status(400);
    throw new Error('A sector is required');
  }

  if (!isValidSectorShape(sector)) {
    res.status(400);
    throw new Error('That does not look like a valid sector');
  }

  const matches = await Restaurant.find({
    'deliveryAreas.sector': sector,
    'deliveryAreas.isEnabled': true,
    status: { $ne: 'suspended' },
  })
    .select('name slug logoUrl rating delivery deliveryAreas isAcceptingOrders')
    .limit(10)
    .lean();

  const areas = matches
    .map((r) => ({
      restaurant: r.name,
      slug: r.slug,
      area: r.deliveryAreas.find((a) => a.sector === sector)?.area || null,
      minOrder: r.delivery?.minOrder ?? null,
      deliveryFee: r.delivery?.deliveryFee ?? null,
      etaMinutes: r.deliveryAreas.find((a) => a.sector === sector)?.etaMinutes ?? null,
    }))
    .filter((a) => a.area);

  res.json({
    success: true,
    data: {
      sector,
      isDeliverable: areas.length > 0,
      count: areas.length,
      restaurants: areas,
    },
  });
});

/** GET /api/restaurants/:idOrSlug */
export const getRestaurant = asyncHandler(async (req, res) => {
  const { idOrSlug } = req.params;
  const query = mongoose.isValidObjectId(idOrSlug)
    ? { _id: idOrSlug }
    : { slug: String(idOrSlug).toLowerCase() };

  const restaurant = await Restaurant.findOne(query);

  if (!restaurant) {
    res.status(404);
    throw new Error('Restaurant not found');
  }

  res.json({ success: true, data: restaurant });
});

/** GET /api/restaurants/:id/menu */
export const getMenu = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const restaurant = await Restaurant.findById(id).select('name slug').lean();
  if (!restaurant) {
    res.status(404);
    throw new Error('Restaurant not found');
  }

  const items = await MenuItem.find({ restaurant: id, isAvailable: true })
    .sort({ category: 1, name: 1 })
    ;

  const categories = [...new Set(items.map((i) => i.category))];

  res.json({ success: true, data: { restaurant, categories, items } });
});

/** GET /api/restaurants/:id/menu/:category */
export const getMenuByCategory = asyncHandler(async (req, res) => {
  const { id, category } = req.params;

  const items = await MenuItem.find({
    restaurant: id,
    category: String(category).toLowerCase(),
    isAvailable: true,
  })
    .sort({ name: 1 })
    ;

  if (items.length === 0) {
    res.status(404);
    throw new Error(`No items found in category "${category}"`);
  }

  res.json({ success: true, count: items.length, data: items });
});

/** GET /api/restaurants/:id/menu-item/:itemId */
export const getMenuItem = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;

  const item = await MenuItem.findOne({ _id: itemId, restaurant: id });
  if (!item) {
    res.status(404);
    throw new Error('Menu item not found');
  }

  res.json({ success: true, data: item });
});

/**
 * Fields a restaurant may change, and which role may change each one.
 *
 * This used to be `{ $set: req.body }`, which handed every writable field to
 * anyone holding a `restaurant` token — including `isFeatured`, `rating`,
 * `reviewCount` and `stats`, none of which a restaurant should be able to set
 * for itself. A mass-assignment bug: the schema looked protected by
 * `runValidators`, but validators only check types, never who is allowed to
 * write what.
 */
const RESTAURANT_EDITABLE = {
  name: { roles: ['admin', 'restaurant'], clean: (v) => String(v).trim().slice(0, 120) },
  tagline: { roles: ['admin', 'restaurant'], clean: (v) => String(v).trim().slice(0, 160) },
  description: { roles: ['admin', 'restaurant'], clean: (v) => String(v).trim().slice(0, 1000) },
  cuisine: { roles: ['admin', 'restaurant'], clean: (v) => (Array.isArray(v) ? v.slice(0, 12) : undefined) },
  logoUrl: { roles: ['admin', 'restaurant'], clean: (v) => String(v).trim().slice(0, 300) },
  coverImage: { roles: ['admin', 'restaurant'], clean: (v) => String(v).trim().slice(0, 300) },
  priceLevel: { roles: ['admin', 'restaurant'], clean: (v) => (Number(v) >= 1 && Number(v) <= 3 ? Number(v) : undefined) },
  contact: { roles: ['admin', 'restaurant'], clean: (v) => (v && typeof v === 'object' ? v : undefined) },
  address: { roles: ['admin', 'restaurant'], clean: (v) => (v && typeof v === 'object' ? v : undefined) },
  openingHours: { roles: ['admin', 'restaurant'], clean: (v) => (v && typeof v === 'object' ? v : undefined) },
  delivery: { roles: ['admin', 'restaurant'], clean: (v) => (v && typeof v === 'object' ? v : undefined) },
  isAcceptingOrders: { roles: ['admin', 'restaurant'], clean: (v) => (typeof v === 'boolean' ? v : undefined) },
  supportsDelivery: { roles: ['admin', 'restaurant'], clean: (v) => (typeof v === 'boolean' ? v : undefined) },
  supportsCollection: { roles: ['admin', 'restaurant'], clean: (v) => (typeof v === 'boolean' ? v : undefined) },

  /* Platform-level: a restaurant may not promote or re-rate itself. */
  isFeatured: { roles: ['admin'], clean: (v) => (typeof v === 'boolean' ? v : undefined) },
  status: { roles: ['admin'], clean: (v) => (['open', 'closed', 'suspended'].includes(v) ? v : undefined) },
  rating: { roles: ['admin'], clean: (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined) },
  reviewCount: { roles: ['admin'], clean: (v) => (Number(v) >= 0 ? Math.round(Number(v)) : undefined) },
  slug: { roles: ['admin'], clean: (v) => String(v).trim().toLowerCase().slice(0, 80) },
};

/**
 * PATCH /api/restaurants/:id — admin, or the restaurant itself.
 *
 * Anything not in the table above is not settable at all, and a field a
 * `restaurant` role may not write is refused with a 403 rather than quietly
 * dropped, so the caller learns their token is not what they thought it was.
 */
export const updateRestaurant = asyncHandler(async (req, res) => {
  const restaurant = await Restaurant.findById(req.params.id);
  if (!restaurant) {
    res.status(404);
    throw new Error('Restaurant not found');
  }

  const role = req.user?.role || 'admin';
  const patch = {};
  const rejected = [];

  for (const [field, value] of Object.entries(req.body || {})) {
    const rule = RESTAURANT_EDITABLE[field];
    if (!rule) {
      rejected.push(field);
      continue;
    }
    if (!rule.roles.includes(role)) {
      res.status(403);
      throw new Error(`Your role is not allowed to change "${field}"`);
    }
    const cleaned = rule.clean(value);
    if (cleaned === undefined) {
      rejected.push(field);
      continue;
    }
    patch[field] = cleaned;
  }

  const before = restaurant.toObject();
  restaurant.set(patch);
  await restaurant.save();

  AuditLog.record({
    req,
    action: 'update',
    resource: 'restaurant',
    resourceId: restaurant._id,
    summary: `Updated ${restaurant.name}`,
    changes: AuditLog.diff(before, restaurant.toObject(), Object.keys(patch)),
  });

  res.json({ success: true, data: restaurant, rejected });
});

/** POST /api/restaurants — admin only. Mounted in restaurantRoutes with requireRole('admin'). */
export const createRestaurant = asyncHandler(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400);
    throw new Error('A restaurant needs a name');
  }

  /* Slug is generated rather than trusted: a client-supplied slug is either
     duplicated (500 on the unique index) or a path-traversal string. */
  const base = String(req.body?.slug || name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'restaurant';

  let slug = base;
  let n = 2;
  while (await Restaurant.exists({ slug })) {
    slug = `${base}-${n++}`;
  }

  const allowed = {};
  for (const field of Object.keys(RESTAURANT_EDITABLE)) {
    if (req.body?.[field] === undefined) continue;
    const cleaned = RESTAURANT_EDITABLE[field].clean(req.body[field]);
    if (cleaned !== undefined) allowed[field] = cleaned;
  }

  const restaurant = await Restaurant.create({ ...allowed, name, slug });

  AuditLog.record({
    req,
    action: 'create',
    resource: 'restaurant',
    resourceId: restaurant._id,
    summary: `Created ${restaurant.name}`,
  });

  res.status(201).json({ success: true, data: restaurant });
});

/**
 * DELETE /api/restaurants/:id — admin only.
 *
 * Refuses while the restaurant still owns menu items. Deleting it would leave
 * those items orphaned with a dangling restaurant reference, and the storefront
 * menu would render them under nothing. Hide it instead — that is a reversible
 * decision, and a CMS should prefer reversible.
 */
export const deleteRestaurant = asyncHandler(async (req, res) => {
  const restaurant = await Restaurant.findById(req.params.id);
  if (!restaurant) {
    res.status(404);
    throw new Error('Restaurant not found');
  }

  const itemCount = await MenuItem.countDocuments({ restaurant: restaurant._id });
  if (itemCount > 0) {
    res.status(409);
    throw new Error(
      `${restaurant.name} still has ${itemCount} menu item(s). Close or move them first, or set the restaurant to "closed" instead.`
    );
  }

  await restaurant.deleteOne();
  await Category.deleteMany({ restaurant: restaurant._id });

  AuditLog.record({
    req,
    action: 'delete',
    resource: 'restaurant',
    resourceId: req.params.id,
    summary: `Deleted ${restaurant.name}`,
  });

  res.json({ success: true, data: { id: String(restaurant._id), name: restaurant.name } });
});

/** PATCH /api/restaurants/:id/items/:itemId/availability */
export const setItemAvailability = asyncHandler(async (req, res) => {
  const { isAvailable } = req.body;

  const item = await MenuItem.findOneAndUpdate(
    { _id: req.params.itemId, restaurant: req.params.id },
    { isAvailable: Boolean(isAvailable) },
    { new: true, runValidators: true }
  );

  if (!item) {
    res.status(404);
    throw new Error('Menu item not found');
  }

  res.json({ success: true, data: item });
});
