import { createHash } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { BackupStatus } from '@bazilion/api-types'
import { Decrypter, Encrypter } from 'age-encryption'
import { defineCommand } from 'citty'
import { extract, list } from 'tar'
import {
  type HomeSchema,
  readHomeSchema,
  type SchemaObject,
  shippedSchema,
} from '../../../daemon/src/core/db/schema.ts'
import { assertDaemonStopped } from '../../../daemon/src/lib/daemon-liveness.ts'
import { readAuthFile } from '../auth-file.ts'
import { ApiClientError, createClient, loadClientConfig } from '../client.ts'
import { jsonFlag, printJson, terminalSafe } from '../command-helpers.ts'
import { canonicalPath, resolveCliPaths } from '../paths.ts'
import { assertBazilionHome } from './uninstall.ts'

const createCmd = defineCommand({
  meta: { name: 'create', description: 'Download a backup of the Bazilion home' },
  args: {
    output: {
      type: 'positional',
      required: false,
      description: 'Output file (default: bazilion-backup-<date>.tar.gz, plus .age when encrypted)',
    },
    recipient: { type: 'string', description: 'Encrypt the backup to this age recipient (age1…)' },
  },
  async run({ args }) {
    const date = new Date().toISOString().slice(0, 10)
    const suffix = args.recipient ? '.tar.gz.age' : '.tar.gz'
    const output = canonicalPath(args.output ?? `bazilion-backup-${date}${suffix}`)
    if (existsSync(output)) throw new Error(`refusing to overwrite ${output}`)
    const home = resolveCliPaths().home
    const fromHome = relative(home, output)
    if (fromHome !== '..' && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome)) {
      throw new Error(`write the backup outside the Bazilion home (${home})`)
    }
    // Set up first, so a mistyped recipient fails before the download starts.
    const encrypter = new Encrypter()
    if (args.recipient) encrypter.addRecipient(args.recipient)
    else console.warn('warning: this backup is not encrypted and contains every stored credential')

    const cfg = loadClientConfig()
    const res = await fetch(`${cfg.serverUrl}/api/backup`, {
      headers: { authorization: `Bearer ${cfg.token}`, origin: cfg.serverUrl },
    })
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(`backup failed: ${body.error ?? res.statusText}`)
    }
    const partial = `${output}.partial`
    // Created here or not at all: never write into, or follow, a file that is already there.
    const fd = openSync(partial, 'wx', 0o600)
    try {
      const [archive, check] = res.body.tee()
      const written = args.recipient ? await encrypter.encrypt(archive) : archive
      await Promise.all([
        pipeline(Readable.fromWeb(written), createWriteStream(partial, { fd })),
        // A response cut short can still end cleanly: read the archive through to its end.
        pipeline(Readable.fromWeb(check), list({ strict: true })),
      ])
      renameSync(partial, output)
    } finally {
      rmSync(partial, { force: true })
    }
    console.log(`backup written to ${output}`)
  },
})

const AGE_HEADER = Buffer.from('age-encryption.org/v1\n')

function isAgeEncrypted(file: string): boolean {
  const header = Buffer.alloc(AGE_HEADER.length)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, header, 0, header.length, 0)
  } finally {
    closeSync(fd)
  }
  return header.equals(AGE_HEADER)
}

async function decrypt(file: string, output: string, identityFile: string): Promise<void> {
  const decrypter = new Decrypter()
  const identities = readFileSync(identityFile, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('AGE-SECRET-KEY-'))
  if (identities.length === 0) throw new Error(`no AGE-SECRET-KEY in ${identityFile}`)
  for (const identity of identities) decrypter.addIdentity(identity)
  try {
    const plain = await decrypter.decrypt(
      Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>,
    )
    await pipeline(Readable.fromWeb(plain), createWriteStream(output, { mode: 0o600 }))
  } catch {
    throw new Error('could not decrypt the backup: wrong identity, or the file is damaged')
  }
}

/**
 * Refuse what restore must not write: paths leaving the home, special files, a path twice, an
 * entry below a symbolic link, and a hard link to anything but a file before it in the archive.
 * A symbolic link is restored as the link it was, wherever it points (a Python environment's
 * interpreter, a linked Team): restore never writes through one. The rest of the archive, its
 * database included, is trusted: restore only backups you trust.
 */
