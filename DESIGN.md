# Vishwakarma Design System

## 1. Palette

| Token | Light | Dark | Usage |
|-------|-------|------|-------|
| `--bg` | `#fafafa` | `#09090b` | Page background |
| `--surface` | `#ffffff` | `#18181b` | Card, sidebar, modal |
| `--border` | `#71717a` | `#27272a` | Borders — AA contrast on surface |
| `--border2` | `#52525b` | `#3f3f46` | Stronger borders |
| `--ink` | `#111113` | `#fafafa` | Primary text |
| `--ink2` | `#2d2d32` | `#d4d4d8` | Secondary text |
| `--ink3` | `#52525b` | `#a1a1aa` | Muted text — AA contrast |
| `--ink4` | `#52525b` | `#71717a` | Labels, placeholders — AA contrast |
| `--ink5` | `#71717a` | `#6b7280` | Faint text |
| `--teal` | `#087a6e` | `#2dd4bf` | Primary accent |
| `--green` | `#15803d` | `#4ade80` | Success, active |
| `--red` | `#b91c1c` | `#f87171` | Error, destructive |
| `--blue` | `#2563eb` | `#60a5fa` | Info |
| `--gold` | `#b45309` | `#fbbf24` | Medium severity |
| `--orange` | `#c2410c` | `#fb923c` | High severity |

Teal is the single accent color. Green/red/blue/gold/orange are semantic status colors — never decorative. All text and border tokens meet WCAG AA (4.5:1) on their surface.

## 2. Typography

| Role | Face | Weight | Size |
|------|------|--------|------|
| Body | `DM Sans` | 400 | 14px |
| Headings | `DM Sans` | 700 | 15-28px |
| Mono | `DM Mono` | 400/500 | 11-13px |
| Labels | `DM Sans` | 500/600 | 11-12px |

Fonts loaded via `<link>` (async, `media="print"` swap). No `@import` in CSS.

## 3. Components

### Shell
- Fixed sidebar (220px), topbar (56px), scrollable page content
- Mobile: sidebar hidden, hamburger + slide-out nav at <=900px

### Buttons
- `.btn-primary`: filled with `--ink` bg, white text (light) / near-black text (dark)
- `.btn-ghost`: transparent, `--border` outline, no bg until hover
- `.btn-green` / `.btn-red`: semantic action buttons

### Cards (stats)
- Flat white surface, 1px `--border`, `--radius` (12px) corners
- `--sh1` shadow default, `--sh2` on hover
- Top divider line (2px `--teal`) reveals on hover — no left-border accents

### Tables
- Flat header row with `--surface2` bg, uppercase labels, 1px borders
- Rows have `--border` bottom border, subtle bg on hover
- No alternating row colors, no sticky shadows

### Badges
- Pill-shaped (`--r-pill`), semantic colors matching status
- `badge-success` / `badge-active` (green), `badge-provisioning` (blue), `badge-error` / `badge-rejected` (red), `badge-warning` (gold), `badge-info` (blue), `badge-neutral` / `badge-inactive` / `badge-decommissioned` (gray)

### Dialogs
- Built with `dialog()` from `shared/ui.js` — never `prompt()` / `confirm()` for customer-facing text
- Overlay (50% black) + centered panel, `--sh3` shadow, `slideUp` animation
- Focus trapped inside; closes on Escape, overlay click, or Cancel
- Styles: `.dialog-overlay`, `.dialog`, `.dialog-field`, `.dialog-actions` in `shared/styles.css`
- Respect `prefers-reduced-motion` (animation disabled)

### Alerts / notices
- `notice()` from `shared/ui.js`: `.notice.ok` (green), `.notice.error` (red) inline banners
- Used sparingly — prefer inline contextual messaging

## 4. Layout

```
+---sidebar(220px)---+---topbar(56px)----+
|                    |                    |
|  nav-labels        |  breadcrumb /     |
|  nav-items         |  theme btn /      |
|  nav-items         |  actions          |
|                    +-------------------+
|  user-row          |  page-content     |
|  footer-links      |  (scrollable)     |
+--------------------+-------------------+
```

Max content width: 1200px. Single column below 900px.

## 5. Elevation

| Token | Value | Use |
|-------|-------|-----|
| `--sh1` | `0 1px 2px rgba(24,24,27,.05)` | Cards, tables |
| `--sh2` | `0 4px 12px rgba(24,24,27,.08)` | Hover state |
| `--sh3` | `0 8px 24px rgba(24,24,27,.12)` | Dialogs |

Dark theme shadows use higher opacity (up to `.45` for `--sh3`).
## 6. Do's

- Use `--teal` as the single accent color everywhere
- Use green/red/gold/orange only for semantic status (badges, severity labels)
- Keep stat cards flat with hover elevation — no background fills on hover
- Use `var(--sans)` / `var(--mono)` consistently
- Define ALL token overrides in `:root` + `html.dark` block
- Use async font loading via `<link media="print" onload="...">`

## 7. Don'ts

- Don't use cyan/teal for non-interactive decoration
- Don't hardcode font stacks in CSS — use `var(--sans)` / `var(--mono)`
- Don't use `@import url(...)` for fonts in CSS
- Don't use left-border accent cards (`border-left: 3px solid ...`)
- Don't use `* { transition: all }` — be explicit
- Don't use emoji as icons — inline SVG (Lucide-style paths, `stroke="currentColor"`) only
- Don't use `prompt()` / `confirm()` for anything a customer reads — use `dialog()` from `shared/ui.js` (`confirm()` is acceptable for a pure yes/no terminal action)
- Don't reference undefined CSS variables
- Don't create per-page `:root` token overrides — `shared/styles.css` is the single token source

## 8. Responsive

| Breakpoint | Behavior |
|-----------|----------|
| >900px | Full sidebar + topbar layout |
| <=900px | Sidebar hidden, hamburger menu, stacked stats, full-width modals |
| <=600px | Compact padding, smaller stat values, tighter table cells |

Sidebar: `width: 220px` (desktop), full-width slide-out (mobile).
Stats row: 3 columns → 1 column below 900px.

## 9. Agent Guide

When modifying Vishwakarma:

1. **CSS changes** go in `shared/styles.css` — NOT in page-specific inline `<style>`. Inline styles should only contain truly page-unique rules.
2. **New color** needed for a semantic purpose? Add it to `:root` and `html.dark` in `shared/styles.css` with light/dark values.
3. **New page** that uses shell layout? Link `shared/styles.css` — don't re-declare component classes inline.
4. **Dark mode** is handled by `html.dark` class toggle in `theme.js`. Every color token needs a dark-mode variant.
5. **Font loading** uses `<link>` with `media="print" onload="this.media='all'"` — no `@import`.
6. **Spacing** uses 4px grid (8, 12, 16, 20, 24, 32, 40px).
7. **Animations** respect `prefers-reduced-motion` — defined once in shared CSS.
