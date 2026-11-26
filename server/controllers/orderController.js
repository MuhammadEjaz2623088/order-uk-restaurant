import Order, { ORDER_STATUSES } from '../models/Order.js';
import Restaurant from '../models/Restaurant.js';
import MenuItem from '../models/MenuItem.js';
import asyncHandler from '../middleware/asyncHandler.js';
import { optionalAuth } from '../middleware/auth.js';
import { normaliseSector, isValidSectorShape, formatSector } from '../utils/sector.js';
import { DELIVERY_FEE } from '../utils/money.js';
import { resolvePromo } from '../utils/promo.js';

/**
 * The delivery terms for an order that is not tied to one restaurant.
 *
 * Both the quote and the order placement MUST resolve their fees through
 * feeSourceFor(). calculateTotals() reads `restaurant?.delivery?.deliveryFee`
 * and falls back to 0, so passing a null restaurant silently made delivery
 * free — while the quote charged the flat DELIVERY_FEE. The customer was shown
 * one total and charged Rs. 150 less, which is the kind of discrepancy that
 * erodes trust in a checkout. One source, both paths.
 */
const PLATFORM_DELIVERY = { minOrder: 0, freeDeliveryOver: Infinity, deliveryFee: DELIVERY_FEE };

const feeSourceFor = (restaurant) => restaurant ?? { delivery: PLATFORM_DELIVERY };

/**
 * Expands the client basket against the database and prices it.
 * Prices, names and topping costs always come from the DB — never from the
 * request body — so a tampered payload cannot change what is charged.
 *
 * `restaurantId` scopes the lookup: a restaurant order may only contain that
 * restaurant's items, while a platform order (no restaurant) may contain any
 * catalog item, because the storefront's basket spans the whole menu.
 */
const buildOrderItems = async (restaurantId, rawItems) => {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    const err = new Error('Your basket is empty');
    err.statusCode = 400;
    throw err;
  }

  const ids = rawItems.map((i) => i.menuItem || i.menuItemId).filter(Boolean);
  if (ids.length !== rawItems.length) {
    const err = new Error('Every basket line must reference a menu item');
    err.statusCode = 400;
    throw err;
  }

  const scope = restaurantId ? { restaurant: restaurantId } : {};
  const docs = await MenuItem.find({ _id: { $in: ids }, ...scope }).lean();

  const byId = new Map(docs.map((d) => [d._id.toString(), d]));

  return rawItems.map((raw) => {
    const key = String(raw.menuItem || raw.menuItemId);
    const item = byId.get(key);

    if (!item) {
      const err = new Error(`Menu item ${key} is not available`);
      err.statusCode = 400;
      throw err;
    }
    if (!item.isAvailable) {
      const err = new Error(`${item.name} is currently unavailable`);
      err.statusCode = 409;
      throw err;
    }

    const sizeName = item.sizes?.length ? raw.size || item.defaultSize : null;
    const size = item.sizes?.find((s) => s.name === sizeName) || null;
    const unitPrice = size ? size.price : item.basePrice;

    /* ── Toppings ── */
    const requested = Array.isArray(raw.toppings) ? raw.toppings.map(String) : [];
    const max = item.maxFreeToppings ?? 0;

    if (requested.length > max) {
      const err = new Error(`You can select up to ${max} options free for ${item.name}`);
      err.statusCode = 400;
      throw err;
    }

    const toppings = item.toppings
      .filter((t) => requested.includes(t.name) && t.isAvailable)
      .map((t) => ({ name: t.name, group: t.group, price: t.price }));

    const toppingsTotal = Number(toppings.reduce((sum, t) => sum + t.price, 0).toFixed(2));
    const quantity = Math.max(1, Math.min(Number(raw.quantity) || 1, 20));
    const lineTotal = Number(((unitPrice + toppingsTotal) * quantity).toFixed(2));

    return {
      menuItem: item._id,
      name: item.name,
      image: item.images?.[0] || '',
      category: item.category,
      quantity,
      unitPrice,
      size: size ? { name: size.name, price: size.price } : { name: null, price: 0 },
      toppings,
      toppingsTotal,
      lineTotal,
    };
  });
};

