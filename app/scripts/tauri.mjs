import { spawn } from 'node:child_process'
import path from 'node:path'

const rawArgs = process.argv.slice(2)
const args = [...rawArgs]
const subcommand = args[0]
const firebudgetEnvironment = subcommand === 'dev' ? 'dev' : 'production'

if (subcommand === 'dev' && !args.includes('--config') && !args.includes('-c')) {
  args.splice(1, 0, '--config', 'src-tauri/tauri.dev.conf.json')
}

const command = path.resolve(
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tauri.cmd' : 'tauri',
)

const child = spawn(command, args, {
  env: {
    ...process.env,
    FIREBUDGET_ENV: firebudgetEnvironment,
    VITE_FIREBUDGET_ENV: firebudgetEnvironment,
  },
  stdio: 'inherit',
  shell: false,
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }

  process.exit(code ?? 0)
})

child.on('error', (error) => {
  console.error(error)
  process.exit(1)
})
