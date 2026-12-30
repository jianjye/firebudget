// Generates src-tauri/resources/licenses/THIRD_PARTY_NPM.txt for production npm dependencies.
// Exits non-zero when a package uses a license outside the accepted list (keep in sync with
// src-tauri/about.toml).
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'src-tauri/resources/licenses/THIRD_PARTY_NPM.txt')

const ACCEPTED = new Set([
  'MIT', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'BSD-2-Clause', 'BSD-3-Clause',
  'ISC', 'Zlib', 'Unicode-3.0', 'Unicode-DFS-2016', 'CC0-1.0', 'BSL-1.0', 'Unlicense', 'MPL-2.0', 'CDLA-Permissive-2.0', '0BSD',
])
// Licenses that require no attribution. The bundle ships JavaScript, so Zlib and BSL-1.0 (whose
// exemptions cover only compiled object code) still count as attribution-required here.
const NO_ATTRIBUTION = new Set(['0BSD', 'Unlicense', 'CC0-1.0'])
const SKIPPED = (id) => id.startsWith('firebudget-desktop@') || id.startsWith('@fontsource')
const LICENSE_FILE = /^(licen[cs]e|copying)(\.[a-z]+)?$/i
const NOTICE_FILE = /^notice(\.[a-z]+)?$/i

// A package can be omitted when every AND clause offers a no-attribution OR option.
function needsNoAttribution(expression) {
  const cleaned = String(expression).replace(/[()*]/g, ' ').trim()
  if (!cleaned) return false
  return cleaned.split(/\s+AND\s+/).every((clause) =>
    clause.split(/\s+OR\s+/).some((option) => NO_ATTRIBUTION.has(option.trim())),
  )
}

// An SPDX expression is acceptable when every AND clause has at least one accepted OR option.
function isAccepted(expression) {
  const cleaned = String(expression).replace(/[()*]/g, ' ').trim()
  if (!cleaned) return false
  return cleaned.split(/\s+AND\s+/).every((clause) =>
    clause.split(/\s+OR\s+/).some((option) => ACCEPTED.has(option.trim())),
  )
}

const raw = execFileSync(
  join(root, 'node_modules/.bin/license-checker-rseidelsohn'),
  ['--production', '--json', '--start', '.'],
  { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
)
const packages = JSON.parse(raw)

const offenders = []
let omitted = 0
const seen = new Set()
const sections = []
for (const id of Object.keys(packages).sort()) {
  if (SKIPPED(id)) continue
  const info = packages[id]
  const license = Array.isArray(info.licenses) ? info.licenses.join(' AND ') : String(info.licenses)
  if (!isAccepted(license)) {
    offenders.push(`${id}: ${license}`)
    continue
  }
  if (needsNoAttribution(license)) {
    omitted += 1
    continue
  }
  let text = ''
  if (info.licenseFile && existsSync(info.licenseFile) && LICENSE_FILE.test(basename(info.licenseFile))) {
    text = readFileSync(info.licenseFile, 'utf8').trim()
  }
  if (!text) text = `${license}${info.repository ? ` - ${info.repository}` : ''}`
  const pkgDir = info.path || (info.licenseFile ? dirname(info.licenseFile) : null)
  if (pkgDir && existsSync(pkgDir)) {
    for (const entry of readdirSync(pkgDir).sort()) {
      if (!NOTICE_FILE.test(entry)) continue
      const noticeText = readFileSync(join(pkgDir, entry), 'utf8').trim()
      if (noticeText) text += `\n\n--- NOTICE ---\n\n${noticeText}`
    }
  }
  // Name only: versions aren't required for attribution and would advertise exact builds.
  const name = id.slice(0, id.lastIndexOf('@'))
  if (seen.has(name)) continue
  seen.add(name)
  sections.push(`${name}\nLicense: ${license}\n\n${text}`)
}

if (offenders.length > 0) {
  console.error('Unaccepted npm licenses found:')
  for (const line of offenders) console.error(`  ${line}`)
  process.exit(1)
}

const separator = `\n\n${'-'.repeat(72)}\n\n`
writeFileSync(
  outFile,
  `JavaScript packages used by FireBudget\n======================================\n\n${sections.join(separator)}\n`,
)
console.log(`Wrote ${sections.length} packages to ${outFile} (${omitted} no-attribution packages omitted)`)