/**
 * POST /api/orders/quote
 * Prices a basket without saving it — used by the basket and checkout totals.
 * `restaurant` is optional; without it the flat platform delivery fee applies.
 */
export const quoteOrder = asyncHandler(async (req, res) => {
  const { restaurant: restaurantId, items, deliveryType = 'delivery', promoCode } = req.body;

  let restaurant = null;
  if (restaurantId) {
    restaurant = await Restaurant.findById(restaurantId);
    if (!restaurant) {
      res.status(404);
      throw new Error('Restaurant not found');
    }
  }

  const built = await buildOrderItems(restaurant?._id || null, items);

  const draft = new Order({
    restaurant: restaurant?._id || null,
    restaurantName: restaurant?.name || 'Order.uk',
    items: built,
    deliveryType,
  });

  /* A platform quote uses the flat fee the storefront shows. */
  const feeSource = feeSourceFor(restaurant);

  /* The client sends the code's NAME only. The amount is resolved here from the
     subtotal this endpoint just priced, so a tampered `promoDiscount` in the
     body is simply not read. */
  const draftSubtotal = built.reduce((sum, i) => sum + Math.round((i.unitPrice + i.toppingsTotal) * i.quantity), 0);
  const promo = resolvePromo(promoCode, { subtotal: draftSubtotal, deliveryType });

  const pricing = draft.calculateTotals(feeSource, {
    promoDiscount: promo.valid ? promo.discount : 0,
    freeDeliveryOverride: promo.valid && promo.freeDelivery,
    promo: promo.valid ? promo : null,
  });

  res.json({
    success: true,
    data: {
      items: built,
      pricing,
      /* Echoed so the UI can say why a code was refused, and so an invalid
         code is a normal response rather than a 400 that breaks the cart. */
      promo: {
        applied: !!promo.valid,
        code: promo.code || null,
        label: promo.valid ? promo.label : null,
        discount: promo.valid ? pricing.discount : 0,
        freeDelivery: !!(promo.valid && promo.freeDelivery),
        reason: promo.valid ? null : promo.reason,
        message: promo.valid ? promo.label : promo.message,
        /* How much more to add to qualify, so the cart can say "add Rs. 450
           more" instead of only "invalid". */
        shortfall: promo.valid ? 0 : (promo.shortfall ?? 0),
      },
      freeDeliveryApplied: draft.freeDeliveryApplied,
      metMinimumOrder: draft.metMinimumOrder,
      minimumOrder: feeSource.delivery?.minOrder ?? 0,
      shortfall: draft.metMinimumOrder
        ? 0
        : Math.max(0, (feeSource.delivery?.minOrder ?? 0) - pricing.subtotal),
    },
  });
});

/**
 * POST /api/orders
 *
 * Places an order. Two shapes are supported:
 *
 *  - Platform order (no `restaurant`): the storefront's basket, which spans
 *    the whole menu. Items are still priced from the database catalog.
 *  - Restaurant order (`restaurant` set): scoped to that kitchen, which must
 *    exist, be open, and deliver to the requested sector.
 *
 * Prices never come from the request body in either case.
 */
