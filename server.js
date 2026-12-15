'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const cfg = require('./src/lib/config');
const db = require('./src/lib/store');
const auth = require('./lib/auth');
const sec = require('./src/lib/security');
const v = require('./src/lib/validate');

db.init();

// ---------------------------------------------------------------------------
// Admin seeding: the admin account comes from .env (ADMIN_EMAIL / ADMIN_PASSWORD)
// ---------------------------------------------------------------------------
function seedAdmin() {
  if (!cfg.adminEmail || cfg.adminPassword.length < 10) {
    console.warn('WARN: ADMIN_EMAIL / ADMIN_PASSWORD (10+ chars) not set - no admin account available.');
    return;
  }
  let admin = db.users.byEmail(cfg.adminEmail);
  if (!admin) {
    db.users.create({
      email: cfg.adminEmail, name: 'Admin', role: 'admin', plan: 'admin', planStatus: 'active',
      passHash: auth.hashPassword(cfg.adminPassword),
    });
    console.log('Admin account created for', cfg.adminEmail);
  } else {
    // .env is the source of truth for the admin password and role.
    const patch = { role: 'admin', plan: 'admin', planStatus: 'active', disabled: false };
    if (!auth.verifyPassword(cfg.adminPassword, admin.passHash)) patch.passHash = auth.hashPassword(cfg.adminPassword);
    db.users.update(admin.id, patch);
  }
}
seedAdmin();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const ROLE_LABEL = { admin: 'Admin', member: 'Team member', user: 'User' };

function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, plan: u.plan,
    planStatus: u.planStatus, planLabel: planLabel(u), disabled: !!u.disabled,
    createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null,
  };
}

function planLabel(u) {
  if (u.role === 'admin') return 'Admin (unlimited, free)';
  if (u.role === 'member') return 'Team member - Paid plan';
  return 'Free plan';
}

function dailyLimit(u) {
  if (u.role === 'admin') return Infinity;
  if (u.role === 'member') return u.planStatus === 'active' ? cfg.limits.member : 0;
  return cfg.limits.free;
}

const startOfUtcDay = (t = Date.now()) => t - (t % 86400000);

function usedToday(userId) {
  const from = startOfUtcDay();
  let n = 0;
  for (const r of db.usage()) if (r.userId === userId && r.ts >= from && r.ok) n++;
  return n;
}

