/**
 * Order.uk Admin — the content management half of the dashboard.
 *
 * Split from admin.js rather than appended to it. admin.js is the original
 * orders-and-catalog screen; this file is everything a CMS needs on top of
 * that — restaurants, media, users, settings and the activity log. Keeping
 * them apart means neither file becomes unreadable, and the new screens can be
 * reasoned about without reading the order logic.
 *
 * Everything here follows the same rules as the rest of the dashboard:
 *   - no raw fetch; api.js and sync.js own the transport
 *   - every write resolves to { ok, error } and never throws
 *   - the server is the authority; after a save the list re-reads it
 */
(function (global) {
  'use strict';

  var A = global.OrderUKApi;
  var D = global.OrderUKData;
  var C = global.OrderUKCatalog;

  if (!A || !D) return; /* api.js or sync.js failed to load; admin.js says so */

  var doc = document;
  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* Same name as admin.js's helper, defined here too so this file never has to
     reach across into the other one. It is a pure function; duplicating it is
     cheaper than coupling the two. */
  function attr(v) { return esc(v); }
  function money(n) {
    if (C && C.money) return C.money(n);
    return 'Rs. ' + Math.round(Number(n) || 0);
  }
  function bytes(n) {
    var v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    return (v / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function when(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d)) return '—';
    var diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  var notify = function (msg, kind) {
    if (global.OrderUKAdminNotify) global.OrderUKAdminNotify(msg, kind);
  };
  function confirmAsk(title, body, okLabel) {
    if (global.OrderUKAdminConfirm) return global.OrderUKAdminConfirm(title, body, okLabel);
    return Promise.resolve(window.confirm(body || title));
  }

  /* Server-side list state, so filters survive a re-render. */
  var state = {
    restaurants: [],
    media: [],
    users: [],
    audit: [],
    usersQ: '',
    usersRole: '',
    auditResource: '',
    settings: null,
    loaded: {},
  };

  /* ── restaurants ───────────────────────────────────────────────────────── */

  function renderRestaurants() {
    var host = $('#restaurant-list');
    if (!host) return;

    if (!state.loaded.restaurants) {
      host.innerHTML = '<p class="text-sm text-gray-500">Loading…</p>';
      loadRestaurants();
      return;
    }
    if (!state.restaurants.length) {
      host.innerHTML = empty('No restaurants yet', 'Add one to start building the platform.');
      return;
    }

    host.innerHTML = state.restaurants.map(function (r) {
      var statusTone = r.status === 'open' ? 'green' : r.status === 'closed' ? 'gray' : 'red';
      return '' +
        '<div class="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex flex-wrap items-center gap-4">' +
          '<img src="' + attr(r.logoUrl || r.coverImage || '') + '" alt="" ' +
            'class="w-14 h-14 rounded-xl object-cover bg-gray-100 shrink-0" ' +
            'onerror="this.style.visibility=\'hidden\'" />' +
          '<div class="flex-1 min-w-[12rem]">' +
            '<p class="font-bold text-[#03081D] cell-name truncate">' + attr(r.name) + '</p>' +
            '<p class="text-xs text-gray-500 truncate">' + attr(r.tagline || (r.cuisine || []).join(', ') || '—') + '</p>' +
            '<div class="flex items-center gap-2 mt-1.5 flex-wrap">' +
              '<span class="pill pill-' + statusTone + '">' + esc(r.status || 'open') + '</span>' +
              (r.isFeatured ? '<span class="pill pill-orange">Featured</span>' : '') +
              (r.isAcceptingOrders === false ? '<span class="pill pill-gray">Not accepting</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="flex items-center gap-1.5">' +
            '<button type="button" data-action="restaurant-edit" data-id="' + attr(r._id) + '" ' +
              'class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 grid place-items-center" aria-label="Edit ' + attr(r.name) + '">' +
              '<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>' +
            '</button>' +
            '<button type="button" data-action="restaurant-delete" data-id="' + attr(r._id) + '" data-name="' + attr(r.name) + '" ' +
              'class="w-9 h-9 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 grid place-items-center" aria-label="Delete ' + attr(r.name) + '">' +
              '<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>';
    }).join('');
  }

  function loadRestaurants() {
    A.listRestaurants({ limit: 100 })
      .then(function (res) {
        state.restaurants = (res && res.data) || [];
        state.loaded.restaurants = true;
        renderRestaurants();
        badge('restaurants', state.restaurants.length);
      })
      .catch(function () {
        state.loaded.restaurants = true;
        renderRestaurants();
      });
  }

  function openRestaurantModal(id) {
    var modal = $('#restaurant-modal');
    var r = id ? state.restaurants.filter(function (x) { return String(x._id) === String(id); })[0] : null;
    modal.hidden = false;
    $('#restaurant-modal-title').textContent = r ? 'Edit restaurant' : 'Add restaurant';
    $('#restaurant-id').value = r ? r._id : '';
    $('#restaurant-name').value = (r && r.name) || '';
    $('#restaurant-tagline').value = (r && r.tagline) || '';
    $('#restaurant-description').value = (r && r.description) || '';
    $('#restaurant-logo').value = (r && r.logoUrl) || '';
    $('#restaurant-cover').value = (r && r.coverImage) || '';
    $('#restaurant-cuisine').value = r && r.cuisine ? r.cuisine.join(', ') : '';
    $('#restaurant-price').value = String((r && r.priceLevel) || 2);
    $('#restaurant-status').value = (r && r.status) || 'open';
    $('#restaurant-phone').value = (r && r.contact && r.contact.phone) || '';
    $('#restaurant-address').value = (r && r.address)
      ? [r.address.line1, r.address.city].filter(Boolean).join(', ')
      : '';
    $('#restaurant-rating').value = r && r.rating != null ? r.rating : '';
    $('#restaurant-reviews').value = r && r.reviewCount != null ? r.reviewCount : '';
    $('#restaurant-featured').checked = !!(r && r.isFeatured);
    $('#restaurant-accepting').checked = r ? r.isAcceptingOrders !== false : true;
    $('#restaurant-delivery').checked = r ? r.supportsDelivery !== false : true;
    $('#restaurant-collection').checked = !!(r && r.supportsCollection);
    $('#restaurant-name').focus();
  }

  function submitRestaurant(e) {
    e.preventDefault();
    var id = $('#restaurant-id').value;
    var save = $('#restaurant-save');
    var name = $('#restaurant-name').value.trim();
    if (!name) { notify('A restaurant needs a name', 'error'); return; }

    var address = $('#restaurant-address').value.trim();
    var payload = {
      name: name,
      tagline: $('#restaurant-tagline').value.trim(),
      description: $('#restaurant-description').value.trim(),
      logoUrl: $('#restaurant-logo').value.trim(),
      coverImage: $('#restaurant-cover').value.trim(),
      cuisine: $('#restaurant-cuisine').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      priceLevel: Number($('#restaurant-price').value) || 2,
      status: $('#restaurant-status').value,
      contact: { phone: $('#restaurant-phone').value.trim() },
      address: address ? { line1: address, city: 'Islamabad' } : {},
      rating: $('#restaurant-rating').value === '' ? undefined : Number($('#restaurant-rating').value),
      reviewCount: $('#restaurant-reviews').value === '' ? undefined : Number($('#restaurant-reviews').value),
      isFeatured: $('#restaurant-featured').checked,
      isAcceptingOrders: $('#restaurant-accepting').checked,
      supportsDelivery: $('#restaurant-delivery').checked,
      supportsCollection: $('#restaurant-collection').checked,
    };

    save.disabled = true;
    save.textContent = 'Saving…';
    D.saveRestaurant(payload, id || null)
      .then(function (res) {
        if (!res.ok) { notify(errorText(res), 'error'); return; }
        $('#restaurant-modal').hidden = true;
        notify(id ? 'Restaurant updated' : 'Restaurant created', 'ok');
        state.loaded.restaurants = false;
        renderRestaurants();
      })
      .finally(function () { save.disabled = false; save.textContent = 'Save restaurant'; });
  }

  /* ── media ─────────────────────────────────────────────────────────────── */

  function renderMedia() {
    var host = $('#media-grid');
    if (!host) return;
    if (!state.loaded.media) {
      host.innerHTML = '<p class="text-sm text-gray-500 col-span-full">Loading…</p>';
      loadMedia();
      return;
    }
    if (!state.media.length) {
      host.innerHTML = '<p class="text-sm text-gray-500 col-span-full">' +
        empty('No images yet', 'Upload a logo, a menu photo or a category banner.') + '</p>';
      return;
    }

    host.innerHTML = state.media.map(function (m) {
      var used = m.usageCount || 0;
      return '' +
        '<figure class="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">' +
          '<img src="' + attr(A.getBase() + m.url) + '" alt="' + attr(m.alt || m.originalName) + '" ' +
            'class="w-full h-32 object-cover bg-gray-50" loading="lazy" ' +
            'onerror="this.src=\'data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22/>\'" />' +
          '<figcaption class="p-3">' +
            '<p class="text-xs font-semibold text-[#03081D] truncate" title="' + attr(m.originalName) + '">' + attr(m.originalName) + '</p>' +
            '<p class="text-[11px] text-gray-400 mt-0.5">' + esc(bytes(m.size)) + ' · ' + esc(when(m.createdAt)) + '</p>' +
            '<div class="flex items-center justify-between mt-2 gap-1">' +
              '<span class="pill ' + (used ? 'pill-green' : 'pill-gray') + '">' +
                (used ? 'Used in ' + used : 'Unused') + '</span>' +
              '<button type="button" data-action="media-copy" data-url="' + attr(m.url) + '" ' +
                'class="text-[11px] font-bold text-[#FC8A06] hover:underline">Copy path</button>' +
            '</div>' +
          '</figcaption>' +
        '</figure>';
    }).join('');
  }

  function loadMedia() {
    D.adminListMedia({ limit: 60 })
      .then(function (res) {
        state.media = (res && res.data) || [];
        state.loaded.media = true;
        renderMedia();
        badge('media', state.media.length);
      })
      .catch(function () { state.loaded.media = true; renderMedia(); });
  }

  function uploadMedia(file) {
    var box = $('#media-progress');
    var bar = $('#media-bar');
    var text = $('#media-progress-text');
    box.hidden = false;
    bar.style.width = '0%';
    text.textContent = 'Uploading ' + file.name + '…';

    D.adminUploadMedia(file, {}, function (pct) {
      bar.style.width = pct + '%';
      text.textContent = 'Uploading ' + file.name + ' — ' + pct + '%';
    }).then(function (res) {
      if (!res.ok) {
        text.textContent = '';
        box.hidden = true;
        notify(errorText(res), 'error');
        return;
      }
      text.textContent = 'Uploaded ' + (res.data && res.data.originalName) + '.';
      notify('Image uploaded', 'ok');
      state.loaded.media = false;
      renderMedia();
      setTimeout(function () { box.hidden = true; }, 2200);
    });
  }

  function deleteMedia(id) {
    var item = state.media.filter(function (m) { return String(m._id) === String(id); })[0];
    var used = (item && item.usageCount) || 0;
    var body = used
      ? 'This image is used in ' + used + ' place(s). Deleting it will leave a broken image on the storefront. Continue?'
      : 'Delete this image permanently?';

    confirmAsk('Delete image', body, 'Delete').then(function (yes) {
      if (!yes) return;
      D.adminDeleteMedia(id, used > 0).then(function (res) {
        if (!res.ok) { notify(errorText(res), 'error'); return; }
        notify('Image deleted', 'ok');
        state.loaded.media = false;
        renderMedia();
      });
    });
  }

  /* ── users ─────────────────────────────────────────────────────────────── */

  function renderUsers() {
    var host = $('#user-rows');
    if (!host) return;
    if (!state.loaded.users) { host.innerHTML = '<tr><td colspan="5" class="px-4 py-6 text-sm text-gray-500">Loading…</td></tr>'; loadUsers(); return; }
    if (!state.users.length) { host.innerHTML = '<tr><td colspan="5" class="px-4 py-6 text-sm text-gray-500">No accounts match.</td></tr>'; return; }

    host.innerHTML = state.users.map(function (u) {
      var roleTone = u.role === 'admin' ? 'orange' : u.role === 'restaurant' ? 'green' : 'gray';
      return '<tr class="border-t border-gray-100">' +
        '<td class="px-4 py-3">' +
          '<p class="font-semibold text-[#03081D] truncate cell-name">' + attr(u.name || '—') + '</p>' +
          '<p class="text-xs text-gray-500 truncate">' + attr(u.email) + '</p>' +
        '</td>' +
        '<td class="px-4 py-3"><span class="pill pill-' + roleTone + '">' + esc(u.role) + '</span></td>' +
        '<td class="px-4 py-3 tabular-nums text-gray-600">' + (u.orderCount || 0) + '</td>' +
        '<td class="px-4 py-3">' + (u.isActive
          ? '<span class="pill pill-green">Active</span>'
          : '<span class="pill pill-red">Disabled</span>') + '</td>' +
        '<td class="px-4 py-3">' +
          '<div class="flex items-center justify-end gap-1.5">' +
            '<button type="button" data-action="user-toggle" data-id="' + attr(u._id) + '" data-active="' + (u.isActive ? '0' : '1') + '" ' +
              'class="h-9 px-3 rounded-lg border border-gray-200 text-xs font-bold hover:bg-gray-50">' +
              (u.isActive ? 'Disable' : 'Enable') + '</button>' +
            '<button type="button" data-action="user-delete" data-id="' + attr(u._id) + '" data-name="' + attr(u.name || u.email) + '" ' +
              'class="h-9 px-3 rounded-lg border border-red-200 text-red-600 text-xs font-bold hover:bg-red-50">Delete</button>' +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function loadUsers() {
    D.adminListUsers({ limit: 100, q: state.usersQ, role: state.usersRole })
      .then(function (res) {
        state.users = (res && res.data) || [];
        state.loaded.users = true;
        renderUsers();
        badge('users', state.users.length);
      })
      .catch(function () { state.loaded.users = true; renderUsers(); });
  }

  function updateUserRole(id, role) {
    D.adminUpdateUser(id, { role: role }).then(function (res) {
      if (!res.ok) { notify(errorText(res), 'error'); return; }
      notify('Role updated to ' + role, 'ok');
      loadUsers();
    });
  }

  function toggleUser(id, activate) {
    D.adminUpdateUser(id, { isActive: activate }).then(function (res) {
      if (!res.ok) { notify(errorText(res), 'error'); return; }
      notify(activate ? 'Account enabled' : 'Account disabled', 'ok');
      loadUsers();
    });
  }

  function deleteUser(id, name) {
    confirmAsk('Delete account', 'Delete ' + name + '? Accounts with order history cannot be deleted — disable them instead.', 'Delete')
      .then(function (yes) {
        if (!yes) return;
        D.adminDeleteUser(id).then(function (res) {
          if (!res.ok) { notify(errorText(res), 'error'); return; }
          notify('Account deleted', 'ok');
          loadUsers();
        });
      });
  }

  /* ── settings ──────────────────────────────────────────────────────────── */

  function renderSettings() {
    var form = $('#settings-form');
    if (!form) return;
    if (!state.loaded.settings) {
      D.adminSettings().then(function (res) {
        if (!res.ok) { notify(errorText(res), 'error'); return; }
        state.settings = res.data;
        state.loaded.settings = true;
        fillSettings();
      });
      return;
    }
    fillSettings();
  }

  function fillSettings() {
    var s = state.settings;
    if (!s) return;
    var form = $('#settings-form');
    setField(form, 'siteName', s.siteName);
    setField(form, 'tagline', s.tagline);
    setField(form, 'logoUrl', s.logoUrl);
    /* The form asks for a percentage because that is what an admin thinks in;
         the server stores a fraction. The conversion happens here, once. */
    setField(form, 'taxPercent', Math.round((s.taxRate || 0) * 100));
    setField(form, 'deliveryFee', s.deliveryFee);
    setField(form, 'freeDeliveryOver', s.freeDeliveryOver);
    setField(form, 'minOrder', s.minOrder);
    setField(form, 'supportEmail', s.supportEmail);
    setField(form, 'supportPhone', s.supportPhone);
    setField(form, 'address', s.address);
    setField(form, 'announcement.enabled', s.announcement && s.announcement.enabled);
    setField(form, 'announcement.text', s.announcement && s.announcement.text);
    setField(form, 'announcement.link', s.announcement && s.announcement.link);
    setField(form, 'announcement.tone', (s.announcement && s.announcement.tone) || 'info');
    var social = s.social || {};
    ['facebook', 'instagram', 'x', 'whatsapp'].forEach(function (k) { setField(form, 'social.' + k, social[k]); });
    setField(form, 'maintenanceMode', s.maintenanceMode);
    setField(form, 'pauseOrdering', s.pauseOrdering);
    setField(form, 'maintenanceMessage', s.maintenanceMessage);
  }

  function setField(form, name, value) {
    var el = form.elements[name];
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!value;
    else el.value = value == null ? '' : value;
  }

  function saveSettings() {
    var form = $('#settings-form');
    var btn = $('#settings-save');
    var percent = Number(form.elements.taxPercent.value);

    if (!isFinite(percent) || percent < 0 || percent > 100) {
      notify('Tax rate must be between 0 and 100', 'error');
      return;
    }

    var patch = {
      siteName: form.elements.siteName.value.trim(),
      tagline: form.elements.tagline.value.trim(),
      logoUrl: form.elements.logoUrl.value.trim(),
      taxRate: percent / 100,
      deliveryFee: Number(form.elements.deliveryFee.value) || 0,
      freeDeliveryOver: Number(form.elements.freeDeliveryOver.value) || 0,
      minOrder: Number(form.elements.minOrder.value) || 0,
      supportEmail: form.elements.supportEmail.value.trim(),
      supportPhone: form.elements.supportPhone.value.trim(),
      address: form.elements.address.value.trim(),
      announcement: {
        enabled: form.elements['announcement.enabled'].checked,
        text: form.elements['announcement.text'].value.trim(),
        link: form.elements['announcement.link'].value.trim(),
        tone: form.elements['announcement.tone'].value,
      },
      social: {
        facebook: form.elements['social.facebook'].value.trim(),
        instagram: form.elements['social.instagram'].value.trim(),
        x: form.elements['social.x'].value.trim(),
        whatsapp: form.elements['social.whatsapp'].value.trim(),
      },
      maintenanceMode: form.elements.maintenanceMode.checked,
      pauseOrdering: form.elements.pauseOrdering.checked,
      maintenanceMessage: form.elements.maintenanceMessage.value.trim(),
    };

    btn.disabled = true;
    btn.textContent = 'Saving…';
    D.updateSettings(patch).then(function (res) {
      btn.disabled = false;
      btn.textContent = 'Save changes';
      if (!res.ok) { notify(errorText(res), 'error'); return; }
      /* Say so rather than letting a silently-dropped field become a surprise
         an admin finds weeks later. */
      notify(res.message || 'Settings saved', res.rejected && res.rejected.length ? 'warn' : 'ok');
      state.settings = res.settings;
      state.loaded.settings = true;
      fillSettings();
      /* The storefront caches settings for a minute; tell it to re-read. */
      D.refreshSettings();
    });
  }

  function resetSettings() {
    confirmAsk('Reset settings', 'Every setting returns to its default. This cannot be undone.', 'Reset')
      .then(function (yes) {
        if (!yes) return;
        D.adminResetSettings().then(function (res) {
          if (!res.ok) { notify(errorText(res), 'error'); return; }
          state.settings = res.settings;
          state.loaded.settings = true;
          fillSettings();
          notify('Settings reset to defaults', 'ok');
          D.refreshSettings();
        });
      });
  }

  /* ── audit ─────────────────────────────────────────────────────────────── */

  function renderAudit() {
    var host = $('#audit-list');
    if (!host) return;
    if (!state.loaded.audit) { host.innerHTML = '<p class="text-sm text-gray-500">Loading…</p>'; loadAudit(); return; }
    if (!state.audit.length) { host.innerHTML = '<p class="text-sm text-gray-500">' + empty('Nothing recorded yet', 'Actions taken in the dashboard appear here.') + '</p>'; return; }

    var tone = { create: 'green', update: 'orange', delete: 'red', upload: 'blue', export: 'gray', login: 'gray' };
    host.innerHTML = state.audit.map(function (a) {
      var changes = (a.changes || []).slice(0, 4).map(function (c) {
        return '<li class="flex items-start gap-1.5"><span class="font-mono text-[10px] text-gray-500 mt-0.5">' + esc(c.field) + ':</span>' +
          '<span class="text-[11px] text-gray-400 line-through">' + esc(brief(c.before)) + '</span>' +
          '<span class="text-gray-300">→</span>' +
          '<span class="text-[11px] text-gray-700 font-medium">' + esc(brief(c.after)) + '</span></li>';
      }).join('');

      return '<div class="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-3">' +
        '<div class="flex items-start justify-between gap-3 flex-wrap">' +
          '<div class="min-w-0">' +
            '<p class="text-sm text-[#03081D]"><span class="font-bold">' + esc(a.actorName || a.actorEmail || 'Someone') + '</span> ' +
              '<span class="text-gray-500">' + esc(a.summary || (a.action + ' ' + a.resource)) + '</span></p>' +
            '<p class="text-[11px] text-gray-400 mt-0.5">' + esc(when(a.createdAt)) +
              (a.ip ? ' · ' + esc(a.ip) : '') + '</p>' +
            (changes ? '<ul class="mt-2 space-y-0.5">' + changes + '</ul>' : '') +
          '</div>' +
          '<span class="pill pill-' + (tone[a.action] || 'gray') + '">' + esc(a.action) + '</span>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function brief(v) {
    if (v === null || v === undefined) return '(empty)';
    var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return s.length > 28 ? s.slice(0, 28) + '…' : s;
  }

  function loadAudit() {
    D.adminListAudit({ limit: 100, resource: state.auditResource })
      .then(function (res) {
        state.audit = (res && res.data) || [];
        state.loaded.audit = true;
        renderAudit();
        badge('audit', state.audit.length);
      })
      .catch(function () { state.loaded.audit = true; renderAudit(); });
  }

  /* ── order editing ─────────────────────────────────────────────────────── */

  function openOrderEdit(order) {
    var modal = $('#order-edit-modal');
    modal.hidden = false;
    $('#order-edit-id').value = order.id || order._id;
    $('#order-edit-number').textContent = '#' + (order.orderNumber || order.number || '');
    var contact = order.contact || {};
    var address = order.deliveryAddress || {};
    $('#oe-name').value = contact.name || '';
    $('#oe-phone').value = contact.phone || '';
    $('#oe-email').value = contact.email || '';
    $('#oe-line1').value = address.line1 || '';
    $('#oe-sector').value = order.sector || address.sector || '';
    $('#oe-payment').value = (order.payment && order.payment.method) || 'cash';
    $('#oe-notes').value = order.notes || '';
  }

  function submitOrderEdit(e) {
    e.preventDefault();
    var id = $('#order-edit-id').value;
    var btn = $('#order-edit-save');
    btn.disabled = true;
    btn.textContent = 'Saving…';

    D.adminUpdateOrder(id, {
      contact: { name: $('#oe-name').value.trim(), phone: $('#oe-phone').value.trim(), email: $('#oe-email').value.trim() },
      deliveryAddress: { line1: $('#oe-line1').value.trim() },
      sector: $('#oe-sector').value.trim().toUpperCase(),
      notes: $('#oe-notes').value.trim(),
      payment: { method: $('#oe-payment').value },
    }).then(function (res) {
      btn.disabled = false;
      btn.textContent = 'Save changes';
      if (!res.ok) { notify(errorText(res), 'error'); return; }
      $('#order-edit-modal').hidden = true;
      notify('Order updated', 'ok');
      /* Re-render the table so the new details show without a manual refresh. */
      if (global.OrderUKAdminReloadOrders) global.OrderUKAdminReloadOrders();
    });
  }

  /* ── wiring ────────────────────────────────────────────────────────────── */

  function badge(name, value) {
    var el = $('[data-badge="' + name + '"]');
    if (el) el.textContent = String(value);
  }

  function empty(title, body) {
    return '<div class="text-center py-12 bg-white rounded-2xl border border-dashed border-gray-200">' +
      '<p class="font-bold text-[#03081D]">' + esc(title) + '</p>' +
      '<p class="text-sm text-gray-500 mt-1">' + esc(body) + '</p></div>';
  }

  function errorText(res) {
    if (!res) return 'Something went wrong';
    if (res.reason === 'no-api') return 'The API client is not loaded';
    if (res.reason === 'unauthenticated') return 'Your session expired — sign in again';
    return (res.error && res.error.message) || 'Something went wrong';
  }

  var VIEWS = {
    restaurants: renderRestaurants,
    media: renderMedia,
    settings: renderSettings,
    users: renderUsers,
    audit: renderAudit,
  };

  function render(name) {
    var fn = VIEWS[name];
    if (fn) fn();
  }

  doc.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var id = btn.getAttribute('data-id');

    if (action === 'restaurant-new') { openRestaurantModal(null); return; }
    if (action === 'restaurant-edit') { openRestaurantModal(id); return; }
    if (action === 'restaurant-delete') {
      var name = btn.getAttribute('data-name') || 'this restaurant';
      confirmAsk('Delete restaurant', 'Delete ' + name + '? A restaurant with menu items cannot be deleted.', 'Delete')
        .then(function (yes) {
          if (!yes) return;
          D.removeRestaurant(id).then(function (res) {
            if (!res.ok) { notify(errorText(res), 'error'); return; }
            notify('Restaurant deleted', 'ok');
            state.loaded.restaurants = false;
            renderRestaurants();
          });
        });
      return;
    }
    if (action === 'media-copy') {
      var url = btn.getAttribute('data-url');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { notify('Copied ' + url, 'ok'); });
      } else {
        notify('Copy failed — the path is ' + url, 'warn');
      }
      return;
    }
    if (action === 'media-usage') {
      D.adminRefreshMediaUsage().then(function (res) {
        if (!res.ok) { notify(errorText(res), 'error'); return; }
        notify('Usage recounted', 'ok');
        state.loaded.media = false;
        renderMedia();
      });
      return;
    }
    if (action === 'user-toggle') { toggleUser(id, btn.getAttribute('data-active') === '1'); return; }
    if (action === 'user-delete') { deleteUser(id, btn.getAttribute('data-name')); return; }
    if (action === 'user-clear') {
      state.usersQ = '';
      state.usersRole = '';
      var q = $('#user-search'); if (q) q.value = '';
      var r = $('#user-role'); if (r) r.value = '';
      state.loaded.users = false;
      renderUsers();
      return;
    }
    if (action === 'settings-save') { saveSettings(); return; }
    if (action === 'settings-reset') { resetSettings(); return; }
  });

  var mediaFile = doc.getElementById('media-file');
  if (mediaFile) {
    mediaFile.addEventListener('change', function () {
      var file = mediaFile.files && mediaFile.files[0];
      if (file) uploadMedia(file);
      mediaFile.value = ''; /* allow re-picking the same file */
    });
  }

  var userSearch = doc.getElementById('user-search');
  if (userSearch) {
    var timer = null;
    userSearch.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        state.usersQ = userSearch.value.trim();
        state.loaded.users = false;
        renderUsers();
      }, 250);
    });
  }
  var userRole = doc.getElementById('user-role');
  if (userRole) {
    userRole.addEventListener('change', function () {
      state.usersRole = userRole.value;
      state.loaded.users = false;
      renderUsers();
    });
  }
  var auditResource = doc.getElementById('audit-resource');
  if (auditResource) {
    auditResource.addEventListener('change', function () {
      state.auditResource = auditResource.value;
      state.loaded.audit = false;
      renderAudit();
    });
  }

  var restForm = doc.getElementById('restaurant-form');
  if (restForm) restForm.addEventListener('submit', submitRestaurant);
  var orderForm = doc.getElementById('order-edit-form');
  if (orderForm) orderForm.addEventListener('submit', submitOrderEdit);

  doc.addEventListener('click', function (e) {
    if (e.target.closest('[data-close-restaurant]')) { var m = doc.getElementById('restaurant-modal'); if (m) m.hidden = true; }
    if (e.target.closest('[data-close-order-edit]')) { var o = doc.getElementById('order-edit-modal'); if (o) o.hidden = true; }
  });
  doc.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var r = doc.getElementById('restaurant-modal'); if (r) r.hidden = true;
    var o = doc.getElementById('order-edit-modal'); if (o) o.hidden = true;
  });

  /* Bridges into admin.js so this file does not have to know how orders are
     stored, and admin.js does not have to know about the CMS. */
  global.OrderUKAdminCMS = {
    render: render,
    openRestaurantModal: openRestaurantModal,
    openOrderEdit: openOrderEdit,
    updateUserRole: updateUserRole,
    invalidate: function () { state.loaded = {}; },
  };
})(typeof window !== 'undefined' ? window : this);
