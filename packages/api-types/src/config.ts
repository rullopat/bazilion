// Setup (`/config`): model providers, the models Agents may use, the tools and their settings.

import type { ModelReasoningLevel } from './entities.ts'

export interface SettingOption {
  value: string
  label: string
  /** One line about what choosing it means. */
  hint?: string
  /** What choosing it would meet on this installation right now, such as a key that is missing. */
  note?: { text: string; tone: 'ok' | 'warning' }
}

/**
 * How a setting is entered and checked. Every setting is stored as text under its `envVar`:
 * a switch as its `on` or `off` value, a number in its base unit (`scale` shown units each).
 */
export type SettingInput =
  | { type: 'text' }
  | {
      type: 'choice'
      options: SettingOption[]
      default: string
      /** Also `<listed>:<model>`: a model this provider's server lists for the setting. */
      listed?: string
    }
  | { type: 'switch'; on: string; off: string; default: boolean }
  | {
      type: 'number'
      default: number
      min: number
      max: number
      /** The unit people read, e.g. `minutes`; the stored number is `scale` times what they type. */
      unit?: string
      scale?: number
    }
  | {
      /** A provider's model, chosen as a chat model is: from the ones the accounts have for it. */
      type: 'model'
      /**
       * The models the connected accounts have for it, each under the value the setting takes
       * (`provider:model`), with its provider as the hint. Filled where the tools are listed
       * (`GET /api/config/tools`), which asks the local servers; empty elsewhere.
       */
      options: SettingOption[]
      /** What choosing none means, in a few words; absent where a model is used all the same. */
      none?: string
      /** The model used while none is chosen: the empty choice is then "Default". */
      default?: string
      /** Whether the value names the provider too (`provider:model`), or the model alone. */
      prefixed: boolean
      /** The providers that have such models, by name, connected or not. */
      providers: string[]
    }

/** One stored setting of a provider, a tool or a model function; SERVICES in core/services.ts. */
export interface ServiceFieldState {
  envVar: string
  kind: 'secret' | 'config'
  label: string
  placeholder?: string
  description?: string
  /** A setting most installations never touch; the web shows it under "More settings". */
  advanced?: boolean
  /**
   * A setting the owner is asked for and that has nothing to fall back on: it can be changed,
   * not cleared, and while it is not `set` (nor in the environment) nothing has been chosen.
   */
  asked?: boolean
  input: SettingInput
  /** True when the setting has a non-empty value in its storage backend. */
  set: boolean
  /** For `kind: 'config'` (plaintext): the stored value. Omitted for secrets. */
  value?: string
  /** For `kind: 'secret'`: a truncated preview like "sk-abc…". Omitted when unset. */
  preview?: string
  /**
   * What is in effect, read as the daemon reads it: the default when nothing valid is stored.
   * Omitted for secrets.
   */
  effective?: string
  /**
   * The stored value is one the daemon cannot use, so something else is in effect: a mistyped
   * mode or number saved before values were checked. Saving the card replaces it.
   */
  unusable?: boolean
  /** The daemon's own environment sets this, which wins over what is stored here. */
  environment?: boolean
  /** It matters only while these other settings of its card have one of these values. */
  when?: { envVar: string; is: string[] }[]
  /** It matters only while any of these is so. */
  whenAny?: { envVar: string; is: string[] }[]
  /**
   * The setting whose model this one stands behind: its fallback, asked when that model's
   * provider cannot answer. It means nothing while that one names no model.
   */
  behind?: string
}

/** What a tool is doing now, in a few words. */
export interface ServiceState {
  label: string
  tone: 'on' | 'warning' | 'off'
}

export interface ServiceCard {
  id: string
  displayName: string
  hint?: string
  /** What is in effect now. */
  state?: ServiceState
  /** A further line, such as whether Docker has the image, or why a model function is not ready. */
  note?: string
  /** Something worth knowing that is not a setting of the card. */
  footnote?: string
  fields: ServiceFieldState[]
}

/** `GET /api/config/tools` */
export interface ToolsResponse {
  /** What Agents can do besides thinking: search, read pages, browse, run commands. */
  tools: ServiceCard[]
  /** Model functions (image generation): chosen in Setup, listed by `config list`. */
  functions: ServiceCard[]
  /** Settings of the installation itself (updates): set on the System page. */
  system: ServiceCard[]
}

/**
 * `GET /api/config/system`: the same `system` cards, and the tools' without what each is doing now:
 * read from the stores alone, so that nothing waits for a tool to say how it is.
 */
