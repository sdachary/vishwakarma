#!/usr/bin/env node
/**
 * Design Token Contrast Audit Script - Vaya Labs
 * Tests all text/background color combinations against WCAG AA/AAA standards
 * Usage: node scripts/contrast-audit.js [--fail-on-aa]
 */

const fs = require('fs');
const path = require('path');

// ============================================================
// OKLCH <-> sRGB conversion (stdlib only)
// ============================================================

function oklchToSrgb(l, c, h) {
  const hRad = h * Math.PI / 180;
  const a = c * Math.cos(hRad);
  const b_ = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b_;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b_;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b_;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  let r = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  let g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  let b = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;

  const toSrgb = (x) => x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1/2.4) - 0.055;

  return [
    Math.max(0, Math.min(1, toSrgb(r))),
    Math.max(0, Math.min(1, toSrgb(g))),
    Math.max(0, Math.min(1, toSrgb(b)))
  ];
}

function parseOklch(str) {
  const match = str.match(/oklch\(([^)]+)\)/);
  if (!match) return null;
  const parts = match[1].split(/\s+/).filter(Boolean);
  const l = parseFloat(parts[0]);
  const c = parseFloat(parts[1]);
  const h = parseFloat(parts[2]);
  if (isNaN(l) || isNaN(c) || isNaN(h)) return null;
  return { l, c, h };
}

