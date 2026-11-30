// What a new installation settles before its first Agent: a model to think with, and where the
// commands its Agents run are run. Until both are said, the API answers only the Setup routes
// (`lib/middleware-auth.ts`) and the web UI shows the first-run page.
//
// Where commands run is never assumed for a new home: on this computer they can reach whatever
// its owner can, so the owner says so, or picks Docker. A home that already has Agents made its
// choice before it was asked for (it has been running commands under the setting's default), and
// goes on as it is.

import { hasUsableModel } from './availableModels.ts'
import type { BazilionDb } from './db/client.ts'
import { openConfig } from './repos/config.ts'

/** The setting that says where commands run: `off` (this computer) or `docker`. */
export const COMMANDS_SETTING = 'BAZILION_BASH_SANDBOX'

export interface SetupState {
  /** A provider is switched on with a model Agents may use. */
  model: boolean
  /** Where commands run has been said: stored, set in the daemon's environment, or lived with. */
  commands: boolean
}

function saysWhereCommandsRun(db: BazilionDb, env: NodeJS.ProcessEnv): boolean {
  if (env[COMMANDS_SETTING]?.trim()) return true
  if (openConfig(db).get(COMMANDS_SETTING)?.trim()) return true
  return db.raw.query<{ ok: number }, []>('SELECT 1 AS ok FROM agents LIMIT 1').get() !== null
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