function send(res, status, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

class HttpError extends Error {
  constructor(status, message, code, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function limit(name, max, windowMs, key) {
  const r = sec.rateLimit(name, max, windowMs, key);
  if (!r.ok) {
    throw new HttpError(429, `Too many requests. Please try again in ${r.retryAfter} seconds.`, 'rate_limited', { 'Retry-After': String(r.retryAfter) });
  }
}

function requireUser(ctx) {
  const header = ctx.req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const payload = auth.verifyToken(token);
  const user = payload && db.users.byId(payload.sub);
  if (!user || user.disabled) throw new HttpError(401, 'Please sign in again.', 'unauthorized');
  ctx.user = user;
  return user;
}

function requireAdmin(ctx) {
  const u = requireUser(ctx);
  if (u.role !== 'admin') throw new HttpError(403, 'Admin access only.', 'forbidden');
  return u;
}

function must(result) {
  if (result.error) throw new HttpError(400, result.error, 'invalid_input');
  return result.value;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/config', async () => ({
  appName: cfg.appName,
  registrationOpen: cfg.registrationOpen,
  contactEmail: cfg.contactEmail,
}));

route('POST', '/api/auth/register', async (ctx) => {
  limit('register', 5, 3600 * 1000, ctx.ip);
  if (!cfg.registrationOpen) throw new HttpError(403, 'Sign-ups are currently closed.', 'closed');
  const body = await sec.readJson(ctx.req);
  const name = must(v.name(body.name));
  const email = must(v.email(body.email));
  const password = must(v.password(body.password));
  if (email === cfg.adminEmail) throw new HttpError(400, 'This email cannot be used to register.', 'invalid_input');
  if (db.users.byEmail(email)) throw new HttpError(409, 'An account with this email already exists.', 'exists');
  const u = db.users.create({
    email, name, role: 'user', plan: 'free', planStatus: 'active',
    passHash: auth.hashPassword(password), lastLoginAt: Date.now(),
  });
  db.addEvent('signup', u.id, email);
  return { token: auth.issueToken(u.id), user: publicUser(u), remaining: Math.max(0, cfg.limits.free) };
});

route('POST', '/api/auth/login', async (ctx) => {
  limit('login-ip', 20, 15 * 60 * 1000, ctx.ip);
  const body = await sec.readJson(ctx.req);
  const email = must(v.email(body.email));
  if (typeof body.password !== 'string' || body.password.length > 128) throw new HttpError(400, 'Enter your password.', 'invalid_input');
  limit('login-email', 8, 15 * 60 * 1000, email);
  const u = db.users.byEmail(email);
  const okPw = u ? auth.verifyPassword(body.password, u.passHash) : auth.burnTime(body.password) && false;
  if (!u || !okPw) {
    db.addEvent('login_failed', u ? u.id : null, email);
    throw new HttpError(401, 'Incorrect email or password.', 'bad_credentials');
  }
  if (u.disabled) throw new HttpError(403, 'This account has been disabled. Contact the admin.', 'disabled');
  db.users.update(u.id, { lastLoginAt: Date.now() });
  db.addEvent('login', u.id, '');
  const lim = dailyLimit(u);
  return {
    token: auth.issueToken(u.id), user: publicUser(u),
    remaining: lim === Infinity ? null : Math.max(0, lim - usedToday(u.id)),
  };
});

route('GET', '/api/me', async (ctx) => {
  const u = requireUser(ctx);
  const lim = dailyLimit(u);
  return { user: publicUser(u), remaining: lim === Infinity ? null : Math.max(0, lim - usedToday(u.id)) };
});

const SYSTEM_PROMPT =
  'You are Hello AI Marketing, an assistant for online business owners. Help with market analysis, competitor analysis, ' +
  'ad and content writing, sales forecasting and technical/coding questions. Be practical, concise and well structured. ' +
  'You do not have live market data unless the user provides it - say so plainly instead of inventing numbers, ' +
  'and label any estimate as an estimate. Reply in the language the user writes in.';

async function callAI(messages) {
  if (!cfg.anthropicKey) {
    return {
      text: 'Demo reply: the server has no ANTHROPIC_API_KEY configured yet, so this is a placeholder answer. ' +
        'Add your key to the .env file and restart the server to get real AI responses.',
      inTok: 0, outTok: 0,
    };
  }
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: cfg.model, max_tokens: cfg.maxTokens, system: SYSTEM_PROMPT, messages }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    // Log details server-side only; never leak provider errors or keys to the browser.
    console.error('AI provider error', res.status, (await res.text().catch(() => '')).slice(0, 300));
    throw new Error('provider_' + res.status);
  }
  const json = await res.json();
  const text = (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  return { text: text || '(No answer was returned.)', inTok: json.usage?.input_tokens || 0, outTok: json.usage?.output_tokens || 0 };
}

