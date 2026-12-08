const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Fetched with npx only when the project has no 'allure' package installed.
const ALLURE_VERSION = '3.20.1';
// The classic Allure 2 report (Overview, Categories, Suites, Behaviors, Graphs,
// Timeline), built by Allure 3's allure2 plugin - still no Java.
const REPORT_CONFIG = { name: 'Allure Report', plugins: { allure2: { options: {} } } };

// Parts of the classic report these runs do not use: the Overview's "Features by stories"
// box and the Packages tab (the menu script hides it too, for browsers without :has()).
function hideFeaturesByStoriesWidget(reportFolder) {
  const indexPath = path.join(reportFolder, 'index.html');
  if (!fs.existsSync(indexPath)) return;
  const marker = 'hide-allure-features-by-stories';
  const html = fs.readFileSync(indexPath, 'utf8');
  if (html.includes(marker)) return;
  const style = `<style id="${marker}">[data-id="behaviors"]{display:none!important}` +
    `.side-nav__item:has(> a[href="#packages"]){display:none!important}</style>`;
  const updated = html.replace(/<\/head>/i, `${style}</head>`);
  if (updated !== html) fs.writeFileSync(indexPath, updated, 'utf8');
}

function groupResultsByModule(resultsDir) {
  for (const name of fs.readdirSync(resultsDir)) {
    if (!name.endsWith('-result.json')) continue;
    const resultPath = path.join(resultsDir, name);
    let result;
    try {
      result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    } catch (_) {
      continue;
    }

    const titlePathLabel = (result.labels || []).find((label) => label.name === 'titlePath')?.value || '';
    const titleParts = (Array.isArray(result.titlePath) ? result.titlePath : String(titlePathLabel).split(' > '))
      .flatMap((part) => String(part).split(/[\\/]+/))
      .map((part) => part.trim())
      .filter(Boolean);
    const suiteIndex = titleParts.findIndex((part) => /^(sanity|regression)$/i.test(part));
    if (suiteIndex < 0) continue;

    const nextPart = titleParts[suiteIndex + 1] || '';
    const moduleName = nextPart && !/\.(spec|test)\.(js|jsx|ts|tsx|mjs|cjs)$/i.test(nextPart)
      ? nextPart
      : 'Root';
    const labels = (result.labels || []).filter((label) => label.name !== 'parentSuite');
    labels.push({ name: 'parentSuite', value: moduleName });
    // Behaviors tab: module -> spec file -> test (a label already on the test wins).
    if (!labels.some((label) => label.name === 'epic')) labels.push({ name: 'epic', value: moduleName });
    if (!labels.some((label) => label.name === 'feature')) {
      labels.push({ name: 'feature', value: titleParts.slice(suiteIndex).join('/') });
    }
    result.labels = labels;
    fs.writeFileSync(resultPath, JSON.stringify(result));
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Where the healer writes its log: <project>/test-results/inline_heals.json.
function defaultHealLogPath() {
  return path.resolve(process.cwd(), 'test-results', 'inline_heals.json');
}

// The healer's own log for this run, one entry per heal attempt.
function readHealEntries(healLogPath) {
  if (!healLogPath) return [];
  try {
    const entries = JSON.parse(fs.readFileSync(healLogPath, 'utf8').replace(/^﻿/, ''));
    return (Array.isArray(entries) ? entries : []).filter(Boolean);
  } catch (_) {
    return [];
  }
}

// The healer logs every heal it makes. The same locator, on the same line of the same
// test, healed to the same replacement is ONE locator however many times that was logged:
// a retried test heals it again, and so does a step that runs twice (a loop, a helper).
// Keeps the first entry of each (and the entries themselves, which failedStepOf matches
// by identity).
function distinctHeals(entries) {
  const seen = new Set();
  return entries.filter(entry => {
    const key = [
      entry.test_title, entry.project_name, entry.spec_file, entry.spec_line, entry.action,
      entry.original_locator, entry.healed_locator, entry.status === 'heal_failed' ? (entry.reason_code || entry.reason) : '',
    ].map(part => String(part == null ? '' : part)).join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A heal that worked: a new locator was written, or (no locator could be written) the
// element the healer found was used directly.
function isHealedEntry(entry) {
  if (entry.status === 'healed_element_handle_only') return true;
  const healed = String(entry.healed_locator || '').trim();
  return entry.status === 'healed' && Boolean(healed) && healed !== String(entry.original_locator || '').trim();
}

// Locators the healer replaced in this run.
function readHealedLocators(healLogPath) {
  return distinctHeals(readHealEntries(healLogPath).filter(isHealedEntry));
}

// Heals that were tried and did not work, with the reason the healer gave.
function readFailedHeals(healLogPath) {
  return distinctHeals(readHealEntries(healLogPath).filter(entry => entry.status === 'heal_failed'));
}

// Titles compared the way Allure keeps them: allure-playwright collapses runs of spaces in
// a test's name ("sections  @sanity" is stored as "sections @sanity"), and some versions
// drop the @tags from it. The healer logs Playwright's title exactly as written.
function normalTitle(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function withoutTags(text) {
  return normalTitle(String(text == null ? '' : text).replace(/(^|\s)@[\w:.-]+/g, ' '));
}

function projectOf(result) {
  return String(((result.parameters || []).find(item => item.name === 'Project') || {}).value || '');
}

// Does this heal-log entry belong to this Allure result? The same spec file and, when the
// healer recorded them, the same test title and browser project.
function healBelongsTo(entry, result) {
  const title = normalTitle(entry.test_title);
  if (title) {
    const name = normalTitle(result.name);
    const fullName = normalTitle(result.fullName);
    const sameTitle = name === title ||
      (!/(^|\s)@\w/.test(name) && name === withoutTags(title)) ||
      fullName === title || fullName.endsWith(` ${title}`) || fullName.endsWith(`#${title}`);
    if (!sameTitle) return false;
  }
  const project = String(entry.project_name || '').trim();
  const resultProject = projectOf(result);
  if (project && resultProject && project !== resultProject) return false;
  const specName = entry.spec_file ? String(entry.spec_file).replace(/\\/g, '/').split('/').pop() : '';
  if (!specName) return true;
  const where = `${result.fullName || ''} ${(result.titlePath || []).join(' ')}`.replace(/\\/g, '/');
  return where.includes(specName);
}

// The healer's own step around each heal, as it names it (inline_healer.js).
function healStepName(entry) {
  return `Self-healing: ${String(entry.action || '')} ${String(entry.original_locator || '')}`;
}

// The useful line of a failed step's error: the specific reason ("strict mode violation:
// ... resolved to 2 elements", "element(s) not found", "Timeout 60000ms exceeded") rather
// than the generic "expect(locator).toBeEnabled() failed" that comes first.
function stepErrorLine(step) {
  const lines = String((step.statusDetails && step.statusDetails.message) || '')
    .replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(line => line.trim()).filter(Boolean);
  const errors = lines.filter(line => /^\w*Error:/.test(line)).map(line => line.replace(/^\w*Error:\s*/, ''));
  const specific = errors.find(line => !/^expect\(.*\)\.\w+\(.*\) failed$/.test(line));
  const text = specific || errors[0] || lines[0] || '';
  return text.replace(/:$/, '').slice(0, 240);
}

// For each "Self-healing: ..." step of a test, in order: the step that failed just before
// it (Allure keeps the steps in the order they ran), or null when there is none.
function failedStepsBeforeHeals(result) {
  const found = new Map();
  const walk = steps => {
    (steps || []).forEach((step, index) => {
      const name = String(step.name || '');
      if (name.startsWith('Self-healing: ')) {
        let failed = null;
        for (let i = index - 1; i >= 0 && i >= index - 3; i -= 1) {
          if (['failed', 'broken'].includes(String(steps[i].status))) { failed = steps[i]; break; }
        }
        if (!found.has(name)) found.set(name, []);
        found.get(name).push(failed ? { name: String(failed.name || ''), error: stepErrorLine(failed) } : null);
        return;
      }
      walk(step.steps);
    });
  };
  walk(result.steps);
  return found;
}

function hasTag(result, value) {
  return (result.labels || []).some(label => label.name === 'tag' && label.value === value);
}

// What the healer could not fix, and why - so a failed heal is not a silent one.
function renderFailedHeals(entries) {
  const code = 'font-family:Consolas,Menlo,monospace;font-size:12px;white-space:pre-wrap;word-break:break-all';
  const blocks = entries.map((entry, index) => {
    const original = String(entry.original_locator || '');
    const step = String(entry.step || '');
    return `<div style="margin:8px 0;padding:8px 10px;border:1px solid #d9d9d9;border-left:4px solid #f85149;border-radius:4px">` +
      `<div style="margin-bottom:4px"><b>${index + 1}. ${escapeHtml(entry.action || 'locator')}</b></div>` +
      (step && step !== original ? `<div style="margin:2px 0"><b>Step:</b> ${escapeHtml(step)}</div>` : '') +
      `<div style="margin:2px 0"><b>Locator:</b> <code style="${code}">${escapeHtml(original)}</code></div>` +
      `<div style="margin:2px 0"><b>Why it was not healed:</b> <span style="white-space:pre-wrap">${escapeHtml(entry.reason || 'Locator failed')}</span></div></div>`;
  });
  return `<h4>Heal attempted, not healed (${entries.length})</h4>${blocks.join('')}`;
}

// One block per healed locator, a label on every line. Allure gives description
// tables no borders or spacing (the cells ran together), so this uses plain blocks
// with inline styles; with the styles stripped it is still one labelled line each.
function renderHealedLocators(entries) {
  const code = 'font-family:Consolas,Menlo,monospace;font-size:12px;white-space:pre-wrap;word-break:break-all';
  const line = (label, value) => `<div style="margin:2px 0"><b>${label}:</b> ` +
    `<code style="${code}">${escapeHtml(value)}</code></div>`;
  const blocks = entries.map((entry, index) => {
    const original = String(entry.original_locator || '');
    const step = String(entry.step || '');
    return `<div style="margin:8px 0;padding:8px 10px;border:1px solid #d9d9d9;border-left:4px solid #3fb950;border-radius:4px">` +
      `<div style="margin-bottom:4px"><b>${index + 1}. ${escapeHtml(entry.action || 'locator')}</b></div>` +
      // The step label is often the locator itself: show it only when it adds something.
      (step && step !== original ? `<div style="margin:2px 0"><b>Step:</b> ${escapeHtml(step)}</div>` : '') +
      line('Original', original) + line('Healed', healedLocatorText(entry)) + `</div>`;
  });
  return `<h4>Healed locators (${entries.length})</h4>${blocks.join('')}`;
}

function healedLocatorText(entry) {
  const healed = String(entry.healed_locator || '').trim();
  return healed || '(the element the healer found was used directly; no locator was written)';
}

// A healed test says so on its own page: a "healed" tag (filter Suites by it) and a
// table of every locator the healer replaced - step, action, original, healed.
function addHealedLocators(resultsDir, healLogPath) {
  const healed = readHealedLocators(healLogPath);
  const failed = readFailedHeals(healLogPath);
  if (!healed.length && !failed.length) return 0;
  let tagged = 0;
  for (const name of fs.readdirSync(resultsDir)) {
    if (!name.endsWith('-result.json')) continue;
    const resultPath = path.join(resultsDir, name);
    let result;
    try {
      result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    } catch (_) {
      continue;
    }
    const mine = healed.filter(entry => healBelongsTo(entry, result));
    const notHealed = failed.filter(entry => healBelongsTo(entry, result));
    if (!mine.length && !notHealed.length) continue;
    // Marked, so running this again on the same results (the Jenkinsfile does, before
    // the Allure plugin) replaces the blocks instead of adding them a second time.
    const withoutOld = String(result.descriptionHtml || '').replace(/<!--qbx-heal-->[\s\S]*?<!--\/qbx-heal-->/g, '');
    result.descriptionHtml = `${withoutOld}<!--qbx-heal-->${mine.length ? renderHealedLocators(mine) : ''}` +
      `${notHealed.length ? renderFailedHeals(notHealed) : ''}<!--/qbx-heal-->`;
    result.labels = (result.labels || []).filter(label => !(label.name === 'tag' && ['healed', 'heal-failed'].includes(label.value)));
    if (mine.length) result.labels.push({ name: 'tag', value: 'healed' });
    if (notHealed.length) result.labels.push({ name: 'tag', value: 'heal-failed' });
    fs.writeFileSync(resultPath, JSON.stringify(result));
    tagged += 1;
  }
  return tagged;
}

// ---------------------------------------------------------------------------
// Run summary: how many spec files and test cases ran, per module and per spec
// file, with every failure listed. Counted from this run's Allure results.
// Shown in the report as a "Run summary" button + panel, and saved as
// run-summary.json next to index.html for other tools.
// ---------------------------------------------------------------------------
const SPEC_FILE = /^(.*?\.(?:spec|test)\.[cm]?[jt]sx?)(?::\d+)*$/i;
const COUNTED_STATUSES = ['passed', 'failed', 'broken', 'skipped'];

function emptyCounts() {
  return { testCases: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0, healed: 0 };
}

function countStatus(counts, status) {
  counts.testCases += 1;
  counts[COUNTED_STATUSES.includes(status) ? status : 'unknown'] += 1;
}

function specFileOf(result) {
  const full = String(result.fullName || '').replace(/\\/g, '/');
  const match = SPEC_FILE.exec(full);
  if (match) return match[1];
  const suite = (result.labels || []).find(label => label.name === 'suite');
  return suite ? String(suite.value).replace(/\\/g, '/') : 'unknown spec file';
}

// Same rule as groupResultsByModule: the folder right after sanity/ or regression/.
function moduleOf(specFile) {
  const parts = String(specFile).split('/').filter(Boolean);
  const suiteIndex = parts.findIndex(part => /^(sanity|regression)$/i.test(part));
  const next = suiteIndex >= 0 ? parts[suiteIndex + 1] || '' : '';
  return {
    suite: suiteIndex >= 0 ? parts[suiteIndex].toLowerCase() : '',
    module: next && !/\.(spec|test)\.[cm]?[jt]sx?$/i.test(next) ? next : 'Root',
  };
}

function testCaseKeyOf(name) {
  const text = String(name || '');
  const match = /^\s*Test case id\s*:\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*-/i.exec(text) ||
    /\[(?:testcase_id|test_case_key):\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*\]/i.exec(text);
  return match ? match[1] : null;
}

function summarizeResults(resultsDir, healLogPath) {
  // One entry per test case: a retry writes another result with the same
  // historyId, and the last attempt is the one that counts.
  const latest = new Map();
  for (const name of fs.readdirSync(resultsDir)) {
    if (!name.endsWith('-result.json')) continue;
    let result;
    try { result = JSON.parse(fs.readFileSync(path.join(resultsDir, name), 'utf8')); } catch (_) { continue; }
    const project = projectOf(result);
    const key = result.historyId || `${result.fullName}|${result.name}|${project}`;
    const known = latest.get(key);
    if (!known || (result.stop || 0) >= (known.stop || 0)) latest.set(key, result);
  }

  // Read once: failedStepOf matches entries by identity.
  const healEntries = readHealEntries(healLogPath);
  const healedEntries = distinctHeals(healEntries.filter(isHealedEntry));
  const failedHealEntries = distinctHeals(healEntries.filter(entry => entry.status === 'heal_failed'));
  const totals = emptyCounts();
  const modules = new Map();
  const specs = new Map();
  const failures = [];
  const healedTests = [];
  const healFailures = [];
  for (const result of latest.values()) {
    const status = String(result.status || 'unknown').toLowerCase();
    const spec = specFileOf(result);
    const { suite, module } = moduleOf(spec);
    const project = projectOf(result);
    countStatus(totals, status);
    if (!modules.has(module)) modules.set(module, { module, suite, specFiles: new Set(), ...emptyCounts() });
    const moduleRow = modules.get(module);
    moduleRow.specFiles.add(spec);
    countStatus(moduleRow, status);
    if (!specs.has(spec)) specs.set(spec, { spec, module, suite, ...emptyCounts() });
    const specRow = specs.get(spec);
    countStatus(specRow, status);
    // Self-healing: from the healer's log, or - without the log (results customized
    // earlier, e.g. on Jenkins) - from the "healed" tag already on the result.
    const test = { module, spec, test: result.name || '', testCaseKey: testCaseKeyOf(result.name), status, project };
    const healedHere = healedEntries.filter(entry => healBelongsTo(entry, result));
    // The step that failed and set off each heal. The n-th log entry for an action and
    // locator goes with the n-th "Self-healing: <action> <locator>" step of this test.
    const stepsBeforeHeals = failedStepsBeforeHeals(result);
    const failedStepOf = entry => {
      const name = healStepName(entry);
      const sameName = healEntries.filter(item => healStepName(item) === name && healBelongsTo(item, result));
      const found = (stepsBeforeHeals.get(name) || [])[sameName.indexOf(entry)] || null;
      const line = Number.parseInt(entry.spec_line, 10) || null;
      return found || line ? { name: found ? found.name : '', error: found ? found.error : '', line } : null;
    };
    if (healedHere.length || hasTag(result, 'healed')) {
      totals.healed += 1;
      moduleRow.healed += 1;
      specRow.healed += 1;
      healedTests.push({
        ...test,
        locators: healedHere.map(entry => ({
          step: String(entry.step || ''), action: String(entry.action || ''),
          failedStep: failedStepOf(entry),
          original: String(entry.original_locator || ''), healed: String(entry.healed_locator || ''),
          elementOnly: !String(entry.healed_locator || '').trim(),
        })),
      });
    }
    for (const entry of failedHealEntries.filter(item => healBelongsTo(item, result))) {
      healFailures.push({
        ...test,
        step: String(entry.step || ''), action: String(entry.action || ''), locator: String(entry.original_locator || ''),
        failedStep: failedStepOf(entry),
        reason: String(entry.reason || 'Locator failed').replace(/\u001b\[[0-9;]*m/g, '').trim().slice(0, 600),
        healedForNextRun: String(entry.healed_locator || ''),
      });
    }
    if (status === 'failed' || status === 'broken') {
      const message = String((result.statusDetails && result.statusDetails.message) || '')
        .replace(/\u001b\[[0-9;]*m/g, '').trim();
      failures.push({
        module, spec, test: result.name || '', testCaseKey: testCaseKeyOf(result.name), status, project,
        message: message.split('\n').filter(Boolean).slice(0, 3).join(' | ').slice(0, 400),
      });
    }
  }
  const byName = (a, b) => String(a).localeCompare(String(b));
  return {
    generatedAt: new Date().toISOString(),
    totals: { specFiles: specs.size, modules: modules.size, ...totals },
    modules: [...modules.values()].sort((a, b) => byName(a.module, b.module))
      .map(({ specFiles, ...row }) => ({ ...row, specFiles: specFiles.size })),
    specs: [...specs.values()].sort((a, b) => byName(a.spec, b.spec)),
    failures: failures.sort((a, b) => byName(a.module, b.module) || byName(a.spec, b.spec) || byName(a.test, b.test)),
    healing: {
      totals: {
        healedTestCases: healedTests.length,
        healedLocators: healedTests.reduce((sum, row) => sum + row.locators.length, 0),
        passedAfterHealing: healedTests.filter(row => row.status === 'passed').length,
        notPassedAfterHealing: healedTests.filter(row => row.status !== 'passed').length,
        failedHeals: healFailures.length,
        testCasesWithFailedHeals: new Set(healFailures.map(row => `${row.spec}|${row.test}|${row.project}`)).size,
      },
      healed: healedTests.sort((a, b) => byName(a.module, b.module) || byName(a.spec, b.spec) || byName(a.test, b.test)),
      failed: healFailures.sort((a, b) => byName(a.module, b.module) || byName(a.spec, b.spec) || byName(a.test, b.test)),
    },
  };
}

// ---------------------------------------------------------------------------
// Charts for the Run summary page, drawn as inline SVG (the report works offline).
// Status colors are the validated status palette: critical / warning / good, plus
// a neutral gray for skipped. Segments go failed -> broken -> passed -> skipped so
// red and green never touch (they are too close for deuteranopia side by side).
// Every value is also in the tables below the charts; hover/focus shows a tooltip.
// ---------------------------------------------------------------------------
const CHART_STATUSES = [
  { key: 'failed', label: 'Failed' },
  { key: 'broken', label: 'Broken' },
  { key: 'passed', label: 'Passed' },
  { key: 'skipped', label: 'Skipped' },
];
const CHART_WIDTH = 800;

function textWidth(text, size = 12) {
  return String(text).length * size * 0.56;
}

function shortLabel(text, max) {
  const value = String(text);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function niceTicks(max) {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= rough && Number.isInteger(s)) || Math.ceil(rough);
  const ticks = [];
  for (let value = 0; value < max + step; value += step) ticks.push(value);
  return ticks;
}

function chartLegend(keys) {
  return `<div class="qs-legend">${CHART_STATUSES.filter(s => keys.includes(s.key))
    .map(s => `<span class="qs-key-item"><span class="qs-swatch qs-f-${s.key}"></span>${s.label}</span>`).join('')}</div>`;
}

// A bar whose right end is the data end: 4px rounded there, square at the baseline.
function dataEndBar(x, y, width, height, roundEnd) {
  const w = Math.max(width, 1);
  const r = roundEnd ? Math.min(4, w / 2, height / 2) : 0;
  if (!r) return `M${x},${y}h${w}v${height}h${-w}z`;
  return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${height - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${-(w - r)}z`;
}

// 1. The run as one whole: a tall segmented bar, each status its share.
function statusShareChart(totals) {
  const total = CHART_STATUSES.reduce((sum, s) => sum + (totals[s.key] || 0), 0);
  if (!total) return '';
  const parts = CHART_STATUSES.filter(s => totals[s.key] > 0);
  const gap = 2;
  const available = CHART_WIDTH - gap * (parts.length - 1);
  let x = 0;
  const blocks = parts.map(s => {
    const value = totals[s.key];
    const width = Math.max(available * value / total, 2);
    const share = Math.round(value / total * 100);
    const label = `${share}%`;
    const fits = textWidth(label, 13) + 16 <= width;
    const tip = `${s.label}: ${value} of ${total} test cases (${share}%)`;
    const block = `<g class="qs-mark" tabindex="0" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">` +
      `<rect class="qs-f-${s.key}" x="${x.toFixed(1)}" y="0" width="${width.toFixed(1)}" height="28" rx="4"/>` +
      (fits ? `<text class="qs-in qs-in-${s.key}" x="${(x + 8).toFixed(1)}" y="18.5">${label}</text>` : '') + '</g>';
    x += width + gap;
    return block;
  }).join('');
  const name = parts.map(s => `${s.label} ${totals[s.key]}`).join(', ');
  return `<div class="qs-chart"><div class="qs-chart-title">Test cases by status</div>
${chartLegend(parts.map(s => s.key))}
<svg class="qs-svg" viewBox="0 0 ${CHART_WIDTH} 28" role="img" aria-label="Test cases by status: ${escapeHtml(name)}">${blocks}</svg></div>`;
}

// 2. Each module as a stacked bar of its statuses, total at the bar's end.
function moduleStatusChart(modules) {
  if (!modules.length) return '';
  const rows = [...modules].sort((a, b) => (b.failed + b.broken) - (a.failed + a.broken) || b.testCases - a.testCases || String(a.module).localeCompare(String(b.module)));
  const labelWidth = Math.min(200, Math.max(70, Math.max(...rows.map(r => textWidth(shortLabel(r.module, 26)))) + 14));
  const x0 = labelWidth, plotWidth = CHART_WIDTH - labelWidth - 44;
  const ticks = niceTicks(Math.max(...rows.map(r => r.testCases)));
  const unit = plotWidth / ticks[ticks.length - 1];
  const band = 34, bar = 20, top = 4;
  const height = top + rows.length * band + 22;
  const grid = ticks.map(t => {
    const gx = (x0 + t * unit).toFixed(1);
    return `<line class="qs-grid" x1="${gx}" x2="${gx}" y1="${top}" y2="${top + rows.length * band}"/>` +
      `<text class="qs-tick" x="${gx}" y="${height - 6}" text-anchor="middle">${t}</text>`;
  }).join('');
  const bars = rows.map((row, index) => {
    const y = top + index * band + (band - bar) / 2;
    const present = CHART_STATUSES.filter(s => row[s.key] > 0);
    let start = 0;
    const segments = present.map((s, i) => {
      const last = i === present.length - 1;
      const sx = x0 + start * unit;
      const width = row[s.key] * unit - (last ? 0 : 2);
      start += row[s.key];
      const tip = `${row.module} · ${s.label}: ${row[s.key]} of ${row.testCases} test cases`;
      return `<g class="qs-mark" tabindex="0" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">` +
        `<path class="qs-f-${s.key}" d="${dataEndBar(sx, y, width, bar, last)}"/></g>`;
    }).join('');
    const end = x0 + row.testCases * unit;
    return `<text class="qs-cat" x="${x0 - 10}" y="${y + bar / 2 + 4}" text-anchor="end">${escapeHtml(shortLabel(row.module, 26))}<title>${escapeHtml(row.module)}</title></text>` +
      segments + `<text class="qs-val" x="${(end + 6).toFixed(1)}" y="${y + bar / 2 + 4}">${row.testCases}</text>`;
  }).join('');
  const used = CHART_STATUSES.filter(s => rows.some(r => r[s.key] > 0)).map(s => s.key);
  return `<div class="qs-chart"><div class="qs-chart-title">Test cases by module</div>
${chartLegend(used)}
<svg class="qs-svg" viewBox="0 0 ${CHART_WIDTH} ${height}" role="img" aria-label="Test cases by module, stacked by status">${grid}${bars}</svg></div>`;
}

// 3. Where the failures are: failed + broken test cases per spec file, most first.
function failingSpecsChart(specs) {
  const failing = specs.filter(s => s.failed + s.broken > 0)
    .sort((a, b) => (b.failed + b.broken) - (a.failed + a.broken) || String(a.spec).localeCompare(String(b.spec)));
  const title = '<div class="qs-chart-title">Failures by spec file</div>';
  if (!failing.length) return `<div class="qs-chart">${title}<div class="qs-none">No failures in this run.</div></div>`;
  const shown = failing.slice(0, 10);
  const nameOf = spec => String(spec).split('/').slice(-2).join('/');
  const labelWidth = Math.min(260, Math.max(90, Math.max(...shown.map(s => textWidth(shortLabel(nameOf(s.spec), 36)))) + 14));
  const x0 = labelWidth, plotWidth = CHART_WIDTH - labelWidth - 44;
  const ticks = niceTicks(Math.max(...shown.map(s => s.failed + s.broken)));
  const unit = plotWidth / ticks[ticks.length - 1];
  const band = 30, bar = 18, top = 4;
  const height = top + shown.length * band + 22;
  const grid = ticks.map(t => {
    const gx = (x0 + t * unit).toFixed(1);
    return `<line class="qs-grid" x1="${gx}" x2="${gx}" y1="${top}" y2="${top + shown.length * band}"/>` +
      `<text class="qs-tick" x="${gx}" y="${height - 6}" text-anchor="middle">${t}</text>`;
  }).join('');
  const bars = shown.map((row, index) => {
    const y = top + index * band + (band - bar) / 2;
    const count = row.failed + row.broken;
    const tip = `${row.spec}: ${count} of ${row.testCases} test cases did not pass (${row.failed} failed, ${row.broken} broken)`;
    return `<text class="qs-cat" x="${x0 - 10}" y="${y + bar / 2 + 4}" text-anchor="end">${escapeHtml(shortLabel(nameOf(row.spec), 36))}<title>${escapeHtml(row.spec)}</title></text>` +
      `<g class="qs-mark" tabindex="0" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">` +
      `<path class="qs-f-failed" d="${dataEndBar(x0, y, count * unit, bar, true)}"/></g>` +
      `<text class="qs-val" x="${(x0 + count * unit + 6).toFixed(1)}" y="${y + bar / 2 + 4}">${count}</text>`;
  }).join('');
  const more = failing.length > shown.length
    ? `<div class="qs-note">Showing the ${shown.length} spec files with the most failures; all ${failing.length} are in the table below.</div>` : '';
  return `<div class="qs-chart">${title}
<svg class="qs-svg" viewBox="0 0 ${CHART_WIDTH} ${height}" role="img" aria-label="Failed and broken test cases per spec file">${grid}${bars}</svg>${more}</div>`;
}

function renderRunCharts(summary) {
  return `<div class="qs-charts">${statusShareChart(summary.totals)}${moduleStatusChart(summary.modules)}${failingSpecsChart(summary.specs)}</div>`;
}

// Styles for the Run summary page. Shared by the page embedded in Allure's index.html
// (the standalone run-summary.html has no stylesheet at all: see renderPlainRunSummary).
const RUN_SUMMARY_CSS = `.qbx-rs-page{box-sizing:border-box;padding:24px 32px 48px;font-size:13px;line-height:1.45;color:inherit}
.qbx-rs-page>*:not(.qs-tip){max-width:1216px}
.qbx-rs-page .qs-charts{display:grid;gap:20px;margin-top:24px}
.qbx-rs-page .qs-chart{border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:14px 18px 12px;background:rgba(127,127,127,.04);overflow-x:auto}
.qbx-rs-page .qs-chart-title{font-weight:600;font-size:14px;margin-bottom:8px}
.qbx-rs-page .qs-legend{display:flex;flex-wrap:wrap;gap:16px;margin-bottom:12px;font-size:12px}
.qbx-rs-page .qs-key-item{display:inline-flex;align-items:center;gap:6px}
.qbx-rs-page .qs-swatch{display:inline-block;width:10px;height:10px;border-radius:3px}
.qbx-rs-page .qs-svg{display:block;width:100%;min-width:560px;max-width:800px;height:auto;overflow:visible;font-family:inherit}
.qbx-rs-page .qs-f-failed{fill:#d03b3b;background:#d03b3b}.qbx-rs-page .qs-f-broken{fill:#fab219;background:#fab219}
.qbx-rs-page .qs-f-passed{fill:#0ca30c;background:#0ca30c}.qbx-rs-page .qs-f-skipped{fill:#8c959f;background:#8c959f}
.qbx-rs-page .qs-grid{stroke:rgba(127,127,127,.25);stroke-width:1}
.qbx-rs-page .qs-tick{fill:currentColor;opacity:.6;font-size:11px;font-variant-numeric:tabular-nums}
.qbx-rs-page .qs-cat{fill:currentColor;font-size:12px}
.qbx-rs-page .qs-val{fill:currentColor;font-size:12px;font-weight:600}
.qbx-rs-page .qs-in{font-size:13px;font-weight:600;fill:#ffffff}
.qbx-rs-page .qs-in-broken,.qbx-rs-page .qs-in-skipped{fill:#0b0b0b}
.qbx-rs-page .qs-mark{outline:none}
.qbx-rs-page .qs-mark:hover>path,.qbx-rs-page .qs-mark:hover>rect,.qbx-rs-page .qs-mark:focus-visible>path,.qbx-rs-page .qs-mark:focus-visible>rect{opacity:.8}
.qbx-rs-page .qs-mark:focus-visible>path,.qbx-rs-page .qs-mark:focus-visible>rect{stroke:currentColor;stroke-width:1.5}
.qbx-rs-page .qs-note{opacity:.7;font-size:12px;margin-top:6px}
.qbx-rs-page .qs-tip{position:absolute;z-index:5;pointer-events:none;max-width:360px;padding:6px 10px;border-radius:6px;font-size:12px;line-height:1.4;
  background:#1f2328;color:#ffffff;box-shadow:0 4px 14px rgba(0,0,0,.25)}
html[data-theme="dark"] .qbx-rs-page .qs-tip{background:#f6f8fa;color:#1f2328}
.qbx-rs-page .qs-title{margin:0 0 4px;font-size:22px;font-weight:600}
.qbx-rs-page h3{margin:24px 0 8px;font-size:15px;font-weight:600}
.qbx-rs-page .qs-sub{opacity:.7;margin-bottom:16px}
.qbx-rs-page .qs-tiles{display:flex;flex-wrap:wrap;gap:12px}
.qbx-rs-page .qs-tile{border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:10px 16px;min-width:112px;background:rgba(127,127,127,.05)}
.qbx-rs-page .qs-v{font-size:24px;font-weight:700}.qbx-rs-page .qs-l{opacity:.7;font-size:12px}
.qbx-rs-page .qs-scroll{overflow-x:auto}
.qbx-rs-page table{border-collapse:collapse;width:100%;min-width:640px}
.qbx-rs-page th,.qbx-rs-page td{border:1px solid rgba(127,127,127,.28);padding:6px 10px;text-align:left;vertical-align:top}
.qbx-rs-page th{background:rgba(127,127,127,.1);font-weight:600}
.qbx-rs-page .qs-n{text-align:right;white-space:nowrap}.qbx-rs-page .qs-key{white-space:nowrap}
.qbx-rs-page .qs-code{font-family:Consolas,Menlo,monospace;font-size:12px;word-break:break-all}
.qbx-rs-page .qs-msg{font-family:Consolas,Menlo,monospace;font-size:12px;white-space:pre-wrap;word-break:break-word;max-width:440px}
.qbx-rs-page .qs-none{opacity:.7}
.qbx-rs-page .qs-passed,.qbx-rs-page .qs-tile-passed .qs-v{color:#1a7f37}
.qbx-rs-page .qs-failed,.qbx-rs-page .qs-tile-failed .qs-v{color:#cf222e}
.qbx-rs-page .qs-broken,.qbx-rs-page .qs-tile-broken .qs-v{color:#b35900}
.qbx-rs-page .qs-skipped,.qbx-rs-page .qs-tile-skipped .qs-v{color:#6e7781}
.qbx-rs-page .qs-healed,.qbx-rs-page .qs-tile-healed .qs-v{color:#8250df}
.qbx-rs-page td.qs-passed,.qbx-rs-page td.qs-failed,.qbx-rs-page td.qs-broken,.qbx-rs-page td.qs-healed{font-weight:600}
.qbx-rs-page a.qs-tile{color:inherit;text-decoration:none}
.qbx-rs-page a.qs-tile:hover,.qbx-rs-page a.qs-tile:focus-visible{border-color:#8250df}
.qbx-rs-page td.qs-loc{min-width:200px;max-width:360px}
.qbx-rs-page .qs-act{font-weight:600;white-space:nowrap}
.qbx-rs-page td.qs-fstep{min-width:180px;max-width:300px}
.qbx-rs-page .qs-fstep .qs-act{display:block;white-space:normal}
.qbx-rs-page .qs-line{display:block;opacity:.7;font-size:12px}
.qbx-rs-page .qs-step{display:block;font-weight:400;opacity:.7;font-size:12px;white-space:normal;word-break:break-all}
.qbx-rs-page .qs-ferr{display:block;margin-top:4px;font-size:12px;color:#cf222e;word-break:break-word}
html[data-theme="dark"] .qbx-rs-page .qs-ferr{color:#ff7b72}
.qbx-rs-page .qs-heal-new{color:#1a7f37}
.qbx-rs-page .qs-next{display:block;margin-top:4px;font-size:12px}
html[data-theme="dark"] .qbx-rs-page .qs-healed,html[data-theme="dark"] .qbx-rs-page .qs-tile-healed .qs-v{color:#d2a8ff}
html[data-theme="dark"] .qbx-rs-page .qs-heal-new{color:#57d977}
html[data-theme="dark"] .qbx-rs-page .qs-passed,html[data-theme="dark"] .qbx-rs-page .qs-tile-passed .qs-v{color:#57d977}
html[data-theme="dark"] .qbx-rs-page .qs-failed,html[data-theme="dark"] .qbx-rs-page .qs-tile-failed .qs-v{color:#ff7b72}
html[data-theme="dark"] .qbx-rs-page .qs-broken,html[data-theme="dark"] .qbx-rs-page .qs-tile-broken .qs-v{color:#f0b35a}
html[data-theme="dark"] .qbx-rs-page .qs-skipped,html[data-theme="dark"] .qbx-rs-page .qs-tile-skipped .qs-v{color:#a0a8b1}`;
// Only for the page embedded in Allure: its own scroll area filling Allure's content pane.
const RUN_SUMMARY_EMBED_CSS = `/* Its own scroll area filling Allure's content pane: the pane only scrolls when its
   child stays within it, so a long page grew the pane and got clipped (no scroll). */
.qbx-rs-page{position:absolute;inset:0;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;padding:24px 32px 48px;font-size:13px;line-height:1.45;color:inherit}`;
// The two pages this reporter adds to Allure's menu, by their #routes.
const RUN_SUMMARY_ROUTE = '#run-summary';
const HEAL_REPORT_ROUTE = '#heal-report';

function pageTile(label, value, kind = '') {
  return `<div class="qs-tile${kind ? ` qs-tile-${kind}` : ''}"><div class="qs-v">${value}</div><div class="qs-l">${label}</div></div>`;
}

function pageTable(head, rows) {
  return `<div class="qs-scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderRunSummaryPage(summary) {
  const t = summary.totals;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const num = (value, kind) => `<td class="qs-n${value && kind ? ` qs-${kind}` : ''}">${value}</td>`;
  const countCells = row => num(row.testCases) + num(row.passed, 'passed') + num(row.failed, 'failed') +
    num(row.broken, 'broken') + num(row.skipped, 'skipped') + num(row.healed || 0, 'healed');
  const countHead = '<th class="qs-n">Test cases</th><th class="qs-n">Passed</th><th class="qs-n">Failed</th><th class="qs-n">Broken</th><th class="qs-n">Skipped</th><th class="qs-n">Healed</th>';
  const moduleRows = summary.modules.map(row => `<tr><td>${escapeHtml(row.module)}</td><td>${escapeHtml(row.suite || '-')}</td>` +
    `${num(row.specFiles)}${countCells(row)}</tr>`).join('');
  const specRows = summary.specs.map(row => `<tr><td class="qs-code">${escapeHtml(row.spec)}</td><td>${escapeHtml(row.module)}</td>` +
    `${countCells(row)}</tr>`).join('');
  const failureRows = summary.failures.map((row, index) => `<tr><td class="qs-n">${index + 1}</td>` +
    `<td class="qs-key">${escapeHtml(row.testCaseKey || '-')}</td><td>${escapeHtml(row.test)}</td><td>${escapeHtml(row.module)}</td>` +
    `<td class="qs-code">${escapeHtml(row.spec)}</td><td class="qs-${row.status}">${escapeHtml(row.status)}</td>` +
    `<td class="qs-msg">${escapeHtml(row.message || '-')}</td></tr>`).join('');
  const tile = pageTile;
  const table = pageTable;
  // The Healed count opens the Heal report page.
  const healedTile = `<a class="qs-tile qs-tile-healed" href="${HEAL_REPORT_ROUTE}" title="Open the Heal report">` +
    `<div class="qs-v">${t.healed || 0}</div><div class="qs-l">Healed &rsaquo;</div></a>`;
  // The page itself: shown in Allure's content area when the menu item is chosen.
  const page = `<div class="qbx-rs-page" data-route="${RUN_SUMMARY_ROUTE}">
<h2 class="qs-title">Run summary</h2>
<div class="qs-sub">${plural(t.modules, 'module')}, ${plural(t.specFiles, 'spec file')}, ${plural(t.testCases, 'test case')} &middot; a retried test counts once, by its last attempt</div>
<div class="qs-tiles">${tile('Spec files', t.specFiles)}${tile('Test cases', t.testCases)}${tile('Modules', t.modules)}${tile('Passed', t.passed, 'passed')}${tile('Failed', t.failed, 'failed')}${tile('Broken', t.broken, 'broken')}${tile('Skipped', t.skipped, 'skipped')}${healedTile}</div>
${renderRunCharts(summary)}
<h3>By module</h3>
${table(`<th>Module</th><th>Suite</th><th class="qs-n">Spec files</th>${countHead}`, moduleRows)}
<h3>By spec file</h3>
${table(`<th>Spec file</th><th>Module</th>${countHead}`, specRows)}
<h3>Failures (${summary.failures.length})</h3>
${summary.failures.length
    ? table('<th class="qs-n">#</th><th>Test case id</th><th>Test</th><th>Module</th><th>Spec file</th><th>Status</th><th>Error</th>', failureRows)
    : '<div class="qs-none">No failures in this run.</div>'}
<div class="qs-tip" role="tooltip" hidden></div>
</div>`;
  return page;
}

function healingOf(summary) {
  const healing = summary.healing || {};
  return { totals: healing.totals || {}, healed: healing.healed || [], failed: healing.failed || [] };
}

// The Heal report page (its own menu entry): what the healer fixed - one row per healed
// locator, the original and the healed locator side by side, and whether the test then
// passed - and what it could not fix, with the healer's reason. Healed tests also carry
// the "healed" tag on their own page.
function renderHealReportPage(summary) {
  const { totals: h, healed, failed } = healingOf(summary);
  const head = `<h2 class="qs-title">Heal report</h2>`;
  if (!healed.length && !failed.length) {
    return `<div class="qbx-rs-page" data-route="${HEAL_REPORT_ROUTE}">${head}
<div class="qs-none">No locator needed healing in this run.</div></div>`;
  }
  const span = count => (count > 1 ? ` rowspan="${count}"` : '');
  // The step that failed (as Allure names it), its line in the spec and why it failed;
  // the healer's action ("click", "enabled") when the step is not in the results.
  const actionCell = (action, step, locator, failedStep) => {
    const fs = failedStep || {};
    return `<td class="qs-fstep"><span class="qs-act">${escapeHtml(fs.name || action || 'locator')}</span>` +
      (fs.line ? `<span class="qs-line">line ${fs.line}</span>` : '') +
      (step && step !== locator ? `<span class="qs-step">${escapeHtml(step)}</span>` : '') +
      (fs.error ? `<span class="qs-ferr">${escapeHtml(fs.error)}</span>` : '') + '</td>';
  };
  // One row per healed locator; the test's own cells span all of its locators.
  const healedRows = healed.map((row, index) => {
    const locators = row.locators.length ? row.locators : [null];
    const n = span(locators.length);
    return locators.map((loc, i) => '<tr>' +
      (i === 0 ? `<td class="qs-n"${n}>${index + 1}</td><td class="qs-key"${n}>${escapeHtml(row.testCaseKey || '-')}</td>` +
        `<td${n}>${escapeHtml(row.test)}</td><td class="qs-${escapeHtml(row.status)}"${n}>${escapeHtml(row.status)}</td>` : '') +
      (loc
        ? actionCell(loc.action, loc.step, loc.original, loc.failedStep) +
          `<td class="qs-code qs-loc">${escapeHtml(loc.original)}</td>` +
          `<td class="qs-code qs-loc qs-heal-new">${escapeHtml(loc.elementOnly ? healedLocatorText({}) : loc.healed)}</td>`
        : '<td colspan="3" class="qs-none">See the test\'s own page</td>') +
      '</tr>').join('');
  }).join('');
  const failedRows = failed.map((row, index) => `<tr><td class="qs-n">${index + 1}</td>` +
    `<td class="qs-key">${escapeHtml(row.testCaseKey || '-')}</td><td>${escapeHtml(row.test)}</td>` +
    `<td class="qs-${escapeHtml(row.status)}">${escapeHtml(row.status)}</td>${actionCell(row.action, row.step, row.locator, row.failedStep)}` +
    `<td class="qs-code qs-loc">${escapeHtml(row.locator)}` +
    (row.healedForNextRun ? `<span class="qs-next">Healed for the next run: <span class="qs-heal-new">${escapeHtml(row.healedForNextRun)}</span></span>` : '') +
    `</td><td class="qs-msg">${escapeHtml(row.reason || '-')}</td></tr>`).join('');
  return `<div class="qbx-rs-page" data-route="${HEAL_REPORT_ROUTE}">${head}
<div class="qs-tiles">${pageTile('Test cases healed', h.healedTestCases || 0, 'healed')}${pageTile('Locators healed', h.healedLocators || 0, 'healed')}${pageTile('Passed after healing', h.passedAfterHealing || 0, 'passed')}${pageTile('Still failing after healing', h.notPassedAfterHealing || 0, h.notPassedAfterHealing ? 'failed' : '')}${pageTile('Heals that did not work', h.failedHeals || 0, h.failedHeals ? 'failed' : '')}</div>
<h3>Healed test cases (${healed.length})</h3>
${healed.length
    ? pageTable('<th class="qs-n">#</th><th>Test case id</th><th>Test</th><th>Result</th><th>Failed step</th><th>Original locator</th><th>Healed locator</th>', healedRows)
    : '<div class="qs-none">No test case was healed in this run.</div>'}
${failed.length ? `<h3>Heals that did not work (${failed.length})</h3>
${pageTable('<th class="qs-n">#</th><th>Test case id</th><th>Test</th><th>Result</th><th>Failed step</th><th>Locator</th><th>Why it was not healed</th>', failedRows)}` : ''}
<div class="qs-tip" role="tooltip" hidden></div>
</div>`;
}

// A complete page for Jenkins's strict policy on published reports. Jenkins sends
//   sandbox; default-src 'none'; img-src 'self'; style-src 'self';
// which blocks every script, every inline style, and (the sandbox makes the page's
// origin opaque, so 'self' matches nothing) even a stylesheet next to the page.
// What it does not govern: plain HTML and SVG attributes and the browser's own default
// styling. So this page uses only those: border / bgcolor / <font color> on elements,
// fill= / stroke= on the SVG bars. No <script>, no <style>, no style=, no CSS file.
const PLAIN_STATUS_COLOURS = { failed: '#d03b3b', broken: '#fab219', passed: '#0ca30c', skipped: '#8c959f' };
const PLAIN_TEXT_COLOURS = { passed: '#1a7f37', failed: '#cf222e', broken: '#b35900', skipped: '#6e7781', healed: '#8250df' };

// The Heal report part of the plain page: the same content as renderHealReportPage.
function plainHealingSection(summary) {
  const { totals: h, healed, failed } = healingOf(summary);
  if (!healed.length && !failed.length) return '<h2>Heal report</h2>\n<p>No locator needed healing in this run.</p>';
  const coloured = (value, key) => (value && PLAIN_TEXT_COLOURS[key] ? `<font color="${PLAIN_TEXT_COLOURS[key]}"><b>${value}</b></font>` : `${value}`);
  const th = text => `<th align="left" bgcolor="#eef1f4">${text}</th>`;
  const table = (head, rows) => `<table border="1" cellspacing="0" cellpadding="6" width="100%"><tr>${head}</tr>${rows}</table>`;
  const tile = (label, value, key) => `<td align="center" width="130"><font size="6"><b>${coloured(value, value ? key : '')}</b></font><br>` +
    `<font size="2" color="#59636e">${label}</font></td>`;
  const span = count => (count > 1 ? ` rowspan="${count}"` : '');
  const status = (value, n = '') => `<td${n}>${coloured(escapeHtml(value), value)}</td>`;
  const action = (name, step, locator, failedStep) => {
    const fs = failedStep || {};
    return `<td><b>${escapeHtml(fs.name || name || 'locator')}</b>` +
      (fs.line ? `<br><font size="2" color="#59636e">line ${fs.line}</font>` : '') +
      (step && step !== locator ? `<br><font size="2" color="#59636e">${escapeHtml(step)}</font>` : '') +
      (fs.error ? `<br><font size="2" color="#cf222e">${escapeHtml(fs.error)}</font>` : '') + '</td>';
  };
  // One row per healed locator, original and healed side by side; the test's cells span them.
  const healedRows = healed.map((row, index) => {
    const locators = row.locators.length ? row.locators : [null];
    const n = span(locators.length);
    return locators.map((loc, i) => '<tr>' +
      (i === 0 ? `<td align="right"${n}>${index + 1}</td><td nowrap${n}>${escapeHtml(row.testCaseKey || '-')}</td>` +
        `<td${n}>${escapeHtml(row.test)}</td>${status(row.status, n)}` : '') +
      (loc
        ? `${action(loc.action, loc.step, loc.original, loc.failedStep)}<td><code>${escapeHtml(loc.original)}</code></td>` +
          `<td><code><font color="#1a7f37">${escapeHtml(loc.elementOnly ? healedLocatorText({}) : loc.healed)}</font></code></td>`
        : '<td colspan="3"><i>See the test\'s own page</i></td>') +
      '</tr>').join('');
  }).join('');
  const failedRows = failed.map((row, index) => `<tr><td align="right">${index + 1}</td><td nowrap>${escapeHtml(row.testCaseKey || '-')}</td>` +
    `<td>${escapeHtml(row.test)}</td>${status(row.status)}${action(row.action, row.step, row.locator, row.failedStep)}` +
    `<td><code>${escapeHtml(row.locator)}</code>` +
    (row.healedForNextRun ? `<br><font size="2" color="#59636e">Healed for the next run:</font> <code><font color="#1a7f37">${escapeHtml(row.healedForNextRun)}</font></code>` : '') +
    `</td><td><code>${escapeHtml(row.reason || '-')}</code></td></tr>`).join('');
  return `<h2>Heal report</h2>
<table border="1" cellspacing="0" cellpadding="10"><tr>${tile('Test cases healed', h.healedTestCases || 0, 'healed')}${tile('Locators healed', h.healedLocators || 0, 'healed')}${tile('Passed after healing', h.passedAfterHealing || 0, 'passed')}${tile('Still failing after healing', h.notPassedAfterHealing || 0, 'failed')}${tile('Heals that did not work', h.failedHeals || 0, 'failed')}</tr></table>
<h3>Healed test cases (${healed.length})</h3>
${healed.length ? table(`<th align="right" bgcolor="#eef1f4">#</th>${th('Test case id')}${th('Test')}${th('Result')}${th('Failed step')}${th('Original locator')}${th('Healed locator')}`, healedRows) : '<p>No test case was healed in this run.</p>'}
${failed.length ? `<h3>Heals that did not work (${failed.length})</h3>
${table(`<th align="right" bgcolor="#eef1f4">#</th>${th('Test case id')}${th('Test')}${th('Result')}${th('Failed step')}${th('Locator')}${th('Why it was not healed')}`, failedRows)}` : ''}`;
}

function plainCharts(summary) {
  let html = renderRunCharts(summary);
  // The chart marks keep their text tooltips as <title>; the scripted tooltip is not used.
  html = html.replace(/(<g class="qs-mark"[^>]*data-tip="([^"]*)"[^>]*>)/g, '$1<title>$2</title>');
  html = html
    .replace(/<div class="qs-chart-title">([\s\S]*?)<\/div>/g, '<h3>$1</h3>')
    .replace(/<div class="qs-legend">([\s\S]*?)<\/div>/g, (_m, inner) => `<p>${inner}</p>`)
    .replace(/<span class="qs-key-item"><span class="qs-swatch qs-f-(\w+)"><\/span>([^<]*)<\/span>/g,
      (_m, key, label) => `<font color="${PLAIN_STATUS_COLOURS[key]}">&#9632;</font> ${label}&nbsp;&nbsp;&nbsp;`)
    .replace(/<div class="qs-note">([\s\S]*?)<\/div>/g, '<p><i>$1</i></p>')
    .replace(/<div class="qs-none">([\s\S]*?)<\/div>/g, '<p>$1</p>')
    .replace(/<div class="qs-charts?">/g, '<div>');
  // SVG: size as attributes, colours as presentation attributes.
  html = html.replace(/<svg class="qs-svg" viewBox="0 0 (\d+) (\d+)"/g, '<svg width="$1" height="$2" viewBox="0 0 $1 $2" overflow="visible"');
  for (const [key, colour] of Object.entries(PLAIN_STATUS_COLOURS)) {
    html = html.split(`class="qs-f-${key}"`).join(`fill="${colour}"`);
    html = html.split(`class="qs-in qs-in-${key}"`).join(`font-size="13" font-weight="bold" fill="${key === 'broken' || key === 'skipped' ? '#0b0b0b' : '#ffffff'}"`);
  }
  return html
    .split('class="qs-grid"').join('stroke="#d0d7de" stroke-width="1"')
    .split('class="qs-tick"').join('font-size="11" fill="#6e7781"')
    .split('class="qs-cat"').join('font-size="12" fill="#1f2328"')
    .split('class="qs-val"').join('font-size="12" font-weight="bold" fill="#1f2328"')
    .split('class="qs-mark" tabindex="0" ').join('tabindex="0" ');
}

function renderPlainRunSummary(summary) {
  const t = summary.totals;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const coloured = (value, key) => (value ? `<font color="${PLAIN_TEXT_COLOURS[key]}"><b>${value}</b></font>` : `${value}`);
  const countCells = row => `<td align="right">${row.testCases}</td><td align="right">${coloured(row.passed, 'passed')}</td>` +
    `<td align="right">${coloured(row.failed, 'failed')}</td><td align="right">${coloured(row.broken, 'broken')}</td>` +
    `<td align="right">${row.skipped}</td><td align="right">${coloured(row.healed || 0, 'healed')}</td>`;
  const countHead = ['Test cases', 'Passed', 'Failed', 'Broken', 'Skipped', 'Healed'].map(h => `<th align="right" bgcolor="#eef1f4">${h}</th>`).join('');
  const th = text => `<th align="left" bgcolor="#eef1f4">${text}</th>`;
  const table = (head, rows) => `<table border="1" cellspacing="0" cellpadding="6" width="100%"><tr>${head}</tr>${rows}</table>`;
  const tile = (label, value, key) => `<td align="center" width="110"><font size="6"><b>${key ? `<font color="${PLAIN_TEXT_COLOURS[key]}">${value}</font>` : value}</b></font><br>` +
    `<font size="2" color="#59636e">${label}</font></td>`;
  const moduleRows = summary.modules.map(row => `<tr><td>${escapeHtml(row.module)}</td><td>${escapeHtml(row.suite || '-')}</td>` +
    `<td align="right">${row.specFiles}</td>${countCells(row)}</tr>`).join('');
  const specRows = summary.specs.map(row => `<tr><td><code>${escapeHtml(row.spec)}</code></td><td>${escapeHtml(row.module)}</td>${countCells(row)}</tr>`).join('');
  const failureRows = summary.failures.map((row, index) => `<tr><td align="right">${index + 1}</td><td nowrap>${escapeHtml(row.testCaseKey || '-')}</td>` +
    `<td>${escapeHtml(row.test)}</td><td>${escapeHtml(row.module)}</td><td><code>${escapeHtml(row.spec)}</code></td>` +
    `<td><font color="${PLAIN_TEXT_COLOURS[row.status] || '#1f2328'}"><b>${escapeHtml(row.status)}</b></font></td>` +
    `<td><code>${escapeHtml(row.message || '-')}</code></td></tr>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Run summary - Allure Report</title></head>
<body bgcolor="#ffffff" text="#1f2328" link="#0969da" vlink="#0969da">
<p><a href="index.html">&larr; Allure report</a> (it needs scripts: it stays blank where the server blocks them, as Jenkins does by default)</p>
<h1>Run summary</h1>
<p><font color="#59636e">${plural(t.modules, 'module')}, ${plural(t.specFiles, 'spec file')}, ${plural(t.testCases, 'test case')} &middot; a retried test counts once, by its last attempt</font></p>
<table border="1" cellspacing="0" cellpadding="10"><tr>${tile('Spec files', t.specFiles)}${tile('Test cases', t.testCases)}${tile('Modules', t.modules)}${tile('Passed', t.passed, 'passed')}${tile('Failed', t.failed, 'failed')}${tile('Broken', t.broken, 'broken')}${tile('Skipped', t.skipped, 'skipped')}${tile('Healed', t.healed || 0, 'healed')}</tr></table>
${plainCharts(summary)}
<h2>By module</h2>
${table(`${th('Module')}${th('Suite')}<th align="right" bgcolor="#eef1f4">Spec files</th>${countHead}`, moduleRows)}
<h2>By spec file</h2>
${table(`${th('Spec file')}${th('Module')}${countHead}`, specRows)}
<h2>Failures (${summary.failures.length})</h2>
${summary.failures.length ? table(`<th align="right" bgcolor="#eef1f4">#</th>${th('Test case id')}${th('Test')}${th('Module')}${th('Spec file')}${th('Status')}${th('Error')}`, failureRows) : '<p>No failures in this run.</p>'}
<hr>
${plainHealingSection(summary)}
</body></html>
`;
}

function renderRunSummary(summary) {
  const runSummaryPage = renderRunSummaryPage(summary);
  const healReportPage = renderHealReportPage(summary);
  const icon = d => `<svg class="a-icon a-icon_size_m side-nav__icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<path vector-effect="non-scaling-stroke" d="${d}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  // Menu entries like Overview / Categories / Suites, right after Overview: Run summary,
  // then Heal report. Allure rebuilds its menu on every tab switch, so the entries are
  // put back whenever the menu is drawn again. Their routes are unknown to Allure, which
  // shows "Not found" there: the page takes that place, and leaves when another tab is chosen.
  const pages = [
    { route: RUN_SUMMARY_ROUTE, title: 'Run summary', template: 'qbx-run-summary-page', item: 'qbx-rs-item',
      icon: icon('M4 20V10M10 20V4M16 20V13M22 20H2') },
    { route: HEAL_REPORT_ROUTE, title: 'Heal report', template: 'qbx-heal-report-page', item: 'qbx-hr-item',
      icon: icon('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z') },
  ];
  // Inside <script>: "</" is written "<\/" so no string can end the script element.
  const pagesJson = JSON.stringify(pages).replace(/<\//g, '<\\/');
  return `
<div id="qbx-run-summary" data-generated="${escapeHtml(summary.generatedAt)}">
<style>
${RUN_SUMMARY_CSS}${RUN_SUMMARY_EMBED_CSS}
</style>
<template id="qbx-run-summary-page">${runSummaryPage}</template>
<template id="qbx-heal-report-page">${healReportPage}</template>
<script>(function(){
var PAGES=${pagesJson};
function addItems(){
  var menu=document.querySelector('ul.side-nav__menu');
  if(!menu)return;
  // The Packages tab is not used in these reports (the head style hides it; this is for
  // browsers without :has()).
  var packages=menu.querySelector('a[href="#packages"]');
  if(packages&&packages.parentNode&&packages.parentNode.style.display!=='none')packages.parentNode.style.display='none';
  PAGES.forEach(function(p,i){
    if(menu.querySelector('.'+p.item))return;
    var li=document.createElement('li');
    li.className='side-nav__item '+p.item;
    li.setAttribute('data-tooltip',p.title);
    li.innerHTML='<a class="side-nav__link" href="'+p.route+'"><span class="side-nav__icon-lane">'+p.icon+'</span><span class="side-nav__text">'+p.title+'</span></a>';
    var before=i===0?menu.children[0]:menu.querySelector('.'+PAGES[i-1].item);
    menu.insertBefore(li,before?before.nextSibling:null);
  });
}
function sync(){
  var current=null;
  PAGES.forEach(function(p){if(location.hash===p.route)current=p;});
  PAGES.forEach(function(p){
    var link=document.querySelector('.'+p.item+' > a'),on=current===p;
    if(link&&link.classList.contains('side-nav__link_active')!==on)link.classList.toggle('side-nav__link_active',on);
  });
  var content=document.querySelector('.app__content');
  if(!content)return;
  var page=content.querySelector(':scope > .qbx-rs-page');
  if(page&&(!current||page.getAttribute('data-route')!==current.route)){
    page.remove();
    page=null;
    if(!current)Array.prototype.forEach.call(content.children,function(child){child.style.display='';});
  }
  if(current&&!page){
    Array.prototype.forEach.call(content.children,function(child){child.style.display='none';});
    content.appendChild(document.getElementById(current.template).content.cloneNode(true));
    document.title=current.title+' - Allure Report';
  }
}
// Chart tooltips: hover or keyboard focus on a bar part shows its numbers.
function markOf(target){return target&&target.closest?target.closest('.qbx-rs-page [data-tip]'):null;}
function showTip(mark,clientX,clientY){
  var page=mark.closest('.qbx-rs-page'),tip=page&&page.querySelector('.qs-tip');
  if(!tip)return;
  tip.textContent=mark.getAttribute('data-tip');tip.hidden=false;
  var box=page.getBoundingClientRect();
  if(clientX==null){var r=mark.getBoundingClientRect();clientX=r.left+r.width/2;clientY=r.top;}
  // The page scrolls, and the tooltip sits in its scrolled content: add the offsets.
  var left=Math.min(clientX-box.left+12,box.width-tip.offsetWidth-8);
  tip.style.left=(Math.max(8,left)+page.scrollLeft)+'px';tip.style.top=(clientY-box.top-tip.offsetHeight-10+page.scrollTop)+'px';
}
function hideTip(){var tip=document.querySelector('.qbx-rs-page .qs-tip');if(tip)tip.hidden=true;}
document.addEventListener('mousemove',function(e){var m=markOf(e.target);if(m)showTip(m,e.clientX,e.clientY);else hideTip();});
document.addEventListener('focusin',function(e){var m=markOf(e.target);if(m)showTip(m);});
document.addEventListener('focusout',hideTip);
function refresh(){addItems();sync();}
new MutationObserver(refresh).observe(document.body,{childList:true,subtree:true});
window.addEventListener('hashchange',refresh);
refresh();
})();</script>
</div>`;
}

// Writes run-summary.json and puts the summary into index.html (replacing any earlier one).
function addRunSummary(reportFolder, resultsDir, healLogPath) {
  const indexPath = path.join(reportFolder, 'index.html');
  if (!fs.existsSync(indexPath)) return null;
  const summary = summarizeResults(resultsDir, healLogPath);
  fs.writeFileSync(path.join(reportFolder, 'run-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  const html = fs.readFileSync(indexPath, 'utf8')
    .replace(/\n?<div id="qbx-run-summary"[\s\S]*?<\/script>\n<\/div>/, '');
  const block = renderRunSummary(summary);
  const updated = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${block}\n</body>`) : `${html}${block}`;
  fs.writeFileSync(indexPath, updated, 'utf8');
  // The same page as plain HTML with no script, style or stylesheet, for Jenkins's strict policy on published reports.
  fs.writeFileSync(path.join(reportFolder, 'run-summary.html'), renderPlainRunSummary(summary), 'utf8');
  return summary;
}

// ---------------------------------------------------------------------------
// Executors: who ran this report (Allure's Overview -> Executors panel), from
// executor.json in the results. Precedence:
//   1. an executor.json you put in the project's allure-results yourself;
//   2. Jenkins, read from the variables Jenkins sets for every build
//      (JENKINS_URL, JOB_NAME, BUILD_NUMBER, BUILD_URL). A build is recognized by
//      BUILD_URL or JOB_NAME + BUILD_NUMBER, never by JENKINS_URL alone: that is also the
//      Qualibrix app's own Jenkins setting (backend/.env), which used to reach local runs;
//   3. a local run: this machine and the run folder.
// Any field can be set with ALLURE_EXECUTOR_NAME / _TYPE / _URL / _BUILD_NAME /
// _BUILD_URL / _BUILD_ORDER / _REPORT_URL / _REPORT_NAME (these win over 2 and 3).
// ---------------------------------------------------------------------------
function executorInfo(outputFolder, env = process.env) {
  const clean = value => (value == null || String(value).trim() === '' ? undefined : String(value).trim());
  const withSlash = value => (value && !value.endsWith('/') ? `${value}/` : value);
  let info;
  if (clean(env.BUILD_URL) || (clean(env.JOB_NAME) && clean(env.BUILD_NUMBER))) {
    const buildUrl = withSlash(clean(env.BUILD_URL));
    info = {
      name: 'Jenkins',
      type: 'jenkins',
      url: clean(env.JENKINS_URL),
      buildOrder: Number.parseInt(env.BUILD_NUMBER, 10) || undefined,
      buildName: clean(env.BUILD_DISPLAY_NAME) && clean(env.JOB_NAME)
        ? `${env.JOB_NAME} ${env.BUILD_DISPLAY_NAME}`
        : (clean(env.JOB_NAME) ? `${env.JOB_NAME} #${env.BUILD_NUMBER || ''}`.trim() : undefined),
      buildUrl,
      reportUrl: buildUrl ? `${buildUrl}allure` : undefined,
      reportName: 'Allure Report',
    };
  } else {
    // The backend writes each run to test-results/<run-folder>/allure-report.
    const runFolder = path.basename(path.dirname(outputFolder || ''));
    info = {
      name: `Qualibrix local run (${os.hostname()})`,
      type: 'local',
      buildName: /^run-/.test(runFolder) ? runFolder : `run ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`,
      reportName: 'Allure Report',
    };
  }
  const overrides = {
    name: clean(env.ALLURE_EXECUTOR_NAME),
    type: clean(env.ALLURE_EXECUTOR_TYPE),
    url: clean(env.ALLURE_EXECUTOR_URL),
    buildName: clean(env.ALLURE_EXECUTOR_BUILD_NAME),
    buildUrl: clean(env.ALLURE_EXECUTOR_BUILD_URL),
    buildOrder: Number.parseInt(env.ALLURE_EXECUTOR_BUILD_ORDER, 10) || undefined,
    reportUrl: clean(env.ALLURE_EXECUTOR_REPORT_URL),
    reportName: clean(env.ALLURE_EXECUTOR_REPORT_NAME),
  };
  for (const [key, value] of Object.entries(overrides)) if (value !== undefined) info[key] = value;
  return Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined));
}

// Puts executor.json into the staged results. A file the user placed in the
// results folder is kept as it is (it may be older than this run, so it is
// copied here when the run's own copy step skipped it).
function stageExecutor(staging, resultsDir, outputFolder) {
  const staged = path.join(staging, 'executor.json');
  const own = path.join(resultsDir, 'executor.json');
  if (fs.existsSync(own)) {
    if (!fs.existsSync(staged)) fs.copyFileSync(own, staged);
    return 'your executor.json';
  }
  const info = executorInfo(outputFolder);
  fs.writeFileSync(staged, JSON.stringify(info, null, 2));
  return `${info.name}${info.buildName ? `, ${info.buildName}` : ''}`;
}

// ---------------------------------------------------------------------------
// The Jenkins Allure plugin builds its own report from allure-results. These
// customizations are therefore also written INTO that folder:
//   - module / spec-file labels and the healed-locator blocks (in the result files)
//   - run and per-module counts, as Environment lines "Qualibrix.*" in
//     environment.properties (lines already there are kept)
// The Run summary page and charts are not part of this: they are added to the
// reporter's own index.html only.
// ---------------------------------------------------------------------------
const ENV_PREFIX = 'Qualibrix.';

function envKeyPart(text) {
  return String(text).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'unnamed';
}

function countsLine(row) {
  return `${row.testCases} test case${row.testCases === 1 ? '' : 's'}: ${row.passed} passed, ${row.failed} failed, ` +
    `${row.broken} broken, ${row.skipped} skipped${row.healed ? `, ${row.healed} healed` : ''}`;
}

function healingLine(summary) {
  const h = healingOf(summary).totals;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return `${plural(h.healedTestCases || 0, 'test case')} (${plural(h.healedLocators || 0, 'locator')}), ` +
    `${h.passedAfterHealing || 0} passed after healing, ${plural(h.failedHeals || 0, 'heal')} did not work`;
}

// How Jenkins's HTML Publisher puts a report name into its address: every character
// other than a letter or digit becomes "_" + its hex code ("Qualibrix Run Summary" ->
// "Qualibrix_20Run_20Summary", "Allure Report (Qualibrix)" -> "Allure_20Report_20_28Qualibrix_29").
function publishedReportUrlName(reportName) {
  return String(reportName).replace(/[^A-Za-z0-9]/g, ch => `_${ch.charCodeAt(0).toString(16)}`);
}

// Where the plain Run summary page is published on the Jenkins build page, so the Jenkins
// Allure plugin's report can link to it (its Environment panel makes a URL clickable).
// QUALIBRIX_RUN_SUMMARY_URL overrides the whole address; QUALIBRIX_RUN_SUMMARY_REPORT_NAME
// is the publishHTML reportName in the Jenkinsfile (default "Qualibrix Run Summary").
// Empty outside Jenkins, where the page sits next to the report and needs no link.
function runSummaryUrl(env = process.env) {
  const given = String(env.QUALIBRIX_RUN_SUMMARY_URL || '').trim();
  if (given) return given;
  const buildUrl = String(env.BUILD_URL || '').trim();
  if (!buildUrl) return '';
  const name = String(env.QUALIBRIX_RUN_SUMMARY_REPORT_NAME || 'Qualibrix Run Summary').trim();
  return `${buildUrl.endsWith('/') ? buildUrl : `${buildUrl}/`}${publishedReportUrlName(name)}/run-summary.html`;
}

// Adds (or refreshes) the Qualibrix lines in dir/environment.properties; every other line stays.
function mergeEnvironment(dir, summary) {
  const file = path.join(dir, 'environment.properties');
  let kept = [];
  try {
    kept = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim() !== '' && !line.startsWith(ENV_PREFIX));
  } catch (_) {}
  const t = summary.totals;
  const link = runSummaryUrl();
  const ours = [
    ...(link ? [`${ENV_PREFIX}RunSummary=${link}`] : []),
    `${ENV_PREFIX}SpecFiles=${t.specFiles}`,
    `${ENV_PREFIX}Modules=${t.modules}`,
    `${ENV_PREFIX}TestCases=${t.testCases}`,
    `${ENV_PREFIX}Passed=${t.passed}`,
    `${ENV_PREFIX}Failed=${t.failed}`,
    `${ENV_PREFIX}Broken=${t.broken}`,
    `${ENV_PREFIX}Skipped=${t.skipped}`,
    `${ENV_PREFIX}Healed=${healingLine(summary)}`,
    ...summary.modules.map(row => `${ENV_PREFIX}Module.${envKeyPart(row.module)}=${countsLine(row)} in ${row.specFiles} spec file${row.specFiles === 1 ? '' : 's'}`),
  ];
  fs.writeFileSync(file, `${[...kept, ...ours].join('\n')}\n`, 'utf8');
}

// Categories tab / Overview "Categories" widget: failed and broken test cases grouped by
// module. A category matches on the stack trace, which carries the spec file's path
// (".../sanity/orders/orders.spec.js:3:50"), so no test result has to be changed.
// Ours go first (the first matching category wins); Allure's usual categories follow, so
// skipped tests and failures outside a module land where they always did. Categories you
// already have in categories.json are kept. QUALIBRIX_MODULE_CATEGORIES=off turns this off.
const CATEGORY_PREFIX = 'Qualibrix: ';
const ALLURE_DEFAULT_CATEGORIES = [
  { name: 'Ignored tests', matchedStatuses: ['skipped'] },
  { name: 'Infrastructure problems', matchedStatuses: ['broken', 'failed'], messageRegex: '.*bye-bye.*' },
  { name: 'Outdated tests', matchedStatuses: ['broken'], traceRegex: '.*FileNotFoundException.*' },
  { name: 'Product defects', matchedStatuses: ['failed'] },
  { name: 'Test defects', matchedStatuses: ['broken'] },
];

function moduleTraceRegex(moduleName) {
  // [\\/] is "backslash or slash" (Windows and Linux paths); [\s\S] instead of "." so the
  // match does not depend on the engine's dot-matches-newline setting.
  const sep = String.raw`[\\/]`;
  const suite = `${sep}(?:sanity|regression)${sep}`;
  if (moduleName === 'Root') return String.raw`[\s\S]*${suite}[^\\/\s:]+\.(?:spec|test)\.[cm]?[jt]sx?[\s\S]*`;
  const escaped = String(moduleName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `[\\s\\S]*${suite}${escaped}${sep}[\\s\\S]*`;
}

function mergeCategories(dir, summary) {
  if (/^(0|false|off|no)$/i.test(String(process.env.QUALIBRIX_MODULE_CATEGORIES || '').trim())) return 0;
  const file = path.join(dir, 'categories.json');
  let existing = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (Array.isArray(parsed)) existing = parsed.filter(item => item && !String(item.name || '').startsWith(CATEGORY_PREFIX));
  } catch (_) {}
  const base = existing && existing.length ? existing : ALLURE_DEFAULT_CATEGORIES;
  const ours = summary.modules.filter(row => row.failed + row.broken > 0).map(row => ({
    name: `${CATEGORY_PREFIX}failures in ${row.module}`,
    description: `Failed and broken test cases in module "${row.module}" (${row.failed} failed, ${row.broken} broken).`,
    matchedStatuses: ['failed', 'broken'],
    traceRegex: moduleTraceRegex(row.module),
  }));
  fs.writeFileSync(file, `${JSON.stringify([...ours, ...base], null, 2)}\n`, 'utf8');
  return ours.length;
}

// All of the above, on one results folder. Safe to run more than once.
function customizeResultsDir(dir, healLogPath) {
  groupResultsByModule(dir);
  addHealedLocators(dir, healLogPath);
  const summary = summarizeResults(dir, healLogPath);
  mergeEnvironment(dir, summary);
  mergeCategories(dir, summary);
  return summary;
}

class AllureHtmlReporter {
  constructor(options = {}) {
    // Playwright's CLI reporter uses the project-relative allure-results folder;
    // ALLURE_RESULTS_DIR is reserved for the backend's run archive directory.
    this.resultsDir = path.resolve(options.resultsDir || 'allure-results');
    this.outputFolder = path.resolve(process.env.ALLURE_HTML_OUTPUT_DIR || options.outputFolder || 'allure-report');
    this.healLogPath = defaultHealLogPath();
    this.startedAt = Date.now();
  }

  onBegin() {
    this.startedAt = Date.now();
  }

  printsToStdio() {
    return false;
  }

  // Runs after 'allure-playwright' has written its last files (reporters end in
  // the order they are listed).
  async onEnd() {
    try {
      this.generate();
    } catch (error) {
      console.log(`[allure-html] Allure report not generated: ${error.message}`);
    }
  }

  // The results folder keeps every earlier run's files: report this run's only.
  freshResults() {
    if (!fs.existsSync(this.resultsDir)) return null;
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'allure-run-'));
    let copied = 0;
    for (const name of fs.readdirSync(this.resultsDir)) {
      const file = path.join(this.resultsDir, name);
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.mtimeMs + 1000 < this.startedAt) continue;
      fs.copyFileSync(file, path.join(staging, name));
      copied += 1;
    }
    const previousHistory = path.join(this.resultsDir, 'history');
    if (fs.existsSync(previousHistory) && fs.statSync(previousHistory).isDirectory()) {
      fs.cpSync(previousHistory, path.join(staging, 'history'), { recursive: true });
    }
    if (copied) {
      groupResultsByModule(staging);
      try {
        addHealedLocators(staging, this.healLogPath);
      } catch (error) {
        console.log(`[allure-html] Healed locators not added to the report: ${error.message}`);
      }
      try {
        this.shareWithResultsDir(staging);
      } catch (error) {
        console.log(`[allure-html] Customizations not written to ${this.resultsDir}: ${error.message}`);
      }
      return staging;
    }
    fs.rmSync(staging, { recursive: true, force: true });
    return null;
  }

  // The staged results carry the customizations. Copy them back over this run's files
  // in allure-results, and add the Environment lines there, so the Jenkins Allure
  // plugin (which reads allure-results) shows them too.
  shareWithResultsDir(staging) {
    let copied = 0;
    for (const name of fs.readdirSync(staging)) {
      if (!name.endsWith('-result.json')) continue;
      fs.copyFileSync(path.join(staging, name), path.join(this.resultsDir, name));
      copied += 1;
    }
    const summary = summarizeResults(staging, this.healLogPath);
    mergeEnvironment(this.resultsDir, summary);
    mergeCategories(this.resultsDir, summary);
    // The reporter's own report shows the same Environment lines and categories.
    for (const name of ['environment.properties', 'categories.json']) {
      if (fs.existsSync(path.join(this.resultsDir, name))) fs.copyFileSync(path.join(this.resultsDir, name), path.join(staging, name));
    }
    console.log(`[allure-html] Customizations written to ${this.resultsDir} (${copied} result file(s), environment.properties)`);
  }

  persistHistory() {
    const generatedHistory = path.join(this.outputFolder, 'history');
    if (!fs.existsSync(generatedHistory) || !fs.statSync(generatedHistory).isDirectory()) return;
    const storedHistory = path.join(this.resultsDir, 'history');
    fs.rmSync(storedHistory, { recursive: true, force: true });
    fs.cpSync(generatedHistory, storedHistory, { recursive: true });
  }

  // The project's own Allure 3 (devDependency 'allure'), else the pinned one via npx.
  generator() {
    return allureGenerator();
  }

  generate() {
    const staging = this.freshResults();
    if (!staging) {
      console.log('[allure-html] No Allure results from this run; Allure report skipped.');
      return;
    }
    try {
      try {
        console.log(`[allure-html] Executor: ${stageExecutor(staging, this.resultsDir, this.outputFolder)}`);
      } catch (error) {
        console.log(`[allure-html] Executor details not added: ${error.message}`);
      }
      const built = buildClassicReport(staging, this.outputFolder, { healLogPath: this.healLogPath });
      if (built.ok) {
        if (built.summary) console.log(`[allure-html] Run summary: ${summaryLine(built.summary)}`);
        if (built.summaryError) console.log(`[allure-html] Run summary not added to the report: ${built.summaryError}`);
        this.persistHistory();
        console.log(`[allure-html] Allure report: ${built.index}`);
      } else {
        console.log(`[allure-html] Allure report not generated (${built.error})`);
      }
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}

// The project's own Allure 3 (devDependency 'allure'), else the pinned one via npx.
function allureGenerator() {
  try {
    const entry = require.resolve('allure', { paths: [process.cwd(), __dirname] });
    return { command: process.execPath, args: [path.join(path.dirname(entry), '..', 'cli.js')], shell: false };
  } catch (_) {
    return { command: 'npx', args: ['--yes', `allure@${ALLURE_VERSION}`], shell: true };
  }
}

function summaryLine(summary) {
  const t = summary.totals;
  return `${t.specFiles} spec file(s), ${t.testCases} test case(s) in ${t.modules} module(s); ` +
    `${t.passed} passed, ${t.failed} failed, ${t.broken} broken, ${t.skipped} skipped, ${t.healed || 0} healed`;
}

// Builds the Qualibrix report from an already customized results folder: the classic
// Allure layout, the "Features by stories" box hidden, and the Run summary menu page
// (plus run-summary.html / run-summary.json next to index.html). Used by the reporter at
// the end of a test run and by the Jenkins Allure plugin through --allure-commandline.
function buildClassicReport(staging, outputFolder, { singleFile = false, healLogPath = null } = {}) {
  // Allure 3 has no --clean: a previous report must not leave files behind.
  fs.rmSync(outputFolder, { recursive: true, force: true });
  const config = path.join(staging, 'allurerc.json');
  const reportConfig = singleFile
    ? { ...REPORT_CONFIG, plugins: { allure2: { options: { singleFile: true } } } }
    : REPORT_CONFIG;
  fs.writeFileSync(config, JSON.stringify(reportConfig));
  try {
    const { command, args, shell } = allureGenerator();
    const all = [...args, 'generate', staging, '-o', outputFolder, '--config', config];
    // Through a shell (npx), every argument is quoted: paths may contain spaces.
    const run = spawnSync(command, shell ? all.map(arg => `"${arg}"`) : all,
      { encoding: 'utf8', shell, timeout: 300000, windowsHide: true });
    const index = path.join(outputFolder, 'index.html');
    if (run.status !== 0 || !fs.existsSync(index)) {
      const why = run.error ? run.error.message : `exit ${run.status}`;
      return { ok: false, error: `${why}: ${String(run.stderr || run.stdout || '').trim().slice(-800)}` };
    }
    hideFeaturesByStoriesWidget(outputFolder);
    try {
      return { ok: true, index, summary: addRunSummary(outputFolder, staging, healLogPath) };
    } catch (error) {
      return { ok: true, index, summary: null, summaryError: error.message };
    }
  } finally {
    fs.rmSync(config, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Acting as the Allure commandline for the Jenkins Allure plugin, so the plugin's own
// report is this Qualibrix report (Run summary menu page after Overview, modules,
// healed-locator blocks, per-module categories). The plugin runs, in the workspace:
//   allure --version
//   allure generate <results...> [-c] -o <report> [--config <file>] [--single-file]
// through the small wrapper in bin/allure (bin/allure.bat on Windows) of a Jenkins tool
// installation; see docs/Jenkinsfile.updated. The plugin has already written
// executor.json and the previous build's history into the results; both are used.
// ---------------------------------------------------------------------------
function runAsAllureCommandline(args) {
  const [command, ...rest] = args;
  if (['--version', '-v', 'version'].includes(command)) {
    // Read by the plugin as "major version 3": it then passes Allure 3 arguments.
    console.log(ALLURE_VERSION);
    return 0;
  }
  if (command !== 'generate') {
    console.error(`[qualibrix-allure] Only "generate" and "--version" are supported, got: ${args.join(' ')}`);
    return 2;
  }
  const resultsDirs = [];
  let output = null;
  let singleFile = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '-o' || arg === '--output' || arg === '--report-dir') output = rest[++i];
    else if (arg === '--single-file') singleFile = true;
    else if (arg === '-c' || arg === '--clean') continue;            // always a clean build
    else if (['--config', '--profile', '--name', '--lang', '--report-name'].includes(arg)) i += 1;  // not used
    else if (arg.startsWith('-')) continue;
    else resultsDirs.push(arg);
  }
  if (!output || !resultsDirs.length) {
    console.error('[qualibrix-allure] Usage: allure generate <results...> -o <report>');
    return 2;
  }
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'qualibrix-allure-'));
  try {
    for (const dir of resultsDirs) {
      if (fs.existsSync(dir)) fs.cpSync(path.resolve(dir), staging, { recursive: true, force: true });
      else console.log(`[qualibrix-allure] Results folder not found, skipped: ${dir}`);
    }
    const healLogPath = defaultHealLogPath();
    const summary = customizeResultsDir(staging, healLogPath);
    console.log(`[qualibrix-allure] Executor: ${stageExecutor(staging, path.resolve(resultsDirs[0]), path.resolve(output))}`);
    const built = buildClassicReport(staging, path.resolve(output), { singleFile, healLogPath });
    if (!built.ok) {
      console.error(`[qualibrix-allure] Report not generated (${built.error})`);
      return 1;
    }
    console.log(`[qualibrix-allure] Run summary: ${summaryLine(built.summary || summary)}`);
    if (built.summaryError) console.log(`[qualibrix-allure] Run summary page not added: ${built.summaryError}`);
    console.log(`[qualibrix-allure] Report successfully generated to ${path.resolve(output)}`);
    return 0;
  } catch (error) {
    console.error(`[qualibrix-allure] Report not generated: ${error.message}`);
    return 1;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = AllureHtmlReporter;

// Command line (the Jenkinsfile runs this just before the Allure plugin step, so the
// plugin's report has the customizations whatever else wrote to allure-results):
//   node fixtures/allure_html_reporter.js --customize-results [allure-results]
//   node fixtures/allure_html_reporter.js --allure-commandline <allure arguments>
if (require.main === module) {
  const [flag, folder] = process.argv.slice(2);
  if (flag === '--allure-commandline') {
    process.exitCode = runAsAllureCommandline(process.argv.slice(3));
  } else if (flag === '--customize-results') {
    const dir = path.resolve(folder || 'allure-results');
    if (!fs.existsSync(dir)) {
      console.log(`[allure-html] ${dir} does not exist; nothing to customize.`);
    } else {
      const summary = customizeResultsDir(dir, defaultHealLogPath());
      console.log(`[allure-html] Customized ${dir}: ${summaryLine(summary)}`);
    }
  } else {
    console.log('Usage: node fixtures/allure_html_reporter.js --customize-results [allure-results]');
    process.exitCode = 2;
  }
}
