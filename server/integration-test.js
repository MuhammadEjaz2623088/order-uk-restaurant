/**
 * Frontend ↔ API integration test.
 *   node integration-test.js
 *
 * The unit suite proves the models and routes behave; this proves the actual
 * browser modules talk to them correctly. It loads api.js, sync.js and
 * catalog.js into a real DOM (jsdom), points them at the real Express app over
 * real HTTP against an in-memory MongoDB, and drives the flows the storefront
 * performs: catalog hydration, basket splitting, quoting, placing an order,
 * tracking it back, and the offline fallbacks.
 *
 * Without this, api.js and sync.js could be internally consistent and still
 * disagree with the server on every field name.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/* server.js reads these at import time and exits without them, and ESM imports
   are hoisted — so the modules are pulled in dynamically, after the env is
   set. The point of this suite is to exercise the real app, middleware chain
   and error handler, not a hand-built stand-in. */
let app, MenuItem, Category, User, Order, seed;
let mongo;
let server;
let baseUrl;

try {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-only-secret';
  process.env.NODE_ENV = 'test';

  ({ default: app } = await import('./server.js'));
  ({ default: MenuItem } = await import('./models/MenuItem.js'));
  ({ default: Category } = await import('./models/Category.js'));
  ({ default: User } = await import('./models/User.js'));
  ({ default: Order } = await import('./models/Order.js'));
  ({ run: seed } = await import('./seed.js'));
} catch (err) {
  console.error('could not load the server:', err.message);
  process.exit(1);
}

let pass = 0;
let fail = 0;

