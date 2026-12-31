// The settings a provider, a tool or a model function declares: their stored state as Setup and
// `bazilion config` show it (plaintext values as they are, secrets as "set" with a short preview),
// what is in effect, and the check a value passes before it is stored.

import { isAbsolute } from 'node:path'
import type { ServiceFieldState, SettingInput } from '@bazilion/api-types'
import { Encrypter } from 'age-encryption'
import { type BazilionDb, openConfig, openSecrets } from '../core/index.ts'
import { findProvider, PROVIDERS } from '../core/providers.ts'
import type { FieldInput, ServiceField } from '../core/services.ts'
import { checkPublicOrigin } from './public-origin.ts'

export interface StoredSettings {
  config: Record<string, string>
  secrets: Record<string, string>
}

function readAll(read: () => Record<string, string>): Record<string, string> {
  try {
    return read()
  } catch {
    return {}
  }
}

/** Every stored setting; a store that cannot be read counts as empty. */
export function readStoredSettings(db: BazilionDb, authToken: string): StoredSettings {
  return {
    config: readAll(() => openConfig(db).getAll()),
    secrets: readAll(() => openSecrets(db, authToken).getAll()),
  }
}

function mask(value: string): string {
  if (value.length === 0) return ''
  return value.length > 8 ? `${value.slice(0, 6)}…` : '***'
}

const TEXT: FieldInput = { type: 'text' }
// The spellings the daemon reads as "no" in a yes/no setting; anything else non-empty is "yes".
const FALSEY = new Set(['false', '0', 'no', 'off'])
const TRUTHY = new Set(['true', '1', 'yes', 'on'])
// The same pattern the shell settings are read with (`runtime/shell/security.ts`).
const DOCKER_IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/

/** Whether age itself takes `value` as a recipient: what a backup is then encrypted to. */
export function isAgeRecipient(value: string): boolean {
  try {
    new Encrypter().addRecipient(value)
    return true
  } catch {
    return false
  }
}

/** A setting that is yes or no under any of its spellings, whichever way round it is shown. */
function isYesNo(values: readonly string[]): boolean {
  return values.length === 2 && values.includes('true') && values.includes('false')
}

function yesNo(raw: string): 'true' | 'false' {
  return FALSEY.has(raw.toLowerCase()) ? 'false' : 'true'
}

/**
 * `raw` read as the daemon reads the setting: the canonical value in effect, or the default when
 * nothing usable is there. A switch gives its `on` or `off` value, a number its base-unit digits.
 */
export function effectiveValue(input: FieldInput, raw: string): string {
  const value = raw.trim()
  switch (input.type) {
    case 'text':
      return value
    case 'choice': {
      const options = input.options.map((option) => option.value)
      if (value === '') return input.default
      if (isYesNo(options)) return yesNo(value)
      return options.includes(value) || isListed(input, value) ? value : input.default
    }
    case 'switch': {
      if (value === '') return input.default ? input.on : input.off
      if (isYesNo([input.on, input.off])) return yesNo(value)
      return value === input.on ? input.on : input.off
    }
    case 'number': {
      const parsed = /^\d+/.test(value) ? Number.parseInt(value, 10) : Number.NaN
      // A stored number outside the range offered here still counts: it was accepted once.
      const usable = Number.isSafeInteger(parsed) && (parsed > 0 || input.min === 0)
      return String(usable ? parsed : input.default)
    }
    case 'model':
      return value || input.default || ''
  }
}

/**
 * The value to store for what was typed, or why it cannot be stored. An empty value clears the
 * setting. Yes/no settings accept their usual spellings and are stored as `true` or `false`.
 */
/** Why a setting the owner is asked for cannot be taken away. */
export function cannotBeCleared(field: Pick<ServiceField, 'envVar' | 'input'>): string {
  const input = field.input ?? TEXT
  const values =
    input.type === 'choice' ? input.options.map((option) => option.value).join(' or ') : 'a value'
  return `${field.envVar} has nothing to fall back on: set it to ${values} instead of removing it`
}