function oklchToHex(l, c, h) {
  const [r, g, b] = oklchToSrgb(l, c, h);
  const toHex = (x) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function relativeLuminance(r, g, b) {
  const toLinear = (x) => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  const rl = toLinear(r), gl = toLinear(g), bl = toLinear(b);
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

function contrastRatio(hex1, hex2) {
  const rgb1 = hex1.slice(1).match(/.{2}/g).map(x => parseInt(x, 16) / 255);
  const rgb2 = hex2.slice(1).match(/.{2}/g).map(x => parseInt(x, 16) / 255);
  const l1 = relativeLuminance(...rgb1);
  const l2 = relativeLuminance(...rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function wcagLevel(ratio, threshold = 4.5) {
  if (ratio >= 7) return 'AAA';
  if (ratio >= threshold) return threshold === 4.5 ? 'AA' : 'AA Large';
  return 'FAIL';
}

// ============================================================
// Token extraction from CSS with light/dark mode awareness
// ============================================================

function extractTokensFromCss(css, projectName) {
  const darkModeSelectors = {
    vayalabs: ['.on-midnight', '.hero', '.page-hero', '.on-navy'],
    bepara: ['.dark'],
    chitragupta: ['[data-theme="dark"]'],
    vishwakarma: ['html.dark'],
  };

  const darkSelectors = darkModeSelectors[projectName] || ['.dark', '[data-theme="dark"]', 'html.dark'];
  const darkSelectorPattern = darkSelectors.map(s => s.replace('.', '\\.').replace('[', '\\[').replace(']', '\\]')).join('|');

  const tokens = { light: {}, dark: {} };

  const darkModeRegex = new RegExp(`(${darkSelectorPattern})\\s*\\{`, 'g');
  const sections = [];
  let lastIndex = 0;
  let match;

  while ((match = darkModeRegex.exec(css)) !== null) {
    if (match.index > lastIndex) {
      sections.push({ mode: 'light', css: css.slice(lastIndex, match.index) });
    }
    let braceCount = 1;
    let i = match.index + match[0].length;
    for (; i < css.length && braceCount > 0; i++) {
      if (css[i] === '{') braceCount++;
      else if (css[i] === '}') braceCount--;
    }
    sections.push({ mode: 'dark', css: css.slice(match.index, i) });
    lastIndex = i;
  }
  if (lastIndex < css.length) {
    sections.push({ mode: 'light', css: css.slice(lastIndex) });
  }

  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (rootMatch) {
    sections.unshift({ mode: 'light', css: rootMatch[0] });
  }

  for (const section of sections) {
    const tokenRegex = /--([\w-]+):\s*(#[0-9a-fA-F]{3,8}|oklch\([^)]+\)|rgb\([^)]+\)|rgba\([^)]+\))/g;
    let tokenMatch;
    while ((tokenMatch = tokenRegex.exec(section.css)) !== null) {
      const name = tokenMatch[1];
      let value = tokenMatch[2].trim();
      if (value.startsWith('oklch')) {
        const parsed = parseOklch(value);
        if (parsed) {
          value = oklchToHex(parsed.l, parsed.c, parsed.h);
        }
      }
      tokens[section.mode][name] = value;
    }
  }

  return tokens;
}

function normalizeHex(hex) {
  if (!hex.startsWith('#')) return hex;
  const hex3 = hex.slice(1);
  if (hex3.length === 3) {
    return '#' + hex3.split('').map(c => c + c).join('');
  }
  return hex;
}

// ============================================================
// Project token files - using relative paths
// ============================================================

const PROJECTS = {
  vayalabs: {
    path: path.join(__dirname, '..', 'assets', 'css', 'tokens.css'),
    tokens: {}
  },
  bepara: {
    path: path.join(__dirname, '..', 'app', 'globals.css'),
    tokens: {}
  },
  chitragupta: {
    path: path.join(__dirname, '..', 'src', 'css', 'design-tokens.css'),
    tokens: {}
  },
  vishwakarma: {
    path: path.join(__dirname, '..', 'pages', 'shared', 'styles.css'),
    tokens: {}
  }
};

// ============================================================
// Semantic color pairs per project with WCAG threshold hints
// ============================================================

const SEMANTIC_PAIRS = {
  vayalabs: {
    light: [
      { text: 'fg', bg: 'bg', threshold: 4.5 },
      { text: 'fg', bg: 'surface', threshold: 4.5 },
      { text: 'fg', bg: 'surface-card', threshold: 4.5 },
      { text: 'fg-muted', bg: 'bg', threshold: 4.5 },
      { text: 'fg-muted', bg: 'surface', threshold: 4.5 },
      { text: 'fg-muted', bg: 'surface-card', threshold: 4.5 },
      { text: 'primary-foreground', bg: 'primary', threshold: 4.5 },
      { text: 'accent-foreground', bg: 'accent', threshold: 4.5 },
      { text: 'electric', bg: 'bg', threshold: 4.5 },
      { text: 'electric', bg: 'surface', threshold: 4.5 },
      { text: 'electric', bg: 'surface-card', threshold: 4.5 },
      { text: 'success', bg: 'bg', threshold: 4.5 },
      { text: 'warning', bg: 'bg', threshold: 4.5 },
      { text: 'error', bg: 'bg', threshold: 4.5 },
    ],
    dark: [
      { text: 'fg', bg: 'bg', threshold: 4.5 },
      { text: 'fg', bg: 'surface', threshold: 4.5 },
      { text: 'fg', bg: 'surface-card', threshold: 4.5 },
      { text: 'fg-muted', bg: 'bg', threshold: 4.5 },
      { text: 'fg-muted', bg: 'surface', threshold: 4.5 },
      { text: 'fg-muted', bg: 'surface-card', threshold: 4.5 },
      { text: 'primary-on-midnight-fg', bg: 'primary-on-midnight', threshold: 4.5 },
      { text: 'electric', bg: 'bg', threshold: 4.5 },
      { text: 'electric', bg: 'surface', threshold: 4.5 },
      { text: 'electric', bg: 'surface-card', threshold: 4.5 },
      { text: 'success', bg: 'bg', threshold: 4.5 },
      { text: 'warning', bg: 'bg', threshold: 4.5 },
      { text: 'error', bg: 'bg', threshold: 4.5 },
      { text: 'accent-foreground', bg: 'accent', threshold: 4.5 },
      { text: 'border', bg: 'bg', threshold: 3 },
      { text: 'line-dark', bg: 'bg', threshold: 3 },
    ]
  },
  bepara: {
    light: [
      { text: 'foreground', bg: 'background', threshold: 4.5 },
      { text: 'foreground', bg: 'card', threshold: 4.5 },
      { text: 'foreground', bg: 'muted', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'background', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'card', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'muted', threshold: 4.5 },
      { text: 'primary-foreground', bg: 'primary', threshold: 4.5 },
      { text: 'secondary-foreground', bg: 'secondary', threshold: 4.5 },
      { text: 'accent-foreground', bg: 'accent', threshold: 4.5 },
      { text: 'destructive', bg: 'background', threshold: 4.5 },
      { text: 'destructive', bg: 'card', threshold: 4.5 },
    ],
    dark: [
      { text: 'foreground', bg: 'background', threshold: 4.5 },
      { text: 'foreground', bg: 'card', threshold: 4.5 },
      { text: 'foreground', bg: 'muted', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'background', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'card', threshold: 4.5 },
      { text: 'muted-foreground', bg: 'muted', threshold: 4.5 },
      { text: 'primary-foreground', bg: 'primary', threshold: 4.5 },
      { text: 'secondary-foreground', bg: 'secondary', threshold: 4.5 },
      { text: 'accent-foreground', bg: 'accent', threshold: 4.5 },
      { text: 'destructive', bg: 'background', threshold: 4.5 },
      { text: 'destructive', bg: 'card', threshold: 4.5 },
    ]
  },
  chitragupta: {
    light: [
      { text: 'foreground', bg: 'background', threshold: 4.5 },
      { text: 'foreground', bg: 'card', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'background', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'card', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'muted', threshold: 4.5 },
      { text: 'accent-ink', bg: 'background', threshold: 4.5 },
      { text: 'accent-on-light', bg: 'background', threshold: 4.5 },
      { text: 'success', bg: 'background', threshold: 4.5 },
      { text: 'warning', bg: 'background', threshold: 4.5 },
      { text: 'error', bg: 'background', threshold: 4.5 },
      { text: 'info', bg: 'background', threshold: 4.5 },
    ],
    dark: [
      { text: 'foreground', bg: 'background', threshold: 4.5 },
      { text: 'foreground', bg: 'card', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'background', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'card', threshold: 4.5 },
      { text: 'mutedForeground', bg: 'muted', threshold: 4.5 },
      { text: 'accent-ink', bg: 'background', threshold: 4.5 },
      { text: 'success', bg: 'background', threshold: 4.5 },
      { text: 'warning', bg: 'background', threshold: 4.5 },
      { text: 'error', bg: 'background', threshold: 4.5 },
      { text: 'info', bg: 'background', threshold: 4.5 },
    ]
  },
  vishwakarma: {
    light: [
      { text: 'ink', bg: 'bg', threshold: 4.5 },
      { text: 'ink', bg: 'surface', threshold: 4.5 },
      { text: 'ink', bg: 'surface-card', threshold: 4.5 },
      { text: 'ink2', bg: 'bg', threshold: 4.5 },
      { text: 'ink2', bg: 'surface', threshold: 4.5 },
      { text: 'ink2', bg: 'surface-card', threshold: 4.5 },
      { text: 'ink3', bg: 'bg', threshold: 4.5 },
      { text: 'ink3', bg: 'surface', threshold: 4.5 },
      { text: 'ink3', bg: 'surface-card', threshold: 4.5 },
      { text: 'ink4', bg: 'bg', threshold: 4.5 },
      { text: 'ink4', bg: 'surface', threshold: 4.5 },
      { text: 'ink4', bg: 'surface-card', threshold: 4.5 },
      { text: 'teal', bg: 'bg', threshold: 4.5 },
      { text: 'teal', bg: 'surface', threshold: 4.5 },
      { text: 'teal', bg: 'surface-card', threshold: 4.5 },
      { text: 'green', bg: 'bg', threshold: 4.5 },
      { text: 'blue', bg: 'bg', threshold: 4.5 },
      { text: 'orange', bg: 'orange-lt', threshold: 4.5 },
      { text: 'gold', bg: 'gold-lt', threshold: 4.5 },
      { text: 'red', bg: 'red-lo', threshold: 4.5 },
      { text: 'blue', bg: 'blue-lt', threshold: 4.5 },
      { text: 'green', bg: 'green-lt', threshold: 4.5 },
      { text: 'border', bg: 'surface', threshold: 3 },
      { text: 'border2', bg: 'surface', threshold: 3 },
    ],
    dark: [
      { text: 'ink', bg: 'bg', threshold: 4.5 },
      { text: 'ink', bg: 'surface', threshold: 4.5 },
      { text: 'ink2', bg: 'bg', threshold: 4.5 },
      { text: 'ink2', bg: 'surface', threshold: 4.5 },
      { text: 'ink3', bg: 'bg', threshold: 4.5 },
      { text: 'ink3', bg: 'surface', threshold: 4.5 },
      { text: 'ink4', bg: 'bg', threshold: 4.5 },
      { text: 'ink4', bg: 'surface', threshold: 4.5 },
      { text: 'teal', bg: 'bg', threshold: 4.5 },
      { text: 'teal', bg: 'surface', threshold: 4.5 },
      { text: 'green', bg: 'bg', threshold: 4.5 },
      { text: 'blue', bg: 'bg', threshold: 4.5 },
      { text: 'orange', bg: 'orange-lt', threshold: 4.5 },
      { text: 'gold', bg: 'gold-lt', threshold: 4.5 },
      { text: 'red', bg: 'red-lo', threshold: 4.5 },
      { text: 'blue', bg: 'blue-lt', threshold: 4.5 },
      { text: 'green', bg: 'green-lt', threshold: 4.5 },
      { text: 'border', bg: 'surface', threshold: 3 },
      { text: 'border2', bg: 'surface', threshold: 3 },
    ]
  }
};

// Build test pairs from semantic definitions
function buildTestPairs(tokens, projectName) {
  const pairs = [];
  const projectPairs = SEMANTIC_PAIRS[projectName] || { light: [], dark: [] };

  for (const mode of ['light', 'dark']) {
    const modeTokens = tokens[mode];
    if (!modeTokens || Object.keys(modeTokens).length === 0) continue;

    const normalized = {};
    for (const [k, v] of Object.entries(modeTokens)) {
      normalized[k] = normalizeHex(v);
    }

    for (const pair of projectPairs[mode] || []) {
      if (modeTokens[pair.text] && modeTokens[pair.bg]) {
        pairs.push({
          textRole: pair.text,
          bgRole: pair.bg,
          textColor: normalized[pair.text],
          bgColor: normalized[pair.bg],
          mode,
          threshold: pair.threshold
        });
      }
    }
  }
  return pairs;
}

// ============================================================
// Main audit
// ============================================================

async function main() {
  const args = process.argv.slice(2);
  const failOnAa = args.includes('--fail-on-aa');
  const projectFilter = args.find(a => a.startsWith('--project='))?.split('=')[1] || 'all';

  let hasFailures = false;
  let totalTests = 0;
  let passed = 0;
  let failed = 0;
  const results = [];

  const projectsToTest = projectFilter === 'all'
    ? Object.keys(PROJECTS)
    : [projectFilter].filter(p => PROJECTS[p]);

  for (const projectName of projectsToTest) {
    const project = PROJECTS[projectName];
    if (!fs.existsSync(project.path)) {
      console.log(`⚠️  ${projectName}: token file not found at ${project.path}`);
      continue;
    }

    const css = fs.readFileSync(project.path, 'utf8');
    const tokens = extractTokensFromCss(css, projectName);
    project.tokens = tokens;

    console.log(`\n🔍 Auditing ${projectName}...`);
    console.log(`   Light mode tokens: ${Object.keys(tokens.light).length}`);
    console.log(`   Dark mode tokens: ${Object.keys(tokens.dark).length}`);

    const pairs = buildTestPairs(tokens, projectName);
    console.log(`   Testing ${pairs.length} semantic combinations...`);

    for (const pair of pairs) {
      totalTests++;
      const ratio = contrastRatio(pair.textColor, pair.bgColor);
      const level = wcagLevel(ratio, pair.threshold);
      const passed_ = level !== 'FAIL';

      if (!passed_) {
        failed++;
        hasFailures = true;
      } else {
        passed++;
      }

      results.push({
        project: projectName,
        mode: pair.mode,
        textRole: pair.textRole,
        bgRole: pair.bgRole,
        textColor: pair.textColor,
        bgColor: pair.bgColor,
        ratio: ratio.toFixed(2),
        level,
        threshold: pair.threshold,
        passed: passed_
      });

      if (!passed_) {
        const threshLabel = pair.threshold === 3 ? 'AA Large (3:1)' : 'AA (4.5:1)';
        console.log(`   ❌ ${projectName} (${pair.mode}): ${pair.textRole} (${pair.textColor}) on ${pair.bgRole} (${pair.bgColor}) = ${ratio.toFixed(2)}:1 [${level}] — needs ${threshLabel}`);
      }
    }
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('CONTRAST AUDIT SUMMARY');
  console.log('='.repeat(60));
  console.log(`Total tests: ${totalTests}`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  const failuresByProject = results.filter(r => !r.passed).reduce((acc, r) => {
    const key = `${r.project} (${r.mode})`;
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  if (failed > 0) {
    console.log('\nFailures by project:');
    for (const [proj, count] of Object.entries(failuresByProject)) {
      console.log(`  ${proj}: ${count} failures`);
    }
  }

  if (process.env.CI) {
    console.log('\n::group::Contrast Audit Results (CSV)');
    console.log('project,mode,textRole,bgRole,textColor,bgColor,ratio,level,threshold,passed');
    for (const r of results) {
      console.log(`${r.project},${r.mode},${r.textRole},${r.bgRole},${r.textColor},${r.bgColor},${r.ratio},${r.level},${r.threshold},${r.passed}`);
    }
    console.log('::endgroup::');
  }

  if (failed > 0 && failOnAa) {
    console.log('\n❌ CI FAIL: Contrast audit failed (AA violations found)');
    process.exit(1);
  } else if (failed > 0) {
    console.log('\n⚠️  Contrast violations found (not failing CI, use --fail-on-aa to fail)');
  } else {
    console.log('\n✅ All contrast tests passed!');
  }
}

main().catch(err => {
  console.error('Audit failed:', err);
  process.exit(1);
});