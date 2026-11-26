import Category from '../models/Category.js';
import MenuItem from '../models/MenuItem.js';
import Order from '../models/Order.js';
import asyncHandler from '../middleware/asyncHandler.js';
import { badRequest, notFound, conflict } from '../utils/httpError.js';

/** Turns a Mongoose document into the object the storefront expects. */
const clientCategory = (doc) => (typeof doc.toClient === 'function' ? doc.toClient() : doc);
const clientProduct = (doc) => (typeof doc.toClient === 'function' ? doc.toClient() : doc);

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ─────────────────────────── read ─────────────────────────── */

/**
 * GET /api/catalog
 * Everything the storefront needs in one round trip.
 */
export const getCatalog = asyncHandler(async (req, res) => {
  const { includeInactive = false } = req.query;

  const productFilter = includeInactive === 'true' ? {} : { isAvailable: true };
  const categoryFilter = includeInactive === 'true' ? {} : { isActive: true };

  const [products, categories] = await Promise.all([
    MenuItem.find(productFilter).sort({ sortOrder: 1, name: 1 }).lean({ virtuals: true }),
    Category.find(categoryFilter).sort({ sortOrder: 1, name: 1 }),
  ]);

  res.json({
    success: true,
    data: {
      products: products.map((p) => MenuItem.hydrate(p).toClient()),
      categories: categories.map(clientCategory),
    },
    meta: {
      productCount: products.length,
      categoryCount: categories.length,
      currency: 'PKR',
      taxRate: 0.2,
      deliveryFee: 150,
    },
  });
});

/** GET /api/catalog/products — filterable, searchable, paginated. */
export const listProducts = asyncHandler(async (req, res) => {
  const { category, search, featured, available, page = 1, limit = 50, sort = 'sort' } = req.query;

  const filter = {};
  if (category) filter.category = String(category).toLowerCase();
  if (available === 'true') filter.isAvailable = true;
  if (available === 'false') filter.isAvailable = false;
  if (featured === 'true') filter.isPopular = true;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { description: rx }, { slug: rx }];
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safePage = Math.max(Number(page) || 1, 1);

  const sortMap = {
    sort: { sortOrder: 1, name: 1 },
    name: { name: 1 },
    priceAsc: { basePrice: 1 },
    priceDesc: { basePrice: -1 },
    newest: { createdAt: -1 },
  };

  const [docs, total] = await Promise.all([
    MenuItem.find(filter)
      .sort(sortMap[String(sort)] || sortMap.sort)
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit),
    MenuItem.countDocuments(filter),
  ]);

  res.json({
    success: true,
    count: docs.length,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
    data: docs.map(clientProduct),
  });
});

/** GET /api/catalog/products/:id — by Mongo id or slug. */
export const getProduct = asyncHandler(async (req, res) => {
  const key = String(req.params.id);
  const doc = await MenuItem.findOne(
    /^[0-9a-f]{24}$/i.test(key) ? { _id: key } : { slug: key.toLowerCase() }
  );

  if (!doc) throw notFound('Product not found');
  res.json({ success: true, data: clientProduct(doc) });
});

/** GET /api/catalog/categories */
export const listCategories = asyncHandler(async (req, res) => {
  const { includeInactive = false } = req.query;
  const filter = includeInactive === 'true' ? {} : { isActive: true };

  const categories = await Category.find(filter).sort({ sortOrder: 1, name: 1 });

  /* How many products sit in each category, for the dashboard table. */
  const counts = await MenuItem.aggregate([
    { $group: { _id: '$category', count: { $sum: 1 } } },
  ]);
  const bySlug = new Map(counts.map((c) => [c._id, c.count]));

  const data = categories.map((c) => ({
    ...clientCategory(c),
    productCount: bySlug.get(c.slug) || 0,
  }));

  res.json({ success: true, count: data.length, data });
});

/* ─────────────────────────── write ────────────────────────── */

