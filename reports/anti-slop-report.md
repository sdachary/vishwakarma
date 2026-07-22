# Anti-Slop Report — Vishwakarma

**Rating: Mostly Original with Some Slop Detected**

The design system (`DESIGN.md`, `shared/styles.css`) is strong, opinionated, and internally consistent. The slop lives in the gap between the design spec and actual page implementations — rules are documented but not enforced. Every finding below violates a stated DESIGN.md directive.

---

## 1. Emoji as Icons (DESIGN.md §7 — "Don't use emoji as icons or in headings")

| Location | Emoji | Context |
|----------|-------|---------|
| `index.html:118` | `☾` | Theme toggle button icon |
| `index.html:234` | `ℹ️` | SSH view heading "ℹ️ Usage" |
| `login.html:142,187,220` | `👁` / `🙈` | Password visibility toggle (inline & JS `togglePw`) |
| `serverless-guides.html:66+` | `📱💻✅📧📁🔐` | Decorative icons in guide cards |
| `_worker.js:1004` | `🔐` | Email template "Access Your Portal" button |

**Fix**: Replace with inline SVGs or CSS-only indicators. The `☾` can be a sun/moon SVG pair (swap on theme). Password toggle should use an SVG eye-slash/eye pair. Guide icons can use simple text labels or the existing `--teal` colored bullet patterns.

---

## 2. Ghost Dependency — Font Awesome (`fas fa-*`) Without Loading the Library

`index.html` references two Font Awesome classes:

- `index.html:879` — `<i class="fas fa-copy"></i>` (copy button in drawer)
- `index.html:912` — `<i class="fas fa-exclamation-triangle"></i>` (error fallback)

Neither Font Awesome CSS nor JS is loaded anywhere in the project. These render as invisible/blank squares in every browser.

**Fix**: Remove `fas fa-*` classes. Replace with inline SVGs or plain text (copy button: text "Copy", error area: SVG triangle or styled text). 5-minute fix.

---

## 3. Mixed Naming — `--cyan` / `--teal` and `--gold` / `--amber` Duality

`styles.css` defines these as identical values under different names:

```css
--teal: #0d9488;   --cyan: #0d9488;       /* light: same hex */
--teal: #2dd4bf;   --cyan: #2dd4bf;       /* dark: same hex */
--gold: #f59e0b;   --amber: #f59e0b;      /* light: same hex */
--gold: #fbbf24;   --amber: #fbbf24;      /* dark: same hex */
```

Additionally, suffix conventions differ: `--teal-lt` vs `--cyan-lo` (light/low).

14 HTML references use `--cyan` when `--teal` is the DESIGN.md-mandated single accent:
- `index.html`: 7 inline `color:var(--cyan)` usages
- `guide.html`: 3 CSS rule references (`color: var(--cyan)`, `background: var(--cyan-lo)`)
- `index.html`: `border-left:3px solid var(--cyan)` (violates "no left-border accent" too)

**Fix**: Pick one name (`--teal` per DESIGN.md), alias `--cyan` to `--teal` for backward compat (or delete `--cyan` and replace all usages). Same for `--amber`. 15-minute refactor.

---

## 4. Hardcoded Inline Styles — Token System Betrayed

100+ `style="..."` attributes across the codebase, many using values that already exist as CSS variables or component classes.

### Anti-patterns:

**Class already exists but inline used instead** (index.html):
| Line | Inline | Should Be |
|------|--------|-----------|
| 202 | `style="font-size:28px; font-weight:700; color:var(--ink); margin-bottom:8px;"` | `h1` or `.page-title` |
| 203 | `style="color:var(--ink3); font-size:13px;"` | `.page-subtitle` |
| 210-229 | Entire form UI inline (`padding:20px; background:var(--surface)`) | `.form-wrap`, `.card-body` |
| 561 | `style="display:flex; justify-content:space-between; align-items:center; padding:20px; border-bottom:1px solid var(--border);"` | Drawer header, already has `.drawer-header` class |

**Hardcoded hex values bypassing the theme system:**

