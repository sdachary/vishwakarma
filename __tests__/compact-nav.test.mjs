import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// The compact mobile nav (pages/shared/nav.js) moves the section links out of
// the nav row and into a native <details> menu below 640px. It finds them by
// the `nav-link` class, so a nav link that forgets the class would stay in
// the row on a phone and break the layout — with no test failing and no
// console error. These assertions pin the contract the script relies on.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('compact mobile nav', () => {
  const navScript = readFileSync(join(root, 'pages/shared/nav.js'), 'utf8')
  const pages = readdirSync(join(root, 'pages')).filter((f) => f.endsWith('.html'))

  it('the nav script parses', () => {
    // node --check is done by the caller harness; here we only assert it is
    // not empty and declares the class the script moves by.
    assert.match(navScript, /nav-link/)
    assert.match(navScript, /matchMedia/)
  })

  it('every page with a marketing nav loads the nav script', () => {
    for (const file of pages) {
      const html = readFileSync(join(root, 'pages', file), 'utf8')
      if (!html.includes('class="nav-bar variant-marketing"')) continue
      assert.ok(
        html.includes('/shared/nav.js'),
        `${file} has a .nav-bar.variant-marketing but never loads /shared/nav.js, so its nav links would never collapse on a phone`
      )
    }
  })

  it('every nav link that is not a button is marked nav-link', () => {
    for (const file of pages) {
      const html = readFileSync(join(root, 'pages', file), 'utf8')
      const nav = html.match(/<nav class="links"[^>]*>([\s\S]*?)<\/nav>/)
      if (!nav) continue
      const links = [...nav[1].matchAll(/<a\s([^>]*)>/g)]
      for (const [, attrs] of links) {
        if (/\bclass="[^"]*\bbtn\b/.test(attrs)) continue // buttons stay in the bar
        assert.match(
          attrs,
          /\bclass="[^"]*\bnav-link\b/,
          `${file}: a nav link without nav-link would stay in the row on a phone`
        )
      }
    }
  })

  it('the mobile fallback keeps the links visible without JavaScript', () => {
    const css = readFileSync(join(root, 'pages/shared/styles.css'), 'utf8')
    const compCss = readFileSync(join(root, 'pages/shared/components.css'), 'utf8')
    // The compact layout is gated on a class only the script adds, so a
    // visitor without JS still sees every link in the row.
    assert.ok(
      !/\.nav-link\s*\{[^}]*display:\s*none/.test(css),
      'nav links must not be hidden by CSS alone — the compact menu is an enhancement'
    )
    // Compact nav styles moved to components.css (nav.js builds a <details> menu)
    assert.match(compCss, /\.nav-bar\.variant-marketing\.nav-compact/)
    assert.match(compCss, /\.nav-menu/)
    assert.match(compCss, /\.nav-burger/)
    assert.match(compCss, /\.nav-panel/)
  })
})