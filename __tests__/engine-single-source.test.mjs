// KAN-214 — the engine has one source, not two.
//
// The Pages worker bundles the top-level `engine/`, but `pages/engine/` held a
// second, hand-maintained copy of the provisioner. The live `/api/provision-a1`
// route imported the copy, which had lost the OCI home-region fix: Hyderabad
// (the tenancy's home region) worked by accident and the Mumbai fallback broke,
// while the CLI imported the real one — so the web route and the CLI could not
// provision the same thing.
//
// The copy is gone. These tests stop it coming back, and pin the fix it lost.
import assert from 'node:assert'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PAGES = join(ROOT, 'pages')
const ENGINE = join(ROOT, 'engine')

// the files the duplicate used to hold
const ENGINE_FILES = [
  'provision-a1-core.mjs',
  'secret-manager.mjs',
  join('providers', 'oci-vm.mjs'),
  join('providers', 'pem.mjs'),
]

const SKIP_DIRS = new Set(['.git', 'node_modules', 'playwright-report', 'test-results'])

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}

const REPO_FILES = walk(ROOT)
const PAGE_SOURCES = REPO_FILES.filter(
  (path) => path.startsWith(PAGES) && /\.(js|mjs)$/.test(path),
)

// `from './x'`, `import './x'` and `import('./x')`
const IMPORTS = /(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g

const relativeImports = (file) =>
  [...readFileSync(file, 'utf8').matchAll(IMPORTS)].map((match) => match[1])

describe('the engine has one source', () => {
  it('no copy of the engine under pages/', () => {
    assert.equal(
      existsSync(join(PAGES, 'engine')),
      false,
      'pages/engine/ duplicates the top-level engine/ — the API routes import ../../engine/',
    )
  })

  it('each engine file exists exactly once, in engine/', () => {
    for (const name of ENGINE_FILES) {
      const copies = REPO_FILES.filter((path) => path.endsWith(join('engine', name)))
      assert.deepEqual(
        copies.map((path) => relative(ROOT, path)),
        [join('engine', name)],
        `${name} must exist once, in engine/`,
      )
    }
  })

  it('every relative import under pages/ resolves to a file that exists', () => {
    for (const file of PAGE_SOURCES) {
      for (const specifier of relativeImports(file)) {
        const target = resolve(dirname(file), specifier)
        assert.ok(
          existsSync(target),
          `${relative(ROOT, file)} imports ${specifier} → ${relative(ROOT, target)}, which does not exist`,
        )
      }
    }
  })

  it('the provision route and the CLI provision through the same core', () => {
    const route = relativeImports(join(PAGES, 'api', 'provision-a1.js')).find((s) =>
      s.includes('provision-a1-core'),
    )
    const cli = relativeImports(join(ROOT, 'provision-a1-cli.mjs')).find((s) =>
      s.includes('provision-a1-core'),
    )
    assert.ok(route, 'the route imports the provision core')
    assert.ok(cli, 'the CLI imports the provision core')
    assert.equal(
      resolve(PAGES, 'api', route),
      resolve(ROOT, cli),
      'the web route and the CLI must provision through the same module',
    )
    assert.equal(resolve(PAGES, 'api', route), join(ENGINE, 'provision-a1-core.mjs'))
  })

  it('the provision core asks OCI for the region subscription from the home region', () => {
    const core = readFileSync(join(ENGINE, 'provision-a1-core.mjs'), 'utf8')
    assert.match(
      core,
      /checkRegionSubscription\(creds, region, log, homeRegion/,
      'checkRegionSubscription takes the home region',
    )
    assert.match(
      core,
      /ociRequest\(creds, homeRegion, 'GET',\s*`\/20160918\/regionSubscriptions/,
      'the region subscription is read from the home region, not the target region',
    )
  })
})