export const createOrder = asyncHandler(async (req, res) => {
  const {
    restaurant: restaurantId,
    items,
    deliveryType = 'delivery',
    deliveryAddress = {},
    contact = {},
    payment = {},
    promoCode = null,
    notes = '',
  } = req.body;

  /* A platform order still needs a well-formed sector for the rider. */
  if (deliveryType === 'delivery') {
    const sector = normaliseSector(deliveryAddress.sector);
    if (!isValidSectorShape(sector)) {
      res.status(400);
      throw new Error('A valid delivery sector is required (for example F-7)');
    }
  }

  let restaurant = null;
  if (restaurantId) {
    restaurant = await Restaurant.findById(restaurantId);
    if (!restaurant) {
      res.status(404);
      throw new Error('Restaurant not found');
    }
    if (!restaurant.isAcceptingOrders) {
      res.status(409);
      throw new Error(`${restaurant.name} is not accepting orders right now`);
    }
    if (deliveryType === 'delivery' && !restaurant.supportsDelivery) {
      res.status(409);
      throw new Error(`${restaurant.name} does not offer delivery`);
    }

    /* Reject a basket headed somewhere the restaurant does not deliver */
    if (deliveryType === 'delivery') {
      const sector = normaliseSector(deliveryAddress.sector);
      if (restaurant.deliveryAreas?.length && !restaurant.servesSector(sector)) {
        res.status(409);
        throw new Error(`${restaurant.name} does not deliver to ${sector}`);
      }
    }
  }

  const built = await buildOrderItems(restaurant?._id || null, items);

  const etaMinutes = restaurant?.delivery?.etaMaxMinutes ?? 35;
  const method = payment.method === 'cash' ? 'cash' : 'card';

  /* The promo is resolved from the subtotal priced above, never from the body.
     An unrecognised code is rejected outright rather than silently ignored —
     the customer was shown a discounted total, and quietly charging full price
     at checkout is the worst possible outcome. */
  const pricedSubtotal = built.reduce(
    (sum, i) => sum + Math.round((i.unitPrice + i.toppingsTotal) * i.quantity),
    0
  );
  const promo = resolvePromo(promoCode, { subtotal: pricedSubtotal, deliveryType });

  if (promoCode && !promo.valid) {
    res.status(400);
    throw new Error(promo.message || 'Invalid or expired promo code');
  }

  const order = new Order({
    /* Atomic, so two simultaneous checkouts never share a number. */
    orderNumber: await Order.generateOrderNumber(),
    user: req.user?._id || null,
    restaurant: restaurant?._id || null,
    restaurantName: restaurant?.name || 'Order.uk',
    items: built,
    deliveryType,
    sector: deliveryType === 'delivery' ? normaliseSector(deliveryAddress.sector) : '',
    deliveryAddress: {
      ...deliveryAddress,
      sector: deliveryType === 'delivery' ? normaliseSector(deliveryAddress.sector) : '',
    },
    contact: {
      name: contact.name || req.user?.name || '',
      phone: contact.phone || req.user?.phone || '',
      email: contact.email || req.user?.email || '',
    },
    payment: {
      method,
      status: method === 'cash' ? 'unpaid' : payment.status || 'paid',
      cardLast4: payment.cardLast4 || '',
      transactionRef: payment.transactionRef || '',
      paidAt: method === 'cash' ? null : new Date(),
    },
    notes,
    eta: {
      minutes: etaMinutes,
      promisedAt: new Date(Date.now() + etaMinutes * 60 * 1000),
    },
  });

  order.calculateTotals(feeSourceFor(restaurant), {
    promoDiscount: promo.valid ? promo.discount : 0,
    freeDeliveryOverride: promo.valid && promo.freeDelivery,
    promo: promo.valid ? promo : null,
  });
  order.pushStatus('Order Placed');

  if (order.pricing.total <= 0) {
    res.status(400);
    throw new Error('Order total must be greater than zero');
  }

  await order.save();

  if (restaurant?._id) {
    await Restaurant.updateOne({ _id: restaurant._id }, { $inc: { 'stats.ordersCompleted': 1 } });
  }

  res.status(201).json({
    success: true,
    data: order,
    /* The storefront already understands this shape. */
    order: order.toClient(),
    links: {
      track: `${req.protocol}://${req.get('host')}/api/orders/track/${order.orderNumber}`,
    },
  });
});

