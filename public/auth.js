/* =========================================================================
   Order.uk - shared authentication (stateless, localStorage/sessionStorage)
   Loaded on every page. Responsibilities:
     - build + drive the login / register modal
     - keep the "Sign in | Register" triggers and the account dropdown in
       sync with the stored session, in both the top bar and the navbar
     - expose a small window.OrderUKAuth surface for pages that need to
       react to login/logout (e.g. checkout prefill)

   The header markup in each page is a pair of containers:
     #auth-topbar-actions  (compact, text-xs)
     #auth-nav-actions     (primary navbar)
   Each holds [data-auth-trigger] buttons and a [data-auth-sep] divider.
   When a session exists all of those are hidden and a dropdown pill is
   injected in their place, one per container, so the account control is
   always reachable in the same spot the user last saw.
   ========================================================================= */
(function () {
  'use strict';

  /* "Remember me" decides the backing store: localStorage persists across
     sessions, sessionStorage dies with the tab. Both use the same shape. */
  var STORAGE_KEY   = 'order_uk_user';
  var SESSION_KEY  = 'order_uk_user_session';
  var LEGACY_KEY   = 'orderuk_user';
  var FORCE_HIDE   = ['auth-force-hide'];

  /* ================================================================ utils */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function validEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(v || '').trim());
  }

  /* Pakistani mobile: 03xxxxxxxx, 3xxxxxxxx, +923xxxxxxxx, 00923xxxxxxxx.
     Spaces, dashes and brackets are stripped before testing. */
  function normPhone(v) {
    return String(v == null ? '' : v).replace(/[\s\-().]/g, '');
  }
  function isPhone(v) {
    return /^(?:\+?92|0)?3\d{9}$/.test(normPhone(v));
  }

  function readStore(key) {
    try {
      var raw = window.localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* fall through to sessionStorage */ }
    try {
      var s = window.sessionStorage.getItem(key);
      if (s) return JSON.parse(s);
    } catch (e) { /* no session-scoped copy */ }
    return null;
  }
  function writeStore(key, val) {
    try {
      window.localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { /* private mode / quota - the session simply will not persist */ }
  }
  function clearStore(key) {
    try { window.localStorage.removeItem(key); } catch (e) {}
  }

  function getUser() {
    return readStore(STORAGE_KEY) || readStore(SESSION_KEY) || readStore(LEGACY_KEY);
  }

  function setUser(user, remember) {
    clearStore(STORAGE_KEY);
    clearStore(SESSION_KEY);
    try { window.sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
    /* An un-remembered login must not survive the tab, so it goes to
       sessionStorage rather than localStorage under a different key. */
    var target = remember ? window.localStorage : window.sessionStorage;
    var key = remember ? STORAGE_KEY : SESSION_KEY;
    try { target.setItem(key, JSON.stringify(user)); } catch (e) {}
  }

  function clearUser() {
    clearStore(STORAGE_KEY);
    clearStore(SESSION_KEY);
    clearStore(LEGACY_KEY);
    try { window.sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
    try { window.sessionStorage.removeItem(LEGACY_KEY); } catch (e) {}
  }

  /* ============================================================ modal DOM */
  var ICON = {
    x: '<svg class="w-4 h-4" viewBox="0 0 20 20" fill="currentColor"><path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"/></svg>',
    chevron: '<svg class="w-3 h-3 shrink-0 opacity-70" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clip-rule="evenodd"/></svg>',
    orders: '<svg class="w-4 h-4 shrink-0 opacity-70" viewBox="0 0 20 20" fill="currentColor"><path d="M3 4.75A1.75 1.75 0 0 1 4.75 3h10.5c.97 0 1.75.78 1.75 1.75v10.5A1.75 1.75 0 0 1 15.25 17H4.75A1.75 1.75 0 0 1 3 15.25V4.75Zm1.75-.25a.25.25 0 0 0-.25.25v.75h11v-.75a.25.25 0 0 0-.25-.25H4.75ZM4.5 6.5v8.25c0 .14.11.25.25.25h10.5a.25.25 0 0 0 .25-.25V6.5h-11Z"/></svg>',
    out: '<svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor"><path d="M7 4a1 1 0 0 1 0-2h7a2 2 0 0 1 2 2v1h1.25A1.75 1.75 0 0 1 18.75 6.5v7A1.75 1.75 0 0 1 17 15.25H16v1a2 2 0 0 1-2 2H7a1 1 0 0 1 0-2h7a.5.5 0 0 0 .5-.5v-1h-.25v-2H14.5v-2H17v-1a.5.5 0 0 0-.5-.5H14v1a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4Z"/></svg>'
  };

  /* Each field is declared as data and rendered, so the login and register
     forms can never drift apart in styling or wiring. */
  var FORMS = {
    login: {
      title: 'Welcome back',
      desc: 'Sign in with the email or phone number you registered with.',
      submit: 'Sign In',
      fields: [
        { name: 'identifier', label: 'Email or Phone', type: 'text',
          ph: 'you@example.com or 0300 1234567', ac: 'username', req: true },
        { name: 'password', label: 'Password', type: 'password',
          ph: 'Your password', ac: 'current-password', req: true },
        { remember: true }
      ],
      switcher: { label: 'New to Order.uk?', act: 'register', text: 'Create an account' }
    },
    register: {
      title: 'Create your account',
      desc: 'Save addresses and keep track of every order in one place.',
      submit: 'Create Account',
      fields: [
        { name: 'name', label: 'Full Name', type: 'text',
          ph: 'Ejaz Ahmad', ac: 'name', req: true },
        { name: 'phone', label: 'Phone Number', type: 'tel',
          ph: '0300 1234567', ac: 'tel', req: true,
          hint: 'Pakistani mobile number, e.g. 0300 1234567' },
        { name: 'email', label: 'Email', type: 'email',
          ph: 'you@example.com', ac: 'email', req: true },
        { name: 'password', label: 'Password', type: 'password',
          ph: 'At least 6 characters', ac: 'new-password', req: true, min: 6 },
        { checkbox: true, name: 'agree', label: 'I agree to the Terms of Service and Privacy Policy', ac: 'agree' }
      ],
      switcher: { label: 'Already have an account?', act: 'login', text: 'Sign in' }
    }
  };

  function renderField(f) {
    if (f.remember) {
      return '<label class="flex items-center gap-2.5 cursor-pointer select-none ' +
             'text-sm text-slate-600 pt-1">' +
             '<input type="checkbox" name="remember" ' +
             'class="w-4 h-4 rounded border-slate-300 text-primary focus:ring-primary">' +
             '<span>Remember me</span></label>';
    }
    if (f.checkbox) {
      return '<label class="flex items-start gap-2.5 cursor-pointer select-none ' +
             'text-sm text-slate-600 pt-1">' +
             '<input type="checkbox" name="' + esc(f.name) + '" ' +
             'class="w-4 h-4 mt-0.5 rounded border-slate-300 text-primary focus:ring-primary shrink-0">' +
             '<span>' + esc(f.label) + '</span></label>';
    }
    var h = '<div class="space-y-1.5">' +
            '<label for="af-' + esc(f.name) + '" class="block text-sm font-medium text-slate-700">' +
              esc(f.label) + (f.req ? ' <span class="text-primary">*</span>' : '') +
            '</label>' +
            '<input id="af-' + esc(f.name) + '" name="' + esc(f.name) + '" type="' + esc(f.type) + '" ' +
              'placeholder="' + esc(f.ph) + '" ' +
              (f.req ? 'required ' : '') +
              'class="w-full h-11 px-3.5 rounded-xl border border-slate-300 bg-white text-sm ' +
                     'placeholder:text-slate-400 focus:border-primary focus:outline-none ' +
                     'focus:ring-2 focus:ring-primary/20 transition">';
    if (f.hint) {
      h += '<p class="text-xs text-slate-500">' + esc(f.hint) + '</p>';
    }
    return h + '</div>';
  }

  function buildModal() {
    var wrap = document.createElement('div');
    wrap.id = 'auth-modal';
    wrap.className = 'fixed inset-0 z-[100] hidden';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML =
      '<div data-auth-overlay class="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"></div>' +
      '<div class="relative min-h-full flex items-center justify-center p-4 py-10">' +
        '<div role="dialog" aria-modal="true" aria-labelledby="auth-modal-title"' +
        '     class="relative w-full max-w-[440px] bg-white rounded-3xl shadow-2xl p-6 sm:p-7">' +
          '<button type="button" data-auth-close aria-label="Close" ' +
            'class="absolute top-4 right-4 w-9 h-9 grid place-items-center rounded-full ' +
                   'text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition">' +
            ICON.x + '</button>' +
          '<h2 id="auth-modal-title" class="text-2xl font-bold text-slate-900 pr-10"></h2>' +
          '<p data-auth-desc class="text-sm text-slate-500 mt-1.5"></p>' +
          '<div class="mt-6 grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl" role="tablist">' +
            '<button type="button" role="tab" data-auth-tab="login" ' +
              'class="h-11 rounded-lg text-sm font-semibold transition"></button>' +
            '<button type="button" role="tab" data-auth-tab="register" ' +
              'class="h-11 rounded-lg text-sm font-semibold transition"></button>' +
          '</div>' +
          '<form data-auth-form novalidate class="mt-5 space-y-3.5"></form>' +
          '<p data-auth-err role="alert" ' +
            'class="hidden mt-3 rounded-xl bg-red-50 border border-red-100 text-red-700 ' +
                   'text-sm px-3.5 py-2.5"></p>' +
          '<p data-auth-switch class="mt-5 text-sm text-slate-500 text-center"></p>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    return wrap;
  }

  /* ============================================================== state  */
  var m = {
    wrap: null,
    mode: 'login',
    pageHadLock: false,
    lastFocus: null
  };

  function tabClasses(on) {
    return on
      ? 'bg-white text-slate-900 shadow-sm'
      : 'text-slate-500 hover:text-slate-700';
  }

  function showError(msg) {
    var el = $('[data-auth-err]', m.wrap);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
  }

  function renderMode() {
    var cfg = FORMS[m.mode];
    $('#auth-modal-title', m.wrap).textContent = cfg.title;
    $('[data-auth-desc]', m.wrap).textContent = cfg.desc;
    $('[data-auth-form]', m.wrap).innerHTML = cfg.fields.map(renderField).join('');

    var sw = $('[data-auth-switch]', m.wrap);
    sw.innerHTML = esc(cfg.switcher.label) +
      ' <button type="button" data-auth-act="' + esc(cfg.switcher.act) + '" ' +
      'class="font-semibold text-primary hover:underline">' + esc(cfg.switcher.text) + '</button>';

    var tabs = m.wrap.querySelectorAll('[data-auth-tab]');
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-auth-tab') === m.mode;
      tabs[i].textContent = tabs[i].getAttribute('data-auth-tab') === 'login' ? 'Sign in' : 'Register';
      tabs[i].className = 'h-11 rounded-lg text-sm font-semibold transition ' + tabClasses(on);
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }

    showError('');
  }

  function openModal(mode) {
    if (!m.wrap) m.wrap = buildModal();
    m.mode = (mode === 'register') ? 'register' : 'login';
    renderMode();
    m.lastFocus = document.activeElement;

    if (!m.pageHadLock) {
      m.pageHadLock = document.body.style.overflow === 'hidden';
      document.body.style.overflow = 'hidden';
    }

    m.wrap.classList.remove('hidden');
    m.wrap.setAttribute('aria-hidden', 'false');

    var focusTarget = $('#af-identifier', m.wrap) || $('#af-name', m.wrap) ||
                      $('[data-auth-form] input', m.wrap);
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (e) { focusTarget.focus(); }
    }
  }

  function closeModal() {
    if (!m.wrap) return;
    m.wrap.classList.add('hidden');
    m.wrap.setAttribute('aria-hidden', 'true');
    showError('');

    if (m.pageHadLock) {
      document.body.style.overflow = '';
      m.pageHadLock = false;
    }
    if (m.lastFocus && m.lastFocus.focus) {
      try { m.lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  /* ============================================================ account  */
  function pillMarkup(compact) {
    /* A relative wrapper holds the absolutely positioned menu, so the pill
       can sit inline in both flex containers without extra layout rules. */
    var size = compact
      ? 'h-8 pl-1 pr-1.5 gap-1.5 text-xs'
      : 'h-11 pl-1.5 pr-2.5 gap-2 text-sm';
    var avatar = compact ? 'w-6 h-6 text-[10px]' : 'w-8 h-8 text-xs';
    return '' +
      '<div class="relative shrink-0" data-auth-account>' +
        '<button type="button" data-auth-menu-toggle aria-haspopup="menu" aria-expanded="false" ' +
          'class="inline-flex items-center rounded-full bg-white/10 hover:bg-white/20 ' +
                 'text-white font-semibold transition ' + size + '">' +
          '<span data-auth-avatar aria-hidden="true" class="' +
            'grid place-items-center rounded-full bg-primary text-white font-bold ' + avatar + '"></span>' +
          '<span data-auth-name class="truncate max-w-[80px] sm:max-w-[120px]"></span>' +
          ICON.chevron +
        '</button>' +
        '<div data-auth-menu role="menu" ' +
          'class="hidden absolute right-0 top-[calc(100%+8px)] w-52 p-1.5 z-50 ' +
                 'rounded-2xl bg-white ring-1 ring-slate-900/5 shadow-xl">' +
          '<a role="menuitem" href="track-order.html" ' +
            'class="flex items-center gap-2.5 h-11 px-3 rounded-xl text-sm font-medium ' +
                   'text-slate-700 hover:bg-slate-100 transition">' +
            ICON.orders + '<span>My Orders</span></a>' +
          '<div class="h-px my-1 bg-slate-100"></div>' +
          '<button type="button" role="menuitem" data-auth-logout ' +
            'class="flex w-full items-center gap-2.5 h-11 px-3 rounded-xl text-sm font-medium ' +
                   'text-red-600 hover:bg-red-50 transition">' +
            ICON.out + '<span>Logout</span></button>' +
        '</div>' +
      '</div>';
  }

  function closeAllMenus(except) {
    var open = document.querySelectorAll('[data-auth-menu]');
    for (var i = 0; i < open.length; i++) {
      if (open[i] === except) continue;
      open[i].classList.add('hidden');
      var t = open[i].parentNode.querySelector('[data-auth-menu-toggle]');
      if (t) t.setAttribute('aria-expanded', 'false');
    }
  }

  /* The name and avatar go in via textContent, so a stored value can never
     be interpreted as markup. */
  function applyAccountMarkup(root) {
    var pill = root.querySelector('[data-auth-account]');
    if (!pill) return;
    var name = pill.querySelector('[data-auth-name]');
    if (name) name.textContent = m.accountName || '';
    var av = pill.querySelector('[data-auth-avatar]');
    if (av) av.textContent = (m.accountName || '?').trim().charAt(0).toUpperCase() || '?';
  }

  function updateAuthStateUI() {
    var user = getUser();
    var triggers = document.querySelectorAll('[data-auth-trigger]');
    var seps = document.querySelectorAll('[data-auth-sep]');
    var forced = document.querySelectorAll(
      FORCE_HIDE.map(function (c) { return '.' + c; }).join(',')
    );
    var i;

    m.accountName = user ? (user.name || 'My Account') : '';

    for (i = 0; i < triggers.length; i++) {
      triggers[i].classList.toggle('hidden', !!user || forced.length > 0);
    }
    for (i = 0; i < seps.length; i++) {
      seps[i].classList.toggle('hidden', !!user || forced.length > 0);
    }

    var boxes = [
      { id: 'auth-nav-actions',     compact: false },
      { id: 'auth-topbar-actions',  compact: true  }
    ];
    for (i = 0; i < boxes.length; i++) {
      var box = document.getElementById(boxes[i].id);
      if (!box) continue;
      var existing = box.querySelector('[data-auth-account]');
      if (user) {
        if (!existing) {
          box.insertAdjacentHTML('afterbegin', pillMarkup(boxes[i].compact));
        }
        applyAccountMarkup(box);
      } else if (existing) {
        existing.parentNode.removeChild(existing);
      }
    }

    return user;
  }

  function onLoggedIn(user) {
    m.accountName = user ? (user.name || 'My Account') : '';
    updateAuthStateUI();
    if (user) closeModal();
    try {
      window.dispatchEvent(new CustomEvent('auth:change', { detail: { user: user } }));
    } catch (e) {}
  }

  /* =========================================================== handlers
     Auth is API-first. The local record is kept only as an offline fallback
     (and as the "remember me" cache the header paints from), so a dead server
     leaves sign-in working rather than bricking the storefront. */
  function apiAvailable() {
    return !!(window.OrderUKApi && window.OrderUKData);
  }

  /* Persists the signed-in user locally without ever storing the password the
     API used to return nothing of. The JWT lives in OrderUKApi, not here. */
  function storeSessionUser(user, remember) {
    if (!user) return;
    setUser(
      {
        name: user.name || 'My Account',
        email: user.email || '',
        phone: user.phone || '',
        role: user.role || 'customer',
        loggedInAt: new Date().toISOString(),
      },
      !!remember
    );
  }

  function handleSubmit(form) {
    var data = {};
    var inputs = form.querySelectorAll('input');
    for (var i = 0; i < inputs.length; i++) {
      data[inputs[i].name] = inputs[i].type === 'checkbox' ? inputs[i].checked : inputs[i].value;
    }

    if (m.mode === 'login') {
      var id = String(data.identifier || '').trim();
      var pwd = String(data.password || '');
      if (!id || !pwd) return showError('Please enter your details to continue.');

      var isMail = validEmail(id);
      if (!isMail && !isPhone(id)) {
        return showError('Enter a valid email address or phone number.');
      }

      if (apiAvailable()) {
        setBusy(form, true);
        return window.OrderUKApi.login(id, pwd, { rememberMe: !!data.remember })
          .then(function (res) {
            setBusy(form, false);
            var user = (res && res.user) || {};
            storeSessionUser(user, data.remember);
            if (window.OrderUKData) window.OrderUKData.clearSession();
            onLoggedIn({
              name: user.name || 'My Account',
              email: user.email || (isMail ? id : ''),
              phone: user.phone || (isPhone(id) ? normPhone(id) : ''),
              role: user.role || 'customer',
              loggedInAt: new Date().toISOString()
            });
          })
          .catch(function (err) {
            setBusy(form, false);
            /* A real rejection from the server is authoritative — a wrong
               password is wrong, and saying "try the local account" would be
               both confusing and wrong. Only a network failure falls back. */
            if (err && err.isNetwork) return handleLocalLogin(id, pwd, data, isMail);
            showError((err && err.message) || 'Could not sign in. Please try again.');
          });
      }

      return handleLocalLogin(id, pwd, data, isMail);
    }

    /* register */
    var name = String(data.name || '').trim();
    var phone = normPhone(data.phone);
    var email = String(data.email || '').trim();
    var password = String(data.password || '');

    if (name.length < 2) return showError('Please enter your full name.');
    if (!isPhone(phone)) return showError('Enter a valid phone number, e.g. 0300 1234567.');
    if (!validEmail(email)) return showError('Enter a valid email address.');
    if (password.length < 6) return showError('Password must be at least 6 characters.');
    if (!data.agree) return showError('Please agree to the Terms and Privacy Policy.');

    if (apiAvailable()) {
      setBusy(form, true);
      return window.OrderUKApi.register({
        name: name,
        email: email,
        phone: phone,
        password: password,
        rememberMe: !!data.remember
      })
        .then(function (res) {
          setBusy(form, false);
          var user = (res && res.user) || {};
          storeSessionUser(user, data.remember);
          if (window.OrderUKData) window.OrderUKData.clearSession();
          onLoggedIn({
            name: name, phone: phone, email: email,
            role: user.role || 'customer',
            loggedInAt: new Date().toISOString()
          });
        })
        .catch(function (err) {
          setBusy(form, false);
          if (err && err.isNetwork) return handleLocalRegister(name, phone, email, password, data);
          showError((err && err.message) || 'Could not create your account.');
        });
    }

    return handleLocalRegister(name, phone, email, password, data);
  }

  /** Disables the submit button while a request is in flight, so a slow
      network cannot produce a double registration. */
  function setBusy(form, busy) {
    try {
      var btn = form.querySelector('button[type="submit"], .js-submit');
      if (!btn) return;
      if (busy) {
        btn.disabled = true;
        btn.setAttribute('data-label', btn.textContent);
        btn.textContent = 'Please wait…';
      } else {
        btn.disabled = false;
        if (btn.getAttribute('data-label')) btn.textContent = btn.getAttribute('data-label');
      }
    } catch (e) {}
  }

  /* ── offline fallbacks: the pre-API behaviour, kept working ──────────── */
  function handleLocalLogin(id, pwd, data, isMail) {
    var user = getUser();
    if (!user) {
      return showError('No account found with these details. Please register first.');
    }
    if (user.password !== pwd) {
      return showError('Incorrect email/phone or password. Please try again.');
    }

    setUser({
      name: user.name, email: user.email, phone: user.phone, password: user.password
    }, !!data.remember);
    onLoggedIn({
      name: user.name || 'My Account',
      email: user.email || (isMail ? id : ''),
      phone: user.phone || (isPhone(id) ? normPhone(id) : ''),
      role: user.role || 'customer',
      loggedInAt: new Date().toISOString()
    });
  }

  function handleLocalRegister(name, phone, email, password, data) {
    var existing = getUser();
    if (existing) {
      if (validEmail(existing.email) && String(existing.email).toLowerCase() === email.toLowerCase()) {
        return showError('An account with this email already exists. Please sign in.');
      }
      if (isPhone(existing.phone) && normPhone(existing.phone) === phone) {
        return showError('An account with this phone number already exists. Please sign in.');
      }
    }

    setUser({ name: name, phone: phone, email: email, password: password }, !!data.remember);
    onLoggedIn({
      name: name, phone: phone, email: email, role: 'customer',
      loggedInAt: new Date().toISOString()
    });
  }

  function handleLogout() {
    clearUser();
    /* Drop the JWT too, or the next visitor to this browser inherits it. */
    if (window.OrderUKApi && window.OrderUKApi.isAuthenticated()) {
      window.OrderUKApi.logout();
    }
    if (window.OrderUKData) window.OrderUKData.clearSession();
    closeAllMenus(null);
    m.accountName = '';
    updateAuthStateUI();
    try {
      window.dispatchEvent(new CustomEvent('auth:change', { detail: { user: null } }));
    } catch (e) {}
  }

  /* ============================================================== wiring */
  document.addEventListener('click', function (e) {
    var t = e.target;

    /* menu toggle */
    var toggle = t.closest && t.closest('[data-auth-menu-toggle]');
    if (toggle) {
      e.preventDefault();
      e.stopPropagation();
      var menu = toggle.parentNode.querySelector('[data-auth-menu]');
      if (!menu) return;
      var willOpen = menu.classList.contains('hidden');
      closeAllMenus(menu);
      menu.classList.toggle('hidden', !willOpen);
      toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) {
        var first = menu.querySelector('[role="menuitem"]');
        if (first) first.focus({ preventScroll: true });
      }
      return;
    }

    if (t.closest && t.closest('[data-auth-logout]')) {
      e.preventDefault();
      handleLogout();
      return;
    }

    var trigger = t.closest && t.closest('[data-auth-trigger]');
    if (trigger) {
      e.preventDefault();
      openModal(trigger.getAttribute('data-auth-trigger'));
      return;
    }

    if (m.wrap) {
      var act = t.closest && t.closest('[data-auth-act]');
      if (act) {
        e.preventDefault();
        m.mode = act.getAttribute('data-auth-act');
        renderMode();
        return;
      }
      if (t.closest && t.closest('[data-auth-close], [data-auth-overlay]')) {
        e.preventDefault();
        closeModal();
        return;
      }
      var tab = t.closest && t.closest('[data-auth-tab]');
      if (tab) {
        e.preventDefault();
        m.mode = tab.getAttribute('data-auth-tab');
        renderMode();
        return;
      }
    }

    /* clicking anywhere outside a pill closes every open menu */
    if (!(t.closest && t.closest('[data-auth-account]'))) {
      closeAllMenus(null);
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (m.wrap && !m.wrap.classList.contains('hidden')) {
      e.preventDefault();
      closeModal();
      return;
    }
    var open = document.querySelector('[data-auth-menu]:not(.hidden)');
    if (open) {
      var t = open.parentNode.querySelector('[data-auth-menu-toggle]');
      open.classList.add('hidden');
      if (t) { t.setAttribute('aria-expanded', 'false'); t.focus(); }
    }
  });

  /* re-render when the session changes in another tab */
  window.addEventListener('storage', function (e) {
    if (!e.key) return;
    if (e.key.indexOf('order_uk_user') === 0 || e.key === LEGACY_KEY) {
      updateAuthStateUI();
    }
  });

  /* ================================================================ boot */
  updateAuthStateUI();
  /* header markup can be injected after this script, so try once more later */
  window.addEventListener('load', updateAuthStateUI);

  window.OrderUKAuth = {
    getUser: getUser,
    setUser: setUser,
    clearUser: clearUser,
    logout: handleLogout,
    isLoggedIn: function () { return !!getUser(); },
    openLogin: function () { openModal('login'); },
    openRegister: function () { openModal('register'); },
    close: closeModal,
    refresh: updateAuthStateUI
  };
})();
