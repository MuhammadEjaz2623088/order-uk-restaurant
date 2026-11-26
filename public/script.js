'use strict';

/* =========================================================================
   CART ENGINE
   -------------------------------------------------------------------------
   Persistent basket shared by index / order / product-detail / checkout.
   Single source of truth is LocalStorage; every view (header badge, drawer,
   order.html basket panel, checkout summary) is a projection of that store.

   This block is deliberately self-contained and page-agnostic so script.js can
   be loaded on every page. The home-page-only features further down are gated
   behind <body data-page="home"> because the scroll-reveal sets every <section>
   to opacity:0, which would blank out pages that bring their own animation.
   ========================================================================= */
(function cartEngine() {
  var STORAGE_KEY   = 'order_uk_cart';
  var DELIVERY_FEE  = 150;    // Rs., flat, waived when the basket is empty
  var TAX_RATE      = 0.20;   // applied to the food subtotal
  var MAX_QTY       = 20;

  /* Heroicons trash path, with the elliptical-arc flags spaced out. The
     compressed upstream form ("a2 2 0 01-1.995-1.858") still renders, but
     Chrome logs an arc-flag parse error for it on every draw. */
  var TRASH_D = 'M19 7l-.867 12.142A2 2 0 0 1 16.138 21H7.862a2 2 0 0 1 -1.995 -1.858' +
                'L5 7m5 4v6m4-6v6m1-10V4a1 1 0 0 0 -1 -1h-4a1 1 0 0 0 -1 1v3M4 7h16';

  /* ---------------------------------------------------------------- utils */
  function r2(n) {
    var v = Number(n);
    if (!isFinite(v)) return 0;
    return Math.round((v + Number.EPSILON) * 100) / 100;
  }

  /* Thousands grouping without relying on the host locale, so the output is
     "Rs. 1,450" everywhere rather than "Rs 1,450" or a lakh/crore grouping. */
  function group(n) {
    var s = String(Math.abs(Math.round(Number(n) || 0)));
    var out = '';
    var c = 0;
    for (var i = s.length - 1; i >= 0; i--) {
      out = s.charAt(i) + out;
      if (++c % 3 === 0 && i > 0) out = ',' + out;
    }
    return (Number(n) < 0 ? '-' : '') + out;
  }

  /* Rupees are whole units here, so no decimal part is shown. */
  function money(n) {
    return 'Rs. ' + group(n);
  }


  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function onReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  }

  /* ------------------------------------------------- header-cart badge */
  /* The top navigation pill is a projection of the same basket, but it reads
     the canonical key the task specifies ('orderuk_cart') and falls back to
     the legacy key this engine used to write, so an existing basket keeps
     showing rather than resetting to zero on first load. */
  function readHeaderCart() {
    try {
      var raw = window.localStorage.getItem('orderuk_cart')
            || window.localStorage.getItem('order_uk_cart');
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var price = Number(it.price);
        var qty = Math.floor(Number(it.quantity));
        if (!isFinite(price) || price < 0) return;
        if (!isFinite(qty) || qty < 1) qty = 1;
        out.push({ price: price, quantity: Math.min(qty, MAX_QTY) });
      });
      return out;
    } catch (err) {
      return [];
    }
  }

  function updateHeaderCart() {
    var items = readHeaderCart();
    var count = 0;
    var total = 0;
    items.forEach(function (i) {
      count += i.quantity;
      total += i.price * i.quantity;
    });
    total = r2(total);

    var hdrCount = document.getElementById('header-cart-count');
    var hdrTotal = document.getElementById('header-cart-total');

    if (hdrCount) {
      hdrCount.textContent = count + (count === 1 ? ' item' : ' items');
    }
    if (hdrTotal) {
      hdrTotal.textContent = 'Rs. ' + Number(total || 0).toLocaleString('en-US');
    }

    /* Keep the trigger buttons themselves in sync so assistive tech and any
       JS reading data-cart-count see the live values without a re-query.
       order.html uses #cart-badge, the other pages use #cart-btn. */
    var cartBadge = document.getElementById('cart-badge');
    if (cartBadge) {
      cartBadge.setAttribute('data-cart-count', String(count));
      cartBadge.setAttribute('aria-label',
        'Open basket, ' + count + ' item' + (count === 1 ? '' : 's') +
        ', Rs. ' + Number(total || 0).toLocaleString('en-US'));
    }
    var cartBtn = document.getElementById('cart-btn');
    if (cartBtn) {
      cartBtn.setAttribute('data-cart-count', String(count));
      cartBtn.setAttribute('aria-label',
        'Open basket, ' + count + ' item' + (count === 1 ? '' : 's') +
        ', Rs. ' + Number(total || 0).toLocaleString('en-US'));
    }
  }

  /* -------------------------------------------------------------- storage */
  /* Every access is guarded: Safari private mode and disabled-storage setups
     throw on setItem, and a corrupt value must never break the page. */
  function read() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var price = Number(it.price);
        var qty = Math.floor(Number(it.quantity));
        if (!isFinite(price) || price < 0) return;
        if (!isFinite(qty) || qty < 1) qty = 1;
        out.push({
          id:       String(it.id || makeId(it.title, it.size)),
          /* menuItem and toppings must survive the round trip through storage:
             they are what the API needs to price the line and reproduce the
             order. Dropping them here made every re-read line unpriceable. */
          menuItem: String(it.menuItem || ''),
          title:    String(it.title || 'Item'),
          size:     String(it.size || ''),
          price:    r2(price),
          quantity: Math.min(qty, MAX_QTY),
          toppings: Array.isArray(it.toppings)
            ? it.toppings.filter(function (t) { return typeof t === 'string' && t; }).slice(0, 8)
            : [],
          image:    String(it.image || '')
        });
      });
      return out;
    } catch (err) {
      return [];
    }
  }

  /* Same-tab change notification. The native `storage` event only fires in
     *other* tabs, so checkout.html could not re-quote its totals when the
     basket changed without this. */
  var changeListeners = [];
  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    changeListeners.push(fn);
    return function off() {
      var i = changeListeners.indexOf(fn);
      if (i !== -1) changeListeners.splice(i, 1);
    };
  }
  function emitChange() {
    var snapshot = read();
    changeListeners.slice().forEach(function (fn) {
      try { fn(snapshot); } catch (e) { /* a bad listener must not break the basket */ }
    });
    try {
      window.dispatchEvent(new CustomEvent('orderuk:cart-change', { detail: { items: snapshot } }));
    } catch (e) {}
  }

  function write(items) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      emitChange();
      return true;
    } catch (err) {
      return false;
    }
  }

  /* Same title+size is the same line, so re-adding bumps quantity. */
  function makeId(title, size) {
    return String(title || 'item').trim().toLowerCase() + '::' + String(size || '').trim().toLowerCase();
  }

  /* --------------------------------------------------------------- totals */
  function totals(items) {
    items = items || read();
    var subtotal = 0;
    var count = 0;
    items.forEach(function (i) {
      subtotal += i.price * i.quantity;
      count += i.quantity;
    });
    subtotal = r2(subtotal);
    var delivery = items.length ? DELIVERY_FEE : 0;
    var tax = Math.round(subtotal * TAX_RATE);
    return {
      count: count,
      lines: items.length,
      subtotal: subtotal,
      delivery: r2(delivery),
      tax: tax,
      total: r2(subtotal + delivery + tax)
    };
  }

  /* ------------------------------------------------------------- mutation */

  /* A Mongo _id means the item came from the API catalog, so checkout can
     reference the real product. Anything else (a locally seeded card) has no
     server identity and is priced from the cached catalog instead. */
  function isMongoId(v) { return /^[0-9a-f]{24}$/i.test(String(v || '')); }

  function add(item) {
    var items = read();
    var menuItem = isMongoId(item.menuItem) ? item.menuItem
                : (isMongoId(item.id) ? item.id : '');

    /* The line id is the dedupe key and must stay distinct per size, so a
       customer picking Small then Medium gets two lines rather than one
       merged line whose size is whichever was chosen first. */
    var id = menuItem ? (menuItem + '::' + (item.size || '')) : makeId(item.title, item.size);
    var existing = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) { existing = items[i]; break; }
    }
    if (existing) {
      existing.quantity = Math.min(existing.quantity + (Number(item.quantity) || 1), MAX_QTY);
      /* Toppings can differ between two adds of the same line; keep the union
         so the server prices what the customer actually chose. */
      if (item.toppings && item.toppings.length) {
        var merged = existing.toppings || [];
        item.toppings.forEach(function (t) {
          if (merged.indexOf(t) === -1) merged.push(t);
        });
        existing.toppings = merged;
      }
    } else {
      items.push({
        id: id,
        menuItem: menuItem,
        title: String(item.title || 'Item'),
        size: String(item.size || ''),
        price: r2(item.price),
        quantity: Math.min(Math.max(1, Math.floor(Number(item.quantity) || 1)), MAX_QTY),
        toppings: item.toppings ? item.toppings.slice(0) : [],
        image: String(item.image || '')
      });
    }
    write(items);
    render();
    updateHeaderCart();
    return items;
  }

  function setQty(id, qty) {
    var items = read();
    var next = Math.floor(Number(qty));
    if (!isFinite(next)) return;
    var idx = -1;
    for (var i = 0; i < items.length; i++) { if (items[i].id === id) { idx = i; break; } }
    if (idx === -1) return;

    if (next <= 0) { items.splice(idx, 1); }
    else { items[idx].quantity = Math.min(next, MAX_QTY); }

    write(items);
    render();
    updateHeaderCart();
  }

  function remove(id) {
    var items = read().filter(function (i) { return i.id !== id; });
    write(items);
    render();
    updateHeaderCart();
  }

  function clear() {
    write([]);
    render();
    updateHeaderCart();
  }

  /* ---------------------------------------------------------------- toast */
  var toastTimer = null;
  function toast(message) {
    var el = document.getElementById('ouc-cart-toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('ouc-toast-on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('ouc-toast-on');
    }, 2400);
  }

  /* ---------------------------------------------------------------- styles
     Injected rather than Tailwind utilities: the drawer must render identically
     regardless of when the Tailwind CDN observer happens to run, and these
     names are namespaced so they cannot collide with the design system. */
  var CSS = [
    '.ouc-overlay{position:fixed;inset:0;background:rgba(3,8,29,.55);backdrop-filter:blur(2px);',
      'z-index:10000;opacity:0;visibility:hidden;transition:opacity .28s ease,visibility .28s ease}',
    '.ouc-overlay.ouc-open{opacity:1;visibility:visible}',
    '.ouc-drawer{position:fixed;top:0;right:0;bottom:0;width:100%;max-width:420px;background:#FBFBFB;',
      'z-index:10001;display:flex;flex-direction:column;transform:translateX(100%);',
      'transition:transform .3s cubic-bezier(.4,0,.2,1);box-shadow:-8px 0 30px rgba(3,8,29,.18)}',
    '.ouc-drawer.ouc-open{transform:translateX(0)}',
    '.ouc-drawer-head{background:#03081D;color:#fff;padding:18px 20px;display:flex;',
      'align-items:center;justify-content:space-between;gap:12px;flex:0 0 auto}',
    '.ouc-drawer-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px;-webkit-overflow-scrolling:touch}',
    '.ouc-drawer-foot{flex:0 0 auto;background:#fff;border-top:1px solid #E5E7EB;padding:16px 20px 20px}',
    '.ouc-x{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.22);color:#fff;',
      'width:32px;height:32px;border-radius:999px;display:inline-flex;align-items:center;',
      'justify-content:center;cursor:pointer;flex:0 0 auto;transition:background .2s}',
    '.ouc-x:hover{background:rgba(255,255,255,.24)}',
    '.ouc-line{display:flex;gap:12px;padding:12px;background:#fff;border:1px solid #E5E7EB;',
      'border-radius:16px;margin-bottom:10px}',
    '.ouc-thumb{width:56px;height:56px;border-radius:14px;object-fit:cover;flex:0 0 auto;',
      'background:#F3F4F6;display:flex;align-items:center;justify-content:center;',
      'color:#03081D;font-weight:800;font-size:12px;overflow:hidden}',
    '.ouc-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
    '.ouc-qty{display:inline-flex;align-items:center;gap:4px;background:#F3F4F6;border-radius:999px;padding:2px}',
    '.ouc-qty button{width:44px;height:44px;border-radius:999px;border:0;background:#fff;cursor:pointer;',
      'color:#03081D;font-weight:800;font-size:15px;line-height:1;display:inline-flex;',
      'align-items:center;justify-content:center;transition:background .15s}',
    '.ouc-qty button:hover{background:#FC8A06;color:#fff}',
    '.ouc-qty button:disabled{opacity:.4;cursor:not-allowed}',
    '.ouc-qty span{min-width:34px;text-align:center;font-weight:800;font-size:13px;color:#03081D}',
    '.ouc-trash{background:none;border:0;color:#9CA3AF;cursor:pointer;padding:4px;border-radius:8px;',
      'transition:color .15s,background .15s;flex:0 0 auto}',
    '.ouc-trash:hover{color:#DC2626;background:#FEF2F2}',
    '.ouc-cta{width:100%;background:#FC8A06;color:#fff;font-weight:800;font-size:15px;',
      'padding:15px;border-radius:16px;border:0;cursor:pointer;margin-top:14px;',
      'box-shadow:0 6px 16px rgba(252,138,6,.32);transition:filter .2s}',
    '.ouc-cta:hover{filter:brightness(.95)}',
    '.ouc-cta:disabled{background:#9CA3AF;box-shadow:none;cursor:not-allowed}',
    '.ouc-tot{display:flex;justify-content:space-between;font-size:13px;color:#6B7280;margin-bottom:6px}',
    '.ouc-tot.grand{border-top:1px solid #E5E7EB;margin-top:10px;padding-top:12px;font-size:15px;',
      'font-weight:800;color:#03081D}',
    '.ouc-tot.grand span:last-child{color:#FC8A06;font-size:20px;font-weight:900}',
    '.ouc-toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,16px);background:#03081D;',
      'color:#fff;font-size:13px;font-weight:600;padding:11px 18px;border-radius:999px;',
      'z-index:10002;opacity:0;visibility:hidden;transition:opacity .25s,transform .25s,visibility .25s;',
      'max-width:90vw;text-align:center}',
    '.ouc-toast.ouc-toast-on{opacity:1;visibility:visible;transform:translate(-50%,0)}',
    '.ouc-empty{text-align:center;padding:56px 20px;color:#9CA3AF}',
    /* badge count */
    '.ouc-count{display:inline-block;min-width:18px;padding:0 5px;border-radius:999px;',
      'background:#FC8A06;color:#fff;font-size:11px;font-weight:800;text-align:center;line-height:18px}',
    '.ouc-bump{animation:oucBump .3s ease}',
    '@keyframes oucBump{0%{transform:scale(1)}40%{transform:scale(1.18)}100%{transform:scale(1)}}'
  ].join('');

  function injectStyles() {
    if (document.getElementById('ouc-cart-style')) return;
    var s = document.createElement('style');
    s.id = 'ouc-cart-style';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ---------------------------------------------------------------- drawer */
  var DRAWER_HTML =
    '<div class="ouc-overlay" id="ouc-cart-overlay" hidden-focus=""></div>' +
    '<aside class="ouc-drawer" id="ouc-cart-drawer" role="dialog" aria-modal="true" ' +
      'aria-labelledby="ouc-cart-title" aria-hidden="true">' +
      '<div class="ouc-drawer-head">' +
        '<div>' +
          '<h2 id="ouc-cart-title" style="margin:0;font-size:17px;font-weight:800">Your basket</h2>' +
          '<p id="ouc-cart-sub" style="margin:2px 0 0;font-size:12px;opacity:.75">0 items</p>' +
        '</div>' +
        '<button type="button" class="ouc-x" id="ouc-cart-close" aria-label="Close basket">' +
          '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" ' +
          'stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="ouc-drawer-body" id="ouc-cart-items"></div>' +
      '<div class="ouc-drawer-foot">' +
        '<div class="ouc-tot"><span>Subtotal</span><span id="ouc-subtotal">Rs. 0</span></div>' +
        '<div class="ouc-tot"><span>Delivery</span><span id="ouc-delivery">Rs. 0</span></div>' +
        '<div class="ouc-tot"><span>Tax (20%)</span><span id="ouc-tax">Rs. 0</span></div>' +
        '<div class="ouc-tot grand"><span>Total</span><span id="ouc-total">Rs. 0</span></div>' +
        '<button type="button" class="ouc-cta" id="ouc-checkout">Proceed to Checkout</button>' +
      '</div>' +
    '</aside>' +
    '<div class="ouc-toast" id="ouc-cart-toast" role="status" aria-live="polite"></div>';

  function injectDrawer() {
    if (document.getElementById('ouc-cart-drawer')) return;
    injectStyles();
    var host = document.createElement('div');
    host.id = 'ouc-cart-root';
    host.innerHTML = DRAWER_HTML;
    document.body.appendChild(host);
    bindDrawer();
  }

  var lastFocus = null;

  function open() {
    var drawer = document.getElementById('ouc-cart-drawer');
    var overlay = document.getElementById('ouc-cart-overlay');
    if (!drawer || !overlay) return;
    lastFocus = document.activeElement;
    /* order.html locks scroll with its own body.modal-open for its modals, so
       only remove the class we added ourselves. */
    if (!document.body.classList.contains('modal-open')) {
      document.body.classList.add('modal-open');
      drawer.dataset.oucLock = '1';
    }
    overlay.classList.add('ouc-open');
    drawer.classList.add('ouc-open');
    drawer.setAttribute('aria-hidden', 'false');
    render();
    var close = document.getElementById('ouc-cart-close');
    if (close) close.focus();
  }

  function close() {
    var drawer = document.getElementById('ouc-cart-drawer');
    var overlay = document.getElementById('ouc-cart-overlay');
    if (!drawer) return;
    overlay.classList.remove('ouc-open');
    drawer.classList.remove('ouc-open');
    drawer.setAttribute('aria-hidden', 'true');
    if (drawer.dataset.oucLock === '1') {
      document.body.classList.remove('modal-open');
      delete drawer.dataset.oucLock;
    }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function bindDrawer() {
    var drawer = document.getElementById('ouc-cart-drawer');
    var overlay = document.getElementById('ouc-cart-overlay');
    if (!drawer) return;

    document.getElementById('ouc-cart-close').addEventListener('click', close);
    overlay.addEventListener('click', close);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('ouc-open')) close();
    });

    /* Delegated at document level so re-rendered rows never need rebinding and
       so order.html's own #basket-items panel works from the same handler as
       the drawer's #ouc-cart-items list. */
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ouc-act]');
      if (!btn) return;
      var id = btn.getAttribute('data-ouc-id');
      var act = btn.getAttribute('data-ouc-act');
      if (act === 'inc') setQty(id, currentQty(id) + 1);
      else if (act === 'dec') setQty(id, currentQty(id) - 1);
      else if (act === 'rm') { remove(id); toast('Item removed'); }
    });

    document.getElementById('ouc-checkout').addEventListener('click', function () {
      var t = totals();
      if (!t.lines) { toast('Your basket is empty'); return; }
      window.location.href = 'checkout.html';
    });

    /* Header triggers */
    document.addEventListener('click', function (e) {
      var trig = e.target.closest('#cart-btn, .cart-trigger');
      if (!trig) return;
      e.preventDefault();
      open();
    });
  }

  function currentQty(id) {
    var found = read().filter(function (i) { return i.id === id; })[0];
    return found ? found.quantity : 0;
  }

  /* -------------------------------------------------------- header badge */
  function renderBadges(t) {
    var label = t.count + (t.count === 1 ? ' item' : ' items');

    /* The header pill's count/total spans are written by updateHeaderCart()
       using the standard #header-cart-count / #header-cart-total ids, so the
       only thing left here is to sync every cart-trigger container's own
       data-cart-count and aria-label. */
    var triggers = document.querySelectorAll('#cart-btn, .cart-trigger');
    for (var i = 0; i < triggers.length; i++) {
      var el = triggers[i];
      if (el.id === 'cart-badge') continue; /* handled above */

      var c = el.querySelector('.ouc-count');
      var m = el.querySelector('.ouc-total');
      if (c && m) {
        var changed = c.textContent !== String(t.count);
        c.textContent = t.count;
        m.textContent = money(t.total);
        if (changed) {
          c.classList.remove('ouc-bump');
          void c.offsetWidth;
          c.classList.add('ouc-bump');
        }
      } else {
        el.textContent = label + ' \u00B7 ' + money(t.total);
      }
      el.setAttribute('data-cart-count', t.count);
      el.setAttribute('aria-label', 'Open basket, ' + label + ', ' + money(t.total));
    }
  }

  /* ------------------------------------------------------------- render */
  function renderDrawer(items, t) {
    var list = document.getElementById('ouc-cart-items');
    if (!list) return;

    document.getElementById('ouc-cart-sub').textContent =
      t.count + (t.count === 1 ? ' item' : ' items');

    if (!items.length) {
      list.innerHTML =
        '<div class="ouc-empty">' +
          '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
            'stroke-width="1.5" style="opacity:.5"><path stroke-linecap="round" stroke-linejoin="round" ' +
            'd="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z"/>' +
          '</svg>' +
          '<p style="margin:14px 0 0;font-size:15px;font-weight:700;color:#03081D">Your basket is empty</p>' +
          '<p style="margin:6px 0 0;font-size:13px">Add something tasty to get started.</p>' +
        '</div>';
    } else {
      var html = '';
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var thumb = it.image
          ? '<span class="ouc-thumb"><img src="' + esc(it.image) + '" alt="" loading="lazy"></span>'
          : '<span class="ouc-thumb">' + esc(it.title.charAt(0).toUpperCase()) + '</span>';
        html +=
          '<div class="ouc-line" data-ouc-line="' + esc(it.id) + '">' + thumb +
            '<div style="flex:1 1 auto;min-width:0">' +
              '<p style="margin:0;font-size:13px;font-weight:700;color:#03081D;overflow:hidden;' +
                'text-overflow:ellipsis;white-space:nowrap">' + esc(it.title) + '</p>' +
              (it.size ? '<p style="margin:1px 0 0;font-size:11px;color:#6B7280">' + esc(it.size) + '</p>' : '') +
              '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:7px;gap:8px">' +
                '<span class="ouc-qty">' +
                  '<button type="button" data-ouc-act="dec" data-ouc-id="' + esc(it.id) + '" ' +
                    'aria-label="Decrease quantity of ' + esc(it.title) + '">&minus;</button>' +
                  '<span>' + it.quantity + '</span>' +
                  '<button type="button" data-ouc-act="inc" data-ouc-id="' + esc(it.id) + '" ' +
                    'aria-label="Increase quantity of ' + esc(it.title) + '">+</button>' +
                '</span>' +
                '<span style="font-size:13px;font-weight:800;color:#03081D">' +
                  money(it.price * it.quantity) + '</span>' +
              '</div>' +
            '</div>' +
            '<button type="button" class="ouc-trash" data-ouc-act="rm" data-ouc-id="' + esc(it.id) + '" ' +
              'aria-label="Remove ' + esc(it.title) + ' from basket">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
              'stroke-linecap="round" stroke-linejoin="round"><path d="' + TRASH_D + '"/></svg>' +
            '</button>' +
          '</div>';
      }
      list.innerHTML = html;
    }

    document.getElementById('ouc-subtotal').textContent = money(t.subtotal);
    document.getElementById('ouc-delivery').textContent = money(t.delivery);
    document.getElementById('ouc-tax').textContent = money(t.tax);
    document.getElementById('ouc-total').textContent = money(t.total);

    var cta = document.getElementById('ouc-checkout');
    cta.disabled = !items.length;
    cta.textContent = items.length ? 'Proceed to Checkout' : 'Basket is empty';
  }

  /* ------------------------------------------------- order.html projection
     order.html already renders a basket panel. Rather than run a second,
     competing basket, the engine writes into those existing nodes and keeps
     the modal totals order.html's pizza/toppings/instructions modals expect. */
  function renderOrderBasket(items, t) {
    var ul = document.getElementById('basket-items');
    if (!ul) return;

    if (!items.length) {
      ul.innerHTML = '<li class="py-6 text-center text-gray-400 text-xs">Your basket is empty</li>';
    } else {
      var html = '';
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var thumb = it.image
          ? '<span class="ouc-thumb" style="width:34px;height:34px;border-radius:10px"><img src="' +
              esc(it.image) + '" alt="" loading="lazy"></span>'
          : '<span class="ouc-thumb" style="width:34px;height:34px;border-radius:10px">' +
              esc(it.title.charAt(0).toUpperCase()) + '</span>';
        html +=
          '<li class="basket-item flex items-center gap-2 py-2.5 ' +
            (i < items.length - 1 ? 'border-b border-gray-100 ' : '') +
            'border-gray-100" data-name="' + esc(it.title) + '" data-price="' + it.price + '">' +
            thumb +
            '<div class="flex-1 min-w-0">' +
              '<p class="text-[#03081D] text-xs font-semibold truncate">' + esc(it.title) + '</p>' +
              (it.size ? '<p class="text-gray-400 text-[10px]">' + esc(it.size) + '</p>' : '') +
              '<span class="ouc-qty" style="margin-top:5px">' +
                '<button type="button" data-ouc-act="dec" data-ouc-id="' + esc(it.id) + '" ' +
                  'aria-label="Decrease quantity of ' + esc(it.title) + '">&minus;</button>' +
                '<span>' + it.quantity + '</span>' +
                '<button type="button" data-ouc-act="inc" data-ouc-id="' + esc(it.id) + '" ' +
                  'aria-label="Increase quantity of ' + esc(it.title) + '">+</button>' +
              '</span>' +
            '</div>' +
            '<span class="text-[#03081D] font-bold text-xs shrink-0">' + money(it.price * it.quantity) + '</span>' +
            '<button class="ouc-trash remove-btn" data-ouc-act="rm" data-ouc-id="' + esc(it.id) + '" ' +
              'aria-label="Remove ' + esc(it.title) + '">' +
              '<svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" ' +
              'stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" ' +
              'd="' + TRASH_D + '"/></svg>' +
            '</button>' +
          '</li>';
      }
      ul.innerHTML = html;
    }

    function set(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; }
    set('subtotal', money(t.subtotal));
    set('basket-total', money(t.total));
    set('basket-count-badge', t.count);
    set('hdr-count', t.count + (t.count === 1 ? ' item' : ' items'));
    set('hdr-total', money(t.total));
    set('mob-basket-count', t.count);
    set('mob-basket-total', money(t.total));

    /* keep order.html's own modals in step, as its renderBasket did */
    set('pizza-modal-total', money(t.total));
    set('toppings-total', money(t.total));
    set('instructions-total', money(t.total));
  }

  /* ------------------------------------------------ checkout.html summary */
  function renderCheckout(items, t) {
    var sumSub = document.getElementById('sum-subtotal');
    if (!sumSub) return;

    var ul = document.getElementById('sum-items');
    if (ul) {
      if (!items.length) {
        ul.innerHTML = '<li class="text-center text-gray-400 text-xs py-6">Your basket is empty</li>';
      } else {
        var html = '';
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          var badge = '<span class="w-12 h-12 rounded-2xl bg-navy flex items-center justify-center shrink-0">' +
            '<span class="text-primary font-black text-lg leading-none">' + it.quantity + '</span></span>';
          html +=
            '<li class="flex items-start gap-3">' + badge +
              '<span class="flex-1 min-w-0">' +
                '<span class="block text-navy font-bold text-sm truncate">' + esc(it.title) + '</span>' +
                '<span class="block text-gray-500 text-xs">' + esc(it.size || 'Standard') + '</span>' +
              '</span>' +
              '<span class="text-navy font-bold text-sm tabular-nums">' + money(it.price * it.quantity) + '</span>' +
            '</li>';
        }
        ul.innerHTML = html;
      }
    }

    sumSub.textContent = money(t.subtotal);
    var del = document.getElementById('sum-delivery');
    if (del) del.textContent = money(t.delivery);
    var tax = document.getElementById('sum-tax');
    if (tax) tax.textContent = money(t.tax);
    var tot = document.getElementById('sum-total');
    if (tot) tot.textContent = money(t.total);

    var meta = document.getElementById('sum-meta');
    if (meta) {
      meta.textContent = t.count + (t.count === 1 ? ' item' : ' items') + ' \u00B7 Tandoori Pizza Islamabad';
    }

    var pay = document.getElementById('sum-pay');
    if (pay) pay.disabled = !items.length;
  }

  function render() {
    var items = read();
    var t = totals(items);
    renderBadges(t);
    renderDrawer(items, t);
    renderOrderBasket(items, t);
    renderCheckout(items, t);
  }

  /* One-time migration: order.html ships three static demo rows in
     #basket-items. Adopt them so the page keeps its look, but only when the
     real basket has never been used. */
  function seedLegacyBasket() {
    if (read().length) return;
    var ul = document.getElementById('basket-items');
    if (!ul) return;
    var rows = ul.querySelectorAll('.basket-item[data-name][data-price]');
    if (!rows.length) return;
    var items = [];
    for (var i = 0; i < rows.length; i++) {
      var name = rows[i].getAttribute('data-name');
      var price = parseFloat(rows[i].getAttribute('data-price'));
      if (!name || !isFinite(price)) continue;
      items.push({ title: name, size: '', price: price, quantity: 1, image: '' });
    }
    if (items.length) write(items);
  }

  /* ----------------------------------------------------------- public API */
  var api = {
    add: add,
    remove: remove,
    setQty: setQty,
    clear: clear,
    getItems: read,
    getTotals: function () { return totals(); },
    render: render,
    /* Subscribe to same-tab basket changes; returns an unsubscribe fn. */
    onChange: onChange,
    open: open,
    close: close,
    toast: toast,
    money: money,
    addToCart: function (item) {              /* legacy entry point */
      add(item);
      toast(item.title + ' added to basket');
    }
  };
  window.OrderUKCart = api;
  window.addToCart = api.addToCart;

  /* Other tabs / windows share the same store. */
  window.addEventListener('storage', function (e) {
    if (e.key === STORAGE_KEY || e.key === 'orderuk_cart') {
      render();
      updateHeaderCart();
    }
  });

  onReady(function () {
    injectDrawer();
    seedLegacyBasket();
    render();
    updateHeaderCart();
    /* Keep the header pill in sync with any same-tab mutation, not just the
       ones this engine's own add/remove/clear go through. */
    if (typeof onChange === 'function') onChange(updateHeaderCart);
  });
})();


