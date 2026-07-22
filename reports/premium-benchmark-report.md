# Premium Benchmark Report: Vishwakarma vs. Industry Dashboards

**Date:** 2026-07-21
**Project:** Vishwakarma — AI Infrastructure Console (vanilla HTML/CSS/JS, CF Pages, Supabase)
**Benchmarks:** Vercel Dashboard, Supabase Dashboard, Railway.app, Render Dashboard

---

## Methodology

Each dimension is scored 1–10. Scores are calibrated against what is achievable with the given tooling — Vishwakarma is vanilla HTML/CSS/JS (no build step, no framework) while benchmarks are React/Next.js apps with dedicated design teams, component libraries, and bundler-level optimizations. A score of 8+ means "indistinguishable from a framework-driven dashboard to the average user."

---

## Dimension 1: Visual Polish & Consistency

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Geist design system, perfect spacing grid, proprietary typeface, every pixel intentional. |
| **Supabase Dashboard** | 8 | Clean, utilitarian, strong brand consistency. Slightly less refined than Vercel. |
| **Railway.app** | 8 | Modern bento aesthetic, rich surface hierarchy, excellent use of color. |
| **Render Dashboard** | 7 | Clean but basic. Functional over polished. Less design-system rigor. |
| **Vishwakarma** | **8** | |

### Vishwakarma Justification

Vishwakarma punches hard. The `DESIGN.md` documents a full design system: 21 color tokens with light/dark pairs, 11 shadow elevations, 4 font roles, 12 component specs, a defined layout shell, and responsive breakpoints. The consistency is enforced through CSS variables — every surface, border, text color, and shadow resolves through `var(--token)`. No hardcoded colors appear in page HTML. The teal accent is used exclusively for interactive/decorative purposes; green/red/gold/orange are strictly semantic (badges, severity labels), exactly as the design system mandates. Cards use flat backgrounds with hover elevation (`--sh1` → `--sh2`) and a subtle top-divider animation — no left-border accents, no `transition: all`. This level of discipline is rare even in framework projects.

**Docked 2 points:** No build step means no CSS purging, no component encapsulation, no autoprefixer. Some inline styles leak into page HTML (e.g., `provision.html` uses `<style>` blocks). The AGI widget has a slightly hardcoded `right: -440px` position that could break on very narrow viewports. A framework would centralize these.

---

## Dimension 2: Dark Mode Quality

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Dual-palette system, smooth toggle, respects `prefers-color-scheme`. |
| **Supabase Dashboard** | 8 | Full dark palette, good contrast, no flicker. |
| **Railway.app** | 8 | Deep dark theme, rich surface differentiation. |
| **Render Dashboard** | 7 | Adequate dark mode, slightly lower contrast ratio. |
| **Vishwakarma** | **8** | |

### Vishwakarma Justification

Every single CSS variable has a dark variant in `html.dark { ... }` — 42 properties redefined, including shadows (upped to `.45` opacity for `--sh3` to maintain depth against dark surfaces), ink colors inverted (black ↔ white), semantic colors shifted to brighter variants (`#16a34a` → `#4ade80`, `#dc2626` → `#f87171`), and surface layers separated (`--surface: #18181b`, `--surface2: #1f1f23`). The toggle is instant (class swap via `theme.js`, no flicker). The dark teal background for cards in light mode is properly muted in dark mode (`--teal-lt: #0d2f2c`). The AGI widget's glass effect uses `backdrop-filter: blur(40px)` which adapts through the surface variable.

**Docked 2 points:** No `prefers-color-scheme` media query for initial load (requires JS or server-side detection). No transition on the class swap — it's instantaneous, where Vercel fades. Some inline SVG icons in the HTML don't inherit theme colors (they use `currentColor` correctly, but a few hardcoded fills exist in `provision.html`).

---