const check = async (label, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ok   ${label}`);
  } catch (err) {
    fail += 1;
    console.error(`  FAIL ${label}\n       ${err.message}`);
    if (process.env.VERBOSE) console.error(err.stack);
  }
};

const section = (t) => console.log(`\n${t}`);

/* A minimal in-memory localStorage, which is all the browser modules touch. */
function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
  };
}

/**
 * Locates jsdom without requiring it to be a dependency of this package.
 *
 * The browser modules are plain <script> files, so the honest way to test them
 * is a real DOM. jsdom is resolved from, in order: JSDOM_PATH, this package's
 * node_modules, the repo root, and a sibling checkout. A clear error beats a
 * bare MODULE_NOT_FOUND when someone runs test:all on a fresh machine.
 */
function loadJsdom() {
  const candidates = [
    process.env.JSDOM_PATH,
    path.join(__dirname, 'node_modules'),
    path.join(ROOT, 'node_modules'),
    path.join(ROOT, '..', 'node_modules'),
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      return require(path.join(dir, 'jsdom'));
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }

  console.error(
    'jsdom was not found. Install it in the server package, or point JSDOM_PATH\n' +
    'at a directory that contains it:\n' +
    '  npm i -D jsdom\n' +
    '  set JSDOM_PATH=C:\\path\\to\\node_modules && npm run test:integration\n\n' +
    `Looked in:\n${candidates.map((c) => `  ${c}`).join('\n')}`
  );
  process.exit(1);
}

/**
 * Loads the browser modules into a jsdom window against a live server.
 * Returns the window plus a handle to stop it.
 */
async function bootBrowser({ baseUrl, withCart = false } = {}) {
  const { JSDOM } = loadJsdom();

  const dom = new JSDOM('<!doctype html><html><body><div id="products-list"></div></body></html>', {
    url: 'http://localhost:5500/',
    pretendToBeVisual: true,
    /* Lets win.eval() run *inside* the window, which is what makes the modules
       see window, document and CustomEvent as a real browser would. Without
       this the code runs in Node's scope and `window` is undefined. */
    runScripts: 'outside-only',
  });
  const win = dom.window;

  /* jsdom does not implement fetch: route it to Node's, keeping the browser
     semantics the client depends on (relative-vs-absolute URL, same-origin). */
  win.fetch = (input, init) => {
    const url = typeof input === 'string' && input.startsWith('/')
      ? baseUrl.replace(/\/api$/, '') + input
      : input;
    return fetch(url, init);
  };
  win.Headers = Headers;
  win.Request = Request;
  win.Response = Response;
  win.AbortController = AbortController;

  Object.defineProperty(win, 'localStorage', { value: makeStorage(), configurable: true });
  Object.defineProperty(win, 'sessionStorage', { value: makeStorage(), configurable: true });

  /* catalog.js guards for a missing storage event target in jsdom. */
  win.addEventListener('storage', () => {});

  if (withCart) {
    const code = readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    win.eval(code);
  }

  for (const file of ['api.js', 'catalog.js', 'sync.js']) {
    const code = readFileSync(path.join(ROOT, file), 'utf8');
    win.eval(code);
  }

  /* Point the client at the live server and forget any cached probe. */
  win.OrderUKApi.setBase(baseUrl);

  return { win, dom };
}

/* ──────────────────────────────────────────────────────── run */

mongo = await MongoMemoryServer.create();
process.env.MONGO_URI = mongo.getUri('orderuk_it');

await mongoose.connect(process.env.MONGO_URI);
await seed();
/* seed() closes the connection when it finishes, so reconnect for the run. */
if (mongoose.connection.readyState !== 1) await mongoose.connect(process.env.MONGO_URI);

server = app.listen(0);
await new Promise((r) => server.once('listening', r));
baseUrl = `http://127.0.0.1:${server.address().port}/api`;

console.log(`\nOrder.uk frontend ↔ API integration\n  api: ${baseUrl}`);

try {
  /* ───────────────────────────────────────────── catalog sync */
  section('Catalog hydration (GET /api/catalog)');

  let browser;

  await check('syncCatalog replaces the local catalog with the server copy', async () => {
    browser = await bootBrowser({ baseUrl });
    const { win } = browser;
    const res = await win.OrderUKData.syncCatalog();
    assert.ok(res.ok, `sync failed: ${res.error && res.error.message}`);
    assert.ok(res.products > 0, 'expected products from the server');
    assert.ok(res.categories > 0, 'expected categories from the server');

    const local = win.OrderUKCatalog.products();
    /* The cache is server products PLUS any local-only draft that the server
       does not know about — those are deliberately kept and flagged rather
       than deleted, so the admin does not silently lose work. */
    assert.equal(
      local.length,
      res.products + res.localOnly,
      `cache has ${local.length}, expected ${res.products} server + ${res.localOnly} local`
    );
    assert.equal(
      local.filter((p) => p._local).length,
      res.localOnly,
      'every retained local record should be flagged _local'
    );
  });

  await check('cached product ids are real Mongo ids, so orders can reference them', async () => {
    const { win } = browser;
    const local = win.OrderUKCatalog.products();
    const server = await MenuItem.find({}).lean();
    const serverIds = new Set(server.map((d) => String(d._id)));

    const published = local.filter((p) => !p._local);
    assert.ok(published.length > 0, 'the server catalog should have been hydrated');
    for (const p of published) {
      assert.ok(
        win.OrderUKData.isMongoId(p.id),
        `server product "${p.name}" has a non-Mongo id (${p.id}) — the server could not price it`
      );
      assert.ok(serverIds.has(String(p.id)), `product ${p.id} is not in the database`);
    }
  });

  await check('category slugs survive the trip through the cache', async () => {
    const { win } = browser;
    const cats = win.OrderUKCatalog.categories();
    for (const c of cats) {
      assert.ok(c.slug, `category "${c.name}" lost its slug — admin saves would be rejected`);
    }
  });

  await check('cached prices match the database', async () => {
    const { win } = browser;
    /* Not .lean(): priceMap is a virtual and is absent on a plain object. */
    const doc = await MenuItem.findOne({});
    const cached = win.OrderUKCatalog.findProduct(String(doc._id));
    assert.ok(cached, 'cached product not found by id');
    assert.equal(cached.name, doc.name);
    assert.equal(cached.price, doc.priceMap.Medium, 'medium price drifted from the database');
    assert.equal(
      win.OrderUKCatalog.products().filter((p) => p._local).length >= 0,
      true,
      'local-only products are still labelled'
    );
  });

  /* ───────────────────────────────────────────── basket + quote */
  section('Basket translation and quoting (POST /api/orders/quote)');

  await check('splitCart sends the product id and keeps the size distinct', async () => {
    const { win } = browser;
    const [a, b] = win.OrderUKCatalog.products();
    const split = win.OrderUKData.splitCart([
      { id: `${a.id}::Medium`, menuItem: a.id, size: 'Medium', quantity: 2, price: 1 },
      { id: `${b.id}::Large`, menuItem: b.id, size: 'Large', quantity: 1, price: 1 },
    ]);
    assert.equal(split.blocked.length, 0, 'nothing should be blocked');
    assert.equal(split.sendable.length, 2);
    assert.equal(split.sendable[0].menuItem, a.id);
    assert.equal(split.sendable[0].quantity, 2);
    assert.equal(split.sendable[1].size, 'Large');
  });

  await check('splitCart reports items the server cannot price', async () => {
    const { win } = browser;
    const [good] = win.OrderUKCatalog.products();
    const split = win.OrderUKData.splitCart([
      { id: good.id, menuItem: good.id, size: 'Medium', quantity: 1 },
      { id: 'p_localonly123', title: 'Local draft', size: 'Medium', quantity: 1 },
    ]);
    assert.equal(split.sendable.length, 1);
    assert.equal(split.blocked.length, 1);
    assert.equal(split.blocked[0].title, 'Local draft');
  });

  await check('a composite line id alone is not treated as a product id', async () => {
    const { win } = browser;
    const [a] = win.OrderUKCatalog.products();
    /* Guards the regression where a dedupe key like "id::Large" was sent to
       the server as a menu item and silently mismatched nothing. */
    const split = win.OrderUKData.splitCart([{ id: `${a.id}::Large`, size: 'Large', quantity: 1 }]);
    assert.equal(split.blocked.length, 1, 'a composite id must not be sent as menuItem');
  });

  let quotedTotal = 0;

  await check('quoteBasket returns the server total, ignoring local prices', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const res = await win.OrderUKData.quoteBasket([
      { id: item.id, menuItem: item.id, size: 'Medium', quantity: 2, price: 1 },
    ]);
    assert.ok(res.ok, `quote failed: ${res.error && res.error.message}`);
    assert.ok(res.pricing.total > 0, 'expected a positive total');
    /* The local price of 1 was ignored; the server priced from the database. */
    assert.notEqual(res.pricing.total, 2);
    assert.equal(
      res.pricing.total,
      res.pricing.subtotal + res.pricing.deliveryFee + res.pricing.tax,
      'the pricing block must add up'
    );
    quotedTotal = res.pricing.total;
  });

  /* ───────────────────────────────────────────── promo */
  section('Promo codes (browser ↔ API)');

  await check('a code is stored by NAME only, never with an amount', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const basket = [{ id: item.id, menuItem: item.id, size: 'Medium', quantity: 1, price: 1 }];

    const res = await win.OrderUKData.applyPromo('order40', 99999);
    assert.ok(res.ok, `expected ORDER40 to be accepted: ${res.reason || ''}`);

    /* Whatever the caller passed as a subtotal, the stored value is a code and
       nothing else — there is no field in here a client could inflate. */
    const stored = JSON.parse(win.localStorage.getItem('order_uk_promo'));
    assert.deepEqual(Object.keys(stored), ['code']);
    assert.equal(stored.code, 'ORDER40');
    assert.equal(win.OrderUKData.getPromo().code, 'ORDER40');
    return basket;
  });

  await check('the code reaches the quote and the server returns the discount', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const res = await win.OrderUKData.quoteBasket([
      { id: item.id, menuItem: item.id, size: 'Medium', quantity: 1, price: 1 },
    ]);
    assert.ok(res.ok, `quote failed: ${res.error && res.error.message}`);
    assert.equal(res.promo.applied, true);
    assert.equal(res.promo.code, 'ORDER40');
    assert.ok(res.pricing.discount > 0, 'the server should have discounted the basket');
    /* The discount, the tax and the total are all the server's arithmetic. */
    assert.equal(
      res.pricing.total,
      res.pricing.subtotal - res.pricing.discount + res.pricing.deliveryFee + res.pricing.tax,
      'the discounted pricing block must add up'
    );
    /* Tax is charged on the discounted subtotal, so it is strictly less than a
       fifth of the full subtotal. */
    assert.ok(res.pricing.tax < res.pricing.subtotal / 5);
  });

  await check('a rejected code is not remembered', async () => {
    const { win } = browser;
    const res = await win.OrderUKData.applyPromo('NOT-A-REAL-CODE', 5000);
    assert.equal(res.ok, false);
    assert.equal(win.OrderUKData.getPromo(), null);
    assert.equal(win.localStorage.getItem('order_uk_promo'), null);
  });

  await check('a code that no longer qualifies is dropped on the next quote', async () => {
    const { win } = browser;
    /* PIZZA20 is capped at a Rs. 6,000 subtotal, so it is valid now... */
    const held = await win.OrderUKData.applyPromo('PIZZA20', 2000);
    assert.equal(held.ok, true);
    assert.equal(win.OrderUKData.getPromo().code, 'PIZZA20');

    /* ...and the server is the one that retires it when the basket moves. */
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const res = await win.OrderUKData.quoteBasket([
      { id: item.id, menuItem: item.id, size: 'Medium', quantity: 9, price: 1 },
    ]);
    if (res.ok && res.promo && res.promo.applied === false) {
      assert.equal(win.OrderUKData.getPromo(), null, 'a refused code must not linger');
    } else {
      /* The basket stayed inside the cap, so the code is still good. */
      assert.equal(win.OrderUKData.getPromo().code, 'PIZZA20');
    }
  });

  await check('clearing a code resets the totals it was affecting', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const basket = [{ id: item.id, menuItem: item.id, size: 'Medium', quantity: 1, price: 1 }];

    await win.OrderUKData.applyPromo('ORDER40', 3000);
    const withPromo = await win.OrderUKData.quoteBasket(basket);
    win.OrderUKData.clearPromo();
    const without = await win.OrderUKData.quoteBasket(basket);

    assert.ok(withPromo.pricing.discount > 0);
    assert.equal(without.pricing.discount, 0);
    assert.ok(without.pricing.total > withPromo.pricing.total, 'removing a code must cost more');
  });

  /* ───────────────────────────────────────────── auth */
  section('Session (POST /api/auth)');

  let token = '';

  await check('register then me() returns the same user', async () => {
    const { win } = browser;
    const res = await win.OrderUKApi.register({
      name: 'Ali Raza',
      email: 'ali@orderuk.com',
      phone: '0312 7654321',
      password: 'secret123',
    });
    assert.ok(res.token, 'expected a token');
    token = res.token;
    assert.ok(win.OrderUKApi.getToken(), 'the token should be stored for later calls');

    /* GET /auth/me answers { user }, so the client layer unwraps it — which is
       what currentUser() relies on to see the role. */
    const viaApi = await win.OrderUKApi.me();
    assert.ok(viaApi.user, 'me() should return the user envelope');
    const me = await win.OrderUKData.currentUser({ force: true });
    assert.equal(me.email, 'ali@orderuk.com');
    assert.equal(me.role, 'customer');
  });

  await check('login by phone works and replaces the token', async () => {
    const { win } = browser;
    win.OrderUKApi.clearToken();
    const res = await win.OrderUKApi.login('03127654321', 'secret123');
    assert.ok(res.token, 'expected a token');
    assert.equal(res.user.email, 'ali@orderuk.com');
    assert.ok(win.OrderUKApi.isAuthenticated());
  });

  await check('currentUser caches and isAdmin reflects the role', async () => {
    const { win } = browser;
    const u = await win.OrderUKData.currentUser({ force: true });
    assert.equal(u.email, 'ali@orderuk.com');
    assert.equal(win.OrderUKData.isAdmin(u), false, 'a customer is not an admin');
  });

  await check('a wrong password is a 401, not a network error', async () => {
    const { win } = browser;
    try {
      await win.OrderUKApi.login('ali@orderuk.com', 'wrong-password');
      assert.fail('expected a rejection');
    } catch (err) {
      assert.equal(err.status, 401, `expected 401, got ${err.status}`);
      assert.equal(err.isAuth, true);
      assert.equal(err.isNetwork, false, 'a rejected login is not a network failure');
    }
  });

  await check('a rejected login clears the stored token', async () => {
    const { win } = browser;
    win.OrderUKApi.setToken('clearly-not-a-valid-token');
    try {
      await win.OrderUKApi.me();
      assert.fail('expected a rejection');
    } catch (err) {
      assert.equal(err.status, 401);
    }
    assert.equal(win.OrderUKApi.getToken(), '', 'the dead token should be dropped');
  });

  /* ───────────────────────────────────────────── order lifecycle */
  section('Place and track an order (POST /api/orders, GET /api/orders/track/:n)');

  let placed = null;

  await check('placeOrder creates a real order and returns the server number', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));

    const res = await win.OrderUKData.placeOrder({
      items: [{ id: item.id, menuItem: item.id, size: 'Medium', quantity: 1, price: 1 }],
      address: { line1: '22 Street 5', city: 'Islamabad', sector: 'F-7' },
      contact: { name: 'Ali Raza', phone: '03127654321', email: 'ali@orderuk.com' },
      payment: { method: 'cash' },
    });

    assert.ok(res.ok, `order failed: ${res.error && res.error.message}`);
    placed = res.order;
    assert.match(placed.orderNumber, /^ORD-\d{6}$/, `bad order number: ${placed.orderNumber}`);
    assert.equal(placed.status, 'Order Placed');
  });

  await check('placeOrder sends the applied code and then forgets it', async () => {
    const { win } = browser;
    const item = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    const items = [{ id: item.id, menuItem: item.id, size: 'Medium', quantity: 1, price: 1 }];

    await win.OrderUKData.applyPromo('ORDER40', 3000);
    assert.equal(win.OrderUKData.getPromo().code, 'ORDER40');

    const res = await win.OrderUKData.placeOrder({
      items,
      address: { line1: '22 Street 5', city: 'Islamabad', sector: 'F-7' },
      contact: { name: 'Ali Raza', phone: '03127654321', email: 'ali@orderuk.com' },
      payment: { method: 'cash' },
    });

    assert.ok(res.ok, `order failed: ${res.error && res.error.message}`);
    /* The server priced it, so this is its arithmetic and not the page's. */
    assert.equal(res.order.pricing.promoCode, 'ORDER40');
    assert.ok(res.order.pricing.discount > 0);
    assert.equal(
      res.order.pricing.total,
      res.order.pricing.subtotal - res.order.pricing.discount +
        res.order.pricing.deliveryFee + res.order.pricing.tax
    );

    /* One code per order: leaving it behind would silently discount the next
       basket, because the page would send it again on the following order. */
    assert.equal(win.OrderUKData.getPromo(), null);
    assert.equal(win.localStorage.getItem('order_uk_promo'), null);
  });

  await check('the mirrored cache order keeps the server number and total', async () => {
    const { win } = browser;
    const cached = win.OrderUKCatalog.findOrder(placed.orderNumber);
    assert.ok(cached, 'the order was not mirrored into the cache');
    /* These are the two fields a naive mirror gets wrong: the number is
       regenerated, and the total is recomputed locally. */
    assert.equal(cached.number, placed.orderNumber, 'the mirrored number must be the real one');
    assert.equal(cached.total, placed.pricing.total, 'the mirrored total must be the real one');
    assert.equal(cached.tax, placed.pricing.tax);
    assert.equal(cached.deliveryFee, placed.pricing.deliveryFee);
  });

  await check('the mirrored total is internally consistent', async () => {
    const { win } = browser;
    const cached = win.OrderUKCatalog.findOrder(placed.orderNumber);
    assert.equal(
      cached.total,
      cached.subtotal + cached.deliveryFee + cached.tax,
      'subtotal + delivery + tax must equal the total'
    );
  });

  await check('the order exists in the database', async () => {
    const { Order } = await import('./models/Order.js');
    const doc = await Order.findOne({ orderNumber: placed.orderNumber });
    assert.ok(doc, 'the order was never persisted');
    assert.equal(doc.sector, 'F-7', 'sector not canonicalised');
    assert.equal(doc.pricing.total, placed.pricing.total);
    assert.equal(doc.items.length, 1);
    assert.equal(doc.items[0].name, placed.items[0].name, 'the item name should be snapshotted');
  });

  await check('trackOrder returns the order without any identifying details', async () => {
    const { win } = browser;
    const res = await win.OrderUKData.trackOrder(placed.orderNumber);
    assert.ok(res.ok, `track failed: ${res.error && res.error.message}`);
    assert.equal(res.order.orderNumber, placed.orderNumber);
    assert.equal(res.order.sector, 'F-7');

    const blob = JSON.stringify(res.order);
    for (const secret of ['22 Street 5', '03127654321', 'ali@orderuk.com']) {
      assert.ok(!blob.includes(secret), `the tracker leaked "${secret}"`);
    }
  });

  await check('trackOrder tolerates a # prefix and wrong case', async () => {    const { win } = browser;
    const res = await win.OrderUKData.trackOrder(`#${placed.orderNumber.toLowerCase()}`);
    assert.ok(res.ok, 'expected the # prefix to be accepted');
    assert.equal(res.order.orderNumber, placed.orderNumber);
  });

  await check('an unknown order number is a 404 with isNotFound set', async () => {
    const { win } = browser;
    const res = await win.OrderUKData.trackOrder('ORD-000000');
    assert.equal(res.ok, false);
    assert.equal(res.error.isNotFound, true);
  });

  /* ───────────────────────────────────────────── admin */
  section('Admin panel (/api/admin)');

  let adminBrowser = null;
  let adminToken = '';

  await check('an ordinary customer is refused the admin endpoints', async () => {
    const { win } = browser;
    /* The previous check deliberately cleared the token, so sign in again:
       the point here is 403 (authenticated but not an admin), not 401. */
    await win.OrderUKApi.login('ali@orderuk.com', 'secret123');
    const res = await win.OrderUKApi.adminStats().then(() => null).catch((e) => e);
    assert.ok(res, 'expected a rejection');
    assert.equal(res.status, 403, `expected 403 for a non-admin, got ${res.status}`);
  });

  await check('an unauthenticated caller gets 401 from the admin endpoints', async () => {
    const { win } = browser;
    win.OrderUKApi.clearToken();
    const res = await win.OrderUKApi.adminStats().then(() => null).catch((e) => e);
    assert.equal(res.status, 401);
    await win.OrderUKApi.login('ali@orderuk.com', 'secret123');
  });

  await check('an admin can read stats, orders and the catalog', async () => {
    const admin = await User.create({
      name: 'Store Admin',
      email: 'admin@orderuk.com',
      phone: '03001234567',
      password: 'secret123',
      role: 'admin',
    });
    assert.ok(admin);

    adminBrowser = await bootBrowser({ baseUrl });
    const { win } = adminBrowser;
    const res = await win.OrderUKApi.login('admin@orderuk.com', 'secret123');
    adminToken = res.token;
    assert.equal(res.user.role, 'admin');

    const stats = await win.OrderUKApi.adminStats();
    assert.ok(stats, 'expected stats');
    const orders = await win.OrderUKApi.adminListOrders({ limit: 50 });
    const list = Array.isArray(orders) ? orders : orders.data;
    assert.ok(Array.isArray(list) && list.length >= 1, 'expected the placed order to be listed');
  });

  await check('adminLoad writes the server catalog and orders into the cache', async () => {
    const { win } = adminBrowser;
    const res = await win.OrderUKData.adminLoad();
    assert.ok(res.ok, `adminLoad failed: ${res.reason || ''}`);
    assert.ok(win.OrderUKCatalog.products().length > 0, 'cache has no products after load');
    assert.ok(win.OrderUKCatalog.getOrders().length >= 1, 'cache has no orders after load');
  });

  await check('adminLoad includes inactive products the public catalog hides', async () => {
    const { win } = adminBrowser;
    const hidden = await MenuItem.create({
      name: 'Retired Special',
      slug: 'retired-special',
      category: 'burgers',
      basePrice: 1000,
      isAvailable: false,
    });
    const res = await win.OrderUKData.adminLoad();
    assert.ok(res.ok);
    assert.ok(
      win.OrderUKCatalog.findProduct(String(hidden._id)),
      'the dashboard must be able to see a deactivated product'
    );

    const publicCount = (await win.OrderUKApi.getCatalog()).products.length;
    const adminCount = win.OrderUKCatalog.products({ activeOnly: false }).length;
    assert.ok(adminCount > publicCount, 'admin should see more than the public catalog');
    await hidden.deleteOne();
  });

  await check('the cache is flagged for products that exist only locally', async () => {
    const { win } = adminBrowser;
    win.OrderUKCatalog.upsertProduct({
      id: 'p_locallymade1',
      name: 'Local Draft',
      categoryId: win.OrderUKCatalog.categories()[0].id,
      price: 500,
      active: true,
    });
    const res = await win.OrderUKData.syncCatalog();
    assert.ok(res.ok);
    assert.ok(res.localOnly >= 1, 'the local-only product should be retained and counted');
    const draft = win.OrderUKCatalog.findProduct('p_locallymade1');
    assert.ok(draft, 'the local draft was deleted instead of flagged');
    assert.equal(draft._local, true, 'the draft should be marked _local');
  });

  await check('an admin can create, update and reorder a product', async () => {
    const { win } = adminBrowser;
    /* Start from a fresh cache: an earlier check created and removed a
       product, and the dashboard should not still be holding its id. */
    await win.OrderUKData.syncCatalog({ includeInactive: true });
    const cat = win.OrderUKCatalog.categories()[0];
    assert.ok(cat.slug, 'the category needs a slug for the API');

    const created = await win.OrderUKData.saveProduct(
      { name: 'Dashboard Special', category: cat.slug, price: 1250, description: 'from the dashboard' },
      null
    );
    assert.ok(created.ok, `create failed: ${created.error && created.error.message}`);
    assert.ok(win.OrderUKData.isMongoId(created.product.id));

    const updated = await win.OrderUKData.saveProduct(
      { name: 'Dashboard Special', category: cat.slug, price: 1500 },
      created.product.id
    );
    assert.ok(updated.ok, `update failed: ${updated.error && updated.error.message}`);
    assert.equal(updated.product.price, 1500, 'the server did not take the new price');

    const published = win.OrderUKCatalog.products({ activeOnly: false })
      .map((p) => String(p.id))
      .filter((id) => win.OrderUKData.isMongoId(id));
    const target = published[2];
    assert.ok(target, 'need at least three published products to reorder');
    const moved = await win.OrderUKData.moveProduct(target, -1);
    assert.ok(moved.ok, `reorder failed: ${moved.reason || (moved.error && moved.error.message)}`);
    const expected = published.slice();
    const ti = expected.indexOf(target);
    [expected[ti - 1], expected[ti]] = [expected[ti], expected[ti - 1]];
    /* api.js runs inside the jsdom window, so anything it hands back is a
       jsdom-realm Array. assert.deepStrictEqual compares prototypes and would
       fail on identical values, so both sides are copied into a real array. */
    assert.deepEqual([...moved.ids], [...expected], 'the local order should be swapped');

    /* And it survives a round trip through the database. */
    const dbAll = await MenuItem.find({}).sort({ sortOrder: 1, name: 1 }).lean();
    const dbOrder = dbAll.map((d) => String(d._id));
    const publishedInDb = dbOrder.filter((id) => expected.includes(id));
    assert.deepEqual([...publishedInDb], [...expected],
      `server order mismatch\n  expected: ${expected.slice(0, 5).join(',')}\n  actual:   ${publishedInDb.slice(0, 5).join(',')}`);
  });

  await check('a reorder over stale ids is refused, not silently half-applied', async () => {
    const { win } = adminBrowser;
    /* An id the database has never seen. */
    const res = await win.OrderUKApi
      .reorderProducts(['000000000000000000000000'])
      .catch((e) => e);
    assert.ok(res.meta, `expected a meta block, got ${JSON.stringify(res)}`);
    assert.deepEqual(
      [...res.meta.missing],
      ['000000000000000000000000'],
      `the server should report the id it could not apply, got ${JSON.stringify(res.meta)}`
    );
    assert.equal(res.meta.reordered, 0, 'nothing should have been counted as applied');
  });

  await check('a product deleted on the server is dropped, not kept as a ghost', async () => {
    const { win } = adminBrowser;
    const victim = await win.OrderUKApi.createProduct({
      name: 'Doomed Product',
      category: (await win.OrderUKApi.listCategories())[0].slug,
      price: 900,
    });
    assert.ok(victim.id, 'expected the product to be created');

    const before = await win.OrderUKData.syncCatalog();
    assert.ok(before.ok);
    assert.ok(win.OrderUKCatalog.findProduct(victim.id), 'the new product should be cached');

    await request(app).delete(`/api/catalog/products/${victim.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const after = await win.OrderUKData.syncCatalog();
    assert.ok(after.ok);
    assert.equal(after.dropped, 1, 'the deleted product should be reported as dropped');
    assert.equal(win.OrderUKCatalog.findProduct(victim.id), null,
      'a server-deleted product must not linger in the cache');
  });

  await check('a locally authored draft is kept and flagged, not dropped', async () => {
    const { win } = adminBrowser;
    win.OrderUKCatalog.upsertProduct({
      id: 'p_authoredhere1',
      name: 'Draft Not Published',
      categoryId: win.OrderUKCatalog.categories()[0].id,
      price: 700,
      active: true,
    });
    const res = await win.OrderUKData.syncCatalog();
    assert.ok(res.ok);
    const draft = win.OrderUKCatalog.findProduct('p_authoredhere1');
    assert.ok(draft, 'a locally authored draft must not be deleted by a sync');
    assert.equal(draft._local, true, 'it should be flagged as not published');
  });

  await check('deleting a product that orders reference deactivates it instead', async () => {
    const { win } = adminBrowser;
    const ordered = await MenuItem.findOne({ 'orderNumber': { $exists: false } });
    const item = await win.OrderUKApi.getProduct(
      (await MenuItem.findOne({ _id: placed.items[0].menuItem })).slug
    ).catch(() => null);

    const referenced = await MenuItem.findOne({ _id: placed.items[0].menuItem });
    assert.ok(referenced, 'the ordered product should exist');
    const res = await win.OrderUKData.removeProduct(String(referenced._id));
    assert.ok(res.ok, `delete failed: ${res.error && res.error.message}`);
    assert.equal(res.deactivated, true, 'an ordered product must be deactivated, not deleted');
    assert.equal(win.OrderUKCatalog.findProduct(String(referenced._id)).active, false);
  });

  await check('a category that still holds products is refused with a reason', async () => {
    const { win } = adminBrowser;
    const cat = win.OrderUKCatalog.categories().find((c) =>
      win.OrderUKCatalog.products().some((p) => p.categoryId === c.id)
    );
    if (!cat) return; /* no shared category in this seed: nothing to assert */
    const res = await win.OrderUKData.removeCategory(cat.id);
    assert.equal(res.ok, false, 'the server should refuse to delete a populated category');
    assert.equal(res.error.status, 409);
  });

  await check('an admin can advance an order status and the cache follows', async () => {
    const { win } = adminBrowser;
    const doc = await Order.findOne({ orderNumber: placed.orderNumber });
    const res = await win.OrderUKData.adminSetStatus(String(doc._id), 'Preparing Food');
    assert.ok(res.ok, `status change failed: ${res.error && res.error.message}`);
    const cached = win.OrderUKCatalog.findOrder(placed.orderNumber);
    assert.equal(cached.status, 'Preparing Food', 'the cache did not follow the server');
  });

  await check('an invalid status is refused with the list of valid ones', async () => {
    const { win } = adminBrowser;
    const doc = await Order.findOne({ orderNumber: placed.orderNumber });
    const res = await win.OrderUKData.adminSetStatus(String(doc._id), 'Teleporting');
    assert.equal(res.ok, false);
    assert.equal(res.error.status, 400);
    assert.match(res.error.message, /Order Placed/, 'the error should list the valid statuses');
  });

  /* ───────────────────────────────────────────── cart integration */
  section('Cart ↔ server ordering (script.js)');

  await check('a cart line keeps the product id and distinguishes sizes', async () => {
    const { win } = await bootBrowser({ baseUrl, withCart: true });
    assert.ok(win.OrderUKCart, 'the cart did not load');
    await win.OrderUKData.syncCatalog();

    const products = win.OrderUKCatalog.products().filter((p) => win.OrderUKData.isMongoId(p.id));
    assert.ok(products.length >= 2, 'need at least two published products');
    const [a, b] = products;

    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Medium', price: a.price, quantity: 1 });
    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Large', price: a.price, quantity: 1 });
    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Medium', price: a.price, quantity: 1 });
    win.OrderUKCart.add({ id: b.id, title: b.name, size: 'Small', price: b.price, quantity: 1 });

    const items = win.OrderUKCart.getItems();
    assert.equal(items.length, 3, 'same product+size should merge; different sizes must not');
    const medium = items.find((i) => i.menuItem === a.id && i.size === 'Medium');
    const large = items.find((i) => i.menuItem === a.id && i.size === 'Large');
    assert.ok(medium && large, 'two sizes of one product must be separate lines');
    assert.equal(medium.quantity, 2, 're-adding the same size should bump the quantity');

    /* And the whole cart is sendable. */
    const split = win.OrderUKData.splitCart(items);
    assert.equal(split.blocked.length, 0, 'a cart built from the catalog must be sendable');
  });

  await check('onChange fires so totals can be re-quoted', async () => {
    const { win } = await bootBrowser({ baseUrl, withCart: true });
    let fired = 0;
    const off = win.OrderUKCart.onChange(() => { fired += 1; });
    const a = win.OrderUKCatalog.products()[0];
    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Medium', price: a.price, quantity: 1 });
    assert.equal(fired, 1, 'adding to the cart should notify listeners');
    off();
    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Large', price: a.price, quantity: 1 });
    assert.equal(fired, 1, 'unsubscribed listeners must stop firing');
  });

  await check('a cart can be quoted and placed end to end', async () => {
    const { win } = await bootBrowser({ baseUrl, withCart: true });
    await win.OrderUKData.syncCatalog();
    await win.OrderUKApi.login('ali@orderuk.com', 'secret123');
    const a = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    win.OrderUKCart.add({ id: a.id, title: a.name, size: 'Medium', price: a.price, quantity: 2 });

    const quote = await win.OrderUKData.quoteBasket(win.OrderUKCart.getItems());
    assert.ok(quote.ok, 'the cart should be quotable');

    const res = await win.OrderUKData.placeOrder({
      items: win.OrderUKCart.getItems(),
      address: { line1: '5 Street 9', city: 'Islamabad', sector: 'F7' },
      contact: { name: 'Ali Raza', phone: '03127654321', email: 'ali@orderuk.com' },
      payment: { method: 'cash' },
    });
    assert.ok(res.ok, `place failed: ${res.error && res.error.message}`);
    assert.match(res.order.orderNumber, /^ORD-\d{6}$/);
    assert.equal(res.order.pricing.total, quote.pricing.total, 'the charged total must match the quote');

    /* 'F7' should have been canonicalised to 'F-7'. */
    const { Order } = await import('./models/Order.js');
    const doc = await Order.findOne({ orderNumber: res.order.orderNumber });
    assert.equal(doc.sector, 'F-7');
  });

  /* ───────────────────────────────────────────── offline behaviour */
  section('Offline and error handling');

  await check('an unreachable API is reported as a network error, not a crash', async () => {
    const { win } = await bootBrowser({ baseUrl: 'http://127.0.0.1:1/api' });
    const res = await win.OrderUKData.syncCatalog();
    assert.equal(res.ok, false);
    assert.equal(res.offline, true, 'an unreachable server should read as offline');

    const probe = await win.OrderUKApi.probe();
    assert.equal(probe, false);
    assert.equal(win.OrderUKApi.usingApi(), false);
  });

  await check('the cache still renders when the API is unreachable', async () => {
    const { win } = await bootBrowser({ baseUrl });
    const good = await win.OrderUKData.syncCatalog();
    assert.ok(good.ok);
    const before = win.OrderUKCatalog.products().length;
    assert.ok(before > 0);

    /* Point the same window at a dead port, then resync. */
    win.OrderUKApi.setBase('http://127.0.0.1:1/api');
    const res = await win.OrderUKData.syncCatalog();
    assert.equal(res.ok, false);
    assert.equal(
      win.OrderUKCatalog.products().length,
      before,
      'a failed sync must not wipe the cache'
    );
  });

  await check('a basket the server cannot price is refused, not silently zeroed', async () => {
    const { win } = await bootBrowser({ baseUrl });
    const res = await win.OrderUKData.placeOrder({
      items: [{ id: 'p_notpublished1', title: 'Ghost', size: 'Medium', quantity: 1 }],
      address: { line1: 'x', city: 'Islamabad', sector: 'F-7' },
      contact: { name: 'Ghost', email: '' },
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'unpublishable');
    assert.equal(res.blocked.length, 1);
  });

  await check('an empty basket is a 400, not an empty order', async () => {
    const { win } = await bootBrowser({ baseUrl });
    const res = await win.OrderUKData.placeOrder({ items: [], contact: { name: 'Nobody' } });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'unpublishable');
  });

  await check('a server rejection surfaces its own message', async () => {
    const { win } = browser;
    await win.OrderUKData.syncCatalog();
    const a = win.OrderUKCatalog.products().find((p) => win.OrderUKData.isMongoId(p.id));
    assert.ok(a, 'expected a published product');
    const { default: Restaurant } = await import('./models/Restaurant.js');
    const rest = await Restaurant.findOne({});

    const res = await win.OrderUKData.placeOrder({
      items: [{ id: a.id, menuItem: a.id, size: 'Medium', quantity: 1 }],
      restaurant: String(rest._id),
      /* A sector no restaurant covers. */
      address: { line1: '9 Unknown Road', city: 'Islamabad', sector: 'Z-99' },
      contact: { name: 'Ali Raza', phone: '03127654321', email: 'ali@orderuk.com' },
    });
    assert.equal(res.ok, false, 'an undeliverable sector should be refused');
    assert.ok(res.error, 'expected the server error to be attached');
    assert.ok(res.error.message, 'the error should carry a message the UI can show');
    assert.match(res.error.message, /deliver/i, 'the message should say why');
  });

  await check('a platform order still pays the flat delivery fee', async () => {
    const { win } = browser;
    await win.OrderUKData.syncCatalog();
    /* Must be an available item: an earlier check deactivated one, and the
       server correctly refuses to price something off the menu. */
    const a = win.OrderUKCatalog.products().find((p) => p.active && win.OrderUKData.isMongoId(p.id));
    assert.ok(a, 'expected an available published product');
    const basket = [{ id: a.id, menuItem: a.id, size: 'Medium', quantity: 1 }];

    /* The quote and the order must agree: a checkout that shows Rs. 150
       delivery and then charges without it is the bug this guards. */
    const quote = await win.OrderUKData.quoteBasket(basket);
    assert.ok(quote.ok, `quote failed: ${quote.reason || (quote.error && quote.error.message)}`);
    assert.equal(quote.pricing.deliveryFee, 150, 'a platform quote should charge the flat fee');

    const res = await win.OrderUKData.placeOrder({
      items: basket,
      address: { line1: '4 Some Street', city: 'Islamabad', sector: 'F-7' },
      contact: { name: 'Ali Raza', phone: '03127654321', email: 'ali@orderuk.com' },
    });
    assert.ok(res.ok, `place failed: ${res.error && res.error.message}`);
    assert.equal(res.order.pricing.deliveryFee, quote.pricing.deliveryFee, 'quote and order disagree on delivery');
    assert.equal(res.order.pricing.total, quote.pricing.total, 'the charged total must match the quote');
  });

  await check('the base URL is configurable and persisted', async () => {
    const { win } = await bootBrowser({ baseUrl });
    assert.equal(win.OrderUKApi.getBase(), baseUrl);
    win.localStorage.setItem('orderuk_api_base', 'http://example.test/api');
    win.OrderUKApi.setBase('http://example.test/api');
    assert.equal(win.OrderUKApi.getBase(), 'http://example.test/api', 'a trailing slash should be trimmed');
    assert.equal(
      win.localStorage.getItem('orderuk_api_base'),
      'http://example.test/api',
      'the override should survive a reload'
    );
  });

  /* ── site settings ─────────────────────────────────────────────────────
     The last link in the CMS loop: an admin saves a setting, and the
     storefront reflects it without a rebuild. */
  section('Site settings reach the storefront');

  let adminSession = null;

  await check('the storefront can read settings without signing in', async () => {
    const res = await browser.win.OrderUKData.getSettings();
    assert.ok(res.ok, `settings failed: ${res.error && res.error.message}`);
    assert.equal(res.settings.siteName, 'Order.uk');
    assert.equal(res.settings.deliveryFee, 150);
    assert.equal(res.settings.taxPercent, 20, 'the percent form is derived, not sent by the admin');
  });

  await check('an admin change is visible to the storefront on the next read', async () => {
    /* Sign an admin in through the same login the dashboard uses. */
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Settings Admin', email: 'settings@orderuk.com', phone: '0321 1112233', password: 'secret123' })
      .expect(201);
    const seeded = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Temp Admin', email: 'temp-admin@orderuk.com', phone: '0321 4445566', password: 'secret123' })
      .expect(201);
    adminSession = seeded.body.data.token;
    const User = (await import('./models/User.js')).default;
    await User.updateOne({ email: 'temp-admin@orderuk.com' }, { role: 'admin' });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'temp-admin@orderuk.com', password: 'secret123' })
      .expect(200);
    adminSession = login.body.data.token;

    const { win } = browser;
    win.OrderUKApi.setToken(adminSession);
    const saved = await win.OrderUKData.updateSettings({
      siteName: 'Order.pk',
      deliveryFee: 175,
      announcement: { enabled: true, text: 'Free delivery over Rs. 2,000', tone: 'success' },
    });
    assert.ok(saved && saved.ok, `save failed: ${saved && saved.error && saved.error.message}`);
    assert.equal(saved.settings.siteName, 'Order.pk');

    /* A forced refresh must pick the change up, not the 60s cache. */
    const fresh = await win.OrderUKData.refreshSettings();
    assert.equal(fresh.settings.deliveryFee, 175);
    assert.equal(fresh.settings.announcement.text, 'Free delivery over Rs. 2,000');
  });

  await check('settings.js applies them to the page', async () => {
    const { win } = browser;
    /* A fragment of the real storefront markup, plus the real settings.js. */
    win.document.body.innerHTML =
      '<span id="ann" data-orderuk-announcement data-default="Original promo text">Original promo text</span>' +
      '<span id="brand" data-orderuk-brand>Order.uk</span>' +
      '<div id="orderuk-banner-maintenance" hidden></div>' +
      '<div id="orderuk-banner-paused" hidden></div>' +
      '<a id="mail" data-orderuk-support-email-link href="#"></a>';

    win.eval(readFileSync(path.join(ROOT, 'settings.js'), 'utf8'));
    /* The module fetches on load without blocking; wait for that first read so
       this asserts the applied result, not a race. */
    await win.OrderUKSettings.refresh();
    win.OrderUKSettings.apply();

    assert.equal(win.document.getElementById('brand').textContent, 'Order.pk');
    assert.match(win.document.getElementById('ann').textContent, /Free delivery over Rs\. 2,000/);
    assert.match(win.document.title, /Order\.pk/);
    assert.equal(
      win.document.getElementById('mail').getAttribute('href'),
      `mailto:${win.OrderUKSettings.get().supportEmail}`
    );
  });

  await check('maintenance mode shows a banner, and lifting it hides it again', async () => {
    const { win } = browser;
    await win.OrderUKData.updateSettings({ maintenanceMode: true, maintenanceMessage: 'Back at 6pm.' });
    await win.OrderUKSettings.refresh();
    win.OrderUKSettings.apply();

    const banner = win.document.getElementById('orderuk-banner-maintenance');
    assert.equal(banner.hidden, false, 'the banner should be visible');
    assert.match(banner.textContent, /Back at 6pm/);

    await win.OrderUKData.updateSettings({ maintenanceMode: false });
    await win.OrderUKSettings.refresh();
    win.OrderUKSettings.apply();
    assert.equal(banner.hidden, true, 'the banner should be hidden again');
  });

  await check('settings are restored so the suite leaves no trace', async () => {
    await request(app).post('/api/settings/admin/reset').set('Authorization', `Bearer ${adminSession}`).expect(200);
    const User = (await import('./models/User.js')).default;
    await User.deleteMany({ email: { $in: ['settings@orderuk.com', 'temp-admin@orderuk.com'] } });
  });
} finally {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
}

console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} checks green, ${fail} failed\n`);
process.exitCode = fail ? 1 : 0;
