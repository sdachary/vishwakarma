# UX Pro Max Review — Vishwakarma

**Project:** AI Infrastructure Console (vanilla HTML/CSS/JS + Supabase auth)
**Pages audited:** `index.html`, `provision.html`, `login.html`, `guide.html`, `shared/styles.css`
**Date:** 2026-07-21

---

## 1. Onboarding & First Use — 8/10

**Strengths:**
- Login/register has password visibility toggle (`login.html:142,187`)
- DPDP consent checkbox on registration (`login.html:191-193`, `provision.html:1095-1098`)
- Forgot password flow with Supabase email reset (`login.html:155-167`, `login.html:314-332`)
- Dedicated guide page at `/guide` with step-by-step instructions
- Auto-signup during provision flow prevents registration friction (`provision.html:1622-1660`)
- Consent modal blocks provision if not authenticated with clear context (`provision.html:1108-1125`)

**Issues:**
- Duplicate auth implementations: `login.html` and `provision.html:1058-1106` each have their own login/register forms — user data entry points differ
- No onboarding tour or first-time hints on the dashboard for new admins
- Guide page (`guide.html:67-71`) references "Sign in with GitHub" but actual auth is email/password via Supabase — docs drift
- Registration success on provision page uses `alert()` (`provision.html:1909`) instead of the toast system

---

## 2. Task Efficiency — 8/10

**Strengths:**
- Provision wizard has clear 3-step progression: Services → Your Info → Oracle Config (`provision.html:448-865`)
- Summary sheet with full review before launch (`provision.html:892-961`)
- Dashboard shows infra at a glance: Active Clients, Cloud Security, Neural Link stats (`index.html:130-144`)
- Keyboard shortcuts `1`-`4` for view switching, `N` for new provision, `T` for theme, `?` for guide (`index.html:703-714`)
- Command palette with Ctrl+K for rapid navigation (`index.html:574-584, 648-700`)
- Interactive Cloud Helper (Brahma AI chatbot) contextual to current section (`provision.html:964-984`)
- Filter/search in dashboard table (`index.html:150`)

**Issues:**
- Provision is a separate page (`/provision`) rather than an SPA view — breaks the single-page context model
- No bulk operations on the dashboard (e.g., select multiple clients to destroy/reprovision)
- Command palette scope is limited to view switching + 3 actions — no search across clients or recent activity

---

## 3. Information Architecture — 7/10

**Strengths:**
- SPA with 4 views: Dashboard, SSH Setup, Test Connection, Terraform Review (`index.html:129-423`)
- Sidebar organized into clear sections: Core, Connect, Client, Security (`index.html:54-92`)
- Breadcrumb in top bar shows current context (`index.html:114-115`)
- Detail drawer for each client with consistent layout (Infrastructure → Pipeline → Credentials → Logs) (`index.html:833-907`)

**Issues:**
- Mix of SPA (admin) and separate pages (provision, login, guide, privacy, terms, security, dpo) — context switching overhead
- Provision page is independent but contains its own auth — confusing whether user is "in" or "out" of the app
- No global search across clients or terraform reviews
- Footer links in sidebar (`index.html:102-106`) point to separate pages but lack visual context — user may expect in-app display

---

## 4. Feedback & System Status — 9/10

**Strengths:**
- Toast notification system with error/success variants (`styles.css:228-230`, `provision.html:321-324`)
- Skeleton loaders for table data during API fetch (`index.html:166-191`, `styles.css:276-279`)
- Pipeline progress visualization with done/active states (`styles.css:240-246`)
- Count-up animation for stat cards (`index.html:769-771`)
- Progress bar for terraform usage (`index.html:334-342`)
- Provisioning polling every 5s with live log streaming (`provision.html:1453-1474`)
- Dropzone drag-and-drop state (`.dropzone.dragover`) (`styles.css:303`)
- Empty state for no clients with CTA (`index.html:788`)
- Error boundary in drawer render with fallback UI (`index.html:908-917`)

**Issues:**
- No loading indicator on initial `loadClients()` — skeleton shows but if API is slow there's no timeout/retry indicator
- No progress indication during SSH key download generation

