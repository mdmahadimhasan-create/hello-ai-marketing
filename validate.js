'use strict';
// Input validation helpers. Each returns { value } on success or { error } on failure.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function email(v) {
  if (typeof v !== 'string') return { error: 'Enter a valid email address.' };
  const s = v.trim().toLowerCase();
  if (s.length > 254 || !EMAIL_RE.test(s)) return { error: 'Enter a valid email address.' };
  return { value: s };
}

function name(v) {
  if (typeof v !== 'string') return { error: 'Enter a name (1-60 characters).' };
  const s = v.trim().replace(/\s+/g, ' ');
  if (s.length < 1 || s.length > 60 || CONTROL_RE.test(s)) return { error: 'Enter a name (1-60 characters).' };
  return { value: s };
}

function password(v, min = 8) {
  if (typeof v !== 'string' || v.length < min) return { error: `Password must be at least ${min} characters.` };
  if (v.length > 128) return { error: 'Password must be 128 characters or fewer.' };
  return { value: v };
}

function oneOf(v, list, label) {
  if (!list.includes(v)) return { error: `Invalid ${label}.` };
  return { value: v };
}

// Chat history: array of {role, content}; must end with a user message.
function chatMessages(v) {
  if (!Array.isArray(v) || v.length === 0 || v.length > 20) {
    return { error: 'Send between 1 and 20 messages.' };
  }
  const out = [];
  for (const m of v) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      return { error: 'Invalid message format.' };
    }
    const content = m.content.trim();
    if (!content) return { error: 'Messages cannot be empty.' };
    if (content.length > 4000) return { error: 'A message is too long (max 4000 characters).' };
    // Merge consecutive same-role turns so the provider always gets a clean alternation.
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += '\n\n' + content;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return { error: 'The last message must be from the user.' };
  return { value: out };
}

module.exports = { email, name, password, oneOf, chatMessages };
