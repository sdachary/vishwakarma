# Vishwakarma Design Taste Audit

> **Project:** Vishwakarma — Infra Provisioning Admin Dashboard
> **Stack:** Vanilla HTML/CSS/JS · Cloudflare Pages · Supabase Auth
> **Date:** 2026-07-21
> **Score:** 76 / 100

---

## 1. Design System & Tokens — 8/10

| Strength | Issue |
|----------|-------|
| Full CSS custom property system in `:root` + `html.dark` | `--cyan` and `--teal` hold **identical values** (`#0d9488` light, `#2dd4bf` dark) — `styles.css:9` vs `styles.css:27`, `styles.css:54` vs `styles.css:72` |
| Semantic naming convention (`--ink`, `--ink2`–`--ink5`) | `--amber` duplicates `--gold` identically (`styles.css:33`, `styles.css:78`) |
| Elevation tokens (`--sh1`–`--sh3`, `--shadow-premium`) well-defined | **Unused tokens** bloating the system: `--teal-b`, `--green-b`, `--blue-b`, `--border-hi` — defined but never referenced |
| All status colors have accompanying light/dark variants (`--green-lo`, `--red-lo`, etc.) | `--serif` referenced in `provision.html:279` (`font-family:var(--serif)`) — **no serif font token exists**; falls through to nothing |

**Design intent vs reality:** DESIGN.md declares teal as the *single* accent color. Yet `--cyan` is used in 18 places across pages (inline `color:var(--cyan)` in `index.html`, `guide.html`, `provision.html`). The system is correct but undisciplined — two names for the same color creates confusion and makes future palette changes harder.

**Recommendation:** Merge `--cyan` → `--teal`. Add a `--serif` token if a serif font is intended, or remove the reference. Audit and prune unused tokens.

---

## 2. Visual Consistency — 7/10

| Score | Detail |
|-------|--------|
| ✅ Shell layout pages (`index.html`, `guide.html`) follow shared CSS faithfully | ✅ Provisioning form is a distinct UX paradigm — divergent inline styles are justified |
| ✅ Stat cards, tables, badges, modals consistent across shell pages | ✅ Color choices respect the teal-accent system |
| ❌ `login.html` **re-declares** button, input, label styles inline (`login.html:40–117`) when `shared/styles.css` already defines `.form-group`, `.form-input`, `.btn`, `.btn-primary` | ❌ `provision.html` inline `<style>` block is 397 lines (`provision.html:11–407`) — nearly the size of `shared/styles.css` itself |
| ❌ **Inline style attribute drift**: 70+ elements in `index.html` use inline `style=` for layout (`display:flex`, `gap:`, `margin-bottom:`) that could use utility classes, violating DESIGN.md rule "Don't duplicate CSS across inline `<style>` and shared CSS" | ❌ Portal timeline section (`provision.html:1990–2025`) uses `--border-light` which doesn't exist as a token |

**Recommendation:** Extract repeated inline layout patterns (e.g., flex rows, section spacing) into utility classes in `shared/styles.css`. Consolidate the provisioning page's inline styles by moving shared patterns into the global stylesheet with page-specific overrides.

---

## 3. Typography — 7/10

| Strength | Issue |
|----------|-------|
| DM Sans + DM Mono loaded with proper fallbacks (`styles.css:35–36`) | **Only `index.html`** uses the correct async loading pattern (`media="print" onload="this.media='all'"` at `index.html:7`) |
| Clear hierarchy in DESIGN.md: body 14px, headings 15–28px, mono 11–13px | `provision.html:7` and `login.html:7` load fonts with a **synchronous `<link>`** — blocks rendering and violates DESIGN.md §9 Rule 5 |
| `letter-spacing: -0.03em` on headings consistent | `provision.html` body font-size is **15px** (`provision.html:13`) vs DESIGN.md spec of 14px |
| `font-weight: 700` on headings via `h1, h2, h3` selector (`styles.css:102`) | `login.html:36` uses `font-weight: 500` on logo `<h1>` — inconsistent with heading spec |
| | `provision.html:48` references `var(--serif)` for `.sum-free` — broken variable |

**Recommendation:** Fix async font loading on `provision.html` and `login.html`. Align `login.html` heading weight with the design system. Either add `--serif` token or remove the reference.

---

## 4. Color & Contrast — 8/10

| Contrast Check | Result |
|----------------|--------|
| `--teal` `#0d9488` on `--bg` `#fafafa` | ~3.8:1 — OK for large text (headings) but **fails AA for body text** at 14px |
| `--teal` `#2dd4bf` on dark `--bg` `#09090b` | ~9.2:1 — passes AA/AAA |
| `--ink` `#18181b` on `--bg` `#fafafa` | ~16:1 — excellent |
| `--ink3` `#71717a` on `--bg` `#fafafa` | ~4.3:1 — borderlines AA for 14px body text |