export interface SystemSettingsResponse {
  system: ServiceCard[]
  tools: ServiceCard[]
}

export interface SetFieldRequest {
  value: string
}

/** `PUT /api/config/fields`: several settings saved together; an empty value clears one. */
export interface SetFieldsRequest {
  values: Record<string, string>
}

export interface SetFieldsResponse {
  fields: ServiceFieldState[]
}

// ─── Providers ───────────────────────────────────────────────────────────

/**
 * What a provider is doing for Agents: `working` and `failing` are the outcome of its last test,
 * `untested` has none, `incomplete` is switched on without credentials, `off` is paused.
 */
export type ProviderState = 'working' | 'failing' | 'untested' | 'incomplete' | 'off'

export type ProviderFailureKind = 'credentials' | 'unreachable' | 'model' | 'limit' | 'other'

/** A failed test in plain words, with the provider's own message kept as `detail`. */
export interface ProviderFailure {
  kind: ProviderFailureKind
  /** What happened, in one line. */
  title: string
  /** What to do about it. */
  hint: string
  /** The provider's own words, with stored credentials removed. */
  detail: string
}

/** The last time a provider was asked for a short reply. */
export interface ProviderCheck {
  ok: boolean
  /** When, in Unix ms. */
  at: number
  /** The model that was asked, without the provider prefix. */
  model: string
  /** That model's name, when the bundled catalog has one. */
  modelName?: string
  /** How long the reply took, when one came. */
  ms?: number
  failure?: ProviderFailure
}

export interface ProviderConfigEntry {
  id: string
  displayName: string
  hint?: string
  /** `signin`: a browser sign-in; `local`: a model server on this network; `fields`: typed in. */
  connect: 'signin' | 'local' | 'fields'
  /** Where the "Add a provider" list puts it. */
  group: 'popular' | 'local' | 'more'
  fields: ServiceFieldState[]
  /** Its credentials are present; a local server needs none. */
  configured: boolean
  /** Agents may use it. */
  enabled: boolean
  /** It is one of the owner's accounts: switched on, or holding credentials or models. */
  listed: boolean
  state: ProviderState
  check?: ProviderCheck
  /** The chat models Agents may use, as model ids. */
  models: string[]
  /** The models the connect form ticks to begin with. */
  suggested: string[]
  /** How many chat models the bundled catalog has for it. */
  catalogSize: number
  /** An account for media only (speech, music, sound, transcription): no chat models. */
  media?: boolean
  /** What Agents can do with this account, chosen or not (BAZ-127). */
  gives: Ability[]
  /** It reports its own model list (local servers and some hosted APIs). */
  listsModels: boolean
  /** A local server's address in use. */
  address?: string
  /** The ChatGPT account id of a sign-in, when the token carries one. */
  account?: string
}

export interface ProviderConfigResponse {
  providers: ProviderConfigEntry[]
}

/** One model a provider offers, with what the bundled catalog knows about it. */
export interface CatalogModel {
  id: string
  /** The name people know it by; absent for models only the server reported. */
  name?: string
  /** Tokens it can read in one request. */
  contextWindow?: number
  /** It takes images as input. */
  images?: boolean
  reasoning?: boolean
  /** The reasoning levels it has, when its server says them (llama-swap). */
  reasoningLevels?: ModelReasoningLevel[]
  /** The one it answers at when it is sent none, when its server says it. */
  reasoningDefault?: ModelReasoningLevel
  /** List price in US dollars per million tokens; absent when the catalog has none. */
  price?: { input: number; output: number }
  /** A dated copy of another model in the same list. */
  dated?: boolean
  /** Agents may use it. */
  selected: boolean
  suggested: boolean
  /** Chosen, but the local server's own list, read just now, no longer has it. */
  notListed?: boolean
  /**
   * Another name the server gives the model `aliasOf` (llama-swap's `chat`): chosen, it follows
   * whichever model the server gives that name, as the model's own id stays on that model.
   */
  aliasOf?: string
  /**
   * A name that stands for several models (llama-swap's selectors, BAZ-158), by their ids in the
   * server's order: chosen, the server answers with one of them, picked at each request, so one
   * that is loaded answers where another would be loaded first. Its window is the smallest of
   * theirs, it reads pictures only when all do, and its reasoning levels are the ones they share.
   */
  oneOf?: string[]
  /** What the server says a name that stands for several models is for, when it says. */
  description?: string
  /**
   * Offered as a chat model only because its server's list says nothing of it (a llama-swap
   * configuration that states nothing of the model): it may be of another kind. It is never
   * ticked to begin with, and is none of what a connected server has that is not in use yet.
   */
  assumed?: boolean
}

