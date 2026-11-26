import Order, { ORDER_STATUSES, TERMINAL_STATUSES } from '../models/Order.js';
import MenuItem from '../models/MenuItem.js';
import Category from '../models/Category.js';
import Restaurant from '../models/Restaurant.js';
import User from '../models/User.js';
import Counter, { peekOrderNumber } from '../models/Counter.js';
import asyncHandler from '../middleware/asyncHandler.js';
import { badRequest, notFound, conflict } from '../utils/httpError.js';
import { priceOrder, taxFor, toRupees } from '../utils/money.js';
import { normaliseSector, isValidSectorShape } from '../utils/sector.js';

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\&');

/** Shared filter builder for the dashboard's order table. */
function orderFilter(query) {
  const { status, sector, search, from, to, restaurant, payment } = query;
  const filter = {};

  if (status) {
    const wanted = String(status)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (wanted.length) filter.status = { $in: wanted };
  }

  if (sector) filter.sector = normaliseSector(sector);
  if (restaurant) filter.restaurant = restaurant;
  if (payment) filter['payment.method'] = String(payment);

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [
      { orderNumber: rx },
      { 'contact.name': rx },
      { 'contact.email': rx },
      { 'contact.phone': rx },
    ];
  }

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }

  return filter;
}

/* ─────────────────────────── KPIs ─────────────────────────── */

/**
 * GET /api/admin/stats
 * The dashboard's four headline numbers, plus a 7-day revenue series.
 */
export const getStats = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
  const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
  since.setHours(0, 0, 0, 0);

  const [
    totalOrders,
    pendingOrders,
    revenueAgg,
    productCount,
    activeProducts,
    categoryCount,
    customerCount,
    restaurantCount,
    dailyAgg,
    topProducts,
  ] = await Promise.all([
    Order.countDocuments({}),
    Order.countDocuments({ status: { $in: ['Order Placed', 'Preparing Food', 'Out for Delivery'] } }),
    /* Cancelled and refunded orders are not money in the bank. */
    Order.aggregate([
      { $match: { status: { $nin: ['Cancelled', 'Refunded'] } } },
      { $group: { _id: null, revenue: { $sum: '$pricing.total' }, avg: { $avg: '$pricing.total' } } },
    ]),
    MenuItem.countDocuments({}),
    MenuItem.countDocuments({ isAvailable: true }),
    Category.countDocuments({}),
    User.countDocuments({ role: 'customer' }),
    Restaurant.countDocuments({}),
    Order.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          orders: { $sum: 1 },
          revenue: { $sum: '$pricing.total' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Order.aggregate([
      { $unwind: '$items' },
      { $match: { status: { $nin: ['Cancelled', 'Refunded'] } } },
      { $group: { _id: '$items.name', quantity: { $sum: '$items.quantity' } } },
      { $sort: { quantity: -1 } },
      { $limit: 5 },
    ]),
  ]);

  const revenue = toRupees(revenueAgg[0]?.revenue || 0);

  res.json({
    success: true,
    data: {
      kpis: {
        totalOrders,
        pendingOrders,
        revenue,
        averageOrderValue: toRupees(revenueAgg[0]?.avg || 0),
        products: productCount,
        activeProducts,
        categories: categoryCount,
        customers: customerCount,
        restaurants: restaurantCount,
      },
      /* Filled in even when empty, so the chart axis is stable. */
      daily: Array.from({ length: days }, (_, i) => {
        const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const hit = dailyAgg.find((x) => x._id === d);
        return { date: d, orders: hit?.orders || 0, revenue: toRupees(hit?.revenue || 0) };
      }),
      topProducts: topProducts.map((p) => ({ name: p._id, quantity: p.quantity })),
      nextOrderNumber: await peekOrderNumber(),
      statuses: [...ORDER_STATUSES, ...TERMINAL_STATUSES],
    },
  });
});

/* ─────────────────────────── orders ────────────────────────── */

