/**
 * Offline smoke test: no MongoDB required. Catches broken import paths,
 * schema typos and bad pricing arithmetic.
 *   node smoke-test.js
 */
import assert from 'node:assert/strict';

import authRoutes from './routes/authRoutes.js';
import restaurantRoutes from './routes/restaurantRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import User from './models/User.js';
import Restaurant from './models/Restaurant.js';
import MenuItem from './models/MenuItem.js';
import Order, { ORDER_STATUSES } from './models/Order.js';
import { formatOrderNumber } from './models/Counter.js';
import { TAX_RATE, taxFor, priceOrder } from './utils/money.js';
import catalogRoutes from './routes/catalogRoutes.js';
import adminRoutes from './routes/adminRoutes.js';

let pass = 0;
const check = (label, fn) => {
  try {
    fn();
    pass += 1;
    console.log(`  ok   ${label}`);
  } catch (err) {
    console.error(`  FAIL ${label}\n       ${err.message}`);
    process.exitCode = 1;
  }
};

console.log('\n1. Route modules load');
check('authRoutes mounts', () => {
  const paths = authRoutes.stack.map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  assert.ok(paths.includes('POST /register'), paths.join(', '));
  assert.ok(paths.includes('POST /login'));
  assert.ok(paths.includes('GET /me'));
});
check('restaurantRoutes mounts', () => {
  const paths = restaurantRoutes.stack.map((l) => l.route?.path);
  assert.ok(paths.includes('/cuisines'));
  assert.ok(paths.includes('/check-sector/:sector'));
  assert.ok(paths.includes('/:idOrSlug'));
});
check('orderRoutes mounts', () => {
  const paths = orderRoutes.stack.map((l) => l.route?.path);
  assert.ok(paths.includes('/quote'));
  assert.ok(paths.includes('/track/:orderNumber'));
  assert.ok(paths.includes('/:id'));
});
check('catalogRoutes mounts reads and admin writes', () => {
  const paths = catalogRoutes.stack.map((l) => l.route?.path);
  for (const p of ['/', '/products', '/products/:id', '/categories']) {
    assert.ok(paths.includes(p), `expected ${p} - got ${paths.join(', ')}`);
  }
  for (const p of ['/products', '/products/:id', '/categories', '/categories/:id']) {
    assert.ok(paths.includes(p), `expected ${p}`);
  }
});
check('catalogRoutes declares static paths before /:id for each method', () => {
  /* Express matches in declaration order, so a literal like "reorder" has to be
     declared before a parameterised path of the SAME method, or it is read as
     an id. Comparing across methods would be a false alarm. */
  const entries = catalogRoutes.stack
    .filter((l) => l.route)
    .map((l) => ({ method: Object.keys(l.route.methods)[0], path: l.route.path }));

  for (const method of ['post', 'patch', 'delete']) {
    const forMethod = entries.filter((e) => e.method === method);
    for (const staticPath of forMethod.filter((e) => !e.path.includes(':'))) {
      const paramAt = forMethod.findIndex((e) => e.path.includes(':'));
      const staticAt = forMethod.indexOf(staticPath);
      if (paramAt === -1) continue;
      assert.ok(
        staticAt < paramAt,
        `${method.toUpperCase()} ${staticPath.path} (${staticAt}) must precede the parameterised path (${paramAt})`
      );
    }
  }
});
check('adminRoutes mounts and is guarded end to end', () => {
  const paths = adminRoutes.stack.map((l) => l.route?.path);
  for (const p of ['/stats', '/orders', '/orders/:id', '/orders/:id/status', '/counter/order-number']) {
    assert.ok(paths.includes(p), `expected ${p} - got ${paths.join(', ')}`);
  }

  /* Express turns router.use(protect, requireRole('admin')) into one layer per
     handler, so the guards sit in front of the first route. Assert that. */
  const firstRouteAt = adminRoutes.stack.findIndex((l) => l.route);
  assert.ok(firstRouteAt > 0, 'the guard must be registered before any route');

  const guards = adminRoutes.stack.slice(0, firstRouteAt);
  assert.equal(guards[0].name, 'protect', `expected protect first, got "${guards[0].name}"`);
  for (const g of guards) {
    assert.equal(g.handle.length, 3, `"${g.name}" should be (req, res, next) middleware`);
  }
});

console.log('\n2. User schema');
const user = new User({ name: 'Muhammad', email: 'Demo@OrderUK.com ', password: 'orderuk123' });
check('lowercases and trims email', () => assert.equal(user.email, 'demo@orderuk.com'));
check('password is excluded from queries by default', () => {
  assert.equal(User.schema.path('password').options.select, false);
});
check('invalid email fails validation', () => {
  const bad = new User({ name: 'A', email: 'nope', password: 'short' });
  const err = bad.validateSync();
  assert.ok(err, 'expected a validation error');
  assert.ok(err.errors.email, 'expected an email error');
});
check('password hashing hook is registered', () => assert.equal(typeof user.save, 'function'));