| Strength | Issue |
|----------|-------|
| Semantic status colors (green/red/gold/orange/blue) well-chosen and consistently applied | **Hardcoded hex colors** in `login.html:249–255` for `showInfo()` — `#f0faf0`, `rgba(34,197,94,.2)`, `#166534` should use `var(--green-lo)`, `var(--green)`, etc. |
| Dark mode shadows use higher opacity (`.45` vs `.12`) — prevents flat appearance | Hardcoded `#faf0ef` in `provision.html:323` for `.toast.err` background instead of `var(--red-lo)` |
| `--ink4` (`#a1a1aa` light) used consistently for labels and placeholders | Hardcoded `#888` color in `_worker.js:974,1005,1052,1074` for email footer text |

**Recommendation:** Replace all hardcoded hex colors with CSS variable references. Audit `_worker.js` for inline email template colors that skip the design system.

---

## 5. Responsive & Layout — 8/10

| Strength | Issue |
|----------|-------|
| Shell layout well-architected: fixed 220px sidebar + 56px topbar + scrollable content | `provision.html` defines its **own independent responsive breakpoints** at 580px and 380px — no overlap with shared CSS's 900px/600px, but no coordination either |
| Breakpoints at 900px and 600px with appropriate behavior changes | `login.html` has **no responsive breakpoints** — the centered card works at most sizes but on very small screens (<320px) the 40px padding leaves minimal content area |
| Mobile: hamburger slide-out nav, hidden sidebar, full-width modals | Portal timeline section (`provision.html:1997–2025`) uses inline `stat-card` styles duplicated from the shared CSS component |
| Max content width 1200px respected across all shell pages | |
| `provision.html` uses `max-width: 760px` for its document layout — appropriate for a form | |

**Recommendation:** Make `login.html` responsive at ≤480px with reduced padding. Extract the duplicated stat-card inline styles from the portal timeline section.

---

## 6. Accessibility — 6/10

| Strength | Issue |
|----------|-------|
| Skip-to-content link in `index.html:18` with keyboard-activated visibility | **No skip-to-content link** on `login.html` or `provision.html` |
| `focus-visible` outlines on all interactive elements (`styles.css:295`) | Password visibility toggle uses **emoji-only labels** (`👁` / `🙈`) in `login.html:142,187` — not exposed to screen readers; `aria-label` present but emoji as content is unreliable |
| `prefers-reduced-motion` respected globally (`styles.css:299`) | Error/info messages in `login.html` have **no `aria-live` region** — screen readers won't announce dynamic error text |
| `aria-label` on theme toggle, palette, mobile menu controls | `provision.html` auth modal lacks keyboard focus management — focus not trapped when modal opens |
| Semantic HTML: `<nav>`, `<header>`, `<aside>`, `<main>` used appropriately | Color contrast on `--teal` inline code references (`index.html:235,328`) at small font sizes (~12px) may fail AA |

**Recommendation:** Add skip-to-content links to `login.html` and `provision.html`. Replace emoji password toggles with proper SVG icons + `aria-label`. Add `aria-live="polite"` to error containers. Trap focus in auth modals.

---

## 7. Dark Mode — 8/10

| Strength | Issue |
|----------|-------|
| Every surface/text/border token has a dark variant in `html.dark` block (`styles.css:46–85`) | **`provision.html` dark mode is broken** — its massive inline `<style>` block doesn't use CSS variables for backgrounds on many elements (e.g., `.svc-card` bg: `var(--white)` which maps correctly, but `.notice` backgrounds are hardcoded) |
| Theme persisted to localStorage and restored on load (`index.html:1186,1192`) | `login.html` dark mode works via shared CSS variables BUT `.container` background is `var(--white)` not `var(--surface)` — `--white` maps to `#fafafa` in dark mode instead of `#18181b`, making the card lighter than the page background (intentional? likely not) |
| CodeMirror editor theme syncs with dark/light toggle (`index.html:1187`) | |
| Shadow opacities increase in dark mode (up to `.45`) — prevents flat-on-black look | `guide.html:11` has `html.dark body { background: var(--bg); }` but all other pages rely on the body rule in shared CSS |
| `--teal-lt` and other light variants invert correctly for dark mode | |

**Recommendation:** Audit `provision.html`'s inline styles for hardcoded background colors not using CSS variables. Consider whether `--white` should remain `#fafafa` in dark mode or be changed to match `--surface`. Consolidate dark mode body background into shared CSS rather than per-page rules.

---

## 8. UI Polish & Details — 6/10

| Polish | Issue |
|--------|-------|
| Stat card hover with sliding teal top border (`styles.css:188–190`) — elegant and subtle | **Emoji used as icons in headings** — violates DESIGN.md §7 "Don't use emoji as icons or in headings". Found in: `provision.html:233` (`ℹ️`), `index.html:329` (`🔑`), `provision.html:972` (`☸️`) |
| Pipeline connected dots with status animation (`styles.css:240–246`) | **Font Awesome referenced but not loaded** — `fas fa-copy` (`index.html:879`) and `fas fa-exclamation-triangle` (`index.html:912`) render as blank boxes |
| Command palette with keyboard shortcuts (`Cmd+K`, `1`–`4`, `N`, `T`, `?`) | **Semantic color used for decoration**: `--cyan` (= `--teal`) used for inline `<code>` coloring (`index.html:235,328`) which DESIGN.md §7 says "Don't use teal for non-interactive decoration" |
| Skeleton loading shimmer animation (`styles.css:276–279`) | Brahma cloud helper (`provision.html:964–984`) uses emoji `☸️` for avatar and heading text — should be an SVG or styled text |
| Smooth view transitions with cubic-bezier easing (`styles.css:149–151`) | Toast `showInfo()` in `login.html:249–255` manipulates inline styles programmatically instead of using CSS classes |
| AGI widget with glass effect and slide animation | Close buttons labeled "Close" in `index.html` modals — should use an X icon with `aria-label` |

