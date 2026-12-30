import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { TauriCapabilities, TauriServiceOptions } from '@wdio/tauri-service'

// Run through `npm run test:e2e` (scripts/e2e.mjs), which builds the app with
// the `e2e-webdriver` feature, starts Vite in Codex Test mode, and sets
// FIREBUDGET_E2E_APP plus a throwaway FIREBUDGET_E2E_RUN_DIR.
const appBinary = process.env.FIREBUDGET_E2E_APP
const runDir = process.env.FIREBUDGET_E2E_RUN_DIR
if (!appBinary || !runDir || process.env.FIREBUDGET_SERVICE_MODE !== 'codex-test') {
  throw new Error('Run the e2e suite with `npm run test:e2e`.')
}

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EMBEDDED_PORT = 4445

// A spec queues files for the Codex Test file picker with one header line,
// paths relative to desktop/, handed out in order, one per file dialog:
//   // @e2e-file-picks fixtures/ynab/Plan.tsv fixtures/ynab/Register.tsv
function filePicksFor(specFile: string) {
  const match = fs.readFileSync(specFile, 'utf8').match(/^\/\/ @e2e-file-picks (.+)$/m)
  if (!match) return []
  return match[1].trim().split(/\s+/).map((relative) => {
    const absolute = path.join(desktopDir, relative)
    if (!fs.existsSync(absolute)) throw new Error(`${path.basename(specFile)}: missing file pick ${relative}`)
    return absolute
  })
}

async function embeddedServerUp() {
  try {
    return (await fetch(`http://127.0.0.1:${EMBEDDED_PORT}/status`, { signal: AbortSignal.timeout(1_000) })).ok
  } catch {
    return false
  }
}

function appRunning() {
  return spawnSync('pgrep', ['-f', appBinary!], { stdio: 'ignore' }).status === 0
}

// Stops the app and waits until the process is gone and its WebDriver port is
// closed. A busy app that merely doesn't answer /status isn't "stopped".
async function stopApp() {
  for (const signal of ['TERM', 'KILL']) {
    spawnSync('pkill', [`-${signal}`, '-f', appBinary!], { stdio: 'ignore' })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (!appRunning() && !(await embeddedServerUp())) return
      await sleep(250)
    }
  }
  throw new Error('The e2e app did not stop between specs.')
}

// APP_STATE_STORAGE_KEY for VITE_FIREBUDGET_ENV=dev, which scripts/e2e.mjs sets.
const APP_STATE_KEY = 'firebudget-dev-app-state'

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['./specs/**/*.e2e.ts'],
  // One app instance at a time: specs share the embedded server port.
  maxInstances: 1,
  capabilities: [{
    browserName: 'tauri',
    'tauri:options': {
      application: appBinary,
    },
  } satisfies TauriCapabilities as WebdriverIO.Capabilities],
  services: [['@wdio/tauri-service', {
    driverProvider: 'embedded',
    captureBackendLogs: true,
    backendLogLevel: 'warn',
  } satisfies TauriServiceOptions]],
  logLevel: 'warn',
  waitforTimeout: 15_000,
  strictSelectors: false,
  // Runs before the service's onPrepare, which launches the app once for the
  // whole run. That first launch gets an empty dir; every spec restarts it.
  onPrepare() {
    process.env.FIREBUDGET_TEST_DATA_DIR = fs.mkdtempSync(path.join(runDir, 'launch-'))
    delete process.env.FIREBUDGET_TEST_FILE_PICKS
  },
  // Per-spec isolation. WDIO runs config hooks before service hooks, so this
  // stops the app and points the env at a fresh data dir and the spec's own
  // picker queue; the service's onWorkerStart then finds the embedded server
  // down and relaunches the app with this launcher process's env.
  // If any step fails, the spec must not run on the previous spec's app or
  // data: WDIO logs hook errors and starts the worker anyway, so the error is
  // handed to the worker, where e2e/setup-guard.ts fails the spec with it.
  async onWorkerStart(_cid, _caps, specs) {
    delete process.env.FIREBUDGET_E2E_SPEC_SETUP_ERROR
    const specFile = fileURLToPath(specs[0])
    try {
      const picks = filePicksFor(specFile)
      await stopApp()
      process.env.FIREBUDGET_TEST_DATA_DIR = fs.mkdtempSync(
        path.join(runDir, `${path.basename(specFile, '.e2e.ts')}-`),
      )
      process.env.FIREBUDGET_TEST_FILE_PICKS = picks.join(path.delimiter)
    } catch (error) {
      process.env.FIREBUDGET_TEST_DATA_DIR = fs.mkdtempSync(path.join(runDir, 'setup-failed-'))
      process.env.FIREBUDGET_TEST_FILE_PICKS = ''
      process.env.FIREBUDGET_E2E_SPEC_SETUP_ERROR = error instanceof Error ? error.message : String(error)
      throw error
    }
  },
  // WDIO only logs errors from this hook, so failures are handed to
  // e2e/setup-guard.ts (same worker process, runs next) to fail the spec.
  async before() {
    try {
      // Without the optional @wdio/tauri-plugin bridge, the service probes window
      // focus over IPC before every find/click and waits out a 5s timeout each time.
      // FireBudget has one window, so pin the session to it explicitly instead.
      await browser.switchToWindow(await browser.getWindowHandle())
      // WKWebView storage outlives the data dir (it's keyed by the binary), so the
      // persisted app state (active budget, month) would leak between specs.
      // The running page can re-persist its in-memory state between the clear and
      // the reload, so confirm no active budget survived.
      for (let attempt = 0; ; attempt += 1) {
        await browser.execute(() => localStorage.clear())
        await browser.refresh()
        const persisted = await browser.execute((key) => localStorage.getItem(key), APP_STATE_KEY)
        if (!persisted || !JSON.parse(persisted).state?.activeLedgerId) break
        if (attempt === 2) throw new Error('Persisted app state survived clearing localStorage.')
      }
    } catch (error) {
      process.env.FIREBUDGET_E2E_SPEC_SETUP_ERROR ??= error instanceof Error ? error.message : String(error)
      throw error
    }
  },
  // Failures leave a screenshot and the page state in e2e/.failures/
  // (gitignored). Visibility tells a frozen (hidden, throttled) page apart
  // from a real UI problem.
  async afterTest(test, _context, { passed }) {
    if (passed) return
    const dir = path.join(desktopDir, 'e2e', '.failures')
    fs.mkdirSync(dir, { recursive: true })
    const base = path.join(dir, `${test.parent} - ${test.title}`.replace(/[/\\:]/g, '_'))
    await browser.saveScreenshot(`${base}.png`)
    const state = await browser.execute(() => ({
      url: location.href,
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
    }))
    fs.writeFileSync(`${base}.json`, `${JSON.stringify(state, null, 2)}\n`)
    console.warn(`Failure state: ${JSON.stringify(state)}`)
  },
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    require: [path.join(desktopDir, 'e2e', 'setup-guard.ts')],
    timeout: 120_000,
  },
}