/** GET /api/orders — the signed-in customer's history. */
export const listMyOrders = asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;

  const filter = { user: req.user._id };
  if (status) filter.status = { $in: String(status).split(',') };

  const safeLimit = Math.min(Number(limit) || 20, 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate('restaurant', 'name logoUrl slug')
      ,
    Order.countDocuments(filter),
  ]);

  res.json({
    success: true,
    count: orders.length,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
    data: orders,
  });
});

/**
 * GET /api/orders/track/:orderNumber — public tracking, no auth needed.
 *
 * Returns both the full tracking view and `order`, the exact object
 * track-order.html already knows how to draw, so the page can render an API
 * order without translating anything.
 */
export const trackOrder = asyncHandler(async (req, res) => {
  const { orderNumber } = req.params;
  const wanted = String(orderNumber).trim().replace(/^#/, '').toUpperCase();

  const order = await Order.findOne({ orderNumber: wanted }).populate(
    'restaurant',
    'name logoUrl slug cuisine'
  );

  if (!order) {
    res.status(404);
    throw new Error('No order found with that number');
  }

  res.json({
    success: true,
    data: {
      orderNumber: order.orderNumber,
      status: order.status,
      progress: order.progress,
      placedAt: order.placedAt,
      eta: order.eta,
      driver: order.driver,
      restaurant: order.restaurant,
      items: order.items,
      pricing: order.pricing,
      /* Only the sector leaves the server; the street address stays private.
         This endpoint is unauthenticated and order numbers are sequential, so
         toPublic() omits the address, phone and email entirely. */
      sector: formatSector(order.sector || order.deliveryAddress?.sector),
      statusHistory: order.statusHistory,
    },
    /* Anonymous-safe: no address, phone or email. See Order#toPublic. */
    order: order.toPublic(),
  });
});

/**
 * Does this signed-in user own the order?
 *
 * A registered order links to `user` directly. A guest order has no user, so
 * ownership falls back to the contact email matching the signed-in account.
 * Anything else is somebody else's order.
 */
const ownsOrder = (order, user) => {
  if (!user) return false;
  if (order.user) return order.user.equals(user._id);
  const contactEmail = order.contact?.email || '';
  return !!contactEmail && contactEmail === user.email;
};

/** GET /api/orders/:id */
export const getOrder = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id).populate('restaurant', 'name logoUrl slug');

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }
  /* Guests may only read their order by number, not by id */
  if (!ownsOrder(order, req.user)) {
    res.status(403);
    throw new Error('Not authorised to view this order');
  }

  res.json({ success: true, data: order, order: order.toClient() });
});

/** PATCH /api/orders/:id/status — restaurant/admin */
export const updateOrderStatus = asyncHandler(async (req, res) => {
  const { status, note = '' } = req.body;
  const allowed = [...ORDER_STATUSES, 'Cancelled', 'Refunded'];

  if (!allowed.includes(status)) {
    res.status(400);
    throw new Error(`Status must be one of: ${allowed.join(', ')}`);
  }

  const order = await Order.findById(req.params.id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }
  if (['Delivered', 'Cancelled', 'Refunded'].includes(order.status)) {
    res.status(409);
    throw new Error(`Order is already ${order.status} and can no longer change status`);
  }

  order.pushStatus(status, note);
  await order.save();

  res.json({ success: true, data: order });
});

/** PATCH /api/orders/:id/cancel — customer, before dispatch */
export const cancelOrder = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }
  if (!ownsOrder(order, req.user)) {
    res.status(403);
    throw new Error('Not authorised to cancel this order');
  }
  if (order.status !== 'Order Placed') {
    res.status(409);
    throw new Error('This order is already being prepared and can no longer be cancelled');
  }

  order.pushStatus('Cancelled', req.body.reason || 'Cancelled by customer');
  await order.save();

  /* A platform order belongs to no restaurant, so there is no stat to undo. */
  if (order.restaurant) {
    await Restaurant.updateOne({ _id: order.restaurant }, { $inc: { 'stats.ordersCompleted': -1 } });
  }

  res.json({ success: true, data: order, order: order.toClient() });
});
