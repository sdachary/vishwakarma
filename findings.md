# Unslop Vishwakarma — Findings

## Audit Summary

**Slop Level: Very Light** — Exceptionally strong design system with explicit anti-slop rules in DESIGN.md

### Slop Signs by Category

| Category | Count | Severity | Key Issues |
|----------|-------|----------|------------|
| **Surfaces & Color** | 0 | Clean | Teal single accent, semantic colors only |
| **Type** | 1 | Very Low | Headings at weight 700 (unslop max: 600) |
| **Icons** | 1 | Very Low | Hero proof card missing icon/illustration |
| **Spacing** | 1 | Very Low | 120px section gap not on 4px grid |
| **Copy** | 0 | Clean | No hype, no exclamation marks, plain words |
| **Components** | 0 | Clean | Double-bezel, button-in-button, focus rings all correct |
| **Visuals** | 1 | Very Low | Hero proof card missing "moment" illustration |
| **Motion** | 0 | Clean | Respects prefers-reduced-motion, spring physics |

---

## Slop Signs Detail

### Type (Pass 5)
| Sign | Location | Fix |
|------|----------|-----|
| Headings at weight 700 | `styles.css:170`, `components.css:170` | Change to 600 max |

### Icons (Pass 3)
| Sign | Location | Fix |
|------|----------|-----|
| Hero proof card missing icon/illustration | `landing.html:58-64` | Add inline SVG to `.proof` header and illustration inside |

### Spacing (Pass 1)
| Sign | Location | Fix |
|------|----------|-----|
| 120px section gap not on 4px grid | `components.css:61` | Change 120px → 112px (28×4) |

### Visuals (Pass 8)
| Sign | Location | Fix |
|------|----------|-----|
| Hero proof card missing "moment" illustration | `landing.html:58-64` | Add inline SVG illustration inside `.proof` card |

---

## Design System Strengths (Preserve)

- **Explicit anti-slop rules** in DESIGN.md (§7 Don'ts)
- **Single accent color** (teal) — no decorative cyan/teal
- **Semantic colors only** for status (green/red/gold/orange)
- **4px grid spacing** throughout
- **Font stack**: DM Sans / DM Mono — loaded async via `<link>`
- **Double-bezel architecture** with nested radii math
- **Button-in-button pattern** for trailing icons
- **Focus rings** on all interactive elements (3px teal ring)
- **Reduced motion** respected globally
- **Dark mode** via `html.dark` class toggle
- **4px grid spacing** (8, 12, 16, 20, 24, 32, 40px)
- **Animations respect prefers-reduced-motion**

---

## Direction

**Product.** A service that sets up self-hosted infrastructure in your own cloud account, then hands over the keys and wipes its own credentials.

**Character.** `precise, trustworthy, calm, editorial` — the "architect who hands you the keys"

**World.** `blueprints, technical drawings, clean rooms, handed-over keys` — the warm off-white/teal palette already fits.

**Moments.**
1. **The Hero Proof Card** — the one bright element per screen. The 5-row "deal in brief" card.
2. **The Service Cards** — each with its cloud badge and price.

**Signature.** **The double-bezel card** — the nested shell/core architecture with the subtle gradient highlight. This IS the visual signature.