route('POST', '/api/chat', async (ctx) => {
  const u = requireUser(ctx);
  limit('chat', 20, 60 * 1000, u.id);
  const body = await sec.readJson(ctx.req, 120 * 1024);
  const messages = must(v.chatMessages(body.messages));
  const lim = dailyLimit(u);
  if (u.role === 'member' && u.planStatus !== 'active') {
    throw new HttpError(403, 'Your paid plan is not active yet. Please contact the admin.', 'plan_inactive');
  }
  const used = lim === Infinity ? 0 : usedToday(u.id);
  if (used >= lim) {
    throw new HttpError(429, 'You have reached today\'s message limit. It resets at 00:00 UTC.', 'daily_limit');
  }
  const t0 = Date.now();
  try {
    const out = await callAI(messages);
    db.addUsage({ ts: Date.now(), userId: u.id, inTok: out.inTok, outTok: out.outTok, ms: Date.now() - t0, ok: true });
    return { reply: out.text, remaining: lim === Infinity ? null : Math.max(0, lim - used - 1) };
  } catch (e) {
    db.addUsage({ ts: Date.now(), userId: u.id, inTok: 0, outTok: 0, ms: Date.now() - t0, ok: false });
    throw new HttpError(502, 'The AI service is not responding right now. Please try again in a moment.', 'ai_unavailable');
  }
});

// ---- Admin ----
route('GET', '/api/admin/stats', async (ctx) => {
  requireAdmin(ctx);
  const now = Date.now();
  const today = startOfUtcDay(now);
  const usage = db.usage();
  const users = db.users.all();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const from = today - i * 86400000;
    const rows = usage.filter((r) => r.ts >= from && r.ts < from + 86400000);
    days.push({
      date: new Date(from).toISOString().slice(0, 10),
      messages: rows.filter((r) => r.ok).length,
      errors: rows.filter((r) => !r.ok).length,
      tokens: rows.reduce((a, r) => a + r.inTok + r.outTok, 0),
    });
  }
  const week = usage.filter((r) => r.ts >= today - 6 * 86400000);
  const okWeek = week.filter((r) => r.ok);
  const perUser = {};
  for (const r of week) if (r.ok) perUser[r.userId] = (perUser[r.userId] || 0) + 1;
  const top = Object.entries(perUser).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => {
    const u = db.users.byId(id);
    return { name: u ? u.name : 'Deleted user', email: u ? u.email : '', messages: n };
  });
  return {
    aiConfigured: !!cfg.anthropicKey,
    model: cfg.model,
    totals: {
      users: users.length,
      admins: users.filter((u) => u.role === 'admin').length,
      members: users.filter((u) => u.role === 'member').length,
      freeUsers: users.filter((u) => u.role === 'user').length,
      activeToday: new Set(usage.filter((r) => r.ts >= today).map((r) => r.userId)).size,
      messagesToday: days[6].messages,
      messagesWeek: okWeek.length,
      errorsWeek: week.length - okWeek.length,
      inputTokensWeek: week.reduce((a, r) => a + r.inTok, 0),
      outputTokensWeek: week.reduce((a, r) => a + r.outTok, 0),
      avgLatencyMs: okWeek.length ? Math.round(okWeek.reduce((a, r) => a + r.ms, 0) / okWeek.length) : 0,
    },
    days, top,
    uptimeSec: Math.round(process.uptime()),
    events: db.events().slice(-40).reverse().map((e) => {
      const u = e.userId ? db.users.byId(e.userId) : null;
      return { ts: e.ts, type: e.type, user: u ? u.email : '', detail: e.detail };
    }),
  };
});

route('GET', '/api/admin/users', async (ctx) => {
  requireAdmin(ctx);
  const from = startOfUtcDay();
  const todayCount = {};
  for (const r of db.usage()) if (r.ts >= from && r.ok) todayCount[r.userId] = (todayCount[r.userId] || 0) + 1;
  return {
    users: db.users.all()
      .slice().sort((a, b) => b.createdAt - a.createdAt)
      .map((u) => ({ ...publicUser(u), messagesToday: todayCount[u.id] || 0 })),
  };
});

