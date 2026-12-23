import { lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import type { BazilionDb } from '../core/index.ts'
import * as results from '../core/repos/results.ts'
import { deliveryFolderPrefix } from '../runtime/tools/deliver-file.ts'
import { MAX_PICTURE_BYTES } from '../runtime/tools/pictures.ts'
import type { PublishResultArgs, ResultHost } from '../runtime/worker/ipc-protocol.ts'

/**
 * The copy a worker's deliver_file made, as it made it: a regular file alone in a folder of its
 * own directly in `incomingDir`. Only such a file is saved, by moving it: a path the Agent could
 * still change, or a link, would be read as it is when it is saved.
 */
export function deliveredCopy(file: unknown, incomingDir: string): string {
  const said = 'deliver_file saves the copy its own tool made'
  if (typeof file !== 'string') throw new Error(said)
  try {
    const real = realpathSync(file)
    const folder = dirname(real)
    if (
      !lstatSync(file).isFile() ||
      dirname(folder) !== realpathSync(incomingDir) ||
      !lstatSync(folder).isDirectory() ||
      !lstatSync(real).isFile()
    )
      throw new Error(said)
    return real
  } catch {
    throw new Error(said)
  }
}

/**
 * Remove what a turn's worker left among the copies it made for deliver_file: the folders it
 * made, which start with its PID. A worker ended while it copied removed nothing itself, and a
 * video is large. Never throws.
 */
export function removeDeliveriesLeftBy(pid: number, incomingDir: string): void {
  let names: string[]
  try {
    names = readdirSync(incomingDir)
  } catch {
    // No delivery was ever made here.
    return
  }
  for (const name of names) {
    if (!name.startsWith(deliveryFolderPrefix(pid))) continue
    try {
      rmSync(join(incomingDir, name), { recursive: true, force: true })
    } catch {
      // What could not be removed now goes when the daemon next starts.
    }
  }
}

/** deliver_file in the daemon: the turn fixes the Agent, Team and conversation; the worker names only its tool call. */
export function createResultHost(
  db: BazilionDb,
  agent: ResolvedAgent,
  conversationId: string,
  signal: AbortSignal,
  incomingDir: string,
): ResultHost {
  return {
    async publish(input: PublishResultArgs) {
      signal.throwIfAborted()
      const file = deliveredCopy(input?.file, incomingDir)
      const saved = await results.publishFile(db, {
        teamId: agent.team.id,
        agentId: agent.agent.id,
        conversationId: conversationId,
        toolCallId: input.toolCallId,
        name: input.name,
        mimeType: input.mimeType,
        file,
      })
      return { resultId: saved.id }
    },
    async show(resultId: string) {
      const saved = typeof resultId === 'string' ? results.get(db, resultId) : null
      if (!saved || saved.agentId !== agent.agent.id)
        throw new Error(`deliver_file: you have no saved result ${resultId}`)
      return { result: { resultId: saved.id }, name: saved.name, mimeType: saved.mimeType }
    },
    async read(resultId: string) {
      const saved = typeof resultId === 'string' ? results.get(db, resultId) : null
      if (!saved || saved.agentId !== agent.agent.id)
        throw new Error(`you have no saved result ${resultId}`)
      // Read whole for a picture to look at: a video of gigabytes is no picture.
      if (saved.byteLength > MAX_PICTURE_BYTES)
        throw new Error(`result ${resultId} is larger than a picture a model takes`)
      return {
        name: saved.name,
        mimeType: saved.mimeType,
        data: results.read(db, saved.id).toString('base64'),
      }
    },
  }
}
