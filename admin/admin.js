/* ============================================================================
   admin.js — Order.uk admin dashboard
   ----------------------------------------------------------------------------
   Every mutation goes to the Express API and is mirrored back into catalog.js,
   which now acts as a write-through cache rather than the source of truth. Two
   dashboards — or a dashboard and the storefront — can no longer disagree,
   because the server holds the real record and the cache is refreshed from it.

   Reads still come from catalog.js so the tables paint synchronously; the
   initial paint is then replaced by the server's copy.

   Views: Dashboard, Products, Categories, Orders, Tools.
   ========================================================================== */
(function () {
  'use strict';

  var C = window.OrderUKCatalog;
  if (!C) {
    document.body.insertAdjacentHTML('afterbegin',
      '<p style="padding:2rem;font:600 14px system-ui;color:#b91c1c">' +
      'catalog.js failed to load. The dashboard needs ../catalog.js alongside it.</p>');
    return;
  }

  var D = window.OrderUKData;
  var A = window.OrderUKApi;
  var online = !!(A && D);

  var money = C.money;
  var esc = C.esc;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ── API guard ──────────────────────────────────────────────────────────
     /api/admin requires an admin JWT. Checking the role here means the
     dashboard never renders a table it is about to be refused, and a
     non-admin gets a sign-in form instead of a wall of 403s. */
  function requireAdmin() {
    if (!online) {
      banner('api.js and sync.js did not load, so this dashboard is read-only and offline.', 'warn');
      return Promise.resolve(false);
    }
    return D.currentUser({ force: true }).then(function (user) {
      if (user && D.isAdmin(user)) {
        hideBanner();
        return true;
      }
      showGate(user);
      return false;
    });
  }

  var BANNER_ID = 'orderuk-admin-banner';
  function banner(text, kind) {
    var el = document.getElementById(BANNER_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = BANNER_ID;
      el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;padding:10px 16px;' +
        'font:600 13px system-ui;text-align:center;';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.background = kind === 'warn' ? '#FEF3C7' : '#FEE2E2';
    el.style.color = kind === 'warn' ? '#92400E' : '#991B1B';
    el.style.borderBottom = '1px solid rgba(0,0,0,.08)';
    el.hidden = false;
  }
  function hideBanner() {
    var el = document.getElementById(BANNER_ID);
    if (el) el.hidden = true;
  }

  /* A minimal sign-in panel for staff. The storefront modal is for customers
     and is not loaded here, so the dashboard owns its own gate. */
  function showGate(user) {
    if (document.getElementById('orderuk-gate')) return;
    var box = document.createElement('div');
    box.id = 'orderuk-gate';
    box.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(3,8,29,.72);' +
      'display:flex;align-items:center;justify-content:center;padding:24px;';
    box.innerHTML =
      '<form id="orderuk-gate-form" style="background:#fff;border-radius:16px;padding:28px;max-width:380px;width:100%;' +
      'box-shadow:0 24px 60px rgba(0,0,0,.35);font:400 14px system-ui;color:#03081D">' +
        '<h2 style="margin:0 0 6px;font-size:20px;font-weight:800">Admin sign in</h2>' +
        '<p style="margin:0 0 18px;color:#6B7280;font-size:13px">' +
          (user ? 'This account is not an admin.' : 'Sign in with an admin account to manage the catalog and orders.') +
        '</p>' +
        '<label style="display:block;font-size:12px;font-weight:700;margin-bottom:6px">Email or phone</label>' +
        '<input id="orderuk-gate-id" autocomplete="username" style="width:100%;padding:10px 12px;border:1px solid #D1D5DB;border-radius:10px;margin-bottom:12px;font:inherit">' +
        '<label style="display:block;font-size:12px;font-weight:700;margin-bottom:6px">Password</label>' +
        '<input id="orderuk-gate-pw" type="password" autocomplete="current-password" style="width:100%;padding:10px 12px;border:1px solid #D1D5DB;border-radius:10px;margin-bottom:14px;font:inherit">' +
        '<p id="orderuk-gate-err" style="display:none;margin:0 0 12px;color:#B91C1C;font-size:12px;font-weight:600"></p>' +
        '<button type="submit" style="width:100%;padding:11px;background:#FC8A06;color:#fff;border:0;border-radius:10px;' +
          'font:700 14px system-ui;cursor:pointer">Sign in</button>' +
      '</form>';
    document.body.appendChild(box);

    var errEl = box.querySelector('#orderuk-gate-err');
    box.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var id = box.querySelector('#orderuk-gate-id').value.trim();
      var pw = box.querySelector('#orderuk-gate-pw').value;
      if (!id || !pw) return;
      A.login(id, pw, { rememberMe: true }).then(function () {
        return D.currentUser({ force: true });
      }).then(function (u) {
        if (u && D.isAdmin(u)) {
          box.remove();
          hideBanner();
          refreshFromServer();
        } else {
          A.clearToken();
          D.clearSession();
          errEl.textContent = 'That account is not an admin.';
          errEl.style.display = 'block';
        }
      }).catch(function (err) {
        errEl.textContent = (err && err.message) || 'Could not sign in.';
        errEl.style.display = 'block';
      });
    });
  }

  /** Pull the authoritative catalog + orders + stats, then repaint. */
  function refreshFromServer() {
    if (!online) return Promise.resolve(null);
    return D.adminLoad().then(function (res) {
      if (res && res.unauthenticated) { showGate(null); return res; }
      if (res && res.ok) render();
      return res;
    });
  }

  /** Wraps an admin write so every failure surfaces the server's reason. */
  function adminWrite(promise, successMsg) {
    return promise.then(function (res) {
      if (res && res.ok) {
        if (successMsg) toast(successMsg);
        render();
      } else if (res && res.error) {
        toast((res.error && res.error.message) || 'That change could not be saved.');
      } else if (res && res.reason === 'unauthenticated') {
        showGate(null);
      } else if (res && res.reason === 'stale-ids') {
        /* The dashboard was holding records the server no longer has. */
        toast('That item no longer exists on the server — the list has been refreshed.');
        render();
      } else if (res && res.reason === 'at-boundary') {
        /* already at the top or bottom: nothing to persist */
      } else {
        toast('That change could not be saved.');
      }
      return res;
    });
  }

  /* ── view routing ─────────────────────────────────────────────────────── */

  var VIEWS = {
    dashboard:   { title: 'Dashboard',      sub: 'Store overview at a glance' },
    products:    { title: 'Products',       sub: 'Add, edit, price and reorder menu items' },
    categories:  { title: 'Categories',     sub: 'Tiles shown on the home page' },
    orders:      { title: 'Orders',         sub: 'Track and progress customer orders' },
    restaurants: { title: 'Restaurants',    sub: 'Every kitchen on the platform' },
    media:       { title: 'Media',          sub: 'Images available across the storefront' },
    settings:    { title: 'Site settings',  sub: 'Identity, money, contact and availability' },
    users:       { title: 'Users',          sub: 'Roles and account access' },
    tools:       { title: 'Import / Export', sub: 'Back up or migrate your catalog' },
    audit:       { title: 'Activity log',   sub: 'Who changed what, and when' }
  };
  var current = 'dashboard';

  function showView(name) {
    if (!VIEWS[name]) name = 'dashboard';
    current = name;
    $$('[data-view]').forEach(function (el) { el.hidden = el.getAttribute('data-view') !== name; });
    $$('.nav-item').forEach(function (el) { el.classList.toggle('is-active', el.getAttribute('data-nav') === name); });
    $('#view-title').textContent = VIEWS[name].title;
    $('#view-sub').textContent = VIEWS[name].sub;
    closeSidebar();
    window.scrollTo({ top: 0, behavior: 'auto' });
    render();
  }

  function openSidebar() {
    $('#sidebar').classList.remove('-translate-x-full');
    $('#sidebar-scrim').hidden = false;
  }
  function closeSidebar() {
    $('#sidebar').classList.add('-translate-x-full');
    $('#sidebar-scrim').hidden = true;
  }

  /* ── toasts ───────────────────────────────────────────────────────────── */

  function toast(msg, kind) {
    var tone = kind === 'error' ? 'bg-red-600' : kind === 'warn' ? 'bg-amber-500' : 'bg-success';
    var el = document.createElement('div');
    el.className = tone + ' text-white text-sm font-semibold px-4 py-3 rounded-xl shadow-lg flex items-start gap-2';
    el.setAttribute('role', 'status');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .25s ease';
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 260);
    }, 2600);
  }

  /* ── confirm dialog (promise based) ───────────────────────────────────── */

  var confirmResolve = null;

  function askConfirm(title, body, okLabel) {
    $('#confirm-title').textContent = title;
    $('#confirm-body').textContent = body;
    $('[data-confirm-ok]').textContent = okLabel || 'Delete';
    $('#confirm-modal').hidden = false;
    return new Promise(function (res) { confirmResolve = res; });
  }
  function settleConfirm(value) {
    $('#confirm-modal').hidden = true;
    if (confirmResolve) { confirmResolve(value); confirmResolve = null; }
  }

  /* ── status pills ─────────────────────────────────────────────────────── */

  var STATUS_TONE = {
    'Order Placed':    'bg-gray-100 text-gray-700',
    'Preparing Food':  'bg-amber-100 text-amber-800',
    'Out for Delivery':'bg-blue-100 text-blue-800',
    'Delivered':       'bg-emerald-100 text-emerald-800',
    'Cancelled':       'bg-red-100 text-red-700',
    'Refunded':        'bg-purple-100 text-purple-800'
  };
  function statusPill(status) {
    return '<span class="inline-flex items-center px-2 py-1 rounded-full text-[11px] font-bold ' +
      (STATUS_TONE[status] || 'bg-gray-100 text-gray-700') + '">' + esc(status) + '</span>';
  }

  /* ── row actions (shared icon buttons) ────────────────────────────────── */

  function iconBtn(action, id, label, path, extra) {
    return '<button type="button" data-action="' + action + '" data-id="' + attr(id) + '"' +
      ' title="' + attr(label) + '" aria-label="' + attr(label) + '"' +
      (extra || '') +
      ' class="w-11 h-11 inline-grid place-items-center rounded-lg hover:bg-gray-100 transition-colors">' +
      '<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">' + path + '</svg></button>';
  }
  function attr(v) { return esc(v); }

  var ICON = {
    up: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"/>',
    down: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>',
    edit: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/>',
    trash: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>',
    eye: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.063 11.063a1 1 0 010 1.874l.857 1.183A11.998 11.998 0 0012 20c4.2 0 7.855-1.135 10.08-2.88l.857-1.183a1 1 0 010-1.874l-.857-1.183C20.145 11.135 16.2 10 12 10c-4.2 0-7.855 1.135-10.08 2.88l-.857 1.183z"/>'
  };

  /* ── DASHBOARD ────────────────────────────────────────────────────────── */

  function renderDashboard() {
    var prods = C.products();
    var cats = C.categories();
    var orders = C.getOrders();

    $('[data-kpi="products"]').textContent = prods.length;
    $('[data-kpi="categories"]').textContent = cats.length;
    $('[data-kpi="orders"]').textContent = orders.length;

    var activeCount = prods.filter(function (p) { return p.active; }).length;
    $('[data-kpi-note="products"]').textContent = prods.length
      ? activeCount + ' active, ' + (prods.length - activeCount) + ' hidden'
      : 'Nothing added yet';
    $('[data-kpi-note="categories"]').textContent = cats.length
      ? cats.filter(function (c) { return c.active; }).length + ' shown on the home page'
      : 'Nothing added yet';

    var open = orders.filter(function (o) { return C.TERMINAL_STATUSES.indexOf(o.status) < 0; });
    $('[data-kpi-note="orders"]').textContent = orders.length
      ? open.length + ' in progress'
      : 'No orders yet';

    var revenue = orders
      .filter(function (o) { return o.status !== 'Cancelled' && o.status !== 'Refunded'; })
      .reduce(function (a, o) { return a + o.total; }, 0);
    $('[data-kpi="revenue"]').textContent = money(revenue);
    $('[data-kpi-note="revenue"]').textContent = 'Excludes cancelled and refunded';

    $('[data-const="fee"]').textContent = money(C.DELIVERY_FEE);
    $('[data-const="tax"]').textContent = Math.round(C.TAX_RATE * 100) + '%';

    var prices = prods.map(function (p) { return p.price; });
    if (prices.length) {
      var sum = prices.reduce(function (a, b) { return a + b; }, 0);
      $('[data-range="min"]').textContent = money(Math.min.apply(null, prices));
      $('[data-range="max"]').textContent = money(Math.max.apply(null, prices));
      $('[data-range="avg"]').textContent = money(Math.round(sum / prices.length));
    }

    var list = orders.slice(0, 6);
    $('#dash-orders-empty').hidden = list.length > 0;
    $('#dash-orders').innerHTML = list.map(function (o) {
      return '<li class="flex items-center gap-3 px-5 py-3">' +
        '<div class="min-w-0 flex-1">' +
          '<p class="text-sm font-bold truncate">#' + esc(o.number) + '</p>' +
          '<p class="text-xs text-gray-500 truncate">' + esc(o.customer) + ' · ' + esc(o.sector) + '</p>' +
        '</div>' +
        '<span class="text-sm font-black tabular-nums shrink-0">' + money(o.total) + '</span>' +
        statusPill(o.status) +
      '</li>';
    }).join('');
  }

  /* ── PRODUCTS ─────────────────────────────────────────────────────────── */

  function visibleProducts() {
    var q = ($('#product-search').value || '').toLowerCase().trim();
    var cat = $('#product-filter-category').value;
    var activeOnly = $('#product-filter-active').checked;
    return C.products().filter(function (p) {
      if (activeOnly && !p.active) return false;
      if (cat && p.categoryId !== cat) return false;
      if (q && p.name.toLowerCase().indexOf(q) < 0 &&
          p.description.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function renderProducts() {
    var rows = visibleProducts();
    $('#product-empty').hidden = rows.length > 0;

    $('#product-rows').innerHTML = rows.map(function (p) {
      var cat = p.categoryId ? C.findCategory(p.categoryId) : null;
      var sizeCount = C.SIZES.filter(function (s) { return p.prices[s] > 0; }).length;
      return '<tr data-row="' + attr(p.id) + '">' +
        '<td class="px-4 py-3">' +
          '<div class="flex items-center gap-3 min-w-0">' +
            (p.image
              ? '<img src="' + attr(p.image) + '" alt="" class="w-10 h-10 rounded-lg object-cover shrink-0 ring-1 ring-gray-200" />'
              : '<span class="w-10 h-10 rounded-lg bg-gray-100 text-gray-400 grid place-items-center text-xs font-black shrink-0">' + esc(p.name.charAt(0) || '?') + '</span>') +
            '<div class="min-w-0 cell-name">' +
              '<p class="font-semibold truncate">' + esc(p.name) + '</p>' +
              '<p class="text-xs text-gray-500 truncate">' + esc(p.description || 'No description') + '</p>' +
            '</div>' +
          '</div>' +
        '</td>' +
        '<td class="px-4 py-3 text-gray-600">' + esc(cat ? cat.name : '—') + '</td>' +
        '<td class="px-4 py-3 text-right font-bold tabular-nums">' + money(p.price) + '</td>' +
        '<td class="px-4 py-3 text-center text-xs text-gray-500 tabular-nums">' + sizeCount + '/4</td>' +
        '<td class="px-4 py-3 text-center">' +
          (p.active
            ? '<span class="inline-flex px-2 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">Active</span>'
            : '<span class="inline-flex px-2 py-1 rounded-full text-[11px] font-bold bg-gray-100 text-gray-600">Hidden</span>') +
          (p.featured ? ' <span class="inline-flex px-2 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">Featured</span>' : '') +
        '</td>' +
        '<td class="px-4 py-3">' +
          '<div class="flex items-center justify-end gap-0.5">' +
            iconBtn('product-up', p.id, 'Move up', ICON.up) +
            iconBtn('product-down', p.id, 'Move down', ICON.down) +
            iconBtn('product-edit', p.id, 'Edit', ICON.edit) +
            iconBtn('product-delete', p.id, 'Delete', ICON.trash, ' class="hover:bg-red-50 text-red-600"') +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');

    /* keep the category filter in step with the catalog */
    var sel = $('#product-filter-category');
    var want = sel.value;
    sel.innerHTML = '<option value="">All categories</option>' + C.categories().map(function (c) {
      return '<option value="' + attr(c.id) + '">' + esc(c.name) + '</option>';
    }).join('');
    sel.value = want;
  }

  function sizeInputs(prices) {
    return C.SIZES.map(function (s) {
      return '<div>' +
        '<label for="pf-size-' + attr(s) + '" class="block text-[11px] font-semibold text-gray-500 mb-1">' + esc(s) + '</label>' +
        '<input id="pf-size-' + attr(s) + '" name="size-' + attr(s) + '" type="number" min="0" step="10" inputmode="numeric"' +
          ' value="' + (prices && prices[s] ? prices[s] : '') + '"' +
          ' class="w-full h-11 px-3 rounded-xl border border-gray-200 text-sm tabular-nums outline-none focus:border-primary focus:ring-2 focus:ring-primary/20" />' +
      '</div>';
    }).join('');
  }

  function openProductModal(id) {
    var form = $('#product-form');
    var p = id ? C.findProduct(id) : null;
    $('#product-modal-title').textContent = p ? 'Edit product' : 'Add product';
    $('#product-form-error').hidden = true;
    form.reset();

    form.elements.id.value = p ? p.id : '';
    form.elements.name.value = p ? p.name : '';
    form.elements.description.value = p ? p.description : '';
    form.elements.image.value = p ? p.image : '';
    form.elements.rating.value = p ? p.rating : 4.5;
    form.elements.active.checked = p ? p.active : true;
    form.elements.featured.checked = p ? !!p.featured : false;

    var sel = form.elements.categoryId;
    sel.innerHTML = '<option value="">Uncategorised</option>' + C.categories().map(function (c) {
      return '<option value="' + attr(c.id) + '">' + esc(c.name) + '</option>';
    }).join('');
    sel.value = p && p.categoryId ? p.categoryId : '';

    $('#pf-sizes').innerHTML = sizeInputs(p ? p.prices : null);
    $('#product-modal').hidden = false;
    setTimeout(function () { $('#pf-name').focus(); }, 30);
  }

  function closeProductModal() { $('#product-modal').hidden = true; }

  function submitProduct(e) {
    e.preventDefault();
    var form = e.target;
    var err = $('#product-form-error');
    var name = (form.elements.name.value || '').trim();
    if (!name) {
      err.textContent = 'A name is required.';
      err.hidden = false;
      return;
    }

    var prices = {};
    C.SIZES.forEach(function (s) {
      var v = form.elements['size-' + s].value;
      prices[s] = v === '' ? 0 : Math.max(0, Math.round(Number(v) || 0));
    });
    /* Medium is the price the storefront leads with. */
    if (!prices.Medium) prices.Medium = prices.Large || prices.Small || 0;

    var existing = form.elements.id.value ? C.findProduct(form.elements.id.value) : null;

    /* The API identifies a product's category by slug, while the form (and
       catalog.js) work with the category's id. Resolve the id to the slug the
       server expects, or the write is rejected as a missing category. */
    var catId = form.elements.categoryId.value || null;
    var cat = catId ? C.findCategory(catId) : null;
    var categorySlug = cat ? (cat.slug || '') : '';

    if (!categorySlug) {
      err.textContent = 'Pick a category for this product.';
      err.hidden = false;
      return;
    }

    var payload = {
      name: name,
      category: categorySlug,
      description: (form.elements.description.value || '').trim(),
      image: (form.elements.image.value || '').trim(),
      rating: Number(form.elements.rating.value) || 0,
      price: prices.Medium,
      prices: prices,
      active: form.elements.active.checked,
      featured: form.elements.featured.checked,
      sort: existing ? existing.sort : C.products().length
    };

    var done = function () {
      closeProductModal();
      toast(existing ? 'Product updated' : 'Product added');
      render();
    };

    if (!online) {
      /* No API layer: keep the old local behaviour rather than lose the edit. */
      C.upsertProduct({
        id: form.elements.id.value || undefined,
        name: name,
        categoryId: catId,
        description: payload.description,
        image: payload.image,
        rating: payload.rating,
        prices: prices,
        active: payload.active,
        featured: payload.featured,
        sort: payload.sort
      });
      done();
      return;
    }

    adminWrite(
      D.saveProduct(payload, form.elements.id.value || null),
      existing ? 'Product updated' : 'Product added'
    ).then(function (res) {
      if (res && res.ok) closeProductModal();
    });
  }

  /* ── CATEGORIES ───────────────────────────────────────────────────────── */

  function renderCategories() {
    var cats = C.categories();
    $('#category-empty').hidden = cats.length > 0;

    $('#category-grid-admin').innerHTML = cats.map(function (c) {
      var used = C.products().filter(function (p) { return p.categoryId === c.id; }).length;
      return '<div class="bg-white rounded-2xl border border-gray-200 p-4 flex gap-4">' +
        (c.image
          ? '<img src="' + attr(c.image) + '" alt="" class="w-20 h-20 rounded-xl object-cover shrink-0 ring-1 ring-gray-200" />'
          : '<span class="w-20 h-20 rounded-xl bg-gray-100 text-gray-400 grid place-items-center text-2xl font-black shrink-0">' + esc(c.name.charAt(0) || '?') + '</span>') +
        '<div class="min-w-0 flex-1">' +
          '<p class="font-bold truncate">' + esc(c.name) + '</p>' +
          '<p class="text-xs text-gray-500 mt-0.5">' + c.restaurantCount +
            (c.restaurantCount === 1 ? ' restaurant' : ' restaurants') + ' · ' + used + ' item' + (used === 1 ? '' : 's') + '</p>' +
          '<p class="text-xs mt-1">' + (c.active
            ? '<span class="font-bold text-emerald-700">Visible on site</span>'
            : '<span class="font-bold text-gray-400">Hidden</span>') + '</p>' +
        '</div>' +
        '<div class="flex items-start gap-0.5 shrink-0">' +
          iconBtn('cat-up', c.id, 'Move up', ICON.up) +
          iconBtn('cat-down', c.id, 'Move down', ICON.down) +
          iconBtn('cat-edit', c.id, 'Edit', ICON.edit) +
          iconBtn('cat-delete', c.id, 'Delete', ICON.trash, ' class="hover:bg-red-50 text-red-600"') +
        '</div>' +
      '</div>';
    }).join('');
  }

  function openCategoryModal(id) {
    var form = $('#category-form');
    var c = id ? C.findCategory(id) : null;
    $('#category-modal-title').textContent = c ? 'Edit category' : 'Add category';
    $('#category-form-error').hidden = true;
    form.reset();
    form.elements.id.value = c ? c.id : '';
    form.elements.name.value = c ? c.name : '';
    form.elements.image.value = c ? c.image : '';
    form.elements.restaurantCount.value = c ? c.restaurantCount : 0;
    form.elements.active.checked = c ? c.active : true;
    $('#category-modal').hidden = false;
    setTimeout(function () { $('#cf-name').focus(); }, 30);
  }

  function closeCategoryModal() { $('#category-modal').hidden = true; }

  function submitCategory(e) {
    e.preventDefault();
    var form = e.target;
    var err = $('#category-form-error');
    var name = (form.elements.name.value || '').trim();
    if (!name) {
      err.textContent = 'A name is required.';
      err.hidden = false;
      return;
    }
    var existing = form.elements.id.value ? C.findCategory(form.elements.id.value) : null;

    var payload = {
      name: name,
      image: (form.elements.image.value || '').trim(),
      restaurantCount: Math.max(0, Math.round(Number(form.elements.restaurantCount.value) || 0)),
      active: form.elements.active.checked,
      sort: existing ? existing.sort : C.categories().length
    };

    if (!online) {
      C.upsertCategory({
        id: form.elements.id.value || undefined,
        name: name,
        image: payload.image,
        restaurantCount: payload.restaurantCount,
        active: payload.active,
        sort: payload.sort
      });
      closeCategoryModal();
      toast(existing ? 'Category updated' : 'Category added');
      render();
      return;
    }

    adminWrite(
      D.saveCategory(payload, form.elements.id.value || null),
      existing ? 'Category updated' : 'Category added'
    ).then(function (res) {
      if (res && res.ok) closeCategoryModal();
    });
  }

  /* ── ORDERS ───────────────────────────────────────────────────────────── */

  function visibleOrders() {
    var q = ($('#order-search').value || '').toLowerCase().trim();
    var st = $('#order-filter-status').value;
    return C.getOrders().filter(function (o) {
      if (st && o.status !== st) return false;
      if (q && (o.number + ' ' + o.customer + ' ' + o.sector).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function renderOrders() {
    var sel = $('#order-filter-status');
    if (sel.options.length <= 1) {
      C.ORDER_STATUSES.concat(C.TERMINAL_STATUSES).forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = s; opt.textContent = s;
        sel.appendChild(opt);
      });
    }

    var rows = visibleOrders();
    $('#order-empty').hidden = rows.length > 0;

    $('#order-rows').innerHTML = rows.map(function (o) {
      var terminal = C.TERMINAL_STATUSES.indexOf(o.status) >= 0;
      return '<tr data-row="' + attr(o.id) + '">' +
        '<td class="px-4 py-3">' +
          '<p class="font-bold">#' + esc(o.number) + '</p>' +
          '<p class="text-xs text-gray-500">' + esc(new Date(o.createdAt).toLocaleString('en-GB')) + '</p>' +
        '</td>' +
        '<td class="px-4 py-3 min-w-0">' +
          '<p class="font-semibold truncate cell-name">' + esc(o.customer) + '</p>' +
          '<p class="text-xs text-gray-500 truncate">' + esc(o.phone || '—') + '</p>' +
        '</td>' +
        '<td class="px-4 py-3 text-gray-600">' + esc(o.sector) + '</td>' +
        '<td class="px-4 py-3 text-right font-bold tabular-nums">' + money(o.total) + '</td>' +
        '<td class="px-4 py-3">' + statusPill(o.status) + '</td>' +
        '<td class="px-4 py-3">' +
          '<div class="flex items-center justify-end gap-0.5">' +
            (terminal ? '' :
              '<select data-action="order-status" data-id="' + attr(o.id) + '" aria-label="Set status for ' + attr(o.number) + '"' +
              ' class="h-11 text-xs font-semibold rounded-lg border border-gray-200 bg-white px-2 outline-none focus:border-primary">' +
              C.ORDER_STATUSES.map(function (s) {
                return '<option value="' + esc(s) + '"' + (s === o.status ? ' selected' : '') + '>' + esc(s) + '</option>';
              }).join('') +
              '</select>') +
            iconBtn('order-view', o.id, 'View details', ICON.eye) +
            iconBtn('order-delete', o.id, 'Delete', ICON.trash, ' class="hover:bg-red-50 text-red-600"') +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function openOrderDrawer(id) {
    var o = C.getOrders().filter(function (x) { return x.id === id; })[0];
    if (!o) return;
    $('#order-drawer-title').textContent = '#' + o.number;
    var items = o.items.map(function (i) {
      return '<li class="flex items-center justify-between gap-3 py-2">' +
        '<span class="min-w-0 truncate">' + esc(i.name) + ' <span class="text-gray-500">×' + i.qty + '</span></span>' +
        '<span class="font-semibold tabular-nums shrink-0">' + money(i.qty * i.price) + '</span>' +
      '</li>';
    }).join('');

    $('#order-drawer-body').innerHTML =
      '<div class="flex items-center justify-between gap-3 mb-4">' + statusPill(o.status) +
        '<span class="text-xs text-gray-500">' + esc(new Date(o.createdAt).toLocaleString('en-GB')) + '</span></div>' +
      '<dl class="space-y-2 text-sm">' +
        '<div class="flex justify-between gap-3"><dt class="text-gray-500">Customer</dt><dd class="font-semibold text-right truncate">' + esc(o.customer) + '</dd></div>' +
        (o.phone ? '<div class="flex justify-between gap-3"><dt class="text-gray-500">Phone</dt><dd class="font-semibold text-right">' + esc(o.phone) + '</dd></div>' : '') +
        '<div class="flex justify-between gap-3"><dt class="text-gray-500">Sector</dt><dd class="font-semibold text-right">' + esc(o.sector) + '</dd></div>' +
        (o.address ? '<div class="flex justify-between gap-3"><dt class="text-gray-500">Address</dt><dd class="font-semibold text-right max-w-[60%]">' + esc(o.address) + '</dd></div>' : '') +
      '</dl>' +
      '<h3 class="font-bold text-sm mt-5 mb-1">Items</h3>' +
      '<ul class="divide-y divide-gray-100 border-y border-gray-100">' + items + '</ul>' +
      '<dl class="mt-3 space-y-1.5 text-sm">' +
        '<div class="flex justify-between"><dt class="text-gray-500">Subtotal</dt><dd class="tabular-nums">' + money(o.subtotal) + '</dd></div>' +
        '<div class="flex justify-between"><dt class="text-gray-500">Delivery</dt><dd class="tabular-nums">' + money(o.deliveryFee) + '</dd></div>' +
        '<div class="flex justify-between"><dt class="text-gray-500">Tax (' + Math.round(C.TAX_RATE * 100) + '%)</dt><dd class="tabular-nums">' + money(o.tax) + '</dd></div>' +
        '<div class="flex justify-between pt-2 border-t border-gray-100 font-black text-base"><dt>Total</dt><dd class="tabular-nums">' + money(o.total) + '</dd></div>' +
      '</dl>';
    $('#order-drawer').hidden = false;
  }

  function closeOrderDrawer() { $('#order-drawer').hidden = true; }

  /* A quick order form for desk/phone orders.

     Online this has to reference a real product: the server prices the basket
     from the database and rejects a line it cannot resolve, so asking staff to
     type a price would only produce an order the server refuses. Staff pick
     from the catalog by number instead. Offline, the old name+price prompt is
     kept so the dashboard still works without the API. */
  function promptNewOrder() {
    var name = (window.prompt('Customer name', 'Walk-in customer') || '').trim();
    if (!name) return;
    var sector = (window.prompt('Delivery sector', 'F-7 Markaz') || '').trim() || 'F-7 Markaz';

    if (online) {
      var products = C.products({ activeOnly: false }).filter(function (p) {
        return D.isMongoId(p.id);
      });
      if (!products.length) {
        toast('No published products to sell. Sync the catalog first.');
        return;
      }
      var list = products.slice(0, 30).map(function (p, i) {
        return (i + 1) + '. ' + p.name + ' — ' + money(p.price);
      }).join('\n');
      var pick = window.prompt('Pick a product:\n' + list, '1');
      if (pick === null) return;
      var chosen = products[parseInt(pick, 10) - 1];
      if (!chosen) { toast('That is not one of the listed products.'); return; }

      var qty = Math.max(1, Math.round(Number(window.prompt('Quantity', '1')) || 1));
      var phone = (window.prompt('Phone (optional)', '') || '').trim();

      var payload = {
        items: [{ menuItem: String(chosen.id), quantity: qty, size: 'Medium' }],
        deliveryType: 'delivery',
        deliveryAddress: { line1: 'Desk order', city: 'Islamabad', sector: sector },
        contact: { name: name, phone: phone, email: '' },
        payment: { method: 'cash' }
      };

      adminWrite(D.adminCreateOrder(payload), 'Order created');
      return;
    }

    var itemName = (window.prompt('Item name', 'Farm House Xtreme Pizza') || '').trim();
    if (!itemName) return;
    var price = Math.max(0, Math.round(Number(window.prompt('Unit price (Rs.)', '2350')) || 0));
    var qty = Math.max(1, Math.round(Number(window.prompt('Quantity', '1')) || 1));
    C.addOrder({
      customer: name, sector: sector,
      items: [{ name: itemName, price: price, qty: qty }]
    });
    toast('Order created');
    render();
  }

  /* ── TOOLS ────────────────────────────────────────────────────────────── */

  function download() {
    var blob = new Blob([C.exportJSON()], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'orderuk-catalog-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Catalog exported');
  }

  function importFile(file) {
    var err = $('#import-error');
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        C.importJSON(String(reader.result));
        err.hidden = true;
        toast('Catalog imported');
        render();
      } catch (e) {
        err.textContent = 'Could not import: ' + e.message;
        err.hidden = false;
      }
    };
    reader.readAsText(file);
  }

  /* ── badges + save indicator ──────────────────────────────────────────── */

  function renderBadges() {
    $('[data-badge="products"]').textContent = C.products().length;
    $('[data-badge="categories"]').textContent = C.categories().length;
    $('[data-badge="orders"]').textContent = C.getOrders().length;
  }

  function flashSaved() {
    var el = $('#save-state');
    el.textContent = 'Saved';
    el.className = 'hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 shrink-0';
    clearTimeout(flashSaved._t);
    flashSaved._t = setTimeout(function () {
      el.textContent = '';
      el.className = 'hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 shrink-0';
    }, 1400);
  }

  /* ── master render ────────────────────────────────────────────────────── */

  function render() {
    renderBadges();
    if (current === 'dashboard') renderDashboard();
    else if (current === 'products') renderProducts();
    else if (current === 'categories') renderCategories();
    else if (current === 'orders') renderOrders();
    /* The CMS screens live in cms.js and are dispatched from there, so neither
       file has to know the other's internals. */
    else if (window.OrderUKAdminCMS) window.OrderUKAdminCMS.render(current);
  }

  /* ── delegated row actions ────────────────────────────────────────────── */

  document.addEventListener('click', function (e) {
    var nav = e.target.closest('[data-nav]');
    if (nav) { showView(nav.getAttribute('data-nav')); return; }

    if (e.target.closest('[data-close-sidebar]')) { closeSidebar(); return; }
    if (e.target.closest('[data-close-product]')) { closeProductModal(); return; }
    if (e.target.closest('[data-close-category]')) { closeCategoryModal(); return; }
    if (e.target.closest('[data-close-order]')) { closeOrderDrawer(); return; }
    if (e.target.closest('[data-confirm-cancel]')) { settleConfirm(false); return; }
    if (e.target.closest('[data-confirm-ok]')) { settleConfirm(true); return; }

    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var id = btn.getAttribute('data-id');

    if (action === 'product-edit') { openProductModal(id); return; }
    if (action === 'cat-edit') { openCategoryModal(id); return; }
    if (action === 'order-view') { openOrderDrawer(id); return; }

    /* Reordering, deleting and status changes all persist to the API. The
       local move/delete is applied optimistically so the table responds
       immediately, and the server's answer is authoritative on failure. */
    if (action === 'product-up' || action === 'product-down') {
      var dir = action === 'product-up' ? -1 : 1;
      if (online) adminWrite(D.moveProduct(id, dir));
      else { C.moveProduct(id, dir); render(); }
      return;
    }
    if (action === 'cat-up' || action === 'cat-down') {
      var cdir = action === 'cat-up' ? -1 : 1;
      if (online) adminWrite(D.moveCategory(id, cdir));
      else { C.moveCategory(id, cdir); render(); }
      return;
    }

    if (action === 'product-delete') {
      var p = C.findProduct(id);
      if (!p) return;
      askConfirm('Delete product?', '“' + p.name + '” will be removed from the storefront menu.', 'Delete')
        .then(function (ok) {
          if (!ok) return;
          if (online) {
            adminWrite(D.removeProduct(id), 'Product deleted').then(function (res) {
              /* The API deactivates rather than deletes when orders reference
                 the product, and says so — report that honestly. */
              if (res && res.ok && res.deactivated) {
                toast('Product still appears in past orders, so it was hidden rather than deleted.');
              }
            });
          } else {
            C.removeProduct(id);
            toast('Product deleted');
            render();
          }
        });
      return;
    }
    if (action === 'cat-delete') {
      var c = C.findCategory(id);
      if (!c) return;
      var used = C.products().filter(function (x) { return x.categoryId === c.id; }).length;
      askConfirm('Delete category?',
        used ? '“' + c.name + '” still holds ' + used + ' product' + (used === 1 ? '' : 's') + ', so the server will refuse this until they are moved.'
              : '“' + c.name + '” will be removed from the home page.', 'Delete')
        .then(function (ok) {
          if (!ok) return;
          if (online) adminWrite(D.removeCategory(id), 'Category deleted');
          else { C.removeCategory(id); toast('Category deleted'); render(); }
        });
      return;
    }
    if (action === 'order-delete') {
      var o = C.getOrders().filter(function (x) { return x.id === id; })[0];
      if (!o) return;
      askConfirm('Delete order?', 'Order #' + o.number + ' will be permanently removed.', 'Delete')
        .then(function (ok) {
          if (!ok) return;
          if (online) adminWrite(D.adminDeleteOrder(id), 'Order deleted');
          else { C.removeOrder(id); toast('Order deleted'); render(); }
        });
    }
  });

    document.addEventListener('change', function (e) {
      var sel = e.target.closest('[data-action="order-status"]');
      if (!sel) return;
      var id = sel.getAttribute('data-id');
      var next = sel.value;
      var previous = C.findOrder(id);
      var was = previous ? previous.status : '';

      if (online) {
        /* Revert the control until the server confirms, so the table never
           shows a status the server rejected. */
        adminWrite(D.adminSetStatus(id, next), 'Status updated').then(function (res) {
          if (res && !res.ok && was) sel.value = was;
        });
        return;
      }
      C.setOrderStatus(id, next);
      toast('Status updated');
      render();
    });

  /* ── form submits ─────────────────────────────────────────────────────── */

  $('#product-form').addEventListener('submit', submitProduct);
  $('#category-form').addEventListener('submit', submitCategory);

  /* ── toolbar wiring ───────────────────────────────────────────────────── */

  $('#sidebar-toggle').addEventListener('click', openSidebar);
  $('#product-add').addEventListener('click', function () { openProductModal(null); });
  $('#category-add').addEventListener('click', function () { openCategoryModal(null); });
  $('#order-add').addEventListener('click', promptNewOrder);

  ['#product-search', '#product-filter-category', '#product-filter-active'].forEach(function (sel) {
    $(sel).addEventListener('input', renderProducts);
    $(sel).addEventListener('change', renderProducts);
  });
  ['#order-search', '#order-filter-status'].forEach(function (sel) {
    $(sel).addEventListener('input', renderOrders);
    $(sel).addEventListener('change', renderOrders);
  });

  $('#tool-export').addEventListener('click', download);
  $('#tool-import').addEventListener('change', function (e) { importFile(e.target.files && e.target.files[0]); });
  $('#tool-reset').addEventListener('click', function () {
    askConfirm('Reset catalog?', 'Everything saved here is discarded and the storefront markup is used again.', 'Reset')
      .then(function (ok) {
        if (!ok) return;
        C.reset();
        toast('Catalog reset');
        render();
      });
  });

  /* ── keyboard: escape closes whatever is open ─────────────────────────── */

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('#confirm-modal').hidden) { settleConfirm(false); return; }
    if (!$('#product-modal').hidden) { closeProductModal(); return; }
    if (!$('#category-modal').hidden) { closeCategoryModal(); return; }
    if (!$('#order-drawer').hidden) { closeOrderDrawer(); return; }
    if (!$('#restaurant-modal').hidden) { $('#restaurant-modal').hidden = true; return; }
    if (!$('#order-edit-modal').hidden) { $('#order-edit-modal').hidden = true; return; }
    closeSidebar();
  });

  /* ── live updates from other tabs / the storefront ────────────────────── */

  C.on('orderuk:catalog', function () { flashSaved(); render(); });
  C.on('orderuk:orders', function () { render(); });
    /* ── boot ─────────────────────────────────────────────────────────────── */

    showView('dashboard');

    window.OrderUKAdmin = {
      showView: showView,
      render: render,
      catalog: C,
      refresh: refreshFromServer,
      requireAdmin: requireAdmin
    };

    /* Bridges for cms.js. Exposing the toast and the confirm dialog is what
       lets the CMS screens look and behave like the rest of the dashboard
       without importing a single line from this file. */
    window.OrderUKAdminNotify = toast;
    window.OrderUKAdminConfirm = askConfirm;
    window.OrderUKAdminReloadOrders = function () {
      current = 'orders';
      refreshFromServer().then(function () { renderOrders(); });
    };

    /* Paint from the cache immediately, then replace it with the server's
       copy once an admin session is confirmed. This is the same instant-then-
       correct shape the storefront uses, so a slow API never blanks the page. */
    if (online) {
      A.probe().then(function (reachable) {
        if (!reachable) {
          banner('Cannot reach the Order.uk API — showing the cached catalog, and edits will not save.', 'warn');
          return;
        }
        requireAdmin().then(function (allowed) {
          if (allowed) refreshFromServer();
        });
      });
    }
  })();
