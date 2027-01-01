// The settings Setup (`/config`) and `bazilion config` know.
//
// Each entry is one thing the user may set up: an LLM provider (from the provider table in
// providers.ts), a model function (image generation), a tool (web search, the browser, …) or an
// integration (Telegram). A field knows where it is stored (`secret`: the encrypted `secrets`
// table, `config`: the plaintext `config` table) and how it is entered and checked (`input`).
// The registry is the single source of truth for the Setup pages, for `bazilion config` and for
// the field-write endpoints.

import { RECORD_REQUESTS_SETTING, SUMMARIES_AHEAD_SETTING } from '@bazilion/api-types'
import { IMAGE_ROUTES } from './image-generation-config.ts'
import { LLAMA_SWAP } from './llama-swap.ts'
import { AUDIO_ROUTES, SPEECH_ROUTES, VIDEO_ROUTES } from './media-routes.ts'
import { PROVIDERS } from './providers.ts'
import { TRANSCRIPTION_ROUTES } from './transcription-config.ts'

export type FieldKind = 'secret' | 'config'

export interface FieldOption {
  value: string
  label: string
  /** One line about what choosing it means. */
  hint?: string
}

/**
 * How a setting is entered and checked. Whatever the input, the stored value is text, the same
 * text the daemon's environment could carry under the field's name.
 */
export type FieldInput =
  /** Free text; `format` is checked when it is saved. */
  | {
      type: 'text'
      format?:
        | 'url'
        | 'path'
        | 'folder'
        | 'docker-image'
        | 'model'
        | 'age-recipient'
        | 'https-origin'
    }
  | {
      type: 'choice'
      options: readonly FieldOption[]
      default: string
      /** Also `<listed>:<model>`: a model this provider's server lists for the setting. */
      listed?: string
    }
  /** Stored as `on` or `off`; `default` is the position when nothing is stored. */
  | { type: 'switch'; on: string; off: string; default: boolean }
  /** A whole number in its base unit; people see it divided by `scale`, in `unit`. */
  | { type: 'number'; default: number; min: number; max: number; unit?: string; scale?: number }
  /**
   * A provider's model, which Setup offers from a menu of the ones the connected accounts have
   * for it, as it offers chat models. Memory search's are stored as `provider:model`, the one
   * that searches X as xAI names it. `none` says what having none means; `default` is the model
   * that is used while none is chosen.
   */
  | { type: 'model'; kind: ModelFieldKind; none?: string; default?: string }

/** What a setting's model does, which says who has such models. */
export type ModelFieldKind = 'embeddings' | 'reranking' | 'x-search'

/** The Grok model that searches X, unless BAZILION_X_SEARCH_MODEL names another. */
export const X_SEARCH_DEFAULT_MODEL = 'grok-4.7'

export interface ServiceField {
  /** Env var name — canonical key in both stores. */
  envVar: string
  kind: FieldKind
  label: string
  placeholder?: string
  description?: string
  /** Free text when left out. */
  input?: FieldInput
  /** A field most installations never set; shown under "More settings". */
  advanced?: boolean
  /**
   * A setting with no value to fall back on: the owner is asked for it, and it can be changed
   * but not cleared. Its `default` only says what a home from before the question lived with.
   */
  asked?: boolean
  /** It matters only while these other fields of its card have one of these values. */
  when?: readonly { envVar: string; is: readonly string[] }[]
  /** Or while any of these is so: a search's key, for the search or the one behind it. */
  whenAny?: readonly { envVar: string; is: readonly string[] }[]
  /** The setting whose model this one is the fallback of. */
  behind?: string
}

/**
 * `function` is a model function with its own page under What Agents can do (image generation);
 * `tool` is another ability there; `system` is a setting of the installation itself, set on
 * the System page.
 */
export type ServiceCategory = 'provider' | 'function' | 'tool' | 'integration' | 'system'

export interface ServiceDef {
  /** For providers, the provider id (e.g. 'anthropic'). */
  id: string
  displayName: string
  category: ServiceCategory
  /** One line under the name: what it is for. */
  hint?: string
  /** Something worth knowing that is not a setting of the card. */
  footnote?: string
  fields: ServiceField[]
}

const yesNo = (fallback: boolean): FieldInput => ({
  type: 'switch',
  on: 'true',
  off: 'false',
  default: fallback,
})