---

## 5. Error Handling — 7/10

**Strengths:**
- Pre-submit validation on all provision fields (`provision.html:1293-1321`) — checks name, email format, OCID prefix, PEM header
- Validation for registration (password length, consent) (`login.html:342-346`)
- Error badge states for client status (`index.html:817-822`)
- Toast for API failures (`index.html:764`)
- Network error catch with retry delay for log polling (`provision.html:1453-1474`)
- Duplicate registration redirects to login with pre-filled email (`login.html:372-377`)

**Issues:**
- `login.html` uses `alert()` for success message on registration (`provision.html:1909`) — breaks user flow, no toast
- Error display on login page uses a generic error div that changes style for success (`login.html:249-255`) — mixing concerns
- Some Supabase errors surface raw messages to user (e.g., `error.message` passed directly to `showError`)
- No offline/detection state — if CF Worker goes down, user sees generic "Failed to load clients"

---

## 6. Consistency & Standards — 7/10

**Strengths:**
- All pages share `shared/styles.css` with consistent CSS custom properties (teal palette, ink scale, typography)
- Dark mode via `html.dark` class with full token override (`styles.css:46-85`)
- Consistent button taxonomy: `btn-primary`, `btn-ghost`, `btn-green`, `btn-outline`, `btn-red` (`styles.css:164-174`)
- Consistent form elements via `.form-input`, `.form-select`, `.form-textarea` (`styles.css:235-237`)

**Issues:**
- Inline style drift in `index.html`:
  - `index.html:96-106` — sidebar footer uses inline `style` attributes instead of classes
  - `index.html:147-153` — table header uses inline styles for layout
  - `index.html:200-237` — SSH view uses inline styles throughout
  - `index.html:493-496` — modal sections use inline styles for section headers
- `provision.html:11-407` — entire page-level stylesheet duplicates/redefines tokens already in `styles.css` (auth modal, forms, buttons)
- `login.html:9-120` — standalone stylesheet for login page, duplicating form/button tokens
- `provision.html` uses `var(--white)` in some places (`provision.html:24`), `var(--surface)` in others — minor inconsistency

---

## 7. Recognition vs Recall — 8/10

**Strengths:**
- Command palette Ctrl+K shows all navigable views/actions with labels and icons (`index.html:649-657`)
- Sidebar has clear icon + label for every nav item
- Keyboard shortcuts footer hints in command palette (`index.html:579-583`)
- Visual status badges: Active (green), Provisioning (teal), Error (red), Inactive (gray) (`index.html:817-822`)
- Mascot image in drawer with contextual message per status (`index.html:840-851`)
- Brahma chatbot with contextual tips per section (`provision.html:1499-1504`)

**Issues:**
- Keyboard shortcuts (`1-4, N, T, ?`) are not discoverable — no help indicator on page showing available shortcuts
- No recent activity list on dashboard — user must open drawer to see logs
- Keyboard shortcut `?` for guide is not advertised anywhere visible

---

## 8. Aesthetic & Minimalist Design — 7/10

**Strengths:**
- Clean teal/ink palette with good contrast and intentional whitespace
- DM Sans + DM Mono typography pairing is consistent and professional
- Card components with subtle shadows and hover elevation (`styles.css:186-190`)
- View transitions with fade + slide (`styles.css:148-158`)
- Modal/drawer backdrop blur effect (`styles.css:219`)
- Bento-style layout for stat cards with teal accent line on hover (`styles.css:189-190`)

**Issues:**
- **Emoji-in-headings is unprofessional** across multiple files:
  - `index.html:234` — `ℹ️ Usage` in green info box
  - `index.html:267` — `ℹ️ Available Nodes` in blue box
  - `index.html:875` — ` Secure Delivery` in drawer
  - `provision.html:972` — `👋 Hi! I am **Brahma**` in chatbot tip
  - `provision.html:977` — `☸️` as chatbot toggle button
  - `provision.html:1283` — `💾 ` + storage size in pills
  - `index.html:118` — `☾` for theme toggle (moon emoji)
