// Shared presentation helpers for Vishwakarma pages.
//
// Presentation only. This module must never change what the backend does:
// no API shapes, no pricing math, no auth decisions, no secret handling.
// Pages import the small pieces they need; each page keeps its own logic.
//
//   import { $, el, money, api, notice, requireAdmin } from '/shared/ui.js';
//
// `api()` sends the browser's own session cookies and nothing else — there is
// deliberately no place to put a token here, so a page can never leak one.

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function el(tag, attrs = {}, kids = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  // [].concat(kids) keeps nulls in the list, and append(null) writes the
  // *string* "null" into the page — so nulls are skipped, not rendered.
  for (const c of [].concat(kids)) if (c != null) n.append(c);
  return n;
}

export const money = (paise, cur = 'INR') => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: cur, maximumFractionDigits: 2,
}).format((paise || 0) / 100);

// Same-origin JSON. Throws an Error carrying the server's message, so callers
// show what the backend actually said instead of inventing their own wording.
export async function api(path, body) {
  const res = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Request failed (${res.status})`);
  return data;
}

// One live region per page. Pass kind '' to clear it without a flash.
export function notice(box, kind, text) {
  box.textContent = '';
  if (text) box.append(el('div', { class: kind, text }));
}

// Admin gate shared by every restricted page: the session cookie goes out,
// the verdict comes back, and a non-admin gets the same restricted screen.
export async function requireAdmin(gate) {
  try {
    const data = await api('/api/auth/check-admin');
    if (data?.is_admin) return true;
  } catch { /* fall through to restricted view */ }
  gate.innerHTML = '';
  gate.append(el('div', {}, [
    el('strong', { text: 'Restricted area. ' }),
    document.createTextNode('Sign in with an administrator account, then reopen this page. '),
    el('a', { href: '/provision', text: 'Go to sign-in' }),
  ]));
  return false;
}