**Recommendation:** Replace all emoji icons with SVG or CSS-styled elements. Load Font Awesome or replace with inline SVGs. Move `login.html` toast styles into CSS classes. Remove decorative teal on non-interactive elements.

---

## 9. Documentation — 9/10

| Strength | Issue |
|----------|-------|
| DESIGN.md is 146 lines — the best-documented vanilla project in the portfolio | **No documentation of the Brahma cloud helper widget** — the chat pattern, API endpoint, and behavior are undocumented |
| Complete palette table with light/dark values and usage descriptions | **No documentation of the `provision.html` page-specific design system** — service card component, sheet overlay, auth modal, OCI guide section are all new component patterns not documented in DESIGN.md |
| Typography scale, component recipes, elevation tokens all specified | |
| Responsive breakpoints documented with behavior | Missing: accessibility patterns (skip-to-content, focus management) |
| Dos and Don'ts section prevents common violations | |
| Agent guide section for maintainers — excellent for team continuity | |

**Recommendation:** Add sections to DESIGN.md documenting the provisioning form component library (service cards, summary sheet, cloud helper widget). Document the auth modal pattern used across `provision.html` and `login.html`.

---

## 10. Performance & Code Quality — 7/10

| Strength | Issue |
|----------|-------|
| Single shared CSS file (422 lines) — excellent, no unnecessary deps | **Duplicated `getStatusBadge()` function** — defined in `index.html:817` AND `provision.html:2027` with identical logic |
| Async font loading (on one page) | **Stale comments**: `provision.html:426–428` decorative `═══` comment blocks, `provision.html:1762` "Legacy function" for `generateUltimateAI()` |
| No build step — zero toolchain overhead | `index.html:9` loads `shared/theme.js` in `<head>` which is correct, but `provision.html:9` loads `shared/sentry.js` after `</style>` — inconsistent script loading patterns |
| CodeMirror loaded only on-demand (terraform view) | `login.html:11` has **empty `<style>`** tag (`<style></style>`) — relic |
| PNG mascot images for status states (idle, builder, tech) — small footprint | `provision.html` sends **entire OCI private key** in POST body — the frontend JS could mask the preview |
| | `--amber-lt` referenced in `provision.html:2029` but **not defined** in `shared/styles.css` (only `--amber` is) |

**Recommendation:** Extract shared JS functions (`getStatusBadge`, helpers) into a `shared/utils.js` file. Remove stale comments and empty style tags. Add missing `--amber-lt` token. Consolidate script loading patterns.

---

## Executive Summary

| Category | Score | Key Action |
|----------|-------|------------|
| 1. Design System & Tokens | 8 | Merge `--cyan` → `--teal`, prune dead tokens, add `--serif` or remove ref |
| 2. Visual Consistency | 7 | Extract repeated inline styles into shared utilities, consolidate provision page |
| 3. Typography | 7 | Fix async font loading on 2 pages, align heading weights |
| 4. Color & Contrast | 8 | Kill hardcoded hex colors, audit email templates |
| 5. Responsive & Layout | 8 | Login page responsive, deduplicate inline stat-card styles |
| 6. Accessibility | 6 | Skip-to-content on all pages, accessible password toggles, aria-live |
| 7. Dark Mode | 8 | Fix provision page dark mode, audit `--white` vs `--surface` |
| 8. UI Polish & Details | 6 | Remove emoji icons, fix Font Awesome refs, move to CSS classes |
| 9. Documentation | 9 | Document Brahma widget + provision component patterns |
| 10. Performance & Quality | 7 | Deduplicate JS, clean stale comments, add missing token |
| **Composite** | **76/100** | |

### Priority Fixes (quick wins with highest impact)

1. **Replace emoji icons with SVGs** — 6 instances, directly violates DESIGN.md, low effort
2. **Fix async font loading** on `provision.html` and `login.html` — two line changes, measurable perf gain
3. **Merge `--cyan` → `--teal`** — eliminates naming confusion, 18 references to update
4. **Add skip-to-content** to `login.html` and `provision.html` — accessibility basic
5. **Fix broken Font Awesome refs** — replace with inline SVGs or load the library
6. **Deduplicate `getStatusBadge()`** — extract to shared JS file
7. **Fix `--amber-lt` missing token** — causes uncolored badge in dark mode portal view
8. **Replace hardcoded hex colors** in `login.html` error/info handler
