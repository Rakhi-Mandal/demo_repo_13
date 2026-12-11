// Jenkinsfile for a PRIVATE repository.
//
// Where the credentials go depends on how the job reads this file:
//
//  A) "Pipeline script from SCM" (what the Qualibrix app creates): the credentials belong
//     to the JOB (Configure > Pipeline > Credentials; the app sets them when
//     JENKINS_GIT_CREDENTIALS_ID is set). Jenkins uses them to fetch this file AND to
//     clone the workspace. Leave REPO_URL empty: the 'Checkout' stage then runs
//     'checkout scm', which reuses the job's credentials.
//
//  B) "Pipeline script" (pasted into the job), or this file loaded from a different
//     repository than the code: the job cannot clone the code for you. Fill in
//     REPO_URL, BRANCH and GIT_CREDENTIALS_ID and the 'Checkout' stage clones it with
//     that credentials entry.
//
// GIT_CREDENTIALS_ID is only the ID of an entry stored in Jenkins (Manage Jenkins >
// Credentials): "Username with password" (user + app password / personal access
// token) for an https:// address, or "SSH Username with private key" for an ssh:// or
// git@ address. No password or token is ever written in this file or in a parameter.

pipeline {
  agent any

  options {
    timestamps()
    // The 'Checkout' stage below does the clone, so it can use the credentials.
    skipDefaultCheckout(true)
  }

  parameters {
    choice(
      name: 'EXECUTION_MODE',
      choices: ['suite', 'spec'],
      description: 'suite runs sanity/regression roots; spec runs selected folders or files'
    )
    choice(
      name: 'BROWSER',
      choices: ['chromium', 'msedge', 'firefox', 'webkit'],
      description: 'Playwright project name; one browser per run'
    )
    booleanParam(
      name: 'HEADED',
      defaultValue: false,
      description: 'Run browser in headed mode'
    )
    string(
      name: 'TARGET',
      defaultValue: 'regression',
      description: 'Comma-separated suite folders, nested folders, or spec paths'
    )
    string(
      name: 'PROJECT_ID',
      defaultValue: '',
      description: 'Database project ID used to resolve dynamic test data'
    )
    string(
      name: 'QUALIBRIX_API_URL',
      defaultValue: '',
      description: 'Backend base URL for dynamic test-data preparation'
    )
    string(
      name: 'FAKER_FIELDS',
      defaultValue: '',
      description: 'Test-data fields that get fake values, as JSON (sent by Qualibrix)'
    )
    string(
      name: 'REPO_URL',
      defaultValue: '',
      description: 'Only for an inline pipeline script, or a Jenkinsfile kept apart from the code. Repository address to clone. Leave empty when the job reads this file from the repository (SCM).'
    )
    string(
      name: 'BRANCH',
      defaultValue: 'main',
      description: 'Branch to clone when REPO_URL is set'
    )
    string(
      name: 'GIT_CREDENTIALS_ID',
      defaultValue: '',
      description: 'ID of the Jenkins credentials entry for the private repository, used when REPO_URL is set'
    )
  }

  stages {
    stage('Checkout') {
      steps {
        script {
          def repoUrl = (params.REPO_URL ?: '').trim()
          if (repoUrl) {
            def credentialsId = (params.GIT_CREDENTIALS_ID ?: '').trim()
            if (!credentialsId) {
              echo 'GIT_CREDENTIALS_ID is empty: cloning without credentials, which only works for a public repository.'
            }
            def branch = (params.BRANCH ?: 'main').trim()
            checkout([
              $class: 'GitSCM',
              branches: [[name: "*/${branch}"]],
              userRemoteConfigs: [[url: repoUrl, credentialsId: credentialsId]],
              extensions: [[$class: 'CleanBeforeCheckout']]
            ])
          } else {
            // The job's own repository and credentials.
            checkout scm
          }
        }
      }
    }

    stage('Install') {
      steps {
        script {
          if (isUnix()) {
            sh 'node --version && npm --version && npm ci'
            sh "npx playwright install --with-deps ${params.BROWSER}"
          } else {
            bat 'node --version && npm --version && npm ci'
            bat "npx playwright install ${params.BROWSER}"
          }
        }
      }
    }

    stage('Prepare Dynamic Test Data') {
      steps {
        script {
          // NOTE: the embedded script intentionally contains NO backslashes,
          // so Groovy string escaping cannot alter it.
          writeFile file: '.jenkins/prepare-dynamic-test-data.cjs', text: '''\
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Fake values are generated right here, on the Jenkins agent. Which fields get them
// comes from the FAKER_FIELDS build parameter (sent by Qualibrix when it triggers the
// build) or, when that is empty, from faker-fields.json in the repository.
// Without either, the old way is used: ask the Qualibrix backend at QUALIBRIX_API_URL.

const FIRST_NAMES = ['Aarav', 'Vivaan', 'Aditya', 'Arjun', 'Rohan', 'Karan', 'Rahul', 'Amit', 'Priya', 'Ananya', 'Diya', 'Isha', 'Kavya', 'Neha', 'Pooja', 'Riya', 'Sneha', 'Meera', 'Alex', 'Taylor', 'Jordan', 'Morgan', 'Riley', 'Avery'];
const LAST_NAMES = ['Sharma', 'Verma', 'Patel', 'Gupta', 'Singh', 'Reddy', 'Nair', 'Iyer', 'Mehta', 'Kapoor', 'Joshi', 'Rao', 'Das', 'Bose', 'Khan', 'Anderson', 'Brooks', 'Carter', 'Davis', 'Miller', 'Wilson'];
const WORDS = ['alpha', 'bravo', 'cedar', 'delta', 'ember', 'harbor', 'maple', 'orbit', 'pixel', 'river', 'silver', 'summit', 'terra', 'violet'];
const ADJECTIVES = ['Smart', 'Classic', 'Premium', 'Compact', 'Eco', 'Rapid', 'Prime', 'Urban', 'Royal', 'Fresh'];
const NOUNS = ['Widget', 'Gadget', 'Bundle', 'Pack', 'Kit', 'Module', 'Device', 'Service', 'Plan', 'Suite'];
const COMPANY_SUFFIXES = ['Solutions', 'Systems', 'Labs', 'Industries', 'Technologies', 'Traders', 'Enterprises', 'Networks'];
const STREETS = ['Oak', 'Maple', 'Cedar', 'Park', 'Lake', 'Hill', 'Rose', 'Gandhi', 'Nehru', 'Temple'];
const STREET_TYPES = ['Road', 'Street', 'Avenue', 'Lane', 'Nagar', 'Colony'];
const CITIES = ['Mumbai', 'Pune', 'Delhi', 'Chennai', 'Bengaluru', 'Hyderabad', 'Kolkata', 'Jaipur', 'Ahmedabad', 'Lucknow', 'Kochi', 'Indore'];
const STATES = ['Maharashtra', 'Karnataka', 'Tamil Nadu', 'Telangana', 'Gujarat', 'Rajasthan', 'Kerala', 'West Bengal', 'Uttar Pradesh', 'Madhya Pradesh'];
const COUNTRIES = ['India', 'Canada', 'Germany', 'France', 'Japan', 'Brazil', 'Australia', 'Singapore', 'Norway', 'Mexico'];

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function digits(count) {
  let out = '';
  for (let i = 0; i < count; i += 1) out += String(Math.floor(Math.random() * 10));
  return out;
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function titleCase(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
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
      out += first && firstDigits ? pick(firstDigits.split('')) : String(Math.floor(Math.random() * 10));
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

function fullName() {
  return pick(FIRST_NAMES) + ' ' + pick(LAST_NAMES);
}

function sentence() {
  const count = randomInt(5, 9);
  const words = [];
  for (let i = 0; i < count; i += 1) words.push(pick(WORDS));
  return titleCase(words.join(' ')) + '.';
}

function numberLike(original) {
  if (typeof original === 'number') {
    const size = Math.max(2, String(Math.trunc(Math.abs(original))).length);
    const low = Math.pow(10, size - 1);
    const whole = low + Math.floor(Math.random() * 9 * low);
    return Number.isInteger(original) ? whole : Number((whole + Math.random()).toFixed(2));
  }
  if (typeof original === 'string' && countDigits(original) > 0) return maskDigits(original, false, '');
  return digits(randomInt(2, 8));
}

function phoneLike(original) {
  if (typeof original === 'number') return Number(pick(['6', '7', '8', '9']) + digits(9));
  if (typeof original === 'string' && countDigits(original) >= 7) {
    return maskDigits(original, true, countDigits(original) === 10 ? '6789' : '');
  }
  return '+91 ' + pick(['6', '7', '8', '9']) + digits(4) + ' ' + digits(5);
}

function makeValue(field, original) {
  if (typeof original === 'boolean') return Math.random() < 0.5;
  if (original !== null && typeof original === 'object') return original;

  const tokens = nameTokens(field);
  const text = typeof original === 'string' ? original : '';

  // First: a password usually contains an @, which must not make it look like an email.
  if (has(tokens, ['password', 'pwd', 'passwd', 'pass'])) return titleCase(pick(WORDS)) + '@' + digits(4);
  if (['username', 'login', 'loginname'].includes(tokens.join(''))) {
    return pick(FIRST_NAMES).toLowerCase() + '.' + pick(LAST_NAMES).toLowerCase() + digits(2);
  }

  if (text.includes('://') || has(tokens, ['url', 'uri', 'link', 'website', 'web', 'domain', 'site', 'homepage', 'page'])) {
    return 'https://www.' + pick(WORDS) + digits(3) + '.example.com/';
  }
  if (has(tokens, ['email', 'mail']) || text.includes('@')) {
    return pick(FIRST_NAMES).toLowerCase() + '.' + pick(LAST_NAMES).toLowerCase() + digits(3) + '@example.com';
  }
  if (has(tokens, ['postal', 'zip', 'postcode'])) {
    if (typeof original === 'number') return Number(String(randomInt(1, 9)) + digits(5));
    return countDigits(text) > 0 ? maskDigits(text, false, '') : String(randomInt(1, 9)) + digits(5);
  }
  if (has(tokens, ['address', 'street'])) {
    return randomInt(1, 999) + ' ' + pick(STREETS) + ' ' + pick(STREET_TYPES);
  }
  if (has(tokens, ['city'])) return pick(CITIES);
  if (has(tokens, ['state'])) return pick(STATES);
  if (has(tokens, ['country'])) return pick(COUNTRIES);
  if (has(tokens, ['phone', 'mobile', 'tel', 'telephone', 'fax'])) return phoneLike(original);
  if (has(tokens, ['num', 'number', 'qty', 'quantity', 'count', 'amount', 'price', 'total', 'id', 'code', 'otp', 'age'])) {
    return numberLike(original);
  }
  if (has(tokens, ['product'])) return pick(ADJECTIVES) + ' ' + pick(NOUNS);
  if (has(tokens, ['customer', 'company', 'organization', 'org', 'business', 'vendor'])) {
    return pick(LAST_NAMES) + ' ' + pick(COMPANY_SUFFIXES);
  }
  if (has(tokens, ['note', 'comment', 'description', 'desc', 'details', 'remarks'])) return sentence();
  if (has(tokens, ['title', 'subject', 'label'])) return pick(ADJECTIVES) + ' ' + pick(NOUNS) + ' ' + digits(3);
  if (has(tokens, ['name', 'first', 'last', 'person', 'contact'])) {
    if (has(tokens, ['last', 'surname', 'family']) && !has(tokens, ['first'])) return pick(LAST_NAMES);
    if (has(tokens, ['first', 'given']) && !has(tokens, ['last'])) return pick(FIRST_NAMES);
    return fullName();
  }
  if (text && countDigits(text) === text.length) return digits(text.length);
  return pick(WORDS) + digits(3);
}

// Never hands back the value it was given.
function fakeValue(field, original) {
  let value = makeValue(field, original);
  for (let attempt = 0; attempt < 5 && JSON.stringify(value) === JSON.stringify(original); attempt += 1) {
    value = makeValue(field, original);
  }
  return value;
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

// { field: mode } of the fields that get fake values, or null when nothing was provided.
function readFakerFields() {
  let raw = (process.env.FAKER_FIELDS || '').trim();
  let origin = 'the FAKER_FIELDS build parameter';
  if (!raw) {
    const file = path.join(process.cwd(), 'faker-fields.json');
    if (fs.existsSync(file)) {
      raw = fs.readFileSync(file, 'utf8');
      origin = 'faker-fields.json';
    }
  }
  raw = stripBom(raw).trim();
  if (!raw) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('The faker fields in ' + origin + ' are not valid JSON: ' + error.message);
  }
  const fields = {};
  if (Array.isArray(parsed)) {
    for (const name of parsed) if (String(name).trim()) fields[String(name).trim()] = 'fake';
  } else if (parsed && typeof parsed === 'object') {
    for (const [name, mode] of Object.entries(parsed)) {
      if (String(mode).trim().toLowerCase() !== 'normal') fields[name] = String(mode);
    }
  }
  console.log('Faker fields from ' + origin + ': ' + (Object.keys(fields).join(', ') || '(none)'));
  return fields;
}

async function main() {
  const projectId = process.env.PROJECT_ID || '';
  let apiBase = process.env.QUALIBRIX_API_URL || '';
  while (apiBase.endsWith('/')) apiBase = apiBase.slice(0, -1);

  const localFields = readFakerFields();
  if (localFields !== null && !Object.keys(localFields).length) {
    console.log('No faker fields are selected; the test data is left as it is.');
    return;
  }
  if (localFields === null && (!projectId || !apiBase)) {
    console.log('Dynamic test-data preparation skipped: no faker fields were sent (FAKER_FIELDS / faker-fields.json), and PROJECT_ID or QUALIBRIX_API_URL is missing.');
    return;
  }

  const ignored = new Set([
    '.git', 'node_modules', 'test-results', 'playwright-report',
    'allure-results', 'allure-report', '.jenkins'
  ]);
  const files = [];

  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name)) walk(path.join(directory, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.test-data.json')) {
        files.push(path.join(directory, entry.name));
      }
    }
  }

  walk(process.cwd());

  const rootPayload = path.join(process.cwd(), 'test-data.json');
  if (fs.existsSync(rootPayload)) files.push(rootPayload);

  const endpoint = apiBase + '/api/projects/dynamic-test-data';

  for (const file of [...new Set(files)]) {
    const payload = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    const relative = path.relative(process.cwd(), file);

    if (localFields !== null) {
      // Each file gets its own values, so equal field names never share one.
      const changed = [];
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        for (const name of Object.keys(localFields)) {
          if (Object.prototype.hasOwnProperty.call(payload, name)) {
            payload[name] = fakeValue(name, payload[name]);
            changed.push(name);
          }
        }
      }
      fs.writeFileSync(file, JSON.stringify(payload, null, 2) + os.EOL, 'utf8');
      console.log('Generated fake test data in ' + relative + (changed.length ? ' for: ' + changed.join(', ') : ' (none of the faker fields are in this file)'));
      continue;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, payload })
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      throw new Error('Dynamic test-data API returned HTTP ' + response.status + ' from ' + endpoint + ' for ' + file + (detail ? ': ' + detail : ''));
    }

    const result = await response.json();
    if (!Object.prototype.hasOwnProperty.call(result, 'payload')) {
      throw new Error('Dynamic test-data API response has no payload for ' + file);
    }

    fs.writeFileSync(file, JSON.stringify(result.payload, null, 2) + os.EOL, 'utf8');
    console.log('Applied DB-backed dynamic test data to ' + relative);
  }

  if (!files.length) console.log('No dynamic test-data files found.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
'''
          if (isUnix()) {
            sh 'node .jenkins/prepare-dynamic-test-data.cjs'
          } else {
            bat 'node .jenkins/prepare-dynamic-test-data.cjs'
          }
        }
      }
    }

    stage('Clean Previous Reports') {
      steps {
        script {
          // Removes the previous build's Allure results and reports from a reused
          // workspace, so this build's reports show only this build's tests.
          // allure-results/history is kept: it carries the trend graphs forward.
          // NOTE: the embedded script intentionally contains NO backslashes.
          writeFile file: '.jenkins/clean-previous-reports.cjs', text: '''\
const fs = require('node:fs');

const resultsDir = 'allure-results';
let removed = 0;
if (fs.existsSync(resultsDir)) {
  for (const name of fs.readdirSync(resultsDir)) {
    if (name === 'history') continue;
    fs.rmSync(resultsDir + '/' + name, { recursive: true, force: true });
    removed += 1;
  }
}
for (const folder of ['allure-report', 'playwright-report']) {
  fs.rmSync(folder, { recursive: true, force: true });
}
console.log('Cleared ' + removed + ' old Allure result file(s); kept allure-results/history for trends.');
'''
          if (isUnix()) {
            sh 'node .jenkins/clean-previous-reports.cjs'
          } else {
            bat 'node .jenkins/clean-previous-reports.cjs'
          }
        }
      }
    }

    stage('Run Tests') {
      steps {
        script {
          def targets = (params.TARGET ?: '')
            .split(',')
            .collect { it.trim().replace('\\', '/') }
            .findAll { it }

          def browser = (params.BROWSER ?: '').trim()

          if (!targets) {
            error('TARGET must contain at least one folder or spec path.')
          }

          for (target in targets) {
            if (!target.matches('[A-Za-z0-9_./-]+') ||
                target.split('/').any { it == '..' }) {
              error("Unsupported TARGET path: ${target}")
            }
          }

          if (!(browser in ['chromium', 'msedge', 'firefox', 'webkit'])) {
            error("Unsupported Playwright browser: ${browser}")
          }

          if (params.EXECUTION_MODE == 'suite' &&
              targets.any { !(it in ['sanity', 'regression']) }) {
            error('Suite mode accepts only sanity or regression targets.')
          }

          def targetArgs = targets.collect { "\"${it}\"" }.join(' ')
          def headedArg = params.HEADED ? ' --headed' : ''
          def command = "npx playwright test ${targetArgs} --project=${browser}${headedArg}"

          // withEnv on both platforms: a Windows 'set X=never && ...' keeps the
          // space before && in the value ("never ").
          withEnv(['PLAYWRIGHT_HTML_OPEN=never']) {
            if (isUnix()) {
              sh(label: 'Run selected Playwright tests', script: command)
            } else {
              bat(label: 'Run selected Playwright tests', script: command)
            }
          }
        }
      }
    }
  }

  post {
    always {
      archiveArtifacts(
        artifacts: 'test-results/**,playwright-report/**,allure-results/**,allure-report/**',
        allowEmptyArchive: true
      )

      // The Run summary as plain HTML (counts, charts, per-module and per-spec tables,
      // failures). It has no script, style or stylesheet, so it shows under Jenkins's
      // DEFAULT security policy, which blocks all three.
      publishHTML([
        reportDir: 'allure-report',
        reportFiles: 'run-summary.html',
        reportName: 'Qualibrix Run Summary',
        keepAll: true,
        alwaysLinkToLastBuild: true,
        allowMissing: true
      ])

      // The full Qualibrix Allure report (Run summary menu page, modules, healed-locator
      // blocks, executor). It is built with scripts, so it stays blank until Jenkins
      // allows them (Resource Root URL or a relaxed policy).
      publishHTML([
        reportDir: 'allure-report',
        reportFiles: 'index.html',
        reportName: 'Allure Report (Qualibrix)',
        keepAll: true,
        alwaysLinkToLastBuild: true,
        allowMissing: true
      ])

      publishHTML([
        reportDir: 'playwright-report',
        reportFiles: 'index.html',
        reportName: 'Playwright HTML Report',
        keepAll: true,
        alwaysLinkToLastBuild: true,
        allowMissing: true
      ])

      // The Jenkins Allure plugin builds its report from allure-results. This writes
      // the Qualibrix customizations into that folder first: module / spec-file
      // labels (Suites and Behaviors tabs), healed-locator blocks and tags, and the
      // run + per-module counts as "Qualibrix.*" lines in the Environment panel.
      // Lines already in environment.properties are kept, and it is safe to run again.
      // In the plugin's report this gives: Environment = a link to the "Qualibrix Run
      // Summary" page above plus the run and per-module counts; Categories = failures
      // per module (QUALIBRIX_MODULE_CATEGORIES=off keeps Allure's own categories only).
      script {
        def customize = 'node fixtures/allure_html_reporter.js --customize-results allure-results'
        if (isUnix()) {
          sh(script: customize, returnStatus: true)
        } else {
          bat(script: customize, returnStatus: true)
        }
      }

      // The Jenkins Allure plugin's own report (needs the Allure commandline tool
      // on the agent), now with the customizations written above.
      allure([
        includeProperties: false,
        jdk: '',
        results: [[path: 'allure-results']]
      ])
    }
  }
}