/** The model that steps in when an ability's own cannot take a request. */
const fallbackField = (
  envVar: string,
  label: string,
  routes: readonly { id: string; label: string }[],
): ServiceField => ({
  envVar,
  kind: 'config',
  label,
  input: {
    type: 'choice',
    default: 'off',
    options: [
      { value: 'off', label: 'None' },
      ...routes.map((route) => ({ value: route.id, label: route.label })),
    ],
    listed: LLAMA_SWAP,
  },
  description:
    'Steps in when the model cannot take a request: a usage limit, an outage, a sign-in that ran out. Not when what was asked for is refused, nor once something was started.',
})

/**
 * An ability only a model of the owner's own server does (BAZ-167): its model and its fallback,
 * each `off` or one the llama-swap server lists for it.
 */
const listedAbility = (
  id: string,
  displayName: string,
  hint: string,
  settings: { model: string; fallback: string },
  description: string,
): ServiceDef => ({
  id,
  displayName,
  // Chosen under its name in Setup; the fields are here for `bazilion config`.
  category: 'function',
  hint,
  fields: [
    {
      envVar: settings.model,
      kind: 'config',
      label: `${displayName} model`,
      input: {
        type: 'choice',
        default: 'off',
        options: [{ value: 'off', label: 'Off' }],
        listed: LLAMA_SWAP,
      },
      description,
    },
    fallbackField(settings.fallback, `${displayName} fallback`, []),
  ],
})

/** A search service's own setting is asked for while a search uses it, first or as the fallback. */
const searchesWith = (service: string) => [
  { envVar: 'BAZILION_WEB_SEARCH', is: [service] },
  { envVar: 'BAZILION_WEB_SEARCH_FALLBACK', is: [service] },
]

const BROWSER_ON = { envVar: 'BAZILION_BROWSER_ENABLED', is: ['true'] } as const
const X_SEARCH_ON = { envVar: 'BAZILION_X_SEARCH', is: ['true'] } as const
const BY_MEANING = { envVar: 'BAZILION_MEMORY_SEARCH', is: ['meaning', 'reranked'] } as const
const RERANKED = { envVar: 'BAZILION_MEMORY_SEARCH', is: ['reranked'] } as const
const BACKUP_ON = { envVar: 'BAZILION_BACKUP_SCHEDULE', is: ['daily', 'weekly'] } as const