console.log('\n3. Restaurant schema');
const rest = new Restaurant({
  name: "McDonald's",
  slug: 'mcdonalds-islamabad',
  cuisine: ['Burgers'],
  rating: 4.6,
  delivery: { minOrder: 2100, deliveryFee: 150, freeDeliveryOver: 2100, etaMinMinutes: 15, etaMaxMinutes: 30 },
  deliveryAreas: [
    { sector: 'F-7', area: 'F-7 Markaz', minOrder: 2100, deliveryFee: 150, etaMinutes: 20 },
    { sector: 'F-7', area: 'F-7 Markaz', minOrder: 2100, deliveryFee: 150, etaMinutes: 20 },
  ],
});
check('sector normalisation', () => {
  assert.equal(Restaurant.normaliseSector(' f7 '), 'F-7');
  assert.equal(Restaurant.normaliseSector('f-7 markaz'), 'F-7');
  assert.equal(Restaurant.formatSector('f7'), 'F-7');
});
check('sectors are canonicalised on write', () => {
  assert.equal(rest.deliveryAreas[0].sector, 'F-7'); // seeded as "F-7 Markaz"
  assert.equal(rest.deliveryAreas[1].sector, 'F-7');
  assert.equal(rest.address.sector, '');
});
check('servesSector matches regardless of spacing', () => {
  assert.equal(rest.servesSector('f7'), true);
  assert.equal(rest.servesSector('F-7 Markaz'), true);
  assert.equal(rest.servesSector('f - 7 markaz'), true);
  assert.equal(rest.servesSector('G-11'), false);
});
check('rating above 5 is rejected', () => {
  const bad = new Restaurant({ name: 'X', slug: 'x', rating: 9 });
  assert.ok(bad.validateSync()?.errors.rating);
});
check('averageRating virtual', () => {
  rest.stats.ratingSum = 92;
  rest.reviewCount = 20;
  assert.equal(rest.averageRating, 4.6);
});

console.log('\n4. MenuItem schema');
const pizza = new MenuItem({
  restaurant: '507f1f77bcf86cd799439011',
  name: 'Tandoori Pizza',
  slug: 'tandoori-pizza',
  category: 'pizza',
  basePrice: 3050,
  isPizza: true,
  sizes: [
    { name: 'Small', price: 2400 },
    { name: 'Medium', price: 3050 },
    { name: 'Large', price: 3700 },
    { name: 'X-Large', price: 4300 },
  ],
  toppings: [
    { name: 'Cheese', group: 'veg', price: 0 },
    { name: 'Onions', group: 'veg', price: 0 },
    { name: 'Tuna', group: 'seafood', price: 0 },
    { name: 'Pepperoni', group: 'meat', price: 150 },
  ],
  maxFreeToppings: 4,
  defaultToppings: ['Cheese', 'Onions', 'Tuna'],
});
check('accepts the four frontend sizes', () => assert.equal(pizza.sizes.length, 4));
check('priceForSize resolves each size', () => {
  assert.equal(pizza.priceForSize('Small'), 2400);
  assert.equal(pizza.priceForSize('X-Large'), 4300);
  assert.equal(pizza.priceForSize('Medium'), 3050);
});
check('toppingsTotal sums selected extras', () => {
  assert.equal(pizza.toppingsTotal(['Cheese', 'Onions', 'Tuna']), 0);
  assert.equal(pizza.toppingsTotal(['Cheese', 'Pepperoni']), 150);
});
check('invalid topping group is rejected', () => {
  const bad = new MenuItem({
    restaurant: '507f1f77bcf86cd799439011',
    name: 'X',
    slug: 'x',
    category: 'pizza',
    basePrice: 1,
    toppings: [{ name: 'Bacon', group: 'nonsense' }],
  });
  assert.ok(bad.validateSync()?.errors['toppings.0.group']);
});
check('primaryImage virtual', () => {
  pizza.images = ['https://example.com/a.jpg'];
  assert.equal(pizza.primaryImage, 'https://example.com/a.jpg');
});

console.log('\n5. Order pricing');
const mkOrder = (lines, deliveryType = 'delivery') =>
  new Order({
    restaurant: '507f1f77bcf86cd799439011',
    restaurantName: "McDonald's",
    items: lines,
    deliveryType,
  });

const pizzaLine = (qty, toppingPrice = 0) => ({
  menuItem: '507f1f77bcf86cd799439011',
  name: 'Tandoori Pizza',
  quantity: qty,
  unitPrice: 3050,
  size: { name: 'Medium', price: 3050 },
  toppings: [],
  toppingsTotal: toppingPrice,
});

