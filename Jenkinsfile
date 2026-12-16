pipeline {
  agent any

  options {
    timestamps()
  }

  parameters {
    choice(
      name: 'BROWSER',
      choices: ['chromium', 'msedge', 'firefox', 'webkit'],
      description: 'Playwright project name'
    )
    booleanParam(
      name: 'HEADED',
      defaultValue: false,
      description: 'Headed mode (agent must have a display)'
    )
    string(
      name: 'TARGET',
      defaultValue: 'regression',
      description: 'Folder or spec: regression, sanity, regression/rfp, regression/estimates, regression/opportunity, regression/product-item, regression/customer, or a .spec.js path'
    )
    string(
      name: 'WORKERS',
      defaultValue: '4',
      description: 'Playwright workers (4 = same as local parallel)'
    )
    string(
      name: 'PROJECT_ID',
      defaultValue: '',
      description: 'Qualibrix project id (sent by Qualibrix). The faker fields saved for this project are read from the Qualibrix database.'
    )
    string(
      name: 'QUALIBRIX_API_URL',
      defaultValue: '',
      description: 'Address of the Qualibrix backend that Jenkins can reach (sent by Qualibrix), e.g. https://qualibrix.example.com'
    )
    string(
      name: 'FAKER_FIELDS',
      defaultValue: '',
      description: 'Test-data fields that get fake values, as JSON (sent by Qualibrix)'
    )
  }

  environment {
    CI = 'true'
    HEADLESS = "${params.HEADED ? 'false' : 'true'}"
    PLAYWRIGHT_NO_COPY_PROMPT = '1'
  }

  stages {
    stage('Install') {
      steps {
        script {
          dir(projectRoot()) {
            runCmd('npm ci')
            if (isUnix()) {
              sh "npx playwright install --with-deps ${installBrowser()}"
            } else {
              powershell "npx playwright install ${installBrowser()}"
            }
          }
        }
      }
    }

    stage('Prepare Test Data') {
      steps {
        script {
          dir(projectRoot()) {
            // The Qualibrix backend generates the fake values (Faker) for the fields saved for this
            // project in its database. This stage only sends each test-data file to it and writes the
            // answer back. NOTE: the embedded script intentionally contains NO backslashes.
            writeFile file: '.qualibrix/prepare-test-data.cjs', text: '''\
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Fake values are generated right here, on the Jenkins agent, with @faker-js/faker. Which fields get them
// comes from the FAKER_FIELDS build parameter (sent by Qualibrix when it triggers the
// build) or, when that is empty, from faker-fields.json in the repository.
// Without either, the old way is used: ask the Qualibrix backend at QUALIBRIX_API_URL.

// Values come from the real @faker-js/faker library. If the project does not have it,
// it is installed on the Jenkins agent (npm install --no-save) the first time it is needed.
let faker = null;

function loadFaker() {
  try {
    return require('@faker-js/faker').faker;
  } catch (first) {
    console.log('@faker-js/faker is not installed; installing it for this build...');
    require('node:child_process').execSync('npm install --no-save --no-audit --no-fund @faker-js/faker@9', { stdio: 'inherit' });
    return require('@faker-js/faker').faker;
  }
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

  if (localFields !== null) faker = loadFaker();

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
            runCmd('node .qualibrix/prepare-test-data.cjs')
          }
        }
      }
    }

    stage('Run Tests') {
      steps {
        script {
          dir(projectRoot()) {
            if (isUnix()) {
              sh 'rm -f data/session-data.json data/session-data-w*.json'
            } else {
              powershell 'Remove-Item -Force -ErrorAction SilentlyContinue data/session-data.json, data/session-data-w*.json'
            }
            def target = (params.TARGET ?: 'regression').trim()
            if (!target) {
              target = 'regression'
            }
            echo "Running Playwright: TARGET=${target} BROWSER=${params.BROWSER} WORKERS=${params.WORKERS} HEADED=${params.HEADED}"
            def headedArg = params.HEADED ? ' --headed' : ''
            def workers = Math.max(1, (params.WORKERS ?: '4').toInteger())
            runCmd("npx playwright test \"${target}\" --project=${params.BROWSER} --workers=${workers}${headedArg}")
          }
        }
      }
    }
  }

  post {
    always {
      script {
        dir(projectRoot()) {
          archiveArtifacts artifacts: 'test-results/**, playwright-report/**, allure-results/**, allure-report/**', allowEmptyArchive: true
          try {
            allure([
              includeProperties: false,
              jdk: '',
              results: [[path: 'allure-results']]
            ])
          } catch (ignored) {
            echo 'Allure plugin not installed; HTML report still archived'
          }
          try {
            publishHTML([
              reportDir: 'playwright-report',
              reportFiles: 'index.html',
              reportName: 'Playwright HTML Report',
              keepAll: true,
              alwaysLinkToLastBuild: true,
              allowMissing: true
            ])
          } catch (ignored) {
            echo 'HTML Publisher plugin not installed; report is in artifacts'
          }
        }
      }
    }
  }
}

def projectRoot() {
  fileExists('package.json') ? '.' : 'Project1'
}

def installBrowser() {
  params.BROWSER == 'msedge' ? 'msedge' : params.BROWSER
}

def runCmd(cmd) {
  if (isUnix()) {
    sh cmd
  } else {
    powershell cmd
  }
}
