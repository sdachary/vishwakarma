// The accessibility gate's scan.
//
// It used to be the @axe-core/cli, which drives Chrome through chromedriver.
// The runner's Chrome and the driver's idea of it disagreed (the driver
// supported Chrome 154, the runner had 158), so the job died with
// "session not created" before it scanned a single page — a gate that reports
// nothing and blocks nothing.
//
// This scans through the Playwright chromium the repo already installs: the
// browser version is pinned by the lockfile, so there is no driver to drift.
//
//   node scripts/axe-a11y.mjs [--out <file>] [--base <url>] [path ...]
//
// With no paths it scans **every page in pages/** — a new page is gated the
// day it is added, with nothing to remember to update. It writes one JSON
// report and exits 1 if any page has a violation **or cannot be scanned**, so
// the gate blocks. Incomplete results are reported but do not fail the job.
import { readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PAGES = join(ROOT, 'pages')

const args = process.argv.slice(2)
const flags = {}
const paths = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--out' || args[i] === '--base') flags[args[i].slice(2)] = args[(i += 1)]
  else if (!args[i].startsWith('--')) paths.push(args[i])
}
const out = flags.out || 'axe-report.json'
const base = (flags.base || 'http://localhost:3000').replace(/\/$/, '')

function htmlFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...htmlFiles(path))
    else if (entry.name.endsWith('.html')) out.push(path)
  }
  return out
}

const pages = paths.length
  ? paths
  : htmlFiles(PAGES)
      .map((path) => path.slice(PAGES.length + 1))
      .sort()

const browser = await chromium.launch()
const results = []
let unscannable = 0

for (const page of pages) {
  const url = `${base}/${page.replace(/^\//, '')}`
  const tab = await browser.newPage()
  try {
    const response = await tab.goto(url, { waitUntil: 'load', timeout: 30000 })
    // A 404 answers with a page too — scanning the server's error page would
    // report it as clean, so a missing page must fail the gate, not pass it.
    if (!response || response.status() >= 400) {
      throw new Error(`HTTP ${response ? response.status() : 'no response'}`)
    }
    await tab.addScriptTag({ path: require.resolve('axe-core') })
    const result = await tab.evaluate(async () =>
      await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2aa', 'wcag21aa'] },
      }),
    )
    results.push({ url, ...result })
    console.log(`${url}: ${result.violations.length} violation(s), ${result.incomplete.length} incomplete`)
    for (const violation of result.violations) {
      console.log(` - ${violation.id} [${violation.impact}] ${violation.nodes.length} node(s): ${violation.help}`)
      for (const node of violation.nodes) console.log(`     ${node.target.join(' ')}`)
    }
    for (const item of result.incomplete) {
      console.log(` ? ${item.id} [${item.impact}] ${item.nodes.length} node(s) — needs a review`)
    }
  } catch (error) {
    // A page that cannot be scanned must not pass silently.
    unscannable += 1
    results.push({ url, error: error.message })
    console.log(` x ${url}: ${error.message.split('\n')[0]}`)
  } finally {
    await tab.close()
  }
}

await browser.close()
writeFileSync(out, JSON.stringify(results, null, 2))

const violations = results.reduce((sum, result) => sum + (result.violations?.length || 0), 0)
console.log(`\n${pages.length} page(s) scanned, ${violations} violation(s), ${unscannable} unscannable — report: ${out}`)

process.exit(violations || unscannable ? 1 : 0)