/** GET /api/admin/orders — every order, filtered, paginated. */
export const listOrders = asyncHandler(async (req, res) => {
  const { page = 1, limit = 25, sort = '-createdAt' } = req.query;
  const filter = orderFilter(req.query);

  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const sortSpec = { '-createdAt': { createdAt: -1 }, createdAt: { createdAt: 1 } }[String(sort)] || {
    createdAt: -1,
  };

  const [docs, total] = await Promise.all([
    Order.find(filter)
      .sort(sortSpec)
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate('restaurant', 'name slug')
      .lean({ virtuals: true }),
    Order.countDocuments(filter),
  ]);

  res.json({
    success: true,
    count: docs.length,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
    data: docs.map((o) => ({
      ...Order.hydrate(o).toClient(),
      _id: String(o._id),
      createdAt: o.createdAt,
      restaurantName: o.restaurantName,
    })),
  });
});

/** GET /api/admin/orders/:id — full detail for the dashboard drawer. */
export const getOrderDetail = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id)
    .populate('restaurant', 'name slug logoUrl')
    .populate('user', 'name email phone');

  if (!order) throw notFound('Order not found');

  res.json({
    success: true,
    data: order,
    order: order.toClient(),
    /* Staff need the full address; customers only ever see the sector. */
    delivery: {
      address: order.deliveryAddress,
      contact: order.contact,
      eta: order.eta,
      driver: order.driver,
    },
  });
});

/**
 * POST /api/admin/orders — an order taken by staff (phone / walk-in).
 * Lines are priced from the catalog when a product is referenced.
 */
export const createOrder = asyncHandler(async (req, res) => {
  const {
    customer = {},
    items = [],
    sector,
    address = '',
    payment = 'Cash on Delivery',
    notes = '',
    status = 'Order Placed',
  } = req.body;

  if (!Array.isArray(items) || items.length === 0) throw badRequest('An order needs at least one item');

  const allowed = [...ORDER_STATUSES, ...TERMINAL_STATUSES];
  if (!allowed.includes(status)) throw badRequest(`Status must be one of: ${allowed.join(', ')}`);

  const normSector = normaliseSector(sector);
  if (normSector && !isValidSectorShape(normSector)) {
    throw badRequest('Sector looks wrong - use a form like F-7');
  }

  /* Prefer the catalog price; fall back to the entered price for a free-text
     line, which is what staff use for an item not on the menu. */
  const ids = items.map((i) => i.productId || i.menuItem).filter(Boolean);
  const docs = ids.length ? await MenuItem.find({ _id: { $in: ids } }).lean() : [];
  const byId = new Map(docs.map((d) => [d._id.toString(), d]));

  const built = items.map((raw) => {
    const key = raw.productId || raw.menuItem;
    const item = key ? byId.get(String(key)) : null;
    const qty = Math.max(1, Math.min(Number(raw.qty ?? raw.quantity) || 1, 50));
    const price = item ? item.basePrice : toRupees(raw.price);
    const name = item ? item.name : String(raw.name || '').trim();

    if (!name) throw badRequest('Every line needs a product or a name');

    return {
      menuItem: item?._id ?? null,
      name,
      image: item?.images?.[0] || '',
      category: item?.category || '',
      quantity: qty,
      unitPrice: price,
      size: { name: null, price: 0 },
      toppings: [],
      toppingsTotal: 0,
      lineTotal: Math.round(price * qty),
    };
  });

  const subtotal = built.reduce((sum, i) => sum + i.lineTotal, 0);
  const deliveryFee = subtotal > 0 ? 150 : 0;
  /* Staff-entered orders never carry a promo. That is deliberate: it is the one
     order path with no customer-supplied basket, and taking a discount here
     would mean trusting a figure typed into an admin form. Compensate on the
     order rather than by pricing it off. */
  const pricing = priceOrder({ subtotal, deliveryFee });

  const order = new Order({
    orderNumber: await Order.generateOrderNumber(),
    user: null,
    restaurant: null,
    restaurantName: 'Order.uk',
    items: built,
    deliveryType: 'delivery',
    sector: normSector,
    deliveryAddress: {
      line1: String(address || '').slice(0, 200),
      city: 'Islamabad',
      sector: normSector,
    },
    contact: {
      name: String(customer.name || '').slice(0, 80),
      phone: String(customer.phone || '').slice(0, 32),
      email: String(customer.email || '').toLowerCase().slice(0, 120),
    },
    payment: {
      method: /cash/i.test(payment) ? 'cash' : 'card',
      status: /cash/i.test(payment) ? 'unpaid' : 'paid',
      paidAt: /cash/i.test(payment) ? null : new Date(),
    },
    notes: String(notes || '').slice(0, 500),
    eta: { minutes: 35, promisedAt: new Date(Date.now() + 35 * 60 * 1000) },
  });

  order.pricing = pricing;
  order.pushStatus(status);

  await order.save();
  res.status(201).json({ success: true, data: order, order: order.toClient() });
});

