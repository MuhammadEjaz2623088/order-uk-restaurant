/* ============================================================================
   catalog.js — shared data layer for the Order.uk storefront and admin dashboard
   ----------------------------------------------------------------------------
   One schema, one source of truth. The storefront (index.html, order.html)
   hydrates from it; admin/index.html writes to it. That is what makes products,
   categories and orders manageable without touching code.

   Design rules:
   - Progressive enhancement. If nothing has ever been saved, the storefront
     keeps its own hardcoded markup and this module stays out of the way.
   - First read seeds itself from the live DOM, so the dashboard opens showing
     the real current menu rather than an empty table.
   - Storage is defensive: a corrupt or hand-edited payload degrades to the
     seed instead of throwing, matching the cart engine's behaviour.
   - Emits `orderuk:catalog` and `orderuk:orders` events, and listens for the
     native `storage` event, so open tabs live-update.
   ========================================================================== */
(function (global) {
  'use strict';

  var CATALOG_KEY = 'orderuk_admin_catalog_v1';
  var ORDERS_KEY = 'orderuk_admin_orders_v1';
  var LAST_ORDER_KEY = 'orderuk_admin_last_order';
  var SCHEMA = 1;

  /* Mirrors server/models/Order.js so both sides agree on the vocabulary. */
  var ORDER_STATUSES = ['Order Placed', 'Preparing Food', 'Out for Delivery', 'Delivered'];
  var TERMINAL_STATUSES = ['Delivered', 'Cancelled', 'Refunded'];
  var SIZES = ['Small', 'Medium', 'Large', 'X-Large'];

  /* Keep in step with script.js: flat Rs. 150, waived on an empty basket. */
  var DELIVERY_FEE = 150;
  var TAX_RATE = 0.2;

  /* ── formatting ───────────────────────────────────────────────────────── */

  function group(n) {
    var s = String(Math.round(Number(n) || 0));
    var neg = s.charAt(0) === '-';
    if (neg) s = s.slice(1);
    var out = [];
    while (s.length > 3) { out.unshift(s.slice(-3)); s = s.slice(0, -3); }
    out.unshift(s);
    return (neg ? '-' : '') + out.join(',');
  }
  function money(n) { return 'Rs. ' + group(n); }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function clampPrice(v) { return Math.max(0, Math.round(num(v, 0))); }

  /* ── ids ──────────────────────────────────────────────────────────────── */

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  }

  /* ── escaping (admin input is rendered back into the storefront) ──────── */

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  /* Attribute-safe variant for the single-quoted data-prices JSON. */
  function attr(v) { return esc(v).replace(/\n/g, ' '); }

  /* ── storage (never throws) ───────────────────────────────────────────── */

  function ls() {
    try { return global.localStorage; } catch (e) { return null; }
  }
  function readRaw(key) {
    var s = ls();
    if (!s) return null;
    try { return s.getItem(key); } catch (e) { return null; }
  }
  function writeRaw(key, value) {
    var s = ls();
    if (!s) return false;
    try { s.setItem(key, value); return true; } catch (e) { return false; }
  }

  /* ── event bus ────────────────────────────────────────────────────────── */

  var listeners = {};
  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function () { off(evt, fn); };
  }
  function off(evt, fn) {
    var a = listeners[evt];
    if (!a) return;
    var i = a.indexOf(fn);
    if (i >= 0) a.splice(i, 1);
  }
  function emit(evt, payload) {
    (listeners[evt] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { /* a bad listener must not break the rest */ }
    });
  }

  /* ── schema normalisation ─────────────────────────────────────────────── */

  function normPrices(input, base) {
    var src = input && typeof input === 'object' ? input : {};
    var out = {};
    SIZES.forEach(function (s) { out[s] = clampPrice(src[s]); });
    /* A missing Medium falls back to the product's own price. */
    if (!out.Medium) out.Medium = clampPrice(base);
    return out;
  }

  function normProduct(p) {
    p = p && typeof p === 'object' ? p : {};
    var base = clampPrice(p.price != null ? p.price : (p.prices && p.prices.Medium));
    var prices = normPrices(p.prices, base);
    return {
      id: p.id || uid('p'),
      name: String(p.name || 'Untitled item').trim().slice(0, 120),
      categoryId: p.categoryId || null,
      description: String(p.description || '').trim().slice(0, 400),
      image: String(p.image || '').trim(),
      rating: Math.min(5, Math.max(0, num(p.rating, 4.5))),
      price: prices.Medium,
      prices: prices,
      active: p.active !== false,
      featured: !!p.featured,
      sort: num(p.sort, 0),
      /* Set by sync.js for records that exist only on this machine and have
         never been published to the API, so the admin can badge them. */
      _local: p._local === true
    };
  }

  function normCategory(c) {
    c = c && typeof c === 'object' ? c : {};
    return {
      id: c.id || uid('c'),
      name: String(c.name || 'Untitled category').trim().slice(0, 80),
      /* The server keys products by category slug, so it has to survive the
         trip through the cache or an admin save cannot name a category. */
      slug: String(c.slug || slugify(c.name) || '').trim().slice(0, 60),
      image: String(c.image || '').trim(),
      restaurantCount: Math.max(0, Math.round(num(c.restaurantCount, 0))),
      active: c.active !== false,
      sort: num(c.sort, 0)
    };
  }

  /* Mirrors Category.slugify on the server so a locally created category and
     a server-created one produce the same key. */
  function slugify(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  function normOrder(o) {
    o = o && typeof o === 'object' ? o : {};
    var items = Array.isArray(o.items) ? o.items.map(function (i) {
      return {
        name: String(i.name || 'Item').slice(0, 120),
        qty: Math.max(1, Math.round(num(i.qty, i.quantity != null ? i.quantity : 1))),
        price: clampPrice(i.price)
      };
    }) : [];
    var subtotal = items.reduce(function (a, i) { return a + i.qty * i.price; }, 0);
    var deliveryFee = items.length ? DELIVERY_FEE : 0;
    var tax = Math.round(subtotal * TAX_RATE);
    var status = ORDER_STATUSES.indexOf(o.status) >= 0 ? o.status
      : (TERMINAL_STATUSES.indexOf(o.status) >= 0 ? o.status : 'Order Placed');
    return {
      id: o.id || uid('o'),
      /* `orderNumber` is the API's field name. Without this alias an order
         mirrored from the server would be given a fresh random number, and
         the confirmation screen would show a number that does not exist. */
      number: o.number || o.orderNumber || ('ORD-' + String(Math.floor(100000 + Math.random() * 899999))),
      customer: String(o.customer || 'Guest').slice(0, 80),
      phone: String(o.phone || '').slice(0, 32),
      email: String(o.email || '').slice(0, 120),
      address: String(o.address || '').slice(0, 200),
      sector: String(o.sector || 'F-7 Markaz').slice(0, 40),
      payment: String(o.payment || 'Cash on Delivery').slice(0, 40),
      notes: String(o.notes || '').slice(0, 300),
      items: items,
      /* Prefer the pricing the server sent. Recomputing it here would let the
         cached copy disagree with what the customer was actually charged —
         the server may apply a promo, waive delivery or price toppings, and
         none of that is derivable from the line items alone. Only fall back to
         a local estimate when no server pricing is present (a hand-built
         order, or the offline path). */
      subtotal: o.subtotal != null ? clampPrice(o.subtotal) : subtotal,
      deliveryFee: o.deliveryFee != null ? clampPrice(o.deliveryFee) : deliveryFee,
      tax: o.tax != null ? clampPrice(o.tax) : tax,
      total: o.total != null ? clampPrice(o.total) : subtotal + deliveryFee + tax,
      status: status,
      history: Array.isArray(o.history) && o.history.length ? o.history : [{ status: status, at: o.createdAt || new Date().toISOString() }],
      createdAt: o.createdAt || new Date().toISOString()
    };
  }

  /* Captured from the storefront markup so a fresh dashboard is never empty.
     The storefront itself never reads this: it has its own cards and seeds from
     the live DOM, so its first render is unchanged. */
  var DEFAULT_CATALOG = {
    "categories": [
      {
        "id": "c-seed-1",
        "name": "English Breakfast",
        "image": "https://images.unsplash.com/photo-1571091718767-18b5b1457add?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 12,
        "active": true,
        "sort": 0
      },
      {
        "id": "c-seed-2",
        "name": "Salads",
        "image": "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 9,
        "active": true,
        "sort": 1
      },
      {
        "id": "c-seed-3",
        "name": "Indian Cuisine",
        "image": "https://images.unsplash.com/photo-1565299507177-b0ac66763828?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 21,
        "active": true,
        "sort": 2
      },
      {
        "id": "c-seed-4",
        "name": "Pizza",
        "image": "https://images.unsplash.com/photo-1513104890138-7c749659a591?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 18,
        "active": true,
        "sort": 3
      },
      {
        "id": "c-seed-5",
        "name": "Asian Food",
        "image": "https://images.unsplash.com/photo-1617196034183-421b4040ed20?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 15,
        "active": true,
        "sort": 4
      },
      {
        "id": "c-seed-6",
        "name": "Vegan",
        "image": "https://images.unsplash.com/photo-1540189549336-e6e99c3679fe?w=200&h=200&fit=crop&crop=center",
        "restaurantCount": 7,
        "active": true,
        "sort": 5
      }
    ],
    "products": [
      {
        "id": "p-seed-1",
        "name": "Farm House Xtreme Pizza",
        "categoryId": "c-seed-1",
        "description": "Loaded with farmhouse vegetables, extra mozzarella, sun-dried tomatoes, mushrooms and our signature tandoori sauce base.",
        "image": "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=200&h=200&fit=crop&q=80",
        "rating": 4.5,
        "prices": {
          "Small": 1830,
          "Medium": 2350,
          "Large": 2770,
          "X-Large": 3240
        },
        "active": true,
        "featured": false,
        "sort": 0
      },
      {
        "id": "p-seed-2",
        "name": "Deluxe Pizza",
        "categoryId": "c-seed-1",
        "description": "Premium toppings of pepperoni, jalapeños, caramelised onions, roasted peppers and double mozzarella on a crispy stone-baked base.",
        "image": "https://images.unsplash.com/photo-1513104890138-7c749659a591?w=200&h=200&fit=crop&q=80",
        "rating": 4.5,
        "prices": {
          "Small": 1680,
          "Medium": 2150,
          "Large": 2540,
          "X-Large": 2970
        },
        "active": true,
        "featured": false,
        "sort": 1
      },
      {
        "id": "p-seed-3",
        "name": "Tandoori Pizza",
        "categoryId": "c-seed-1",
        "description": "Tandoori-spiced chicken, green peppers, red onions, fresh coriander and tikka masala drizzle on a naan-style crust.",
        "image": "https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=200&h=200&fit=crop&q=80",
        "rating": 4.5,
        "prices": {
          "Small": 1760,
          "Medium": 2250,
          "Large": 2660,
          "X-Large": 3100
        },
        "active": true,
        "featured": false,
        "sort": 2
      },
      {
        "id": "p-seed-4",
        "name": "Margherita Classic",
        "categoryId": "c-seed-1",
        "description": "San Marzano tomato sauce, buffalo mozzarella, fresh basil and a drizzle of extra-virgin olive oil. Simply perfect.",
        "image": "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=200&h=200&fit=crop&q=80",
        "rating": 4.5,
        "prices": {
          "Small": 1520,
          "Medium": 1950,
          "Large": 2300,
          "X-Large": 2690
        },
        "active": true,
        "featured": false,
        "sort": 3
      },
      {
        "id": "p-seed-5",
        "name": "BBQ Chicken Feast",
        "categoryId": "c-seed-1",
        "description": "Smoky BBQ base, grilled chicken strips, caramelised onions, streaky bacon, sweetcorn and aged cheddar cheese.",
        "image": "https://images.unsplash.com/photo-1571407970349-bc81e7e96d47?w=200&h=200&fit=crop&q=80",
        "rating": 4.5,
        "prices": {
          "Small": 1910,
          "Medium": 2450,
          "Large": 2890,
          "X-Large": 3380
        },
        "active": true,
        "featured": false,
        "sort": 4
      }
    ]
  };

  function emptyCatalog() { return { version: SCHEMA, updatedAt: new Date().toISOString(), categories: [], products: [] }; }

  /* ── seed from the live DOM ───────────────────────────────────────────── */

  function seedProductsFromDOM() {
    var out = [];
    var cards = document.querySelectorAll('#products-list .product-card');
    Array.prototype.forEach.call(cards, function (card, i) {
      var name = card.getAttribute('data-name') || ('Item ' + (i + 1));
      var prices = {};
      try { prices = JSON.parse(card.getAttribute('data-prices') || '{}'); } catch (e) { prices = {}; }
      var h3 = card.querySelector('h3');
      var desc = card.querySelector('p.text-gray-500');
      var img = card.querySelector('img');
      out.push(normProduct({
        id: 'p-seed-' + (i + 1),
        name: name,
        description: desc ? desc.textContent.trim() : (h3 ? h3.textContent.trim() : ''),
        image: img ? img.getAttribute('src') : '',
        prices: prices,
        sort: i
      }));
    });
    return out;
  }

  function seedCategoriesFromDOM() {
    var out = [];
    var cards = document.querySelectorAll('#categories .category-card');
    Array.prototype.forEach.call(cards, function (card, i) {
      var img = card.querySelector('img');
      var pill = card.querySelector('span');
      var name = img ? (img.getAttribute('alt') || '') : '';
      var count = 0;
      if (pill) {
        var m = /(\d+)/.exec(pill.textContent || '');
        if (m) count = Number(m[1]);
      }
      out.push(normCategory({
        id: 'c-seed-' + (i + 1),
        name: name || ('Category ' + (i + 1)),
        image: img ? img.getAttribute('src') : '',
        restaurantCount: count,
        sort: i
      }));
    });
    return out;
  }

  /* Seed only what the current page can actually see, so opening the
     dashboard from order.html yields the menu and from index.html the
     categories. Anything already stored always wins. */
  function seedFromDOM() {
    var cat = { version: SCHEMA, updatedAt: new Date().toISOString(), categories: [], products: [] };
    cat.products = seedProductsFromDOM();
    cat.categories = seedCategoriesFromDOM();

    /* A page with no cards of its own — the dashboard — falls back to the
       captured default so a fresh install still shows the real menu. The
       storefront always has its own markup, so its first render is untouched. */
    if (!cat.products.length && DEFAULT_CATALOG.products.length) {
      cat.products = DEFAULT_CATALOG.products.map(normProduct);
    }
    if (!cat.categories.length && DEFAULT_CATALOG.categories.length) {
      cat.categories = DEFAULT_CATALOG.categories.map(normCategory);
    }
    return cat;
  }

  /* ── read / write ─────────────────────────────────────────────────────── */

  function readCatalog() {
    var raw = readRaw(CATALOG_KEY);
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.products)) {
          return {
            version: SCHEMA,
            updatedAt: parsed.updatedAt || new Date().toISOString(),
            categories: Array.isArray(parsed.categories) ? parsed.categories.map(normCategory) : [],
            products: parsed.products.map(normProduct)
          };
        }
      } catch (e) { /* corrupt payload: fall through to a fresh seed */ }
    }
    /* seedFromDOM (not the raw DOM readers) so a page with no cards of its own
       — the dashboard — still gets the captured default catalog. */
    return seedFromDOM();
  }

  var cache = null;

  function get(force) {
    if (cache && !force) return cache;
    cache = readCatalog();
    return cache;
  }

  function save(next) {
    var cur = get();
    var merged = {
      version: SCHEMA,
      updatedAt: new Date().toISOString(),
      categories: (next.categories || cur.categories).map(normCategory),
      products: (next.products || cur.products).map(normProduct)
    };
    cache = merged;
    writeRaw(CATALOG_KEY, JSON.stringify(merged));
    emit('orderuk:catalog', merged);
    return merged;
  }

  /* ── products ─────────────────────────────────────────────────────────── */

  function products(opts) {
    var list = get().products.slice();
    if (opts && opts.activeOnly) list = list.filter(function (p) { return p.active; });
    list.sort(function (a, b) { return (a.sort - b.sort) || a.name.localeCompare(b.name); });
    return list;
  }
  function findProduct(id) {
    return get().products.filter(function (p) { return p.id === id; })[0] || null;
  }
  function upsertProduct(p) {
    var cur = get();
    var list = cur.products.slice();
    var norm = normProduct(p);
    var i = -1;
    for (var k = 0; k < list.length; k++) if (list[k].id === norm.id) { i = k; break; }
    if (i >= 0) list[i] = norm; else list.push(norm);
    save({ products: list, categories: cur.categories });
    return norm;
  }
  function removeProduct(id) {
    var cur = get();
    save({
      products: cur.products.filter(function (p) { return p.id !== id; }),
      categories: cur.categories
    });
  }
  function moveProduct(id, dir) {
    var cur = get();
    var list = products();                       // already in display order
    var i = list.findIndex(function (p) { return p.id === id; });
    var j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return false;
    var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    save({
      products: list.map(function (p, n) { p.sort = n; return p; }),
      categories: cur.categories
    });
    return true;
  }

  /* ── categories ───────────────────────────────────────────────────────── */

  function categories(opts) {
    var list = get().categories.slice();
    if (opts && opts.activeOnly) list = list.filter(function (c) { return c.active; });
    list.sort(function (a, b) { return (a.sort - b.sort) || a.name.localeCompare(b.name); });
    return list;
  }
  function findCategory(id) { return get().categories.filter(function (c) { return c.id === id; })[0] || null; }
  function upsertCategory(c) {
    var cur = get();
    var list = cur.categories.slice();
    var norm = normCategory(c);
    var i = -1;
    for (var k = 0; k < list.length; k++) if (list[k].id === norm.id) { i = k; break; }
    if (i >= 0) list[i] = norm; else list.push(norm);
    save({ products: cur.products, categories: list });
    return norm;
  }
  function removeCategory(id) {
    var cur = get();
    /* Products keep their data but lose the dangling reference. */
    var prods = cur.products.map(function (p) {
      return p.categoryId === id ? Object.assign({}, p, { categoryId: null }) : p;
    });
    save({ products: prods, categories: cur.categories.filter(function (c) { return c.id !== id; }) });
  }
  function moveCategory(id, dir) {
    var cur = get();
    var list = categories();
    var i = list.findIndex(function (c) { return c.id === id; });
    var j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return false;
    var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    save({ products: cur.products, categories: list.map(function (c, n) { c.sort = n; return c; }) });
    return true;
  }

  /* ── orders ───────────────────────────────────────────────────────────── */

  function readOrders() {
    var raw = readRaw(ORDERS_KEY);
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.orders)) return parsed.orders.map(normOrder);
      } catch (e) { /* corrupt: start clean rather than throw */ }
    }
    return [];
  }
  var orderCache = null;
  function getOrders(force) {
    if (orderCache && !force) return orderCache;
    orderCache = readOrders();
    return orderCache;
  }
  function saveOrders(list) {
    orderCache = list.map(normOrder);
    writeRaw(ORDERS_KEY, JSON.stringify({ version: SCHEMA, updatedAt: new Date().toISOString(), orders: orderCache }));
    if (orderCache.length) writeRaw(LAST_ORDER_KEY, orderCache[0].number);
    emit('orderuk:orders', orderCache);
    return orderCache;
  }

  /* Sequential 6-digit number, skipping any already in use so a lookup can
     never resolve to two different orders. */
  function nextOrderNumber() {
    var taken = {};
    getOrders().forEach(function (o) { taken[String(o.number).toUpperCase()] = true; });
    for (var n = 100000; n < 1000000; n++) {
      var candidate = 'ORD-' + n;
      if (!taken[candidate]) return candidate;
    }
    /* Practically unreachable; fall back to something still unique. */
    return 'ORD-' + Date.now().toString(36).toUpperCase();
  }

  function addOrder(o) {
    var list = getOrders().slice();
    var norm = normOrder(o);
    if (!o || !o.number) norm.number = nextOrderNumber();
    list.unshift(norm);
    saveOrders(list);
    return norm;
  }

  /* Tolerant lookup: accepts the raw number, a '#'-prefixed one, any case, or
     an internal id. Used by track-order.html and the dashboard drawer. */
  function findOrder(key) {
    var k = String(key == null ? '' : key).trim().replace(/^#/, '').toUpperCase();
    if (!k) return null;
    var list = getOrders();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].number).toUpperCase() === k) return list[i];
    }
    for (var j = 0; j < list.length; j++) {
      if (String(list[j].id).toUpperCase() === k) return list[j];
    }
    return null;
  }

  /* Accept an order number, a '#'-prefixed number, any case, or an internal
     id - the same tolerance findOrder offers, so callers that only know the
     number a customer was given can still update the order. */
  function resolveId(key) {
    var o = findOrder(key);
    return o ? o.id : null;
  }

  function lastOrderNumber() {
    var stored = readRaw(LAST_ORDER_KEY);
    if (stored) return stored;
    var list = getOrders();
    return list.length ? list[0].number : null;
  }
  function updateOrder(id, patch) {
    var list = getOrders().slice();
    var rid = resolveId(id);
    var i = list.findIndex(function (o) { return o.id === rid; });
    if (i < 0) return null;
    list[i] = normOrder(Object.assign({}, list[i], patch));
    saveOrders(list);
    return list[i];
  }
  function removeOrder(id) {
    var rid = resolveId(id);
    saveOrders(getOrders().filter(function (o) { return o.id !== rid; }));
  }
  function setOrderStatus(id, status) {
    var rid = resolveId(id);
    var o = getOrders().filter(function (x) { return x.id === rid; })[0];
    if (!o) return null;
    if (ORDER_STATUSES.indexOf(status) < 0 && TERMINAL_STATUSES.indexOf(status) < 0) return null;
    if (TERMINAL_STATUSES.indexOf(o.status) >= 0) return o;      /* terminal is final */
    var history = o.history.concat([{ status: status, at: new Date().toISOString() }]);
    return updateOrder(rid, { status: status, history: history });
  }

  /* ── renderers (markup-compatible with the storefront's own cards) ────── */

  var PLUS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" ' +
    'stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>';

  function starsFor(rating) {
    var full = Math.max(0, Math.min(5, Math.round(num(rating, 4.5))));
    return new Array(5).fill('★').join('').slice(0, 5).replace(/./g, function (c, i) {
      return i < full ? '★' : '☆';
    });
  }

  function menuCardHTML(p) {
    var prod = normProduct(p);
    var priceAttr = attr(JSON.stringify(prod.prices));
    var pills = SIZES.map(function (s) {
      var isMedium = s === 'Medium';
      var cls = isMedium
        ? 'size-pill active border text-[11px] font-semibold px-2.5 py-1 rounded-full'
        : 'size-pill border border-gray-300 text-gray-600 text-[11px] font-semibold px-2.5 py-1 rounded-full';
      /* Only the active pill shows its price, matching the existing markup. */
      var label = isMedium ? s + ' <span class="text-[10px]">' + money(prod.prices[s]) + '</span>' : s;
      return '<button class="' + cls + '" data-size="' + s + '">' + label + '</button>';
    }).join('');

    return '' +
      '<div class="product-card bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden hover:shadow-md transition-shadow cursor-pointer"' +
      ' data-product-link data-product-id="' + attr(prod.id) + '" data-name="' + attr(prod.name) + '" data-prices=\'' + priceAttr + '\'>' +
        '<div class="flex items-start gap-3 p-4">' +
          '<div class="flex-1 min-w-0">' +
            '<div class="flex items-start gap-1.5 mb-1">' +
              '<span class="inline-flex text-[10px] font-bold text-white bg-[#FC8A06] px-1.5 py-0.5 rounded shrink-0">' + starsFor(prod.rating) + '</span>' +
              '<h3 class="text-[#03081D] font-bold text-sm leading-snug">' + esc(prod.name) + '</h3>' +
            '</div>' +
            '<p class="text-gray-500 text-xs leading-relaxed line-clamp-2 mb-3">' + esc(prod.description) + '</p>' +
            '<div class="flex flex-wrap gap-1.5 mb-3">' + pills + '</div>' +
            '<div class="flex items-center gap-2">' +
              '<span class="text-[#FC8A06] font-black text-base price-display">' + money(prod.price) + '</span>' +
              '<button class="add-to-basket bg-[#03081D] hover:bg-[#FC8A06] text-white text-xs font-bold px-4 py-1.5 rounded-full transition-colors flex items-center gap-1.5">' +
                PLUS_ICON + 'Add to basket' +
              '</button>' +
            '</div>' +
          '</div>' +
          '<div class="shrink-0 w-24 h-24 rounded-full overflow-hidden border-4 border-[#FC8A06]/20 shadow-lg">' +
            (prod.image
              ? '<img src="' + attr(prod.image) + '" alt="' + attr(prod.name) + '" class="w-full h-full object-cover" />'
              : '<div class="w-full h-full bg-[#F3F4F6] flex items-center justify-center text-[#03081D]/30 text-2xl font-black">' + esc(prod.name.charAt(0) || '?') + '</div>') +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function categoryCardHTML(c) {
    var cat = normCategory(c);
    return '' +
      '<div class="category-card group cursor-pointer" data-product-link data-product-href="order.html#categories" role="link" tabindex="0">' +
        '<div class="bg-[#FBFBFB] rounded-2xl p-4 text-center shadow-sm hover:shadow-md transition-shadow">' +
          (cat.image
            ? '<img src="' + attr(cat.image) + '" alt="' + attr(cat.name) + '" class="w-24 h-24 rounded-full mx-auto object-cover shadow-sm mb-3" />'
            : '<div class="w-24 h-24 rounded-full mx-auto bg-[#F3F4F6] shadow-sm mb-3 flex items-center justify-center text-[#03081D]/30 text-2xl font-black">' + esc(cat.name.charAt(0) || '?') + '</div>') +
          '<span class="bg-[#03081D] text-white rounded-full py-1.5 px-3 block text-xs font-semibold">' +
            cat.restaurantCount + (cat.restaurantCount === 1 ? ' Restaurant' : ' Restaurants') +
          '</span>' +
        '</div>' +
      '</div>';
  }

  /* ── storefront hydration ─────────────────────────────────────────────── */

  /* Renders saved products into the menu. Returns true when it replaced the
     markup, so the caller knows whether to re-bind. Never runs when the
     catalog is empty — the page keeps its own cards. */
  function hydrateMenu(listEl, opts) {
    if (!listEl) return false;
    var list = products({ activeOnly: !!(opts && opts.includeInactive) ? false : true });
    if (!list.length) return false;
    listEl.innerHTML = list.map(menuCardHTML).join('');
    return true;
  }

  function hydrateCategories(gridEl) {
    if (!gridEl) return false;
    var list = categories({ activeOnly: true });
    if (!list.length) return false;
    gridEl.innerHTML = list.map(categoryCardHTML).join('');
    return true;
  }

  /* ── import / export / reset ──────────────────────────────────────────── */

  function exportJSON() {
    return JSON.stringify({
      version: SCHEMA,
      exportedAt: new Date().toISOString(),
      categories: get().categories,
      products: get().products
    }, null, 2);
  }

  function importJSON(text) {
    var parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.products)) throw new Error('Not a catalog file: missing products[]');
    save({ products: parsed.products, categories: parsed.categories || [] });
    return true;
  }

  function reset() {
    cache = null;
    var fresh = seedFromDOM();
    writeRaw(CATALOG_KEY, JSON.stringify(fresh));
    cache = fresh;
    emit('orderuk:catalog', fresh);
    return fresh;
  }

  /* ── cross-tab sync ───────────────────────────────────────────────────── */

  global.addEventListener('storage', function (e) {
    if (!e.key) return;
    if (e.key === CATALOG_KEY) { cache = null; emit('orderuk:catalog', get(true)); }
    if (e.key === ORDERS_KEY) { orderCache = null; emit('orderuk:orders', getOrders(true)); }
  });

  /* ── export ───────────────────────────────────────────────────────────── */

  global.OrderUKCatalog = {
    SCHEMA: SCHEMA,
    CATALOG_KEY: CATALOG_KEY,
    ORDERS_KEY: ORDERS_KEY,
    LAST_ORDER_KEY: LAST_ORDER_KEY,
    SIZES: SIZES,
    ORDER_STATUSES: ORDER_STATUSES,
    TERMINAL_STATUSES: TERMINAL_STATUSES,
    DELIVERY_FEE: DELIVERY_FEE,
    TAX_RATE: TAX_RATE,
    money: money, group: group, uid: uid, esc: esc,
    normProduct: normProduct, normCategory: normCategory, normOrder: normOrder,
    get: get, save: save, reset: reset,
    products: products, findProduct: findProduct,
    upsertProduct: upsertProduct, removeProduct: removeProduct, moveProduct: moveProduct,
    categories: categories, findCategory: findCategory,
    upsertCategory: upsertCategory, removeCategory: removeCategory, moveCategory: moveCategory,
    getOrders: getOrders, addOrder: addOrder, updateOrder: updateOrder,
    /* Bulk replace, used by the admin sync to load the server's order list. */
    saveOrders: saveOrders,
    findOrder: findOrder, resolveId: resolveId, nextOrderNumber: nextOrderNumber, lastOrderNumber: lastOrderNumber,
    removeOrder: removeOrder, setOrderStatus: setOrderStatus,
    menuCardHTML: menuCardHTML, categoryCardHTML: categoryCardHTML,
    hydrateMenu: hydrateMenu, hydrateCategories: hydrateCategories,
    exportJSON: exportJSON, importJSON: importJSON,
    seedFromDOM: seedFromDOM,
    on: on, off: off
  };
})(typeof window !== 'undefined' ? window : this);

