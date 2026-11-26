/**
 * Order.uk — shared REST client for the storefront and the admin panel.
 *
 * The browser used to keep its catalog, accounts and orders in LocalStorage,
 * which meant two browsers could never agree and a refresh lost anything not
 * mirrored. This module makes the Express API the source of truth while
 * keeping the pages responsive: every call here is asynchronous, and the
 * existing synchronous render code keeps reading from catalog.js, which is now
 * a write-through cache rather than the authority.
 *
 * Design rules
 *  - Never throw synchronously. Every method returns a promise, so a dead API
 *    degrades to "the page still renders from cache" instead of a blank screen.
 *  - One place that knows the base URL, the token and how an error looks.
 *  - `OrderUKApi.usingApi` tells pages whether the backend answered at all, so
 *    they can show an offline banner rather than pretending to have saved.
 *
 * Base URL resolution, highest priority first:
 *   1. window.ORDERUK_API_BASE           (inline script before this file)
 *   2. <meta name="orderuk-api" content>  (per-deployment, no JS needed)
 *   3. localStorage 'orderuk_api_base'    (developer override, survives reloads)
 *   4. same origin, when the page is served by the API itself
 *   5. http://localhost:5000/api          (separate static server, the default)
 */
(function (global) {
  'use strict';

  var TOKEN_KEY = 'order_uk_token';
  var BASE_KEY = 'orderuk_api_base';
  var DEFAULT_BASE = 'http://localhost:5000/api';
  var DEFAULT_TIMEOUT = 12000;

  /* ── error type ─────────────────────────────────────────────────────────
     One error shape for every failure, so callers branch on flags instead of
     re-deriving what went wrong from a message string. */
  function ApiError(message, options) {
    var opts = options || {};
    this.name = 'ApiError';
    this.message = message || 'Something went wrong';
    this.status = opts.status || 0;
    this.code = opts.code || null;
    this.errors = opts.errors || null;
    this.payload = opts.payload || null;
    this.url = opts.url || '';

    /* Classification flags — the reason these exist. */
    this.isNetwork = !!opts.isNetwork;
    this.isTimeout = !!opts.isTimeout;
    this.isAbort = !!opts.isAbort;
    this.isAuth = this.status === 401 || this.status === 403;
    this.isNotFound = this.status === 404;
    this.isConflict = this.status === 409;
    this.isValidation = this.status === 400 || this.status === 422;
    if (Error.captureStackTrace) Error.captureStackTrace(this, ApiError);
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  /* ── storage (never throws; private mode and full quota both happen) ──── */
  function ls() {
    try { return global.localStorage; } catch (e) { return null; }
  }
  function lsGet(key) {
    try { return (ls() || {}).getItem ? ls().getItem(key) : null; } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { var s = ls(); if (s) s.setItem(key, value); } catch (e) {}
  }
  function lsDel(key) {
    try { var s = ls(); if (s) s.removeItem(key); } catch (e) {}
  }

  /* ── token ─────────────────────────────────────────────────────────────
     Mirrored in memory so reads never touch storage in the request path, and
     mirrored into LocalStorage so a second tab picks the session up via the
     native `storage` event. */
  var memoryToken = lsGet(TOKEN_KEY) || '';

  function getToken() { return memoryToken || ''; }
  function setToken(token) {
    memoryToken = token || '';
    if (memoryToken) lsSet(TOKEN_KEY, memoryToken);
    else lsDel(TOKEN_KEY);
    emit('auth:token', { token: memoryToken });
  }
  function clearToken() { setToken(''); }

  /* ── base URL ─────────────────────────────────────────────────────────── */
  function metaBase() {
    try {
      var m = global.document && global.document.querySelector('meta[name="orderuk-api"]');
      return (m && m.getAttribute('content')) || '';
    } catch (e) { return ''; }
  }

  function trimSlash(url) { return String(url || '').replace(/\/+$/, ''); }

  function detectBase() {
    var configured =
      (global.ORDERUK_API_BASE && String(global.ORDERUK_API_BASE)) ||
      metaBase() ||
      lsGet(BASE_KEY) ||
      '';

    if (configured) return trimSlash(configured);

    /* Served by the API itself? Then the paths already line up. */
    try {
      if (global.location && global.location.origin) {
        if (/(^|:)(5000)$/.test(global.location.port)) return trimSlash(global.location.origin) + '/api';
      }
    } catch (e) {}

    return trimSlash(DEFAULT_BASE);
  }

  var baseUrl = detectBase();

  function getBase() { return baseUrl; }

  /* Lets a developer repoint a deployed build at another host without a
     rebuild, and gives the admin panel a way to be told where the API lives. */
  function setBase(url) {
    baseUrl = trimSlash(url);
    if (baseUrl) lsSet(BASE_KEY, baseUrl);
    else lsDel(BASE_KEY);
    resetAvailability();
    emit('api:base', { base: baseUrl });
    return baseUrl;
  }

  /* ── events ───────────────────────────────────────────────────────────── */
  var listeners = {};
  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function off() { off(evt, fn); };
  }
  function off(evt, fn) {
    var list = listeners[evt] || [];
    var i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
  }
  function emit(evt, payload) {
    (listeners[evt] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { /* a bad listener must not break the app */ }
    });
    try {
      global.dispatchEvent(new CustomEvent(evt, { detail: payload }));
    } catch (e) {}
  }

  /* ── availability ─────────────────────────────────────────────────────
     A single cached probe. Pages ask `usingApi` to decide between live data
     and cache, and we do not want one probe per page section. */
  var availability = { checked: false, online: false };
  function resetAvailability() { availability = { checked: false, online: false }; }

  /**
   * Resolves true when the API answered, false when it is unreachable.
   * Never rejects: an unreachable API is a state, not an exception.
   */
  function probe() {
    return rawRequest('/health', { method: 'GET', auth: false, timeout: 4000 })
      .then(function () { availability = { checked: true, online: true }; return true; })
      .catch(function () { availability = { checked: true, online: false }; return false; });
  }

  function usingApi() { return availability.checked && availability.online; }
  function isKnownOffline() { return availability.checked && !availability.online; }

  /* ── core request ─────────────────────────────────────────────────────
     rawRequest is the single fetch call site. It resolves the parsed body or
     rejects with an ApiError, and it is the only place that knows about HTTP. */
  function rawRequest(path, options) {
    var opts = options || {};
    var url = path.charAt(0) === 'http' ? path : baseUrl + path;
    var method = (opts.method || 'GET').toUpperCase();
    var timeout = opts.timeout || DEFAULT_TIMEOUT;

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var timedOut = false;

    if (controller) {
      timer = setTimeout(function () { timedOut = true; controller.abort(); }, timeout);
      if (opts.signal) {
        /* Respect a caller-supplied signal (e.g. a superseded search). */
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener('abort', function () { controller.abort() });
      }
    }

    var headers = { Accept: 'application/json' };
    var hasBody = opts.body !== undefined && opts.body !== null;

    /* FormData must go to fetch untouched. Stringifying it would send the text
       "[object FormData]" and, worse, forcing Content-Type: application/json
       would strip the multipart boundary the server needs to parse the file.
       fetch sets the correct header itself once we stay out of the way. */
    var isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    if (hasBody && !isForm) headers['Content-Type'] = 'application/json';
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (k) {
        if (opts.headers[k] === null) delete headers[k];
        else headers[k] = opts.headers[k];
      });
    }

    if (opts.auth !== false) {
      var token = getToken();
      if (token) headers.Authorization = 'Bearer ' + token;
    }

    return fetch(url, {
      method: method,
      headers: headers,
      body: hasBody ? (isForm ? opts.body : JSON.stringify(opts.body)) : undefined,
      signal: controller ? controller.signal : undefined,
      credentials: 'include',
      mode: 'cors',
    })
      .then(function (res) {
        if (timer) clearTimeout(timer);
        return res.text().then(function (text) {
          var body = null;
          if (text) {
            try { body = JSON.parse(text); } catch (e) { body = { message: text }; }
          }
          if (res.ok) return body === null ? { success: true } : body;

          /* A 401 means the stored token is dead; drop it so the UI can react
             to `auth:token` and stop sending a credential that cannot work. */
          if (res.status === 401) clearToken();

          throw new ApiError(
            (body && (body.message || body.error)) || 'Request failed (' + res.status + ')',
            {
              status: res.status,
              code: (body && body.code) || null,
              errors: (body && body.errors) || null,
              payload: body,
              url: url,
            }
          );
        });
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        if (err instanceof ApiError) throw err;

        if (timedOut) {
          throw new ApiError('The server took too long to respond.', { isTimeout: true, url: url });
        }
        if (err && err.name === 'AbortError') {
          throw new ApiError('Request cancelled.', { isAbort: true, url: url });
        }
        /* fetch only rejects like this when the network itself failed:
           server down, wrong port, blocked by CORS, DNS failure, offline. */
        throw new ApiError('Cannot reach the Order.uk server.', { isNetwork: true, url: url });
      });
  }

  /** rawRequest, but unpacking the { success, data } envelope. */
  function request(path, options) {
    return rawRequest(path, options).then(function (body) {
      if (body && typeof body === 'object' && 'success' in body && 'data' in body) return body.data;
      return body;
    });
  }

  function query(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === '') return;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  /* ── auth ─────────────────────────────────────────────────────────────── */
  function register(payload) {
    return request('/auth/register', { method: 'POST', body: payload, auth: false }).then(function (data) {
      if (data && data.token) setToken(data.token);
      return data;
    });
  }

  /* Accepts email *or* phone in `identifier`, which is what the sign-in form
     collects. */
  function login(identifier, password, extra) {
    var body = { password: password };
    var id = String(identifier || '').trim();
    if (id.indexOf('@') !== -1) body.email = id;
    else body.phone = id;
    Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });

    return request('/auth/login', { method: 'POST', body: body, auth: false }).then(function (data) {
      if (data && data.token) setToken(data.token);
      return data;
    });
  }

  function me() { return request('/auth/me', { method: 'GET' }); }

  function updateMe(patch) { return request('/auth/me', { method: 'PATCH', body: patch }); }

  function logout() {
    /* Best effort: revoke server-side, but never let a failed call strand the
       user in a signed-in UI state. */
    return request('/auth/logout', { method: 'POST' })
      .catch(function () { return null; })
      .then(function () { clearToken(); return true; });
  }

  function isAuthenticated() { return !!getToken(); }

  /* ── catalog (public reads, admin writes) ─────────────────────────────── */
  function getCatalog(options) {
    return request('/catalog' + query(options || {}), { method: 'GET', auth: false });
  }
  function listProducts(params) { return request('/catalog/products' + query(params), { method: 'GET', auth: false }); }
  function getProduct(idOrSlug) { return request('/catalog/products/' + encodeURIComponent(idOrSlug), { method: 'GET', auth: false }); }
  function listCategories(params) { return request('/catalog/categories' + query(params), { method: 'GET', auth: false }); }

  function createProduct(payload) { return request('/catalog/products', { method: 'POST', body: payload }); }
  function updateProduct(id, patch) { return request('/catalog/products/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function deleteProduct(id) { return rawRequest('/catalog/products/' + encodeURIComponent(id), { method: 'DELETE' }); }
  function reorderProducts(ids) { return rawRequest('/catalog/products/reorder', { method: 'POST', body: { ids: ids } }); }

  function createCategory(payload) { return request('/catalog/categories', { method: 'POST', body: payload }); }
  function updateCategory(id, patch) { return request('/catalog/categories/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function deleteCategory(id) { return rawRequest('/catalog/categories/' + encodeURIComponent(id), { method: 'DELETE' }); }
  function reorderCategories(ids) { return rawRequest('/catalog/categories/reorder', { method: 'POST', body: { ids: ids } }); }

  /* ── orders ───────────────────────────────────────────────────────────── */
  /* Sends menuItem (Mongo id or slug) + size/toppings only: the server prices
     the basket from the database and ignores any client-supplied amount. */
  function quoteOrder(payload) { return request('/orders/quote', { method: 'POST', body: payload, auth: false }); }
  function createOrder(payload) { return request('/orders', { method: 'POST', body: payload }); }
  function trackOrder(orderNumber) {
    return request('/orders/track/' + encodeURIComponent(String(orderNumber || '').replace(/^#/, '')), {
      method: 'GET',
      auth: false,
    });
  }
  function myOrders(params) { return request('/orders' + query(params), { method: 'GET' }); }
  function getOrder(id) { return request('/orders/' + encodeURIComponent(id), { method: 'GET' }); }
  function cancelOrder(id) { return request('/orders/' + encodeURIComponent(id) + '/cancel', { method: 'PATCH' }); }

  /* ── promo ────────────────────────────────────────────────────────────── */
  /* Public: the promo bar is usable before signing in. `subtotal` is only a
     hint used for the server's own eligibility check and for the preview
     totals it returns; the real discount is recomputed at quote and at
     checkout from the basket the server itself priced. */
  function validatePromo(payload) { return request('/promo/validate', { method: 'POST', body: payload, auth: false }); }
  function listPromos() { return request('/promo', { method: 'GET', auth: false }); }

  /* ── settings ─────────────────────────────────────────────────────────── */
  /* Public read: the storefront needs the delivery fee, tax rate and site name
     to render an honest total before anyone signs in. */
  function getSettings() { return request('/settings', { method: 'GET', auth: false }); }
  function getAdminSettings() { return request('/settings/admin', { method: 'GET' }); }
  function updateSettings(patch) { return request('/settings/admin', { method: 'PATCH', body: patch }); }
  function resetSettings() { return rawRequest('/settings/admin/reset', { method: 'POST' }); }

  /* ── admin (CMS) ──────────────────────────────────────────────────────── */
  function adminContent() { return request('/admin/content', { method: 'GET' }); }
  function adminListUsers(params) { return request('/admin/users' + query(params), { method: 'GET' }); }
  function adminUpdateUser(id, patch) { return request('/admin/users/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function adminDeleteUser(id) { return rawRequest('/admin/users/' + encodeURIComponent(id), { method: 'DELETE' }); }
  function adminListAudit(params) { return request('/admin/audit' + query(params), { method: 'GET' }); }
  function adminRefreshMediaUsage() { return rawRequest('/admin/media/refresh-usage', { method: 'POST' }); }

  /* ── media ────────────────────────────────────────────────────────────── */
  function adminListMedia(params) { return request('/admin/media' + query(params), { method: 'GET' }); }
  function adminUpdateMedia(id, patch) { return request('/admin/media/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function adminDeleteMedia(id, force) {
    return rawRequest('/admin/media/' + encodeURIComponent(id) + (force ? '?force=true' : ''), { method: 'DELETE' });
  }

  /**
   * Uploads one file as multipart/form-data.
   *
   * Goes through rawRequest rather than the JSON path because a body sent as
   * `body:` would be stringified, and the file would arrive as the text
   * "[object File]". FormData has to be handed to fetch untouched.
   */
  function adminUploadMedia(file, fields) {
    if (typeof FormData === 'undefined' || !file) {
      return Promise.reject(new ApiError('This browser cannot upload files', { code: 'unsupported' }));
    }
    var form = new FormData();
    form.append('file', file, file.name);
    if (fields) {
      Object.keys(fields).forEach(function (k) {
        if (fields[k] !== undefined && fields[k] !== null) form.append(k, String(fields[k]));
      });
    }
    return request('/admin/media', {
      method: 'POST',
      body: form,
      headers: { 'Content-Type': null }, /* let fetch set the multipart boundary */
    });
  }

  /* ── restaurants ──────────────────────────────────────────────────────── */
  /* Creating and deleting are platform-level (admin only); editing is also
     open to a restaurant account, and the server decides field by field what
     that role may write. */
  function createRestaurant(payload) { return request('/restaurants', { method: 'POST', body: payload }); }
  function updateRestaurant(id, patch) { return request('/restaurants/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function deleteRestaurant(id) { return rawRequest('/restaurants/' + encodeURIComponent(id), { method: 'DELETE' }); }
  function listRestaurants(params) { return request('/restaurants' + query(params), { method: 'GET', auth: false }); }

  /* ── admin ────────────────────────────────────────────────────────────── */
  function adminStats() { return request('/admin/stats', { method: 'GET' }); }
  function adminListOrders(params) { return request('/admin/orders' + query(params), { method: 'GET' }); }
  function adminGetOrder(id) { return request('/admin/orders/' + encodeURIComponent(id), { method: 'GET' }); }
  function adminCreateOrder(payload) { return request('/admin/orders', { method: 'POST', body: payload }); }
  function adminUpdateOrder(id, patch) { return request('/admin/orders/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); }
  function adminSetOrderStatus(id, status, note) {
    return request('/admin/orders/' + encodeURIComponent(id) + '/status', {
      method: 'PATCH',
      body: { status: status, note: note },
    });
  }
  function adminDeleteOrder(id) { return rawRequest('/admin/orders/' + encodeURIComponent(id), { method: 'DELETE' }); }
  function adminNextOrderNumber() { return request('/admin/counter/order-number', { method: 'GET' }); }
  function adminResetOrderNumber(value) {
    return rawRequest('/admin/counter/order-number/reset', { method: 'POST', body: { value: value } });
  }

  function health() { return request('/health', { method: 'GET', auth: false }); }

  /* ── cross-tab session sync ───────────────────────────────────────────
     Another tab signing in or out must not leave this one sending a stale
     bearer token, or showing a signed-in header for a logged-out session. */
  if (global.addEventListener) {
    global.addEventListener('storage', function (e) {
      if (e.key === TOKEN_KEY) {
        memoryToken = e.newValue || '';
        emit('auth:token', { token: memoryToken, fromOtherTab: true });
      } else if (e.key === BASE_KEY) {
        baseUrl = e.newValue || detectBase();
        resetAvailability();
        emit('api:base', { base: baseUrl, fromOtherTab: true });
      }
    });
  }

  global.OrderUKApiError = ApiError;
  global.OrderUKApi = {
    /* config */
    getBase: getBase,
    setBase: setBase,
    probe: probe,
    usingApi: usingApi,
    isKnownOffline: isKnownOffline,
    resetAvailability: resetAvailability,
    /* session */
    getToken: getToken,
    setToken: setToken,
    clearToken: clearToken,
    isAuthenticated: isAuthenticated,
    /* auth */
    register: register,
    login: login,
    me: me,
    updateMe: updateMe,
    logout: logout,
    /* catalog */
    getCatalog: getCatalog,
    listProducts: listProducts,
    getProduct: getProduct,
    listCategories: listCategories,
    createProduct: createProduct,
    updateProduct: updateProduct,
    deleteProduct: deleteProduct,
    reorderProducts: reorderProducts,
    createCategory: createCategory,
    updateCategory: updateCategory,
    deleteCategory: deleteCategory,
    reorderCategories: reorderCategories,
    /* orders */
    quoteOrder: quoteOrder,
    createOrder: createOrder,
    trackOrder: trackOrder,
    /* promo */
    validatePromo: validatePromo,
    listPromos: listPromos,
    myOrders: myOrders,
    getOrder: getOrder,
    cancelOrder: cancelOrder,
    /* admin */
    adminStats: adminStats,
    adminListOrders: adminListOrders,
    adminGetOrder: adminGetOrder,
    adminCreateOrder: adminCreateOrder,
    adminUpdateOrder: adminUpdateOrder,
    adminSetOrderStatus: adminSetOrderStatus,
    adminDeleteOrder: adminDeleteOrder,
    adminNextOrderNumber: adminNextOrderNumber,
    adminResetOrderNumber: adminResetOrderNumber,
    /* CMS */
    adminContent: adminContent,
    adminListUsers: adminListUsers,
    adminUpdateUser: adminUpdateUser,
    adminDeleteUser: adminDeleteUser,
    adminListAudit: adminListAudit,
    adminRefreshMediaUsage: adminRefreshMediaUsage,
    adminListMedia: adminListMedia,
    adminUploadMedia: adminUploadMedia,
    adminUpdateMedia: adminUpdateMedia,
    adminDeleteMedia: adminDeleteMedia,
    /* settings */
    getSettings: getSettings,
    getAdminSettings: getAdminSettings,
    updateSettings: updateSettings,
    resetSettings: resetSettings,
    /* restaurants */
    listRestaurants: listRestaurants,
    createRestaurant: createRestaurant,
    updateRestaurant: updateRestaurant,
    deleteRestaurant: deleteRestaurant,
    health: health,
    /* internals reused by the integration layer and by tests */
    request: request,
    rawRequest: rawRequest,
    on: on,
    off: off,
    emit: emit,
  };
})(typeof window !== 'undefined' ? window : this);