export function normalizeSetting(
  field: Pick<ServiceField, 'envVar' | 'kind' | 'input' | 'asked'>,
  raw: string,
): { value: string } | { error: string } {
  const value = raw.trim()
  if (value === '') return field.asked ? { error: cannotBeCleared(field) } : { value: '' }
  const input = field.input ?? TEXT
  const name = field.envVar
  switch (input.type) {
    case 'text':
      if (input.format === 'url') {
        let protocol = ''
        try {
          protocol = new URL(value).protocol
        } catch {}
        if (protocol !== 'http:' && protocol !== 'https:') {
          return { error: `${name} must be an address that starts with http:// or https://` }
        }
      } else if (input.format === 'path' && !isAbsolute(value)) {
        return { error: `${name} must be a full path, such as /usr/bin/chromium` }
      } else if (input.format === 'folder' && !isAbsolute(value)) {
        return { error: `${name} must be the full path of a folder, such as /mnt/backups/bazilion` }
      } else if (input.format === 'https-origin') {
        // Stored as the browser writes an origin: a trailing slash is not part of it.
        const checked = checkPublicOrigin(value)
        return 'error' in checked ? checked : { value: checked.origin }
      } else if (input.format === 'age-recipient' && !isAgeRecipient(value)) {
        return { error: `${name} is not an age recipient (age1…)` }
      } else if (input.format === 'docker-image' && !DOCKER_IMAGE.test(value)) {
        return { error: `${name} is not a Docker image name, such as debian:bookworm-slim` }
      } else if (input.format === 'model' && !/^[a-z0-9-]+:\S+$/.test(value)) {
        return { error: `${name} must be a model as provider:model, such as openai:gpt-5-mini` }
      }
      // A secret is stored as pasted, without the blanks around it.
      return { value }
    case 'model': {
      const { kind } = input
      if (kind === 'x-search') {
        // A model as xAI names it; one the menu does not list is taken too.
        if (/\s/.test(value)) {
          return { error: `${name} must be a model as xAI names it, such as grok-4.7` }
        }
        return { value }
      }
      // A model of a provider that has such models, which the search can ask. One its server
      // does not list is taken too: a local server may not say which of its models embed.
      const provider = /^([a-z0-9-]+):\S+$/.exec(value)?.[1]
      if (!provider || !findProvider(provider)?.[kind]) {
        const names = PROVIDERS.filter((known) => known[kind]).map((known) => known.id)
        const what = kind === 'reranking' ? 'a reranker' : 'an embedding model'
        const example =
          kind === 'reranking' ? 'llamacpp:bge-reranker-v2-m3' : 'openai:text-embedding-3-small'
        return {
          error: `${name} must be ${what} as provider:model, such as ${example}, of ${names.join(', ')}`,
        }
      }
      return { value }
    }
    case 'choice': {
      const options = input.options.map((option) => option.value)
      const lower = value.toLowerCase()
      if (isYesNo(options) && (TRUTHY.has(lower) || FALSEY.has(lower))) {
        return { value: yesNo(value) }
      }
      if (options.includes(value) || isListed(input, value)) return { value }
      const listed = input.listed ? `, or ${input.listed}:<model> for a model it lists` : ''
      return { error: `${name} must be one of: ${options.join(', ')}${listed}` }
    }
    case 'switch': {
      const lower = value.toLowerCase()
      if (isYesNo([input.on, input.off])) {
        return TRUTHY.has(lower) || FALSEY.has(lower)
          ? { value: yesNo(value) }
          : { error: `${name} must be true or false` }
      }
      return value === input.on || value === input.off
        ? { value }
        : { error: `${name} must be ${input.on} or ${input.off}` }
    }
    case 'number': {
      const parsed = Number(value)
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
        return { error: `${name} must be a whole number` }
      }
      if (parsed < input.min || parsed > input.max) {
        return { error: `${name} must be from ${input.min} to ${input.max}` }
      }
      return { value: String(parsed) }
    }
  }
}

