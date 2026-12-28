#!/usr/bin/env node
// Which checks of macOS and Windows a change needs. The Mac's checks (mac.yml) and Windows'
// installer and packed CLI (ci.yml) run only when something they are about has changed; Windows'
// unit tests run on every pull request, whatever this says.
//
//   node scripts/platform-checks.mjs <base commit>     what differs between it and HEAD
//   node scripts/platform-checks.mjs --release         what differs from the last release
//   node scripts/platform-checks.mjs --all             everything
//
// A file counts for a system when it is one of those listed here, or when it names the system in
// its code, before the change or after it: so a new file that treats a Mac apart counts without
// being listed. A change of the dependencies, of the build or of CI counts for both, and so does
// a base that cannot be read. Prints why, and writes `mac` and `windows` to $GITHUB_OUTPUT.

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** What changes the installed package, or how it is made and checked, on any system. */
const BOTH = [
  /^\.github\/(actions\/|workflows\/(ci|mac|mac-again)\.yml$)/,
  /^(pnpm-lock|pnpm-workspace)\.yaml$/,
  /^(package\.json|mise\.toml|\.npmrc|vitest\.(config|setup|global-setup)\.ts)$/,
  /^apps\/cli\/(tsup\.config\.ts|package\.json|npm-shrinkwrap\.json)$/,
  // Installing, updating and the processes Bazilion starts and ends.
  /^apps\/cli\/src\/(update|hand-off|sign-in|web-server|paths)\.ts$/,
  /^apps\/cli\/src\/commands\/(dashboard|serve|open|update|uninstall)\.ts$/,
  /^apps\/daemon\/src\/lib\/(process-tree|daemon-liveness|update)\.ts$/,
  /^apps\/daemon\/src\/core\/(paths|home-path)\.ts$/,
  /^apps\/daemon\/src\/runtime\/worker\/spawn\.ts$/,
  /^scripts\/(pack-smoke|installed-tree|platform-checks|release-registry|repack-release|shrinkwrap)\./,
]
const MAC = [/^scripts\/(install|install-check|app-icon)\.sh$/, /^apps\/cli\/assets\//]
const WINDOWS = [/\.ps1$/]

/** Code, whose words are looked at; not the browser tests, which neither system runs here. */
const CODE = /^(apps|packages|scripts)\/.*\.(ts|tsx|mts|js|mjs|cjs|sh)$/
/** A test alone changes nothing that is installed, and Windows' unit tests run anyway. */
const TEST = /\/test\/|\.test\.ts$/
const NAMES_MAC = /darwin|launchctl|LaunchAgents|\bmacOS\b/
const NAMES_WINDOWS = /win32|taskkill|powershell|\bWindows\b|\bWINDOWS\b/

/** The two files a version bump writes, which alone is no change of the package. */
const VERSIONED = /^apps\/cli\/(package|npm-shrinkwrap)\.json$/

/** A package file without the package's own version. */
function withoutVersion(text) {
  const json = JSON.parse(text)
  delete json.version
  if (json.packages?.['']) delete json.packages[''].version
  return JSON.stringify(json)
}

/**
 * Why each system's checks are needed: the files that count for it.
 * @param {string[]} files the changed files
 * @param {(file: string) => { before: string | null, after: string | null }} read a file's text on
 *   each side of the change, null where it is not there
 */
export function platformChecks(files, read) {
  const mac = []
  const windows = []
  for (const file of files) {
    const { before, after } = read(file)
    const bumpOnly =
      VERSIONED.test(file) &&
      before !== null &&
      after !== null &&
      withoutVersion(before) === withoutVersion(after)
    if (bumpOnly) continue
    const both = BOTH.some((path) => path.test(file))
    const code = CODE.test(file) ? `${before ?? ''}\n${after ?? ''}` : ''
    if (both || MAC.some((path) => path.test(file)) || NAMES_MAC.test(code)) mac.push(file)
    const windowsCode = !TEST.test(file) && NAMES_WINDOWS.test(code)
    if (both || WINDOWS.some((path) => path.test(file)) || windowsCode) windows.push(file)
  }
  return { mac, windows }
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: 'pipe' })

function textAt(commit, file) {
  try {
    return git('show', `${commit}:${file}`)
  } catch {
    return null
  }
}

function needed(argument) {
  const all = (why) => ({ mac: [why], windows: [why] })
  if (argument === '--all') return all('asked for')
  try {
    const base =
      argument === '--release'
        ? git('describe', '--tags', '--match', 'bazilion@*', '--abbrev=0', 'HEAD').trim()
        : argument
    // Without following renames, so that a file moved away counts by what it was.
    const files = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD')
      .split('\0')
      .filter(Boolean)
    console.log(`${files.length} files differ from ${base}`)
    return platformChecks(files, (file) => ({
      before: textAt(base, file),
      after: textAt('HEAD', file),
    }))
  } catch (error) {
    return all(`what changed cannot be read: ${String(error.stderr || error.message).trim()}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argument = process.argv[2]
  if (!argument) {
    console.error('usage: node scripts/platform-checks.mjs <base commit> | --release | --all')
    process.exit(2)
  }
  for (const [system, why] of Object.entries(needed(argument))) {
    console.log(`${system}: ${why.length > 0 ? `yes\n  ${why.join('\n  ')}` : 'no'}`)
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `${system}=${why.length > 0}\n`)
  }
}
