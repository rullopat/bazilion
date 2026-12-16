#!/usr/bin/env node
// A stand-in npm registry for the update checks (scripts/install-check.sh, e2e): it answers for
// one package from package files on disk, and passes every other request on to the real
// registry, so that npm still finds the dependencies.
//
//   node scripts/release-registry.mjs <port> <package.tgz>...      (port 0: any free one)
//
// The newest of the given files is `latest`. Run Bazilion with
// `npm_config_registry=http://127.0.0.1:<port>` and both its check for a newer release and the
// npm that installs it ask here. POST /latest/<version> changes which release is the latest.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { gunzipSync } from 'node:zlib'

const UPSTREAM = 'https://registry.npmjs.org'
const [port, ...files] = process.argv.slice(2)
if (!port || files.length === 0) {
  console.error('usage: release-registry.mjs <port> <package.tgz>...')
  process.exit(2)
}

/**
 * The files of a package file, by name. npm packs a plain (ustar) tar, read here rather than by a
 * `tar` command, which is not the same everywhere: Git for Windows' takes `D:\…` for a host.
 */
function filesOf(bytes) {
  const tar = gunzipSync(bytes)
  const found = new Map()
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (from, to) =>
      header
        .subarray(from, to)
        .toString('utf8')
        .replace(/\0[\s\S]*$/, '')
    const size = Number.parseInt(field(124, 136).trim() || '0', 8)
    const prefix = field(257, 262) === 'ustar' ? field(345, 500) : ''
    const path = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)
    if (['0', ''].includes(field(156, 157)))
      found.set(path, tar.subarray(at + 512, at + 512 + size))
    at += 512 + Math.ceil(size / 512) * 512
  }
  return found
}

const releases = new Map()
let name = ''
for (const file of files) {
  const bytes = readFileSync(file)
  const contents = filesOf(bytes)
  const packageJson = contents.get('package/package.json')
  if (!packageJson) throw new Error(`${file} has no package/package.json`)
  const manifest = JSON.parse(packageJson.toString('utf8'))
  // The registry says whether a package carries a shrinkwrap, and npm installs from it only then.
  const hasShrinkwrap = contents.has('package/npm-shrinkwrap.json')
  name ||= manifest.name
  if (manifest.name !== name) throw new Error(`${file} is ${manifest.name}, not ${name}`)
  releases.set(manifest.version, { manifest, bytes, hasShrinkwrap })
}

const numbers = (version) => version.split('.').map(Number)
const newer = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
let latest = [...releases.keys()].sort(newer).at(-1)

let origin = `http://127.0.0.1:${port}`
const tarball = (version) => `/${name}/-/${name}-${version}.tgz`
function published(version) {
  const { manifest, bytes, hasShrinkwrap } = releases.get(version)
  return {
    ...manifest,
    _hasShrinkwrap: hasShrinkwrap,
    dist: {
      tarball: `${origin}${tarball(version)}`,
      shasum: createHash('sha1').update(bytes).digest('hex'),
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    },
  }
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', origin).pathname
  try {
    if (req.method === 'POST' && path.startsWith('/latest/')) {
      const version = path.slice('/latest/'.length)
      if (!releases.has(version)) return json(res, 404, { error: `no release ${version}` })
      latest = version
      return json(res, 200, { latest })
    }
    if (path === `/${name}`) {
      return json(res, 200, {
        name,
        'dist-tags': { latest },
        versions: Object.fromEntries([...releases.keys()].map((v) => [v, published(v)])),
      })
    }
    if (path === `/${name}/latest`) return json(res, 200, published(latest))
    for (const [version, { bytes }] of releases) {
      if (path === tarball(version)) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        return res.end(bytes)
      }
    }
    // Everything else is the real registry's to answer.
    const upstream = await fetch(`${UPSTREAM}${req.url}`, {
      headers: { accept: req.headers.accept ?? '*/*' },
    })
    const headers = {}
    for (const key of ['content-type', 'etag', 'last-modified', 'cache-control']) {
      const value = upstream.headers.get(key)
      if (value) headers[key] = value
    }
    res.writeHead(upstream.status, headers)
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res)
    else res.end()
  } catch (error) {
    json(res, 502, { error: String(error) })
  }
})
server.listen(Number(port), '127.0.0.1', () => {
  origin = `http://127.0.0.1:${server.address().port}`
  console.log(`release registry for ${name} (latest ${latest}) at ${origin}`)
})
