/* Hello AI Marketing - front-end (no framework, no build step) */
(function () {
  'use strict';

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  var API = window.HAI_API_BASE || '';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } }
  function fmtDate(ts) { return ts ? new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-'; }
  function fmtNum(n) { return Number(n || 0).toLocaleString(); }

  var state = {
    token: lsGet('hai_token'),
    user: null,
    demo: false,
    view: 'chat',
    adminTab: 'overview',
    messages: [],
    busy: false,
    error: null,        // { message, retry: true } shown under the chat
    authMode: 'login',
    installPrompt: null,
    registrationOpen: true,
    demoAdmin: false
  };

  // ------------------------------------------------------------------
  // API wrapper: timeouts, friendly errors, session expiry
  // ------------------------------------------------------------------
  function ApiError(message, status, code) {
    this.message = message; this.status = status || 0; this.code = code || 'error';
  }
  ApiError.prototype = Object.create(Error.prototype);

  function friendly(status) {
    if (status === 429) return 'Too many requests. Please wait a moment and try again.';
    if (status >= 500) return 'The server had a problem. Please try again shortly.';
    if (status === 404) return 'That could not be found.';
    return 'Something went wrong. Please try again.';
  }

  function api(path, opts) {
    opts = opts || {};
    if (!navigator.onLine) return Promise.reject(new ApiError('You are offline. Check your connection and try again.', 0, 'offline'));
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, opts.timeout || 30000);
    var headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          if (res.status === 401 && state.user && !(opts.noLogout)) {
            forceLogout('Your session expired. Please sign in again.');
          }
          throw new ApiError((data && data.error) || friendly(res.status), res.status, data && data.code);
        }
        return data;
      });
    }).catch(function (e) {
      if (e instanceof ApiError) throw e;
      if (e && e.name === 'AbortError') throw new ApiError('The request took too long. Please try again.', 0, 'timeout');
      throw new ApiError('Could not reach the server. Please try again.', 0, 'network');
    }).then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }

  // ------------------------------------------------------------------
  // UI utilities: toast, loading buttons, modal
  // ------------------------------------------------------------------
  function toast(message, type) {
    var box = $('#toasts');
    var el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = message;
    box.appendChild(el);
    setTimeout(function () { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 3800);
    setTimeout(function () { el.remove(); }, 4200);
  }

  function setLoading(btn, on, label) {
    if (!btn) return;
    btn.disabled = !!on;
    btn.classList.toggle('loading', !!on);
    var l = $('.btn-label', btn);
    if (l && label) l.textContent = label;
  }

  function modal(opts) {
    var wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">' +
      '<h3 id="mTitle">' + esc(opts.title) + '</h3>' +
      '<div class="modal-body">' + opts.body + '</div>' +
      '<div class="form-error" id="mError" hidden></div>' +
      '<div class="modal-actions"><button type="button" class="btn ghost" data-m="cancel">Cancel</button>' +
      '<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-m="ok"><span class="btn-label">' + esc(opts.confirm || 'OK') + '</span><span class="spinner" aria-hidden="true"></span></button></div>' +
      '</div>';
    document.body.appendChild(wrap);
    var okBtn = $('[data-m="ok"]', wrap);
    var firstInput = $('input', wrap);
    (firstInput || okBtn).focus();
    function close() { wrap.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap || e.target.closest('[data-m="cancel"]')) return close();
      if (e.target.closest('[data-m="ok"]')) {
        var err = $('#mError', wrap);
        err.hidden = true;
        setLoading(okBtn, true);
        Promise.resolve(opts.onConfirm(wrap)).then(close, function (er) {
          setLoading(okBtn, false);
          err.textContent = (er && er.message) || 'Something went wrong.';
          err.hidden = false;
        });
      }
    });
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  function showScreen(name) {
    $('#auth').hidden = name !== 'auth';
    $('#app').hidden = name !== 'app';
    var s = $('#splash');
    s.classList.add('hide');
    setTimeout(function () { s.hidden = true; }, 400);
  }

  function boot() {
    registerSW();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    updateOnline();

    var started = Date.now();
    var finish = function (fn) {
      var wait = Math.max(0, 700 - (Date.now() - started)); // let the splash be seen briefly
      setTimeout(fn, wait);
    };

    var probe = location.protocol === 'file:'
      ? Promise.reject(new ApiError('No server (opened as a local file).', 404, 'no_api'))
      : api('/api/config', { timeout: 6000 });
    probe.then(function (cfg) {
      state.registrationOpen = cfg.registrationOpen !== false;
      return state.token ? loadSession() : null;
    }).then(function (ok) {
      finish(function () { ok ? enterApp() : enterAuth(); });
    }).catch(function (e) {
      // No backend reachable.
      var noApi = location.protocol === 'file:' || e.status === 404 || e.status === 405;
      if (noApi) { state.demo = true; state.token = null; }
      var cached = null;
      try { cached = JSON.parse(lsGet('hai_user') || 'null'); } catch (x) { cached = null; }
      if (!noApi && state.token && cached) { // offline but previously signed in
        state.user = cached;
        return finish(enterApp);
      }
      finish(function () { enterAuth(!noApi ? 'Could not reach the server. Check your connection and try again.' : ''); });
    });
  }

  function loadSession() {
    return api('/api/me', { noLogout: true }).then(function (d) {
      state.user = d.user; state.remaining = d.remaining;
      lsSet('hai_user', JSON.stringify(d.user));
      return true;
    }).catch(function (e) {
      if (e.status === 401) { state.token = null; lsSet('hai_token', null); return false; }
      throw e;
    });
  }

  function enterAuth(msg) {
    showScreen('auth');
    $('#demoNotice').hidden = !state.demo;
    setAuthMode('login');
    if (msg) showAuthError(msg);
  }

  function enterApp() {
    showScreen('app');
    var u = state.user;
    $('#uName').textContent = u.name;
    $('#uPlan').textContent = u.planLabel || u.plan;
    $('#uAvatar').textContent = (u.name || '?').trim().charAt(0).toUpperCase();
    $('#navAdmin').hidden = !(u.role === 'admin' || state.demo); // demo mode shows the admin panel with sample data
    updateRemaining(state.remaining);
    loadChat();
    switchView('chat');
    renderMessages();
    if (isIosSafari() && !isStandalone()) $('#navInstall').hidden = false;
  }

  function forceLogout(message) {
    var key = state.user ? 'hai_chat_' + state.user.id : null;
    if (key) lsSet(key, null);
    state.token = null; state.user = null; state.messages = []; state.error = null; state.demoAdmin = false;
    lsSet('hai_token', null); lsSet('hai_user', null);
    closeMenu();
    enterAuth(message || '');
  }

  // ------------------------------------------------------------------
  // Online/offline + PWA
  // ------------------------------------------------------------------
  function updateOnline() { $('#offlineBar').hidden = navigator.onLine; }

  function registerSW() {
    if (!('serviceWorker' in navigator) || location.protocol.indexOf('http') !== 0) return;
    navigator.serviceWorker.register('sw.js').catch(function () { /* app still works without it */ });
  }

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function isIosSafari() {
    var ua = navigator.userAgent;
    return /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    state.installPrompt = e;
    $('#navInstall').hidden = false;
  });
  window.addEventListener('appinstalled', function () {
    state.installPrompt = null; $('#navInstall').hidden = true; toast('App installed.', 'success');
  });

  function installApp() {
    if (state.installPrompt) {
      state.installPrompt.prompt();
      state.installPrompt.userChoice.finally(function () { state.installPrompt = null; $('#navInstall').hidden = true; });
    } else if (isIosSafari()) {
      toast('On iPhone/iPad: tap the Share button, then "Add to Home Screen".');
    } else {
      toast('Use your browser menu and choose "Install app" or "Add to Home screen".');
    }
  }

  // ------------------------------------------------------------------
  // Auth
  // ------------------------------------------------------------------
  function setAuthMode(mode) {
    state.authMode = mode;
    var reg = mode === 'register';
    $('#tabLogin').classList.toggle('active', !reg);
    $('#tabRegister').classList.toggle('active', reg);
    $('#tabLogin').setAttribute('aria-selected', String(!reg));
    $('#tabRegister').setAttribute('aria-selected', String(reg));
    $('#nameField').hidden = !reg;
    $('#pwHint').hidden = !reg;
    $('#fPassword').autocomplete = reg ? 'new-password' : 'current-password';
    $('#authSubmit .btn-label').textContent = reg ? 'Create account' : 'Sign in';
    hideAuthError();
    if (reg && !state.registrationOpen && !state.demo) showAuthError('Sign-ups are currently closed.');
  }
  function showAuthError(m) { var e = $('#authError'); e.textContent = m; e.hidden = false; }
  function hideAuthError() { $('#authError').hidden = true; $$('#authForm input').forEach(function (i) { i.classList.remove('invalid'); }); }

  function submitAuth(ev) {
    ev.preventDefault();
    hideAuthError();
    var reg = state.authMode === 'register';
    var name = $('#fName').value.trim();
    var email = $('#fEmail').value.trim().toLowerCase();
    var pw = $('#fPassword').value;
    var bad = null;
    if (reg && !name) bad = ['fName', 'Please enter your name.'];
    else if (!EMAIL_RE.test(email)) bad = ['fEmail', 'Enter a valid email address.'];
    else if (!pw) bad = ['fPassword', 'Enter your password.'];
    else if (reg && pw.length < 8) bad = ['fPassword', 'Password must be at least 8 characters.'];
    if (bad) { $('#' + bad[0]).classList.add('invalid'); $('#' + bad[0]).focus(); return showAuthError(bad[1]); }

    var btn = $('#authSubmit');
    setLoading(btn, true);

    var p;
    if (state.demo) {
      p = Promise.resolve({ token: 'demo', user: { id: 'demo', name: reg ? name : email.split('@')[0], email: email, role: 'user', plan: 'free', planLabel: 'Free plan (demo)' }, remaining: 10 });
    } else {
      p = api(reg ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: reg ? { name: name, email: email, password: pw } : { email: email, password: pw }, noLogout: true });
    }
    p.then(function (d) {
      state.token = d.token; state.user = d.user; state.remaining = d.remaining;
      if (!state.demo) { lsSet('hai_token', d.token); lsSet('hai_user', JSON.stringify(d.user)); }
      $('#fPassword').value = '';
      enterApp();
    }).catch(function (e) {
      showAuthError(e.message);
    }).then(function () { setLoading(btn, false); });
  }

  // ------------------------------------------------------------------
  // Navigation
  // ------------------------------------------------------------------
  function openMenu() { $('#sidebar').classList.add('open'); $('#scrim').hidden = false; }
  function closeMenu() { $('#sidebar').classList.remove('open'); $('#scrim').hidden = true; }

  function switchView(view) {
    state.view = view;
    $('#viewChat').hidden = view !== 'chat';
    $('#viewAdmin').hidden = view !== 'admin';
    $('#viewTitle').textContent = view === 'admin' ? 'Admin panel' : 'Chat';
    $$('.nav-item[data-view]').forEach(function (b) { b.classList.toggle('active', b.dataset.view === view); });
    closeMenu();
    if (view === 'admin') renderAdmin();
    if (view === 'chat') setTimeout(scrollDown, 0);
  }

  // ------------------------------------------------------------------
  // Chat
  // ------------------------------------------------------------------
  var SUGGESTIONS = [
    'Analyze the market for handmade soap in my city',
    'Write 3 Facebook ad variations for a new coffee shop',
    'Compare my top 3 competitors: what should I check?',
    'Help me forecast next month\'s sales from last 3 months'
  ];

  function chatKey() { return state.user ? 'hai_chat_' + state.user.id : null; }
  function loadChat() {
    state.messages = []; state.error = null;
    var raw = lsGet(chatKey());
    if (raw) { try { var a = JSON.parse(raw); if (Array.isArray(a)) state.messages = a.slice(-40); } catch (e) { /* ignore */ } }
  }
  function saveChat() { if (chatKey()) lsSet(chatKey(), JSON.stringify(state.messages.slice(-40))); }

  function fmt(s) { return s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>'); }
  function renderText(text) {
    var parts = String(text).split('```');
    var html = '';
    parts.forEach(function (part, i) {
      if (i % 2 === 1) {
        html += '<pre><code>' + esc(part.replace(/^[a-zA-Z0-9_+-]*\n/, '').replace(/\n$/, '')) + '</code></pre>';
        return;
      }
      var out = '', list = false, para = [];
      var flush = function () { if (para.length) { out += '<p>' + para.join('<br>') + '</p>'; para = []; } };
      esc(part).split('\n').forEach(function (line) {
        var li = line.match(/^\s*[-*]\s+(.*)$/);
        if (li) { flush(); if (!list) { out += '<ul>'; list = true; } out += '<li>' + fmt(li[1]) + '</li>'; }
        else {
          if (list) { out += '</ul>'; list = false; }
          if (line.trim() === '') flush(); else para.push(fmt(line));
        }
      });
      flush(); if (list) out += '</ul>';
      html += out;
    });
    return html;
  }

  function renderMessages() {
    var box = $('#messages');
    var html = '';
    if (!state.messages.length) {
      html += '<div class="empty"><svg class="logo" aria-hidden="true"><use href="#logo-x"/></svg>' +
        '<h3>How can I help your business today?</h3>' +
        '<p class="muted">Market analysis, competitor research, ad copy, sales forecasts and technical help.</p>' +
        '<div class="chips">' + SUGGESTIONS.map(function (s) { return '<button type="button" class="chip" data-action="suggest" data-text="' + esc(s) + '">' + esc(s) + '</button>'; }).join('') + '</div></div>';
    }
    state.messages.forEach(function (m) {
      html += '<div class="msg ' + m.role + '">' + (m.role === 'assistant' ? renderText(m.content) : esc(m.content).replace(/\n/g, '<br>')) + '</div>';
    });
    if (state.busy) html += '<div class="msg assistant" aria-label="Assistant is typing"><span class="typing"><i></i><i></i><i></i></span></div>';
    if (state.error) html += '<div class="msg error-msg" role="alert"><span>' + esc(state.error.message) + '</span><button type="button" class="btn sm" data-action="retry">Try again</button></div>';
    box.innerHTML = html;
    scrollDown();
  }
  function scrollDown() { var b = $('#messages'); b.scrollTop = b.scrollHeight; }

  function updateRemaining(n) {
    state.remaining = n;
    var el = $('#remaining');
    el.hidden = false;
    el.textContent = n == null ? 'Unlimited' : n + ' message' + (n === 1 ? '' : 's') + ' left today';
  }

  var DEMO_REPLIES = [
    '**Demo reply.** This preview has no server connected, so answers are samples.\n\n- Deploy the backend and add your API key to get real replies.\n- Then I can help with market analysis, ads, forecasts and code.',
    'Here is a sample structure you could use:\n\n- **Audience:** who exactly buys?\n- **Offer:** what is the one clear promise?\n- **Channel:** where do they already spend time?\n\n(Demo mode: connect the server for a real, tailored answer.)'
  ];

  function sendMessage(text, isRetry) {
    if (state.busy) return;
    if (!isRetry) {
      text = String(text || '').trim();
      if (!text) return;
      if (text.length > 4000) return toast('Message is too long (max 4000 characters).', 'error');
      state.messages.push({ role: 'user', content: text });
      $('#input').value = ''; autosize();
    }
    state.error = null; state.busy = true; setComposer(); saveChat(); renderMessages();

    var history = state.messages.slice(-20).map(function (m) { return { role: m.role, content: m.content }; });
    var p = state.demo
      ? new Promise(function (r) { setTimeout(function () { r({ reply: DEMO_REPLIES[state.messages.length % 2], remaining: Math.max(0, (state.remaining == null ? 10 : state.remaining) - 1) }); }, 900); })
      : api('/api/chat', { method: 'POST', body: { messages: history }, timeout: 70000 });

    p.then(function (d) {
      state.messages.push({ role: 'assistant', content: d.reply });
      updateRemaining(d.remaining);
    }).catch(function (e) {
      state.error = { message: e.message };
    }).then(function () {
      state.busy = false; setComposer(); saveChat(); renderMessages();
      if (!state.error) $('#input').focus();
    });
  }

  function setComposer() {
    var btn = $('#sendBtn');
    setLoading(btn, state.busy);
    $('#input').disabled = false;
  }

  function autosize() {
    var t = $('#input');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 160) + 'px';
  }

  function newChat() {
    state.messages = []; state.error = null; saveChat(); renderMessages(); closeMenu(); switchView('chat');
  }

  // ------------------------------------------------------------------
  // Admin panel
  // ------------------------------------------------------------------
  function sampleStats() {
    var days = [4, 9, 7, 12, 15, 11, 18].map(function (n, i) {
      var d = new Date(Date.now() - (6 - i) * 86400000);
      return { date: d.toISOString().slice(0, 10), messages: n, errors: i % 3 === 0 ? 1 : 0, tokens: n * 900 };
    });
    return {
      aiConfigured: false, model: 'sample', uptimeSec: 3600,
      totals: { users: 14, admins: 1, members: 3, freeUsers: 10, activeToday: 5, messagesToday: 18, messagesWeek: 76, errorsWeek: 3, inputTokensWeek: 41000, outputTokensWeek: 27500, avgLatencyMs: 2300 },
      days: days,
      top: [{ name: 'Sample User', email: 'sample@example.com', messages: 24 }, { name: 'Another User', email: 'another@example.com', messages: 17 }],
      events: [{ ts: Date.now() - 60000, type: 'login', user: 'sample@example.com', detail: '' }, { ts: Date.now() - 600000, type: 'member_added', user: 'admin@example.com', detail: 'staff@example.com' }]
    };
  }
  function sampleUsers() {
    return { users: [
      { id: 'a', name: 'Admin', email: 'admin@example.com', role: 'admin', planLabel: 'Admin (unlimited, free)', planStatus: 'active', disabled: false, createdAt: Date.now() - 9e8, lastLoginAt: Date.now() - 6e4, messagesToday: 0 },
      { id: 'b', name: 'Staff One', email: 'staff@example.com', role: 'member', planLabel: 'Team member - Paid plan', planStatus: 'active', disabled: false, createdAt: Date.now() - 5e8, lastLoginAt: Date.now() - 3e6, messagesToday: 12 },
      { id: 'c', name: 'Sample User', email: 'sample@example.com', role: 'user', planLabel: 'Free plan', planStatus: 'active', disabled: false, createdAt: Date.now() - 2e8, lastLoginAt: null, messagesToday: 3 }
    ] };
  }

  function adminFetch(kind) {
    if (state.demo) return Promise.resolve(kind === 'users' ? sampleUsers() : sampleStats());
    return api(kind === 'users' ? '/api/admin/users' : '/api/admin/stats');
  }

  function skeleton() {
    return '<div class="grid">' + [1, 2, 3, 4].map(function () { return '<div class="skeleton" style="height:86px"></div>'; }).join('') + '</div><div class="skeleton" style="height:200px"></div>';
  }

  function renderAdmin() {
    $$('.admin-tabs .tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === state.adminTab); });
    var body = $('#adminBody');
    body.innerHTML = skeleton();
    var tab = state.adminTab;
    var req = tab === 'team' ? adminFetch('users') : adminFetch('stats');
    req.then(function (d) {
      if (state.view !== 'admin' || state.adminTab !== tab) return;
      body.innerHTML = (state.demo ? '<div class="notice">Sample data - connect the server to see real numbers.</div>' : '') +
        (tab === 'overview' ? overviewHtml(d) : tab === 'team' ? teamHtml(d) : activityHtml(d));
    }).catch(function (e) {
      body.innerHTML = '<div class="state-box"><h3>Could not load</h3><p>' + esc(e.message) + '</p><button type="button" class="btn primary" data-action="admin-reload">Try again</button></div>';
    });
  }

  function stat(num, lbl) { return '<div class="card stat"><div class="num">' + esc(num) + '</div><div class="lbl">' + esc(lbl) + '</div></div>'; }

  function overviewHtml(d) {
    var t = d.totals;
    var max = Math.max.apply(null, d.days.map(function (x) { return x.messages; }).concat([1]));
    var bars = d.days.map(function (x) {
      return '<div class="bar-col"><span class="bar-val">' + x.messages + '</span><div class="bar" style="height:' + Math.round((x.messages / max) * 100) + '%" title="' + esc(x.date) + ': ' + x.messages + ' messages"></div><span class="bar-lbl">' + esc(x.date.slice(5)) + '</span></div>';
    }).join('');
    var top = d.top.length ? d.top.map(function (u) { return '<tr><td>' + esc(u.name) + '<div class="muted small">' + esc(u.email) + '</div></td><td>' + u.messages + '</td></tr>'; }).join('') : '<tr><td colspan="2" class="muted">No activity yet.</td></tr>';
    return '<div class="grid">' +
      stat(fmtNum(t.users), 'Total users') + stat(fmtNum(t.members), 'Team members') + stat(fmtNum(t.activeToday), 'Active today') +
      stat(fmtNum(t.messagesToday), 'Messages today') + stat(fmtNum(t.messagesWeek), 'Messages (7 days)') + stat(fmtNum(t.errorsWeek), 'Failed requests (7 days)') +
      stat(fmtNum(t.inputTokensWeek + t.outputTokensWeek), 'API tokens (7 days)') + stat((t.avgLatencyMs / 1000).toFixed(1) + 's', 'Avg response time') + '</div>' +
      '<div class="cols"><div class="card"><h3>Messages, last 7 days</h3><div class="bars">' + bars + '</div></div>' +
      '<div class="card"><h3>API usage (7 days)</h3>' +
      '<p class="small muted" style="margin:0 0 8px">Input tokens: <strong style="color:var(--text)">' + fmtNum(t.inputTokensWeek) + '</strong><br>Output tokens: <strong style="color:var(--text)">' + fmtNum(t.outputTokensWeek) + '</strong><br>Model: <strong style="color:var(--text)">' + esc(d.model) + '</strong></p>' +
      '<p>' + (d.aiConfigured ? '<span class="badge ok">AI key configured</span>' : '<span class="badge warn">No API key - demo replies</span>') + ' <span class="badge info">Uptime ' + Math.round(d.uptimeSec / 60) + ' min</span></p></div></div>' +
      '<div class="section-title"><h3>Most active users (7 days)</h3></div><div class="table-wrap"><table><thead><tr><th>User</th><th>Messages</th></tr></thead><tbody>' + top + '</tbody></table></div>';
  }

  function statusBadge(u) {
    if (u.disabled) return '<span class="badge bad">Disabled</span>';
    if (u.role === 'member') return '<span class="badge ' + (u.planStatus === 'active' ? 'ok' : 'warn') + '">' + esc(u.planStatus) + '</span>';
    return '<span class="badge ok">active</span>';
  }

  function teamHtml(d) {
    var rows = d.users.map(function (u) {
      var actions = '';
      if (u.role === 'member') {
        actions += '<select aria-label="Plan status for ' + esc(u.name) + '" data-change="plan" data-id="' + esc(u.id) + '">' +
          ['pending', 'active', 'suspended'].map(function (s) { return '<option value="' + s + '"' + (u.planStatus === s ? ' selected' : '') + '>Plan: ' + s + '</option>'; }).join('') + '</select>';
      }
      if (u.role !== 'admin') {
        actions += '<button type="button" class="btn sm" data-action="toggle-user" data-id="' + esc(u.id) + '" data-disabled="' + (u.disabled ? '1' : '0') + '">' + (u.disabled ? 'Enable' : 'Disable') + '</button>' +
          '<button type="button" class="btn sm" data-action="reset-pw" data-id="' + esc(u.id) + '" data-name="' + esc(u.name) + '">Reset password</button>' +
          '<button type="button" class="btn sm danger" data-action="remove-user" data-id="' + esc(u.id) + '" data-name="' + esc(u.name) + '">Remove</button>';
      } else { actions = '<span class="muted small">Unlimited, free</span>'; }
      return '<tr><td>' + esc(u.name) + '<div class="muted small">' + esc(u.email) + '</div></td><td>' + esc(u.planLabel) + '</td><td>' + statusBadge(u) + '</td><td>' + fmtNum(u.messagesToday) + '</td><td>' + fmtDate(u.lastLoginAt) + '</td><td><div class="row-actions">' + actions + '</div></td></tr>';
    }).join('');
    return '<div class="card" style="margin-bottom:18px"><h3>Add a team member</h3>' +
      '<p class="muted small" style="margin:0 0 12px">Team members use the separate <strong>paid plan</strong>. Set their plan to "active" once they have paid.</p>' +
      '<form id="memberForm" class="form-grid" novalidate>' +
      '<label class="field"><span>Name</span><input name="name" maxlength="60" required autocomplete="off"></label>' +
      '<label class="field"><span>Email</span><input name="email" type="email" maxlength="254" required autocomplete="off"></label>' +
      '<label class="field"><span>Temporary password (10+ chars)</span><input name="password" type="text" minlength="10" maxlength="128" required autocomplete="off"></label>' +
      '<label class="field"><span>Plan status</span><select name="planStatus"><option value="pending">Pending payment</option><option value="active">Active (paid)</option></select></label>' +
      '<button class="btn primary" type="submit"><span class="btn-label">Add member</span><span class="spinner" aria-hidden="true"></span></button></form>' +
      '<div id="memberError" class="form-error" role="alert" hidden style="margin-top:12px"></div></div>' +
      '<div class="section-title"><h3>All users (' + d.users.length + ')</h3></div>' +
      '<div class="table-wrap"><table><thead><tr><th>User</th><th>Plan</th><th>Status</th><th>Msgs today</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function activityHtml(d) {
    var LABEL = { signup: 'Sign-up', login: 'Sign-in', login_failed: 'Failed sign-in', member_added: 'Member added', member_updated: 'Member updated', member_removed: 'Member removed' };
    var rows = d.events.length ? d.events.map(function (e) {
      return '<tr><td>' + fmtDate(e.ts) + '</td><td>' + esc(LABEL[e.type] || e.type) + '</td><td>' + esc(e.user) + '</td><td>' + esc(e.detail) + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="muted">No activity yet.</td></tr>';
    return '<div class="section-title"><h3>Recent activity</h3></div><div class="table-wrap"><table><thead><tr><th>When</th><th>Event</th><th>User</th><th>Detail</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function adminAction(promise, okMsg) {
    if (state.demo) { toast('Demo mode: changes are not saved.'); return Promise.resolve(); }
    return promise.then(function () { toast(okMsg, 'success'); renderAdmin(); }, function (e) { toast(e.message, 'error'); renderAdmin(); });
  }

  function submitMember(form) {
    var btn = $('button[type="submit"]', form);
    var err = $('#memberError');
    err.hidden = true;
    var f = new FormData(form);
    var body = { name: String(f.get('name') || '').trim(), email: String(f.get('email') || '').trim().toLowerCase(), password: String(f.get('password') || ''), planStatus: f.get('planStatus') };
    if (!body.name) { err.textContent = 'Enter the member\'s name.'; err.hidden = false; return; }
    if (!EMAIL_RE.test(body.email)) { err.textContent = 'Enter a valid email address.'; err.hidden = false; return; }
    if (body.password.length < 10) { err.textContent = 'Temporary password must be at least 10 characters.'; err.hidden = false; return; }
    if (state.demo) return toast('Demo mode: changes are not saved.');
    setLoading(btn, true);
    api('/api/admin/members', { method: 'POST', body: body }).then(function () {
      toast('Team member added. Share the email and temporary password with them privately.', 'success');
      renderAdmin();
    }).catch(function (e) { err.textContent = e.message; err.hidden = false; }).then(function () { setLoading(btn, false); });
  }

  // ------------------------------------------------------------------
  // Event wiring
  // ------------------------------------------------------------------
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var a = el.dataset.action;
    switch (a) {
      case 'auth-tab': setAuthMode(el.dataset.tab); break;
      case 'open-menu': openMenu(); break;
      case 'close-menu': closeMenu(); break;
      case 'nav': switchView(el.dataset.view); break;
      case 'new-chat': newChat(); break;
      case 'install': installApp(); break;
      case 'logout': forceLogout(); break; // tokens are stateless: discarding it signs you out on this device
      case 'suggest': sendMessage(el.dataset.text); break;
      case 'retry': sendMessage('', true); break;
      case 'admin-tab': state.adminTab = el.dataset.tab; renderAdmin(); break;
      case 'admin-reload': renderAdmin(); break;
      case 'toggle-user':
        adminAction(api('/api/admin/members/' + encodeURIComponent(el.dataset.id), { method: 'PATCH', body: { disabled: el.dataset.disabled !== '1' } }), 'User updated.');
        break;
      case 'reset-pw':
        modal({
          title: 'Reset password for ' + el.dataset.name, confirm: 'Set password',
          body: '<label class="field"><span>New temporary password (10+ characters)</span><input id="mPw" type="text" autocomplete="off" maxlength="128"></label>',
          onConfirm: function (w) {
            var pw = $('#mPw', w).value;
            if (pw.length < 10) return Promise.reject(new Error('Password must be at least 10 characters.'));
            if (state.demo) { toast('Demo mode: changes are not saved.'); return Promise.resolve(); }
            return api('/api/admin/members/' + encodeURIComponent(el.dataset.id), { method: 'PATCH', body: { newPassword: pw } }).then(function () { toast('Password updated.', 'success'); });
          }
        });
        break;
      case 'remove-user':
        modal({
          title: 'Remove ' + el.dataset.name + '?', confirm: 'Remove', danger: true,
          body: '<p>This permanently deletes the account. This cannot be undone.</p>',
          onConfirm: function () {
            if (state.demo) { toast('Demo mode: changes are not saved.'); return Promise.resolve(); }
            return api('/api/admin/members/' + encodeURIComponent(el.dataset.id), { method: 'DELETE' }).then(function () { toast('User removed.', 'success'); renderAdmin(); });
          }
        });
        break;
    }
  });

  document.addEventListener('change', function (e) {
    var el = e.target.closest('[data-change="plan"]');
    if (!el) return;
    adminAction(api('/api/admin/members/' + encodeURIComponent(el.dataset.id), { method: 'PATCH', body: { planStatus: el.value } }), 'Plan status updated.');
  });

  document.addEventListener('submit', function (e) {
    if (e.target.id === 'authForm') return submitAuth(e);
    if (e.target.id === 'composer') { e.preventDefault(); return sendMessage($('#input').value); }
    if (e.target.id === 'memberForm') { e.preventDefault(); return submitMember(e.target); }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMenu();
    if (e.target.id === 'input' && e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) {
      e.preventDefault();
      sendMessage($('#input').value);
    }
  });
  document.addEventListener('input', function (e) { if (e.target.id === 'input') autosize(); });
  window.addEventListener('resize', function () { if (window.innerWidth > 860) closeMenu(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