- Provision page has denser layout than admin dashboard — less breathing room between sections
- Some modals lack consistent padding (provision modal has sticky header, guide modal does not)

---

## 9. Accessibility & Keyboard — 8/10

**Strengths:**
- Skip-to-content link with focus visibility (`index.html:18`)
- `focus-visible` outlines on all interactive elements (`styles.css:295`)
- `aria-label` on icon buttons: hamburger, mobile close, theme toggle, password toggle, delete buttons
- Keyboard shortcuts: `1-4` (views), `N` (provision), `T` (theme), `?` (guide), `Escape` (close modals) (`index.html:703-714, 724-734`)
- `prefers-reduced-motion` reduction (`styles.css:299`)
- Semantic HTML with `header`, `nav`, `aside` elements
- `autocomplete` attributes on form inputs (`provision.html:797, 801, 805`)

**Issues:**
- Some buttons lack `aria-label` — e.g., Cred buttons (copy, regenerate) in drawer (`index.html:264-265`), `cred-btn` class has no distinguishing label
- Command palette `filterPalette()` does not trap focus inside the palette overlay
- Keyboard shortcut `?` opens guide modal but is not listed anywhere on-screen
- Theme toggle uses emoji (`☾`) — not screen-reader friendly even with `aria-label`
- Panel drawer close button has no `aria-label` (`index.html:563` — uses text "Close")

---

## 10. Mobile UX — 7/10

**Strengths:**
- Responsive breakpoints at 900px and 600px (`styles.css:391-422`)
- Slide-out mobile nav with overlay backdrop (`styles.css:377-389`)
- Hamburger menu appears below 900px (`styles.css:392-396`)
- Form inputs full-width on mobile (`provision.html:372`)
- Stat cards collapse to single column (`styles.css:398`)

**Issues:**
- Provision wizard becomes tight below 580px (`provision.html:370-378`) — service cards collapse to 2-column grid at 580px but section labels get cramped
- Dashboard table has 6 columns — below 600px cells are severely truncated (`font-size: 11px`, `padding: 8px 10px`)
- Mobile nav "Menu"/"Close" text instead of hamburger icon — unconventional UX
- Command palette at 90vw max-width may still be too wide on small phones
- Provision sticky bar hides selected pills on mobile (`provision.html:374`) — user can't see what they've selected

---

## Summary Scores

| Dimension | Score |
|-----------|-------|
| Onboarding & First Use | 8 |
| Task Efficiency | 8 |
| Information Architecture | 7 |
| Feedback & System Status | 9 |
| Error Handling | 7 |
| Consistency & Standards | 7 |
| Recognition vs Recall | 8 |
| Aesthetic & Minimalist Design | 7 |
| Accessibility & Keyboard | 8 |
| Mobile UX | 7 |
| **Overall** | **7.6/10** |

---

## Top 3 UX Improvements (Ranked by Impact)

### 1. Inline Style Consolidation & Emoji Removal
**Impact: High**  
Replace all inline styles with CSS classes across `index.html` (sidebar footer, SSH view, test connection, terraform, modals) and remove emoji-in-headings throughout (`ℹ️`, ``, `☸️`, `💾`, `☾`). This single change addresses scores in Consistency (7→8), Aesthetic (7→8), and maintainability. Reference: `index.html:96-106,200-270,875`, `provision.html:972,977,1283`.

### 2. Unified Auth & Onboarding Flow
**Impact: High**  
Consolidate duplicate auth implementations (`login.html` vs `provision.html:1058-1106`) into one shared flow. Replace `alert()` with toast on registration success (`provision.html:1909`). Add a first-use hint overlay or tooltip for new admins. Fix guide page docs drift (GitHub OAuth → email/password). This addresses IA (7→8), Onboarding (8→9), and Consistency (7→8).

### 3. Mobile Provision Wizard Refinement
**Impact: Medium**  
At 580px the service cards become 2-column but detail text and form fields get cramped. Add a dedicated mobile layout for the provision form: full-width cards, larger touch targets, persistent sticky pill display instead of hiding it. The 6-column dashboard table needs a responsive card layout below 600px. This addresses Mobile UX (7→8) directly.