/* =========================================================================
   HOME PAGE ONLY
   -------------------------------------------------------------------------
   Gated on <body data-page="home">. The scroll-reveal in particular sets
   every <section> to opacity:0, so running it on order/product-detail/
   checkout would blank content that those pages animate themselves.
   ========================================================================= */
document.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.page !== 'home') return;

  /* =========================================================
     MOBILE MENU TOGGLE
     ========================================================= */
  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileMenu    = document.getElementById('mobile-menu');

  if (mobileMenuBtn && mobileMenu) {
    mobileMenuBtn.addEventListener('click', () => {
      mobileMenu.classList.toggle('hidden');
    });

    // Close on outside click
    document.addEventListener('click', (e) => {
      if (!mobileMenuBtn.contains(e.target) && !mobileMenu.contains(e.target)) {
        mobileMenu.classList.add('hidden');
      }
    });
  }

  /* =========================================================
     NAVBAR — ACTIVE LINK ON SCROLL
     ========================================================= */
  const navLinks = document.querySelectorAll('.nav-link');
  const sections = ['deals', 'categories', 'restaurants', 'faq'];

  window.addEventListener('scroll', () => {
    let current = '';
    sections.forEach(id => {
      const el = document.getElementById(id);
      if (el && window.scrollY >= el.offsetTop - 80) {
        current = id;
      }
    });

    navLinks.forEach(link => {
      link.classList.remove('active', 'bg-primary', 'text-white');
      link.classList.add('text-gray-300');

      const href = link.getAttribute('href') || '';
      if (current && href === `#${current}`) {
        link.classList.add('bg-primary', 'text-white');
        link.classList.remove('text-gray-300');
      }
    });

    // Home link active when at top
    if (!current) {
      const homeLink = document.querySelector('.nav-link[href="#"]');
      if (homeLink) {
        homeLink.classList.add('bg-primary', 'text-white');
        homeLink.classList.remove('text-gray-300');
      }
    }
  });

  /* =========================================================
     DEAL CATEGORY TABS
     ========================================================= */
  const dealTabs  = document.querySelectorAll('.deal-tab');
  const dealCards = document.querySelectorAll('.deal-card');

  dealTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      // Update tab active state
      dealTabs.forEach(t => {
        t.classList.remove('active-tab', 'bg-primary', 'text-white');
        t.classList.add('bg-gray-100', 'text-gray-600');
      });
      tab.classList.add('active-tab', 'bg-primary', 'text-white');
      tab.classList.remove('bg-gray-100', 'text-gray-600');

      // Animate cards (simple show/hide for demo — extend with real data filters)
      dealCards.forEach((card, i) => {
        card.style.opacity = '0';
        card.style.transform = 'translateY(12px)';
        setTimeout(() => {
          card.style.transition = 'opacity 0.35s ease, transform 0.35s ease';
          card.style.opacity = '1';
          card.style.transform = 'translateY(0)';
        }, i * 80);
      });
    });
  });

  /* =========================================================
     FAQ TABS
     ========================================================= */
  const faqTabs = document.querySelectorAll('.faq-tab');

  faqTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      faqTabs.forEach(t => {
        t.classList.remove('active-faq-tab', 'bg-primary', 'text-white');
        t.classList.add('text-gray-500');
      });
      tab.classList.add('active-faq-tab', 'bg-primary', 'text-white');
      tab.classList.remove('text-gray-500');
    });
  });

  /* =========================================================
     FAQ ACCORDION
     ========================================================= */
  const accordionBtns = document.querySelectorAll('.accordion-btn');

  accordionBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-target');
      const content  = document.getElementById(targetId);
      const icon     = btn.querySelector('.accordion-icon');
      const item     = btn.closest('.accordion-item');

      if (!content) return;

      const isOpen = item.classList.contains('is-open');

      // Close all
      accordionBtns.forEach(b => {
        const tId = b.getAttribute('data-target');
        const c   = document.getElementById(tId);
        const ic  = b.querySelector('.accordion-icon');
        const it  = b.closest('.accordion-item');

        if (c) {
          c.classList.add('hidden');
          c.classList.remove('open');
        }
        if (ic) ic.classList.remove('rotated');
        if (it) it.classList.remove('is-open');
      });

      // Open clicked (toggle)
      if (!isOpen) {
        content.classList.remove('hidden');
        // Small delay to let display:block take effect before transition
        requestAnimationFrame(() => {
          content.classList.add('open');
        });
        icon.classList.add('rotated');
        item.classList.add('is-open');
      }
    });
  });

  // Open first accordion by default
  const firstBtn = document.querySelector('.accordion-btn');
  if (firstBtn) firstBtn.click();

  /* =========================================================
     STATS COUNTER ANIMATION
     ========================================================= */
  const statItems = document.querySelectorAll('.stat-item p[data-target]');

  const formatNumber = (num) => {
    if (num >= 1000) {
      return num.toLocaleString();
    }
    return num.toString();
  };

  const animateCounter = (el) => {
    const target   = parseInt(el.getAttribute('data-target'), 10);
    const suffix   = el.querySelector('span') ? el.querySelector('span').outerHTML : '';
    const duration = 2000; // ms
    const steps    = 60;
    const increment = target / steps;
    let current    = 0;
    let step       = 0;

    const timer = setInterval(() => {
      step++;
      current = Math.min(Math.round(increment * step), target);
      el.innerHTML = formatNumber(current) + suffix;

      if (current >= target) {
        clearInterval(timer);
        el.innerHTML = formatNumber(target) + suffix;
      }
    }, duration / steps);
  };

  // Use IntersectionObserver to trigger counters when visible
  const statsSection = document.querySelector('.bg-primary.py-10');

  if (statsSection && 'IntersectionObserver' in window) {
    let counted = false;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting && !counted) {
          counted = true;
          statItems.forEach(el => animateCounter(el));
          observer.disconnect();
        }
      });
    }, { threshold: 0.3 });

    observer.observe(statsSection);
  }

  /* =========================================================
     SCROLL REVEAL — fade in sections as they enter viewport
     ========================================================= */
  const revealEls = document.querySelectorAll(
    'section, .deal-card, .category-card, .restaurant-brand-card, .process-card'
  );

  if ('IntersectionObserver' in window) {
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.style.opacity = '1';
          entry.target.style.transform = 'translateY(0)';
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08 });

    /* Anything already on screen at load is shown straight away.
       Without this, a cold load of index.html#deals lands on a section that
       was just set to opacity 0 and stays blank until the observer's first
       callback lands. */
    const alreadyVisible = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.top < window.innerHeight && rect.bottom > 0;
    };

    const revealNow = (el) => {
      if (!el) return;
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    };

    /* On a deep link the target's own cards must appear with it, otherwise the
       section reveals but looks empty while they wait on the observer. */
    const revealTargetAndChildren = (el) => {
      if (!el) return;
      revealNow(el);
      el.querySelectorAll('.deal-card, .category-card, .restaurant-brand-card, .process-card')
        .forEach(revealNow);
    };

    const hashTarget = () => {
      const id = window.location.hash.replace('#', '');
      return id ? document.getElementById(id) : null;
    };

    revealEls.forEach((el, i) => {
      el.style.transition = `opacity 0.55s ease ${(i % 6) * 0.07}s, transform 0.55s ease ${(i % 6) * 0.07}s`;

      if (alreadyVisible(el)) {
        revealNow(el);
        return;
      }

      el.style.opacity = '0';
      el.style.transform = 'translateY(20px)';
      revealObserver.observe(el);
    });

    /* Guarantee the deep-link target is visible once the page has settled,
       even if images shifted the layout after the fragment scroll. */
    const settleHashTarget = () => revealTargetAndChildren(hashTarget());

    if (document.readyState === 'complete') {
      settleHashTarget();
    } else {
      window.addEventListener('load', settleHashTarget);
    }
  }

  /* =========================================================
     SEARCH BAR — Islamabad sector validation feedback
     ========================================================= */

  /* Islamabad sectors are written many ways in the wild ("F7", "F-7",
     "f-7 markaz"), so normalise before matching instead of demanding one
     exact spelling. This keeps the input tolerant rather than fussy. */
  function normaliseSector(v) {
    var s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ').toUpperCase();
    s = s.replace(/\s*-\s*/g, '-');          // "F - 7"  -> "F-7"
    s = s.replace(/^([A-Z]{1,2})(\d)/, '$1-$2'); // "F7" -> "F-7"
    return s;
  }
  var sectorRegex = /^[A-Z]{1,2}-\d{1,2}(\s+[A-Z][A-Z ]*)?$/;

  const searchInput = document.querySelector('input[placeholder*="sector" i], input[placeholder*="postcode" i]');

  // Find the actual search button (sibling after input wrapper)
  const heroSearch = document.querySelector('.hero-section button');

  if (heroSearch && searchInput) {
    heroSearch.addEventListener('click', () => {
      const val = searchInput.value.trim();

      if (!val) {
        searchInput.placeholder = 'Please enter your sector...';
        searchInput.classList.add('placeholder-red-400');
        return;
      }
      if (!sectorRegex.test(normaliseSector(val))) {
        searchInput.style.color = '#ef4444';
        searchInput.value = '';
        searchInput.placeholder = 'Invalid sector — try F-7 Markaz';
        return;
      }

      // Valid — animate button
      heroSearch.textContent = '✓ Searching...';
      heroSearch.style.background = '#22c55e';
      setTimeout(() => {
        heroSearch.textContent = 'Search';
        heroSearch.style.background = '';
        searchInput.style.color = '';
      }, 2000);
    });

    // Reset on input
    searchInput.addEventListener('input', () => {
      searchInput.style.color = '';
      searchInput.placeholder = 'Enter your sector...';
    });
  }

  /* =========================================================
     NEWSLETTER SUBSCRIBE (demo feedback)
     ========================================================= */
  const newsletterInput = document.querySelector('input[type="email"]');
  const newsletterBtn   = newsletterInput?.parentElement?.querySelector('button');

  if (newsletterBtn && newsletterInput) {
    newsletterBtn.addEventListener('click', () => {
      const email = newsletterInput.value.trim();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!email || !emailRegex.test(email)) {
        newsletterInput.placeholder = 'Please enter a valid email';
        return;
      }

      newsletterBtn.textContent = '✓ Done!';
      newsletterBtn.style.background = '#22c55e';
      newsletterInput.value = '';
      newsletterInput.placeholder = 'Thanks for subscribing!';

      setTimeout(() => {
        newsletterBtn.textContent = 'Subscribe';
        newsletterBtn.style.background = '';
        newsletterInput.placeholder = 'Your email address';
      }, 3000);
    });
  }

});
