import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const srcTauri = path.join(root, 'src-tauri')
const appDir = path.join(srcTauri, 'target', 'codex', 'FireBudget Codex Test.app')
const contentsDir = path.join(appDir, 'Contents')
const macosDir = path.join(contentsDir, 'MacOS')
const executablePath = path.join(macosDir, 'firebudget-codex-test')
const plistPath = path.join(contentsDir, 'Info.plist')
const debugBinaryPath = path.join(srcTauri, 'target', 'debug', 'firebudget-desktop')

const env = {
  ...process.env,
  FIREBUDGET_ENV: 'dev',
  FIREBUDGET_SERVICE_MODE: 'codex-test',
  VITE_FIREBUDGET_ENV: 'dev',
  VITE_FIREBUDGET_SERVICE_MODE: 'codex-test',
}

const children = new Set()

function spawnChild(command, args, options = {}) {
  const child = spawn(command, args, {
    env,
    stdio: options.stdio ?? 'inherit',
    cwd: options.cwd ?? root,
    shell: false,
  })
  children.add(child)
  child.on('exit', () => children.delete(child))
  child.on('error', (error) => {
    console.error(error)
    process.exitCode = 1
  })
  return child
}

function waitForExit(child) {
  return new Promise((resolve, reject) => {
    child.on('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`${child.spawnfile} exited with signal ${signal}`))
        return
      }
      if (code && code !== 0) {
        reject(new Error(`${child.spawnfile} exited with code ${code}`))
        return
      }
      resolve()
    })
    child.on('error', reject)
  })
}

function waitForViteReady(child) {
  return new Promise((resolve, reject) => {
    let resolved = false
    const timeout = setTimeout(() => {
      if (!resolved) reject(new Error('Timed out waiting for Vite dev server.'))
    }, 20_000)

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      process.stdout.write(text)
      if (!resolved && text.includes('Local:')) {
        resolved = true
        clearTimeout(timeout)
        resolve()
      }
    })
    child.stderr.on('data', (chunk) => process.stderr.write(chunk))
    child.on('exit', (code) => {
      if (!resolved) {
        clearTimeout(timeout)
        reject(new Error(`Vite exited before becoming ready with code ${code ?? 0}.`))
      }
    })
    child.on('error', reject)
  })
}

function writeCodexAppBundle() {
  fs.mkdirSync(macosDir, { recursive: true })
  fs.writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>firebudget-codex-test</string>
  <key>CFBundleIdentifier</key>
  <string>org.firebudget.app.codex-test</string>
  <key>CFBundleName</key>
  <string>FireBudget Codex Test</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>10.13</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`)
  fs.copyFileSync(debugBinaryPath, executablePath)
  fs.chmodSync(executablePath, 0o755)
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill('SIGINT')
  }
  spawnSync('pkill', ['-f', 'firebudget-codex-test'], {
    stdio: 'ignore',
    shell: false,
  })
}

process.on('SIGINT', () => {
  shutdown()
  process.exit(130)
})
process.on('SIGTERM', () => {
  shutdown()
  process.exit(143)
})

console.log('Starting Vite for FireBudget Codex Tauri...')
const vite = spawnChild('npm', ['run', 'dev'], { stdio: ['ignore', 'pipe', 'pipe'] })
await waitForViteReady(vite)

console.log('Building debug Tauri binary...')
await waitForExit(spawnChild('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml']))

writeCodexAppBundle()
console.log(`Opening ${appDir}`)
await waitForExit(spawnChild('open', [
  '--env', 'FIREBUDGET_ENV=dev',
  '--env', 'FIREBUDGET_SERVICE_MODE=codex-test',
  '--env', 'VITE_FIREBUDGET_ENV=dev',
  '--env', 'VITE_FIREBUDGET_SERVICE_MODE=codex-test',
  '-n',
  appDir,
]))
console.log('FireBudget Codex Test is running. Press Ctrl-C to stop the Vite server.')

await new Promise((resolve) => {
  vite.on('exit', resolve)
})
