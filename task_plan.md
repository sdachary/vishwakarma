# Unslop Vishwakarma — Implementation Plan

**Goal:** Apply surgical unslop fixes to an already strong design system. Slop level: Very Light.

---

## Phase 0: Setup & Baseline
- [ ] 0.1 Create planning files
- [ ] 0.2 Verify lint and tests pass

## Phase 1: Type (Pass 5) — Heading Weights
- [ ] 1.1 Change heading weights from 700 → 600 in `pages/shared/styles.css`
- [ ] 1.2 Change heading weights from 700 → 600 in `pages/shared/components.css`

## Phase 2: Spacing (Pass 1) — Section Gap
- [ ] 2.1 Change section gap from 120px → 112px (4px grid) in `pages/shared/components.css`

## Phase 3: Visual (Pass 8) — Hero Proof Illustration
- [ ] 3.1 Add inline SVG illustration to `.proof` card in `pages/landing.html`

## Phase 4: Icons (Pass 3) — Proof Header Icon
- [ ] 4.1 Add inline SVG to `.proof` card header in `pages/landing.html`

## Phase 5: Check & Report
- [ ] 5.1 Run lint and verify no regressions
- [ ] 5.2 Write report