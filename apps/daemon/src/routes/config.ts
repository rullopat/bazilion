// /api/config/*: model providers (state, connect, test, disconnect, models), what Agents think
// and draw with, the tools and their settings, and config/secret writes.

import type {
  ConnectProviderRequest,
  ProviderCatalogRequest,
  ProviderConfigResponse,
  ServiceFieldState,
  SetFieldsRequest,
  SetFieldsResponse,
  SetModelWindowRequest,
  SetProviderEnabledResponse,
  SetProviderModelsRequest,
  SystemSettingsResponse,
} from '@bazilion/api-types'
import { type BazilionDb, findFieldByEnvVar, openConfig, teamRepo } from '../core/index.ts'
import type { ServiceField } from '../core/services.ts'
import { BACKUP_SETTINGS, backupSettingProblems } from '../lib/backup-settings.ts'
import { chromeExtensionStatus } from '../lib/browser/extension-link.ts'
import { getCtx } from '../lib/ctx.ts'
import { memorySettingsChanged } from '../lib/memory/service.ts'
import { MEMORY_SETTINGS } from '../lib/memory/settings.ts'
import {
  addProviderModels,
  connectProvider,
  disconnectProvider,
  discoverLocalProviders,
  forgetChecksFor,
  modelsOverview,
  providerCatalog,
  providerEntries,
  requireProvider,
  setModelWindow,
  setProviderEnabled,
  setProviderModels,
  testProvider,
} from '../lib/provider-setup.ts'
import { PUBLIC_ORIGIN_SETTING, publicOriginRefusal } from '../lib/public-origin.ts'
import { backupSettingsChanged } from '../lib/scheduled-backup.ts'
import {
  cannotBeCleared,
  fieldStates,
  normalizeSetting,
  readStoredSettings,
  writeSetting,
} from '../lib/setting-fields.ts'
import { systemSettings, toolsOverview } from '../lib/tools-overview.ts'
import { jsonBody, newRouter } from './http.ts'

export const configRouter = newRouter()

// Bazilion's extension for Chrome: where it is, and whether a Chrome with it is connected.
configRouter.get('/chrome-extension', (c) => c.json(chromeExtensionStatus(getCtx().paths.home)))

// ─── Providers ───────────────────────────────────────────────────────────

// Every provider with its state. Nothing here asks a provider anything, so the page opens at
// once whatever a local server is doing.
configRouter.get('/providers', (c) =>
  c.json({ providers: providerEntries(getCtx()) } satisfies ProviderConfigResponse),
)

// Model servers answering at their usual addresses on this machine.
configRouter.get('/providers/local', async (c) => c.json(await discoverLocalProviders(getCtx())))

// A provider's chat models: the bundled catalog with its facts, plus the provider's own list.
configRouter.get('/providers/:name/catalog', async (c) =>
  c.json(await providerCatalog(getCtx(), c.req.param('name'), undefined, c.req.raw.signal)),
)

// The same with field values that are not saved yet (an address or key being typed).
configRouter.post('/providers/:name/catalog', async (c) => {
  const body = await jsonBody<ProviderCatalogRequest>(c)
  return c.json(
    await providerCatalog(getCtx(), c.req.param('name'), body?.fields, c.req.raw.signal),
  )
})

// Save, switch on and test in one step; a failed test saves nothing.
configRouter.post('/providers/:name/connect', async (c) => {
  const body = (await jsonBody<ConnectProviderRequest>(c)) ?? {}
  const result = await connectProvider(getCtx(), c.req.param('name'), body, c.req.raw.signal)
  if (result.connected) settingsStored(Object.keys(body.settings ?? {}))
  return c.json(result)
})

// Ask the provider's cheapest chosen model again; the outcome is remembered.
configRouter.post('/providers/:name/test', async (c) =>
  c.json(await testProvider(getCtx(), c.req.param('name'), c.req.raw.signal)),
)

// Forget the provider: credentials, models, test.
configRouter.delete('/providers/:name', (c) =>
  c.json(disconnectProvider(getCtx(), c.req.param('name'))),
)

