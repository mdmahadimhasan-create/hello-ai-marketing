'use strict';
// Very small JSON-file database. Fine for a prototype / single server.
// For real production traffic move this to PostgreSQL, MySQL, MongoDB, etc.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');

const FILE = path.join(cfg.dataDir, 'db.json');
const MAX_USAGE = 20000;
const MAX_EVENTS = 1000;

let data = { users: [], usage: [], events: [] };
let timer = null;

function init() {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  if (fs.existsSync(FILE)) {
    try {
      data = Object.assign({ users: [], usage: [], events: [] }, JSON.parse(fs.readFileSync(FILE, 'utf8')));
    } catch (e) {
      const bad = FILE + '.corrupt-' + Date.now();
      fs.copyFileSync(FILE, bad);
      console.error('WARN: db.json was unreadable; backed up to', bad);
    }
  }
}

function flush() {
  clearTimeout(timer);
  timer = null;
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, FILE); // atomic replace
}

function save() {
  if (timer) return;
  timer = setTimeout(() => {
    try { flush(); } catch (e) { console.error('DB save failed:', e.message); }
  }, 300);
  timer.unref();
}

const newId = () => crypto.randomBytes(9).toString('base64url');

const users = {
  all: () => data.users,
  byId: (id) => data.users.find((u) => u.id === id) || null,
  byEmail: (email) => data.users.find((u) => u.email === email) || null,
  create(fields) {
    const u = { id: newId(), createdAt: Date.now(), disabled: false, ...fields };
    data.users.push(u);
    save();
    return u;
  },
  update(id, patch) {
    const u = users.byId(id);
    if (!u) return null;
    Object.assign(u, patch);
    save();
    return u;
  },
  remove(id) {
    const i = data.users.findIndex((u) => u.id === id);
    if (i === -1) return false;
    data.users.splice(i, 1);
    save();
    return true;
  },
};

function addUsage(rec) {
  data.usage.push(rec);
  if (data.usage.length > MAX_USAGE) data.usage.splice(0, data.usage.length - MAX_USAGE);
  save();
}

function addEvent(type, userId, detail) {
  data.events.push({ ts: Date.now(), type, userId: userId || null, detail: detail || '' });
  if (data.events.length > MAX_EVENTS) data.events.splice(0, data.events.length - MAX_EVENTS);
  save();
}

module.exports = {
  init,
  flush,
  users,
  usage: () => data.usage,
  events: () => data.events,
  addUsage,
  addEvent,
};