/** Order here is the display order in `bazilion config list`. */
export const SERVICES: ServiceDef[] = [
  // LLM providers: one entry per row of the provider table.
  ...PROVIDERS.map(
    ({ id, displayName, hint, fields }): ServiceDef => ({
      id,
      displayName,
      category: 'provider',
      ...(hint ? { hint } : {}),
      fields,
    }),
  ),

  // --- Model functions ---
  {
    id: 'image-generation',
    displayName: 'Image generation',
    // Chosen under Images in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'The image_generate tool: images are saved to Team Results. At most four image_generate calls per turn.',
    fields: [
      {
        envVar: 'BAZILION_IMAGE_MODEL',
        kind: 'config',
        label: 'Image model',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            ...IMAGE_ROUTES.map((route) => ({ value: route.id, label: route.label })),
          ],
          listed: LLAMA_SWAP,
        },
        description:
          'Off by default. API-key routes are billed per image; the ChatGPT sign-in uses your subscription.',
      },
      fallbackField('BAZILION_IMAGE_FALLBACK_MODEL', 'Image fallback', IMAGE_ROUTES),
    ],
  },

  {
    id: 'video-generation',
    displayName: 'Video',
    // Chosen under Video in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'The video_generate tool: short clips with sound, saved to Team Results.',
    fields: [
      {
        envVar: 'BAZILION_VIDEO_MODEL',
        kind: 'config',
        label: 'Video model',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            ...VIDEO_ROUTES.map((route) => ({ value: route.id, label: route.label })),
          ],
          listed: LLAMA_SWAP,
        },
        description: 'Off by default. Billed per second or per video by the provider.',
      },
      fallbackField('BAZILION_VIDEO_FALLBACK_MODEL', 'Video fallback', VIDEO_ROUTES),
    ],
  },

  {
    id: 'audio-generation',
    displayName: 'Music and sound',
    // Chosen under Music and sound in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'The audio_generate tool: songs, background music and sound effects, saved to Team Results.',
    fields: [
      {
        envVar: 'BAZILION_AUDIO_MODEL',
        kind: 'config',
        label: 'Music and sound model',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            ...AUDIO_ROUTES.map((route) => ({ value: route.id, label: route.label })),
          ],
          listed: LLAMA_SWAP,
        },
        description: 'Off by default. Billed per song or in credits by the provider.',
      },
      fallbackField('BAZILION_AUDIO_FALLBACK_MODEL', 'Music and sound fallback', AUDIO_ROUTES),
    ],
  },

  {
    id: 'speech',
    displayName: 'Speech',
    // Chosen under Speech in Setup; the fields are here for `bazilion config`.
    category: 'function',
    hint: 'The speak tool, Read aloud in the web chat, and voice replies to voice notes on Telegram.',
    fields: [
      {
        envVar: 'BAZILION_SPEECH_MODEL',
        kind: 'config',
        label: 'Speech model',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            ...SPEECH_ROUTES.map((route) => ({ value: route.id, label: route.label })),
          ],
          listed: LLAMA_SWAP,
        },
        description: 'Off by default. Billed per character by the provider.',
      },
      fallbackField('BAZILION_SPEECH_FALLBACK_MODEL', 'Speech fallback', SPEECH_ROUTES),
      {
        envVar: 'BAZILION_SPEECH_VOICE',
        kind: 'config',
        label: 'Voice',
        input: { type: 'text' },
        description:
          "The voice's id, as the speech model's provider lists it (the Speech card shows them). Empty: the model's first voice.",
      },
    ],
  },

  {
    id: 'transcription',
    displayName: 'Transcription',
    // Chosen under Transcription in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'Voice notes and audio you send, turned into words before the turn.',
    fields: [
      {
        envVar: 'BAZILION_TRANSCRIPTION_MODEL',
        kind: 'config',
        label: 'Transcription model',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            ...TRANSCRIPTION_ROUTES.map((route) => ({ value: route.id, label: route.label })),
          ],
          listed: LLAMA_SWAP,
        },
        description:
          'Off by default: an Agent then gets the audio file without its words. Billed per minute of audio.',
      },
      fallbackField(
        'BAZILION_TRANSCRIPTION_FALLBACK_MODEL',
        'Transcription fallback',
        TRANSCRIPTION_ROUTES,
      ),
    ],
  },

  listedAbility(
    'voice-design',
    'Voice design',
    'The speak tool, in a voice the Agent describes in words.',
    { model: 'BAZILION_VOICE_DESIGN_MODEL', fallback: 'BAZILION_VOICE_DESIGN_FALLBACK_MODEL' },
    'Off by default. A speech model of your llama-swap server that takes a description of the voice.',
  ),
  listedAbility(
    'voice-cloning',
    'Voice cloning',
    'The speak tool, in the voice of a recording the Agent has.',
    { model: 'BAZILION_VOICE_CLONING_MODEL', fallback: 'BAZILION_VOICE_CLONING_FALLBACK_MODEL' },
    'Off by default. A speech model of your llama-swap server that takes a recording of the voice.',
  ),
  listedAbility(
    'picture-to-svg',
    'Picture to SVG',
    'The picture_to_svg tool: a picture drawn again as an SVG, saved to Team Results.',
    { model: 'BAZILION_SVG_MODEL', fallback: 'BAZILION_SVG_FALLBACK_MODEL' },
    'Off by default. A model of your llama-swap server that writes a picture as SVG.',
  ),
  listedAbility(
    'decisions',
    'Decisions',
    'The decide tool: yes or no, a choice or a score, each with how sure the model is.',
    { model: 'BAZILION_DECISIONS_MODEL', fallback: 'BAZILION_DECISIONS_FALLBACK_MODEL' },
    'Off by default. A decision model of your llama-swap server that answers questions.',
  ),
  listedAbility(
    'moderation',
    'Moderation',
    'The moderate tool: whether a text is safe, and what is wrong with it when it is not.',
    { model: 'BAZILION_MODERATION_MODEL', fallback: 'BAZILION_MODERATION_FALLBACK_MODEL' },
    'Off by default. A decision model of your llama-swap server that gives safety verdicts.',
  ),

  {
    id: 'fallback',
    displayName: 'Fallback model',
    // Chosen under Fallback in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'The model that takes a turn over when a provider refuses a reply.',
    fields: [
      {
        envVar: 'BAZILION_FALLBACK_MODEL',
        kind: 'config',
        label: 'Fallback model',
        placeholder: 'anthropic:claude-sonnet-5-5',
        description:
          'A model in Chat, as provider:model, for every Agent that does not choose its own. Without one, a refused reply fails.',
        input: { type: 'text', format: 'model' },
      },
    ],
  },

  {
    id: 'command-review',
    displayName: 'Command review',
    // Chosen under Command review in Setup; the field is here for `bazilion config`.
    category: 'function',
    hint: 'The model that answers first for dangerous commands, when Commands asks it to.',
    fields: [
      {
        envVar: 'BAZILION_COMMAND_REVIEW_MODEL',
        kind: 'config',
        label: 'Review model',
        placeholder: 'anthropic:claude-haiku-4-5',
        description: 'A model in Chat, as provider:model. Without one, the owner answers.',
        input: { type: 'text', format: 'model' },
      },
      {
        envVar: 'BAZILION_COMMAND_REVIEW_FALLBACK_MODEL',
        kind: 'config',
        label: 'Review fallback',
        placeholder: 'openai:gpt-5-mini',
        description:
          'A model in Chat, as provider:model, asked when the review model’s provider cannot answer. Without one, the owner answers then.',
        input: { type: 'text', format: 'model' },
        behind: 'BAZILION_COMMAND_REVIEW_MODEL',
      },
    ],
  },

  // --- Tools: what Agents can do besides thinking ---
  {
    id: 'web-search',
    displayName: 'Web search',
    category: 'tool',
    hint: 'Where an Agent’s searches go.',
    footnote: 'Applies to every Agent, in every kind of turn.',
    fields: [
      {
        envVar: 'BAZILION_WEB_SEARCH',
        kind: 'config',
        label: 'Search with',
        input: {
          type: 'choice',
          default: 'auto',
          options: [
            {
              value: 'auto',
              label: 'Automatic',
              hint: 'The first that is set up: Brave, SearXNG, Tavily, Exa, then the model’s own search.',
            },
            {
              value: 'brave',
              label: 'Brave Search',
              hint: 'Needs a key. Free tier at brave.com/search/api.',
            },
            {
              value: 'searxng',
              label: 'SearXNG',
              hint: 'Your own instance, at its address.',
            },
            {
              value: 'tavily',
              label: 'Tavily',
              hint: 'Needs a key. Search made for Agents; free tier at tavily.com.',
            },
            {
              value: 'exa',
              label: 'Exa',
              hint: 'Needs a key. Search by meaning; free credits at exa.ai.',
            },
            {
              value: 'native',
              label: 'The model’s own search',
              hint: 'Only Agents on OpenAI or ChatGPT models can search.',
            },
            { value: 'off', label: 'Off', hint: 'Agents cannot search the web.' },
          ],
        },
      },
      {
        envVar: 'BAZILION_WEB_SEARCH_FALLBACK',
        kind: 'config',
        label: 'When that one cannot answer',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Nothing: the search fails' },
            { value: 'brave', label: 'Brave Search' },
            { value: 'searxng', label: 'SearXNG' },
            { value: 'tavily', label: 'Tavily' },
            { value: 'exa', label: 'Exa' },
            { value: 'native', label: 'The model’s own search' },
          ],
        },
        when: [
          {
            envVar: 'BAZILION_WEB_SEARCH',
            is: ['auto', 'brave', 'searxng', 'tavily', 'exa', 'native'],
          },
        ],
      },
      {
        envVar: 'BAZILION_X_SEARCH',
        kind: 'config',
        label: 'Posts on X',
        description:
          'Agents search X with x_search through xAI, while xAI is one of your accounts. xAI bills by the posts it reads.',
        input: yesNo(true),
      },
      {
        envVar: 'BAZILION_X_SEARCH_MODEL',
        kind: 'config',
        label: 'X search model',
        placeholder: X_SEARCH_DEFAULT_MODEL,
        description: 'The Grok model that searches X.',
        input: { type: 'model', kind: 'x-search', default: X_SEARCH_DEFAULT_MODEL },
        advanced: true,
        when: [X_SEARCH_ON],
      },
      {
        envVar: 'BAZILION_X_SEARCH_FALLBACK_MODEL',
        kind: 'config',
        label: 'X search fallback',
        placeholder: 'grok-4.6',
        description: 'Asked when xAI cannot take a search with that model.',
        input: { type: 'model', kind: 'x-search', none: 'the search then fails' },
        advanced: true,
        when: [X_SEARCH_ON],
        behind: 'BAZILION_X_SEARCH_MODEL',
      },
      {
        envVar: 'BRAVE_API_KEY',
        kind: 'secret',
        label: 'Brave API key',
        placeholder: 'BSA…',
        whenAny: searchesWith('brave'),
      },
      {
        envVar: 'TAVILY_API_KEY',
        kind: 'secret',
        label: 'Tavily API key',
        placeholder: 'tvly-…',
        whenAny: searchesWith('tavily'),
      },
      {
        envVar: 'EXA_API_KEY',
        kind: 'secret',
        label: 'Exa API key',
        whenAny: searchesWith('exa'),
      },
      {
        envVar: 'SEARXNG_URL',
        kind: 'config',
        label: 'SearXNG address',
        placeholder: 'https://searxng.example.com',
        input: { type: 'text', format: 'url' },
        whenAny: searchesWith('searxng'),
      },
    ],
  },
  {
    id: 'web-pages',
    displayName: 'Web pages',
    category: 'tool',
    hint: 'How an Agent reads a page it was given or found. The built-in reader is always on and needs no account.',
    fields: [
      {
        envVar: 'FIRECRAWL_API_KEY',
        kind: 'secret',
        label: 'Firecrawl API key',
        placeholder: 'fc-…',
        description:
          'Optional, for pages that need JavaScript: used only when the built-in reader gets too little text. Free tier at firecrawl.dev.',
      },
      {
        envVar: 'FIRECRAWL_URL',
        kind: 'config',
        label: 'Firecrawl address',
        placeholder: 'https://api.firecrawl.dev',
        description: 'Only for a Firecrawl you host yourself.',
        input: { type: 'text', format: 'url' },
        advanced: true,
      },
    ],
  },
  {
    id: 'browser',
    displayName: 'Browser',
    category: 'tool',
    hint: 'Lets an Agent open pages, click, fill forms and stay logged in.',
    footnote: 'Each Agent’s browser is stopped and reset under Browser in its Agent tab.',
    fields: [
      {
        envVar: 'BAZILION_BROWSER_ENABLED',
        kind: 'config',
        label: 'Agents can use a browser',
        input: yesNo(true),
      },
      {
        envVar: 'BAZILION_BROWSER',
        kind: 'config',
        label: 'Which browser, unless you say otherwise',
        description:
          'Tell an Agent in a conversation to use the other one ("use my Chrome", "use your own browser"): it switches for that conversation. Moving to your Chrome asks you first.',
        when: [BROWSER_ON],
        input: {
          type: 'choice',
          default: 'own',
          options: [
            {
              value: 'own',
              label: 'A browser of its own for each Agent',
              hint: 'Its logins are kept apart from yours and from other Agents.',
            },
            {
              value: 'chrome',
              label: 'My running Chrome',
              hint: 'Agents work in your Chrome, with your logins, in tabs of their own. Add Bazilion’s extension to Chrome first (below).',
            },
          ],
        },
      },
      {
        envVar: 'BAZILION_BROWSER_TAB_GROUPS',
        kind: 'config',
        label: 'Agents’ tabs in your Chrome',
        when: [BROWSER_ON],
        input: {
          type: 'choice',
          default: 'bazilion',
          options: [
            {
              value: 'bazilion',
              label: 'One Bazilion group',
              hint: 'Every Agent’s tabs go into one tab group, “Bazilion”.',
            },
            {
              value: 'team',
              label: 'A group per Team',
              hint: 'The tabs of each Team’s Agents go into a group of their own, “Bazilion · ” and the Team’s name, in a colour of its own.',
            },
          ],
        },
      },
      {
        envVar: 'BAZILION_BROWSER_HEADLESS',
        kind: 'config',
        label: 'Show the browser window',
        description: 'Off: it works out of sight. Not used with your running Chrome.',
        // The setting is "headless": the window shows when it is false.
        input: { type: 'switch', on: 'false', off: 'true', default: false },
        advanced: true,
        // A conversation can use either browser, whatever the default (BAZ-102).
        when: [BROWSER_ON],
      },
      {
        envVar: 'BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK',
        kind: 'config',
        label: 'Reach addresses on your own network',
        description: 'Off is safer. On is for local development only.',
        input: yesNo(false),
        advanced: true,
        when: [BROWSER_ON],
      },
      {
        envVar: 'BAZILION_BROWSER_IDLE_MS',
        kind: 'config',
        label: 'Close an idle browser after',
        input: {
          type: 'number',
          default: 900_000,
          min: 60_000,
          max: 86_400_000,
          unit: 'minutes',
          scale: 60_000,
        },
        advanced: true,
        when: [BROWSER_ON],
      },
      {
        envVar: 'BAZILION_BROWSER_MAX_SESSIONS',
        kind: 'config',
        label: 'Browsers open at the same time',
        input: { type: 'number', default: 4, min: 1, max: 64, unit: 'at most' },
        advanced: true,
        when: [BROWSER_ON],
      },
      {
        envVar: 'BAZILION_BROWSER_EXECUTABLE_PATH',
        kind: 'config',
        label: 'Browser program',
        placeholder: '/usr/bin/brave-browser',
        description:
          'A Chromium-family browser to use. Left empty, Bazilion uses the first installed Chrome, Brave, Edge or Chromium, and downloads Chromium once when there is none.',
        input: { type: 'text', format: 'path' },
        advanced: true,
        when: [BROWSER_ON],
      },
      {
        envVar: 'BAZILION_BROWSER_ATTACH_URL',
        kind: 'config',
        label: 'Address of the running browser',
        placeholder: 'http://127.0.0.1:9222',
        description:
          'For a browser started with --remote-debugging-port, used instead of your Chrome. Left empty, Agents work in your Chrome through Bazilion’s extension.',
        input: { type: 'text', format: 'url' },
        advanced: true,
        when: [BROWSER_ON],
      },
    ],
  },
  {
    id: 'commands',
    displayName: 'Commands',
    category: 'tool',
    hint: 'Where an Agent’s shell commands run, and what it must ask first.',
    footnote: 'A Team can name a Docker image of its own in its settings.',
    fields: [
      {
        envVar: 'BAZILION_BASH_SANDBOX',
        kind: 'config',
        label: 'Commands run',
        asked: true,
        input: {
          type: 'choice',
          default: 'off',
          options: [
            {
              value: 'off',
              label: 'On this computer',
              hint: 'No isolation: a command can reach whatever you can.',
            },
            // Not offered on Windows while Bazilion is in beta there (docs/install.md).
            ...(process.platform === 'win32'
              ? []
              : [
                  {
                    value: 'docker',
                    label: 'In a Docker container',
                    hint: 'A fresh container with no network for every command.',
                  },
                ]),
          ],
        },
      },
      {
        envVar: 'BAZILION_BASH_APPROVAL',
        kind: 'config',
        label: 'Dangerous commands',
        description:
          'A rule you keep for an Agent (Always for this Agent) allows its commands without asking. When nobody can answer (a schedule, Telegram, an inbox wake), what would ask you is denied.',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Run them', hint: 'No command asks first.' },
            {
              value: 'ask',
              label: 'Ask me first',
              hint: 'You allow or deny each one in the chat, on Telegram or in Attention.',
            },
            {
              value: 'review',
              label: 'A review model first',
              hint: 'The review model below allows, refuses or asks you.',
            },
          ],
        },
      },
      {
        envVar: 'BAZILION_BASH_SANDBOX_IMAGE',
        kind: 'config',
        label: 'Docker image',
        placeholder: 'debian:bookworm-slim',
        description:
          'A local image with /bin/bash. Bazilion never pulls it and never falls back to this computer. A Team can name its own.',
        input: { type: 'text', format: 'docker-image' },
        advanced: true,
        when: [{ envVar: 'BAZILION_BASH_SANDBOX', is: ['docker'] }],
      },
    ],
  },

  {
    id: 'memory-search',
    displayName: 'Memory search',
    category: 'tool',
    hint: 'How Agents find what their Team wrote down: by its words, or by what it means.',
    footnote:
      "The models are your providers': Bazilion runs none itself. A note's text is sent to the embedding model once, and to its fallback too when you choose one; what a search finds is sent to the reranker. Until an embedding model is chosen, notes are found by their words.",
    fields: [
      {
        envVar: 'BAZILION_MEMORY_SEARCH',
        kind: 'config',
        label: 'Find notes',
        description:
          'By meaning unless you choose otherwise. A reranker reads what was found and puts first what answers the question best.',
        input: {
          type: 'choice',
          default: 'meaning',
          options: [
            {
              value: 'keywords',
              label: 'By their words',
              hint: 'No model: a note is found by the words it holds.',
            },
            {
              value: 'meaning',
              label: 'By meaning',
              hint: 'An embedding model also finds a note that says it in other words.',
            },
            {
              value: 'reranked',
              label: 'By meaning, reranked',
              hint: 'A reranker then puts first the note that answers best. One more model to ask at every search.',
            },
          ],
        },
      },
      {
        envVar: 'BAZILION_MEMORY_EMBEDDINGS',
        kind: 'config',
        label: 'Embedding model',
        placeholder: 'openai:text-embedding-3-small',
        description: 'Another model embeds every note again.',
        input: { type: 'model', kind: 'embeddings', none: 'notes are found by their words' },
        when: [BY_MEANING],
      },
      {
        envVar: 'BAZILION_MEMORY_EMBEDDINGS_FALLBACK',
        kind: 'config',
        label: 'Embedding fallback',
        placeholder: 'mistral:mistral-embed',
        description:
          'Asked when the embedding model’s provider cannot answer. It embeds every note too, so that it can step in at once.',
        input: { type: 'model', kind: 'embeddings', none: 'notes are then found by their words' },
        when: [BY_MEANING],
        behind: 'BAZILION_MEMORY_EMBEDDINGS',
      },
      {
        envVar: 'BAZILION_MEMORY_RERANKER',
        kind: 'config',
        label: 'Reranker',
        placeholder: 'llama-swap:qwen3-reranker-0.6b',
        description:
          'Reads what was found at every search. llama.cpp reranks when llama-server was started with --reranking.',
        input: {
          type: 'model',
          kind: 'reranking',
          none: 'notes come in the order their words and meaning give',
        },
        when: [RERANKED],
      },
      {
        envVar: 'BAZILION_MEMORY_RERANKER_FALLBACK',
        kind: 'config',
        label: 'Reranker fallback',
        placeholder: 'llamacpp:bge-reranker-v2-m3',
        description: 'Asked when the reranker’s provider cannot answer.',
        input: {
          type: 'model',
          kind: 'reranking',
          none: 'notes then come in the order their words and meaning give',
        },
        when: [RERANKED],
        behind: 'BAZILION_MEMORY_RERANKER',
      },
    ],
  },

  // --- External integrations (chat bridges, etc) ---
  // Telegram has its own page (`/config/you?open=telegram`) with its own flow (preflight, pairing, …).
  // The fields are here so that the keys are known to the stores and to
  // `PUT /api/config/fields/:envVar`.
  // Daemon-managed internal state keys (watermarks, derived topic ids) live
  // in repos/config.ts:INTERNAL_CONFIG_KEYS instead, since the user never
  // edits them.
  {
    id: 'telegram',
    displayName: 'Telegram',
    category: 'integration',
    hint: 'Forum-supergroup bot for talking to your agents from a phone',
    fields: [
      {
        envVar: 'BAZILION_TELEGRAM_BOT_TOKEN',
        kind: 'secret',
        label: 'Bot token',
        placeholder: '1234567890:ABC...',
        description: 'Get one from @BotFather → /newbot. Disable Privacy Mode in Bot Settings.',
      },
      {
        envVar: 'BAZILION_TELEGRAM_CHAT_ID',
        kind: 'config',
        label: 'Supergroup chat ID',
        placeholder: '-1001234567890',
        description: 'Numeric id of the forum-enabled supergroup the bot is admin in.',
      },
    ],
  },

  // --- The installation itself ---
  // The switch is on the Version card of the System page; the field is here for
  // `bazilion config` and the stores.
  {
    id: 'updates',
    displayName: 'Updates',
    category: 'system',
    hint: 'Whether Bazilion looks for a newer release by itself.',
    fields: [
      {
        envVar: 'BAZILION_UPDATE_CHECK',
        kind: 'config',
        label: 'Look for new releases',
        description:
          'When it starts and once a day, Bazilion asks the npm registry for the latest release and says when there is one. It installs nothing by itself.',
        input: yesNo(true),
      },
    ],
  },
  // Developer tools, a card of the System page: each request a turn sends the model is kept, to be
  // read under the conversation's Requests (lib/model-requests/, BAZ-120).
  {
    id: 'developer',
    displayName: 'Developer tools',
    category: 'system',
    hint: 'What Bazilion sends the model, request by request.',
    fields: [
      {
        envVar: RECORD_REQUESTS_SETTING,
        kind: 'config',
        label: 'Record requests to the model',
        description:
          'Each request a turn sends the model is kept with its conversation, to read under Requests: its tools, system prompt, messages and settings, and where it starts differently from the request before. Credentials Bazilion knows are left out. It takes about as much room again as the conversations.',
        input: yesNo(false),
      },
    ],
  },
  // Long conversations, a card of the System page: a summary made between two turns, before one
  // has to stop in the middle of its work for it (lib/summaries-ahead.ts, BAZ-163).
  {
    id: 'conversations',
    displayName: 'Long conversations',
    category: 'system',
    hint: 'When a conversation that fills its model’s window is summarized.',
    fields: [
      {
        envVar: SUMMARIES_AHEAD_SETTING,
        kind: 'config',
        label: 'Summarize ahead of time',
        description:
          'A conversation that nears its model’s window is summarized, and goes on from the summary. On: the summary is made right after a turn, once the next one is likely to get there; the Agent is at work on it meanwhile, a message sent then waits for it, and Stop ends it. A model of your own server is asked only while nothing else works on that server and it is still loaded. Off: it is made when a turn gets there, and that turn waits meanwhile.',
        input: yesNo(true),
      },
    ],
  },
  // On the "From other devices" page of Setup. The web server asks the daemon about it
  // for every request that does not name this computer (lib/public-origin.ts).
  {
    id: 'gateway',
    displayName: 'Address for other devices',
    category: 'system',
    hint: 'The HTTPS address a private gateway (Tailscale Serve) gives this Bazilion.',
    fields: [
      {
        envVar: 'BAZILION_PUBLIC_ORIGIN',
        kind: 'config',
        label: 'Address for other devices',
        placeholder: 'https://bazilion.example.ts.net',
        description:
          'The address Tailscale Serve prints, exactly: https, its name, and nothing after it. Bazilion then answers there too, to whoever signs in.',
        input: { type: 'text', format: 'https-origin' },
      },
    ],
  },
  // The schedule is on the Backup card of the System page (lib/scheduled-backup.ts makes them).
  // What these refuse together is in lib/backup-settings.ts.
  {
    id: 'backup',
    displayName: 'Scheduled backup',
    category: 'system',
    hint: 'A backup of the home that Bazilion makes by itself, into a folder you name.',
    fields: [
      {
        envVar: 'BAZILION_BACKUP_SCHEDULE',
        kind: 'config',
        label: 'Back up by itself',
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off', hint: 'Only the backups you make yourself.' },
            { value: 'daily', label: 'Every day', hint: 'A day after the last one.' },
            { value: 'weekly', label: 'Every week', hint: 'A week after the last one.' },
          ],
        },
      },
      {
        envVar: 'BAZILION_BACKUP_DIR',
        kind: 'config',
        label: 'Folder',
        placeholder: '/mnt/backups/bazilion',
        description:
          'Where the archives go: outside the Bazilion home, best on another disk. Bazilion makes the folder when it is not there.',
        input: { type: 'text', format: 'folder' },
        when: [BACKUP_ON],
      },
      {
        envVar: 'BAZILION_BACKUP_KEEP',
        kind: 'config',
        label: 'Keep',
        description: 'Older scheduled archives are removed after a new one is written.',
        input: { type: 'number', default: 7, min: 1, max: 1000, unit: 'archives' },
        when: [BACKUP_ON],
      },
      {
        envVar: 'BAZILION_BACKUP_RECIPIENT',
        kind: 'config',
        label: 'Encrypt to',
        placeholder: 'age1…',
        // Shown with the schedule off too: Download backup is encrypted to it as well.
        description:
          'An age recipient. Scheduled archives and Download backup are encrypted to it; left empty, they are not, and each holds every stored credential.',
        input: { type: 'text', format: 'age-recipient' },
      },
    ],
  },
]

/**
 * Fast lookup: envVar → the field definition.
 * Rebuilt once at module init — the list is static.
 */
const FIELD_INDEX: Map<string, ServiceField> = (() => {
  const m = new Map<string, ServiceField>()
  for (const service of SERVICES) {
    for (const field of service.fields) {
      m.set(field.envVar, field)
    }
  }
  return m
})()

/** The settings that also take a model `provider` lists (`listed`): its media models. */
export function listedModelFields(provider: string): ServiceField[] {
  return SERVICES.flatMap((service) => service.fields).filter(
    (field) => field.input?.type === 'choice' && field.input.listed === provider,
  )
}

/** The settings that name a provider's model for memory search, as `provider:model`. */
export function memoryModelFields(): ServiceField[] {
  return SERVICES.flatMap((service) => service.fields).filter(
    (field) => field.input?.type === 'model' && field.input.kind !== 'x-search',
  )
}

export function findFieldByEnvVar(envVar: string): ServiceField | undefined {
  return FIELD_INDEX.get(envVar)
}

export function servicesByCategory(category: ServiceCategory): ServiceDef[] {
  return SERVICES.filter((s) => s.category === category)
}