/** `GET|POST /api/config/providers/:id/catalog`. */
export interface ProviderCatalogResponse {
  models: CatalogModel[]
  /** Why the provider's own model list could not be read, when it has one. */
  listError?: string
  /**
   * The provider answered and refused the request for its list (401, 403): it asks for a key,
   * or for another one than it was sent. Beside `listError`, which says its status.
   */
  listRefused?: true
  /** The models a server lists that are not chat models, when it says what each is (llama-swap). */
  others?: OtherModel[]
  /**
   * What the server has a model for and nothing is chosen for yet (llama-swap, BAZ-168): each
   * with the settings that would give it the server's model, which a connection stores when its
   * request names them (`settings`). Nothing here is stored by looking, and what a request
   * names is stored only while it is still what this list would say (a line whole, with the
   * same values): a line that got a value meanwhile keeps it, and the request is refused (409).
   */
  fills?: SettingFill[]
}

/**
 * One line of Setup → What Agents can do that a server's models would fill: an ability, or
 * memory search, whose settings have no value yet.
 */
export interface SettingFill {
  /** The ability, as Setup names it; `memory-search` for the search of notes. */
  place: MediaAbility | 'memory-search'
  /** The settings to store, by name, as `PUT /api/config/fields` takes them. */
  values: Record<string, string>
  /** The models those settings name, in the order the line says them. */
  models: FilledModel[]
}

/** A server's model as a setting names it. */
export interface FilledModel {
  /** The setting it goes to. */
  setting: string
  /** The name the setting is given, without its provider: the model's own, or another the server gives it. */
  name: string
  /** The model that name stands for now, when it is another name the server gives one. */
  now?: string
}

/** A model a server lists for something other than chat, and the settings that take it. */
export interface OtherModel {
  id: string
  kind:
    | 'images'
    | 'video'
    | 'audio'
    | 'speech'
    | 'transcription'
    | 'embeddings'
    | 'reranking'
    | 'svg'
    | 'decisions'
    | 'moderation'
  /**
   * The settings that take it, as `<provider>:<id>`: a speech model goes under Speech, Voice
   * design and Voice cloning, each when it speaks that way. None when no setting takes it.
   */
  settings: string[]
}

/** `POST /api/config/providers/:id/catalog`: list with field values that are not saved yet. */
export interface ProviderCatalogRequest {
  fields?: Record<string, string>
}

/** `POST /api/config/providers/:id/connect`. */
export interface ConnectProviderRequest {
  /** Values for the provider's fields, by setting name; a field left out keeps its value. */
  fields?: Record<string, string>
  /** The chat models to offer. Left out: the provider's suggested models. */
  models?: string[]
  /**
   * Other settings stored with the connection, by name: the values of lines the catalog's
   * `fills` gave, each line whole. They are stored only while the server's list and the home
   * would still give them; otherwise the request is refused with 409 and nothing is saved, so
   * that a choice made since is never replaced. All of it is saved together, or nothing is.
   */
  settings?: Record<string, string>
  /** `false` saves without asking a model for a reply. */
  test?: boolean
}

export type ConnectProviderResponse =
  | {
      connected: true
      provider: ProviderConfigEntry
      /** Null when nothing was tested. */
      check: ProviderCheck | null
      /** Models the provider refused for this account; they were left out. */
      dropped: { model: string; detail: string }[]
      /** Agent templates moved off a model this call removed. */
      movedTemplates: { id: string; name: string; model: string }[]
    }
  | {
      /** Nothing was saved. */
      connected: false
      failure: ProviderFailure
    }

/** `POST /api/config/providers/:id/test`. */
export interface TestProviderResponse {
  check: ProviderCheck
  provider: ProviderConfigEntry
}

/** `GET /api/config/providers/local`: the model servers found at their usual addresses. */
export interface LocalProvidersResponse {
  servers: {
    id: string
    displayName: string
    address: string
    found: boolean
    models: string[]
  }[]
}

/**
 * `PUT /api/config/providers/:id/models`: either the whole list (`models`), or what a connected
 * server has that is not in use yet (`add`, with `settings`), never both.
 */
export interface SetProviderModelsRequest {
  /** The chat models Agents may use from the provider, replacing the list there is. */
  models?: string[]
  /**
   * Names to put after the ones in Chat, which all stay (BAZ-168): each a name the server's own
   * list, read at that moment, says is for chat. One it does not list is refused (409).
   */
  add?: string[]
  /**
   * With `add`: other settings stored with the names, as a connection stores them
   * (`ConnectProviderRequest`), under the same rule.
   */
  settings?: Record<string, string>
}

