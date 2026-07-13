# Vishwakarma Design System

## 1. Palette

| Token | Light | Dark | Usage |
|-------|-------|------|-------|
| `--bg` | `#fafafa` | `#09090b` | Page background |
| `--surface` | `#ffffff` | `#18181b` | Card, sidebar, modal |
| `--border` | `#e4e4e7` | `#27272a` | Subtle borders |
| `--border2` | `#d4d4d8` | `#3f3f46` | Stronger borders |
| `--ink` | `#18181b` | `#fafafa` | Primary text |
| `--ink2` | `#3f3f46` | `#d4d4d8` | Secondary text |
| `--ink3` | `#71717a` | `#a1a1aa` | Muted text |
| `--ink4` | `#a1a1aa` | `#71717a` | Labels, placeholders |
| `--teal` | `#0d9488` | `#2dd4bf` | Primary accent |
| `--green` | `#16a34a` | `#4ade80` | Success, active |
| `--red` | `#dc2626` | `#f87171` | Error, destructive |
| `--blue` | `#2563eb` | `#60a5fa` | Info |
| `--gold` | `#f59e0b` | `#fbbf24` | Medium severity |
| `--orange` | `#f97316` | `#fb923c` | High severity |

Teal is the single accent color. Green/red/blue/gold/orange are semantic status colors — never decorative.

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
- Pill-shaped, semantic colors matching status
- `badge-active` (green), `badge-provisioning` (teal), `badge-error` (red), `badge-inactive` (gray)

### Modals / Drawers
- Modal: centered overlay + blur backdrop, `--sh3` shadow
- Drawer: right-slide panel (440px), shadow + backdrop
- Both use `.modal-overlay.open` / `.drawer-overlay.open` for visibility

### Alerts
- `.info-box`, `.warning-box`, `.success-box`: colored bg + 3px left border
- Used sparingly — prefer inline contextual messaging

### Pipeline
- Connected dots for multi-step provisioning status
- Done: green. Active: teal glow (pulse animation). Inactive: gray.

### AGI Widget
- Fixed right panel, slides in from off-screen
- Dark glass effect (`rgba(13, 13, 18, 0.8)` bg + `backdrop-filter: blur(40px)`)
- Teal accent on send button, user messages inverted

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
| `--sh3` | `0 8px 24px rgba(24,24,27,.12)` | Modals, drawers |
| `--shadow-premium` | `0 4px 24px rgba(0,0,0,0.08)` | AGI widget |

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
- Don't use emoji as icons or in headings
- Don't duplicate CSS class definitions across inline `<style>` and `shared/styles.css`
- Don't reference undefined CSS variables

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