/** PATCH /api/admin/orders/:id/status — advance an order from the dashboard. */
export const updateOrderStatus = asyncHandler(async (req, res) => {
  const { status, note = '' } = req.body;
  const allowed = [...ORDER_STATUSES, ...TERMINAL_STATUSES];

  if (!allowed.includes(status)) {
    throw badRequest(`Status must be one of: ${allowed.join(', ')}`);
  }

  const order = await Order.findById(req.params.id);
  if (!order) throw notFound('Order not found');

  if (TERMINAL_STATUSES.includes(order.status)) {
    throw conflict(`Order is already ${order.status} and can no longer change status`);
  }

  order.pushStatus(status, String(note).slice(0, 300));
  await order.save();

  res.json({ success: true, data: order, order: order.toClient() });
});

/** PATCH /api/admin/orders/:id — edit the mutable customer-facing fields. */
export const updateOrder = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) throw notFound('Order not found');

  const { customer = {}, address, sector, notes, payment } = req.body;

  if (customer.name !== undefined) order.contact.name = String(customer.name).slice(0, 80);
  if (customer.phone !== undefined) order.contact.phone = String(customer.phone).slice(0, 32);
  if (customer.email !== undefined) {
    order.contact.email = String(customer.email).toLowerCase().slice(0, 120);
  }
  if (address !== undefined) order.deliveryAddress.line1 = String(address).slice(0, 200);
  if (sector !== undefined) {
    const s = normaliseSector(sector);
    if (s && !isValidSectorShape(s)) throw badRequest('Sector looks wrong - use a form like F-7');
    order.sector = s;
    order.deliveryAddress.sector = s;
  }
  if (notes !== undefined) order.notes = String(notes).slice(0, 500);
  if (payment !== undefined) {
    order.payment.method = /cash/i.test(payment) ? 'cash' : 'card';
    if (order.payment.method === 'paid' && !order.payment.paidAt) order.payment.paidAt = new Date();
  }

  await order.save();
  res.json({ success: true, data: order, order: order.toClient() });
});

/** DELETE /api/admin/orders/:id */
export const deleteOrder = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) throw notFound('Order not found');

  await order.deleteOne();
  res.json({ success: true, data: { id: String(order._id) }, meta: { deleted: true } });
});

/* ─────────────────────────── counter ───────────────────────── */

/** GET /api/admin/counter/order-number — what the next order will be. */
export const getNextOrderNumber = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: { next: await peekOrderNumber() } });
});

/** POST /api/admin/counter/order-number/reset — keep a number in use. */
export const resetOrderNumber = asyncHandler(async (req, res) => {
  const raw = String(req.body?.value ?? '').trim().replace(/^#/, '');
  if (!/^\d{6}$/.test(raw)) throw badRequest('Provide a six-digit value, for example 100000');

  const target = Number(raw);
  const current = await Counter.findById('order-number').lean();
  if (current && current.seq >= target) {
    throw conflict(`The counter is already past ${raw}; move it forward, not back.`);
  }

  await Counter.findByIdAndUpdate(
    'order-number',
    { $set: { seq: target - 1 } },
    { upsert: true, new: true }
  );

  res.json({ success: true, data: { next: await peekOrderNumber() } });
});
