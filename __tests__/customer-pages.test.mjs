import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Two things a customer-facing page can get wrong with no test failing and no
// console error: send a customer into the operator console, or link an order
// field at a guide anchor that does not exist (the customer lands at the top of
// the page with no idea which field it was about).
//
// Both have happened here. privacy/terms/security/dpo all had their brand and a
// "Dashboard" button pointing at /admin, the console's front door; and guide.html
// was half customer guide, half operator manual for a console that no longer
// exists. These assertions pin the rule rather than the incident.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pagesDir = join(root, 'pages')

// The console and the order-approval queue are the only operator surfaces.
const ADMIN_PAGES = new Set(['index.html', 'admin-orders.html'])

const pages = readdirSync(pagesDir).filter((f) => f.endsWith('.html'))
const read = (f) => readFileSync(join(pagesDir, f), 'utf8')

describe('customer pages', () => {
  it('never link into the operator console', () => {
    for (const file of pages) {
      if (ADMIN_PAGES.has(file)) continue
      const html = read(file)
      const hits = [...html.matchAll(/href="(\/admin[^"]*)"/g)].map((m) => m[1])
      assert.deepStrictEqual(
        hits,
        [],
        `${file} links to the operator console (${hits.join(', ')}). A customer clicking the logo lands on an admin login; use / and /portal instead.`
      )
    }
  })

  it('guides every order-form field to an anchor that exists', () => {
    // The order form links each field to `/guide#<slug>`, and the slug comes
    // from the service manifest. A slug with no section is a dead link in the
    // middle of checkout.
    const guideIds = new Set(
      [...read('guide.html').matchAll(/\bid="([a-z0-9-]+)"/g)].map((m) => m[1])
    )
    const servicesDir = join(root, 'services')
    const slugs = new Set()
    for (const dir of readdirSync(servicesDir)) {
      const manifestPath = join(servicesDir, dir, 'service.json')
      let manifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        continue
      }
      for (const input of manifest.inputs ?? []) {
        if (input.guide) slugs.add(input.guide)
      }
    }
    assert.ok(slugs.size > 0, 'no order-form field guides found in the service manifests')
    const missing = [...slugs].filter((s) => !guideIds.has(s))
    assert.deepStrictEqual(
      missing,
      [],
      `the order form links to /guide#<slug> for these fields, but guide.html has no such section: ${missing.join(', ')}`
    )
  })

  it('shows each field example and guide link on the order form', () => {
    // The manifest's `example` and `guide` only help if the renderer uses them.
    // The form used to render the hint as plain text and neither value reached
    // the customer, while the tests only checked that the anchor existed.
    const order = read('order.html')
    assert.ok(
      order.includes('placeholder: input.example'),
      'field() must render manifest examples as input placeholders'
    )
    assert.ok(
      order.includes('href: `/guide#${input.guide}`'),
      'field() must link each field to its own guide anchor'
    )

    const servicesDir = join(root, 'services')
    let withExample = 0
    for (const dir of readdirSync(servicesDir)) {
      const manifestPath = join(servicesDir, dir, 'service.json')
      let manifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        continue
      }
      for (const input of manifest.inputs ?? []) {
        if (input.example === undefined) continue
        withExample++
        assert.ok(
          ['text', 'textarea', 'email'].includes(input.type),
          `${dir}/${input.key}: example on a field that cannot show a placeholder`
        )
        assert.ok(input.example.trim() && input.example.length <= 120, `${dir}/${input.key}: example must be one short value`)
      }
    }
    assert.ok(withExample >= 10, 'customer fields carry example values')
  })

  it('keeps the customer guide free of the retired console manual', () => {
    // "Provision New Client" and friends described a client-centric console that
    // the order pipeline replaced. Relocating that text into /admin would have
    // shipped a manual for features that do not exist.
    const html = read('guide.html')
    for (const ghost of ['Provision New Client', 'Destroy Infrastructure', 'Activity Logs']) {
      assert.ok(
        !html.includes(ghost),
        `guide.html still documents "${ghost}", which is not in the console any more`
      )
    }
  })

  it('describes every order status the worker can return', () => {
    // The portal is the customer's answer to "is my order stuck?". A status with
    // no row in its STATUS table renders as the generic "In progress" fallback —
    // technically working, informationally useless, and exactly the gap that
    // turns a paying customer into a support email. The worker's queue filter is
    // the closest thing to a canonical list of the statuses an order can hold.
    const worker = readFileSync(join(pagesDir, '_worker.js'), 'utf8')
    const allowed = worker.match(/new Set\(\[([^\]]*pending_approval[^\]]*)\]\)/)
    assert.ok(allowed, 'could not find the order-status allowlist in _worker.js')
    const statuses = [...allowed[1].matchAll(/'([a-z_]+)'/g)]
      .map((m) => m[1])
      .filter((s) => s !== 'all')
    assert.ok(statuses.length >= 6, `expected the order statuses, saw ${statuses.join(', ')}`)

    const portal = read('portal.html')
    const missing = statuses.filter((s) => !new RegExp(`^\\s*${s}: \\{`, 'm').test(portal))
    assert.deepStrictEqual(
      missing,
      [],
      `portal.html has no status row for: ${missing.join(', ')} — a customer sees the generic fallback instead`
    )
  })

  it('gives every order status a badge that exists in the shared stylesheet', () => {
    // The badge is the one word a customer reads first. A typo'd class renders
    // as unstyled text — no colour, no border — and reads as a broken page.
    const css = readFileSync(join(pagesDir, 'shared', 'styles.css'), 'utf8')
    const portal = read('portal.html')
    const used = [...portal.matchAll(/'(badge-[a-z]+)'/g)].map((m) => m[1])
    assert.ok(used.length >= 2, `expected the portal to use shared badges, saw ${used.length}`)
    const missing = [...new Set(used)].filter((c) => !new RegExp(`\\.${c} \\{`).test(css))
    assert.deepStrictEqual(missing, [], `portal.html uses badge classes styles.css does not define: ${missing.join(', ')}`)
  })

  it('keeps the legal entity in the copy that names who is paid, not in page chrome', () => {
    // Owner decision 2026-11-08: Vishwakarma is the product a customer sees;
    // Vaya Labs is the company they contract with. The order page is the only
    // customer page that takes money, so it is the only one that needs to name
    // the entity — and it names it in the consent copy plus one line above the
    // form, never in a <title> or the header brand. This already drifted twice
    // (order.html said "Vaya Labs" in its title since 2026-10-20).
    const customer = pages.filter((f) => !ADMIN_PAGES.has(f))
    const titled = customer.filter((f) => /Vaya Labs/.test((read(f).match(/<title>([^<]*)<\/title>/) || [])[1] || ''))
    assert.deepStrictEqual(titled, [], `these pages name the entity in <title>; use the product name: ${titled.join(', ')}`)
    const withEntity = customer.filter((f) => /Vaya Labs/.test(read(f)))
    assert.deepStrictEqual(
      withEntity,
      ['order.html'],
      `the entity name belongs only on the order page (consent copy), found on: ${withEntity.join(', ')}`
    )
  })

  it('gives every page with a repeated header a working skip link', () => {
    // The header (brand + links) is the same on every marketing page, so a
    // keyboard user tabbing in has to cross it on every page load. A skip link
    // that points at an id nobody defined is worse than none: it moves focus
    // nowhere and announces a lie, so the target is checked too.
    const withHeader = pages.filter((f) => {
      const html = read(f)
      return html.includes('class="top-bar"') || html.includes('class="nav-bar variant-marketing"')
    })
    assert.ok(withHeader.length >= 8, `expected the marketing header on several pages, saw ${withHeader.length}`)

    for (const file of withHeader) {
      const html = read(file)
      const link = html.match(/<a href="#([\w-]+)" class="skip-link">Skip to content<\/a>/)
      assert.ok(link, `${file} shows the repeated header but has no skip link as its first focusable element`)
      const [, id] = link
      assert.ok(
        new RegExp(`id="${id}"`).test(html),
        `${file} skip link points at #${id}, but no element on the page has that id`
      )
      assert.ok(
        /id="[\w-]+"[^>]*tabindex="-1"|tabindex="-1"[^>]*id="[\w-]+"/.test(html),
        `${file} skip target is not focusable: add tabindex="-1" to #${id}, or focus never moves and the skip only scrolls`
      )
    }
  })
})