async function checkArchive(file: string): Promise<void> {
  // Collect first: an error thrown while tar is still reading would escape as a crash.
  const raw: Array<{ path: string; type: string; linkpath: string }> = []
  await list({
    file,
    strict: true,
    onReadEntry: (entry) =>
      raw.push({ path: entry.path, type: entry.type, linkpath: entry.linkpath ?? '' }),
  })
  const entries: Array<{ path: string; type: string }> = []
  const seen = new Set<string>()
  const files = new Set<string>()
  // A Mac's disk takes `TEAMS/A` for `teams/a`, and so does another's unicode normalization: a
  // link is compared as the disk would find it, so nothing can be placed through it by spelling.
  const fold = (path: string) => path.normalize('NFC').toLowerCase()
  const links = new Set<string>()
  const folded = new Map<string, string>()
  const pathOf = (raw: string) => {
    const segments = raw.split('/').filter((segment) => segment && segment !== '.')
    if (raw.startsWith('/') || segments.includes('..')) {
      throw new Error(`backup contains an unsafe path: ${raw}`)
    }
    return segments.join('/')
  }
  for (const entry of raw) {
    const path = pathOf(entry.path)
    if (!['File', 'Directory', 'SymbolicLink', 'Link'].includes(entry.type)) {
      throw new Error(`backup contains an unsupported ${entry.type} entry: ${path}`)
    }
    // A second entry at a path could put a link where a file was checked, or the other way.
    if (seen.has(path)) throw new Error(`backup contains ${path} twice`)
    seen.add(path)
    // The same, spelled otherwise, where a link is one of them.
    const same = folded.get(fold(path))
    if (same !== undefined && (entry.type === 'SymbolicLink' || links.has(fold(same)))) {
      throw new Error(`backup contains ${path} twice`)
    }
    folded.set(fold(path), path)
    if (entry.type === 'SymbolicLink') links.add(fold(path))
    if (entry.type === 'File') files.add(path)
    // A hard link names a file of the archive, extracted before it, and nothing outside.
    if (entry.type === 'Link') {
      const target = posix.isAbsolute(entry.linkpath) ? null : pathOf(entry.linkpath)
      if (target === null || !files.has(target)) {
        throw new Error(`backup contains a hard link to a file it does not hold: ${path}`)
      }
    }
    entries.push({ path, type: entry.type })
  }
  for (const { path } of entries) {
    const segments = path.split('/')
    for (let i = 1; i < segments.length; i++) {
      if (links.has(fold(segments.slice(0, i).join('/')))) {
        throw new Error(`backup places ${path} below a symbolic link`)
      }
    }
  }
  for (const required of ['bazilion.db', 'auth.json']) {
    if (!entries.some((entry) => entry.path === required && entry.type === 'File')) {
      throw new Error(`backup is missing ${required}`)
    }
  }
}

/**
 * The restored home must open on this release: intact, matching auth.json, and with this
 * release's schema or an older one, which the daemon upgrades when it starts.
 */
function checkDatabase(home: string): Extract<HomeSchema, { kind: 'known' }> {
  const token = readAuthFile(join(home, 'auth.json')).token
  // Opened read-write only so that closing it removes the -wal/-shm files a WAL database makes.
  const db = new DatabaseSync(join(home, 'bazilion.db'))
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get()
    if (integrity?.integrity_check !== 'ok') throw new Error('the database is damaged')
    const userVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    const schema = readHomeSchema(
      (query) => db.prepare(query).all() as unknown as SchemaObject[],
      userVersion,
    )
    if (schema.kind === 'newer') {
      throw new Error('the backup comes from a newer release; restore it with that release')
    }
    if (schema.kind !== 'known') {
      throw new Error('the database schema is not one this release can open or upgrade')
    }
    // web_tokens has had these columns in every schema version so far.
    const bootstrap = db
      .prepare(
        "SELECT 1 FROM web_tokens WHERE token_hash = ? AND kind = 'bootstrap' AND revoked_at IS NULL",
      )
      .get(createHash('sha256').update(token).digest('hex'))
    if (!bootstrap) throw new Error('auth.json does not match the database')
    return schema
  } catch (error) {
    throw new Error(`backup database is unusable: ${(error as Error).message}`)
  } finally {
    db.close()
  }
}

/** Swap the staged home in; the current home stays in place until the new one is. */
export function installRestoredHome(staged: string, home: string): void {
  if (!existsSync(home)) {
    renameSync(staged, home)
    return
  }
  const previous = `${home}.pre-restore-${Date.now()}`
  console.log(`moving the current home aside to ${previous}`)
  renameSync(home, previous)
  try {
    renameSync(staged, home)
  } catch (error) {
    renameSync(previous, home)
    throw error
  }
  try {
    rmSync(previous, { recursive: true, force: true })
  } catch {
    console.warn(`warning: could not delete the previous home at ${previous}; remove it by hand`)
  }
}

