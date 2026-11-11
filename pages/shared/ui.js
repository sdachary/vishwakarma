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

// Fresh-credential fields for the decommission form, per provider. The delete
// route takes the same keys credentialsFromValues reads, so this table and
// those functions must agree — a field here with no reader is a box whose
// contents go nowhere, and a reader with no field is a credential the UI can
// never supply. Manifest-driven rendering (flag inputs, read from catalog) is
// the upgrade path; a two-entry map is all there is today, so indirection
// would be theatre.
export const DELETE_CREDENTIAL_FIELDS = {
  'gcp-vm': [
    { key: 'saEmail', label: 'Service-account email', secret: false },
    { key: 'saKey', label: 'Fresh private-key block', secret: true },
  ],
  'oci-vm': [
    { key: 'tenancyOcid', label: 'Tenancy OCID', secret: false },
    { key: 'ociUserOcid', label: 'User OCID', secret: false },
    { key: 'ociFingerprint', label: 'Key fingerprint', secret: false },
    { key: 'ociPrivateKey', label: 'Fresh API private key', secret: true },
  ],
};

/**
 * Build the credential inputs for one decommission form. Returns {wrap, read}
 * where read() collects {key: value} for the POST body. Secret fields render
 * as password inputs; values live in the DOM until submit, never in storage.
 */
export function deleteCredentialInputs(provider, qualifier) {
  const fields = DELETE_CREDENTIAL_FIELDS[provider] || DELETE_CREDENTIAL_FIELDS['gcp-vm'];
  const wrap = el('div', {});
  const controls = {};
  for (const f of fields) {
    const input = el('input', {
      type: f.secret ? 'password' : 'text',
      placeholder: f.label,
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      'aria-label': `${f.label} for ${qualifier}`,
    });
    controls[f.key] = input;
    wrap.append(input);
  }
  return {
    wrap,
    read: () => Object.fromEntries(Object.entries(controls).map(([k, c]) => [k, c.value])),
    clearSecrets: () => {
      for (const f of fields) if (f.secret) controls[f.key].value = '';
    },
  };
}

// ─── Accessible Dialog Utility ─────────────────────────────────────
/**
 * Show an accessible dialog with form fields.
 * Resolves with an object of field values, or null if cancelled/closed.
 * Traps focus, closes on Escape / overlay click / Cancel.
 *   const { reason } = await dialog({ title: 'Reject order', fields: [...] });
 */
export function dialog({ title, fields, confirmText = 'Confirm', cancelText = 'Cancel' }) {
  return new Promise((resolve) => {
    let done = false;
    const close = (val) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onEscape);
      overlay.remove();
      resolve(val);
    };
    const onEscape = (e) => { if (e.key === 'Escape') close(null); };

    const form = el('form', { class: 'dialog-form', novalidate: false }, [
      el('div', { class: 'dialog-fields' }, fields.map(f => {
        const id = `dialog-${f.name}`;
        const input = f.type === 'textarea'
          ? el('textarea', { id, name: f.name, required: true, placeholder: f.placeholder, rows: f.rows || 3 })
          : el('input', {
              type: f.secret ? 'password' : (f.type || 'text'),
              id, name: f.name, required: true, placeholder: f.placeholder,
            });
        input.value = f.value || '';
        return el('div', { class: 'dialog-field' }, [el('label', { for: id, text: f.label }), input]);
      })),
      el('div', { class: 'dialog-actions' }, [
        el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close(null) }, cancelText),
        el('button', { type: 'submit', class: 'btn btn-primary' }, confirmText),
      ]),
    ]);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      close(Object.fromEntries(new FormData(form).entries()));
    });

    const overlay = el('div', { class: 'dialog-overlay' }, [
      el('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
        el('header', {}, [
          el('h3', { text: title }),
          el('button', { class: 'dialog-close', 'aria-label': 'Close', onclick: () => close(null) }, '×'),
        ]),
        form,
      ]),
    ]);

    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    document.addEventListener('keydown', onEscape);
    document.body.append(overlay);

    // Focus trap + initial focus
    const focusable = () => [...overlay.querySelectorAll('input, textarea, select, button')];
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = focusable();
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    requestAnimationFrame(() => focusable()[0]?.focus());
  });
}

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
