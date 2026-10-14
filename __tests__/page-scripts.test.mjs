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