## Dimension 3: Typography Hierarchy

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Geist Mono + Sans, perfect type scale, kerning, and rhythm. |
| **Supabase Dashboard** | 8 | Clean, well-spaced, good contrast between headings/body/mono. |
| **Railway.app** | 8 | Modern, airy, excellent use of font-weight contrast. |
| **Render Dashboard** | 7 | Readable but unremarkable. |
| **Vishwakarma** | **8** | |

### Vishwakarma Justification

DM Sans (body/headings) + DM Mono (code/data) is an inspired pairing. The type scale runs: `28px` (hero h1) → `20-22px` (section h2) → `15px` (table title) → `13-14px` (body) → `10-12px` (labels/mono). Headings use `letter-spacing: -0.03em` for compact density. Uppercase labels use `letter-spacing: 0.04em` with `font-weight: 600`. Mono is consistently applied to IP addresses, OCIDs, fingerprints, table counts, and pipeline node labels. The `::selection` color matches the teal accent. Fonts are loaded asynchronously via `<link media="print" onload="this.media='all'">` — no `@import`, no render blocking.

**Docked 2 points:** No fluid type scaling (all `px` values, no `clamp()`). The hero on `provision.html` uses `font-size: 34px` with no responsive reduction at smaller breakpoints. A framework project would use a type scale utility (e.g., Tailwind's `text-*`). Line-height is slightly tight on some labels (`1.4` on badge text).

---

## Dimension 4: Loading / Empty / Error States

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Shimmer skeleton rows, instant loading states, error boundaries with retry. |
| **Supabase Dashboard** | 8 | Good skeletons, inline error banners, empty state illustrations. |
| **Railway.app** | 8 | Skeleton cards, progress indicators, toast notifications. |
| **Render Dashboard** | 7 | Basic loading spinners, minimal empty states. |
| **Vishwakarma** | **9** | |

### Vishwakarma Justification

**This is Vishwakarma's strongest dimension.** It ships three fully rendered skeleton rows with realistic column widths (60%, 40%, 50% — matching real data proportions), a shimmer animation via `@keyframes shimmer` with `background-size: 200px 100%`, and proper `color: transparent !important; pointer-events: none` guards. Empty states show an SVG illustration, a bold message, and a secondary instruction — distinguishing between "no results for your filter" and "no data at all." Error states include: toast notifications with error styling (`background: var(--red)`), inline error rendering in the drawer (with a catch block that shows "Infrastructure Matrix Offline" gracefully), API error fallbacks with console logging, error boundary in `renderDrawerContent`, and `sentry.js` integration for client-side error tracking. The provision flow has a live progress view with `pollLogs()` polling every 5s and graceful degradation to 8s on network failure. The cloud helper ("Brahma") has a typing indicator, chip suggestions, and graceful error messages.

**Score of 9 is fair** — the skeleton system, empty state differentiation, and error handling coverage exceed what most framework dashboards ship. The only gap vs. Vercel is the lack of React Error Boundaries (can't catch render errors in sibling components) and no offline detection.

---

## Dimension 5: Responsive Behavior

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Fully responsive, adaptive sidebar, mobile-native interactions. |
| **Supabase Dashboard** | 8 | Responsive with sidebar collapse, good mobile table handling. |
| **Railway.app** | 8 | Responsive, clean mobile layout with bottom nav. |
| **Render Dashboard** | 7 | Responsive but tables overflow on mobile. |
| **Vishwakarma** | **7** | |

### Vishwakarma Justification

Two breakpoints (`900px` and `600px`). The 900px breakpoint hides the sidebar, shows a hamburger, slides out a full-width mobile nav with backdrop blur, switches stats from 3-col to 1-col, stretches modals to full-screen with bottom-sheet alignment, and adjusts topbar padding. The 600px breakpoint tightens padding, shrinks stat values (28px → 22px → 18px), reduces button sizes, and compresses table cells. The mobile nav has its own close button plus overlay click-to-close. `prefers-reduced-motion` is respected globally.

**Docked 3 points:** No bottom navigation (mobile users have to open the hamburger every time). The `provision.html` grid collapses to 2 columns at 580px then 1 column at 380px — no fluid grid (`minmax(220px, 1fr)` is used but could be tighter). The AGI widget's `right: -440px` fixed positioning breaks below 480px (overlaps content). Tables don't horizontally scroll on mobile — cells use `word-break: break-all` and `max-width: 200px`, which works but isn't ideal. No touch-friendly interaction improvements (no increased tap targets on mobile). The drawer at 440px is overridden to `100%` on mobile, which is correct.

---

## Dimension 6: Interaction Design

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Command palette, optimistic UI, spring animations, drag-and-drop. |
| **Supabase Dashboard** | 8 | Good transitions, inline editing, responsive modals. |
| **Railway.app** | 8 | Smooth page transitions, inline configuration, live status updates. |
| **Render Dashboard** | 7 | Functional interactions, minimal animation. |
| **Vishwakarma** | **7** | |

### Vishwakarma Justification

Vishwakarma ships features that are remarkable for vanilla JS: a **command palette** (Ctrl+K) with keyboard navigation (↑↓ to navigate, Enter to select, Esc to close), filtering, and shortcut badges — 7 actions across views/provision/guide/theme. **View transitions** use `cubic-bezier(0.16, 1, 0.3, 1)` with `translateY(10px)` + opacity — a known premium easing curve. **Keyboard shortcuts** cover 1-4 (views), N (provision), T (theme), ? (guide), and Esc (close all overlays). **Stat cards** animate a count-up effect (`animateCountUp` with configurable duration). **Pipeline nodes** pulse with `box-shadow` animation on active state. **AGI messages** animate in with `agiPop` (spring-like cubic-bezier). **Modals/drawers** use `cubic-bezier` slide transitions. **Hover states** are explicit and scoped (`transition: all 0.15s` on nav items, buttons, stat-cards — never `transition: all` globally).

**Docked 3 points:** No optimistic UI (waits for API response before showing state changes). No drag-and-drop (the benchmark apps support reordering). No URL-based view routing (uses a manual `switchView()` + `history.replaceState` — no forward/back browser buttons for all views). No micro-interactions (no ripple effects on buttons, no loading spinners inline on action buttons, no toast dismissal animation). The `animateCountUp` function is a simple interval — Vercel uses spring physics.

---

## Dimension 7: Overall UX Flow (Provisioning Wizard)

### Scores

| Benchmark | Score | Notes |
|-----------|-------|-------|
| **Vercel Dashboard** | 9 | Deployment flow is best-in-class: git import → configure → deploy with live logs. |
| **Supabase Dashboard** | 8 | Project creation wizard is clear, well-split, with helpful defaults. |
| **Railway.app** | 8 | Service creation is fluid, templates reduce friction. |
| **Render Dashboard** | 7 | Deployment flow is functional but more form-heavy. |
| **Vishwakarma** | **8** | |

### Vishwakarma Justification

The provisioning wizard on `provision.html` is a **multi-step form with conditional sections**, contextual help, live preview, and post-submit progress — a genuinely sophisticated UX for vanilla HTML.

**Step 1 — Service Selection:** Grid of service cards with expandable info panels (click `i` button), two tracks (serverless vs. needs-server), auto-locking VM card when server services are selected, alternative service suggestions (e.g., "Use Bitwarden instead of Vaultwarden"), storage size selector (50/100/150 GB) conditionally shown for Nextcloud, and a sticky footer that shows selected pills live + ₹0/mo pricing.

**Step 2 — Your Info:** Clean form with proper autocomplete attributes, region dropdown with recommended default, email field with context hint.

**Step 3 — Oracle Config (conditional):** Slide-down section with expandable guide (5-step instructions for new users), validation with field-level error messages that scroll into view, masked API key inputs, format validation (checks `ocid1.tenancy` prefix, `BEGIN` in private key).

**Summary Overlay:** Bottom-sheet with cards for services, personal info, OCI credentials (partially masked), T&C with scrollable content + checkbox requirement, "Confirm and launch" that triggers either: (a) serverless-only → opens guide in new tab, (b) download-only → opens plugin selector, (c) server → kicks off provisioning with live log polling.

**Post-submit:** Success view with log polling (5s interval, graceful degradation), scroll-to-top, email confirmation display.

**Brahma AI Helper:** Contextual chat widget that updates tips based on which section is visible (IntersectionObserver), chip suggestions, message history, typing indicator, API endpoint integration.

**Docked 2 points:** No progress stepper (steps 1/2/3 are static sections — no visual step indicator). No form autosave (page refresh loses selection). No preview mode for serverless services. The download-only flow (Claude Code/opencode) feels tacked on. Validation runs all at once on "Review" click rather than inline as-you-type (though `form-input.error` and `form-input.success` classes exist).

---

## Aggregate Scores

| Dimension | Vishwakarma | Benchmark Avg | Delta |
|-----------|-------------|---------------|-------|
| Visual Polish & Consistency | 8 | 8.0 | 0 |
| Dark Mode Quality | 8 | 8.0 | 0 |
| Typography Hierarchy | 8 | 8.0 | 0 |
| Loading/Empty/Error States | **9** | 8.0 | **+1** |
| Responsive Behavior | 7 | 8.0 | -1 |
| Interaction Design | 7 | 8.0 | -1 |
| Overall UX Flow | 8 | 8.0 | 0 |
| **Overall** | **7.9** | **8.0** | **-0.1** |

---

## What Vishwakarma Does Better Than the Benchmarks

1. **Skeleton loading** — Three fully articulated skeleton rows with realistic column widths, shimmer animation, and proper `pointer-events: none`. Most framework dashboards use generic spinner or single-row skeletons.
2. **Empty state differentiation** — Distinguishes "no results" (filter-specific message) from "no data" (CTA to create first client). Many benchmarks show the same empty state for both.
3. **Error resilience** — Try/catch around every async operation, fallback rendering in the drawer's render function, Sentry.js integration, toast with error styling, and graceful degradation in log polling. This is production-grade error handling regardless of framework.
4. **Single-accent discipline** — Teal everywhere. No color drift. DESIGN.md prohibits using teal for non-interactive decoration and semantic colors for decoration. This level of design system adherence is rare.
5. **Font loading strategy** — Async font loading via `media="print"` swap pattern eliminates render blocking without a build tool. Most benchmarks use `next/font` or similar framework features that handle this transparently.

---

## Gaps vs. Benchmarks

1. **No fluid typography** — All `px` values with no `clamp()` or viewport-relative sizing.
2. **No optimistic UI** — Waits for API round-trip before showing state changes.
3. **No drag-and-drop** — Benchmarks support reordering resources.
4. **URL-based routing** — `switchView()` + `history.replaceState` works but doesn't support all views in browser history.
5. **Mobile nav** — No bottom tab bar; users must open hamburger for every navigation.
6. **Transition on theme toggle** — Instant class swap with no fade animation.
7. **No progress stepper** — Provisioning wizard lacks visual step indicators.

---

## Conclusion

> Vishwakarma punches above its weight class for a vanilla HTML project. The design system and dark mode rival framework-based dashboards.

**Overall score: 7.9 / 10** — Benchmarked against Vercel, Supabase, Railway, and Render, Vishwakarma holds its own with a cohesive design system, comprehensive dark mode, production-grade loading/error states, and a genuinely sophisticated provisioning wizard. The skeleton loading and empty-state differentiation actually exceed what some framework dashboards deliver.

The gaps (responsive refinement, micro-interactions, optimistic UI) are the difference between a vanilla HTML project and a React/Next.js app with a dedicated design team — not design quality gaps but tooling advantage gaps. On design-system discipline alone (token consistency, color semantics, component spec adherence), Vishwakarma outranks Render and matches Supabase.

**Recommendation for Phase 49+:** Add fluid type scaling via `clamp()`, implement a bottom nav for mobile, add URL-based routing for all views, and introduce a progress stepper for the provisioning wizard. These four changes would close the gap to 8.5+.