/** A model the choice's provider lists, as `provider:model`: its server says which it has. */
function isListed(input: Extract<FieldInput, { type: 'choice' }>, value: string): boolean {
  return Boolean(input.listed && value.startsWith(`${input.listed}:`) && /^[^:]+:\S+$/.test(value))
}

function wireInput(input: FieldInput): SettingInput {
  switch (input.type) {
    case 'text':
      return { type: 'text' }
    case 'choice':
      return {
        type: 'choice',
        default: input.default,
        options: input.options.map((option) => ({ ...option })),
        ...(input.listed ? { listed: input.listed } : {}),
      }
    // The models to choose from are the connected accounts': whoever lists the tools asks them.
    case 'model': {
      const { kind } = input
      return {
        type: 'model',
        options: [],
        ...(input.default ? { default: input.default } : { none: input.none ?? '' }),
        prefixed: kind !== 'x-search',
        providers:
          kind === 'x-search'
            ? [findProvider('xai')?.displayName ?? 'xAI']
            : PROVIDERS.filter((known) => known[kind]).map((known) => known.displayName),
      }
    }
    default:
      return { ...input }
  }
}

/**
 * Each field as stored, and what is in effect. `env` is the daemon's own environment, which wins
 * over the stores: a field it sets is marked, and its value there is the one in effect.
 */
export function fieldStates(
  fields: readonly ServiceField[],
  stored: StoredSettings,
  env: NodeJS.ProcessEnv = process.env,
): ServiceFieldState[] {
  return fields.map((field) => {
    const value = (field.kind === 'config' ? stored.config : stored.secrets)[field.envVar] ?? ''
    const fromEnvironment = env[field.envVar] ?? ''
    const input = field.input ?? TEXT
    const state: ServiceFieldState = {
      envVar: field.envVar,
      kind: field.kind,
      label: field.label,
      input: wireInput(input),
      set: value.length > 0,
      ...(field.placeholder ? { placeholder: field.placeholder } : {}),
      ...(field.description ? { description: field.description } : {}),
      ...(field.advanced ? { advanced: true } : {}),
      ...(field.asked ? { asked: true } : {}),
      ...(field.when
        ? { when: field.when.map((rule) => ({ envVar: rule.envVar, is: [...rule.is] })) }
        : {}),
      ...(field.whenAny
        ? { whenAny: field.whenAny.map((rule) => ({ envVar: rule.envVar, is: [...rule.is] })) }
        : {}),
      ...(field.behind ? { behind: field.behind } : {}),
      ...(fromEnvironment.length > 0 ? { environment: true } : {}),
    }
    if (field.kind === 'config') {
      state.value = value
      state.effective = effectiveValue(input, fromEnvironment || value)
      // Stored before values were checked, and not what the daemon makes of it.
      if (
        value.length > 0 &&
        'error' in normalizeSetting(field, value) &&
        effectiveValue(input, value) !== value.trim()
      ) {
        state.unusable = true
      }
    } else if (value.length > 0) state.preview = mask(value)
    return state
  })
}

/** Write one setting to its store; an empty value clears it. */
export function writeSetting(
  db: BazilionDb,
  authToken: string,
  field: Pick<ServiceField, 'envVar' | 'kind'>,
  value: string,
): void {
  const store = field.kind === 'config' ? openConfig(db) : openSecrets(db, authToken)
  // A voice belongs to its speech model: another model starts again from its own first voice.
  if (field.envVar === 'BAZILION_SPEECH_MODEL' && (store.get(field.envVar) ?? '') !== value)
    openConfig(db).remove('BAZILION_SPEECH_VOICE')
  if (value === '') store.remove(field.envVar)
  else store.set(field.envVar, value)
}
