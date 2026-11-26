/**
 * Order.uk — the bridge between the REST API and the page code.
 *
 * catalog.js is synchronous and paints the pages instantly, but it used to be
 * the only copy of the data. This module makes the API authoritative while
 * keeping those synchronous call sites working: the API is the source of truth,
 * and catalog.js becomes a write-through cache that the existing render code
 * keeps reading from.
 *
 * The rules that keep the two sides honest:
 *  - A sync replaces server-owned records wholesale; it never merges prices.
 *  - Records that exist only locally are kept but flagged `_local: true`, so
 *    checkout can refuse them with an honest message instead of sending the
 *    server an id it has never heard of.
 *  - Every function resolves with a result object and never rejects, so a page
 *    can always decide what to render.
 */
(function (global) {
  'use strict';

  var api = global.OrderUKApi;
  var C = global.OrderUKCatalog;

  function hasApi() { return !!api; }
  function hasCatalog() { return !!C; }

  /* ── promo codes ───────────────────────────────────────────────────────
     Only the CODE is ever stored client-side. The amount is returned by the
     server on every quote, so a stale or edited LocalStorage entry cannot
     change what an order costs — it can only be a code the server re-validates
     anyway. Storing a number here would be storing a price the client invented,
     which is exactly the bug this replaces. */
  var PROMO_KEY = 'order_uk_promo';
  var promoCache = null;

  function readPromo() {
    if (promoCache) return promoCache;
    try {
      var raw = global.localStorage.getItem(PROMO_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.code) return null;
      promoCache = { code: String(parsed.code).toUpperCase() };
      return promoCache;
    } catch (err) {
      return null;
    }
  }

  /** Drops the applied code. Called on cart-empty and after a placed order. */
  function clearPromo() {
    promoCache = null;
    try { global.localStorage.removeItem(PROMO_KEY); } catch (err) { /* private mode */ }
    return null;
  }

  function savePromo(code) {
    promoCache = { code: String(code).toUpperCase() };
    try { global.localStorage.setItem(PROMO_KEY, JSON.stringify(promoCache)); } catch (err) { /* private mode */ }
    api.emit('promo:changed', { code: promoCache.code });
    return promoCache;
  }

  /**
   * Validates a code against the server and, if it qualifies, remembers it.
   *
   * `subtotal` is only used for the server's eligibility check (minimum spend)
   * and to preview the resulting totals. It is not a price the client gets to
   * assert — the quote and the order recompute from the real basket.
   */
  function applyPromo(code, subtotal, options) {
    if (!hasApi()) {
      return Promise.resolve({ ok: false, reason: 'no-api', code: String(code || '') });
    }
    var opts = options || {};
    var requested = String(code || '').trim().toUpperCase();
    if (!requested) {
      clearPromo();
      return Promise.resolve({ ok: false, reason: 'empty', code: '' });
    }

    return api
      .validatePromo({ code: requested, subtotal: subtotal, deliveryType: opts.deliveryType || 'delivery' })
      .then(function (data) {
        if (data && data.valid) savePromo(requested);
        else clearPromo();
        return { ok: !!(data && data.valid), promo: data, code: requested };
      })
      .catch(function (err) {
        clearPromo();
        return { ok: false, reason: 'error', error: err, code: requested };
      });
  }

  /* ── catalog sync ──────────────────────────────────────────────────────
     Pulls products and categories from GET /api/catalog and writes them into
     the local cache in one pass. */
  function syncCatalog(options) {
    if (!hasApi() || !hasCatalog()) {
      return Promise.resolve({ ok: false, offline: true, reason: 'modules-missing' });
    }

    return api
      .getCatalog({ includeInactive: options && options.includeInactive ? 'true' : '' })
      .then(function (data) {
        var serverProducts = (data && data.products) || [];
        var serverCategories = (data && data.categories) || [];
        var serverIds = serverProducts.map(function (p) { return String(p.id); });

        /* Records that exist only on this machine are kept but flagged.
           The distinction matters: a record with NO Mongo id was authored here
           and has never been published, so it must survive. A record that HAS
           a Mongo id but was not returned was deleted on the server, and
           keeping it would leave a ghost row in the dashboard forever, so it
           is dropped. */
        var localOnly = C.products().filter(function (p) {
          return serverIds.indexOf(String(p.id)) === -1 && !isMongoId(p.id);
        }).map(function (p) {
          var copy = {};
          Object.keys(p).forEach(function (k) { copy[k] = p[k]; });
          copy._local = true;
          return copy;
        });

        var dropped = C.products().filter(function (p) {
          return serverIds.indexOf(String(p.id)) === -1 && isMongoId(p.id);
        }).length;

        /* normProduct/normCategory accept the server shape unchanged — both
           use id/name/price/prices/active/featured/sort. */
        var products = serverProducts.concat(localOnly);
        var categories = serverCategories.map(function (c) { return C.normCategory(c); });

        C.save({
          version: C.SCHEMA,
          updatedAt: new Date().toISOString(),
          categories: categories,
          products: products.map(function (p) { return C.normProduct(p); }),
        });

        var result = {
          ok: true,
          offline: false,
          products: serverProducts.length,
          categories: serverCategories.length,
          localOnly: localOnly.length,
          dropped: dropped
        };

        api.emit('catalog:synced', result);
        return result;
      })
      .catch(function (err) {
        var result = {
          ok: false,
          offline: !!(err && err.isNetwork),
          error: err,
          reason: err && err.isNetwork ? 'offline' : 'error',
        };
        api.emit('catalog:sync-failed', result);
        return result;
      });
  }

  /* ── catalog writes ───────────────────────────────────────────────────
     The admin panel edits through the API, then mirrors the confirmed server
     record back into the cache so the table repaints without a refetch. */
  function saveProduct(payload, id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var call = id ? api.updateProduct(id, payload) : api.createProduct(payload);
    return call
      .then(function (saved) {
        if (hasCatalog() && saved) {
          var next = C.normProduct(saved);
          if (id) {
            next.id = String(id);
            C.upsertProduct(next);
          } else {
            C.upsertProduct(next);
          }
        }
        return { ok: true, product: saved };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function removeProduct(id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .deleteProduct(id)
      .then(function (res) {
        /* The API deactivates instead of deleting when orders reference the
           product, and says so in `meta`. */
        var deactivated = !!(res && res.meta && res.meta.deactivated);
        if (hasCatalog()) {
          if (deactivated) {
            var existing = C.findProduct(id);
            if (existing) C.upsertProduct({ id: String(id), active: false });
          } else {
            C.removeProduct(id);
          }
        }
        return { ok: true, deactivated: deactivated, meta: res && res.meta };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function saveCategory(payload, id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var call = id ? api.updateCategory(id, payload) : api.createCategory(payload);
    return call
      .then(function (saved) {
        if (hasCatalog() && saved) C.upsertCategory(C.normCategory(saved));
        return { ok: true, category: saved };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function removeCategory(id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .deleteCategory(id)
      .then(function () {
        if (hasCatalog()) C.removeCategory(id);
        return { ok: true };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /* ── checkout ─────────────────────────────────────────────────────────
     Translates the LocalStorage cart into an API basket. The cart stores
     { id, title, size, price, quantity }; the API wants { menuItem, size,
     quantity, toppings } and prices the lines itself. */

  function isMongoId(v) { return /^[0-9a-f]{24}$/i.test(String(v || '')); }

  /**
   * Splits the cart into what the server can price and what it cannot.
   * Returning both — instead of failing on the first bad line — lets checkout
   * tell the customer exactly which item is the problem.
   *
   * Reads `menuItem` first (the Mongo _id the cart stores) and falls back to
   * `id` for carts written before that field existed. A composite line id like
   * "652f…::Large" is not a Mongo id, so it is rejected — which is correct:
   * the product reference is in `menuItem`, not in the dedupe key.
   */
  function splitCart(items) {
    var sendable = [];
    var blocked = [];

    (items || []).forEach(function (item) {
      var ref = item && (item.menuItem || item.id);
      if (isMongoId(ref)) {
        var line = { menuItem: String(ref), quantity: Math.max(1, Number(item.quantity) || 1) };
        if (item.size) line.size = item.size;
        if (Array.isArray(item.toppings) && item.toppings.length) line.toppings = item.toppings;
        sendable.push(line);
      } else {
        blocked.push(item);
      }
    });

    return { sendable: sendable, blocked: blocked };
  }

  /**
   * Prices a basket on the server.
   * Resolves { ok, pricing, freeDeliveryApplied, shortfall } — never rejects.
   */
  function quoteBasket(items, restaurantId) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var split = splitCart(items);
    if (!split.sendable.length) {
      return Promise.resolve({ ok: false, reason: 'unpublishable', blocked: split.blocked });
    }

    var payload = { items: split.sendable, deliveryType: 'delivery' };
    if (restaurantId) payload.restaurant = restaurantId;

    /* The code travels with the quote so the server prices it against the
       subtotal it just computed, rather than the one the page believes in. */
    var applied = readPromo();
    if (applied) payload.promoCode = applied.code;

    return api
      .quoteOrder(payload)
      .then(function (data) {
        var promo = (data && data.promo) || null;
        /* The server is the only thing that can retire a code. If the code we
           were holding is now the one it rejected (expired, basket under the
           minimum), drop it so the next quote does not keep asking. */
        if (applied && promo && promo.code === applied.code && promo.applied === false) {
          clearPromo();
        }
        return {
          ok: true,
          pricing: data && data.pricing,
          items: (data && data.items) || [],
          promo: promo,
          freeDeliveryApplied: !!(data && data.freeDeliveryApplied),
          metMinimumOrder: !!(data && data.metMinimumOrder),
          minimumOrder: (data && data.minimumOrder) || 0,
          shortfall: (data && data.shortfall) || 0,
        };
      })
      .catch(function (err) {
        return { ok: false, error: err, blocked: split.blocked };
      });
  }

  /**
   * Translates an API order into the shape catalog.js stores.
   *
   * The two shapes genuinely differ — the API nests contact details and calls
   * the number `orderNumber` — so mapping has to be explicit. Getting this
   * wrong is not cosmetic: an unmapped mirror would show a random order number
   * and a locally recomputed total that the customer was never charged.
   */
  function toCacheOrder(order) {
    if (!order) return null;
    var contact = order.contact || {};
    var pricing = order.pricing || {};

    return {
      id: order.id ? String(order.id) : String(order._id || ''),
      number: order.orderNumber || order.number || '',
      customer: contact.name || order.customer || 'Guest',
      phone: contact.phone || order.phone || '',
      email: contact.email || order.email || '',
      /* The public tracker only ever exposes the sector. */
      sector: order.sector || (order.deliveryAddress && order.deliveryAddress.sector) || '',
      address: '',
      payment: (order.payment && order.payment.method) === 'card' ? 'Card Payment' : 'Cash on Delivery',
      status: order.status || 'Order Placed',
      notes: order.notes || '',
      items: (order.items || []).map(function (i) {
        return {
          name: i.name || 'Item',
          qty: Math.max(1, Number(i.quantity || i.qty) || 1),
          price: Math.max(0, Number(i.unitPrice != null ? i.unitPrice : i.price) || 0)
        };
      }),
      subtotal: pricing.subtotal,
      deliveryFee: pricing.deliveryFee,
      tax: pricing.tax,
      total: pricing.total,
      createdAt: order.placedAt || order.createdAt || new Date().toISOString()
    };
  }

  /**
   * Places an order. The server owns the number, the totals and the status, so
   * nothing the browser computed is sent along.
   */
  function placeOrder(options) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });

    var opts = options || {};
    var split = splitCart(opts.items);
    if (!split.sendable.length) {
      return Promise.resolve({ ok: false, reason: 'unpublishable', blocked: split.blocked });
    }

    var payload = {
      items: split.sendable,
      deliveryType: opts.deliveryType || 'delivery',
      deliveryAddress: opts.address || {},
      contact: opts.contact || {},
    };
    if (opts.payment) payload.payment = opts.payment;
    if (opts.restaurant) payload.restaurant = opts.restaurant;
    if (opts.notes) payload.notes = opts.notes;
    /* Name only — the server resolves the value from the basket it prices. */
    var applied = opts.promoCode || readPromo();
    if (applied && applied.code) payload.promoCode = applied.code;

    return api
      .createOrder(payload)
      .then(function (order) {
        /* Mirror into the local order cache so the admin dashboard and the
           tracking page have something to show on the very next tick. */
        if (hasCatalog() && order) C.addOrder(toCacheOrder(order));
        /* One code per order: a used code is spent, and leaving it behind would
           silently discount the next basket. */
        clearPromo();
        api.emit('order:placed', { order: order });
        return { ok: true, order: order };
      })
      .catch(function (err) { return { ok: false, error: err, blocked: split.blocked }; });
  }

  /* ── tracking ─────────────────────────────────────────────────────────
     Polls the API while a tracking page is open, and stops as soon as the
     order reaches a terminal status. */
  function trackOrder(orderNumber) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .trackOrder(orderNumber)
      .then(function (data) { return { ok: true, order: data }; })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  var TERMINAL = { Delivered: 1, Cancelled: 1, Refunded: 1 };

  function startTracking(orderNumber, handlers) {
    var h = handlers || {};
    var stopped = false;
    var timer = null;
    var attempts = 0;
    var MAX_ATTEMPTS = 60;

    function finish() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (typeof h.onStop === 'function') h.onStop();
    }

    function schedule(ms) {
      if (stopped) return;
      timer = setTimeout(poll, ms);
    }

    function poll() {
      if (stopped) return;
      attempts += 1;
      trackOrder(orderNumber).then(function (res) {
        if (stopped) return;
        if (res.ok) {
          var order = res.order || {};
          if (typeof h.onUpdate === 'function') h.onUpdate(order);
          if (TERMINAL[order.status]) return finish();
        } else if (typeof h.onError === 'function') {
          h.onError(res.error);
        }
        if (attempts >= MAX_ATTEMPTS) return finish();
        /* Back off gently, capped, so a long-running order is not polled flat
           out for the whole session. */
        schedule(Math.min(20000, 4000 + attempts * 500));
      });
    }

    poll();
    return { stop: finish, isStopped: function () { return stopped; } };
  }

  /* ── session ─────────────────────────────────────────────────────────
     The admin panel needs to know the caller's role, which only the server
     can answer. Cached briefly so route guards do not re-fetch on every
     navigation. */
  var sessionCache = { user: null, at: 0, ttl: 30000 };

  function currentUser(options) {
    if (!hasApi()) return Promise.resolve(null);
    if (!api.isAuthenticated()) {
      sessionCache = { user: null, at: 0, ttl: 30000 };
      return Promise.resolve(null);
    }
    if (!options || !options.force) {
      var age = Date.now() - sessionCache.at;
      if (sessionCache.user && age < sessionCache.ttl) return Promise.resolve(sessionCache.user);
    }
    return api
      .me()
      .then(function (data) {
        /* GET /auth/me answers { user: {...} }; login answers { user, token }.
           Everything downstream wants the user, so unwrap defensively — using
           the envelope directly made user.role undefined and isAdmin() always
           false, which is how a non-admin could slip through a route guard. */
        var user = (data && data.user) || data || null;
        sessionCache = { user: user, at: Date.now(), ttl: 30000 };
        api.emit('auth:user', { user: user });
        return user;
      })
      .catch(function () {
        sessionCache = { user: null, at: 0, ttl: 30000 };
        return null;
      });
  }

  function clearSession() { sessionCache = { user: null, at: 0, ttl: 30000 }; }

  function isAdmin(user) {
    var u = user || sessionCache.user;
    return !!(u && u.role === 'admin');
  }

  /* ── bootstrap ────────────────────────────────────────────────────────
     One place that decides, on page load, whether this visit is live or
     cached: probe the API, pull the catalog down, then hand control back to
     the page's existing re-render hook.

     Pages expose their own re-paint functions (OrderUKHydrateMenu,
     OrderUKHydrateCategories) and their own card binder, so the storefront
     never has to know the API exists — it just gets called again with
     fresher data. If the API is down nothing is called and the page keeps
     whatever catalog.js already had, which is the whole point of the cache. */
  var readyPromise = null;

  function repaint() {
    /* Menu first: the binder tags the cards the menu just wrote. */
    try { if (typeof global.OrderUKHydrateMenu === 'function') global.OrderUKHydrateMenu(); } catch (e) {}
    try { if (typeof global.OrderUKHydrateCategories === 'function') global.OrderUKHydrateCategories(); } catch (e) {}
    try {
      if (typeof global.OrderUKBindProductCards === 'function') {
        global.OrderUKBindProductCards(global.document);
      }
    } catch (e) {}
    try { if (global.OrderUKCart && typeof global.OrderUKCart.render === 'function') global.OrderUKCart.render(); } catch (e) {}
    try { if (global.OrderUKAdmin && typeof global.OrderUKAdmin.render === 'function') global.OrderUKAdmin.render(); } catch (e) {}
  }

  function bootstrap(options) {
    if (readyPromise) return readyPromise;
    var opts = options || {};

    if (!hasApi()) {
      readyPromise = Promise.resolve({ ok: false, reason: 'no-api' });
      return readyPromise;
    }

    readyPromise = api
      .probe()
      .then(function (online) {
        if (!online) {
          var offline = { ok: false, offline: true, reason: 'unreachable' };
          api.emit('api:offline', offline);
          return offline;
        }
        return syncCatalog({ includeInactive: opts.includeInactive }).then(function (res) {
          if (res.ok) repaint();
          return res;
        });
      })
      .catch(function (err) {
        var res = { ok: false, offline: !!(err && err.isNetwork), error: err };
        api.emit('api:offline', res);
        return res;
      });

    return readyPromise;
  }

  /* Run as soon as the DOM can be painted. Pages still hold their static
     markup at this point, so the first frame never waits on the network.

     The admin panel opts out: it needs inactive products, and it must sync
     only after an admin session is confirmed, so it calls bootstrap() itself. */
  if (global.document && !global.ORDERUK_NO_AUTOBOOT) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', function () { bootstrap(); });
    } else {
      bootstrap();
    }
  }

  /* ── admin ───────────────────────────────────────────────────────────
     The dashboard's writes all go through the API and are mirrored back into
     the cache, so the table repaints from the server's confirmed record rather
     than from whatever the form assumed it saved. */

  /**
   * Reorders by swapping `sortOrder` with a neighbour, then tells the server.
   *
   * Only published products are sent. A record that exists solely on this
   * machine has no _id, and handing one to Mongo's findByIdAndUpdate throws a
   * CastError that would fail the whole reorder — so the local drafts keep
   * their own sort values and the published ones are permuted among themselves.
   */
  function moveProduct(id, dir) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var list = hasCatalog() ? C.products({ activeOnly: false }) : [];
    var idx = list.findIndex(function (p) { return String(p.id) === String(id); });
    var swapWith = dir < 0 ? idx - 1 : idx + 1;
    if (idx === -1 || swapWith < 0 || swapWith >= list.length) {
      return Promise.resolve({ ok: false, reason: 'at-boundary' });
    }

    /* Optimistic local swap so the table responds immediately. */
    var tmp = list[idx];
    list[idx] = list[swapWith];
    list[swapWith] = tmp;
    if (hasCatalog()) {
      list.forEach(function (p, i) { C.upsertProduct({ id: p.id, sort: i }); });
    }

    var ids = list.map(function (p) { return String(p.id); }).filter(isMongoId);
    if (ids.length < 2) return Promise.resolve({ ok: false, reason: 'nothing-published' });

    return api
      .reorderProducts(ids)
      .then(function (res) {
        var missing = (res && res.meta && res.meta.missing) || [];
        if (missing.length) {
          /* The cache was stale: it offered ids the database does not have.
             Force a resync so the table matches reality, and say so rather
             than pretending the whole reorder landed. */
          if (hasCatalog()) {
            var kept = C.products({ activeOnly: false }).filter(function (p) {
              return missing.indexOf(String(p.id)) === -1;
            });
            C.save({
              version: C.SCHEMA,
              updatedAt: new Date().toISOString(),
              categories: C.categories({ activeOnly: false }),
              products: kept
            });
          }
          return { ok: false, reason: 'stale-ids', missing: missing, ids: ids };
        }
        return { ok: true, ids: ids };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function moveCategory(id, dir) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var list = hasCatalog() ? C.categories({ activeOnly: false }) : [];
    var idx = list.findIndex(function (c) { return String(c.id) === String(id); });
    var swapWith = dir < 0 ? idx - 1 : idx + 1;
    if (idx === -1 || swapWith < 0 || swapWith >= list.length) {
      return Promise.resolve({ ok: false, reason: 'at-boundary' });
    }

    var tmp = list[idx];
    list[idx] = list[swapWith];
    list[swapWith] = tmp;
    if (hasCatalog()) {
      list.forEach(function (c, i) { C.upsertCategory({ id: c.id, sort: i }); });
    }

    var ids = list.map(function (c) { return String(c.id); }).filter(isMongoId);
    if (ids.length < 2) return Promise.resolve({ ok: false, reason: 'nothing-published' });

    return api
      .reorderCategories(ids)
      .then(function (res) {
        var missing = (res && res.meta && res.meta.missing) || [];
        if (missing.length) return { ok: false, reason: 'stale-ids', missing: missing, ids: ids };
        return { ok: true, ids: ids };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /**
   * Loads everything the dashboard shows in one pass and writes it into the
   * cache. `includeInactive` matters here: the dashboard has to display
   * deactivated products, which the public catalog endpoint hides.
   */
  function adminLoad() {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    if (!api.isAuthenticated()) {
      return Promise.resolve({ ok: false, reason: 'unauthenticated' });
    }

    return Promise.all([
      api.adminStats().catch(function () { return null; }),
      api.adminListOrders({ limit: 200 }).catch(function () { return null; }),
      api.getCatalog({ includeInactive: 'true' }).catch(function () { return null; })
    ]).then(function (parts) {
      var stats = parts[0];
      var ordersResp = parts[1];
      var catalogResp = parts[2];

      if (hasCatalog() && catalogResp) {
        C.save({
          version: C.SCHEMA,
          updatedAt: new Date().toISOString(),
          categories: (catalogResp.categories || []).map(function (c) { return C.normCategory(c); }),
          products: (catalogResp.products || []).map(function (p) { return C.normProduct(p); })
        });
      }

      if (hasCatalog() && ordersResp) {
        var list = Array.isArray(ordersResp) ? ordersResp : (ordersResp.data || []);
        C.saveOrders(list.map(function (o) { return toCacheOrder(o) || o; }));
      }

      var result = {
        ok: !!ordersResp || !!catalogResp,
        stats: stats,
        orders: ordersResp,
        catalog: catalogResp,
        unauthenticated: !api.isAuthenticated()
      };
      api.emit('admin:loaded', result);
      return result;
    });
  }

  /** Advances an order's status on the server and mirrors the result. */
  function adminSetStatus(id, status, note) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .adminSetOrderStatus(id, status, note)
      .then(function (order) {
        if (hasCatalog() && order) {
          var mapped = toCacheOrder(order);
          if (C.findOrder(id)) C.updateOrder(id, mapped);
          else C.addOrder(mapped);
        }
        api.emit('order:status', { id: id, status: status, order: order });
        return { ok: true, order: order };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function adminDeleteOrder(id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .adminDeleteOrder(id)
      .then(function () {
        if (hasCatalog()) C.removeOrder(id);
        api.emit('order:deleted', { id: id });
        return { ok: true };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /**
   * Edits an order's contact, address, notes or payment method.
   *
   * Deliberately does not touch the items or the pricing. An order is a
   * financial record: a corrected phone number is a fix, whereas editing a
   * price after the fact is a way to change what a customer was charged. The
   * server enforces the same boundary.
   */
  function adminUpdateOrder(id, patch) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .adminUpdateOrder(id, patch)
      .then(function (order) {
        if (hasCatalog() && order) C.updateOrder(toCacheOrder(order));
        api.emit('order:updated', { order: order });
        return { ok: true, order: order };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /** Creates an order on behalf of a customer (phone/desk order). */
  function adminCreateOrder(payload) {    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .adminCreateOrder(payload)
      .then(function (order) {
        if (hasCatalog() && order) C.addOrder(toCacheOrder(order));
        api.emit('order:placed', { order: order, viaAdmin: true });
        return { ok: true, order: order };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /* ── settings ───────────────────────────────────────────────────────────
     Cached with a short TTL rather than read on every page. Settings change
     rarely, but a storefront that shows a stale delivery fee for a whole
     session is worse than one that re-checks occasionally. */
  var SETTINGS_KEY = 'order_uk_settings';
  var settingsCache = null;
  var settingsAt = 0;
  var SETTINGS_TTL = 60000;

  function readSettingsCached() {
    if (settingsCache && Date.now() - settingsAt < SETTINGS_TTL) return settingsCache;
    try {
      var raw = global.localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        settingsCache = JSON.parse(raw);
        settingsAt = Date.now();
        return settingsCache;
      }
    } catch (err) { /* private mode or corrupt value; fall through to the API */ }
    return null;
  }

  function cacheSettings(s) {
    settingsCache = s;
    settingsAt = Date.now();
    try { global.localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (err) { /* private mode */ }
    api.emit('settings:changed', { settings: s });
    return s;
  }

  /**
   * The site-wide configuration every page needs.
   *
   * Resolves from cache immediately when the API is unreachable, which is what
   * lets a storefront render an honest total while offline. The values are
   * display-only hints: the server reprices every basket, so a stale fee here
   * cannot produce a wrong charge — only a wrong number on screen, which is
   * why the fallback is the last known good value rather than a guess.
   */
  function getSettings(options) {
    var cached = readSettingsCached();
    if (!hasApi()) return Promise.resolve({ ok: !!cached, settings: cached, reason: 'no-api' });

    return api
      .getSettings()
      .then(function (s) { return { ok: true, settings: cacheSettings(s) }; })
      .catch(function (err) {
        return cached
          ? { ok: true, settings: cached, stale: true }
          : { ok: false, error: err, settings: null };
      });
  }

  /** Forces a fresh read, e.g. right after an admin saves. */
  function refreshSettings() {
    settingsAt = 0;
    return getSettings();
  }

  /**
   * Unwraps whatever a transport call resolved with.
   *
   * api.js deliberately mixes two conventions: `request()` hands back the
   * already-unwrapped `data` for reads, while `rawRequest()` hands back the full
   * `{ success, data }` envelope. Callers here should not have to care which
   * one a given endpoint used, so everything is funnelled through this.
   */
  function payload(res) {
    if (res && typeof res === 'object' && 'success' in res && 'data' in res) return res.data;
    return res;
  }

  function updateSettings(patch) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .updateSettings(patch)
      .then(function (res) {
        /* The cache has to be dropped here, not left to expire. An admin who
           just saved a delivery fee should not watch the storefront keep
           quoting the old one for the next minute. */
        const saved = payload(res);
        if (saved) cacheSettings(saved);
        return { ok: true, settings: saved, rejected: (saved && saved.rejected) || [], message: (res && res.message) || (saved && saved.message) };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /* ── CMS ────────────────────────────────────────────────────────────────
     Thin, deliberately. These are admin screens, not the storefront's hot
     path, so the value added here is the never-reject contract and the cache
     invalidation — not extra behaviour. */

  function adminCall(fn) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    if (!api.isAuthenticated()) return Promise.resolve({ ok: false, reason: 'unauthenticated' });
    return Promise.resolve()
      .then(fn)
      .then(function (res) { return { ok: true, data: payload(res), meta: res && res.meta }; })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  /**
   * Re-pulls the catalog after a content change so the local cache and the
   * server cannot drift. The individual save functions already mirror their own
   * response, so this is belt-and-braces for changes made on another screen or
   * another browser.
   */
  function invalidateCatalog() {
    if (!hasApi()) return Promise.resolve(null);
    return syncCatalog().catch(function () { return null; });
  }

  function adminContent() { return adminCall(function () { return api.adminContent(); }); }

  /** The full settings document for the dashboard, including the preview. */
  function adminSettings() { return adminCall(function () { return api.getAdminSettings(); }); }

  function adminResetSettings() {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .resetSettings()
      .then(function (res) {
        const restored = payload(res);
        /* Re-seed the cache with the defaults rather than just expiring it, so
           an open tab sees the reset immediately. */
        if (restored) cacheSettings(restored);
        return { ok: true, settings: restored };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }
  function adminListUsers(params) { return adminCall(function () { return api.adminListUsers(params); }); }
  function adminListMedia(params) { return adminCall(function () { return api.adminListMedia(params); }); }
  function adminListAudit(params) { return adminCall(function () { return api.adminListAudit(params); }); }

  function adminUpdateUser(id, patch) {
    return adminCall(function () { return api.adminUpdateUser(id, patch); });
  }
  function adminDeleteUser(id) { return adminCall(function () { return api.adminDeleteUser(id); }); }

  function adminUpdateMedia(id, patch) { return adminCall(function () { return api.adminUpdateMedia(id, patch); }); }

  function adminDeleteMedia(id, force) {
    return adminCall(function () { return api.adminDeleteMedia(id, force); });
  }

  function adminRefreshMediaUsage() {
    return adminCall(function () { return api.adminRefreshMediaUsage(); });
  }

  /**
   * Uploads an image. Progress is reported because a 5 MB file on a slow
   * connection is a spinner with no meaning otherwise — XHR is used only
   * because fetch still cannot report upload progress.
   */
  function adminUploadMedia(file, fields, onProgress) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    if (!api.isAuthenticated()) return Promise.resolve({ ok: false, reason: 'unauthenticated' });
    if (typeof XMLHttpRequest === 'undefined') {
      return api.adminUploadMedia(file, fields).then(function (res) { return { ok: true, data: res }; })
        .catch(function (err) { return { ok: false, error: err }; });
    }

    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      var form = new FormData();
      form.append('file', file, file.name);
      if (fields) {
        Object.keys(fields).forEach(function (k) {
          if (fields[k] !== undefined && fields[k] !== null) form.append(k, String(fields[k]));
        });
      }

      xhr.open('POST', api.getBase() + '/admin/media', true);
      var token = api.getToken();
      if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('Accept', 'application/json');

      if (typeof onProgress === 'function' && xhr.upload) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
        };
      }

      xhr.onload = function () {
        var body = null;
        try { body = JSON.parse(xhr.responseText); } catch (err) { body = { message: xhr.responseText }; }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({ ok: true, data: body.data });
        } else {
          var message = (body && body.message) || 'Upload failed';
          var ErrorCtor = global.OrderUKApiError || Error;
          resolve({
            ok: false,
            error: new ErrorCtor(message, { status: xhr.status, payload: body }),
          });
        }
      };
      xhr.onerror = function () { resolve({ ok: false, error: new Error('Network error during upload') }); };
      xhr.ontimeout = function () { resolve({ ok: false, error: new Error('The upload timed out') }); };
      xhr.send(form);
    });
  }

  function saveRestaurant(payload, id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    var call = id ? api.updateRestaurant(id, payload) : api.createRestaurant(payload);
    return call
      .then(function (restaurant) {
        invalidateCatalog();
        api.emit('restaurant:changed', { restaurant: restaurant, created: !id });
        return { ok: true, restaurant: restaurant };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  function removeRestaurant(id) {
    if (!hasApi()) return Promise.resolve({ ok: false, reason: 'no-api' });
    return api
      .deleteRestaurant(id)
      .then(function () {
        invalidateCatalog();
        api.emit('restaurant:changed', { id: id, deleted: true });
        return { ok: true };
      })
      .catch(function (err) { return { ok: false, error: err }; });
  }

  global.OrderUKData = {
    syncCatalog: syncCatalog,
    saveProduct: saveProduct,
    removeProduct: removeProduct,
    saveCategory: saveCategory,
    removeCategory: removeCategory,
    quoteBasket: quoteBasket,
    placeOrder: placeOrder,
    splitCart: splitCart,
    toCacheOrder: toCacheOrder,
    isMongoId: isMongoId,
    /* promo */
    applyPromo: applyPromo,
    getPromo: readPromo,
    clearPromo: clearPromo,
    trackOrder: trackOrder,
    startTracking: startTracking,
    currentUser: currentUser,
    clearSession: clearSession,
    isAdmin: isAdmin,
    /* admin */
    adminLoad: adminLoad,
    adminSetStatus: adminSetStatus,
    adminDeleteOrder: adminDeleteOrder,
    adminCreateOrder: adminCreateOrder,
    adminUpdateOrder: adminUpdateOrder,
    /* CMS */
    adminContent: adminContent,
    adminSettings: adminSettings,
    adminResetSettings: adminResetSettings,
    adminListUsers: adminListUsers,
    adminUpdateUser: adminUpdateUser,
    adminDeleteUser: adminDeleteUser,
    adminListAudit: adminListAudit,
    adminListMedia: adminListMedia,
    adminUploadMedia: adminUploadMedia,
    adminUpdateMedia: adminUpdateMedia,
    adminDeleteMedia: adminDeleteMedia,
    adminRefreshMediaUsage: adminRefreshMediaUsage,
    saveRestaurant: saveRestaurant,
    removeRestaurant: removeRestaurant,
    /* settings */
    getSettings: getSettings,
    refreshSettings: refreshSettings,
    updateSettings: updateSettings,
    moveProduct: moveProduct,
    moveCategory: moveCategory,
    /* bootstrap */
    bootstrap: bootstrap,
    ready: function () { return readyPromise || bootstrap(); },
    repaint: repaint,
  };
})(typeof window !== 'undefined' ? window : this);