route('POST', '/api/admin/members', async (ctx) => {
  const admin = requireAdmin(ctx);
  limit('admin-write', 60, 60 * 1000, admin.id);
  const body = await sec.readJson(ctx.req);
  const name = must(v.name(body.name));
  const email = must(v.email(body.email));
  const password = must(v.password(body.password, 10));
  const planStatus = must(v.oneOf(body.planStatus || 'pending', ['pending', 'active'], 'plan status'));
  if (email === cfg.adminEmail) throw new HttpError(400, 'This email belongs to the admin.', 'invalid_input');
  if (db.users.byEmail(email)) throw new HttpError(409, 'An account with this email already exists.', 'exists');
  const u = db.users.create({
    email, name, role: 'member', plan: 'member-paid', planStatus,
    passHash: auth.hashPassword(password), addedBy: admin.id,
  });
  db.addEvent('member_added', admin.id, email);
  return { user: publicUser(u) };
});

function memberFromParams(ctx) {
  const u = db.users.byId(ctx.params.id);
  if (!u) throw new HttpError(404, 'User not found.', 'not_found');
  if (u.role === 'admin') throw new HttpError(403, 'The admin account cannot be changed here.', 'forbidden');
  return u;
}

route('PATCH', '/api/admin/members/:id', async (ctx) => {
  const admin = requireAdmin(ctx);
  limit('admin-write', 60, 60 * 1000, admin.id);
  const target = memberFromParams(ctx);
  const body = await sec.readJson(ctx.req);
  const patch = {};
  if (body.planStatus !== undefined) {
    if (target.role !== 'member') throw new HttpError(400, 'Plan status applies to team members only.', 'invalid_input');
    patch.planStatus = must(v.oneOf(body.planStatus, ['pending', 'active', 'suspended'], 'plan status'));
  }
  if (body.disabled !== undefined) {
    if (typeof body.disabled !== 'boolean') throw new HttpError(400, 'Invalid value.', 'invalid_input');
    patch.disabled = body.disabled;
  }
  if (body.name !== undefined) patch.name = must(v.name(body.name));
  if (body.newPassword !== undefined) patch.passHash = auth.hashPassword(must(v.password(body.newPassword, 10)));
  if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to update.', 'invalid_input');
  const updated = db.users.update(target.id, patch);
  db.addEvent('member_updated', admin.id, `${target.email}: ${Object.keys(patch).map((k) => (k === 'passHash' ? 'password' : k)).join(', ')}`);
  return { user: publicUser(updated) };
});

route('DELETE', '/api/admin/members/:id', async (ctx) => {
  const admin = requireAdmin(ctx);
  limit('admin-write', 60, 60 * 1000, admin.id);
  const target = memberFromParams(ctx);
  db.users.remove(target.id);
  db.addEvent('member_removed', admin.id, target.email);
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(cfg.publicDir, rel));
  if (!file.startsWith(cfg.publicDir + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(file).toLowerCase();
    const noCache = ext === '.html' || path.basename(file) === 'sw.js' || path.basename(file) === 'manifest.json';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  sec.applyHeaders(res);
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const ip = sec.clientIp(req);

  try {
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
      return serveStatic(req, res, pathname);
    }

    // ---- API: CORS + global rate limit ----
    if (!sec.originAllowed(req)) return send(res, 403, { error: 'Origin not allowed.', code: 'cors' });
    sec.applyCors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    limit('global', 240, 60 * 1000, ip);

    const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
    if (!r) {
      const known = routes.some((x) => x.re.test(pathname));
      return send(res, known ? 405 : 404, { error: known ? 'Method not allowed.' : 'Not found.' });
    }
    const m = pathname.match(r.re);
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    const out = await r.handler({ req, res, url, ip, params });
    send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpError || e.status) {
      return send(res, e.status || 400, { error: e.message, code: e.code || 'error' }, e.extra);
    }
    console.error('Unhandled error:', e);
    send(res, 500, { error: 'Something went wrong on our side. Please try again.', code: 'server_error' });
  }
});

server.requestTimeout = 90000;
server.headersTimeout = 15000;

server.listen(cfg.port, () => {
  console.log(`${cfg.appName} running on http://localhost:${cfg.port}  (AI key: ${cfg.anthropicKey ? 'set' : 'NOT set - demo replies'})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { try { db.flush(); } catch {} process.exit(0); });
}
