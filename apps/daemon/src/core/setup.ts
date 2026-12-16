// What a new installation settles before its first Agent: a model to think with, and where the
// commands its Agents run are run. Until both are said, the API answers only the Setup routes
// (`lib/middleware-auth.ts`) and the web UI shows the first-run page.
//
// Where commands run is never assumed for a new home: on this computer they can reach whatever
// its owner can, so the owner says so, or picks Docker. The answer is stored, and cannot be
// cleared afterwards (`asked` in services.ts): the fallback a missing value would take is the
// host. Two answers given without the question are stored when the daemon starts
// (`keepWhereCommandsRun`): the one in its environment, and the one a home from before 0.69.0
// lived with.

import { hasUsableModel } from './availableModels.ts'
import type { BazilionDb } from './db/client.ts'
import { openConfig } from './repos/config.ts'
import { findFieldByEnvVar } from './services.ts'

/** The setting that says where commands run: `off` (this computer) or `docker`. */
export const COMMANDS_SETTING = 'BAZILION_BASH_SANDBOX'

export interface SetupState {
  /** A provider is switched on with a model Agents may use. */
  model: boolean
  /** Where commands run has been said: stored, set in the daemon's environment, or lived with. */
  commands: boolean
}

function hasAgents(db: BazilionDb): boolean {
  return db.raw.query<{ ok: number }, []>('SELECT 1 AS ok FROM agents LIMIT 1').get() !== null
}

/** The places the setting can name. */
function places(): string[] {
  const input = findFieldByEnvVar(COMMANDS_SETTING)?.input
  return input?.type === 'choice' ? input.options.map((option) => option.value) : []
}

function saysWhereCommandsRun(db: BazilionDb, env: NodeJS.ProcessEnv): boolean {
  // A value in the environment that names no place is no answer: every command is refused
  // while it is there, and nothing must be made that would run on the host once it is gone.
  const named = env[COMMANDS_SETTING]?.trim()
  if (named && places().includes(named)) return true
  if (openConfig(db).get(COMMANDS_SETTING)?.trim()) return true
  // A home from before the question, until its first start has stored what it lived with.
  return hasAgents(db)
}

/**
 * When the daemon starts: store an answer that was given without the question, so that it
 * cannot go away. `environment`: the daemon's environment names a place, and a later start
 * without it must not fall back to the host. `before`: on the first start of 0.69.0 or later
 * (`upgrade`), a home that has Agents and nothing stored, as every home from before the
 * question, whose commands have run on this computer. Returns which one it stored, with the
 * place, or null.
 */
export function keepWhereCommandsRun(
  db: BazilionDb,
  options: { upgrade: boolean; env?: NodeJS.ProcessEnv },
): { from: 'environment' | 'before'; place: string } | null {
  const config = openConfig(db)
  if (config.get(COMMANDS_SETTING)?.trim()) return null
  const named = (options.env ?? process.env)[COMMANDS_SETTING]?.trim()
  if (named) {
    // A value that is no place stops every command already; there is nothing to keep.
    if (!places().includes(named)) return null
    config.set(COMMANDS_SETTING, named)
    return { from: 'environment', place: named }
  }
  if (!options.upgrade || !hasAgents(db)) return null
  const input = findFieldByEnvVar(COMMANDS_SETTING)?.input
  const place = input?.type === 'choice' ? input.default : 'off'
  config.set(COMMANDS_SETTING, place)
  return { from: 'before', place }
}

/** `env` is the daemon's own environment, which wins over what is stored. */
export function setupState(db: BazilionDb, env: NodeJS.ProcessEnv = process.env): SetupState {
  return { model: hasUsableModel(db), commands: saysWhereCommandsRun(db, env) }
}

export function isSetupComplete(db: BazilionDb, env: NodeJS.ProcessEnv = process.env): boolean {
  const { model, commands } = setupState(db, env)
  return model && commands
}

/** What is still missing, for someone at a terminal; null when nothing is. */
export function setupMissing(state: SetupState): string | null {
  if (!state.model) {
    return 'connect a model provider first: bazilion provider connect <provider>, or the first-run page of the web UI'
  }
  if (!state.commands) {
    const host =
      '`bazilion config set BAZILION_BASH_SANDBOX off` (on this computer, as you, with nothing ' +
      'isolated)'
    // Docker is not offered there (services.ts).
    if (!places().includes('docker')) {
      return `say where Agents run commands first: ${host}, or answer on the first-run page of the web UI`
    }
    return (
      'say where Agents run commands first: `bazilion config set BAZILION_BASH_SANDBOX docker` ' +
      `(a fresh container without network for every command) or ${host}, or answer ` +
      'on the first-run page of the web UI'
    )
  }
  return null
}
