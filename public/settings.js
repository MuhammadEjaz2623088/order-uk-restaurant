/**
 * Order.uk — applies the admin's site settings to the storefront.
 *
 * This is the last piece of the CMS loop. An admin edits the site name, the
 * announcement bar, the support contact and availability in the dashboard;
 * without this file those edits would sit in the database and change nothing
 * anyone can see.
 *
 * What it deliberately does NOT do is touch money. The delivery fee, tax rate
 * and totals are always the server's numbers — this file never recalculates a
 * price. That is why a stale cached setting can make a label slightly wrong for
 * up to a minute, but can never make a charge wrong.
 *
 * Markup hooks, all optional — a page that has none simply renders less:
 *   [data-orderuk-announcement]   the promo-bar text
 *   [data-orderuk-brand]          the brand text
 *   [data-orderuk-support-email]  a support contact
 *   [data-orderuk-support-phone]  a support contact
 */
(function (global) {
  'use strict';

  var D = global.OrderUKData;
  var settings = null;
  var listeners = [];

  function all(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  /** Reads a nested value with a fallback, so a partial API never blanks text. */
  function pick(path, fallback) {
    var value = settings;
    var parts = path.split('.');
    for (var i = 0; i < parts.length; i++) {
      if (value == null || typeof value !== 'object') return fallback;
      value = value[parts[i]];
    }
    return value == null || value === '' ? fallback : value;
  }

  function setText(sel, value) {
    if (!value) return;
    all(sel).forEach(function (el) { el.textContent = value; });
  }

  function setHref(sel, value) {
    if (!value) return;
    all(sel).forEach(function (el) { el.setAttribute('href', value); });
  }

  function apply() {
    if (!settings) return;

    var name = pick('siteName', '');
    var tagline = pick('tagline', '');

    /* ── branding ── */
    if (name) {
      setText('[data-orderuk-brand]', name);
      /* The suffix after the dot is the ".uk" in the logo, so replacing the
         whole string would lose the styling of the accent colour. */
      all('[data-orderuk-brand]').forEach(function (el) {
        if (el.querySelector('.orderuk-accent')) {
          var dot = name.indexOf('.');
          el.childNodes[0].nodeValue = dot > 0 ? name.slice(0, dot) : name;
          el.querySelector('.orderuk-accent').textContent = dot > 0 ? name.slice(dot) : '';
        }
      });
      if (tagline) document.title = name + ' | ' + tagline;
      else document.title = name;
    }

    /* ── announcement bar ──
       Left untouched when the admin has not switched it on, so the page keeps
       whatever it was written with rather than showing an empty orange bar. */
    var ann = settings.announcement || {};
    all('[data-orderuk-announcement]').forEach(function (el) {
      var on = !!ann.enabled && !!ann.text;
      el.textContent = on ? ann.text : el.getAttribute('data-default') || el.textContent;
      var bar = el.closest('.promo-bar') || el.parentElement;
      if (bar) bar.hidden = false;
      if (on && ann.link) {
        el.innerHTML = '';
        var a = document.createElement('a');
        a.href = ann.link;
        a.className = 'underline font-semibold hover:no-underline';
        a.textContent = ann.text;
        el.appendChild(a);
      }
    });

    /* ── support contact ── */
    setText('[data-orderuk-support-email]', pick('supportEmail', ''));
    setText('[data-orderuk-support-phone]', pick('supportPhone', ''));
    setHref('[data-orderuk-support-email-link]', 'mailto:' + pick('supportEmail', ''));
    setHref('[data-orderuk-support-phone-link]', 'tel:' + String(pick('supportPhone', '')).replace(/\s+/g, ''));

    /* ── availability ──
       Presentation only. The API keeps serving; the server decides whether an
       order is actually accepted. Hiding a button that would fail anyway is a
       courtesy, not the control. */
    if (settings.maintenanceMode) showBanner('maintenance', pick('maintenanceMessage', 'We are closed for maintenance.'));
    else hideBanner('maintenance');

    if (settings.pauseOrdering) showBanner('paused', 'Ordering is paused right now. Please try again shortly.');
    else hideBanner('paused');

    listeners.forEach(function (fn) { try { fn(settings); } catch (e) { /* one listener must not break the rest */ } });
  }

  function showBanner(kind, text) {
    var el = document.getElementById('orderuk-banner-' + kind);
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
  }

  function hideBanner(kind) {
    var el = document.getElementById('orderuk-banner-' + kind);
    if (el) el.hidden = true;
  }

  /** Fetches once on load. Never blocks the page: the markup renders first. */
  function load() {
    if (!D || !D.getSettings) return Promise.resolve(null);
    return D.getSettings().then(function (res) {
      if (res && res.settings) {
        settings = res.settings;
        apply();
      }
      return settings;
    });
  }

  global.OrderUKSettings = {
    get: function () { return settings; },
    apply: apply,
    /* Returned, not fired-and-forgotten: a caller that saves a setting and
       then re-renders needs to be able to wait for this to land. */
    refresh: function () {
      if (!D || !D.refreshSettings) return Promise.resolve(null);
      return D.refreshSettings().then(function (r) {
        var next = (r && r.settings) || r;
        if (next && typeof next === 'object') settings = next;
        apply();
        return settings;
      });
    },
    /* Subscribe so a component can redraw when an admin changes a setting
       in another tab. */
    onChange: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
      return function off() {
        var i = listeners.indexOf(fn);
        if (i > -1) listeners.splice(i, 1);
      };
    },
  };

  if (global.OrderUKApi && global.OrderUKApi.on) {
    global.OrderUKApi.on('settings:changed', function (e) {
      settings = (e && e.settings) || settings;
      apply();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load, { once: true });
  } else {
    load();
  }
})(typeof window !== 'undefined' ? window : this);