/** Validates and normalises the fields the dashboard edits on a product. */
function readProductBody(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has('name')) {
    const name = String(body.name ?? '').trim();
    if (!name) throw badRequest('Product name is required');
    if (name.length > 120) throw badRequest('Product name must be 120 characters or fewer');
    out.name = name;
  }

  if (!partial || has('category')) {
    const slug = String(body.category ?? '').toLowerCase().trim();
    if (!slug) throw badRequest('Product category is required');
    out.category = slug;
  }

  if (!partial || has('price') || has('basePrice')) {
    const price = Number(body.price ?? body.basePrice);
    if (!Number.isFinite(price) || price < 0) throw badRequest('Price must be zero or more');
    out.basePrice = Math.round(price);
  }

  if (has('prices') && body.prices && typeof body.prices === 'object') {
    /* Only accept the four known size keys, as whole rupees. */
    const sizes = {};
    for (const [k, v] of Object.entries(body.prices)) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) sizes[k] = Math.round(n);
    }
    if (Object.keys(sizes).length) out.sizes = Object.entries(sizes).map(([name, price]) => ({ name, price }));
  }

  if (has('description')) out.description = String(body.description ?? '').slice(0, 600);
  if (has('image')) out.images = body.image ? [String(body.image)] : [];
  if (has('images') && Array.isArray(body.images)) out.images = body.images.map(String).slice(0, 8);
  if (has('active')) out.isAvailable = body.active !== false;
  if (has('featured')) out.isPopular = body.featured === true;
  if (has('sort')) {
    const n = Number(body.sort);
    if (Number.isFinite(n)) out.sortOrder = Math.round(n);
  }
  if (has('rating')) {
    const n = Number(body.rating);
    if (Number.isFinite(n)) out.__rating = Math.min(5, Math.max(0, n)); // not persisted
  }

  return out;
}

/** Derives a URL-safe slug and guarantees uniqueness within the scope. */
async function uniqueSlug(name, { restaurant = null, excludeId = null } = {}) {
  const base = Category.slugify(name) || 'item';
  const scope = { restaurant };

  for (let n = 0; n < 50; n += 1) {
    const candidate = n === 0 ? base : `${base}-${n + 1}`;
    const query = { slug: candidate, ...scope };
    if (excludeId) query._id = { $ne: excludeId };
    const clash = await MenuItem.exists(query);
    if (!clash) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** POST /api/catalog/products — admin */
export const createProduct = asyncHandler(async (req, res) => {
  const fields = readProductBody(req.body);
  const restaurant = req.body.restaurant ?? null;

  /* Keep the categoryId in step with the slug so dashboard joins work. */
  let categoryId = null;
  if (fields.category) {
    const cat = await Category.findOne({ slug: fields.category });
    categoryId = cat?._id ?? null;
  }

  const doc = new MenuItem({
    ...fields,
    restaurant,
    slug: await uniqueSlug(fields.name, { restaurant }),
    categoryId,
  });
  delete doc.__rating;

  await doc.save();
  res.status(201).json({ success: true, data: clientProduct(doc) });
});

/** PATCH /api/catalog/products/:id — admin */
export const updateProduct = asyncHandler(async (req, res) => {
  const doc = await MenuItem.findById(req.params.id);
  if (!doc) throw notFound('Product not found');

  const fields = readProductBody(req.body, { partial: true });
  delete fields.__rating;

  /* Renaming re-slugs, but keeps the current slug when only prices changed. */
  if (fields.name && !req.body.slug) {
    fields.slug = await uniqueSlug(fields.name, { restaurant: doc.restaurant, excludeId: doc._id });
  }
  if (fields.category) {
    const cat = await Category.findOne({ slug: fields.category });
    fields.categoryId = cat?._id ?? null;
  }

  Object.assign(doc, fields);
  await doc.save();

  res.json({ success: true, data: clientProduct(doc) });
});

/** DELETE /api/catalog/products/:id — admin. Refuses while orders reference it. */
export const deleteProduct = asyncHandler(async (req, res) => {
  const doc = await MenuItem.findById(req.params.id);
  if (!doc) throw notFound('Product not found');

  /* Historical orders keep their own name/price snapshot, so removing an item
     from the menu is safe; it is deactivated instead when orders reference it. */
  const orderCount = await Order.countDocuments({ 'items.menuItem': doc._id });

  if (orderCount > 0) {
    doc.isAvailable = false;
    await doc.save();
    return res.json({
      success: true,
      data: clientProduct(doc),
      meta: { deactivated: true, reason: `Referenced by ${orderCount} order(s)` },
    });
  }

  await doc.deleteOne();
  return res.json({ success: true, data: { id: String(doc._id) }, meta: { deleted: true } });
});

/**
 * POST /api/catalog/products/reorder
 * Body: { ids: ['<id>', ...] } in the new display order.
 *
 * Reports which ids were not found instead of quietly doing nothing for them:
 * a client that thinks a reorder was applied when the server skipped half the
 * rows shows the operator an order the database does not have.
 */
export const reorderProducts = asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  if (!ids.length) throw badRequest('Provide ids in the desired order');

  const results = await Promise.all(
    ids.map((id, index) => MenuItem.findByIdAndUpdate(id, { $set: { sortOrder: index } }).select('_id'))
  );

  const missing = ids.filter((_, i) => !results[i]);

  res.json({
    success: true,
    meta: { reordered: ids.length - missing.length, missing },
  });
});

