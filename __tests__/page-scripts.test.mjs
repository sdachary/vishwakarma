import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// pages/*.html ship as-is: the browser is the only thing that ever "builds"
// them, so a syntax error is invisible to every API test until a customer
// opens the page and sees nothing render. That is not hypothetical — commit
// 8f16fc4 merged two keys of the order form's group notes into one invalid
// line and killed the entire order page for every product, while the whole
// suite stayed green. This runs node --check over every page's inline
// scripts, so a dead page can never pass again.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = join('/tmp/opencode', 'page-script-checks')
mkdirSync(tmp, { recursive: true })

describe('page scripts parse', () => {
  const pages = readdirSync(join(root, 'pages')).filter((f) => f.endsWith('.html'))
  assert.ok(pages.length >= 5, 'the pages exist to check')

  for (const file of pages) {
    it(`${file} has no syntax error in its inline scripts`, () => {
      const html = readFileSync(join(root, 'pages', file), 'utf8')
      const blocks = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)]
      blocks.forEach(([, code], i) => {
        const tmpFile = join(tmp, `${file.replace(/[^a-z0-9]/gi, '_')}-${i}.mjs`)
        writeFileSync(tmpFile, code)
        const r = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' })
        assert.strictEqual(r.status, 0, `${file} script #${i}:\n${r.stderr}`)
      })
    })
  }
})

describe('page interaction markup', () => {
  const pages = readdirSync(join(root, 'pages')).filter((f) => f.endsWith('.html'))

  it('has no javascript: URLs in a href', () => {
    // `href="javascript:switchView('ssh')"` is not navigation, but it reads like
    // a link to the browser, to middle-click, and to anything that inspects the
    // page. The console's nav items now carry `data-view` plus a real fragment;
    // a delegated listener does the switching.
    for (const file of pages) {
      const html = readFileSync(join(root, 'pages', file), 'utf8')
      const hits = [...html.matchAll(/href="javascript:[^"]*"/g)].map((m) => m[0])
      assert.deepStrictEqual(hits, [], `${file} still has ${hits.join(', ')}`)
    }
  })

  it('never makes a client row click-only', () => {
    // The console's table rows open the detail drawer. A `<tr onclick>` is
    // mouse-only — a tr cannot become a button without losing its row
    // semantics, so the row carries tabindex and a delegated Enter/Space
    // handler instead, and this keeps the next one from forgetting.
    for (const file of pages) {
      const html = readFileSync(join(root, 'pages', file), 'utf8')
      for (const [tag] of html.matchAll(/<tr[^>]*>/g)) {
        if (!tag.includes('data-drawer-id')) continue
        assert.ok(
          tag.includes('tabindex='),
          `${file}: ${tag.trim()} opens the drawer but is not keyboard reachable (add tabindex="0")`
        )
        assert.ok(!tag.includes('onclick='), `${file}: ${tag.trim()} uses an inline onclick instead of the delegated handler`)
      }
    }
  })
})

describe('A1 wizard boots and navigates', () => {
  // Three defects made the wizard unusable while every API and syntax test
  // stayed green: an undefined loadSchema() in the init handler, a duplicate
  // class attribute that hid the template step, and showStep() activating the
  // header chip (also data-step) instead of the section. A page that parses is
  // not a page that renders.
  const html = readFileSync(join(root, 'pages', 'provision-a1.html'), 'utf8')

  it('defines loadSchema before the init calls it', () => {
    assert.match(html, /function loadSchema\(\)/, 'loadSchema must be defined (it is called from the init handler)')
    assert.match(html, /loadTemplates\(\);\s*loadSchema\(\);/, 'init calls loadSchema')
  })

  it('shows the template step on load', () => {
    const tag = html.match(/<section[^>]*id="step-template"[^>]*>/)?.[0]
    assert.ok(tag, 'template section exists')
    assert.strictEqual((tag.match(/\bclass=/g) || []).length, 1, 'one class attribute — a duplicate is ignored by the browser')
    assert.match(tag, /class="[^"]*\bactive\b/, 'template step is active so the wizard is usable on first load')
  })

  it('activates sections, not header chips, on navigation', () => {
    assert.ok(
      html.includes("document.querySelectorAll('section[data-step]')"),
      'showStep must scope to sections — [data-step] also matches the wizard header'
    )
  })
})
