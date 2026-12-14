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

const apiUrl = (process.env.QUALIBRIX_API_URL || '').trim().replace(/[/]+$/, '');
const projectId = (process.env.PROJECT_ID || '').trim();

if (!apiUrl || !projectId) {
  console.log('QUALIBRIX_API_URL / PROJECT_ID are not set; the test data is left as it is.');
  process.exit(0);
}

const skip = new Set(['.git', 'node_modules', 'test-results', 'playwright-report', 'allure-results', 'allure-report', '.qualibrix']);
const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skip.has(entry.name)) walk(path.join(dir, entry.name));
    } else if (entry.name.endsWith('.test-data.json')) {
      files.push(path.join(dir, entry.name));
    }
  }
})(process.cwd());
if (fs.existsSync('test-data.json')) files.push(path.resolve('test-data.json'));

async function main() {
  for (const file of new Set(files)) {
    const text = fs.readFileSync(file, 'utf8');
    const payload = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);
    const response = await fetch(apiUrl + '/api/projects/dynamic-test-data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, payload }),
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      throw new Error('HTTP ' + response.status + ' from ' + apiUrl + '/api/projects/dynamic-test-data (project ' + projectId + ') for ' + file + (detail ? ': ' + detail : ' (empty reply: this address may not be the Qualibrix backend)'));
    }
    const result = await response.json();
    if (!result || typeof result.payload !== 'object') throw new Error('No payload in the answer for ' + file);
    fs.writeFileSync(file, JSON.stringify(result.payload, null, 2) + os.EOL);
    console.log('Fake data applied to ' + path.relative(process.cwd(), file) + ' for: ' + (Object.keys(result.dynamicFields || {}).join(', ') || '(no faker fields saved)'));
  }
  if (!files.length) console.log('No test-data files found.');
}

main().catch((error) => {
  console.error('Fake test data could not be generated: ' + error.message);
  process.exit(1);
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
