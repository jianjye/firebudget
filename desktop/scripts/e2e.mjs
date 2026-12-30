// Real-app end-to-end runner: Vite (Codex Test env) + a debug Tauri build with
// the embedded WebDriver server + WebdriverIO. Every run gets a throwaway root
// directory (e2e/wdio.conf.ts gives each spec its own data dir inside it) and
// never touches the production keychain or real data.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const root = process.cwd()
const targetDir = path.join(root, 'src-tauri', 'target', 'e2e')
const builtBinary = path.join(targetDir, 'debug', 'firebudget-desktop')
// A distinct executable name keeps WKWebView storage (localStorage) apart from
// `npm run dev:tauri`, which runs the same crate as `firebudget-desktop`.
const appBinary = path.join(targetDir, 'debug', 'firebudget-e2e')
const keepData = process.env.FIREBUDGET_E2E_KEEP_DATA === '1'
const skipBuild = process.argv.includes('--skip-build')
const wdioArgs = process.argv.slice(2).filter((arg) => arg !== '--skip-build')

const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebudget-e2e-'))

const env = {
  ...process.env,
  FIREBUDGET_ENV: 'dev',
  FIREBUDGET_SERVICE_MODE: 'codex-test',
  VITE_FIREBUDGET_ENV: 'dev',
  VITE_FIREBUDGET_SERVICE_MODE: 'codex-test',
  FIREBUDGET_E2E_RUN_DIR: runDir,
  FIREBUDGET_E2E_APP: appBinary,
}
// e2e/wdio.conf.ts sets these per spec; never inherit them from the shell.
delete env.FIREBUDGET_TEST_DATA_DIR
delete env.FIREBUDGET_TEST_FILE_PICKS

let vite = null

function cleanup() {
  if (vite && vite.exitCode === null) vite.kill('SIGTERM')
  spawnSync('pkill', ['-f', appBinary], { stdio: 'ignore' })
  if (keepData) {
    console.log(`Kept e2e data directories under: ${runDir}`)
  } else {
    fs.rmSync(runDir, { recursive: true, force: true })
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', () => reject(new Error(
      `Port ${port} is in use. Stop the other Vite/Tauri dev server; the debug build loads its UI from http://localhost:${port}.`,
    )))
    server.listen(port, '127.0.0.1', () => server.close(resolve))
  })
}

function startVite() {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['run', 'dev', '--', '--logLevel', 'warn'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    vite = child
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for Vite.')), 30_000)
    const poll = setInterval(async () => {
      try {
        const response = await fetch('http://localhost:1420/')
        if (response.ok) {
          clearTimeout(timeout)
          clearInterval(poll)
          resolve()
        }
      } catch {
        // not up yet
      }
    }, 250)
    child.stderr.on('data', (chunk) => process.stderr.write(chunk))
    child.on('exit', (code) => {
      clearTimeout(timeout)
      clearInterval(poll)
      reject(new Error(`Vite exited early with code ${code ?? 0}.`))
    })
  })
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanup()
    process.exit(130)
  })
}

let status = 1
try {
  await assertPortFree(1420)
  await assertPortFree(4445)

  if (!skipBuild) {
    console.log('Building debug app with the e2e WebDriver server...')
    if (run('cargo', [
      'build',
      '--manifest-path', 'src-tauri/Cargo.toml',
      '--features', 'e2e-webdriver',
      '--target-dir', targetDir,
    ]) !== 0) throw new Error('cargo build failed.')
  }
  fs.copyFileSync(builtBinary, appBinary)
  fs.chmodSync(appBinary, 0o755)

  console.log('Starting Vite (Codex Test)...')
  await startVite()

  console.log(`Running WebdriverIO against ${appBinary} (data under: ${runDir})`)
  status = run(path.join(root, 'node_modules', '.bin', 'wdio'), ['run', 'e2e/wdio.conf.ts', ...wdioArgs])
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
} finally {
  cleanup()
}
process.exit(status)
