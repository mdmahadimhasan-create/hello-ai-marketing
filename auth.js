'use strict';
const crypto = require('crypto');
const cfg = require('./config');

// ---- Passwords: salted scrypt (built into Node, no packages needed) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [type, saltHex, hashHex] = String(stored).split('$');
    if (type !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// A throw-away hash so "unknown email" takes the same time as "wrong password".
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));
const burnTime = (pw) => verifyPassword(pw, DUMMY_HASH);

// ---- Tokens: minimal HS256 JWT ----
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sign = (input) => crypto.createHmac('sha256', cfg.jwtSecret).update(input).digest('base64url');
const TOKEN_TTL = 7 * 24 * 3600; // 7 days

function issueToken(userId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: userId, iat: now, exp: now + TOKEN_TTL });
  return `${head}.${body}.${sign(head + '.' + body)}`;
}

function verifyToken(token) {
  try {
    const [h, p, s] = String(token).split('.');
    if (!h || !p || !s) return null;
    const expected = Buffer.from(sign(h + '.' + p));
    const given = Buffer.from(s);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, burnTime, issueToken, verifyToken };
