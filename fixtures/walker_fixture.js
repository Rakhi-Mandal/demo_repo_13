// backend/tests/fixtures/walker_fixture.js
//
// Drop-in Playwright fixture for the main sanity/regression specs: a spec imports
// `test` and `expect` from here instead of '@playwright/test' and heals itself in
// place. Every locator action is attempted normally first. Only a real failure
// enters the numbered visual-healing path implemented by inline_healer.js, and a
// successful heal rewrites that locator in the spec file that is running.
//
// HEAL_ENABLED=false turns healing off completely: `test` and `expect` then behave
// exactly like plain Playwright (no screenshots, no model calls, nothing rewritten).
// HEAL_WRITE_SPEC=false keeps healing but only for the current run: the spec file
// is not touched. Both are read from the environment or the project's .env.

const fs = require('fs');
const path = require('path');
const { beginHealedSpecRun } = require('./prepare_healed_spec');

// Fixture diagnostics are intentionally silent. Successful locator changes
// are reported by inline_healer.js and nothing else is printed by this layer.
const console = Object.freeze({ log() {}, warn() {}, error() {} });

// The @playwright/test file that was loaded (hideHealerFramesFromStacks needs the same copy).
let resolvedPlaywrightEntry = null;

function resolveProjectPlaywright() {
  const searchRoots = [process.cwd(), __dirname];
  for (const root of searchRoots) {
    let current = path.resolve(root);
    for (let index = 0; index < 12; index += 1) {
      try {
        const resolved = require.resolve('@playwright/test', { paths: [current] });
        const loaded = require(resolved);
        resolvedPlaywrightEntry = resolved;
        return loaded;
      } catch (_) {}
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  try { resolvedPlaywrightEntry = require.resolve('@playwright/test'); } catch (_) {}
  return require('@playwright/test');
}

// Playwright records where every action was called from and shows that place in the
// error, the editor and the debugger. It skips its own files when it does that, but
// not this healer: every locator action goes through inline_healer.js, so a failing
// step was shown inside the healer (runAction) instead of on the spec line that ran
// it. Adding this folder to Playwright's list of hidden folders makes the first
// frame the spec again. The list is replaced, not extended, so Playwright's own
// folder is put back. HEAL_SHOW_INTERNAL_FRAMES=true leaves the healer frames
// visible (for debugging the healer itself). Never allowed to break a run.
function hideHealerFramesFromStacks() {
  if (/^(1|true|on|yes)$/i.test(String(process.env.HEAL_SHOW_INTERNAL_FRAMES || '').trim())) return;
  try {
    if (!resolvedPlaywrightEntry) return;
    const fromTestPackage = path.dirname(resolvedPlaywrightEntry);
    const playwrightDir = path.dirname(require.resolve('playwright/package.json', { paths: [fromTestPackage] }));
    const coreResolve = request => require.resolve(request, { paths: [playwrightDir] });
    let setBoxedStackPrefixes = null;
    for (const load of [
      () => require(coreResolve('playwright-core/lib/coreBundle')).utils,  // Playwright 1.59 and newer
      () => require(coreResolve('playwright-core/lib/utils')),             // older versions
    ]) {
      try {
        const utils = load();
        if (utils && typeof utils.setBoxedStackPrefixes === 'function') { setBoxedStackPrefixes = utils.setBoxedStackPrefixes; break; }
      } catch (_) {}
    }
    if (setBoxedStackPrefixes) setBoxedStackPrefixes([playwrightDir, __dirname]);
  } catch (_) {}
}

function findUp(relativeCandidates) {
  for (const start of [__dirname, process.cwd()]) {
    let current = path.resolve(start);
    for (let index = 0; index < 12; index += 1) {
      for (const relativeCandidate of relativeCandidates) {
        const candidate = path.resolve(current, relativeCandidate);
        if (fs.existsSync(candidate)) return candidate;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

const projectPlaywright = resolveProjectPlaywright();
const { test: base, expect: baseExpect } = projectPlaywright;
hideHealerFramesFromStacks();
Object.assign(exports, projectPlaywright);
// Keep these explicit assignments so Node can expose named exports to ESM specs.
exports.test = projectPlaywright.test;
exports.expect = projectPlaywright.expect;
const healerPath = findUp([
  'inline_healer.js',
  path.join('fixtures', 'inline_healer.js'),
  path.join('tests', 'fixtures', 'inline_healer.js'),
]);
if (!healerPath) throw new Error('walker_fixture.js could not find inline_healer.js');

const {
  createHealingPage,
  createHealingExpect,
  installTransientMemory,
  RAW_PAGE,
} = require(healerPath);

// inline_healer.js (required above) has already loaded the project's .env, so a
// HEAL_ENABLED set there counts too.
const HEAL_ENABLED = !/^(0|false|off|no)$/i.test(String(process.env.HEAL_ENABLED || '').trim());

const browserScriptPath = findUp([
  'browser_script.js',
  path.join('src', 'healing', 'browser_script.js'),
  path.join('backend', 'src', 'healing', 'browser_script.js'),
]);

function loadBrowserScript() {
  if (!browserScriptPath) return '';
  try { return fs.readFileSync(browserScriptPath, 'utf8'); } catch (_) { return ''; }
}

async function framePath(frame) {
  const result = [];
  let current = frame;
  while (current) {
    if (!current.parentFrame()) {
      result.push('main');
    } else {
      let label = 'iframe';
      try {
        const handle = await current.frameElement();
        const identity = await handle.evaluate(element => ({
          id: element.id || '',
          name: element.getAttribute('name') || '',
          testid: element.getAttribute('data-testid') || '',
          src: element.getAttribute('src') || '',
        }));
        await handle.dispose();
        if (identity.id) label = `iframe#${identity.id}`;
        else if (identity.name) label = `iframe[name=${identity.name}]`;
        else if (identity.testid) label = `iframe[data-testid=${identity.testid}]`;
        else if (identity.src) label = `iframe[src=${identity.src.slice(0, 80)}]`;
      } catch (_) {}
      result.push(label);
    }
    current = current.parentFrame();
  }
  return result.reverse();
}

async function catalogPage(page, browserScript, pageIndex) {
  const pageResult = {
    page_index: pageIndex,
    url: page.url(),
    title: '',
    frames: [],
  };
  try { pageResult.title = await page.title(); } catch (_) {}
  for (const frame of page.frames()) {
    let data = { elements: [], error: null };
    try {
      await frame.evaluate(() => {
        window.__PW_HEAL_SCAN_OPTIONS__ = {
          action: 'visible',
          maxCandidates: 300,
          mappingRules: [],
        };
      });
      data = await frame.evaluate(browserScript);
    } catch (error) {
      data = { elements: [], error: String(error.message || error) };
    }
    pageResult.frames.push({
      frame_path: await framePath(frame),
      url: frame.url(),
      elements: data.elements || [],
      error: data.error || null,
    });
  }
  return pageResult;
}

async function writeCatalog(rootPage, testInfo) {
  const rawRoot = rootPage && rootPage[RAW_PAGE] ? rootPage[RAW_PAGE] : rootPage;
  if (!rawRoot) return;
  const browserScript = loadBrowserScript();
  if (!browserScript) {
    console.warn('[walker-fixture] browser_script.js missing; final DOM catalog skipped');
    return;
  }
  let pages = [];
  try { pages = rawRoot.context().pages().filter(page => !page.isClosed()); } catch (_) {}
  if (!pages.length && !rawRoot.isClosed()) pages = [rawRoot];
  const catalog = {
    captured_at: new Date().toISOString(),
    test_title: testInfo.title,
    test_status: testInfo.status || 'unknown',
    test_file: testInfo.file || '',
    pages: [],
  };
  for (let index = 0; index < pages.length; index += 1) {
    catalog.pages.push(await catalogPage(pages[index], browserScript, index + 1));
  }
  const outputDirectory = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outputDirectory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const title = String(testInfo.title || 'test').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 70);
  const outputPath = path.join(outputDirectory, `dom_catalog_insession_${stamp}_${title}.json`);
  fs.writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  console.log(`[walker-fixture] wrote ${path.relative(process.cwd(), outputPath)}`);
}

// Latest healed-run evidence. When a healed spec test heals (passed or
// failed), <framework>/codegen-output/latest-healed-run/ is cleared and then
// holds exactly that test's labelled screenshots - every numbered-candidate
// PNG the healer took, one per try - with its trace and run-info.json. A heal
// that stopped before it could take any labelled screenshot brings Playwright's
// failure screenshot instead, and run-info.json says why it stopped. A test
// without a heal leaves the folder alone.
// Nothing is added to the project: the folder is the framework's own codegen-output
// (see frameworkCodegenOutputDir). Playwright finishes trace.zip only after every fixture has torn down, so the
// copy runs once the test is completely over: when the next test starts in
// this worker, or when the worker exits. HEAL_LATEST_EVIDENCE=false turns it
// off; the screenshots come from the heal evidence, so HEAL_TRACE_EVIDENCE=false
// leaves none to copy.
const LATEST_EVIDENCE_FOLDER = 'latest-healed-run';
const LATEST_EVIDENCE_REPLACE_ATTEMPTS = 25;
const LABELLED_SCREENSHOT_ATTACHMENT = /^heal (\d+) - (.*numbered-candidates\.png)$/i;
let pendingLatestEvidence = null;

// Every test that runs through this fixture can heal: the main spec itself now
// imports it (there is no separate healed copy any more).
function isHealedSpecTest(testInfo) {
  return Boolean(testInfo && testInfo.file);
}

// The framework's codegen-output folder (where the app keeps recorder output). A run the
// app starts gets it as QUALIBRIX_CODEGEN_DIR. A run started by hand from a terminal uses
// fixtures/framework_location.json, which the framework writes whenever it copies these
// files into the project (it is git-ignored: it holds this machine's path). With neither,
// no evidence is kept.
function frameworkCodegenOutputDir() {
  const fromApp = String(process.env.QUALIBRIX_CODEGEN_DIR || '').trim();
  if (fromApp) return path.resolve(fromApp);
  try {
    const location = JSON.parse(fs.readFileSync(path.join(__dirname, 'framework_location.json'), 'utf8'));
    return location && location.codegenOutputDir ? String(location.codegenOutputDir) : null;
  } catch (_) {
    return null;
  }
}

function latestEvidenceDirectory() {
  if (/^(0|false|off|no)$/i.test(String(process.env.HEAL_LATEST_EVIDENCE || '').trim())) return null;
  const override = String(process.env.HEAL_LATEST_EVIDENCE_DIR || '').trim();
  if (override) return path.resolve(override);
  try {
    const codegenOutput = frameworkCodegenOutputDir();
    // Only a framework that exists on this machine; never create one elsewhere.
    if (codegenOutput && fs.statSync(codegenOutput).isDirectory()) {
      return path.join(codegenOutput, LATEST_EVIDENCE_FOLDER);
    }
  } catch (_) {}
  return null;
}

function rememberLatestEvidence(testInfo) {
  try {
    if (!isHealedSpecTest(testInfo) || !latestEvidenceDirectory()) return;
    pendingLatestEvidence = { testInfo, endedAt: new Date().toISOString() };
  } catch (_) {}
}

// Why a heal stopped, in the healer's own terms only. The raw reason is not
// copied: when the model declined, it carries the model's words.
const HEAL_STOP_EXPLANATIONS = {
  HEAL_CAPTURE_INCOMPLETE: 'Part of the page was still cut off by a scrolling panel, so the healer refused to send an incomplete picture.',
  HEAL_DOM_UNSTABLE: 'The page kept changing and never settled long enough to be captured.',
  HEAL_CAPTURE_STALE: 'The page changed while the healer was capturing it.',
  HEAL_CAPTURE_GEOMETRY: 'The page kept changing size or position during the capture.',
  HEAL_CAPTURE_RESTORE: 'The page layout could not be restored after the capture.',
  HEAL_SCAN_FAILED: 'The scan for candidate elements could not finish.',
  HEAL_NO_SUITABLE_TARGET: 'The AI did not pick any element with enough confidence.',
};
// When the AI DID pick, but the healer refused the pick (more exact than the code).
const HEAL_STOP_DETAILS = {
  'exact-name-different': 'The AI picked an element, but the step asks for an exact name (exact: true) and the picked element has a different name, so the healer refused it.',
  'exact-name-ambiguous': 'The AI picked an element whose name is a shortened form of the exact name the step asks for, but more than one element on the page has such a name, so the healer refused to guess.',
  'exact-name-shortened-not-accepted': 'The AI picked an element whose name is a shortened form of the exact name the step asks for; that is accepted only when it is the single such element of the requested kind, which could not be confirmed here.',
};

// Every heal in this test, numbered 1, 2, ... in the order it happened (the
// healer's own counter runs on across tests), with its labelled screenshots
// in the order they were taken and its outcome from its summary.
function healEvidenceOf(testInfo) {
  const attachments = Array.isArray(testInfo.attachments) ? testInfo.attachments : [];
  const healOrder = [];
  const healNumberOf = original => {
    if (!healOrder.includes(original)) healOrder.push(original);
    return healOrder.indexOf(original) + 1;
  };
  const summaries = new Map();
  const shots = [];
  for (const item of attachments) {
    const name = String((item && item.name) || '');
    const healMatch = /^heal (\d+) - /i.exec(name);
    if (!healMatch) continue;
    const heal = healNumberOf(healMatch[1]);
    if (/ - summary$/i.test(name) && item.body) {
      try {
        const summary = JSON.parse(Buffer.from(item.body).toString('utf8'));
        const outcome = summary.outcome || {};
        summaries.set(heal, {
          heal,
          step: summary.step || null,
          healResult: outcome.status || null,
          stopCode: outcome.status === 'healed' ? null : (outcome.code || null),
          stopDetail: outcome.status === 'healed' ? null : (outcome.detail || null),
          // The step's exact name, and the shortened name it was found under.
          renamed: outcome.name_check && outcome.name_check.rule === 'shortened-exact-name'
            ? { from: String(outcome.name_check.exact_name || ''), to: String(outcome.name_check.chosen_name || '') } : null,
          partialPicture: Boolean(summary.capture && summary.capture.partial_picture),
          // Counts only: how many hidden elements the model asked to see, and
          // how many the close-up could show (the close-up is a labelled try).
          closeUps: (Array.isArray(summary.close_up) ? summary.close_up : []).map(look => ({
            askedToSee: Array.isArray(look.asked_to_see) ? look.asked_to_see.length : 0,
            shown: (Array.isArray(look.tiles) ? look.tiles : []).filter(tile => tile.kind === 'hidden' && tile.status === 'shown').length,
          })),
          // Counts only, per pass: what the model got of the requested kind -
          // numbered in the picture, outside the picture (close-up), not shown
          // because the step cannot use them (listed with why), and without any
          // box (counted only). Nothing of that kind is dropped unseen.
          candidates: (Array.isArray(summary.candidate_counts) ? summary.candidate_counts : []).map(count => ({
            pass: count.pass || null,
            numbered: Number(count.numbered) || 0,
            outsidePicture: Number(count.outside_picture) || 0,
            notShown: Number(count.not_shown) || 0,
            noBox: Number(count.no_box) || 0,
          })),
        });
      } catch (_) {}
      continue;
    }
    const shotMatch = LABELLED_SCREENSHOT_ATTACHMENT.exec(name);
    if (!shotMatch || !(item.body || item.path)) continue;
    const tryNumber = shots.filter(shot => shot.heal === heal).length + 1;
    shots.push({ heal, try: tryNumber, file: `heal-${heal}-try-${tryNumber}.png`, shot: shotMatch[2], body: item.body || null, path: item.path || null });
  }
  for (const shot of shots) {
    const summary = summaries.get(shot.heal) || {};
    shot.step = summary.step || null;
    shot.healResult = summary.healResult || null;
  }
  const heals = [...summaries.values()].sort((a, b) => a.heal - b.heal).map(summary => ({
    ...summary,
    labelledScreenshots: shots.filter(shot => shot.heal === summary.heal).length,
    whyItStopped: summary.stopCode
      ? (HEAL_STOP_DETAILS[summary.stopDetail] || HEAL_STOP_EXPLANATIONS[summary.stopCode] || 'See the heal summary in the trace for details.') : null,
  }));
  return { shots, heals };
}

function sleepSync(milliseconds) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds); } catch (_) {}
}

// Moves the staged file into place (or removes the file when there is no
// staged one), retrying while a viewer or OneDrive briefly holds it.
function replaceLatestFile(directory, name, stagedFile) {
  const finalFile = path.join(directory, name);
  for (let attempt = 1; ; attempt += 1) {
    try {
      if (stagedFile) fs.renameSync(stagedFile, finalFile);
      else fs.rmSync(finalFile, { force: true });
      return null;
    } catch (error) {
      if (attempt >= LATEST_EVIDENCE_REPLACE_ATTEMPTS) {
        if (stagedFile) { try { fs.rmSync(stagedFile, { force: true }); } catch (_) {} }
        return `${name} could not be ${stagedFile ? 'replaced' : 'removed'} (${error.code || error.message}); is it open somewhere?`;
      }
      sleepSync(200);
    }
  }
}

// Synchronous, so it also works from the worker's 'exit' event.
function publishLatestEvidence() {
  const evidence = pendingLatestEvidence;
  pendingLatestEvidence = null;
  if (!evidence) return;
  try {
    const { testInfo } = evidence;
    const { shots, heals } = healEvidenceOf(testInfo);
    // A test that did not pass: its failure screenshot is what "latest" must show,
    // heal evidence or not (an earlier heal in the test, or a failing step the
    // healer never tried, used to leave the previous run's pictures in the folder).
    const testFailed = ['failed', 'timedOut', 'interrupted'].includes(String(testInfo.status || ''));
    // No heal in this test and it passed: nothing new comes over, the folder stays as it is.
    if (!shots.length && !heals.length && !testFailed) return;
    const directory = latestEvidenceDirectory();
    if (!directory) return;
    fs.mkdirSync(directory, { recursive: true });
    const stamp = `${process.pid}-${Date.now()}`;
    const staged = {};
    const problems = [];
    const stage = (name, write) => {
      const file = path.join(directory, `${name}.staging-${stamp}`);
      try {
        write(file);
        staged[name] = file;
      } catch (error) {
        problems.push(`${name} could not be saved (${error.code || error.message})`);
        try { fs.rmSync(file, { force: true }); } catch (_) {}
      }
    };
    const existingFile = file => {
      try { return file && fs.statSync(file).isFile() ? file : null; } catch (_) { return null; }
    };
    const attachments = Array.isArray(testInfo.attachments) ? testInfo.attachments : [];
    const lastAttachmentPath = name => attachments.filter(item => item && item.name === name && item.path).map(item => item.path).pop();
    const traceFile = existingFile(lastAttachmentPath('trace')) || existingFile(path.join(testInfo.outputDir || '', 'trace.zip'));
    for (const shot of shots) {
      stage(shot.file, file => (shot.body
        ? fs.writeFileSync(file, Buffer.isBuffer(shot.body) ? shot.body : Buffer.from(shot.body))
        : fs.copyFileSync(shot.path, file)));
    }
    // A heal that stopped before any labelled screenshot - the only heal, or
    // one after others that did take theirs: Playwright's own picture of the
    // page when the test failed (one per open tab).
    const stoppedWithoutPicture = heals.filter(heal => heal.labelledScreenshots === 0 && heal.healResult !== 'healed');
    // Also whenever the test failed: the labelled pictures are from the heals, the
    // failure screenshot is the page where the test finally stopped.
    const failureScreenshots = shots.length && !stoppedWithoutPicture.length && !testFailed ? [] : attachments
      .filter(item => item && item.name === 'screenshot' && existingFile(item.path))
      .map((item, index, all) => ({ source: item.path, file: all.length === 1 ? 'failure-screenshot.png' : `failure-screenshot-${index + 1}.png` }));
    for (const shot of failureScreenshots) stage(shot.file, file => fs.copyFileSync(shot.source, file));
    if (traceFile) stage('trace.zip', file => fs.copyFileSync(traceFile, file));
    // Clear everything the previous test left - its screenshots, trace and
    // info - then move this test's set in.
    // (Types come from the listing itself: a file a viewer holds open cannot
    // always be stat'ed, and it must be reported, not silently kept.)
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.endsWith(`.staging-${stamp}`)) continue;
      const problem = replaceLatestFile(directory, entry.name, null);
      if (problem) problems.push(problem);
    }
    for (const name of Object.keys(staged)) {
      const problem = replaceLatestFile(directory, name, staged[name]);
      if (problem) problems.push(problem);
    }
    const saved = name => Boolean(staged[name]) && !problems.some(item => item.startsWith(`${name} `));
    const root = (testInfo.project && testInfo.project.testDir) || process.cwd();
    const info = {
      spec: path.relative(root, String(testInfo.file || '')).replace(/\\/g, '/'),
      test: testInfo.title,
      browser: (testInfo.project && testInfo.project.name) || null,
      status: testInfo.status || 'unknown',
      retry: testInfo.retry || 0,
      endedAt: evidence.endedAt,
      projectFolder: root,
      heals,
      labelledScreenshots: shots.filter(shot => saved(shot.file)).map(shot => ({
        file: shot.file, heal: shot.heal, try: shot.try, step: shot.step, healResult: shot.healResult, shot: shot.shot,
      })),
      failureScreenshots: failureScreenshots.filter(shot => saved(shot.file)).map(shot => shot.file),
      note: stoppedWithoutPicture.length
        ? (!shots.length
          ? 'The heal stopped before it could take a labelled screenshot, so this is Playwright\'s screenshot of the page when the test failed.'
          : `Heal ${stoppedWithoutPicture.map(heal => heal.heal).join(', ')} stopped before it could take a labelled screenshot; the failure screenshot is Playwright's picture of the page when the test failed.`)
        : (testFailed && !heals.length
          ? 'The test failed at a step the healer did not try to heal (it covers click, fill, type, check, uncheck, selectOption, press, hover and toBeVisible / toBeEnabled / toBeEditable). failure-screenshot is Playwright\'s picture of the page when the test failed.'
          : (testFailed && failureScreenshots.length
            ? 'The test failed after the heals listed here. failure-screenshot is Playwright\'s picture of the page where it failed; the labelled screenshots are from the heals.'
            : null)),
      trace: saved('trace.zip') ? 'trace.zip' : null,
      problems,
    };
    stage('run-info.json', file => fs.writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`, 'utf8'));
    replaceLatestFile(directory, 'run-info.json', staged['run-info.json'] || null);
  } catch (_) {}
}

process.on('exit', publishLatestEvidence);

// Run from a folder without a Playwright config (inside healed\ or regression\,
// say), Playwright uses none at all: 5 s checks, no stability checks, no
// reports. Said once per worker, plainly, instead of being found out later.
let warnedNoConfig = false;
function warnWithoutConfig(testInfo) {
  if (warnedNoConfig) return;
  warnedNoConfig = true;
  let configFile = '';
  try { configFile = String((testInfo.config && testInfo.config.configFile) || ''); } catch (_) {}
  if (configFile) return;
  process.stderr.write(`[visual-heal] No Playwright config was found: this run started in ${process.cwd()}, and Playwright looks for ` +
    'playwright.config.js only in the folder a run starts in. So the project config is not used - no stability checks, its ' +
    'timeouts and reports are off. Run from the project folder (where playwright.config.js is), for example: ' +
    'npx playwright test sanity/<name>.spec.js\n');
}

// Specs that open their own page - `page = await browser.newPage()` in beforeAll, a
// shared page for a serial describe, `browser.newContext()` - never receive the `page`
// fixture, so their page was plain Playwright and nothing on it healed. Pages made
// through `browser` (and through a context made by it) are wrapped the same way.
function healingPageFor(page) {
  let info = null;
  try { info = base.info(); } catch (_) {}
  if (info) {
    publishLatestEvidence();
    beginHealedSpecRun(info.file);
  }
  const wrapped = createHealingPage(page, info, { testIdAttribute: (info && info.project && info.project.use && info.project.use.testIdAttribute) || undefined });
  if (typeof installTransientMemory === 'function') installTransientMemory(page).catch(() => {});
  return wrapped;
}

function healingContextFor(context) {
  return new Proxy(context, {
    get(target, property, receiver) {
      const member = Reflect.get(target, property, receiver);
      if (property === 'newPage' && typeof member === 'function') {
        return async (...args) => healingPageFor(await member.apply(target, args));
      }
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}

function healingBrowserFor(browser) {
  return new Proxy(browser, {
    get(target, property, receiver) {
      const member = Reflect.get(target, property, receiver);
      if (typeof member !== 'function') return member;
      if (property === 'newPage') return async (...args) => healingPageFor(await member.apply(target, args));
      if (property === 'newContext') return async (...args) => healingContextFor(await member.apply(target, args));
      return member.bind(target);
    },
  });
}

// ---- Fresh fake test data for every test ---------------------------------------------
// The fields that carry fake values (FAKER_FIELDS build parameter or faker-fields.json) get
// NEW values from @faker-js/faker before each test, so two tests - or the same test run
// twice - never share one value. The values are replaced in place on the test-data.json
// object the spec imported (the same module instance), only in this worker's memory.
// Does nothing when no faker fields are set or @faker-js/faker is not installed.
const refreshFakerTestData = (() => {
  let faker = null;
  let fakerChecked = false;
  let fieldsCache;

  function fakerFields() {
    if (fieldsCache !== undefined) return fieldsCache;
    let raw = String(process.env.FAKER_FIELDS || '').trim();
    if (!raw) {
      try { raw = fs.readFileSync(path.join(__dirname, '..', 'faker-fields.json'), 'utf8'); } catch (_) { raw = ''; }
    }
    raw = raw.replace(/^\uFEFF/, '').trim();
    const fields = {};
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        for (const name of parsed) if (String(name).trim()) fields[String(name).trim()] = 'fake';
      } else if (parsed && typeof parsed === 'object') {
        for (const [name, mode] of Object.entries(parsed)) {
          if (String(mode).trim().toLowerCase() !== 'normal') fields[name] = String(mode);
        }
      }
    } catch (_) { /* unreadable settings: leave the data alone */ }
    fieldsCache = Object.keys(fields).length ? fields : null;
    return fieldsCache;
  }

  function loadFaker() {
    if (!fakerChecked) {
      fakerChecked = true;
      try { faker = require('@faker-js/faker').faker; } catch (_) { faker = null; }
    }
    return faker;
  }

  function digits(count) {
    return faker.string.numeric({ length: count, allowLeadingZeros: true });
  }

  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  // Replaces every digit by a random one and keeps everything else (letters, dashes,
  // spaces, a leading +91), so the new value has the same format as the old one.
  function maskDigits(text, keepCountryCode, firstDigits) {
    let start = 0;
    if (keepCountryCode && text.charAt(0) === '+') {
      start = 1;
      while (start < text.length && start < 4 && isDigit(text.charAt(start))) start += 1;
    }
    let out = text.slice(0, start);
    let first = true;
    for (let i = start; i < text.length; i += 1) {
      const ch = text.charAt(i);
      if (isDigit(ch)) {
        out += first && firstDigits ? faker.helpers.arrayElement(firstDigits.split('')) : String(faker.number.int({ min: 0, max: 9 }));
        first = false;
      } else {
        out += ch;
      }
    }
    return out;
  }

  function countDigits(text) {
    let total = 0;
    for (const ch of text) if (isDigit(ch)) total += 1;
    return total;
  }

  function nameTokens(name) {
    return String(name || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((token) => token.toLowerCase());
  }

  // 'notes', 'emails', 'cities' count as 'note', 'email', 'city'.
  function has(tokens, needles) {
    const forms = new Set();
    for (const token of tokens) {
      forms.add(token);
      if (token.length > 3 && token.endsWith('s')) forms.add(token.slice(0, -1));
      if (token.length > 4 && token.endsWith('ies')) forms.add(token.slice(0, -3) + 'y');
    }
    return needles.some((needle) => forms.has(needle));
  }

  function numberLike(original) {
    if (typeof original === 'number') {
      const size = Math.max(2, String(Math.trunc(Math.abs(original))).length);
      const whole = faker.number.int({ min: Math.pow(10, size - 1), max: Math.pow(10, size) - 1 });
      return Number.isInteger(original) ? whole : Number((whole + faker.number.float({ min: 0, max: 0.99 })).toFixed(2));
    }
    if (typeof original === 'string' && countDigits(original) > 0) return maskDigits(original, false, '');
    return digits(faker.number.int({ min: 2, max: 8 }));
  }

  function phoneLike(original) {
    if (typeof original === 'number') return Number(faker.helpers.arrayElement(['6', '7', '8', '9']) + digits(9));
    if (typeof original === 'string' && countDigits(original) >= 7) {
      return maskDigits(original, true, (countDigits(original) === 10 || original.indexOf('+91') === 0) ? '6789' : '');
    }
    return faker.phone.number();
  }

  function makeValue(field, original) {
    if (typeof original === 'boolean') return faker.datatype.boolean();
    if (original !== null && typeof original === 'object') return original;

    const tokens = nameTokens(field);
    const text = typeof original === 'string' ? original : '';

    // First: a password usually contains an @, which must not make it look like an email.
    if (has(tokens, ['password', 'pwd', 'passwd', 'pass'])) return faker.internet.password({ length: 10 }) + 'Aa1@';
    if (['username', 'login', 'loginname'].includes(tokens.join(''))) {
      return (faker.internet.username || faker.internet.userName).call(faker.internet);
    }

    if (text.includes('://') || has(tokens, ['url', 'uri', 'link', 'website', 'web', 'domain', 'site', 'homepage', 'page'])) {
      return faker.internet.url();
    }
    if (has(tokens, ['email', 'mail']) || text.includes('@')) return faker.internet.email();
    if (has(tokens, ['postal', 'zip', 'postcode'])) {
      if (typeof original === 'number') return Number(faker.string.numeric({ length: 6, allowLeadingZeros: false }));
      return countDigits(text) > 0 ? maskDigits(text, false, '') : faker.location.zipCode();
    }
    if (has(tokens, ['address', 'street'])) return faker.location.streetAddress();
    if (has(tokens, ['city'])) return faker.location.city();
    if (has(tokens, ['state'])) return faker.location.state();
    if (has(tokens, ['country'])) return faker.location.country();
    if (has(tokens, ['phone', 'mobile', 'tel', 'telephone', 'fax'])) return phoneLike(original);
    if (has(tokens, ['num', 'number', 'qty', 'quantity', 'count', 'amount', 'price', 'total', 'id', 'code', 'otp', 'age'])) {
      return numberLike(original);
    }
    if (has(tokens, ['product'])) return faker.commerce.productName();
    if (has(tokens, ['customer', 'company', 'organization', 'org', 'business', 'vendor'])) return faker.company.name();
    if (has(tokens, ['note', 'comment', 'description', 'desc', 'details', 'remarks'])) return faker.lorem.sentence();
    if (has(tokens, ['title', 'subject', 'label'])) return faker.lorem.words(3);
    if (has(tokens, ['name', 'first', 'last', 'person', 'contact'])) {
      if (has(tokens, ['last', 'surname', 'family']) && !has(tokens, ['first'])) return faker.person.lastName();
      if (has(tokens, ['first', 'given']) && !has(tokens, ['last'])) return faker.person.firstName();
      return faker.person.fullName();
    }
    if (text && countDigits(text) === text.length) return digits(text.length);
    return faker.lorem.word() + digits(3);
  }

  // Never hands back the value it was given.
  function fakeValue(field, original) {
    let value = makeValue(field, original);
    for (let attempt = 0; attempt < 5 && JSON.stringify(value) === JSON.stringify(original); attempt += 1) {
      value = makeValue(field, original);
    }
    return value;
  }

  return function refresh(testInfo) {
    const fields = fakerFields();
    if (!fields || !loadFaker()) return;
    const root = path.join(__dirname, '..');
    const files = [path.join(root, 'test-data.json')];
    if (testInfo && testInfo.file) {
      const dir = path.dirname(testInfo.file);
      const stem = path.basename(testInfo.file).replace(/[.](healed[.])?spec[.][cm]?[jt]s$/, '');
      files.push(path.join(dir, stem + '.test-data.json'));
    }
    for (const file of new Set(files)) {
      let data;
      try { if (!fs.existsSync(file)) continue; data = require(file); } catch (_) { continue; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
      for (const name of Object.keys(fields)) {
        if (Object.prototype.hasOwnProperty.call(data, name)) data[name] = fakeValue(name, data[name]);
      }
    }
  };
})();

exports.test = base.extend({
  // Runs before every test: fresh fake values for the faker fields.
  freshFakerData: [async ({}, use, testInfo) => {
    refreshFakerTestData(testInfo);
    await use();
  }, { auto: true }],
  browser: [async ({ browser }, use) => {
    await use(HEAL_ENABLED ? healingBrowserFor(browser) : browser);
  }, { scope: 'worker' }],
  page: async ({ page, testIdAttribute }, use, testInfo) => {
    // Healing switched off: the plain Playwright page, untouched.
    if (!HEAL_ENABLED) { await use(page); return; }
    // The previous test in this worker is completely over by now.
    publishLatestEvidence();
    warnWithoutConfig(testInfo);
    beginHealedSpecRun(testInfo.file);
    const healingPage = createHealingPage(page, testInfo, { testIdAttribute });
    // Every document of the test remembers what it shows only briefly (a toast,
    // a status message), so a heal after it went can still offer it.
    if (typeof installTransientMemory === 'function') await installTransientMemory(page);
    // This catalog was diagnostic-only and persisted page data after the test.
    // Visual healing performs its own live DOM scan only when recovery is needed.
    await use(healingPage);
    rememberLatestEvidence(testInfo);
  },
});

exports.expect = HEAL_ENABLED ? createHealingExpect(baseExpect) : baseExpect;

