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
//   node scripts/axe-a11y.mjs <url> [--out <file>]
//
// It writes the axe report as JSON and exits 1 on a violation, so the gate
// blocks. Incomplete results are reported but do not fail the job.
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'

const require = createRequire(import.meta.url)

const args = process.argv.slice(2)
const url = args.find((a) => !a.startsWith('--')) || 'http://localhost:3000'
const outIndex = args.indexOf('--out')
const out = outIndex === -1 ? 'axe-report.json' : args[outIndex + 1]

const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto(url, { waitUntil: 'load', timeout: 30000 })
await page.addScriptTag({ path: require.resolve('axe-core') })

const results = await page.evaluate(async () =>
  await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2aa', 'wcag21aa'] },
  }),
)

await browser.close()
writeFileSync(out, JSON.stringify(results, null, 2))

console.log(`${url}: ${results.violations.length} violation(s), ${results.incomplete.length} incomplete`)
for (const violation of results.violations) {
  console.log(` - ${violation.id} [${violation.impact}] ${violation.nodes.length} node(s): ${violation.help}`)
  for (const node of violation.nodes) console.log(`     ${node.target.join(' ')}`)
}
for (const item of results.incomplete) {
  console.log(` ? ${item.id} [${item.impact}] ${item.nodes.length} node(s) — needs a review`)
}

process.exit(results.violations.length ? 1 : 0)
