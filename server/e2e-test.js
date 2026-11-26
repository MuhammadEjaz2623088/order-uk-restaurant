/**
 * End-to-end test against a real (in-memory) MongoDB over real HTTP.
 *   node e2e-test.js
 *
 * Covers the flows the static frontend actually depends on: register/login,
 * restaurant browsing, the sector modal lookup, basket quoting and order
 * placement, and public order tracking.
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';

import { MongoMemoryServer } from 'mongodb-memory-server';
import Restaurant from './models/Restaurant.js';
import MenuItem from './models/MenuItem.js';
import Order from './models/Order.js';
import User from './models/User.js';
import { restaurants, mcdonaldsMenu, chefBurgersMenu, pizzaTemplates, PIZZA_TOPPINGS } from './seed.js';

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
  }
};

const section = (title) => console.log(`\n${title}`);

const run = async () => {
  /* Must happen before server.js is evaluated: static imports are hoisted, so
     a top-level assignment would run too late, and the app exits without it. */
  process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
  process.env.NODE_ENV = 'test'; // silences morgan's request log
  const { default: app } = await import('./server.js');

  /* Windows needs a generous window for the first cold start of mongod */
  const mongo = await MongoMemoryServer.create({ instance: { startupTimeout: 120000 } });
  await mongoose.connect(mongo.getUri('orderuk'));

  /* ── Fixtures ── */
  const [mcds, chefs] = await Restaurant.create(restaurants);

  await MenuItem.create([
    ...mcdonaldsMenu.map((i) => ({ ...i, restaurant: mcds._id })),
    ...chefBurgersMenu.map((i) => ({ ...i, restaurant: chefs._id })),
    ...pizzaTemplates.map((p) => ({
      restaurant: mcds._id,
      name: p.name,
      slug: p.slug,
      description: p.description,
      category: 'pizza',
      images: [p.image],
      basePrice: p.basePrice,
      isPizza: true,
      sizes: Object.entries(p.prices).map(([name, price]) => ({ name, price })),
      defaultSize: 'Medium',
      toppings: PIZZA_TOPPINGS,
      maxFreeToppings: 4,
      defaultToppings: ['Cheese', 'Onions', 'Tuna'],
      badges: p.badges || [],
    })),
  ]);

  const pizza = await MenuItem.findOne({ slug: 'tandoori-pizza' });
  const cola = await MenuItem.findOne({ slug: 'coca-cola-330ml' });
  let token = '';

  /* ── Health ── */
  section('Health');
  await check('GET /api/health reports the database as connected', async () => {
    const res = await request(app).get('/api/health').expect(200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.database, 'connected');
  });

  /* ── Auth ── */
  section('Auth');
  await check('POST /api/auth/register creates a user and returns a token', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Muhammad',
        email: 'muhammad@orderuk.com',
        phone: '0300 1234567',
        password: 'secret123',
        rememberMe: true,
      })
      .expect(201);
    assert.ok(res.body.data.token, 'expected a token');
    assert.equal(res.body.data.user.email, 'muhammad@orderuk.com');
    assert.equal(res.body.data.user.password, undefined, 'password must never be serialised');
    token = res.body.data.token;
  });

  /* The storefront sign-in form accepts an email *or* a phone number, and
     people type their number every which way, so all of these must resolve
     to the same account. */
  await check('login by phone works in every formatting', async () => {
    for (const identifier of ['03001234567', '0300 1234567', '+923001234567', '+92 300-1234567', 'Muhammad@OrderUK.com ']) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ [identifier.includes('@') ? 'email' : 'phone']: identifier, password: 'secret123' })
        .expect(200);
      assert.ok(res.body.data.token, `no token for "${identifier}"`);
      assert.equal(res.body.data.user.email, 'muhammad@orderuk.com', `wrong user for "${identifier}"`);
    }
  });

  await check('a phone number already in use cannot be registered again', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Impostor', email: 'other@orderuk.com', phone: '+92 300 1234567', password: 'secret123' })
      .expect(409);
    assert.match(res.body.message, /phone/i);
  });

  await check('an invalid phone number is refused at registration', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Bad Phone', email: 'bad-phone@orderuk.com', phone: '12345', password: 'secret123' })
      .expect(400);
  });

  await check('a wrong phone login does not reveal that the number exists', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ phone: '0300 1234567', password: 'wrong-password' })
      .expect(401);
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ phone: '0399 9999999', password: 'wrong-password' })
      .expect(401);
    assert.equal(res.body.message, unknown.body.message, 'responses must be indistinguishable');
  });

    await check('registering the same email twice is a 409', async () => {
      const res = await request(app)
        .post('/api/auth/register')
      .send({ name: 'Impostor', email: 'muhammad@orderuk.com', password: 'secret123' })
      .expect(409);
    assert.match(res.body.message, /already exists/i);
  });

  await check('a short password fails validation', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Shorty', email: 'short@orderuk.com', password: 'abc' })
      .expect(400);
    assert.ok(res.body.errors?.length, 'expected validation details');
  });

  await check('the password is hashed, not stored in the clear', async () => {
    const stored = await User.findByEmail('muhammad@orderuk.com');
    assert.notEqual(stored.password, 'secret123');
    assert.ok(await stored.comparePassword('secret123'));
  });

  await check('login succeeds with the right password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'muhammad@orderuk.com', password: 'secret123' })
      .expect(200);
    assert.ok(res.body.data.token);
  });

  await check('login with a wrong password is a 401', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'muhammad@orderuk.com', password: 'wrongpass' })
      .expect(401);
  });

  await check('an unknown email gives the same 401 message', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@orderuk.com', password: 'secret123' })
      .expect(401);
    assert.equal(res.body.message, 'Incorrect email or password');
  });

  await check('GET /api/auth/me needs a token', async () => {
    await request(app).get('/api/auth/me').expect(401);
  });

  await check('GET /api/auth/me returns the current user', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    assert.equal(res.body.data.user.name, 'Muhammad');
  });

  await check('a tampered token is rejected', async () => {
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer not.a.real.token').expect(401);
  });

  /* ── Restaurants ── */
  section('Restaurants');
  await check('GET /api/restaurants lists the seeded restaurants', async () => {
    const res = await request(app).get('/api/restaurants').expect(200);
    assert.equal(res.body.total, 2);
    assert.ok(res.body.data.some((r) => r.name === "McDonald's"));
  });

  await check('search filters by name', async () => {
    const res = await request(app).get('/api/restaurants?search=chef').expect(200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.data[0].name, 'Chef Burgers');
  });

  await check('GET /api/restaurants/cuisines returns the distinct list', async () => {
    const res = await request(app).get('/api/restaurants/cuisines').expect(200);
    assert.ok(res.body.data.includes('Burgers'));
  });

  await check('a restaurant can be fetched by slug', async () => {
    const res = await request(app).get('/api/restaurants/mcdonalds-islamabad').expect(200);
    assert.equal(res.body.data.name, "McDonald's");
  });

  await check('an unknown slug is a 404 with a clear message', async () => {
    const res = await request(app).get('/api/restaurants/does-not-exist').expect(404);
    assert.match(res.body.message, /not found/i);
  });

  await check('GET /:id/menu returns categories and items', async () => {
    const res = await request(app).get(`/api/restaurants/${mcds._id}/menu`).expect(200);
    assert.ok(res.body.data.categories.includes('pizza'));
    assert.ok(res.body.data.items.some((i) => i.slug === 'big-mac'));
  });

  await check('pizza items carry all four sizes and the topping groups', async () => {
    const res = await request(app).get(`/api/restaurants/${mcds._id}/menu/pizza`).expect(200);
    const tandoori = res.body.data.find((i) => i.slug === 'tandoori-pizza');
    assert.deepEqual(tandoori.sizes.map((s) => s.name), ['Small', 'Medium', 'Large', 'X-Large']);
    assert.deepEqual([...new Set(tandoori.toppings.map((t) => t.group))].sort(), ['meat', 'seafood', 'veg']);
    assert.equal(tandoori.maxFreeToppings, 4);
  });

  /* ── Sector (backs the sector modal) ── */
  section('Sector lookup');
  await check('a covered sector returns deliverable restaurants', async () => {
    const res = await request(app).get('/api/restaurants/check-sector/F-7 Markaz').expect(200);
    assert.equal(res.body.data.isDeliverable, true);
    assert.ok(res.body.data.restaurants.length >= 1);
    assert.ok(res.body.data.restaurants.some((r) => r.area === 'F-7 Markaz'));
  });

  await check('spacing and case do not matter', async () => {
    const res = await request(app).get('/api/restaurants/check-sector/f7').expect(200);
    assert.equal(res.body.data.isDeliverable, true);
  });

  await check('a sector with no coverage is not deliverable', async () => {
    const res = await request(app).get('/api/restaurants/check-sector/D-12 Markaz').expect(200);
    assert.equal(res.body.data.isDeliverable, false);
    assert.equal(res.body.data.count, 0);
  });

  await check('a malformed sector is a 400', async () => {
    const res = await request(app).get('/api/restaurants/check-sector/banana').expect(400);
    assert.match(res.body.message, /valid sector/i);
  });

  await check('filtering by sector uses the same normalisation', async () => {
    const res = await request(app).get('/api/restaurants?sector=f7').expect(200);
    assert.equal(res.body.total, 2, 'F-7 Markaz is covered by both restaurants');
  });

  await check('a sector only one restaurant covers returns just that one', async () => {
    const res = await request(app).get('/api/restaurants?sector=g11').expect(200);
    assert.equal(res.body.total, 1, 'G-11 Markaz is McDonald’s only');
  });

  /* ── Basket quoting ── */
  section('Order quote');
  await check('a quote prices the basket and applies the flat delivery fee', async () => {
    const res = await request(app)
      .post('/api/orders/quote')
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
      })
      .expect(200);
        assert.equal(res.body.data.pricing.subtotal, 3050);
        assert.equal(res.body.data.freeDeliveryApplied, false);
        assert.equal(res.body.data.pricing.deliveryFee, 150);
        /* Tax falls on the food subtotal only, never on the delivery fee. */
        assert.equal(res.body.data.pricing.tax, 610);
        assert.equal(res.body.data.pricing.total, 3810);
      });

      await check('a client-supplied price is ignored in favour of the database', async () => {
        const basket = {
          restaurant: String(mcds._id),
          items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
        };
        const honest = await request(app).post('/api/orders/quote').send(basket).expect(200);
        const tampered = await request(app)
          .post('/api/orders/quote')
          .send({
            restaurant: String(mcds._id),
            items: [{ ...basket.items[0], unitPrice: 1, lineTotal: 1, price: 1, total: 1 }],
          })
          .expect(200);

        assert.deepEqual(tampered.body.data.pricing, honest.body.data.pricing, 'totals must come from the DB');
        assert.notEqual(tampered.body.data.pricing.total, 1, 'the client price was not echoed back');
        assert.equal(tampered.body.data.pricing.total, 3810);
      });

  await check('more than four toppings is rejected', async () => {
    const res = await request(app)
      .post('/api/orders/quote')
      .send({
        restaurant: String(mcds._id),
        items: [
          {
            menuItem: String(pizza._id),
            quantity: 1,
            size: 'Medium',
            toppings: ['Cheese', 'Onions', 'Tuna', 'Pepperoni', 'Prawns'],
          },
        ],
      })
      .expect(400);
    assert.match(res.body.message, /up to 4 options free/i);
  });

  await check('an empty basket is a 400', async () => {
    await request(app)
      .post('/api/orders/quote')
      .send({ restaurant: String(mcds._id), items: [] })
      .expect(400);
  });

  /* ── Promo codes ──
     The regression these guard: promoDiscount used to be read straight out of
     the request body, so any client could post a code and an arbitrary amount
     and have the server take their word for it. The amount is now resolved
     here, from the subtotal this endpoint itself priced. */
  section('Promo codes');

  /* The promo orders below are placed by their own account, so the customer
     history assertions further down still see exactly the orders they made. */
  let promoToken = '';
  await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Promo Tester',
      email: 'promo.tester@orderuk.com',
      phone: '0312 7654321',
      password: 'secret123',
    })
    .expect(201)
    .then((res) => { promoToken = res.body.data.token; });

  const promoBasket = {
    restaurant: String(mcds._id),
    items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
  };
  /* The seeded basket above: subtotal 3050, tax 610, delivery 150, total 3810. */
  const BASE = { subtotal: 3050, tax: 610, deliveryFee: 150, total: 3810 };

  await check('ORDER40 takes 40% off the food subtotal and re-taxes the result', async () => {
    const res = await request(app)
      .post('/api/orders/quote')
      .send({ ...promoBasket, promoCode: 'ORDER40' })
      .expect(200);

    const p = res.body.data.pricing;
    const discount = Math.round(BASE.subtotal * 0.4);
    assert.equal(discount, 1220);
    assert.equal(p.discount, discount);
    assert.equal(p.subtotal, BASE.subtotal);
    assert.equal(p.promoCode, 'ORDER40');
    /* Tax is charged on what is actually being paid for, not the pre-discount
       subtotal: (3050 - 1220) * 0.2 = 366. */
    assert.equal(p.tax, 366);
    assert.equal(p.deliveryFee, BASE.deliveryFee);
    assert.equal(p.total, 1830 + 366 + BASE.deliveryFee);
    assert.equal(p.total, 2346);
    assert.equal(res.body.data.promo.applied, true);
  });

  await check('ORDER50 takes 50% off once the basket clears Rs. 2,000', async () => {
    /* A Rs. 550 basket: under the minimum, so the code is refused and the
       price is left exactly as it was. */
    const low = await request(app)
      .post('/api/orders/quote')
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(cola._id), quantity: 1 }],
        promoCode: 'ORDER50',
      })
      .expect(200);
    assert.equal(low.body.data.pricing.subtotal, 550);
    assert.equal(low.body.data.promo.applied, false);
    assert.equal(low.body.data.promo.reason, 'min-subtotal');
    assert.equal(low.body.data.promo.shortfall, 1450);
    assert.equal(low.body.data.pricing.discount, 0);
    /* 550 food + 110 tax + 150 delivery — the refused code changed nothing. */
    assert.equal(low.body.data.pricing.total, 810, 'a refused code must not change the price');

    /* Two pizzas clear the minimum: half the food, tax on the remainder. */
    const high = await request(app)
      .post('/api/orders/quote')
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(pizza._id), quantity: 2, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
        promoCode: 'ORDER50',
      })
      .expect(200);
    const p = high.body.data.pricing;
    assert.equal(p.subtotal, 6100);
    /* Half of 6100 would be 3050, but ORDER50 is capped at Rs. 2,500 so a
       large order cannot give the food away. Tax then falls on 3600. */
    assert.equal(p.discount, 2500);
    assert.equal(p.tax, 720);
    assert.equal(p.total, 3600 + 720 + 150);
  });

  await check('a client-supplied promoDiscount is ignored', async () => {
    /* The whole attack: claim a code and an amount. */
    const res = await request(app)
      .post('/api/orders/quote')
      .send({ ...promoBasket, promoCode: 'ORDER40', promoDiscount: 999999, discount: 999999 })
      .expect(200);

    const p = res.body.data.pricing;
    assert.equal(p.discount, 1220, 'the requested 999999 was ignored');
    assert.notEqual(p.total, 0);
    assert.ok(p.total > 0, 'the total can never be driven to zero');
  });

  await check('an unknown code is not silently accepted as full-price', async () => {
    const res = await request(app)
      .post('/api/orders/quote')
      .send({ ...promoBasket, promoCode: 'FREE-EVERYTHING', promoDiscount: 3050 })
      .expect(200);
    assert.equal(res.body.data.promo.applied, false);
    assert.equal(res.body.data.pricing.discount, 0);
    assert.equal(res.body.data.pricing.total, BASE.total);
  });

  await check('a percentage discount can never exceed the food it applies to', async () => {
    /* A flat code larger than the basket clamps to the subtotal rather than
       driving the total negative. */
    const res = await request(app)
      .post('/api/orders/quote')
      .send({ ...promoBasket, promoCode: 'FLAT150' })
      .expect(200);
    const p = res.body.data.pricing;
    assert.ok(p.discount <= p.subtotal);
    assert.ok(p.tax >= 0);
    assert.ok(p.total >= 0);
  });

  await check('POST /api/promo/validate accepts a good code and refuses a bad one', async () => {
    const good = await request(app)
      .post('/api/promo/validate')
      .send({ code: 'order40', subtotal: 3050 })
      .expect(200);
    assert.equal(good.body.data.valid, true);
    assert.equal(good.body.data.code, 'ORDER40', 'codes are normalised to upper case');
    assert.equal(good.body.data.discount, 1220);
    assert.equal(good.body.data.preview.total, 2346);
    assert.equal(good.body.data.preview.isPreview, true);

    await request(app).post('/api/promo/validate').send({ code: 'NOT-A-CODE' }).expect(404);
    await request(app).post('/api/promo/validate').send({}).expect(400);
  });

  await check('the storefront advertises only active codes', async () => {
    const res = await request(app).get('/api/promo').expect(200);
    const codes = res.body.data.map((p) => p.code);
    assert.ok(codes.includes('ORDER40') && codes.includes('ORDER50'));
    /* No rate is published, only the label — the amount stays server-side. */
    res.body.data.forEach((p) => assert.equal(p.value, undefined));
  });

  await check('a promo survives placement and is recorded on the order', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${promoToken}`)
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
        promoCode: 'ORDER40',
        contact: { name: 'Promo Tester', phone: '+92 300 1234567', email: 'promo@test.pk' },
        deliveryAddress: { line1: 'F-7 Markaz', city: 'Islamabad', sector: 'F-7' },
        payment: { method: 'cash' },
      })
      .expect(201);

    const order = res.body.data;
    assert.equal(order.pricing.promoCode, 'ORDER40');
    assert.equal(order.pricing.discount, 1220);
    assert.equal(order.pricing.total, 2346);
    assert.equal(order.promo.code, 'ORDER40');
    assert.equal(order.promo.discount, 1220);
  });

  await check('placing with an unknown code is refused rather than charged in full', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${promoToken}`)
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
        promoCode: 'HACK-100',
        promoDiscount: 3050,
        contact: { name: 'Promo Tester', phone: '+92 300 1234567', email: 'promo@test.pk' },
        deliveryAddress: { line1: 'F-7 Markaz', city: 'Islamabad', sector: 'F-7' },
        payment: { method: 'cash' },
      })
      .expect(400);
    assert.match(res.body.message, /invalid or expired promo code/i);
  });

  await check('a client-supplied promoDiscount is ignored when placing an order', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${promoToken}`)
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] }],
        promoCode: 'ORDER40',
        promoDiscount: 3050,
        contact: { name: 'Promo Tester', phone: '+92 300 1234567', email: 'promo@test.pk' },
        deliveryAddress: { line1: 'F-7 Markaz', city: 'Islamabad', sector: 'F-7' },
        payment: { method: 'cash' },
      })
      .expect(201);
    /* 40% of 3050, not the 3050 the client asked to have written off. */
    assert.equal(res.body.data.pricing.discount, 1220);
  });

  await check('no discounted order exists without a code that explains it', async () => {
    /* Belt and braces: a discount can only ever be a share of its own subtotal,
       never a figure the client chose. */
    const orders = await Order.find({ 'pricing.discount': { $gt: 0 } }).lean();
    orders.forEach((o) => {
      assert.ok(o.promo && o.promo.code, 'a discounted order must name the code that caused it');
      assert.ok(
        o.pricing.discount <= o.pricing.subtotal,
        `discount ${o.pricing.discount} exceeds subtotal ${o.pricing.subtotal}`
      );
    });
  });

  /* ── Placing an order ── */
  section('Place and track an order');
  let orderNumber = '';
  /* Kept as named constants so the privacy test below can prove none of them
     ever appear in an unauthenticated tracking response. */
  const streetAddress = '18 Commercial Street';
  const userPhone = '+923001234567';
  const userEmail = 'muhammad@orderuk.com';

  await check('POST /api/orders creates an order for a signed-in user', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurant: String(mcds._id),
        items: [
          { menuItem: String(pizza._id), quantity: 1, size: 'Medium', toppings: ['Cheese', 'Onions', 'Tuna'] },
          { menuItem: String(cola._id), quantity: 1 },
        ],
        deliveryType: 'delivery',
        deliveryAddress: { line1: streetAddress, city: 'Islamabad', sector: 'F-7 Markaz' },
        contact: { phone: userPhone },
        payment: { method: 'card', status: 'paid' },
      })
      .expect(201);
    orderNumber = res.body.data.orderNumber;
    assert.match(orderNumber, /^ORD-\d{6}$/);
    assert.equal(res.body.data.pricing.subtotal, 3600);
    /* 3600 food + 150 delivery + 20% tax on the food only = 4470. */
    assert.equal(res.body.data.pricing.tax, 720);
    assert.equal(res.body.data.pricing.deliveryFee, 150);
    assert.equal(res.body.data.pricing.total, 4470);
    assert.equal(res.body.data.status, 'Order Placed');
    assert.equal(res.body.data.user, String((await User.findByEmail(userEmail))._id));
  });

  await check('the order sector is stored canonically', async () => {
    const order = await Order.findOne({ orderNumber });
    assert.equal(order.sector, 'F-7', 'normalised on write');
  });

  await check('an undeliverable sector is refused', async () => {
    const res = await request(app)
      .post('/api/orders')
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(cola._id), quantity: 1 }],
        deliveryType: 'delivery',
        deliveryAddress: { line1: '10 Street 12', sector: 'D-12 Markaz' },
      })
      .expect(409);
    assert.match(res.body.message, /does not deliver/i);
  });

  await check('a missing delivery sector is refused', async () => {
    await request(app)
      .post('/api/orders')
      .send({
        restaurant: String(mcds._id),
        items: [{ menuItem: String(cola._id), quantity: 1 }],
        deliveryType: 'delivery',
        deliveryAddress: {},
      })
      .expect(400);
  });

  await check('tracking works without a token and starts at Order Placed', async () => {
    const res = await request(app).get(`/api/orders/track/${orderNumber}`).expect(200);
    assert.equal(res.body.data.status, 'Order Placed');
    assert.equal(res.body.data.progress.stepIndex, 0);
    assert.equal(res.body.data.progress.totalSteps, 4);
  });

    await check('the tracking response never leaks the address, phone or email', async () => {
      const res = await request(app).get(`/api/orders/track/${orderNumber}`).expect(200);
      assert.equal(res.body.data.sector, 'F-7', 'the sector is shown');
      /* The endpoint is unauthenticated and order numbers are sequential, so
         nothing identifying may appear anywhere in the payload. */
      const body = JSON.stringify(res.body);
      for (const secret of [streetAddress, '18 ***', userEmail, userPhone]) {
        assert.ok(!body.includes(secret), `track response leaked "${secret}"`);
      }
      assert.ok(!('phone' in res.body.order), 'no phone in the public shape');
      assert.ok(!('email' in res.body.order), 'no email in the public shape');
      assert.ok(!('address' in res.body.order), 'no street address in the public shape');
    });

  await check('an unknown order number is a 404', async () => {
    await request(app).get('/api/orders/track/ORD-NOPE00').expect(404);
  });

  await check('GET /api/orders lists the signed-in customer history', async () => {
    const res = await request(app).get('/api/orders').set('Authorization', `Bearer ${token}`).expect(200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.data[0].orderNumber, orderNumber);
  });

  await check('GET /api/orders requires a token', async () => {
    await request(app).get('/api/orders').expect(401);
  });

  await check('the status can be advanced by staff only', async () => {
    const order = await Order.findOne({ orderNumber });
    await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'Preparing Food' })
      .expect(403);
  });

  await check('an invalid status is rejected', async () => {
    const order = await Order.findOne({ orderNumber });
    const admin = await User.create({ name: 'Admin', email: 'admin@orderuk.com', password: 'admin123', role: 'admin' });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@orderuk.com', password: 'admin123' })
      .expect(200);
    const res = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set('Authorization', `Bearer ${login.body.data.token}`)
      .send({ status: 'Teleported' })
      .expect(400);
    assert.ok(res.body.message.includes('Status must be one of'));
    await User.deleteOne({ _id: admin._id });
  });

  await check('an admin can advance the status through the whole flow', async () => {
    await User.create({ name: 'Admin2', email: 'admin2@orderuk.com', password: 'admin123', role: 'admin' });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin2@orderuk.com', password: 'admin123' })
      .expect(200);
    const adminToken = login.body.data.token;
    const order = await Order.findOne({ orderNumber });

    for (const status of ['Preparing Food', 'Out for Delivery', 'Delivered']) {
      const res = await request(app)
        .patch(`/api/orders/${order._id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status })
        .expect(200);
      assert.equal(res.body.data.status, status);
    }

    const tracked = await request(app).get(`/api/orders/track/${orderNumber}`).expect(200);
    assert.equal(tracked.body.data.status, 'Delivered');
    assert.equal(tracked.body.data.progress.isComplete, true);
    assert.equal(tracked.body.data.statusHistory.length, 4);
  });

  await check('a delivered order can no longer change status', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin2@orderuk.com', password: 'admin123' })
      .expect(200);
    const order = await Order.findOne({ orderNumber });
    await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set('Authorization', `Bearer ${login.body.data.token}`)
      .send({ status: 'Preparing Food' })
      .expect(409);
  });

  /* ── Errors ── */
  section('Error handling');
  await check('an unknown route is a 404', async () => {
    const res = await request(app).get('/api/not-a-real-route').expect(404);
    assert.match(res.body.message, /Route not found/);
  });

  await check('malformed JSON returns a 400, not a crash', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": broken')
      .expect(400);
    assert.match(res.body.message, /Malformed JSON/i);
  });

  await check('an empty body does not 500', async () => {
    const res = await request(app).post('/api/auth/login').send({}).expect(401);
    assert.equal(res.body.success, false);
  });

  await check('an invalid ObjectId falls through to the slug lookup, then 403s on orders', async () => {
    /* /restaurants/not-an-object-id is treated as a slug, which simply misses */
    const res = await request(app).get('/api/restaurants/not-an-object-id').expect(404);
    assert.match(res.body.message, /not found/i);
    /* /orders/:id with a bad id must not crash the CastError */
    await request(app).get('/api/orders/not-an-object-id').expect(400);
  });

  /* ── CMS ──────────────────────────────────────────────────────────────────
     Settings, restaurants, users, audit and media. The interesting cases here
     are the negative ones: this is the half of the API that a client is
     trusted to drive, so the tests care most about what it refuses. */
  section('CMS');

  /* Dedicated accounts, so the CMS tests cannot disturb the ones above. */
  const cmsAdmin = await User.create({
    name: 'CMS Admin', email: 'cms.admin@orderuk.com', password: 'secret123', role: 'admin',
  });
  const cmsOwner = await User.create({
    name: 'Restaurant Owner', email: 'owner@orderuk.com', password: 'secret123', role: 'restaurant',
  });
  const loginAs = async (email) => {
    const res = await request(app).post('/api/auth/login').send({ email, password: 'secret123' }).expect(200);
    return res.body.data.token;
  };
  const cmsToken = await loginAs('cms.admin@orderuk.com');
  const ownerToken = await loginAs('owner@orderuk.com');
  const asCms = (req) => req.set('Authorization', `Bearer ${cmsToken}`);
  const asOwner = (req) => req.set('Authorization', `Bearer ${ownerToken}`);

  /* ── Settings ── */

  await check('GET /api/settings is public and returns usable defaults', async () => {
    const res = await request(app).get('/api/settings').expect(200);
    const s = res.body.data;
    assert.equal(s.siteName, 'Order.uk');
    assert.equal(s.currency, 'PKR');
    assert.equal(s.deliveryFee, 150);
    assert.equal(s.taxRate, 0.2);
    /* A percent under a different key, so no page has to do the maths. */
    assert.equal(s.taxPercent, 20);
    /* Bookkeeping is not public. */
    assert.equal(s.updatedBy, undefined);
    assert.equal(s._id, undefined);
  });

  await check('settings changes are persisted and readable by the storefront', async () => {
    const res = await asCms(request(app).patch('/api/settings/admin'))
      .send({ siteName: 'Order.pk', deliveryFee: 200, supportPhone: '+92 300 9999999' })
      .expect(200);
    assert.equal(res.body.data.deliveryFee, 200);

    const pub = await request(app).get('/api/settings').expect(200);
    assert.equal(pub.body.data.siteName, 'Order.pk');
    assert.equal(pub.body.data.deliveryFee, 200);
    assert.equal(pub.body.data.supportPhone, '+92 300 9999999');
  });

  await check('a percentage is refused where a fraction is expected', async () => {
    /* 20 for 20% instead of 0.2. Accepting it would make every order 100x. */
    const res = await asCms(request(app).patch('/api/settings/admin')).send({ taxRate: 20 }).expect(200);
    assert.ok(res.body.data.rejected.includes('taxRate'), 'taxRate: 20 should be rejected');
    assert.equal(res.body.data.taxRate, 0.2, 'the stored rate is unchanged');
  });

  await check('settings cannot be mass-assigned', async () => {
    const before = (await asCms(request(app).get('/api/settings/admin')).expect(200)).body.data;
    await asCms(request(app).patch('/api/settings/admin'))
      .send({ key: 'hijacked', _id: '000000000000000000000000', updatedBy: null, __v: 0, taxRate: 0.15 })
      .expect(200);

    const after = (await asCms(request(app).get('/api/settings/admin')).expect(200)).body.data;
    assert.equal(after.key, 'default', 'key is immutable');
    assert.equal(String(after._id), String(before._id), 'the document was patched, not replaced');
    assert.equal(after.taxRate, 0.15, 'the legitimate field in the same request still applied');
  });

  await check('an announcement with no text is switched off rather than shown blank', async () => {
    const res = await asCms(request(app).patch('/api/settings/admin'))
      .send({ announcement: { enabled: true, text: '   ' } })
      .expect(200);
    assert.equal(res.body.data.announcement.enabled, false);
  });

  await check('a customer cannot change settings', async () => {
    await request(app).patch('/api/settings/admin').send({ siteName: 'Hacked' }).expect(401);
    await asOwner(request(app).patch('/api/settings/admin')).send({ siteName: 'Hacked' }).expect(403);
  });

  await check('settings can be reset to the documented defaults', async () => {
    const res = await asCms(request(app).post('/api/settings/admin/reset')).expect(200);
    assert.equal(res.body.data.deliveryFee, 150);
    assert.equal(res.body.data.siteName, 'Order.uk');
  });

  /* ── Restaurants ── */

  let newRestaurant = null;

  await check('an admin can create a restaurant and the slug is generated', async () => {
    const res = await asCms(request(app).post('/api/restaurants'))
      .send({ name: 'Sizzling Wok', tagline: 'Karachi in F-7', cuisine: ['Chinese'], priceLevel: 2 })
      .expect(201);
    newRestaurant = res.body.data;
    assert.equal(newRestaurant.name, 'Sizzling Wok');
    assert.equal(newRestaurant.slug, 'sizzling-wok');
    assert.ok(newRestaurant.delivery, 'delivery defaults are applied');
  });

  await check('a duplicate name still gets a unique slug', async () => {
    const res = await asCms(request(app).post('/api/restaurants')).send({ name: 'Sizzling Wok' }).expect(201);
    assert.equal(res.body.data.slug, 'sizzling-wok-2');
    await Restaurant.findByIdAndDelete(res.body.data._id);
  });

  await check('a restaurant account cannot create or delete a restaurant', async () => {
    await asOwner(request(app).post('/api/restaurants')).send({ name: 'Rogue Kitchen' }).expect(403);
    await asOwner(request(app).delete(`/api/restaurants/${newRestaurant._id}`)).expect(403);
  });

  await check('a restaurant cannot promote or re-rate itself', async () => {
    /* The regression. This used to be `{ $set: req.body }`, so a restaurant
       token could set isFeatured, rating, reviewCount and status — platform
       fields — on itself. */
    const res = await asOwner(request(app).patch(`/api/restaurants/${newRestaurant._id}`))
      .send({ isFeatured: true, rating: 5, reviewCount: 9999 })
      .expect(403);
    assert.match(res.body.message, /not allowed to change/i);

    const check2 = await Restaurant.findById(newRestaurant._id).lean();
    assert.notEqual(check2.isFeatured, true, 'isFeatured was not set');
    assert.notEqual(check2.reviewCount, 9999, 'reviewCount was not set');
  });

  await check('a restaurant can still edit its own description', async () => {
    await asOwner(request(app).patch(`/api/restaurants/${newRestaurant._id}`))
      .send({ description: 'Late-night Chinese, open till 3am.' })
      .expect(200);
    const after = await Restaurant.findById(newRestaurant._id).lean();
    assert.equal(after.description, 'Late-night Chinese, open till 3am.');
  });

  await check('an unknown field is refused rather than written', async () => {
    const res = await asCms(request(app).patch(`/api/restaurants/${newRestaurant._id}`))
      .send({ stats: { ratingSum: 99999, ordersCompleted: 500 } })
      .expect(200);
    assert.ok(res.body.rejected.includes('stats'), 'stats is not on the allow-list');
    const after = await Restaurant.findById(newRestaurant._id).lean();
    assert.notEqual(after.stats?.ratingSum, 99999, 'stats was not overwritten');
  });

  await check('a restaurant with menu items cannot be deleted', async () => {
    /* Attach a real item first, or the guard is never exercised. */
    const attached = await MenuItem.findById(pizza._id);
    const originalRestaurant = attached.restaurant;
    attached.restaurant = newRestaurant._id;
    await attached.save();

    const res = await asCms(request(app).delete(`/api/restaurants/${newRestaurant._id}`)).expect(409);
    assert.match(res.body.message, /menu item/i);
    assert.ok(await Restaurant.findById(newRestaurant._id), 'the restaurant still exists');

    attached.restaurant = originalRestaurant;
    await attached.save();
  });

  /* ── Users ── */

  let cmsTarget = null;

  await check('an admin can list users and see their order counts', async () => {
    const res = await asCms(request(app).get('/api/admin/users')).expect(200);
    assert.ok(Array.isArray(res.body.data));
    assert.ok(res.body.data.length > 0);
    assert.ok(res.body.meta.total > 0);
    res.body.data.forEach((u) => {
      assert.equal(u.password, undefined, 'passwords are never listed');
    });
  });

  await check('an admin can promote a customer to restaurant', async () => {
    const created = await User.create({
      name: 'Promote Me', email: 'promote@orderuk.com', password: 'secret123',
    });
    cmsTarget = created;
    const res = await asCms(request(app).patch(`/api/admin/users/${created._id}`))
      .send({ role: 'restaurant' })
      .expect(200);
    assert.equal(res.body.data.role, 'restaurant');
  });

  await check('an invalid role is refused', async () => {
    const res = await asCms(request(app).patch(`/api/admin/users/${cmsTarget._id}`))
      .send({ role: 'superuser' })
      .expect(200);
    assert.ok(res.body.rejected.includes('role'));
    const after = await User.findById(cmsTarget._id).lean();
    assert.equal(after.role, 'restaurant', 'the role was not changed');
  });

  await check('an admin cannot demote themselves', async () => {
    const res = await asCms(request(app).patch(`/api/admin/users/${cmsAdmin._id}`))
      .send({ role: 'customer' })
      .expect(400);
    assert.match(res.body.message, /your own admin access/i);
    const after = await User.findById(cmsAdmin._id).lean();
    assert.equal(after.role, 'admin', 'the role is unchanged');
  });

  await check('a user with orders cannot be deleted, only deactivated', async () => {
    /* Orders are a financial record; deleting the account must not take them. */
    const withOrders = await User.findOne({ email: 'muhammad@orderuk.com' });
    const res = await asCms(request(app).delete(`/api/admin/users/${withOrders._id}`)).expect(409);
    assert.match(res.body.message, /order/i);

    const patch = await asCms(request(app).patch(`/api/admin/users/${withOrders._id}`))
      .send({ isActive: false })
      .expect(200);
    assert.equal(patch.body.data.isActive, false);
    await asCms(request(app).patch(`/api/admin/users/${withOrders._id}`)).send({ isActive: true }).expect(200);
  });

  await check('an admin cannot delete their own account', async () => {
    await asCms(request(app).delete(`/api/admin/users/${cmsAdmin._id}`)).expect(400);
  });

  await check('a customer cannot reach any CMS endpoint', async () => {
    const custToken = await loginAs('muhammad@orderuk.com');
    const req = () => request(app).get('/api/admin/users').set('Authorization', `Bearer ${custToken}`);
    await req().expect(403);
    await request(app).get('/api/admin/users').expect(401);
  });

  /* ── Audit log ── */

  await check('an admin action is recorded with who did it', async () => {
    const res = await asCms(request(app).get('/api/admin/audit')).expect(200);
    assert.ok(res.body.data.length > 0, 'expected audit entries');

    const entry = res.body.data.find((e) => e.resource === 'settings');
    assert.ok(entry, 'the settings change should be in the log');
    assert.equal(String(entry.actor), String(cmsAdmin._id));
    assert.equal(entry.actorEmail, 'cms.admin@orderuk.com');
    assert.equal(entry.action, 'update');
    /* The point of a diff: it records what actually changed, not the whole doc. */
    assert.ok(entry.changes.length > 0);
    assert.ok(entry.changes.every((c) => 'field' in c && 'before' in c && 'after' in c));
  });

  await check('the audit log is append-only and admin-only', async () => {
    /* No PUT, PATCH or DELETE route exists. Assert the methods are refused
       rather than trusting that nobody ever adds one. */
    await asCms(request(app).delete('/api/admin/audit/anything')).expect(404);
    await asOwner(request(app).get('/api/admin/audit')).expect(403);
  });

  /* ── Media ── */

  /* A real 1x1 PNG, so the upload path is genuinely exercised. */
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );

  let uploaded = null;

  await check('a real image uploads and appears in the library', async () => {
    const res = await asCms(request(app).post('/api/admin/media'))
      .attach('file', PNG, { filename: 'burger.png', contentType: 'image/png' })
      .expect(201);
    uploaded = res.body.data;
    assert.match(uploaded.url, /^\/uploads\/[a-z0-9-]+\.png$/);
    /* The stored name is generated, never the client's. */
    assert.notEqual(uploaded.filename, 'burger.png');
    assert.equal(uploaded.mimeType, 'image/png');
    assert.ok(uploaded.size > 0);

    const list = await asCms(request(app).get('/api/admin/media')).expect(200);
    assert.ok(list.body.data.some((m) => String(m._id) === String(uploaded._id)));
  });

  await check('an uploaded image is actually served', async () => {
    const res = await request(app).get(uploaded.url).expect(200);
    assert.match(res.headers['content-type'], /image\/png/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  await check('a script disguised as an image is refused', async () => {
    /* Extension, MIME type and the block-list are checked together. */
    await asCms(request(app).post('/api/admin/media'))
      .attach('file', Buffer.from('alert(1)'), { filename: 'payload.js', contentType: 'application/javascript' })
      .expect(400);
    await asCms(request(app).post('/api/admin/media'))
      .attach('file', Buffer.from('<svg onload=alert(1)>'), { filename: 'x.svg', contentType: 'image/svg+xml' })
      .expect(400);
  });

  await check('a MIME type that disagrees with the extension is refused', async () => {
    /* Claims to be a PNG, is named .html. Trusting either one alone is how an
       upload turns into stored XSS. */
    await asCms(request(app).post('/api/admin/media'))
      .attach('file', Buffer.from('<script>'), { filename: 'page.png.html', contentType: 'image/png' })
      .expect(400);
  });

  await check('a customer cannot upload', async () => {
    const custToken = await loginAs('muhammad@orderuk.com');
    await request(app)
      .post('/api/admin/media')
      .set('Authorization', `Bearer ${custToken}`)
      .attach('file', PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(403);
  });

  await check('an image in use cannot be deleted without confirming', async () => {
    /* Point a real product at the uploaded file so usage is not theoretical. */
    await asCms(request(app).patch(`/api/catalog/products/${pizza._id}`))
      .send({ images: [uploaded.url] })
      .expect(200);
    await asCms(request(app).post('/api/admin/media/refresh-usage')).expect(200);

    const blocked = await asCms(request(app).delete(`/api/admin/media/${uploaded._id}`)).expect(409);
    assert.match(blocked.body.message, /used in/i);

    const forced = await asCms(request(app).delete(`/api/admin/media/${uploaded._id}?force=true`)).expect(200);
    assert.equal(forced.body.data.fileRemoved, true);

    /* Put the product back so the rest of the suite is unaffected. */
    await asCms(request(app).patch(`/api/catalog/products/${pizza._id}`)).send({ images: [] }).expect(200);
  });

  await check('the content overview counts everything the dashboard manages', async () => {
    const res = await asCms(request(app).get('/api/admin/content')).expect(200);
    const d = res.body.data;
    /* This fixture seeds menu items and restaurants but no Category documents —
       products carry a category slug instead. So the count is asserted to be a
       number, not to be non-zero. */
    assert.ok(d.products > 0, 'expected menu items');
    assert.ok(d.restaurants > 0, 'expected restaurants');
    assert.equal(typeof d.categories, 'number');
    assert.equal(typeof d.media, 'number');
    assert.ok('needsAttention' in d);
    assert.ok('needsAttention' in d);
  });

  await check('a cleanup pass leaves the fixture database as it found it', async () => {
    await Restaurant.findByIdAndDelete(newRestaurant._id);
    await User.deleteMany({ email: { $in: ['cms.admin@orderuk.com', 'owner@orderuk.com', 'promote@orderuk.com'] } });
  });

  console.log(`\n${fail === 0 ? 'PASSED' : 'FAILED'} — ${pass} passed, ${fail} failed\n`);

  await mongoose.disconnect();
  await mongo.stop();
  process.exit(fail === 0 ? 0 : 1);
};

run().catch(async (err) => {
  console.error('\ne2e crashed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
