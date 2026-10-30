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
})