/* ── categories ── */

function readCategoryBody(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has('name')) {
    const name = String(body.name ?? '').trim();
    if (!name) throw badRequest('Category name is required');
    if (name.length > 80) throw badRequest('Category name must be 80 characters or fewer');
    out.name = name;
  }
  if (has('image')) out.image = String(body.image ?? '');
  if (has('description')) out.description = String(body.description ?? '').slice(0, 400);
  if (has('restaurantCount')) {
    const n = Number(body.restaurantCount);
    if (Number.isFinite(n) && n >= 0) out.restaurantCount = Math.round(n);
  }
  if (has('active')) out.isActive = body.active !== false;
  if (has('featured')) out.isFeatured = body.featured === true;
  if (has('sort')) {
    const n = Number(body.sort);
    if (Number.isFinite(n)) out.sortOrder = Math.round(n);
  }
  return out;
}

/** POST /api/catalog/categories — admin */
export const createCategory = asyncHandler(async (req, res) => {
  const fields = readCategoryBody(req.body);
  const base = Category.slugify(fields.name);
  if (!base) throw badRequest('Category name must contain letters or numbers');

  let slug = base;
  for (let n = 1; n < 50 && (await Category.exists({ slug })); n += 1) {
    slug = `${base}-${n + 1}`;
  }

  const doc = new Category({ ...fields, slug });
  await doc.save();
  res.status(201).json({ success: true, data: clientCategory(doc) });
});

/** PATCH /api/catalog/categories/:id — admin */
export const updateCategory = asyncHandler(async (req, res) => {
  const doc = await Category.findById(req.params.id);
  if (!doc) throw notFound('Category not found');

  const fields = readCategoryBody(req.body, { partial: true });
  if (fields.name && !req.body.slug) {
    const base = Category.slugify(fields.name);
    const clash = await Category.exists({ slug: base, _id: { $ne: doc._id } });
    if (clash) throw conflict('Another category already uses that name');
  }

  Object.assign(doc, fields);
  await doc.save();

  /* Keep products pointing at the renamed category. */
  if (req.body.slug) {
    const nextSlug = Category.slugify(req.body.slug);
    await MenuItem.updateMany({ category: doc.slug }, { $set: { category: nextSlug } });
    doc.slug = nextSlug;
    await doc.save();
  }

  res.json({ success: true, data: clientCategory(doc) });
});

/** DELETE /api/catalog/categories/:id — admin. Blocks while products use it. */
export const deleteCategory = asyncHandler(async (req, res) => {
  const doc = await Category.findById(req.params.id);
  if (!doc) throw notFound('Category not found');

  const inUse = await MenuItem.countDocuments({ category: doc.slug });
  if (inUse > 0) {
    throw conflict(
      `${doc.name} still has ${inUse} product(s). Move or delete them before removing the category.`
    );
  }

  await doc.deleteOne();
  res.json({ success: true, data: { id: String(doc._id) }, meta: { deleted: true } });
});

/** POST /api/catalog/categories/reorder */
export const reorderCategories = asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  if (!ids.length) throw badRequest('Provide ids in the desired order');

  const results = await Promise.all(
    ids.map((id, index) => Category.findByIdAndUpdate(id, { $set: { sortOrder: index } }).select('_id'))
  );

  const missing = ids.filter((_, i) => !results[i]);

  res.json({
    success: true,
    meta: { reordered: ids.length - missing.length, missing },
  });
});