export interface SetProviderModelsResponse {
  models: string[]
  /** Agent templates the edit moved off a model it removed, with the model each now uses. */
  movedTemplates: { id: string; name: string; model: string }[]
}

export interface SetProviderEnabledResponse {
  name: string
  enabled: boolean
}

// ─── Models by function ──────────────────────────────────────────────────

/** A chat model Agents may use, as Setup lists it. */
export interface ChatModelEntry extends CatalogModel {
  /** The `provider:model` string Agents and templates store. */
  value: string
  provider: string
  providerName: string
  providerConnect: ProviderConfigEntry['connect']
  providerState: ProviderState
  /** Who runs on it: Agents that are not archived, and Agent templates by name. */
  usedBy: ModelUsers
  /** The Agents whose fallback it is (BAZ-128): their own choice or Setup's. */
  fallbackFor: AgentRef[]
  window: ModelWindow
}

/** An Agent as a list of Setup names it: its id, and its name, which is unique in its Team. */
export interface AgentRef {
  id: string
  name: string
}

/** Who runs on a chat model. */
export interface ModelUsers {
  /** Agents that are not archived and run on it. */
  agents: number
  /** Those Agents, in the order Agents are listed. */
  agentList: AgentRef[]
  /** Agent templates whose default model it is, by name. */
  templates: string[]
}

/**
 * What Agents can do with a provider's account (BAZ-127): think and write (`chat`), or one of the
 * abilities a model of its own does for every Agent: what they make and hear, and (BAZ-167) a
 * voice they describe or clone, a picture as SVG, and what a small model decides or checks.
 */
export type Ability =
  | 'chat'
  | 'images'
  | 'svg'
  | 'video'
  | 'audio'
  | 'transcription'
  | 'speech'
  | 'voice-design'
  | 'voice-cloning'
  | 'decisions'
  | 'moderation'

/** An ability other than thinking: each has a model and a fallback, chosen as Chat's are. */
export type MediaAbility = Exclude<Ability, 'chat'>

export const MEDIA_ABILITIES = [
  'images',
  'svg',
  'video',
  'audio',
  'transcription',
  'speech',
  'voice-design',
  'voice-cloning',
  'decisions',
  'moderation',
] as const satisfies readonly MediaAbility[]

/**
 * What an Agent template or an Agent chose for a media ability: a `provider:model`, `off` for none,
 * or null to follow (an Agent its template, a template Setup).
 */
export interface AbilityChoice {
  model: string | null
  fallback: string | null
}

/** The choices made; an ability without one follows for both. */
export type AbilityChoices = Partial<Record<MediaAbility, AbilityChoice>>

/** A change to some of them: a part left out stays as it is. */
export type AbilityChoicesPatch = Partial<Record<MediaAbility, Partial<AbilityChoice>>>

/** How the Agents' fallbacks fall (BAZ-128): one share per model, or none. */
export interface FallbackShare {
  /** `provider:model`, or null for none. */
  model: string | null
  /** Agents that chose it themselves; the others take Setup's. */
  own: boolean
  agents: AgentRef[]
}

/** How many tokens a chat model reads in one request, and what says so. */
export interface ModelWindow {
  /**
   * Null when nothing says it now: turns on the model are refused until a window is set, unless
   * its server says it once a turn has it load the model (`when loaded`).
   */
  tokens: number | null
  /**
   * Pi's bundled catalog; the model's server (a local server says what it loaded the model with);
   * its server once a turn has it load the model, which it has not yet; or the value set by hand.
   * Null with `tokens`.
   */
  source: 'catalog' | 'server' | 'when loaded' | 'set' | null
  /** The value set by hand: used when neither the catalog nor the server says the window. */
  set: number | null
  /** A value may be set by hand: the catalog does not know the model. */
  settable: boolean
}

/** `PUT /api/config/models/window`: set a chat model's window by hand, or forget it (`null`). */
export interface SetModelWindowRequest {
  /** The `provider:model` string. */
  model: string
  tokens: number | null
}

export interface SetModelWindowResponse {
  window: ModelWindow
}

/** One way to make or hear media: a model on one provider's account (BAZ-095, BAZ-096). */
export interface MediaRouteEntry {
  /** The setting's value that selects it. */
  id: string
  model: string
  provider: string
  providerName: string
  billing: string
  ready: boolean
  /** What it still needs, when it is not ready ("a Gemini API key"). */
  needs?: string
}

