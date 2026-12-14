'use strict';
const path = require('path');
const crypto = require('crypto');
const { loadEnv } = require('./env');

loadEnv();

const num = (key, def) => {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? n : def;
};
const bool = (key, def) => {
  const v = process.env[key];
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
};

const cfg = {
  appName: 'Hello AI Marketing',
  env: process.env.NODE_ENV || 'development',
  port: num('PORT', 3000),
  trustProxy: bool('TRUST_PROXY', false),
  anthropicKey: (process.env.ANTHROPIC_API_KEY || '').trim(),
  model: process.env.AI_MODEL || 'claude-sonnet-5-5',
  maxTokens: num('MAX_REPLY_TOKENS', 1024),
  jwtSecret: process.env.JWT_SECRET || '',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean),
  registrationOpen: bool('REGISTRATION_OPEN', true),
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  contactEmail: (process.env.CONTACT_EMAIL || '').trim(),
  limits: {
    free: num('LIMIT_FREE_DAILY', 10),
    member: num('LIMIT_MEMBER_DAILY', 200),
  },
  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
  publicDir: path.join(__dirname, '..', 'public'),
};

if (!cfg.jwtSecret || cfg.jwtSecret.length < 32) {
  if (cfg.env === 'production') {
    console.error('FATAL: JWT_SECRET must be set (32+ characters) in production. See .env.example');
    process.exit(1);
  }
  cfg.jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('WARN: JWT_SECRET missing/short - using a temporary one. Logins reset on every restart.');
}

module.exports = cfg;