| Location | Value | Missing Token |
|----------|-------|---------------|
| `login.html:96` | `background: #faf0ef` | `--red-lo` exists (`#fef2f2`) |
| `_worker.js:974` | `color:#888` | `--ink4` (#a1a1aa) or `--ink5` |
| `reset-password.html:55` | `color:#666` | No exact match but `--ink3` or `--ink4` |
| `register.html:123` | `color:#666` | Same issue |

**Fix**: Define reusable classes in `shared/styles.css` for common heading/subtitle/body patterns. Replace inline styles with classes. Hardcoded hex → existing tokens. 30-45 minute refactor.

---

## 5. Inline `<style>` Blocks Proliferate Across Pages

DESIGN.md §9: *"CSS changes go in `shared/styles.css` — NOT in page-specific inline `<style>`"*

| Page | Inline CSS Lines | Assessment |
|------|-----------------|------------|
| `provision.html` | ~400 lines (11-407) | Contains entire component system — duplicate of shared styles |
| `login.html` | ~110 lines (9-120) | Mostly form styles that belong in shared CSS |
| `guide.html` | ~40 lines (9-42) | Reasonable for page-unique layout |
| `dpo.html` | ~35 lines | Page-unique, acceptable |
| `terms.html` | ~35 lines | Page-unique, acceptable |
| `privacy.html` | ~35 lines | Page-unique, acceptable |
| `security.html` | ~35 lines | Page-unique, acceptable |

**provision.html** is the worst offender: it re-declares an entire card grid, form system, navigation bar, modal, overlay, sheet, toast, auth modal, and cloud helper system — all inline. This means provision.html would break if shared styles change.

**Fix**: Migrate the reusable classes from `provision.html`'s inline `<style>` into `shared/styles.css`. The page-unique rules (e.g., `.svc-grid`, `.svc-card`, `.sticky-bar`, `.oci-section`) belong there. 45-60 minutes.

---

## 6. Inconsistent Dark Mode Support

| Page | `theme.js` loaded | `html.dark` CSS | Dark mode works |
|------|-------------------|-----------------|-----------------|
| `index.html` | ✅ | ✅ (shared) | ✅ |
| `guide.html` | ✅ | ✅ | ✅ |
| `privacy.html` | ✅ | ✅ | ✅ |
| `terms.html` | ✅ | ✅ | ✅ |
| `security.html` | ✅ | ✅ | ✅ |
| `dpo.html` | ✅ | ✅ | ✅ |
| `provision.html` | ❌ | ❌ | ❌ |
| `login.html` | ❌ | ❌ | ❌ |
| `register.html` | ❌ | ❌ | ❌ |
| `reset-password.html` | ❌ | ❌ | ❌ |
| `serverless-guides.html` | ❌ | ❌ | ❌ |

Inconsistent across 5 pages. Provision, login, register, reset-password, and serverless-guides have zero dark mode support — they render the light theme even when the user has set dark mode elsewhere.

**Fix**: Add `<script src="/shared/theme.js"></script>` to the `<head>` and add `html.dark` overrides for the inline styles in each page. 5-10 minutes per page.

---

## 7. DESIGN.md Violations Summary

| Rule (DESIGN.md §) | Violations |
|---------------------|------------|
| Don't use emoji as icons or in headings (7) | 6+ emoji usages across 3 pages + worker |
| Don't duplicate CSS across inline `<style>` and shared CSS (7) | provision.html duplicates entire component system |
| Don't reference undefined CSS variables (7) | Font Awesome classes with no library loaded |
| Use `--teal` as single accent (6) | 14 `--cyan` usages still in codebase |
| Don't use left-border accent cards (7) | `border-left:3px solid var(--cyan)` in index.html |
| CSS changes go in shared/styles.css (9) | 400-line inline block in provision.html |
| Animations respect `prefers-reduced-motion` (9) | Not checked — provision.html has custom animations without it |

---

## Priority Fix Checklist

| # | Issue | Effort | Impact | Difficulty |
|---|-------|--------|--------|------------|
| 1 | Ghost Font Awesome deps → blank icons | 5 min | Medium (visible broken UI) | Trivial |
| 2 | Emoji as icons | 15 min | Low-Medium (design hygiene) | Trivial |
| 3 | Add theme.js + dark CSS to 5 missing pages | 25 min | Medium (user experience) | Trivial |
| 4 | `--cyan`/`--teal` + `--gold`/`--amber` dedup | 15 min | Low (technical debt) | Trivial |
| 5 | Migrate provision.html inline CSS to shared | 60 min | Low (maintainability) | Moderate |
| 6 | Replace hardcoded `style=""` with classes | 45 min | Low (maintainability) | Moderate |
| 7 | Add `prefers-reduced-motion` to provision.html | 5 min | Low (accessibility) | Trivial |

---

## Note: "replacing vercel" SVG Comment

Could not find this comment in the current codebase — may have been cleaned up, or lives in an asset file not scanned. If re-added, remove it before committing.

---

*Generated by Anti-Slop Report — 2026-07-21*