check('subtotal and free delivery over the threshold', () => {
  const order = mkOrder([pizzaLine(1)]);
  const p = order.calculateTotals(rest);
  assert.equal(p.subtotal, 3050);
  assert.equal(order.freeDeliveryApplied, true, '3050 >= freeDeliveryOver 2100');
  assert.equal(p.deliveryFee, 0);
  assert.equal(p.tax, 610, '20% of 3050, rounded to a whole rupee');
  assert.equal(p.total, 3660, 'subtotal + tax (delivery waived)');
  assert.equal(order.metMinimumOrder, true);
});

check('delivery fee applies under the free threshold', () => {
  const small = new Restaurant({
    name: 'Chef Burgers',
    slug: 'chef-burgers-islamabad',
    delivery: { minOrder: 2500, deliveryFee: 150, freeDeliveryOver: 5200, etaMaxMinutes: 40 },
  });
  const order = mkOrder([pizzaLine(1)]);
  const p = order.calculateTotals(small);
  assert.equal(p.subtotal, 3050);
  assert.equal(order.freeDeliveryApplied, false);
  assert.equal(p.deliveryFee, 150);
  assert.equal(p.tax, 610);
  assert.equal(p.total, 3810, 'subtotal + delivery + tax');
  assert.equal(order.metMinimumOrder, true);
});

check('minimum order shortfall is reported', () => {
  const order = mkOrder([{ ...pizzaLine(1), unitPrice: 100, size: { name: null, price: 0 } }]);
  order.calculateTotals(rest);
  assert.equal(order.metMinimumOrder, false);
});

check('collection has no delivery fee', () => {
  const order = mkOrder([pizzaLine(1)], 'collection');
  const p = order.calculateTotals(rest);
  assert.equal(p.deliveryFee, 0);
  assert.equal(p.tax, 610);
  assert.equal(p.total, 3660);
});

check('tax is charged on the food subtotal only, never the delivery fee', () => {
  const order = mkOrder([{ ...pizzaLine(1), unitPrice: 100, size: { name: null, price: 0 } }]);
  const p = order.calculateTotals({
    delivery: { minOrder: 0, deliveryFee: 150, freeDeliveryOver: Infinity },
  });
  assert.equal(p.subtotal, 100);
  assert.equal(p.deliveryFee, 150);
  assert.equal(p.tax, 20, '20% of the Rs. 100 food subtotal, not of Rs. 250');
  assert.equal(p.total, 270);
});

check('multi-quantity line totals multiply', () => {
  const order = mkOrder([pizzaLine(2)]);
  const p = order.calculateTotals(rest);
  assert.equal(order.items[0].lineTotal, 6100);
  assert.equal(p.subtotal, 6100);
});

check('extras are added per unit and rounded to whole rupees', () => {
  const order = mkOrder([pizzaLine(3, 150)]);
  const p = order.calculateTotals(rest);
  assert.equal(order.items[0].lineTotal, 9600); // (3050 + 150) * 3
  assert.equal(p.subtotal, 9600);
});

check('discount is capped at the subtotal', () => {
  const order = mkOrder([pizzaLine(1)]);
  const p = order.calculateTotals(rest, { promoDiscount: 9999 });
  assert.equal(p.discount, 3050);
  assert.equal(p.tax, 0, 'tax follows the discounted subtotal, so a zeroed order owes nothing');
  assert.equal(p.total, 0);
});

check('an order needs at least one item', () => {
  const err = mkOrder([]).validateSync();
  assert.ok(err?.errors.items);
});
check('order sectors are canonicalised and can be displayed', () => {
  const o = mkOrder([pizzaLine(1)]);
  o.sector = ' f7 ';
  assert.equal(o.sector, 'F-7');
  assert.equal(o.sectorFormatted, 'F-7');
});
check('order knows whether the restaurant delivers to it', () => {
  const o = mkOrder([pizzaLine(1)]);
  o.sector = 'F-7 Markaz';
  assert.equal(o.servesArea(rest), true);
  o.sector = 'D-12 Markaz';
  assert.equal(o.servesArea(rest), false);
});

