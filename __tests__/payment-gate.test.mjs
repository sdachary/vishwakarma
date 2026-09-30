import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

// The payment gate: /api/provision records a request and holds it. Only an
// admin-approved request may start the Terraform run. These assertions lock the
// invariant that indra's whole safety argument rested on — if someone re-adds a
// direct trigger, unpaid orders create real VMs in a customer's OCI account
// again, and this fails before that ships.
const src = readFileSync(new URL('../pages/_worker.js', import.meta.url), 'utf8')

const provisionStart = src.indexOf("if (path === '/api/provision' && method === 'POST')")
const approveStart = src.indexOf("if (method === 'POST' && path === '/api/provision/approve')")
const approveEnd = src.indexOf("/complete'")

const provisionRoute = src.slice(provisionStart, approveStart)
const approveRoute = src.slice(approveStart, approveEnd)

describe('payment gate', () => {
  it('has a provision route that holds and an approve route that builds', () => {
    assert.ok(provisionStart > -1, '/api/provision route present')
    assert.ok(approveStart > provisionStart, '/api/provision/approve route present')
  })

  it('fires Terraform from exactly one place', () => {
    const calls = src.split("triggerGitHubAction('provision-client'").length - 1
    assert.strictEqual(calls, 1, 'only the approve route may start a build')
  })

  it('never builds on request, it holds the order', () => {
    assert.ok(
      !provisionRoute.includes('triggerGitHubAction'),
      '/api/provision must not trigger Terraform — that is the whole gate',
    )
    assert.ok(provisionRoute.includes("status: 'pending_approval'"), 'request is held as pending_approval')
    // A customer is REQUESTING, not presenting proof of payment, so a missing
    // reference must not 400 the live form. The form sends no paymentRef field,
    // and the admin records the matched reference at approval time instead.
    assert.ok(
      !provisionRoute.includes('Missing required field: paymentRef'),
      'do not require a reference at request time — it would reject every submission',
    )
    assert.ok(provisionRoute.includes('paymentRef: body.paymentRef || null'), 'a supplied reference is stored')
  })

  it('requires admin access and a held order to approve', () => {
    assert.ok(approveRoute.includes('canAccess'), 'approve route is admin-guarded')
    assert.ok(
      approveRoute.includes("client.status !== 'pending_approval'"),
      'refuse a double-click or a stale tab re-triggering a build',
    )
    assert.ok(
      approveRoute.includes('body.paymentRef || client.paymentRef'),
      'the admin records the reference they matched',
    )
  })
})

describe('page routing', () => {
  // Option B: / is the customer landing, /provision keeps the legacy portal,
  // /admin keeps the operator console. These are text pins because the routes
  // need an ASSETS binding no unit test can provide — but a silent reroute of
  // / back to the portal, or the console leaking ungated, must fail loudly.
  it('serves the customer landing at /, not the portal', () => {
    assert.ok(src.includes("new URL('/landing', request.url)"), '/ serves landing.html')
    assert.ok(!src.match(/if \(path === '\/'[^}]*\/provision'/s), '/ must not serve the portal any more')
  })

  it('keeps the legacy portal reachable and the console gated', () => {
    assert.ok(src.includes("path === '/provision'"), '/provision still serves the portal')
    const adminStart = src.indexOf("path === '/admin'")
    assert.ok(adminStart > -1, '/admin route present')
    assert.ok(
      src.slice(adminStart, adminStart + 600).includes('canAccess'),
      'the console stays behind the admin gate',
    )
  })
})