const restoreCmd = defineCommand({
  meta: {
    name: 'restore',
    description: 'Restore a backup into the Bazilion home (stop the daemon first)',
  },
  args: {
    file: { type: 'positional', required: true, description: 'Backup file (.tar.gz or .age)' },
    home: { type: 'string', description: 'Restore into this home instead of BAZILION_HOME' },
    force: { type: 'boolean', description: 'Replace a non-empty home, deleting its current data' },
    identity: { type: 'string', description: 'age identity file of an encrypted backup' },
  },
  async run({ args }) {
    const file = resolve(args.file)
    if (!existsSync(file)) throw new Error(`backup file not found: ${file}`)
    const home = resolveCliPaths(args.home).home
    if (home === parse(home).root) throw new Error('refusing to restore over the filesystem root')
    assertDaemonStopped(home)
    if (existsSync(home) && readdirSync(home).length > 0) {
      if (!args.force) {
        throw new Error(`${home} is not empty; pass --force to replace it (its data is deleted)`)
      }
      // --force replaces a Bazilion home, never a folder named by mistake.
      assertBazilionHome(canonicalPath(home), 'restore over')
    }

    mkdirSync(dirname(home), { recursive: true })
    let older = false
    const staging = mkdtempSync(join(dirname(home), '.bazilion-restore-'))
    try {
      // Check and extract a private copy, so the archive cannot change between the two.
      const archive = join(staging, 'backup.tar.gz')
      if (isAgeEncrypted(file)) {
        if (!args.identity) throw new Error('this backup is encrypted; pass --identity <file>')
        await decrypt(file, archive, args.identity)
      } else {
        copyFileSync(file, archive)
      }
      await checkArchive(archive)
      const staged = join(staging, 'home')
      mkdirSync(staged, { mode: 0o700 })
      // preservePaths keeps a linked Team's absolute target; checkArchive refused unsafe entries.
      await extract({ file: archive, cwd: staged, strict: true, preservePaths: true })
      // Owner-only, whatever modes the archive carried.
      chmodSync(staged, 0o700)
      for (const name of ['auth.json', 'bazilion.db']) chmodSync(join(staged, name), 0o600)
      const schema = checkDatabase(staged)
      older = schema.version < shippedSchema().migrations.length
      // Again: a daemon may have started on the home while the archive was checked.
      assertDaemonStopped(home)
      installRestoredHome(staged, home)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    console.log(`restored ${file} to ${home}`)
    if (older)
      console.log('the backup comes from an older release: the daemon upgrades it on start')
    console.log('start Bazilion with: bazilion dashboard (or the Bazilion app)')
  },
})

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

/** A time as the archives are named: UTC, to the minute. */
function utc(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

const EVERY: Record<BackupStatus['schedule'], string> = {
  off: 'off',
  daily: 'every day',
  weekly: 'every week',
}

/** What `bazilion backup status` prints: the schedule, its folder and what is in it. */
export function backupStatusLines(status: BackupStatus, now: number = Date.now()): string[] {
  const on = status.schedule !== 'off'
  const [last] = status.archives
  const lines = [
    `schedule:   ${EVERY[status.schedule]}`,
    `folder:     ${status.dir ?? 'none named (BAZILION_BACKUP_DIR)'}`,
  ]
  if (on || status.dir !== null) {
    lines.push(
      `keeps:      the ${status.keep} newest`,
      `encrypted:  ${
        status.encrypted
          ? 'yes, to the age recipient in BAZILION_BACKUP_RECIPIENT'
          : 'no: each archive holds every stored credential'
      }`,
      `last:       ${last ? `${last.file}  ${size(last.bytes)}  ${utc(last.at)}` : 'none yet'}`,
    )
  }
  if (status.running) lines.push('next:       being written now')
  else if (status.nextAt !== null)
    lines.push(`next:       ${status.nextAt <= now ? 'due now' : utc(status.nextAt)}`)
  if (status.archives.length > 1) {
    const total = status.archives.reduce((sum, archive) => sum + archive.bytes, 0)
    lines.push(`archives:   ${status.archives.length} (${size(total)})`)
  }
  if (status.failure) {
    lines.push(
      // The reason names the file tar failed on, and an Agent names the files of its Team:
      // what would drive the terminal is shown, not sent.
      `failed:     ${utc(status.failure.at)}: ${terminalSafe(status.failure.message)}`,
      '            It is tried again by itself.',
    )
  }
  if (!on) {
    lines.push(
      '',
      'Bazilion makes no backup by itself. To have one made every day:',
      '  bazilion config set BAZILION_BACKUP_DIR <a folder outside the Bazilion home>',
      '  bazilion config set BAZILION_BACKUP_SCHEDULE daily',
    )
  }
  return lines
}

const statusCmd = defineCommand({
  meta: {
    name: 'status',
    description: 'The backups Bazilion makes by itself: the schedule, the folder, the last one',
  },
  args: { json: jsonFlag },
  async run({ args }) {
    const status = await createClient()
      .get<BackupStatus>('/api/backup/status')
      .catch((error) => {
        // A daemon from before 0.71.0 has the download only.
        if (error instanceof ApiClientError && error.status === 404)
          throw new Error(
            'this Bazilion makes no backups by itself: its daemon is older than 0.71.0',
          )
        throw error
      })
    if (args.json) printJson(status)
    else for (const line of backupStatusLines(status)) console.log(line)
  },
})

export const backupCommand = defineCommand({
  meta: { name: 'backup', description: 'Back up and restore the Bazilion home' },
  subCommands: { create: createCmd, restore: restoreCmd, status: statusCmd },
})