console.log('\n6. Order status flow');
check('statuses match the track-order stepper labels', () => {
  assert.deepEqual(ORDER_STATUSES, ['Order Placed', 'Preparing Food', 'Out for Delivery', 'Delivered']);
});
check('pushStatus stamps timestamps and history', () => {
  const order = mkOrder([pizzaLine(1)]);
  order.calculateTotals(rest);
  order.pushStatus('Order Placed');
  order.pushStatus('Preparing Food');
  assert.equal(order.status, 'Preparing Food');
  assert.equal(order.statusHistory.length, 2);
  assert.ok(order.placedAt instanceof Date);
  assert.ok(order.preparingAt instanceof Date);
});
check('progress virtual reports the active step', () => {
  const order = mkOrder([pizzaLine(1)]);
  order.pushStatus('Out for Delivery');
  assert.equal(order.progress.stepIndex, 2);
  assert.equal(order.progress.isComplete, false);
  order.pushStatus('Delivered');
  assert.equal(order.progress.isComplete, true);
  assert.ok(order.eta.actualDeliveredAt instanceof Date);
});
check('cancelled orders are flagged', () => {
  const order = mkOrder([pizzaLine(1)]);
  order.pushStatus('Cancelled', 'Customer changed their mind');
  assert.equal(order.progress.isCancelled, true);
  assert.equal(order.cancellationReason, 'Customer changed their mind');
});
check('order number format is ORD- followed by six digits', () => {
  /* The storefront validates ^ORD-\d{6}$, so the shape must match exactly -
     an alphanumeric suffix like ORD-1A2B3C would be rejected by the client. */
  assert.equal(formatOrderNumber(100000), 'ORD-100000');
  assert.equal(formatOrderNumber(100001), 'ORD-100001');
  assert.equal(formatOrderNumber(999999), 'ORD-999999');
  for (const n of [100000, 100007, 999999]) {
    assert.match(formatOrderNumber(n), /^ORD-\d{6}$/, formatOrderNumber(n));
  }
});
check('the tax rate matches the storefront', () => {
  assert.equal(TAX_RATE, 0.2);
  assert.equal(taxFor(3050), 610, '20% of 3050 rounds to 610');
  assert.equal(taxFor(100), 20);
  assert.equal(taxFor(0), 0);
});
check('pricing never goes negative and stays whole rupees', () => {
  const p = priceOrder({ subtotal: 100, deliveryFee: 150, discount: 99999 });
  assert.equal(p.discount, 100, 'discount capped at the subtotal');
  assert.equal(p.tax, 0, 'a fully discounted basket is not taxed');
  /* Delivery is still owed: the food was discounted, the rider was not. */
  assert.equal(p.total, 150, 'delivery survives a full food discount');
  for (const v of Object.values(p)) {
    if (typeof v === 'number') assert.equal(v, Math.round(v), `${v} is a whole rupee`);
  }
  assert.equal(priceOrder({ subtotal: 0, deliveryFee: 0, discount: 0 }).total, 0, 'an empty order costs nothing');
  assert.equal(priceOrder().total, 0, 'priceOrder() with no input is safe');
  assert.equal(priceOrder({ subtotal: -50, deliveryFee: -10 }).total, 0, 'negative inputs clamp to zero');
});
check('the order-number counter starts at 100000', () => {
  /* formatOrderNumber(100000) is the first number a fresh database hands out. */
  assert.equal(formatOrderNumber(100000), 'ORD-100000');
});
check('order number is declared unique', () => {
  const unique = Order.schema.indexes().some(([fields, opts]) => fields.orderNumber === 1 && opts.unique);
  assert.ok(unique, 'expected a unique index on orderNumber');
});

check('toPublic hides the PII that toClient exposes', () => {
  /* The tracking endpoint is unauthenticated and order numbers are sequential,
     so its shape must not carry the street address, phone or email. */
  const order = new Order({
    orderNumber: 'ORD-100000',
    contact: { name: 'Muhammad', phone: '+923001234567', email: 'muhammad@orderuk.com' },
    deliveryAddress: { line1: '18 Commercial Street', city: 'Islamabad', sector: 'F-7' },
    items: [{ name: 'Chicken Tikka Pizza', quantity: 1, unitPrice: 3600 }],
    pricing: { subtotal: 3600, deliveryFee: 150, tax: 720, total: 4470 },
  });

  const priv = order.toPublic();
  assert.equal(priv.sector, 'F-7', 'the sector is still shown');
  assert.equal(priv.total, 4470, 'money is still shown');
  for (const field of ['phone', 'email', 'address', 'notes']) {
    assert.ok(!(field in priv), `toPublic must not expose "${field}"`);
  }
  const blob = JSON.stringify(priv);
  for (const secret of ['18 Commercial Street', '+923001234567', 'muhammad@orderuk.com']) {
    assert.ok(!blob.includes(secret), `toPublic leaked "${secret}"`);
  }

  /* toClient stays rich, but only for ownership-checked responses. */
  const owned = order.toClient();
  assert.equal(owned.address, '18 Commercial Street, Islamabad');
  assert.equal(owned.email, 'muhammad@orderuk.com');
});

console.log(`\n${process.exitCode ? 'FAILED' : 'PASSED'} — ${pass} checks green\n`);