/** One voice of the chosen speech model, as its provider lists it. */
export interface SpeechVoice {
  id: string
  name: string
  /** Its language, accent or kind, when the provider says. */
  detail?: string
}

/** `POST /api/speech`: text read out by the chosen speech model; the answer is the audio. */
export interface SpeakRequest {
  text: string
  /** A voice of the model; the chosen one (BAZILION_SPEECH_VOICE) when absent. */
  voice?: string
  /** The text is a Markdown message: only its prose is read (Read aloud). */
  markdown?: boolean
  /** The Agent whose words they are: read by its speech model. Setup's when absent. */
  agentId?: string
}

/** `GET /api/speech/status`: what the web chat offers, Read aloud and dictation. */
export interface SpeechStatusResponse {
  /** A speech model is chosen and ready: Read aloud. */
  speech: boolean
  /** A transcription model is chosen and ready: dictation. */
  transcription: boolean
}

/** `POST /api/transcription`: a recording turned into words (dictation in the web chat). */
export interface TranscribeRequest {
  mimeType: string
  /** The recording, base64. */
  data: string
  /** The Agent it is dictated to: heard by its transcription model. Setup's when absent. */
  agentId?: string
}

export interface TranscribeResponse {
  text: string
  model: string
}

/** `GET /api/speech/voices`: the voices of the chosen speech model. */
export interface SpeechVoicesResponse {
  model: string
  voices: SpeechVoice[]
}

/** A template or an Agent that chose its own model or fallback for an ability. */
export interface AbilityChooser extends AbilityChoice {
  kind: 'template' | 'agent'
  id: string
  name: string
}

/** A media ability as Setup has it, and who chose apart from it. */
export interface AbilityEntry {
  /** Setup's model: a route's id, or `off`. */
  selected: string
  /** Setup's fallback: a route's id, or `off`. */
  fallback: string
  /** The models there are for it, of every provider; the ones that are ready can be chosen. */
  routes: MediaRouteEntry[]
  /** The templates, then the Agents that are not archived, that chose for themselves. */
  chosenBy: AbilityChooser[]
}

/** `GET /api/config/models`: what Agents think, draw and hear with. */
export interface ModelsResponse {
  chat: ChatModelEntry[]
  /** What Agents draw with (BAZILION_IMAGE_MODEL). */
  images: AbilityEntry
  /** What Agents make videos with (BAZILION_VIDEO_MODEL). */
  video: AbilityEntry
  /** What Agents make music and sound effects with (BAZILION_AUDIO_MODEL). */
  audio: AbilityEntry
  /** What Agents speak with (BAZILION_SPEECH_MODEL), in which voice (BAZILION_SPEECH_VOICE). */
  speech: AbilityEntry & { voice: string | null }
  /** What voice notes and audio you send are transcribed with, before the turn. */
  transcription: AbilityEntry
  /** What Agents speak with in a voice they describe in words (BAZILION_VOICE_DESIGN_MODEL). */
  'voice-design': AbilityEntry
  /** What Agents speak with in the voice of a recording (BAZILION_VOICE_CLONING_MODEL). */
  'voice-cloning': AbilityEntry
  /** What turns a picture into an SVG drawing (BAZILION_SVG_MODEL). */
  svg: AbilityEntry
  /** What answers an Agent's questions with a probability (BAZILION_DECISIONS_MODEL). */
  decisions: AbilityEntry
  /** What says whether a text is safe (BAZILION_MODERATION_MODEL). */
  moderation: AbilityEntry
  /**
   * The model that takes a turn over when a provider refuses a reply (BAZ-128):
   * BAZILION_FALLBACK_MODEL, unless an Agent chose its own.
   */
  fallback: {
    /** Setup's: `provider:model`, or null for none. */
    selected: string | null
    /** The Agents that are not archived, by the fallback they get. */
    spread: FallbackShare[]
  }
  /** The model that answers first for dangerous commands (BAZILION_COMMAND_REVIEW_MODEL). */
  commandReview: {
    /** `provider:model`, or null for none. */
    selected: string | null
    /**
     * The model asked when that one's provider cannot answer
     * (BAZILION_COMMAND_REVIEW_FALLBACK_MODEL): `provider:model`, or null for none.
     */
    fallback: string | null
    /** BAZILION_BASH_APPROVAL: only `review` asks the model. */
    approvalMode: 'off' | 'ask' | 'review'
  }
}

export interface ProviderTestRequest {
  model: string
  message?: string
}

export interface ProviderTestResponse {
  content: string
  usage?: {
    promptTokens: number
    completionTokens: number
  }
}