// Pause or resume a provider without touching its credentials.
configRouter.put('/providers/:name/enabled', async (c) => {
  const name = c.req.param('name')
  requireProvider(name)
  const enabled = (await jsonBody<{ enabled: unknown }>(c))?.enabled
  if (typeof enabled !== 'boolean') {
    return c.json({ error: 'body must be {"enabled": boolean}' }, 400)
  }
  setProviderEnabled(getCtx(), name, enabled)
  return c.json({ name, enabled } satisfies SetProviderEnabledResponse)
})

// The chat models Agents may use from one provider: the whole list (`models`), or what a
// connected server lists that is not in use yet (`add`, with the settings of lines that have no
// model), which adds to the list and is held against the server's list as it is now.
configRouter.put('/providers/:name/models', async (c) => {
  const body = await jsonBody<SetProviderModelsRequest>(c)
  const name = c.req.param('name')
  if (body?.add !== undefined) {
    if (body.models !== undefined) {
      return c.json({ error: 'give models or add, not both' }, 400)
    }
    const saved = await addProviderModels(getCtx(), name, body.add, body.settings, c.req.raw.signal)
    settingsStored(Object.keys(body.settings ?? {}))
    return c.json(saved)
  }
  if (!Array.isArray(body?.models)) {
    return c.json({ error: 'models must be an array of strings' }, 400)
  }
  if (body.settings !== undefined) {
    return c.json({ error: 'settings are stored with add, not with a whole list of models' }, 400)
  }
  const models = body.models.filter((m): m is string => typeof m === 'string')
  return c.json(setProviderModels(getCtx(), name, models))
})

// ─── Models by function ──────────────────────────────────────────────────

// What Agents think with (chat models with their names and facts, and who uses each) and draw
// with (image routes). Setup and the model menus of Agents and templates read this.
configRouter.get('/models', async (c) => c.json(await modelsOverview(getCtx())))

// A chat model's context window set by hand, for one whose window neither Pi's catalog nor its
// server says; `tokens: null` forgets it.
configRouter.put('/models/window', async (c) => {
  const body = await jsonBody<SetModelWindowRequest>(c)
  const tokens = body?.tokens
  if (typeof body?.model !== 'string' || (tokens !== null && typeof tokens !== 'number')) {
    return c.json(
      { error: 'body must be {"model": "provider:model", "tokens": number | null}' },
      400,
    )
  }
  return c.json(await setModelWindow(getCtx(), { model: body.model, tokens }))
})

// ─── Tools ───────────────────────────────────────────────────────────────

// The tools (web search, the browser, commands, …) with what each is doing now, and the model
// functions chosen in Setup.
configRouter.get('/tools', async (c) => c.json(await toolsOverview(getCtx())))

// The settings of the installation itself and of the tools, without a look at any tool: what a
// page shows of them (the address for other devices, a search's key) is there at once.
configRouter.get('/system', (c) =>
  c.json(systemSettings(getCtx()) satisfies SystemSettingsResponse),
)

// ─── Fields ──────────────────────────────────────────────────────────────

function fieldState(db: BazilionDb, authToken: string, field: ServiceField): ServiceFieldState {
  const [state] = fieldStates([field], readStoredSettings(db, authToken))
  return state as ServiceFieldState
}

/**
 * What settings refuse together, as they would be once `changes` were stored (an empty value
 * removes one), by the setting to correct: the folder of scheduled backups (BAZ-117).
 */
function refusedTogether(changes: Record<string, string>): Record<string, string> {
  const { db, paths } = getCtx()
  const config = openConfig(db)
  const problems = backupSettingProblems(changes, {
    home: paths.home,
    stored: (name) => config.get(name) ?? '',
    teams: () => teamRepo.list(db, paths),
  })
  // An address for other devices, on a daemon that listens beyond this computer.
  const refusal = changes[PUBLIC_ORIGIN_SETTING] ? publicOriginRefusal() : null
  if (refusal) problems[PUBLIC_ORIGIN_SETTING] = refusal
  return problems
}

