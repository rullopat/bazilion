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

function saysWhereCommandsRun(db: BazilionDb, env: NodeJS.ProcessEnv): boolean {
  if (env[COMMANDS_SETTING]?.trim()) return true
  if (openConfig(db).get(COMMANDS_SETTING)?.trim()) return true
  // Agents are made only after the answer, and a start stores it for a home from before the
  // question: this holds between the two.
  return hasAgents(db)
}

/**
 * When the daemon starts: store an answer that was given without the question, so that it
 * cannot go away. `environment`: the daemon's environment names a place, and a later start
 * without it must not fall back to the host. `before`: the home has Agents and nothing stored,
 * as every home from before 0.69.0, whose commands have run on this computer. Returns which
 * one it stored, with the place, or null.
 */
export function keepWhereCommandsRun(
  db: BazilionDb,
  env: NodeJS.ProcessEnv = process.env,
): { from: 'environment' | 'before'; place: string } | null {
  const config = openConfig(db)
  if (config.get(COMMANDS_SETTING)?.trim()) return null
  const input = findFieldByEnvVar(COMMANDS_SETTING)?.input
  const places = input?.type === 'choice' ? input.options.map((option) => option.value) : []
  const named = env[COMMANDS_SETTING]?.trim()
  if (named) {
    // A value that is no place stops every command already; there is nothing to keep.
    if (!places.includes(named)) return null
    config.set(COMMANDS_SETTING, named)
    return { from: 'environment', place: named }
  }
  if (!hasAgents(db)) return null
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
    return (
      'say where Agents run commands first: `bazilion config set BAZILION_BASH_SANDBOX docker` ' +
      '(a fresh container without network for every command) or `bazilion config set ' +
      'BAZILION_BASH_SANDBOX off` (on this computer, as you, with nothing isolated), or answer ' +
      'on the first-run page of the web UI'
    )
  }
  return null
}