/** After a write: what follows a setting without waiting for its next look. */
function settingsStored(envVars: readonly string[]): void {
  if (envVars.some((envVar) => BACKUP_SETTINGS.includes(envVar))) backupSettingsChanged()
  // The notes are embedded with the model named now.
  if (envVars.some((envVar) => MEMORY_SETTINGS.includes(envVar))) {
    const { db, paths } = getCtx()
    memorySettingsChanged(db, paths)
  }
}

// Several settings saved together, as one form of Setup does: every value is checked
// first, and nothing is stored unless all of them pass. An empty value clears a setting.
configRouter.put('/fields', async (c) => {
  const body = await jsonBody<SetFieldsRequest>(c)
  const values = body?.values
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return c.json({ error: 'body must be {"values": {"NAME": "value", …}}' }, 400)
  }
  const accepted: { field: ServiceField; value: string }[] = []
  const errors: Record<string, string> = {}
  for (const [envVar, raw] of Object.entries(values)) {
    const field = findFieldByEnvVar(envVar)
    if (!field) errors[envVar] = `unknown setting: ${envVar}`
    else if (typeof raw !== 'string') errors[envVar] = `${envVar} must be text`
    else {
      const checked = normalizeSetting(field, raw)
      if ('error' in checked) errors[envVar] = checked.error
      else accepted.push({ field, value: checked.value })
    }
  }
  if (Object.keys(errors).length === 0) {
    Object.assign(
      errors,
      refusedTogether(
        Object.fromEntries(accepted.map(({ field, value }) => [field.envVar, value])),
      ),
    )
  }
  const [firstError] = Object.values(errors)
  if (firstError) return c.json({ error: firstError, errors }, 400)

  const { db, authToken } = getCtx()
  // A speech model before its voice: changing the model forgets the old one's voice.
  accepted.sort(
    (a, b) =>
      Number(b.field.envVar === 'BAZILION_SPEECH_MODEL') -
      Number(a.field.envVar === 'BAZILION_SPEECH_MODEL'),
  )
  db.raw.transaction(() => {
    for (const { field, value } of accepted) {
      writeSetting(db, authToken, field, value)
      forgetChecksFor(db, field.envVar)
    }
  })()
  settingsStored(accepted.map(({ field }) => field.envVar))
  return c.json({
    fields: fieldStates(
      accepted.map(({ field }) => field),
      readStoredSettings(db, authToken),
    ),
  } satisfies SetFieldsResponse)
})

// One setting, as `bazilion config set` writes it.
configRouter.put('/fields/:envVar', async (c) => {
  const envVar = c.req.param('envVar')
  const field = findFieldByEnvVar(envVar)
  if (!field) return c.json({ error: `unknown envVar: ${envVar}` }, 404)

  const body = await jsonBody<{ value: unknown }>(c)
  if (!body || typeof body.value !== 'string') {
    return c.json({ error: 'body must be {"value": "<string>"}' }, 400)
  }
  const checked = normalizeSetting(field, body.value)
  if ('error' in checked) return c.json({ error: checked.error }, 400)
  const [together] = Object.values(refusedTogether({ [envVar]: checked.value }))
  if (together) return c.json({ error: together }, 400)

  const { db, authToken } = getCtx()
  writeSetting(db, authToken, field, checked.value)
  forgetChecksFor(db, envVar)
  settingsStored([envVar])
  return c.json(fieldState(db, authToken, field))
})

configRouter.delete('/fields/:envVar', (c) => {
  const envVar = c.req.param('envVar')
  const field = findFieldByEnvVar(envVar)
  if (!field) return c.json({ error: `unknown envVar: ${envVar}` }, 404)

  if (field.asked) return c.json({ error: cannotBeCleared(field) }, 400)
  const [together] = Object.values(refusedTogether({ [envVar]: '' }))
  if (together) return c.json({ error: together }, 400)
  const { db, authToken } = getCtx()
  writeSetting(db, authToken, field, '')
  forgetChecksFor(db, envVar)
  settingsStored([envVar])
  return c.body(null, 204)
})
